// 적립 배분 계산 → 매수 기록 요청 항목 만들기 (클라이언트·서버 공용 순수 함수).
//
// 계산기는 원화 예산 ÷ 원화 환산 단가로 수량을 정하고 원화로 보여 준다(Holding.current_price = 원화 환산 단가).
// 하지만 기록하는 단가·금액은 보유의 원본 통화 값이어야 한다 — 원화 환산 단가(예: $100 × 1400 = 140,000)를
// 외화 보유의 단가로 보내면 그 값이 원본 통화 원가(total_cost_dec)에 그대로 더해진다.
// - 기준 통화 보유: 예전과 같은 항목(원화 단가·수수료 포함 금액, currency 없음).
// - 외화 보유: 원본 통화 현재가(valuation.current_price_original)를 단가로, currency 를 함께 보내고 금액은 보내지 않는다
//   (서버가 수량 × 단가로 계산). 원화로 고친 기록 단가(override)는 원본 통화 단가로 바꿀 수 없으므로 거절하고,
//   원본 통화 단가를 모르면 거절한다.
// - 한 기록 안에 통화를 섞지 않도록 통화별로 나눈다(서버도 섞인 기록을 거절한다).
import { parseDecimal, toDecimalString } from "@/lib/money";
import { BASE_CURRENCY } from "@/lib/valuation";
import type { Holding } from "@/types";

export type BuyRecordRow = {
  holding: Holding;
  quantity: number;
  /** 계산기가 쓴 기록 단가(원화 환산) */
  executionPrice: number;
  /** 사용자가 원화 기록 단가를 직접 고쳤는지 */
  executionPriceOverridden: boolean;
  /** 수수료 포함 원화 금액(기준 통화 보유에만 쓴다) */
  actualCost: number;
};

export type BuyRecordItem =
  | { holdingId: string; code: string; name: string; quantity: number; price: number; cost: number }
  | { holdingId: string; code: string; name: string; quantity: number; price: string };

export type BuyRecordGroup = { currency: string | null; items: BuyRecordItem[] };

export type BuyRecordResult = { ok: true; groups: BuyRecordGroup[] } | { ok: false; error: string };

export function isForeignHolding(holding: Holding): boolean {
  return !!holding.valuation && holding.valuation.currency_code !== BASE_CURRENCY.code;
}

/** 계산기 행 → 통화별 매수 기록 요청. 원본 통화 단가로 기록할 수 없는 외화 행이 있으면 아무것도 만들지 않는다. */
export function buildBuyRecordGroups(rows: BuyRecordRow[]): BuyRecordResult {
  const base: BuyRecordItem[] = [];
  const foreign = new Map<string, BuyRecordItem[]>();
  for (const row of rows) {
    const { holding } = row;
    if (!isForeignHolding(holding)) {
      base.push({
        holdingId: holding.id,
        code: holding.code,
        name: holding.name,
        quantity: row.quantity,
        price: row.executionPrice,
        cost: row.actualCost,
      });
      continue;
    }
    const valuation = holding.valuation!;
    if (row.executionPriceOverridden) {
      return {
        ok: false,
        error: `${holding.name}: 외화 종목은 원화로 고친 기록 단가를 쓸 수 없습니다. 기록 단가를 되돌리거나 매수 기록 화면에서 ${valuation.currency_code} 단가로 기록해 주세요.`,
      };
    }
    const original = valuation.current_price_original;
    if (!original || !parseDecimal(original).greaterThan(0)) {
      return { ok: false, error: `${holding.name}: ${valuation.currency_code} 현재가를 몰라 원본 통화 단가로 기록할 수 없습니다.` };
    }
    const list = foreign.get(valuation.currency_code) ?? [];
    list.push({ holdingId: holding.id, code: holding.code, name: holding.name, quantity: row.quantity, price: toDecimalString(original) });
    foreign.set(valuation.currency_code, list);
  }
  const groups: BuyRecordGroup[] = [];
  if (base.length > 0) groups.push({ currency: null, items: base });
  for (const [currency, items] of [...foreign.entries()].sort(([a], [b]) => a.localeCompare(b))) groups.push({ currency, items });
  return { ok: true, groups };
}
