// 교차 리뷰 지적 회귀 테스트
//   [P1] 불러온 환율은 (통화, 날짜)와 함께 — 날짜·통화가 바뀌면 지우고, 저장 직전 다시 대조, 404 면 이전 값도 지움
//   [P1] 같은 날 배당 추가 requestKey 는 재시도 동안 유지, 성공·입력 변경 때만 새로(해시 아님 — 직렬화 전체 비교)
//   [P2] 늦게 온 환율 조회 응답은 버린다(날짜·통화 변경, 직접 입력)
//   [P2] 환율 없는 외화 보유의 수익률은 0.00% 가 아니라 '알 수 없음', 합계는 부분 합계 표시
//   [운영] 소수 입력을 고쳐 받지 않는다 — 정수 칸 1000.50 이 100050 으로, 8자리 칸 9자리가 잘려 저장되던 일
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";
import type { HoldingValuationFields } from "@/lib/valuation";
import type { Holding } from "@/types";

let rtl: typeof import("@testing-library/react");
let React: typeof import("react");
let inputs: typeof import("@/components/portfolio/foreign-inputs");
let ForeignPurchaseForm: typeof import("@/components/portfolio/foreign-purchase-form").ForeignPurchaseForm;
let DividendClient: typeof import("@/app/dashboard/dividend/dividend-client").DividendClient;
let PnLClient: typeof import("@/app/dashboard/pnl/pnl-client").PnLClient;

const realFetch = globalThis.fetch;
type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let handler: (call: Call) => Response | Promise<Response> = () => json({});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

before(async () => {
  setupDom();
  rtl = await import("@testing-library/react");
  React = await import("react");
  inputs = await import("@/components/portfolio/foreign-inputs");
  ({ ForeignPurchaseForm } = await import("@/components/portfolio/foreign-purchase-form"));
  ({ DividendClient } = await import("@/app/dashboard/dividend/dividend-client"));
  ({ PnLClient } = await import("@/app/dashboard/pnl/pnl-client"));
});

after(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  rtl.cleanup();
  calls = [];
  handler = () => json({});
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = {
      url: typeof input === "string" ? input : input.toString(),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : null,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
});

const currencies = [
  { code: "KRW", minor_unit: 0, name: "원", symbol: "₩" },
  { code: "USD", minor_unit: 2, name: "달러", symbol: "$" },
  { code: "JPY", minor_unit: 0, name: "엔", symbol: "¥" },
];

// ── 순수 함수 ────────────────────────────────────────────────────────

test("환율 입력값: 날짜가 바뀌면 불러온 값만 지우고, 통화가 바뀌면 모두 지운다. 저장 직전 대조", () => {
  const loaded = { rate: "1400", source: "naver_daily" as const, currency: "USD", date: "2026-12-04" };
  assert.deepEqual(inputs.fxAfterContextChange(loaded, { currency: "USD", date: "2026-12-03" }, false), inputs.EMPTY_FX);
  assert.deepEqual(inputs.fxAfterContextChange(loaded, { currency: "USD", date: "2026-12-04" }, false), loaded);
  const manual = inputs.manualFx("1390");
  assert.deepEqual(inputs.fxAfterContextChange(manual, { currency: "USD", date: "2026-12-03" }, false), manual);
  assert.deepEqual(inputs.fxAfterContextChange(manual, { currency: "JPY", date: "2026-12-03" }, true), inputs.EMPTY_FX);

  assert.equal(inputs.resolveFxForSubmit(loaded, "USD", "2026-12-03"), "stale");
  assert.equal(inputs.resolveFxForSubmit(loaded, "JPY", "2026-12-04"), "stale");
  assert.deepEqual(inputs.resolveFxForSubmit(loaded, "USD", "2026-12-04"), { rate: "1400", source: "naver_daily" });
  assert.deepEqual(inputs.resolveFxForSubmit(manual, "USD", "2026-01-01"), { rate: "1390", source: "user" });
  assert.equal(inputs.resolveFxForSubmit(inputs.EMPTY_FX, "USD", "2026-01-01"), null);
});

test("RequestKeyTracker: 같은 입력이면 같은 키(재시도), 입력이 바뀌면 새 무작위 키, reset 뒤 같은 입력도 새 키, 서버 형식", () => {
  const t = new inputs.RequestKeyTracker();
  const a = t.keyFor(["h1", "2026-12-04", "1.00"]);
  assert.equal(t.keyFor(["h1", "2026-12-04", "1.00"]), a);
  const b = t.keyFor(["h1", "2026-12-04", "1.01"]);
  assert.notEqual(b, a);
  t.reset();
  assert.notEqual(t.keyFor(["h1", "2026-12-04", "1.01"]), b);
  assert.match(a, /^[A-Za-z0-9._:-]{1,100}$/);
});

test("RequestKeyTracker: 32비트 해시가 같은 두 메모(memo1vefq07 / memo1qku1t5)도 다른 키를 받는다", () => {
  const t = new inputs.RequestKeyTracker();
  const a = t.keyFor(["foreign", "h1", "2026-12-04", "", "0.85", "", "", "memo1vefq07"]);
  const b = t.keyFor(["foreign", "h1", "2026-12-04", "", "0.85", "", "", "memo1qku1t5"]);
  assert.notEqual(a, b);
});

test("소수 입력: 쉼표·공백만 지우고 값은 그대로 둔다(점을 지우거나 자리를 자르지 않는다)", () => {
  assert.equal(inputs.sanitizeDecimal("1,000"), "1000");
  assert.equal(inputs.sanitizeDecimal(" 1,234.5 "), "1234.5");
  assert.equal(inputs.sanitizeDecimal("1000.50", 0), "1000.50");
  assert.equal(inputs.sanitizeDecimal("0.123456789", 8), "0.123456789");
});

test("소수 입력 검사: 앱(parseDecimalInput/decimalInputError)과 같은 규칙·문구", () => {
  assert.deepEqual(inputs.parseDecimalInput("1,000", 0), { ok: true, value: "1000" });
  assert.deepEqual(inputs.parseDecimalInput("1000.00", 0), { ok: true, value: "1000" });
  assert.deepEqual(inputs.parseDecimalInput("1000.50", 0), { ok: false, reason: "decimals" });
  assert.deepEqual(inputs.parseDecimalInput("0.12345678", 8), { ok: true, value: "0.12345678" });
  assert.deepEqual(inputs.parseDecimalInput("0.123456789", 8), { ok: false, reason: "decimals" });
  assert.deepEqual(inputs.parseDecimalInput("1.2.3", 8), { ok: false, reason: "format" });
  assert.deepEqual(inputs.parseDecimalInput("0", 2), { ok: false, reason: "zero" });

  assert.equal(inputs.decimalFieldError("실제 원화 결제액 (원)", "1000.50", 0), "실제 원화 결제액은 정수로 입력해주세요.");
  assert.equal(inputs.decimalFieldError("수량", "0.123456789", 8), "수량은 소수 8자리까지 입력할 수 있습니다.");
  assert.equal(inputs.decimalFieldError("단가 (USD)", "1.2.3", 6), "단가는 숫자로 입력해주세요.");
  assert.equal(inputs.decimalFieldError("수수료", "", 2), null, "빈 칸은 오류가 아니다(필수 여부는 폼이 본다)");
  assert.equal(inputs.decimalFieldError("실제 원화 결제액", "1000", 0), null);
  assert.equal(
    inputs.firstDecimalError([["수량", "1", 8], ["실제 원화 결제액", "1000.5", 0]]),
    "실제 원화 결제액은 정수로 입력해주세요."
  );
});

test("음수는 '숫자로 입력해주세요'가 아니라 0 이상(또는 0보다 큼) 안내", () => {
  assert.deepEqual(inputs.parseDecimalInput("-5", 0), { ok: false, reason: "negative" });
  assert.deepEqual(inputs.parseDecimalInput("-0.5", 2), { ok: false, reason: "negative" });
  assert.deepEqual(inputs.parseDecimalInput("-", 2), { ok: false, reason: "format" }, "부호만 있으면 꼴이 틀린 것");

  assert.equal(inputs.decimalFieldError("은퇴 나이", "-5", 0), "은퇴 나이는 0 이상으로 입력해주세요.");
  assert.equal(inputs.decimalFieldError("수량", "-1", 8, false), "수량은 0보다 커야 합니다.");
  assert.equal(inputs.decimalFieldError("단가 (USD)", "-1.5", 6, false), "단가는 0보다 커야 합니다.");
  assert.equal(inputs.decimalFieldError("거래 당시 환율", "-1", 8, false), "거래 당시 환율은 0보다 커야 합니다.");
});

test("조사는 앞말 받침에 맞춘다(은퇴 나이는, 금액은 — 둘 다 적지 않는다)", () => {
  assert.equal(inputs.decimalFieldError("은퇴 나이", "1000.5", 0), "은퇴 나이는 정수로 입력해주세요.");
  assert.equal(inputs.decimalFieldError("은퇴 나이", "1.2.3", 0), "은퇴 나이는 숫자로 입력해주세요.");
  assert.equal(inputs.decimalFieldError("수량", "", 8), null);
  assert.equal(inputs.decimalFieldError("수수료", "x", 2), "수수료는 숫자로 입력해주세요.");
});

// ── 외화 매수 폼 ─────────────────────────────────────────────────────

const usdHoldings = [
  { id: "11111111-0000-4000-8000-000000000001", code: "AAPL", name: "애플", currency: "USD" },
  { id: "11111111-0000-4000-8000-000000000002", code: "7203", name: "도요타", currency: "JPY" },
];

function fxRoute(call: Call) {
  const url = new URL(call.url, "https://x.test");
  if (url.pathname === "/api/fx/rate") {
    const date = url.searchParams.get("date");
    if (date === "2026-12-04") return json({ rate: "1400", rate_date: "2026-12-04", provisional: false });
    return json({ error: "없음", code: "no_quote", nearest_previous_date: "2026-12-04" }, 404);
  }
  if (url.pathname === "/api/purchases") return json({ ok: true, recordId: "r1" }, 201);
  return json({});
}

async function loadFx(prefix: string) {
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "그날 고시 환율 불러오기" }));
  await rtl.waitFor(() => assert.ok(rtl.screen.queryByTestId(`${prefix}-fx-note`)));
}

test("외화 매수: 불러온 뒤 매수일을 바꾸면 환율이 지워지고, 저장 요청에 다른 날 환율이 naver_daily 로 실리지 않는다", async () => {
  handler = fxRoute;
  rtl.render(React.createElement(ForeignPurchaseForm, { holdings: usdHoldings, currencies, onSaved: () => {} }));
  rtl.fireEvent.change(rtl.screen.getByLabelText(/통화/), { target: { value: "USD" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("매수일"), { target: { value: "2026-12-04" } });
  await loadFx("fp");
  const rate = rtl.screen.getByLabelText(/거래 당시 환율/) as HTMLInputElement;
  assert.equal(rate.value, "1400");

  rtl.fireEvent.change(rtl.screen.getByLabelText("매수일"), { target: { value: "2026-12-05" } });
  assert.equal(rate.value, "", "날짜가 바뀌면 불러온 환율을 지운다");

  rtl.fireEvent.change(rtl.screen.getByLabelText("종목 1"), { target: { value: usdHoldings[0].id } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^수량/), { target: { value: "1" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^단가/), { target: { value: "200" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매수 기록 저장" }));
  await rtl.waitFor(() => assert.ok(calls.some((c) => c.url === "/api/purchases")));
  const body = calls.find((c) => c.url === "/api/purchases")!.body!;
  const item = (body.items as Record<string, unknown>[])[0];
  assert.equal(body.date, "2026-12-05");
  assert.equal("fxRate" in item, false);
  assert.equal("fxSource" in item, false);
});

test("외화 매수: 바뀐 날짜로 다시 불러와 404 면 이전에 불러온 값도 지운다, 통화를 바꾸면 직접 입력값도 지운다", async () => {
  handler = fxRoute;
  rtl.render(React.createElement(ForeignPurchaseForm, { holdings: usdHoldings, currencies, onSaved: () => {} }));
  rtl.fireEvent.change(rtl.screen.getByLabelText(/통화/), { target: { value: "USD" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("매수일"), { target: { value: "2026-12-04" } });
  await loadFx("fp");
  const rate = () => (rtl.screen.getByLabelText(/거래 당시 환율/) as HTMLInputElement).value;
  assert.equal(rate(), "1400");
  // 다른 날짜로 바꾸면 지워지고, 그 날짜로 불러오기가 404 여도 예전 값이 되살아나지 않는다
  rtl.fireEvent.change(rtl.screen.getByLabelText("매수일"), { target: { value: "2026-12-06" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "그날 고시 환율 불러오기" }));
  await rtl.waitFor(() => assert.match(rtl.screen.getByTestId("fp-fx-note").textContent ?? "", /이전 고시일은 2026-12-04/));
  assert.equal(rate(), "");

  rtl.fireEvent.change(rtl.screen.getByLabelText(/거래 당시 환율/), { target: { value: "1390" } });
  assert.equal(rate(), "1390");
  rtl.fireEvent.change(rtl.screen.getByLabelText(/통화/), { target: { value: "JPY" } });
  assert.equal(rate(), "");
});

test("외화 매수: 직접 입력한 환율은 출처 user 로 보낸다", async () => {
  handler = fxRoute;
  rtl.render(React.createElement(ForeignPurchaseForm, { holdings: usdHoldings, currencies, onSaved: () => {} }));
  rtl.fireEvent.change(rtl.screen.getByLabelText(/통화/), { target: { value: "USD" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/거래 당시 환율/), { target: { value: "1388.5" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목 1"), { target: { value: usdHoldings[0].id } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^수량/), { target: { value: "0.5" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^단가/), { target: { value: "200" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매수 기록 저장" }));
  await rtl.waitFor(() => assert.ok(calls.some((c) => c.url === "/api/purchases")));
  const item = (calls.find((c) => c.url === "/api/purchases")!.body!.items as Record<string, unknown>[])[0];
  assert.deepEqual([item.fxRate, item.fxSource], ["1388.5", "user"]);
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

test("환율 조회 중 매수일을 바꾸면 늦게 온 이전 응답을 버린다 — 값이 생기지 않고 저장도 막히지 않는다", async () => {
  const slow = deferred<Response>();
  handler = (call) => (call.url.startsWith("/api/fx/rate") ? slow.promise : fxRoute(call));
  rtl.render(React.createElement(ForeignPurchaseForm, { holdings: usdHoldings, currencies, onSaved: () => {} }));
  rtl.fireEvent.change(rtl.screen.getByLabelText(/통화/), { target: { value: "USD" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("매수일"), { target: { value: "2026-12-04" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "그날 고시 환율 불러오기" }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("매수일"), { target: { value: "2026-12-05" } });
  await rtl.act(async () => {
    slow.resolve(json({ rate: "1400", rate_date: "2026-12-04", provisional: false }));
    await slow.promise;
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((rtl.screen.getByLabelText(/거래 당시 환율/) as HTMLInputElement).value, "");
  assert.equal(rtl.screen.queryByTestId("fp-fx-stale"), null);

  rtl.fireEvent.change(rtl.screen.getByLabelText("종목 1"), { target: { value: usdHoldings[0].id } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^수량/), { target: { value: "1" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^단가/), { target: { value: "200" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매수 기록 저장" }));
  await rtl.waitFor(() => assert.ok(calls.some((c) => c.url === "/api/purchases"), "저장이 막히지 않는다"));
  const item = (calls.find((c) => c.url === "/api/purchases")!.body!.items as Record<string, unknown>[])[0];
  assert.equal("fxRate" in item, false);
});

test("환율 조회 중 직접 입력하면 늦게 온 응답이 덮어쓰지 않고, 직접 입력값이 출처 user 로 저장된다", async () => {
  const slow = deferred<Response>();
  handler = (call) => (call.url.startsWith("/api/fx/rate") ? slow.promise : fxRoute(call));
  rtl.render(React.createElement(ForeignPurchaseForm, { holdings: usdHoldings, currencies, onSaved: () => {} }));
  rtl.fireEvent.change(rtl.screen.getByLabelText(/통화/), { target: { value: "USD" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("매수일"), { target: { value: "2026-12-04" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "그날 고시 환율 불러오기" }));
  rtl.fireEvent.change(rtl.screen.getByLabelText(/거래 당시 환율/), { target: { value: "1390" } });
  await rtl.act(async () => {
    slow.resolve(json({ rate: "1400", rate_date: "2026-12-04", provisional: false }));
    await slow.promise;
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((rtl.screen.getByLabelText(/거래 당시 환율/) as HTMLInputElement).value, "1390");

  rtl.fireEvent.change(rtl.screen.getByLabelText("종목 1"), { target: { value: usdHoldings[0].id } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^수량/), { target: { value: "1" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^단가/), { target: { value: "200" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매수 기록 저장" }));
  await rtl.waitFor(() => assert.ok(calls.some((c) => c.url === "/api/purchases")));
  const item = (calls.find((c) => c.url === "/api/purchases")!.body!.items as Record<string, unknown>[])[0];
  assert.deepEqual([item.fxRate, item.fxSource], ["1390", "user"]);
});

function fillPurchase(over: { quantity?: string; settled?: string } = {}) {
  rtl.fireEvent.change(rtl.screen.getByLabelText(/통화/), { target: { value: "USD" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목 1"), { target: { value: usdHoldings[0].id } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^수량/), { target: { value: over.quantity ?? "1" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^단가/), { target: { value: "200" } });
  if (over.settled !== undefined) rtl.fireEvent.change(rtl.screen.getByLabelText(/^실제 원화 결제액/), { target: { value: over.settled } });
}

test("외화 매수: 정수 칸(실제 원화 결제액)에 1000.50 을 넣으면 값을 바꾸지 않고 칸 아래 오류, 저장하지 않는다", async () => {
  handler = fxRoute;
  rtl.render(React.createElement(ForeignPurchaseForm, { holdings: usdHoldings, currencies, onSaved: () => {} }));
  fillPurchase({ settled: "1000.50" });
  const settled = rtl.screen.getByLabelText(/^실제 원화 결제액/) as HTMLInputElement;
  assert.equal(settled.value, "1000.50", "100050 으로 바꾸지 않는다");
  assert.equal(settled.getAttribute("aria-invalid"), "true");
  assert.ok(rtl.screen.getAllByRole("alert").some((el) => el.textContent === "실제 원화 결제액은 정수로 입력해주세요."));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매수 기록 저장" }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.some((c) => c.url === "/api/purchases"), false, "저장 요청을 보내지 않는다");
});

test("외화 매수: 8자리 칸(수량)에 소수 9자리를 넣으면 자르지 않고 오류, 저장하지 않는다", async () => {
  handler = fxRoute;
  rtl.render(React.createElement(ForeignPurchaseForm, { holdings: usdHoldings, currencies, onSaved: () => {} }));
  fillPurchase({ quantity: "0.123456789" });
  assert.equal((rtl.screen.getByLabelText(/^수량/) as HTMLInputElement).value, "0.123456789");
  assert.ok(rtl.screen.getAllByRole("alert").some((el) => el.textContent === "수량은 소수 8자리까지 입력할 수 있습니다."));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매수 기록 저장" }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.some((c) => c.url === "/api/purchases"), false);
});

test("외화 매수: 환율 칸에 소수 9자리면 오류, 저장하지 않는다", async () => {
  handler = fxRoute;
  rtl.render(React.createElement(ForeignPurchaseForm, { holdings: usdHoldings, currencies, onSaved: () => {} }));
  fillPurchase();
  rtl.fireEvent.change(rtl.screen.getByLabelText(/거래 당시 환율/), { target: { value: "1388.123456789" } });
  assert.equal((rtl.screen.getByLabelText(/거래 당시 환율/) as HTMLInputElement).value, "1388.123456789");
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매수 기록 저장" }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.some((c) => c.url === "/api/purchases"), false);
  assert.ok(rtl.screen.getAllByRole("alert").some((el) => el.textContent === "거래 당시 환율은 소수 8자리까지 입력할 수 있습니다."));
});

test("외화 매수: 쉼표 1,000 은 1000 으로 받아 그대로 저장한다", async () => {
  handler = fxRoute;
  rtl.render(React.createElement(ForeignPurchaseForm, { holdings: usdHoldings, currencies, onSaved: () => {} }));
  fillPurchase({ settled: "1,000" });
  assert.equal((rtl.screen.getByLabelText(/^실제 원화 결제액/) as HTMLInputElement).value, "1000");
  assert.equal(rtl.screen.queryAllByRole("alert").length, 0);
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매수 기록 저장" }));
  await rtl.waitFor(() => assert.ok(calls.some((c) => c.url === "/api/purchases")));
  const item = (calls.find((c) => c.url === "/api/purchases")!.body!.items as Record<string, unknown>[])[0];
  assert.equal(item.settledKrw, "1000");
});

// ── 배당: requestKey ──────────────────────────────────────────────────

const usdDividendHolding = { id: "22222222-0000-4000-8000-000000000001", code: "AAPL", name: "애플", category: "주식", shares: null, currency: "USD", shares_dec: "2" };

test("외화 배당: 응답을 못 받고 다시 시도하면 같은 requestKey, 저장 성공 뒤 다음 입력은 새 키", async () => {
  let failNext = true;
  handler = (call) => {
    if (call.url === "/api/dividends" && call.method === "POST") {
      if (failNext) {
        failNext = false;
        throw new TypeError("Failed to fetch");
      }
      return json({ id: "d1" }, 201);
    }
    if (call.url === "/api/dividends") return json([]);
    return json({});
  };
  rtl.render(React.createElement(DividendClient, {
    holdings: [usdDividendHolding], initialDividends: [], userId: "u", foreignWritesEnabled: true, currencies,
  }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: usdDividendHolding.id } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/세후 배당금/), { target: { value: "0.85" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당금 추가" }));
  await rtl.waitFor(() => assert.ok(rtl.screen.getByRole("button", { name: "다시 시도" })));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "다시 시도" }));
  await rtl.waitFor(() => assert.equal(calls.filter((c) => c.method === "POST").length, 2));
  const posts = () => calls.filter((c) => c.method === "POST").map((c) => c.body!);
  assert.equal(posts()[0].mode, "add");
  assert.equal(posts()[1].requestKey, posts()[0].requestKey, "재시도는 같은 키");

  // 성공 뒤 같은 값으로 새 배당을 다시 적으면 다른 키(새 입력 작업)
  await rtl.waitFor(() => assert.equal((rtl.screen.getByLabelText("종목") as HTMLSelectElement).value, ""));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: usdDividendHolding.id } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/세후 배당금/), { target: { value: "0.85" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당금 추가" }));
  await rtl.waitFor(() => assert.equal(posts().length, 3));
  assert.notEqual(posts()[2].requestKey, posts()[0].requestKey);
});

test("원화 배당 '새 기록으로 추가': 재시도는 같은 키, 금액을 바꾸면 다른 키", async () => {
  const krw = { id: "33333333-0000-4000-8000-000000000001", code: "069500", name: "KODEX 200", category: "주식", shares: 10, currency: "KRW", shares_dec: "10" };
  const today = new Date().toISOString().split("T")[0];
  const existing = { id: "d0", holding_id: krw.id, amount: 1000, date: today, memo: null, created_at: "", holding_name: krw.name, holding_code: krw.code };
  handler = (call) => {
    if (call.method === "POST") throw new TypeError("Failed to fetch");
    return json([]);
  };
  rtl.render(React.createElement(DividendClient, { holdings: [krw], initialDividends: [existing], userId: "u", currencies }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: krw.id } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("배당금액 (원)"), { target: { value: "1500" } });
  rtl.fireEvent.click(rtl.screen.getByRole("checkbox"));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당금 추가" }));
  await rtl.waitFor(() => assert.ok(rtl.screen.getByRole("button", { name: "다시 시도" })));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "다시 시도" }));
  await rtl.waitFor(() => assert.equal(calls.filter((c) => c.method === "POST").length, 2));
  rtl.fireEvent.change(rtl.screen.getByLabelText("배당금액 (원)"), { target: { value: "1600" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당금 추가" }));
  await rtl.waitFor(() => assert.equal(calls.filter((c) => c.method === "POST").length, 3));
  const keys = calls.filter((c) => c.method === "POST").map((c) => c.body!.requestKey);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[2], keys[0]);
  assert.ok(keys.every((k) => typeof k === "string"));
});

test("외화 배당: 지급일을 바꾸면 불러온 지급일 환율이 지워진다", async () => {
  handler = fxRoute;
  rtl.render(React.createElement(DividendClient, {
    holdings: [usdDividendHolding], initialDividends: [], userId: "u", foreignWritesEnabled: true, currencies,
  }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: usdDividendHolding.id } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("날짜"), { target: { value: "2026-12-04" } });
  await loadFx("dividend");
  const rate = rtl.screen.getByLabelText(/지급일 환율/) as HTMLInputElement;
  assert.equal(rate.value, "1400");
  rtl.fireEvent.change(rtl.screen.getByLabelText("날짜"), { target: { value: "2026-12-03" } });
  assert.equal(rate.value, "");
});

test("외화 배당: 실제 원화 입금액 1000.50 은 오류로 막고 저장하지 않는다", async () => {
  handler = (call) => (call.url === "/api/dividends" && call.method === "POST" ? json({ id: "d1" }, 201) : json([]));
  rtl.render(React.createElement(DividendClient, {
    holdings: [usdDividendHolding], initialDividends: [], userId: "u", foreignWritesEnabled: true, currencies,
  }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: usdDividendHolding.id } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/세후 배당금/), { target: { value: "0.85" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/실제 원화 입금액/), { target: { value: "1000.50" } });
  assert.equal((rtl.screen.getByLabelText(/실제 원화 입금액/) as HTMLInputElement).value, "1000.50");
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당금 추가" }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.some((c) => c.method === "POST"), false);
  assert.match(document.body.textContent ?? "", /실제 원화 입금액은 정수로 입력해주세요\./);
});

// ── 손익: 환율 없는 외화 보유 ─────────────────────────────────────────

function usdValuation(over: Partial<HoldingValuationFields> = {}): HoldingValuationFields {
  return {
    currency_code: "USD", shares_dec: "2", current_price_original: "210.5", avg_price_original: "200", market_value_original: "421",
    total_cost_original: "400", market_value_krw: null, cost_krw: null, price_pnl_krw: null, fx_pnl_krw: null, fee_other_krw: null,
    cost_at_trade_fx_krw: null, cost_krw_basis: null, fx_rate: null, fx_status: "unavailable", fx_as_of: null, fx_is_stale: false,
    valuation_included: false, ...over,
  };
}

test("손익: 환율 없는 외화 보유의 수익률은 '알 수 없음'(0.00% 아님), 합계는 부분 합계 표시", () => {
  const holdings: Holding[] = [
    { id: "k1", user_id: "u", code: "069500", name: "KODEX 200", category: "주식", sub_category: "국장", current_price: 11000, shares: 10,
      target_pct: 50, expense_ratio: 0, created_at: "", updated_at: "" },
    { id: "f1", user_id: "u", code: "AAPL", name: "애플", category: "주식", sub_category: "미장", current_price: 0, shares: 2,
      target_pct: 50, expense_ratio: 0, created_at: "", updated_at: "", valuation: usdValuation() },
  ];
  const costBases = [{ id: "c1", user_id: "u", holding_id: "k1", total_cost: 100000, total_shares: 10, updated_at: "" }];
  rtl.render(React.createElement(PnLClient, {
    holdings, costBases, purchaseRecords: [], totalDividend: 0,
    valuationNotice: { excludedHoldingCount: 1, dividendIncomplete: false, currencies },
  }));
  const text = document.body.textContent ?? "";
  assert.ok(rtl.screen.getByTestId("pnl-partial"));
  assert.match(text, /알 수 없음/);
  assert.match(text, /일부 환율 없음/);
  // 원화 종목은 그대로 +10.00%
  assert.match(text, /\+10\.00%/);
  assert.doesNotMatch(text, /(^|[^0-9])[+-]?0\.00%/, "환율 없는 보유를 0.00% 로 그리지 않는다");
});

test("손익: 원화만 있으면 부분 합계 표시가 없다", () => {
  const holdings: Holding[] = [
    { id: "k1", user_id: "u", code: "069500", name: "KODEX 200", category: "주식", sub_category: "국장", current_price: 11000, shares: 10,
      target_pct: 100, expense_ratio: 0, created_at: "", updated_at: "" },
  ];
  rtl.render(React.createElement(PnLClient, {
    holdings, costBases: [{ id: "c1", user_id: "u", holding_id: "k1", total_cost: 100000, total_shares: 10, updated_at: "" }],
    purchaseRecords: [], totalDividend: 0,
  }));
  assert.equal(rtl.screen.queryByTestId("pnl-partial"), null);
  assert.doesNotMatch(document.body.textContent ?? "", /알 수 없음|일부 환율 없음/);
});

test("외화 매수 제출 오류: 칸 아래 오류를 상태 줄에 또 쓰지 않고 첫 오류 칸으로 포커스를 옮긴다(요청 안 보냄)", () => {
  handler = fxRoute;
  rtl.render(React.createElement(ForeignPurchaseForm, { holdings: usdHoldings, currencies, onSaved: () => {} }));
  rtl.fireEvent.change(rtl.screen.getByLabelText(/통화/), { target: { value: "USD" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목 1"), { target: { value: usdHoldings[0].id } });
  const qty = rtl.screen.getByLabelText(/^수량/) as HTMLInputElement;
  rtl.fireEvent.change(qty, { target: { value: "0.123456789" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^단가/), { target: { value: "200" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매수 기록 저장" }));
  const text = document.getElementById(qty.id + "-error")?.textContent ?? "";
  assert.match(text, /소수 8자리/);
  assert.equal(Array.from(document.querySelectorAll("p")).filter((p) => p.textContent === text).length, 1);
  assert.equal(document.activeElement, qty);
  assert.ok(!calls.some((c) => c.url === "/api/purchases"));
});
