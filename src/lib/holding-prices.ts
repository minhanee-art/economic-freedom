// 보유 현재가(holdings.current_price_dec) 저장 — 크론이 방금 받은 시세를 화면 갱신 경로와 같은 규칙으로 저장한다.
//
// 규칙은 두 화면 경로와 같다.
//  · 원화(기준 통화) 보유 = PATCH /api/holdings 의 current_price: 0자리 반올림(krwInput), mc_legacy_currency_code() 보유만.
//  · 외화 보유 = POST /api/holdings/foreign-prices: PRICE_SCALE(6)자리 반올림, 기능 플래그가 켜졌을 때만, 외화 보유만.
//    (시세 응답 통화가 보유 통화와 같은지는 호출하는 쪽이 이미 거른다.)
//  · 사용자·계좌 조건을 모든 UPDATE 에 붙인다. 시세를 못 받은 보유는 호출하는 쪽이 넘기지 않으므로 건드리지 않는다.
import { sql } from "@/lib/db";
import { foreignWritesEnabled, PRICE_SCALE } from "@/lib/foreign-write";
import { krwInput } from "@/lib/krw-input";
import { roundTo, toDecimalString } from "@/lib/money";
import { BASE_CURRENCY } from "@/lib/valuation";

/** 저장되는 단가 문자열(통화별 자릿수 반올림) */
export function normalizeLivePrice(currencyCode: string, price: string): string {
  return currencyCode === BASE_CURRENCY.code ? krwInput(price).dec : toDecimalString(roundTo(price, PRICE_SCALE));
}

export type LivePriceItem = { id: string; accountId: string; currencyCode: string; price: string };

/**
 * 실제로 저장된 보유만 돌려준다(holding_id → 저장된 단가, UPDATE … RETURNING 기준). 넘긴 보유가 빠져 있으면 저장되지 않은 것이다:
 * 외화 입력이 닫혀 있음, 보유가 지워졌거나 다른 계좌·통화로 바뀜, 외화 시세가 0 이하. UPDATE 가 실패하면 던진다(한 트랜잭션이라 하나도 저장되지 않는다).
 */
export async function storeLiveHoldingPrices(userId: string, items: LivePriceItem[]): Promise<Map<string, string>> {
  const base = items.filter((i) => i.currencyCode === BASE_CURRENCY.code);
  const foreign = items.filter((i) => i.currencyCode !== BASE_CURRENCY.code && Number(i.price) > 0);
  const foreignOn = foreign.length > 0 && (await foreignWritesEnabled());
  const queries = [];
  if (base.length > 0) {
    queries.push(sql`
      UPDATE holdings h SET current_price_dec = v.price::numeric
      FROM unnest(${base.map((i) => i.id)}::uuid[], ${base.map((i) => i.accountId)}::uuid[], ${base.map((i) => normalizeLivePrice(i.currencyCode, i.price))}::text[]) AS v(id, account_id, price)
      WHERE h.id = v.id AND h.user_id = ${userId} AND h.account_id = v.account_id AND h.currency_code = mc_legacy_currency_code()
      RETURNING h.id, h.current_price_dec::text AS price
    `);
  }
  if (foreignOn) {
    queries.push(sql`
      UPDATE holdings h SET current_price_dec = v.price::numeric
      FROM unnest(${foreign.map((i) => i.id)}::uuid[], ${foreign.map((i) => i.accountId)}::uuid[], ${foreign.map((i) => normalizeLivePrice(i.currencyCode, i.price))}::text[]) AS v(id, account_id, price)
      WHERE h.id = v.id AND h.user_id = ${userId} AND h.account_id = v.account_id AND h.currency_code <> mc_legacy_currency_code()
      RETURNING h.id, h.current_price_dec::text AS price
    `);
  }
  const stored = new Map<string, string>();
  if (queries.length === 0) return stored;
  const results = (await sql.transaction(queries)) as Record<string, unknown>[][];
  for (const row of results.flat()) stored.set(String(row.id), String(row.price));
  return stored;
}
