// 다중 통화 화면: 외화 보유 카드(원본 통화 보기·손익 3분할·환율 없음/기준일), 원화 보유는 바뀌지 않음, 요약 3분할
import test, { before, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";
import type { HoldingWithPnL } from "@/types";
import type { HoldingValuationFields } from "@/lib/valuation";

let rtl: typeof import("@testing-library/react");
let HoldingCard: typeof import("@/components/portfolio/holding-card").HoldingCard;
let money: typeof import("@/components/portfolio/money");
let SummaryHeader: typeof import("@/components/portfolio/summary-header").SummaryHeader;
let React: typeof import("react");

before(async () => {
  setupDom();
  rtl = await import("@testing-library/react");
  React = await import("react");
  ({ HoldingCard } = await import("@/components/portfolio/holding-card"));
  money = await import("@/components/portfolio/money");
  ({ SummaryHeader } = await import("@/components/portfolio/summary-header"));
});

beforeEach(() => rtl.cleanup());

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

function withMoney(node: React.ReactNode) {
  return React.createElement(money.MoneyProvider, { currencies }, node, React.createElement(money.CurrencyModeToggle, { show: true }));
}

test("외화 보유: 원화 보기(기본)는 원화 평가액, 원본 통화 보기는 USD 평가액·평단, 손익 3분할, 매매 대신 안내", () => {
  rtl.render(withMoney(React.createElement(HoldingCard, { holding: holding() })));
  const value = rtl.screen.getByTestId("holding-value");
  assert.match(value.textContent ?? "", /73\.7만|736,750|원/);
  const split = rtl.screen.getByTestId("pnl-split").textContent ?? "";
  assert.match(split, /주가/);
  assert.match(split, /환율/);
  assert.match(split, /수수료·기타/);
  assert.match(split, /36,750/);
  assert.match(split, /50,000/);
  assert.match(split, /-₩?1,000|−|-1,000/);
  assert.ok(rtl.screen.getByTestId("foreign-trade-note"));
  assert.equal(rtl.screen.queryByText("매도 기록"), null);

  rtl.fireEvent.click(rtl.screen.getByRole("radio", { name: "원본 통화로 보기" }));
  assert.match(rtl.screen.getByTestId("holding-value").textContent ?? "", /526\.25/);
  assert.match(document.body.textContent ?? "", /\$?200\.00/);
});

test("외화 보유: 환율 손익·수수료를 모르면 '알 수 없음', 환율이 없으면 '환율 없음', 오래된 환율은 기준일", () => {
  rtl.render(withMoney(React.createElement(HoldingCard, { holding: holding({ valuation: usdValuation({ fx_pnl_krw: null, fee_other_krw: null }) }) })));
  const split = rtl.screen.getByTestId("pnl-split").textContent ?? "";
  assert.equal((split.match(/알 수 없음/g) ?? []).length, 2);
  rtl.cleanup();

  rtl.render(withMoney(React.createElement(HoldingCard, {
    holding: holding({ total_cost: 0, current_value: 0, profit_loss: 0,
      valuation: usdValuation({ valuation_included: false, fx_status: "unavailable", market_value_krw: null, price_pnl_krw: null }) }),
  })));
  assert.equal(rtl.screen.getByTestId("holding-value").textContent, "환율 없음");
  assert.equal(rtl.screen.getByTestId("fx-note").textContent, "환율 없음");
  assert.equal(rtl.screen.queryByTestId("pnl-split"), null);
  rtl.cleanup();

  rtl.render(withMoney(React.createElement(HoldingCard, { holding: holding({ valuation: usdValuation({ fx_status: "stored", fx_is_stale: true }) }) })));
  assert.equal(rtl.screen.getByTestId("fx-note").textContent, "12월 4일 환율 기준");
});

test("원화 보유: 손익 3분할·환율 안내·외화 안내가 없다(기존 화면 그대로)", () => {
  rtl.render(withMoney(React.createElement(HoldingCard, {
    holding: holding({ code: "069500", name: "KODEX 200", valuation: undefined, current_price: 10000, shares: 10 }),
  })));
  assert.equal(rtl.screen.queryByTestId("pnl-split"), null);
  assert.equal(rtl.screen.queryByTestId("fx-note"), null);
  assert.equal(rtl.screen.queryByTestId("foreign-trade-note"), null);
  assert.ok(rtl.screen.getByText("매도 기록"));
});

test("요약: 외화가 있으면 합계 3분할(null 은 알 수 없음)과 부분 합계 표시, 없으면 둘 다 없음", () => {
  const base = { totalValue: 1000000, totalCost: 900000, totalDividend: 0, monthlyBudget: 0, onRefresh: () => {}, isRefreshing: false };
  rtl.render(withMoney(React.createElement(SummaryHeader, { ...base, pnlSplit: { price: 36750, fx: null, feeOther: 1000 }, partialTotal: true })));
  assert.match(rtl.screen.getByTestId("total-pnl-split").textContent ?? "", /알 수 없음/);
  assert.ok(rtl.screen.getByTestId("partial-total"));
  rtl.cleanup();
  rtl.render(withMoney(React.createElement(SummaryHeader, base)));
  assert.equal(rtl.screen.queryByTestId("total-pnl-split"), null);
  assert.equal(rtl.screen.queryByTestId("partial-total"), null);
});

test("CurrencyModeToggle: show=false 면 그리지 않는다", () => {
  rtl.render(React.createElement(money.MoneyProvider, { currencies }, React.createElement(money.CurrencyModeToggle, { show: false })));
  assert.equal(rtl.screen.queryByTestId("currency-mode"), null);
});
