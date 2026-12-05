// 평가 모듈(다중 통화 PR4) — USD 보유가 섞인 경우의 합계·손익 분리·불완전 전파를 고정한다.
import assert from "node:assert/strict";
import test from "node:test";

import { calculateAnnualPlan, calculateBuyPlan } from "@/lib/buy-algorithm";
import { currencyDecimals, roundCandlePrice } from "@/lib/candle-price";
import { computeHoldingsWithPnL, computeRebalance } from "@/lib/portfolio";
import { buildBuyRecordGroups } from "@/lib/buy-record";
import {
  BASE_CURRENCY,
  quantityDecimalsFor,
  summarizeValuations,
  sumDividendsInBase,
  toHoldingValuationFields,
  toValuationTotalsFields,
  valueDividend,
  valueHolding,
  type FxSnapshot,
  type HoldingValuationInput,
} from "@/lib/valuation";
import type { CostBasis, Holding } from "@/types";

const USD = "USD";
const fresh: FxSnapshot = { currency: USD, status: "fresh", rate: "1300", asOf: "2026-12-05T01:00:00Z", isStale: false, fxRateId: "fx-1" };
const stored: FxSnapshot = { currency: USD, status: "stored", rate: "1250.5", asOf: "2026-12-01T01:00:00Z", isStale: true, fxRateId: "fx-0" };
const unavailable: FxSnapshot = { currency: USD, status: "unavailable", rate: null, asOf: null, isStale: false, fxRateId: null };

// 원화 보유: 10주 × 10,000원, 원가 90,000원
const krw: HoldingValuationInput = {
  currencyCode: BASE_CURRENCY.code,
  shares: "10",
  currentPrice: "10000",
  costOriginal: "90000",
  costShares: "10",
  settledBase: null,
};
// 미국 보유: 2.5주 × $120.25 = $300.625, 원가 $250(2.5주), 실제 원화 결제액 320,000원(수수료 포함),
// 거래 당시 환율 원가 317,000원($250 × 1,268 — 수수료 제외)
const usdSettled: HoldingValuationInput = {
  currencyCode: USD,
  shares: "2.5",
  currentPrice: "120.25",
  costOriginal: "250",
  costShares: "2.5",
  settledBase: "320000",
  costAtTradeFxBase: "317000",
};
const usdNoSettled: HoldingValuationInput = { ...usdSettled, settledBase: null };

test("원화 보유: 환율 1, 환율 손익 0, 주가 손익 = 평가 − 원가", () => {
  const v = valueHolding(krw, undefined);
  assert.equal(v.fx.status, "base");
  assert.equal(v.included, true);
  assert.equal(v.marketValueBase!.toFixed(), "100000");
  assert.equal(v.costBase!.toFixed(), "90000");
  assert.equal(v.costBaseBasis, "original");
  assert.equal(v.pricePnlBase!.toFixed(), "10000");
  assert.equal(v.fxPnlBase!.toFixed(), "0");
  assert.equal(v.pnlBase!.toFixed(), "10000");
});

test("USD + 환율 fresh + 결제액·거래 환율 원가 있음: 원가 = 결제액, 주가 (qP−C)·R / 환율 C·R − Cb / 수수료·기타 K − Cb", () => {
  const v = valueHolding(usdSettled, fresh);
  assert.equal(v.fx.status, "fresh");
  assert.equal(v.marketValueOriginal.toFixed(), "300.625");
  assert.equal(v.marketValueBase!.toFixed(), "390812.5"); // 300.625 × 1300
  assert.equal(v.costBase!.toFixed(), "320000");
  assert.equal(v.costBaseBasis, "settled");
  assert.equal(v.pricePnlBase!.toFixed(), "65812.5"); // (300.625 − 250) × 1300
  assert.equal(v.fxPnlBase!.toFixed(), "8000"); // 250 × 1300 − 317000 (수수료가 섞이지 않는다)
  assert.equal(v.feeOtherBase!.toFixed(), "3000"); // 320000 − 317000
  assert.equal(v.pnlBase!.toFixed(), "70812.5"); // = 주가 손익 + 환율 손익 − 수수료·기타
  assert.equal(v.avgPriceOriginal!.toFixed(), "100");
  const fields = toHoldingValuationFields(v);
  assert.equal(fields.fee_other_krw, 3000);
  assert.equal(fields.cost_at_trade_fx_krw, "317000");
});

test("USD + 결제액은 있고 거래 환율 원가가 없으면 환율 손익·수수료·기타는 null(알 수 없음), 주가 손익·합계 손익은 그대로", () => {
  const v = valueHolding({ ...usdSettled, costAtTradeFxBase: null }, fresh);
  assert.equal(v.fxPnlBase, null);
  assert.equal(v.feeOtherBase, null);
  assert.equal(v.pricePnlBase!.toFixed(), "65812.5");
  assert.equal(v.pnlBase!.toFixed(), "70812.5");
  assert.equal(toHoldingValuationFields(v).fx_pnl_krw, null);
  assert.equal(toHoldingValuationFields(v).cost_at_trade_fx_krw, null);
});

test("USD + 거래 환율 원가는 있고 결제액이 없으면 원가 = Cb(trade_fx), 손익 = 주가 + 환율, 수수료·기타는 null", () => {
  const v = valueHolding(usdNoSettled, fresh);
  assert.equal(v.costBaseBasis, "trade_fx");
  assert.equal(v.costBase!.toFixed(), "317000");
  assert.equal(v.fxPnlBase!.toFixed(), "8000");
  assert.equal(v.feeOtherBase, null);
  assert.equal(v.pnlBase!.toFixed(), "73812.5"); // 65812.5 + 8000
  assert.equal(toHoldingValuationFields(v).cost_krw_basis, "trade_fx");
});

test("네 경우(원화 / K 있음 / Cb 만 / 둘 다 없음) 모두 합계 손익 = 알려진 분리 손익의 합", () => {
  const cases: [string, HoldingValuationInput, FxSnapshot | undefined, string][] = [
    ["원화", krw, undefined, "original"],
    ["K 있음", usdSettled, fresh, "settled"],
    ["Cb 만", usdNoSettled, fresh, "trade_fx"],
    ["둘 다 없음", { ...usdNoSettled, costAtTradeFxBase: null }, fresh, "current_fx"],
  ];
  for (const [name, input, fx, basis] of cases) {
    const v = valueHolding(input, fx);
    assert.equal(v.costBaseBasis, basis, name);
    const split = v.pricePnlBase!.plus(v.fxPnlBase ?? 0).minus(v.feeOtherBase ?? 0);
    assert.equal(v.pnlBase!.toFixed(), split.toFixed(), name);
    assert.equal(v.pnlBase!.toFixed(), v.marketValueBase!.minus(v.costBase!).toFixed(), name);
  }
  const t = summarizeValuations(cases.map(([, input, fx]) => valueHolding(input, fx)));
  assert.equal(t.pnlBase.toFixed(), t.marketValueBase.minus(t.costBase).toFixed());
});

test("원화 보유: 수수료·기타 0(원가가 수수료 포함 금액), 거래 환율 원가 = 원가", () => {
  const v = valueHolding(krw, undefined);
  assert.equal(v.feeOtherBase!.toFixed(), "0");
  assert.equal(v.costAtTradeFxBase!.toFixed(), "90000");
});

test("USD + 환율 stored(조회 실패, 저장값): 저장 환율로 평가하고 상태·기준 시각을 남긴다", () => {
  const v = valueHolding(usdSettled, stored);
  assert.equal(v.fx.status, "stored");
  assert.equal(v.fx.isStale, true);
  assert.equal(v.fx.asOf, "2026-12-01T01:00:00Z");
  assert.equal(v.included, true);
  assert.equal(v.marketValueBase!.toFixed(), "375931.5625"); // 300.625 × 1250.5
  const fields = toHoldingValuationFields(v);
  assert.equal(fields.fx_status, "stored");
  assert.equal(fields.fx_rate, "1250.5");
  assert.equal(fields.market_value_original, "300.625");
});

test("USD + 결제액·거래 환율 원가 없음: 환율 손익 null(알 수 없음), 원가는 현재 환율 환산, 주가 손익만", () => {
  const v = valueHolding({ ...usdNoSettled, costAtTradeFxBase: null }, fresh);
  assert.equal(v.fxPnlBase, null);
  assert.equal(v.costBaseBasis, "current_fx");
  assert.equal(v.costBase!.toFixed(), "325000");
  assert.equal(v.pricePnlBase!.toFixed(), "65812.5");
  assert.equal(v.pnlBase!.toFixed(), "65812.5");
  assert.equal(toHoldingValuationFields(v).fx_pnl_krw, null);
});

test("USD + 환율 unavailable: 기준 통화 값은 모두 null, 합계에서 빠진다", () => {
  for (const fx of [unavailable, undefined, { ...fresh, currency: "JPY" }]) {
    const v = valueHolding(usdSettled, fx);
    assert.equal(v.included, false);
    assert.equal(v.fx.status, "unavailable");
    assert.equal(v.marketValueBase, null);
    assert.equal(v.pricePnlBase, null);
    assert.equal(v.fxPnlBase, null);
    assert.equal(v.marketValueOriginal.toFixed(), "300.625", "원본 통화 평가액은 남는다");
  }
});

test("합계: 원화 + USD(fresh, 결제액 있음) → 완전, 손익 분리 합", () => {
  const t = summarizeValuations([valueHolding(krw, undefined), valueHolding(usdSettled, fresh)]);
  assert.equal(t.incomplete, false);
  assert.equal(t.marketValueBase.toFixed(), "490812.5");
  assert.equal(t.costBase.toFixed(), "410000");
  assert.equal(t.pricePnlBase.toFixed(), "75812.5");
  assert.equal(t.fxPnlBase!.toFixed(), "8000");
  assert.equal(t.feeOtherBase!.toFixed(), "3000");
  assert.equal(t.pnlBase.toFixed(), "80812.5");
  const fields = toValuationTotalsFields(t);
  assert.equal(fields.total_price_pnl_krw, 75813); // 원 단위 반올림
  assert.equal(fields.total_fx_pnl_krw, 8000);
  assert.equal(fields.total_fee_other_krw, 3000);
  assert.equal(fields.valuation_incomplete, false);
});

test("합계: 거래 환율 원가 없는 USD 가 섞이면 환율 손익 합은 null, 결제액 없는 USD 면 수수료·기타 합 null, 합계는 완전", () => {
  const t = summarizeValuations([valueHolding(krw, undefined), valueHolding({ ...usdNoSettled, costAtTradeFxBase: null }, fresh)]);
  assert.equal(t.incomplete, false);
  assert.equal(t.fxPnlBase, null);
  assert.equal(t.feeOtherBase, null);
  assert.equal(summarizeValuations([valueHolding(usdNoSettled, fresh)]).feeOtherBase, null);
  assert.equal(t.pricePnlBase.toFixed(), "75812.5");
});

test("합계: 환율 없는 USD 는 빼고 incomplete 를 전파한다", () => {
  const t = summarizeValuations([valueHolding(krw, undefined), valueHolding(usdSettled, unavailable)]);
  assert.equal(t.incomplete, true);
  assert.equal(t.excludedCount, 1);
  assert.equal(t.marketValueBase.toFixed(), "100000");
  assert.equal(t.costBase.toFixed(), "90000");
  assert.equal(t.fxPnlBase!.toFixed(), "0", "합계에 넣은 보유(원화)의 환율 손익만");
});

test("값이 빈 행(shares_dec 없음)은 합계에서 빼고 incomplete", () => {
  const v = valueHolding({ ...usdSettled, shares: null }, fresh);
  assert.equal(v.included, false);
  assert.equal(v.dataMissing, true);
  assert.equal(summarizeValuations([v]).incomplete, true);
});

test("배당: 원화 그대로, 외화는 받은 원화 → 지급일 환율 → 현재 환율, 없으면 빼고 incomplete", () => {
  const base = valueDividend({ currencyCode: BASE_CURRENCY.code, amount: "5000", receivedBase: null, payFxRate: null }, undefined);
  const received = valueDividend({ currencyCode: USD, amount: "10", receivedBase: "13100", payFxRate: "1300" }, fresh);
  const pay = valueDividend({ currencyCode: USD, amount: "10", receivedBase: null, payFxRate: "1290.5" }, fresh);
  const current = valueDividend({ currencyCode: USD, amount: "10", receivedBase: null, payFxRate: null }, stored);
  const missing = valueDividend({ currencyCode: USD, amount: "10", receivedBase: null, payFxRate: null }, unavailable);
  assert.deepEqual(
    [base, received, pay, current, missing].map((d) => [d.basis, d.amountBase?.toFixed() ?? null]),
    [["original", "5000"], ["received", "13100"], ["pay_fx", "12905"], ["current_fx", "12505"], [null, null]]
  );
  const sum = sumDividendsInBase([base, received, pay, current, missing]);
  assert.equal(sum.total.toFixed(), "43510");
  assert.equal(sum.incomplete, true);
});

function legacy(input: HoldingValuationInput, fx: FxSnapshot | undefined, id: string): { holding: Holding; cb: CostBasis } {
  const v = valueHolding(input, fx);
  const fields = toHoldingValuationFields(v);
  return {
    holding: {
      id, user_id: "u", account_id: "a", code: id, name: id, category: "주식", sub_category: "", target_pct: 50,
      expense_ratio: 0, created_at: "", updated_at: "",
      current_price: v.included ? v.currentPriceBase!.toNumber() : 0,
      shares: v.shares.toNumber(),
      valuation: fields,
    },
    cb: { id: `cb-${id}`, user_id: "u", account_id: "a", holding_id: id, updated_at: "",
      total_cost: v.included ? v.costBase!.toNumber() : 0, total_shares: v.costShares.toNumber() },
  };
}

test("computeHoldingsWithPnL: 원화 환산 값으로 비중·손익, 손익 분리 필드 전달, 환율 없는 보유는 0", () => {
  const a = legacy(krw, undefined, "krw");
  const b = legacy(usdSettled, fresh, "usd");
  const c = legacy(usdNoSettled, unavailable, "usd-x");
  const rows = computeHoldingsWithPnL([a.holding, b.holding, c.holding], [a.cb, b.cb, c.cb]);
  assert.equal(rows[0].current_value, 100_000);
  assert.equal(rows[0].price_pnl_krw, 10_000);
  assert.equal(rows[0].fx_pnl_krw, 0);
  assert.equal(rows[1].current_value, 390_812.5);
  assert.equal(rows[1].profit_loss, 70_812.5);
  assert.equal(rows[1].price_pnl_krw, 65_813);
  assert.equal(rows[1].fx_pnl_krw, 8_000);
  assert.equal(rows[2].current_value, 0);
  assert.equal(rows[2].actual_pct, 0);
  assert.equal(rows[2].price_pnl_krw, null);
  assert.equal(rows[2].fx_pnl_krw, null);
  assert.ok(Math.abs(rows[0].actual_pct + rows[1].actual_pct - 100) < 1e-9);
});

test("computeHoldingsWithPnL: NUMERIC 문자열이 들어와도 이어붙이지 않고 더한다", () => {
  const h = legacy(krw, undefined, "krw");
  const rows = computeHoldingsWithPnL(
    [{ ...h.holding, current_price: "10000" as unknown as number, shares: "10" as unknown as number }],
    [{ ...h.cb, total_cost: "90000" as unknown as number }]
  );
  assert.equal(rows[0].current_value, 100_000);
  assert.equal(rows[0].profit_loss, 10_000);
});

test("수량 자릿수: 기준 통화 보유는 정수, 외화 보유는 소수 8자리", () => {
  assert.equal(quantityDecimalsFor(BASE_CURRENCY.code), 0);
  assert.equal(quantityDecimalsFor(undefined), 0);
  assert.equal(quantityDecimalsFor(USD), 8);
});

test("매수 계산: 원화 예산 ÷ 원화 환산 단가, 외화 보유는 소수 수량", () => {
  const a = legacy(krw, undefined, "krw");
  const b = legacy(usdSettled, fresh, "usd"); // 원화 단가 156,325
  const plan = calculateBuyPlan([a.holding, b.holding], [a.cb, b.cb], 200_000);
  const usdItem = plan.items.find((i) => i.holding.id === "usd")!;
  const krwItem = plan.items.find((i) => i.holding.id === "krw")!;
  assert.equal(usdItem.quantity, 0.63969294); // 100,000 / 156,325 를 8자리 내림
  assert.equal(Number.isInteger(krwItem.quantity), true);
  assert.equal(plan.totalCost + plan.remaining, 200_000);
  const annual = calculateAnnualPlan([a.holding, b.holding], 100_000);
  assert.equal(annual.totalCost + annual.leftover, 1_200_000);
});

test("차트 캔들: 통화 소수 자릿수로 반올림(센트 보존), 통화를 모르면 예전처럼 정수", () => {
  assert.equal(currencyDecimals("KRW"), 0);
  assert.equal(currencyDecimals("USD"), 2);
  assert.equal(currencyDecimals("bad"), null);
  assert.equal(roundCandlePrice(123.456, "USD"), 123.46);
  assert.equal(roundCandlePrice(23989.6, "KRW"), 23990);
  assert.equal(roundCandlePrice(23989.4, null), 23989);
  assert.equal(roundCandlePrice(2.5, null), Math.round(2.5));
});

test("computeHoldingsWithPnL: 외화 보유는 서버 Decimal 평가액·원가로 합산(number 단가 × 수량으로 다시 곱하지 않음)", () => {
  // 1/3 주 × $100.000001 × 1300.12345678 — number 로 곱하면 끝자리가 달라질 수 있는 값
  const v = valueHolding({ ...usdSettled, shares: "0.33333333", currentPrice: "100.000001", settledBase: null },
    { ...fresh, rate: "1300.12345678" });
  const b = legacy({ ...usdSettled, shares: "0.33333333", currentPrice: "100.000001", settledBase: null }, { ...fresh, rate: "1300.12345678" }, "usd");
  const [row] = computeHoldingsWithPnL([{ ...b.holding, current_price: 1 }], [{ ...b.cb, total_cost: 1 }]);
  assert.equal(row.current_value, v.marketValueBase!.toNumber(), "단가 number 를 바꿔도 Decimal 평가액");
  assert.equal(row.total_cost, v.costBase!.toNumber());
});

test("환율 없는 외화 보유가 있으면 리밸런싱 권고·매수 배분을 보류한다(원화만이면 그대로)", () => {
  const a = legacy(krw, undefined, "krw");
  const b = legacy(usdSettled, fresh, "usd");
  const x = legacy(usdSettled, unavailable, "usd-x");
  const complete = computeRebalance(computeHoldingsWithPnL([a.holding, b.holding], [a.cb, b.cb]));
  assert.equal(complete.withheldReason, null);
  const withheld = computeRebalance(computeHoldingsWithPnL([a.holding, x.holding], [a.cb, x.cb]));
  assert.equal(withheld.withheldReason, "fx_missing");
  assert.deepEqual([withheld.categoryAlerts, withheld.holdingAlerts], [[], []]);
  const plan = calculateBuyPlan([a.holding, x.holding], [a.cb, x.cb], 200_000);
  assert.deepEqual([plan.items.length, plan.totalCost, plan.remaining, plan.withheldReason], [0, 0, 200_000, "fx_missing"]);
  const annual = calculateAnnualPlan([a.holding, x.holding], 100_000);
  assert.deepEqual([annual.items.length, annual.leftover, annual.withheldReason], [0, 1_200_000, "fx_missing"]);
  // 원화만(평가 정보 없는 기존 행 포함)은 예전과 같다
  const krwOnly = calculateBuyPlan([a.holding], [a.cb], 200_000);
  assert.equal(krwOnly.withheldReason, undefined);
  assert.equal(krwOnly.items[0].quantity, 20);
});

test("매수 기록: 원화 보유는 예전 항목 그대로, 외화 보유는 원본 통화 단가·통화별 기록, 원화 환산 단가는 보내지 않는다", () => {
  const a = legacy(krw, undefined, "krw");
  const b = legacy(usdSettled, fresh, "usd"); // 원화 환산 단가 156,325, 원본 $120.25
  const row = (h: typeof a, quantity: number, overridden = false) => ({
    holding: h.holding, quantity, executionPrice: h.holding.current_price, executionPriceOverridden: overridden, actualCost: quantity * h.holding.current_price,
  });
  const built = buildBuyRecordGroups([row(a, 2), row(b, 0.5)]);
  assert.ok(built.ok);
  assert.deepEqual(built.groups, [
    { currency: null, items: [{ holdingId: "krw", code: "krw", name: "krw", quantity: 2, price: 10_000, cost: 20_000 }] },
    { currency: "USD", items: [{ holdingId: "usd", code: "usd", name: "usd", quantity: 0.5, price: "120.25" }] },
  ]);
  // 원화로 고친 기록 단가·원본 단가 없음 → 기록하지 않는다
  const overridden = buildBuyRecordGroups([row(a, 2), row(b, 0.5, true)]);
  assert.equal(overridden.ok, false);
  const noOriginal = { ...b, holding: { ...b.holding, valuation: { ...b.holding.valuation!, current_price_original: "0" } } };
  assert.equal(buildBuyRecordGroups([row(noOriginal, 1)]).ok, false);
});
