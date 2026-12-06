// 외화 보유 카드의 즉시 매수·매도 기록: 요청 본문(서버 foreignTrade 계약)·검증·플래그·저장 뒤 콜백
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";
import type { HoldingWithPnL } from "@/types";
import type { HoldingValuationFields } from "@/lib/valuation";
import type { ForeignTradeDraft } from "@/components/portfolio/foreign-trade-form";

let rtl: typeof import("@testing-library/react");
let React: typeof import("react");
let HoldingCard: typeof import("@/components/portfolio/holding-card").HoldingCard;
let money: typeof import("@/components/portfolio/money");
let form: typeof import("@/components/portfolio/foreign-trade-form");
let inputs: typeof import("@/components/portfolio/foreign-inputs");

const realFetch = globalThis.fetch;
let fetchCalls: { url: string; body: unknown }[] = [];
let tradeResponse: { status: number; body: unknown } = { status: 200, body: {} };

before(async () => {
  setupDom();
  rtl = await import("@testing-library/react");
  React = await import("react");
  ({ HoldingCard } = await import("@/components/portfolio/holding-card"));
  money = await import("@/components/portfolio/money");
  form = await import("@/components/portfolio/foreign-trade-form");
  inputs = await import("@/components/portfolio/foreign-inputs");
});

after(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  rtl.cleanup();
  fetchCalls = [];
  tradeResponse = {
    status: 200,
    body: { ok: true, action: "sell", holding: { id: "h1", shares: null }, costBasis: null, foreign: { shares: "1.5" } },
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    fetchCalls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.startsWith("/api/fx/rate")) {
      return new Response(JSON.stringify({ rate: "1385.5", rate_date: "2026-12-04", provisional: false }), { status: 200 });
    }
    return new Response(JSON.stringify(tradeResponse.body), { status: tradeResponse.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});

const currencies = [
  { code: "KRW", minor_unit: 0, name: "원", symbol: "₩" },
  { code: "USD", minor_unit: 2, name: "달러", symbol: "$" },
];

function usdValuation(over: Partial<HoldingValuationFields> = {}): HoldingValuationFields {
  return {
    currency_code: "USD", shares_dec: "2.5", current_price_original: "210.5", avg_price_original: "200", market_value_original: "526.25",
    total_cost_original: "500", market_value_krw: "736750", cost_krw: "651000", price_pnl_krw: 36750, fx_pnl_krw: 50000, fee_other_krw: 1000,
    cost_at_trade_fx_krw: "650000", cost_krw_basis: "settled", fx_rate: "1400", fx_status: "fresh", fx_as_of: "2026-12-04T07:28:33Z",
    fx_is_stale: false, valuation_included: true, ...over,
  };
}

function holding(over: Partial<HoldingWithPnL> = {}): HoldingWithPnL {
  return {
    id: "h1", user_id: "u", account_id: "a", code: "AAPL", name: "애플", category: "주식", sub_category: "미장",
    current_price: 294700, shares: 2.5, target_pct: 50, expense_ratio: 0, created_at: "", updated_at: "",
    total_cost: 651000, avg_price: 260400, current_value: 736750, profit_loss: 85750, profit_loss_pct: 13.2, actual_pct: 50,
    valuation: usdValuation(), ...over,
  };
}

function renderCard(opts: { enabled?: boolean; h?: HoldingWithPnL; onTradeComplete?: (r: unknown) => void; cur?: typeof currencies } = {}) {
  return rtl.render(
    React.createElement(
      money.MoneyProvider,
      { currencies: opts.cur ?? currencies, foreignWritesEnabled: opts.enabled ?? true },
      React.createElement(HoldingCard, { holding: opts.h ?? holding(), onTradeComplete: opts.onTradeComplete })
    )
  );
}

function draft(over: Partial<ForeignTradeDraft> = {}): ForeignTradeDraft {
  return {
    holdingId: "h1", action: "sell", currency: "USD", minorUnit: 2, sharesDec: "2.5", date: "2026-12-04",
    quantity: "1", price: "210.5", fee: "", settledKrw: "", fx: inputs.EMPTY_FX, ...over,
  };
}

// ── buildForeignTradeBody ─────────────────────────────────────────────
test("본문: 필수 값만 있으면 선택 값(환율·결제액·수수료)은 보내지 않는다 — 문자열 그대로", () => {
  const r = form.buildForeignTradeBody(draft({ quantity: "0.12345678", price: "210.123456" }));
  assert.ok(r.ok);
  assert.deepEqual(r.body, {
    holdingId: "h1", action: "sell", quantity: "0.12345678", price: "210.123456", date: "2026-12-04", currency: "USD",
  });
});

test("본문: 직접 입력 환율은 fxSource user, 불러온 환율은 naver_daily, 결제액·수수료는 문자열 그대로", () => {
  const manual = form.buildForeignTradeBody(draft({ fx: inputs.manualFx("1390.12"), settledKrw: "290000", fee: "1.25" }));
  assert.ok(manual.ok);
  assert.deepEqual(manual.body, {
    holdingId: "h1", action: "sell", quantity: "1", price: "210.5", date: "2026-12-04", currency: "USD",
    fxRate: "1390.12", fxSource: "user", settledKrw: "290000", fee: "1.25",
  });
  const loaded = form.buildForeignTradeBody(
    draft({ action: "buy", fx: { rate: "1385.5", source: "naver_daily", currency: "USD", date: "2026-12-04" } })
  );
  assert.ok(loaded.ok);
  assert.equal(loaded.body.action, "buy");
  assert.equal(loaded.body.fxRate, "1385.5");
  assert.equal(loaded.body.fxSource, "naver_daily");
});

test("검증: 보유 수량 초과 매도는 막고(Decimal 비교), 같은 수량·매수는 통과", () => {
  assert.deepEqual(form.buildForeignTradeBody(draft({ quantity: "2.50000001" })), { ok: false, message: "보유 수량보다 많이 매도할 수 없습니다." });
  assert.ok(form.buildForeignTradeBody(draft({ quantity: "2.5" })).ok);
  // 부동소수점이면 0.1+0.2 류 오차가 날 수 있는 값도 정확히 비교한다
  assert.ok(form.buildForeignTradeBody(draft({ sharesDec: "0.3", quantity: "0.3" })).ok);
  assert.ok(form.buildForeignTradeBody(draft({ action: "buy", quantity: "100" })).ok);
});

test("검증: 수량·단가 0·자릿수 초과, 수수료 통화 자릿수 초과, 결제액 소수, 날짜 없음, 불러온 환율의 날짜가 바뀜", () => {
  const msg = (d: Partial<ForeignTradeDraft>) => {
    const r = form.buildForeignTradeBody(draft(d));
    assert.equal(r.ok, false);
    return (r as { message: string }).message;
  };
  assert.match(msg({ quantity: "0" }), /수량/);
  assert.match(msg({ quantity: "0.123456789" }), /소수 8자리/);
  assert.match(msg({ price: "0" }), /단가\(USD\)/);
  assert.match(msg({ price: "1.1234567" }), /소수 6자리/);
  assert.match(msg({ fee: "1.234" }), /수수료.*소수 2자리/);
  assert.match(msg({ fee: "1.5", minorUnit: 0, currency: "JPY" }), /수수료.*정수/);
  assert.match(msg({ settledKrw: "1000.5" }), /수령액.*정수/);
  assert.match(msg({ date: "" }), /매도일/);
  assert.equal(
    msg({ fx: { rate: "1385.5", source: "naver_daily", currency: "USD", date: "2026-12-03" } }),
    inputs.STALE_FX_MESSAGE
  );
});

test("검증(재현): 환율 칸이 자릿수 초과·꼴이 틀리면 본문을 만들지 않는다(POST 안 보냄)", () => {
  const over = form.buildForeignTradeBody(draft({ fx: inputs.manualFx("1388.123456789") }));
  assert.equal(over.ok, false);
  assert.match((over as { message: string }).message, /환율.*소수 8자리/);
  const twoDots = form.buildForeignTradeBody(draft({ fx: inputs.manualFx("1388.1.2") }));
  assert.equal(twoDots.ok, false);
  assert.match((twoDots as { message: string }).message, /환율.*숫자/);
  assert.equal(form.buildForeignTradeBody(draft({ quantity: "1.2.3" })).ok, false);
  assert.equal(form.buildForeignTradeBody(draft({ price: "12a" })).ok, false);
});

test("검증(재현): 끝의 0 은 자릿수로 세지 않는다 — 공통 검사·서버와 같게 받는다(값은 그대로 보냄)", () => {
  const r = form.buildForeignTradeBody(
    draft({ quantity: "1.000000000", price: "200.0000000", fee: "1.000", settledKrw: "290000.0", fx: inputs.manualFx("1388.1234567800") })
  );
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.body.quantity, "1.000000000");
  assert.equal(r.body.price, "200.0000000");
  assert.equal(r.body.fee, "1.000");
  assert.equal(r.body.fxRate, "1388.1234567800");
  const jpy = form.buildForeignTradeBody(draft({ fee: "15.00", minorUnit: 0, currency: "JPY" }));
  assert.ok(jpy.ok);
});

// ── 카드 화면 ────────────────────────────────────────────────────────
test("카드: 외화 입력 플래그가 꺼져 있으면 매매 버튼 없이 안내만", () => {
  renderCard({ enabled: false });
  assert.ok(rtl.screen.getByTestId("foreign-trade-note"));
  assert.equal(rtl.screen.queryByText("매도 기록"), null);
});

test("카드: 설정에 통화 자릿수가 없으면 지어내지 않고 안내만", () => {
  renderCard({ cur: [currencies[0]] });
  assert.ok(rtl.screen.getByTestId("foreign-trade-note"));
  assert.equal(rtl.screen.queryByText("매도 기록"), null);
});

test("카드: 보유 수량 0 이면 매도 버튼이 꺼진다", () => {
  renderCard({ h: holding({ valuation: usdValuation({ shares_dec: "0" }) }) });
  assert.equal((rtl.screen.getByRole("button", { name: "매도 기록" }) as HTMLButtonElement).disabled, true);
});

test("카드: 외화 매도 — 보유 초과는 요청하지 않고, 정상 입력은 /api/trades 외화 본문으로 보내고 저장 뒤 콜백(foreign 포함)", async () => {
  const completed: unknown[] = [];
  renderCard({ onTradeComplete: (r) => completed.push(r) });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매도 기록" }));
  const prefix = "ft-sell-h1";
  rtl.fireEvent.change(document.getElementById(`${prefix}-date`)!, { target: { value: "2026-12-04" } });
  rtl.fireEvent.change(document.getElementById(`${prefix}-quantity`)!, { target: { value: "3" } });
  rtl.fireEvent.change(document.getElementById(`${prefix}-price`)!, { target: { value: "220.25" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매도 기록 저장" }));
  assert.ok(await rtl.screen.findByText("보유 수량보다 많이 매도할 수 없습니다."));
  assert.equal(fetchCalls.length, 0);

  rtl.fireEvent.change(document.getElementById(`${prefix}-quantity`)!, { target: { value: "1.5" } });
  rtl.fireEvent.change(document.getElementById(`${prefix}-fx-rate`)!, { target: { value: "1,390.5" } });
  rtl.fireEvent.change(document.getElementById(`${prefix}-fee`)!, { target: { value: "0.99" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매도 기록 저장" }));
  assert.ok(await rtl.screen.findByText("매도 반영 완료"));
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, "/api/trades");
  assert.deepEqual(fetchCalls[0].body, {
    holdingId: "h1", action: "sell", quantity: "1.5", price: "220.25", date: "2026-12-04", currency: "USD",
    fxRate: "1390.5", fxSource: "user", fee: "0.99",
  });
  assert.equal(completed.length, 1);
  assert.deepEqual((completed[0] as { foreign: unknown }).foreign, { shares: "1.5" });
});

test("카드: 서버 오류(409 등)는 메시지를 보이고 폼을 유지한다", async () => {
  tradeResponse = { status: 409, body: { error: "보유 수량보다 많이 매도할 수 없습니다.", shares: "1" } };
  const completed: unknown[] = [];
  renderCard({ onTradeComplete: (r) => completed.push(r) });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매도 기록" }));
  rtl.fireEvent.change(document.getElementById("ft-sell-h1-quantity")!, { target: { value: "2" } });
  rtl.fireEvent.change(document.getElementById("ft-sell-h1-price")!, { target: { value: "200" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매도 기록 저장" }));
  assert.match((await rtl.screen.findByTestId("foreign-sell-status")).textContent ?? "", /보유 수량보다/);
  assert.equal(completed.length, 0);
  assert.ok(rtl.screen.getByTestId("foreign-sell-form"));
});

test("카드: 외화 매수도 같은 폼 — 불러온 환율(naver_daily)·결제액을 보내고, 날짜가 바뀌면 불러온 환율을 지운다", async () => {
  tradeResponse = { status: 200, body: { ok: true, action: "buy", holding: { id: "h1" }, costBasis: null, foreign: {} } };
  renderCard();
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매수 기록" }));
  const prefix = "ft-buy-h1";
  rtl.fireEvent.change(document.getElementById(`${prefix}-date`)!, { target: { value: "2026-12-04" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "그날 고시 환율 불러오기" }));
  await rtl.waitFor(() => assert.equal((document.getElementById(`${prefix}-fx-rate`) as HTMLInputElement).value, "1385.5"));
  assert.equal(fetchCalls[0].url, "/api/fx/rate?base=USD&date=2026-12-04");

  // 날짜를 바꾸면 불러온 값은 지워진다
  rtl.fireEvent.change(document.getElementById(`${prefix}-date`)!, { target: { value: "2026-12-03" } });
  assert.equal((document.getElementById(`${prefix}-fx-rate`) as HTMLInputElement).value, "");
  rtl.fireEvent.change(document.getElementById(`${prefix}-date`)!, { target: { value: "2026-12-04" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "그날 고시 환율 불러오기" }));
  await rtl.waitFor(() => assert.equal((document.getElementById(`${prefix}-fx-rate`) as HTMLInputElement).value, "1385.5"));

  rtl.fireEvent.change(document.getElementById(`${prefix}-quantity`)!, { target: { value: "10" } });
  rtl.fireEvent.change(document.getElementById(`${prefix}-price`)!, { target: { value: "200" } });
  rtl.fireEvent.change(document.getElementById(`${prefix}-settled`)!, { target: { value: "2771000" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매수 기록 저장" }));
  assert.ok(await rtl.screen.findByText("매수 반영 완료"));
  const trade = fetchCalls.find((c) => c.url === "/api/trades");
  assert.deepEqual(trade?.body, {
    holdingId: "h1", action: "buy", quantity: "10", price: "200", date: "2026-12-04", currency: "USD",
    fxRate: "1385.5", fxSource: "naver_daily", settledKrw: "2771000",
  });
});

// ── 저장 중 중복 제출 막기(PR #108 교차 리뷰 P1) ─────────────────────────
function holdTradeResponse() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "/api/trades") {
      fetchCalls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      await gate;
      return new Response(JSON.stringify(tradeResponse.body), { status: tradeResponse.status, headers: { "content-type": "application/json" } });
    }
    return prev(input, init);
  }) as typeof fetch;
  return release;
}

test("카드: 저장 중에는 매수·매도 전환·취소가 막혀 같은 거래를 다시 제출할 수 없고, 응답 뒤에 풀린다", async () => {
  const release = holdTradeResponse();
  const completed: unknown[] = [];
  renderCard({ onTradeComplete: (r) => completed.push(r) });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매도 기록" }));
  rtl.fireEvent.change(document.getElementById("ft-sell-h1-quantity")!, { target: { value: "1" } });
  rtl.fireEvent.change(document.getElementById("ft-sell-h1-price")!, { target: { value: "200" } });
  const save = rtl.screen.getByRole("button", { name: "매도 기록 저장" });
  rtl.fireEvent.click(save);
  rtl.fireEvent.click(save); // 같은 렌더 안의 연속 클릭
  await rtl.screen.findByRole("button", { name: "저장 중" });

  const buy = rtl.screen.getByRole("button", { name: "매수 기록" }) as HTMLButtonElement;
  const sell = rtl.screen.getByRole("button", { name: "매도 기록" }) as HTMLButtonElement;
  const cancel = rtl.screen.getByRole("button", { name: "취소" }) as HTMLButtonElement;
  assert.equal(buy.disabled, true);
  assert.equal(sell.disabled, true);
  assert.equal(cancel.disabled, true);
  // 막힌 버튼을 눌러도 폼이 닫히거나 바뀌지 않는다(새 폼으로 다시 제출 불가)
  rtl.fireEvent.click(sell);
  rtl.fireEvent.click(buy);
  rtl.fireEvent.click(cancel);
  assert.ok(rtl.screen.getByTestId("foreign-sell-form"));
  assert.equal(rtl.screen.queryByTestId("foreign-buy-form"), null);
  assert.equal(fetchCalls.filter((c) => c.url === "/api/trades").length, 1);

  release();
  assert.ok(await rtl.screen.findByText("매도 반영 완료"));
  assert.equal(completed.length, 1);
  assert.equal(rtl.screen.queryByTestId("foreign-sell-form"), null);
  assert.equal((rtl.screen.getByRole("button", { name: "매수 기록" }) as HTMLButtonElement).disabled, false);
  assert.equal(fetchCalls.filter((c) => c.url === "/api/trades").length, 1);
});

test("폼: 사라진 폼의 늦은 응답은 onSaved 를 부르지 않는다(새로 연 폼에 영향 없음), 저장 상태는 풀린다", async () => {
  const release = holdTradeResponse();
  const saved: unknown[] = [];
  const savingLog: boolean[] = [];
  const view = rtl.render(
    React.createElement(form.ForeignTradeForm, {
      holdingId: "h1", holdingName: "애플", action: "sell", currency: "USD", minorUnit: 2, sharesDec: "2.5",
      onSaved: (r) => saved.push(r), onCancel: () => {}, onSavingChange: (s) => savingLog.push(s),
    })
  );
  rtl.fireEvent.change(document.getElementById("ft-sell-h1-quantity")!, { target: { value: "1" } });
  rtl.fireEvent.change(document.getElementById("ft-sell-h1-price")!, { target: { value: "200" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매도 기록 저장" }));
  await rtl.screen.findByRole("button", { name: "저장 중" });
  view.unmount();
  release();
  await rtl.waitFor(() => assert.deepEqual(savingLog, [true, false]));
  assert.equal(saved.length, 0);
});

// ── 제출 오류 중복 표시(칸 아래 + 상태 줄) ───────────────────────────────
test("제출 오류: 칸 아래에 보이는 오류는 상태 줄에 같은 문구로 또 쓰지 않고, 첫 오류 칸으로 포커스를 옮긴다", async () => {
  renderCard();
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매도 기록" }));
  const prefix = "ft-sell-h1";
  rtl.fireEvent.change(document.getElementById(`${prefix}-quantity`)!, { target: { value: "0.123456789" } });
  rtl.fireEvent.change(document.getElementById(`${prefix}-price`)!, { target: { value: "200" } });
  rtl.fireEvent.change(document.getElementById(`${prefix}-fee`)!, { target: { value: "1.234" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매도 기록 저장" }));

  const fieldError = document.getElementById(`${prefix}-quantity-error`);
  assert.ok(fieldError, "칸 아래 오류");
  const text = fieldError.textContent ?? "";
  assert.match(text, /소수 8자리/);
  // 같은 문구가 화면에 한 번만 있다
  const sameText = Array.from(document.querySelectorAll("p")).filter((p) => p.textContent === text);
  assert.equal(sameText.length, 1);
  // 상태 줄은 짧은 안내만(또는 없음) — 칸 오류 문구를 되풀이하지 않는다
  const status = document.querySelector('[data-testid="foreign-sell-status"]');
  assert.ok(!status || status.textContent !== text);
  assert.equal(document.activeElement, document.getElementById(`${prefix}-quantity`));
  assert.equal(fetchCalls.length, 0);
});

test("제출 오류: 칸 아래에 없는 오류(보유 초과)는 상태 줄에 그대로 보이고 수량 칸으로 포커스가 간다", async () => {
  renderCard();
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매도 기록" }));
  const prefix = "ft-sell-h1";
  rtl.fireEvent.change(document.getElementById(`${prefix}-quantity`)!, { target: { value: "3" } });
  rtl.fireEvent.change(document.getElementById(`${prefix}-price`)!, { target: { value: "200" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "매도 기록 저장" }));
  assert.match((await rtl.screen.findByTestId("foreign-sell-status")).textContent ?? "", /보유 수량보다 많이 매도할 수 없습니다/);
  assert.equal(document.activeElement, document.getElementById(`${prefix}-quantity`));
});
