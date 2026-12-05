// 포트폴리오 계산 로직 — 대시보드 클라이언트와 월간 리포트(Cron)·모바일 요약이 공유
//
// 다중 통화(PR4): 서버는 src/lib/valuation-data.ts 로 새 NUMERIC 컬럼과 환율을 읽어, current_price 를 기준 통화(원) 환산
// 단가로, cost_basis.total_cost 를 기준 통화 원가로 바꾼 Holding/CostBasis 를 넘긴다(원화 보유는 원래 값 그대로).
// 환율이 없어 합계에서 뺀 보유는 current_price·total_cost 가 0 이라 평가액·비중에서 빠진다.
// 금액 곱·합은 money.ts(Decimal)로 계산한다 — NUMERIC 문자열이 들어와도 문자열 이어붙이기가 되지 않는다.
// 비율(평단·수익률·비중)은 기존과 같은 number 나눗셈으로 계산해 기존 응답과 같은 값을 낸다.
import { multiply, parseDecimal, sumDecimals } from "@/lib/money";
import { BASE_CURRENCY } from "@/lib/valuation";
import type { Holding, CostBasis, HoldingWithPnL } from "@/types";

/** 보유 종목 + 매입원가 → 손익/비중 파생값 계산 */
export function computeHoldingsWithPnL(
  holdings: Holding[],
  costBases: CostBasis[]
): HoldingWithPnL[] {
  const cbMap = new Map(costBases.map((cb) => [cb.holding_id, cb]));
  // 외화 보유는 서버 평가의 Decimal 문자열(원화 환산 평가액·원가)을 그대로 쓴다 — number 단가 × 수량으로 다시 곱하면
  // 정밀도를 잃는다. 기준 통화 보유는 단가 × 수량(화면이 시세를 새로 받아 current_price 를 바꿔도 따라간다).
  const foreignDec = (h: Holding, key: "market_value_krw" | "cost_krw") =>
    h.valuation && h.valuation.currency_code !== BASE_CURRENCY.code
      ? parseDecimal(h.valuation.valuation_included ? h.valuation[key] ?? 0 : 0)
      : null;
  const values = holdings.map((h) => foreignDec(h, "market_value_krw") ?? multiply(h.current_price, h.shares));
  const totalValue = sumDecimals(values).toNumber();

  return holdings.map((h, index) => {
    const cb = cbMap.get(h.id);
    const currentValueDec = values[index];
    const totalCostDec = foreignDec(h, "cost_krw") ?? parseDecimal(cb?.total_cost ?? 0);
    const currentValue = currentValueDec.toNumber();
    const totalCost = totalCostDec.toNumber();
    const totalShares = parseDecimal(cb?.total_shares ?? 0).toNumber();
    const avgPrice = totalShares > 0 ? totalCost / totalShares : 0;
    const profitLoss = currentValueDec.minus(totalCostDec).toNumber();
    const profitLossPct = totalCost > 0 ? (profitLoss / totalCost) * 100 : 0;
    const actualPct = totalValue > 0 ? (currentValue / totalValue) * 100 : 0;

    // 손익 분리: 기준 통화 보유(또는 평가 정보가 없는 기존 행)는 환율 손익 0, 주가 손익 = 손익.
    // 외화 보유는 서버 평가값(valuation)을 쓴다 — fx_pnl_krw 가 null 이면 '알 수 없음'.
    const isBase = !h.valuation || h.valuation.currency_code === BASE_CURRENCY.code;
    const pricePnl = isBase ? profitLoss : h.valuation!.price_pnl_krw;
    const fxPnl = isBase ? 0 : h.valuation!.fx_pnl_krw;
    const feeOther = isBase ? 0 : h.valuation!.fee_other_krw;

    return {
      ...h,
      total_cost: totalCost,
      avg_price: avgPrice,
      current_value: currentValue,
      profit_loss: profitLoss,
      profit_loss_pct: profitLossPct,
      actual_pct: actualPct,
      price_pnl_krw: pricePnl,
      fx_pnl_krw: fxPnl,
      fee_other_krw: feeOther,
    };
  });
}

export interface CategoryBalance {
  name: string;
  target: number;   // 목표 비중 합
  current: number;  // 현재 비중 합
  diff: number;     // 현재 - 목표 (%p)
}

/** 자산군별 목표 vs 현재 비중 (대시보드 barData / RebalanceAlert categoryRows와 동일) */
export function computeCategoryBalances(
  holdings: HoldingWithPnL[]
): CategoryBalance[] {
  const targetMap = new Map<string, number>();
  const currentMap = new Map<string, number>();
  for (const h of holdings) {
    targetMap.set(h.category, (targetMap.get(h.category) ?? 0) + h.target_pct);
    currentMap.set(h.category, (currentMap.get(h.category) ?? 0) + h.actual_pct);
  }
  return Array.from(new Set([...targetMap.keys(), ...currentMap.keys()]))
    .map((name) => {
      const target = targetMap.get(name) ?? 0;
      const current = +(currentMap.get(name) ?? 0).toFixed(1);
      return { name, target, current, diff: +(current - target).toFixed(1) };
    })
    .filter((c) => c.target > 0 || c.current > 0)
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
}

// 리밸런싱 임계치 (RebalanceAlert와 동일)
export const CATEGORY_THRESHOLD = 3;
export const HOLDING_THRESHOLD = 5;

export interface RebalanceResult {
  categories: CategoryBalance[];
  categoryAlerts: CategoryBalance[];
  holdingAlerts: (HoldingWithPnL & { diff: number })[];
  /** fx_missing = 환율 없는 외화 보유가 비중 계산에서 빠져 조정 권고를 보류함(categoryAlerts·holdingAlerts 비움) */
  withheldReason?: "fx_missing" | null;
}

/** 환율이 없어 원화 합계에서 뺀 보유가 있는가 — 있으면 비중 기반 권고·매수 배분을 하지 않는다 */
export function hasExcludedValuation(holdings: Pick<Holding, "valuation">[]): boolean {
  return holdings.some((h) => h.valuation?.valuation_included === false);
}

/** 리밸런싱 분석 — 임계치를 넘은 자산군/종목 추출. 평가가 불완전하면 권고를 보류한다. */
export function computeRebalance(holdings: HoldingWithPnL[]): RebalanceResult {
  const categories = computeCategoryBalances(holdings);
  if (hasExcludedValuation(holdings)) {
    return { categories, categoryAlerts: [], holdingAlerts: [], withheldReason: "fx_missing" };
  }

  const categoryAlerts = categories.filter(
    (c) => c.target > 0 && Math.abs(c.diff) >= CATEGORY_THRESHOLD
  );

  const holdingAlerts = holdings
    .filter(
      (h) =>
        h.target_pct > 0 &&
        Math.abs(h.actual_pct - h.target_pct) >= HOLDING_THRESHOLD
    )
    .map((h) => ({ ...h, diff: +(h.actual_pct - h.target_pct).toFixed(1) }))
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));

  return { categories, categoryAlerts, holdingAlerts, withheldReason: null };
}

/** 자산군 조언 문구 (RebalanceAlert getCategoryAdvice와 동일) */
export function getCategoryAdvice(name: string, diff: number): string {
  if (diff > 0) return `${name} 비중이 설정한 목표 비중보다 높습니다 (계산 결과)`;
  return `${name} 비중이 설정한 목표 비중보다 낮습니다 (계산 결과)`;
}
