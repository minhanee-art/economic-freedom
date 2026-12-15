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
  resetFilledFields,
  suggestContextKey,
} from "../../mobile/src/utils/dividend-suggest";

const fill = { holdingId: "aapl", accountId: "acc-1", gross: "3.25", date: "2025-11-13" };

test("[검토 1] 채운 값은 종목이나 계좌가 바뀌면 낡은 값이다", () => {
  assert.equal(isFillStale(fill, "aapl", "acc-1"), false);
  assert.equal(isFillStale(fill, "msft", "acc-1"), true, "종목이 바뀜");
  assert.equal(isFillStale(fill, "aapl", "acc-2"), true, "계좌가 바뀜");
  assert.equal(isFillStale(fill, null, "acc-1"), true);
  assert.equal(isFillStale(null, "msft", "acc-1"), false);
});

test("[검토 1] 낡은 채움을 지울 때: 채운 그대로인 칸만 지우고 사용자가 고친 칸은 둔다", () => {
  assert.deepEqual(resetFilledFields(fill, { gross: "3.25", date: "2025-11-13" }, "2026-12-15"), { gross: "", date: "2026-12-15" });
  assert.deepEqual(resetFilledFields(fill, { gross: "4.00", date: "2025-11-13" }, "2026-12-15"), { gross: "4.00", date: "2026-12-15" });
  assert.deepEqual(resetFilledFields(fill, { gross: "3.25", date: "2025-11-20" }, "2026-12-15"), { gross: "", date: "2025-11-20" });
  // 지급일 미상으로 비운 날짜도 그대로면 기본값(오늘)으로 돌린다
  assert.deepEqual(resetFilledFields({ ...fill, date: "" }, { gross: "3.25", date: "" }, "2026-12-15"), { gross: "", date: "2026-12-15" });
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

test("[검토 5] 늦게 온 이전 요청은 최신이 아니다", () => {
  const seq = new LatestRequest();
  const first = seq.start();
  const second = seq.start();
  assert.equal(seq.isLatest(first), false);
  assert.equal(seq.isLatest(second), true);
});

test("앱 화면이 위 판정 로직을 실제로 쓴다(종목·계좌 변경 지움, 조회 키, 요청 순번, 지급 전 안내)", () => {
  const screen = readFileSync("mobile/src/app/record-dividend.tsx", "utf8");
  assert.match(screen, /isFillStale\(/);
  assert.match(screen, /resetFilledFields\(/);
  const comp = readFileSync("mobile/src/components/UsDividendSuggest.tsx", "utf8");
  assert.match(comp, /suggestContextKey\(/);
  assert.match(comp, /new LatestRequest\(\)|LatestRequest/);
  assert.match(comp, /\.isLatest\(/);
  assert.match(comp, /hasUnknownPayDate\(/);
  assert.match(comp, /fillLabel\(/);
  assert.doesNotMatch(comp, /key=\{`\$\{row\.source\}-\$\{row\.exDate\}`\}/, "배당락일만으로 만든 key 는 정규·추가 배당에서 겹친다");
});
