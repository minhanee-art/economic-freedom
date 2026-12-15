// 앱(mobile) 미국 종목 배당 제안 — 교차 검토 회귀.
// mobile 에는 테스트 도구가 없어, 화면이 쓰는 판정 로직을 RN 의존 없는 순수 모듈(mobile/src/utils/dividend-suggest.ts)로 두고
// 여기서 검사한다. 화면이 그 로직을 실제로 쓰는지도 소스에서 확인한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  fillLabel,
  hasUnknownPayDate,
  isFillStale,
  LatestRequest,
  markUserEdited,
  newSuggestFill,
  resetFilledFields,
  runSuggestLoad,
  suggestContextKey,
  suggestRowLines,
  appliedMessage,
  fillScrollY,
  receiptDateError,
  unitPriceCurrencies,
  dateAfterSave,
  scrollAfterFill,
  errorsAfterHoldingChange,
  type SuggestFill,
  type SuggestLoadOutcome,
} from "../../mobile/src/utils/dividend-suggest";

const fill = newSuggestFill("aapl", "acc-1");

test("[검토 1] 채운 값은 종목이나 계좌가 바뀌면 낡은 값이다", () => {
  assert.equal(isFillStale(fill, "aapl", "acc-1"), false);
  assert.equal(isFillStale(fill, "msft", "acc-1"), true, "종목이 바뀜");
  assert.equal(isFillStale(fill, "aapl", "acc-2"), true, "계좌가 바뀜");
  assert.equal(isFillStale(fill, null, "acc-1"), true);
  assert.equal(isFillStale(null, "msft", "acc-1"), false);
});

test("[검토 1] 낡은 채움을 지울 때: 채운 뒤 손대지 않은 칸만 지우고 사용자가 편집한 칸은 둔다", () => {
  assert.deepEqual(resetFilledFields(fill, { gross: "3.25", date: "2025-11-13" }, "2026-12-15"), { gross: "", date: "2026-12-15" });
  assert.deepEqual(resetFilledFields(markUserEdited(fill, "gross"), { gross: "4.00", date: "2025-11-13" }, "2026-12-15"), { gross: "4.00", date: "2026-12-15" });
  assert.deepEqual(resetFilledFields(markUserEdited(fill, "date"), { gross: "3.25", date: "2025-11-20" }, "2026-12-15"), { gross: "", date: "2025-11-20" });
  // 지급일 미상으로 비운 날짜도 손대지 않았으면 기본값(오늘)으로 돌린다
  assert.deepEqual(resetFilledFields(fill, { gross: "3.25", date: "" }, "2026-12-15"), { gross: "", date: "2026-12-15" });
});

test("[2차 1] 지우고 같은 값을 다시 친 칸은 사용자 값이다(문자열이 같아도 지우지 않는다)", () => {
  // 3.25 / 2025-11-13 을 채운 뒤 사용자가 두 칸을 지우고 같은 값을 다시 쳤다
  const edited = markUserEdited(markUserEdited(fill, "gross"), "date");
  assert.deepEqual(resetFilledFields(edited, { gross: "3.25", date: "2025-11-13" }, "2026-12-15"), { gross: "3.25", date: "2025-11-13" });
  // 한 번 사용자 값이 된 칸은 다시 제안 값이 되지 않는다(편집을 여러 번 해도 같음), 원래 채움은 바꾸지 않는다
  assert.deepEqual(markUserEdited(edited, "gross"), edited);
  assert.deepEqual(fill.owned, { gross: true, date: true });
  assert.equal(markUserEdited(null, "gross"), null);
});

test("[검토 2] 조회 조건(보유·수량·통화·자릿수)이 하나라도 바뀌면 다른 키", () => {
  const base = { holdingId: "aapl", quantity: "10", currency: "USD", minorUnit: 2 };
  const key = suggestContextKey(base);
  assert.equal(suggestContextKey({ ...base }), key);
  assert.notEqual(suggestContextKey({ ...base, quantity: "20" }), key);
  assert.notEqual(suggestContextKey({ ...base, quantity: null }), key);
  assert.notEqual(suggestContextKey({ ...base, currency: "EUR" }), key);
  assert.notEqual(suggestContextKey({ ...base, minorUnit: 0 }), key);
  assert.notEqual(suggestContextKey({ ...base, holdingId: "msft" }), key);
});

test("[검토 3] 지급일 미상 행이 있는지", () => {
  assert.equal(hasUnknownPayDate([{ payDate: "2025-11-13" }, { payDate: null }]), true);
  assert.equal(hasUnknownPayDate([{ payDate: "2025-11-13" }]), false);
});

test("[검토 4] 같은 지급일의 정규·추가 배당은 버튼 이름이 다르다", () => {
  const row = { payDate: "2025-11-13", exDate: "2025-11-10", perShareAmount: "0.42" };
  assert.notEqual(fillLabel(row), fillLabel({ ...row, perShareAmount: "0.03" }));
  assert.match(fillLabel({ ...row, payDate: null }), /지급일 미상/);
});

// ── 조회 흐름(runSuggestLoad): 실제 비동기 순서로 검증한다 ──
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("[검토 5] 늦게 온 이전 요청의 목록은 버리고, 지금 요청의 목록만 남는다", async () => {
  const requests = new LatestRequest();
  const settled: SuggestLoadOutcome<string>[] = [];
  const first = deferred<string[]>();
  const a = runSuggestLoad(requests, () => first.promise, async () => false, (o) => settled.push(o));
  const b = runSuggestLoad(requests, async () => ["MSFT 행"], async () => false, (o) => settled.push(o));
  await b;
  first.resolve(["AAPL 행"]);
  await a;
  assert.deepEqual(settled, [{ status: "ready", rows: ["MSFT 행"] }]);
});

test("[2차 2] 이전 요청의 401 처리를 기다리는 동안 새 조회가 끝나면, 늦게 끝난 401 처리가 새 목록을 지우지 않는다", async () => {
  const requests = new LatestRequest();
  const settled: SuggestLoadOutcome<string>[] = [];
  const auth = deferred<boolean>();
  let authCalls = 0;
  // 첫 조회: 이전 토큰이라 401 → 화면 공통 처리(토큰 갱신 확인 등)를 기다린다
  const a = runSuggestLoad<string>(
    requests,
    async () => {
      throw Object.assign(new Error("401"), { status: 401 });
    },
    () => {
      authCalls += 1;
      return auth.promise;
    },
    (o) => settled.push(o)
  );
  await tick();
  assert.equal(authCalls, 1, "첫 조회가 인증 처리를 기다리는 중");
  // 그사이 새 조회가 끝난다
  await runSuggestLoad(requests, async () => ["새 목록"], async () => false, (o) => settled.push(o));
  assert.deepEqual(settled, [{ status: "ready", rows: ["새 목록"] }]);
  // 늦게 끝난 401 처리(true)가 idle 로 덮으면 안 된다
  auth.resolve(true);
  await a;
  assert.deepEqual(settled, [{ status: "ready", rows: ["새 목록"] }]);
});

test("조회 흐름: 빈 목록·오류·인증 처리", async () => {
  const run = async (fetchRows: () => Promise<string[]>, handled: boolean) => {
    const out: SuggestLoadOutcome<string>[] = [];
    await runSuggestLoad(new LatestRequest(), fetchRows, async () => handled, (o) => out.push(o));
    return out;
  };
  assert.deepEqual(await run(async () => [], false), [{ status: "empty" }]);
  assert.deepEqual(await run(async () => { throw new Error("배당 이력을 불러오지 못했습니다."); }, false), [{ status: "error", message: "배당 이력을 불러오지 못했습니다." }]);
  assert.deepEqual(await run(async () => { throw new Error("401"); }, true), [{ status: "idle" }]);
});

// 판정은 위 순수 함수 테스트가 맡는다. 여기서는 앱 화면이 그 함수들에 연결돼 있는지만 본다(흐름 검증이 아님).
test("연결 확인: 앱 화면이 판정 함수를 쓴다", () => {
  const screen = readFileSync("mobile/src/app/record-dividend.tsx", "utf8");
  for (const fn of ["isFillStale(", "resetFilledFields(", "markUserEdited(", "newSuggestFill("]) assert.ok(screen.includes(fn), fn);
  const comp = readFileSync("mobile/src/components/UsDividendSuggest.tsx", "utf8");
  for (const fn of ["runSuggestLoad(", "suggestContextKey(", "hasUnknownPayDate(", "fillLabel("]) assert.ok(comp.includes(fn), fn);
});

test("[화면 1] 앱 제안 행: 날짜는 각자 짧은 한 줄(다른 정보와 한 줄에 섞지 않는다) — 좁은 화면에서 하이픈 뒤 줄바꿈 방지", () => {
  const lines = suggestRowLines({ source: "nasdaq", payDate: "2026-11-16", exDate: "2026-11-12" }, "$0.27");
  assert.deepEqual(lines, { when: "지급일 2026-11-16", exDate: "배당락일 2026-11-12", detail: "주당 $0.27 · Nasdaq" });
  const yahoo = suggestRowLines({ source: "yahoo", payDate: null, exDate: "2026-12-09" }, "$0.28");
  assert.deepEqual(yahoo, { when: "지급일 미상", exDate: "배당락일 2026-12-09", detail: "주당 $0.28 · Yahoo" });
  // 날짜 줄은 짧다(본문 글자 약 14px 기준 390px 화면의 글 영역 약 250px 안)
  for (const line of [lines.when, lines.exDate, yahoo.exDate]) assert.ok(line.length <= 16, line);
  assert.doesNotMatch(lines.detail, /\d{4}-\d{2}-\d{2}/);
  const comp = readFileSync("mobile/src/components/UsDividendSuggest.tsx", "utf8");
  assert.ok(comp.includes("suggestRowLines("), "앱 화면이 이 함수로 행을 그린다");
  assert.doesNotMatch(comp, /주으로/);
});

// ── 화면 재점검 ─────────────────────────────────────────────────
const usd = { code: "USD", minorUnit: 2, symbol: "$" };

test("[재점검 3] 주당 금액도 금액과 같은 통화 표시 함수로 — 통화 자릿수를 넘는 소수는 그 자릿수까지(최대 6) 넓혀 넘긴다", () => {
  assert.deepEqual(unitPriceCurrencies([usd], "USD", "0.267"), [{ ...usd, minorUnit: 3 }]);
  assert.deepEqual(unitPriceCurrencies([usd], "USD", "0.27"), [usd], "자릿수 안이면 그대로");
  assert.deepEqual(unitPriceCurrencies([usd], "USD", "0.2"), [usd], "통화 자릿수보다 줄이지 않는다");
  assert.deepEqual(unitPriceCurrencies([usd], "USD", "0.123456789"), [{ ...usd, minorUnit: 6 }]);
  assert.equal(unitPriceCurrencies(undefined, "USD", "0.267"), undefined, "통화 정보가 없으면 그대로(함수가 코드 표기로 그린다)");
  const comp = readFileSync("mobile/src/components/UsDividendSuggest.tsx", "utf8");
  assert.ok(comp.includes("unitPriceCurrencies("), "주당 금액을 formatMoney + unitPriceCurrencies 로 그린다");
  assert.doesNotMatch(comp, /\$\{row\.perShareAmount\} \$\{row\.currency\}/, "'0.27 USD' 같은 원문 표기를 쓰지 않는다");
});

test("[재점검 2] 수령일이 비면 빈 값 문구, 형식 오류 문구는 형식이 틀렸을 때만", () => {
  const formatCheck = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? null : "날짜를 YYYY-MM-DD 형식으로 입력해주세요.");
  assert.equal(receiptDateError("", formatCheck), "수령일을 입력해 주세요.");
  assert.equal(receiptDateError("   ", formatCheck), "수령일을 입력해 주세요.");
  assert.equal(receiptDateError("2026-1", formatCheck), "날짜를 YYYY-MM-DD 형식으로 입력해주세요.");
  assert.equal(receiptDateError("2026-12-11", formatCheck), null);
  const screen = readFileSync("mobile/src/app/record-dividend.tsx", "utf8");
  assert.ok(!/const dateError = validateDate\(date\)/.test(screen), "저장 경로가 빈 값 문구를 먼저 본다");
  assert.ok(screen.includes("receiptDateError("));
});

test("[재점검 1] 채운 뒤: 세전 칸이 화면 위쪽에 오는 스크롤 위치, 채움 안내 문장(화면·낭독 공용)", () => {
  // 대상의 위치(스크롤 내용 기준, measureLayout 결과) - 위쪽 여유 12
  assert.equal(fillScrollY(1900), 1888);
  assert.equal(fillScrollY(5), 0);
  assert.match(appliedMessage("2026-11-16"), /세전 배당금과 수령일\(지급일 2026-11-16\)을 채웠습니다/);
  assert.match(appliedMessage(null), /지급일 미상이라 수령일을 비웠습니다/);
  const screen = readFileSync("mobile/src/app/record-dividend.tsx", "utf8");
  for (const s of ["scrollAfterFill(", "isReduceMotionEnabled(", "scrollTo(", "measureLayout(", "getInnerViewRef("]) assert.ok(screen.includes(s), s);
  const comp = readFileSync("mobile/src/components/UsDividendSuggest.tsx", "utf8");
  for (const s of ["appliedMessage(", "announceForAccessibility(", "accessibilityLiveRegion"]) assert.ok(comp.includes(s), s);
});

// ── 최종 교차 검토 ─────────────────────────────────────────────
test("[최종] 흐름: AAPL 제안 지급일을 편집 없이 저장 → MSFT 선택 → 금액만 넣고 저장하면 수령일은 오늘", () => {
  const today = "2026-12-15";
  // 화면 상태를 순서대로 흉내 낸다(record-dividend 의 채우기·저장·종목 변경과 같은 함수 호출)
  let fillState: SuggestFill | null = null;
  let date = today;
  let holdingId: string | null = "aapl";
  // 1) AAPL 제안 채우기
  fillState = newSuggestFill("aapl", "acc-1");
  date = "2025-11-13";
  // 2) 편집 없이 저장 성공 → 화면은 저장 뒤 fill 을 잊는다
  const saved1 = { holdingId, date };
  date = dateAfterSave(fillState, date, today);
  fillState = null;
  assert.deepEqual(saved1, { holdingId: "aapl", date: "2025-11-13" });
  // 3) MSFT 선택 — 남은 채움이 없으니 종목 변경 정리는 할 일이 없다
  holdingId = "msft";
  assert.equal(isFillStale(fillState, holdingId, "acc-1"), false);
  // 4) 금액만 넣고 저장
  const saved2 = { holdingId, date };
  assert.deepEqual(saved2, { holdingId: "msft", date: today }, "MSFT 에 AAPL 지급일이 들어가지 않는다");
});

test("[최종] 사용자가 직접 넣거나 고친 수령일은 저장 뒤에도 남는다(기존 동작)", () => {
  const today = "2026-12-15";
  assert.equal(dateAfterSave(null, "2025-10-01", today), "2025-10-01", "제안 없이 직접 넣은 날짜");
  assert.equal(dateAfterSave(markUserEdited(newSuggestFill("aapl", "acc-1"), "date"), "2025-11-14", today), "2025-11-14", "채운 뒤 고친 날짜");
  // 금액만 고친 경우: 날짜는 여전히 제안 값 → 오늘로
  assert.equal(dateAfterSave(markUserEdited(newSuggestFill("aapl", "acc-1"), "gross"), "2025-11-13", today), today);
  const screen = readFileSync("mobile/src/app/record-dividend.tsx", "utf8");
  assert.ok(screen.includes("dateAfterSave("), "저장 성공 경로가 이 판정을 쓴다");
});

// ── 채우기 뒤 스크롤(앱) ───────────────────────────────────────
test("[스크롤] 저장해 둔 위치가 아니라, 채운 뒤 다음 프레임에 잰 실제 위치로 스크롤한다(목록이 열려 칸이 밀려도)", async () => {
  const order: string[] = [];
  // 목록을 열기 전 위치 516 → 목록이 열린 지금 실제 위치 1840(채운 뒤 안내가 그려지면 확정)
  let actualY = 516;
  actualY = 1840;
  const scrolled: { y: number; animated: boolean }[] = [];
  await scrollAfterFill({
    nextFrame: async () => { order.push("frame"); },
    measureY: async () => { order.push("measure"); return actualY; },
    reduceMotion: async () => false,
    scrollTo: (y, animated) => { order.push("scroll"); scrolled.push({ y, animated }); },
  });
  assert.deepEqual(order, ["frame", "measure", "scroll"], "그린 뒤 재고 나서 스크롤");
  assert.deepEqual(scrolled, [{ y: 1828, animated: true }]);
});

test("[스크롤] 모션 줄이기면 애니메이션 없이, 잴 수 없으면 스크롤하지 않는다", async () => {
  const scrolled: { y: number; animated: boolean }[] = [];
  const base = { nextFrame: async () => {}, scrollTo: (y: number, animated: boolean) => { scrolled.push({ y, animated }); } };
  await scrollAfterFill({ ...base, measureY: async () => 700, reduceMotion: async () => true });
  await scrollAfterFill({ ...base, measureY: async () => null, reduceMotion: async () => false });
  assert.deepEqual(scrolled, [{ y: 688, animated: false }]);
});

test("[스크롤] 종목이 바뀌면 수령일 오류를 지운다(다른 칸 오류는 그대로)", () => {
  assert.deepEqual(errorsAfterHoldingChange({ date: "수령일을 입력해 주세요.", gross: "x" }), { date: undefined, gross: "x", holding: undefined });
  assert.deepEqual(errorsAfterHoldingChange({ holding: "배당을 받은 종목을 골라주세요." }), { date: undefined, holding: undefined });
  const screen = readFileSync("mobile/src/app/record-dividend.tsx", "utf8");
  assert.ok(screen.includes("errorsAfterHoldingChange("));
  assert.ok(!screen.includes("grossY"), "저장해 둔 위치를 쓰지 않는다");
});
