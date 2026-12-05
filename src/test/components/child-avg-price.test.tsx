// 자녀 계좌 상세 보유 목록의 평균단가 — 국내는 원화, 해외는 원본 통화(valuation.avg_price_original), 모르면 "알 수 없음"
import test, { before, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";
import type { HoldingValuationFields } from "@/lib/valuation";

let rtl: typeof import("@testing-library/react");
let React: typeof import("react");
let ChildDetailClient: typeof import("@/app/dashboard/children/[id]/child-detail-client").ChildDetailClient;
let domesticAvgPriceLabel: typeof import("@/app/dashboard/children/[id]/child-detail-client").domesticAvgPriceLabel;

before(async () => {
  setupDom();
  rtl = await import("@testing-library/react");
  React = await import("react");
  ({ ChildDetailClient, domesticAvgPriceLabel } = await import("@/app/dashboard/children/[id]/child-detail-client"));
});

beforeEach(() => rtl.cleanup());

const child = { id: "22222222-0000-4000-8000-000000000001", name: "첫째", birth_date: "2020-01-01", created_at: "" };
const currencies = [
  { code: "KRW", minor_unit: 0, name: "원", symbol: "₩" },
  { code: "USD", minor_unit: 2, name: "달러", symbol: "$" },
];

function usdValuation(overrides: Partial<HoldingValuationFields> = {}): HoldingValuationFields {
  return {
    currency_code: "USD", shares_dec: "0.5", current_price_original: "210", avg_price_original: "180.5",
    market_value_original: "105", total_cost_original: "90.25", market_value_krw: "147000", cost_krw: "126350",
    cost_krw_basis: "current_fx", price_pnl_krw: 20650, fx_pnl_krw: null, fee_other_krw: null, cost_at_trade_fx_krw: null,
    fx_rate: "1400", fx_status: "fresh", fx_as_of: "2026-12-05", fx_is_stale: false, valuation_included: true,
    ...overrides,
  } as HoldingValuationFields;
}

const base = { child_id: child.id, created_at: "", updated_at: "" };

function renderHoldings(holdings: unknown[]) {
  rtl.render(React.createElement(ChildDetailClient, { child, initialGifts: [], initialHoldings: holdings as never, currencies }));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "보유 종목" }));
}

test("자녀 보유 목록: 국내 종목은 평균단가를 원화로 보인다", () => {
  renderHoldings([{ ...base, id: "c1", code: "069500", name: "KODEX 200", shares: 10, avg_price: 35_000, current_price: 36_000, currency: "KRW" }]);
  assert.ok(rtl.screen.getByText("평균단가 35,000원"));
});

test("자녀 보유 목록: 해외 종목은 평균단가를 원본 통화로 보인다(원화로 환산하지 않는다)", () => {
  renderHoldings([{ ...base, id: "c2", code: "AAPL", name: "애플", shares: null, avg_price: null, current_price: null, currency: "USD", valuation: usdValuation() }]);
  const row = rtl.screen.getByTestId("child-foreign-holding");
  assert.match(row.textContent ?? "", /평균단가 (US)?\$180\.50/);
});

test("자녀 보유 목록: 평균단가를 모르면 0원·$0 이 아니라 '알 수 없음'", () => {
  renderHoldings([
    { ...base, id: "c3", code: "069500", name: "KODEX 200", shares: 0, avg_price: 0, current_price: 36_000, currency: "KRW" },
    { ...base, id: "c4", code: "AAPL", name: "애플", shares: null, avg_price: null, current_price: null, currency: "USD", valuation: usdValuation({ avg_price_original: null }) },
  ]);
  assert.equal(rtl.screen.getAllByText("평균단가 알 수 없음").length, 2);
});

test("국내 평균단가 문구: 서버 평가 평단을 먼저 쓰고, null 이면 알 수 없음", () => {
  assert.equal(domesticAvgPriceLabel({ avg_price: 35_000 } as never), "35,000원");
  assert.equal(domesticAvgPriceLabel({ avg_price: 35_000, valuation: { avg_price_original: "34999.6" } } as never), "35,000원");
  assert.equal(domesticAvgPriceLabel({ avg_price: 35_000, valuation: { avg_price_original: null } } as never), "알 수 없음");
  assert.equal(domesticAvgPriceLabel({ avg_price: null } as never), "알 수 없음");
});
