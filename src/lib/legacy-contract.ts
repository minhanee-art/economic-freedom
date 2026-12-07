// 옛 INTEGER 컬럼 정리 PR-1 — 옛 컬럼을 읽지 않고 새 NUMERIC 컬럼(*_dec)만으로 동작하게 하는 두 헬퍼.
//
// 1) legacyNumber(): 응답의 옛 숫자 필드(shares·current_price·total_cost·total_shares·total_spent·quantity·
//    price_at_purchase·cost·amount·avg_price 등)를 이미 읽은 *_dec 텍스트에서 만든다. 구버전 앱(v7~v9)과 웹이 읽는 계약이다.
//    - 외화(기준 통화가 아닌 통화)는 null — 지금 계약 그대로(docs/multi-currency-api.md).
//    - 원화는 항상 number. ROUND_HALF_UP 정수(dual() 이 옛 컬럼에 저장했을 값)로 만들고 null 을 주지 않는다
//      (웹 history-client 의 toLocaleString, v9 의 Number(null) = 0 때문).
//    - 2^53 을 넘으면 정밀도를 잃은 number 를 주고 경고 로그를 남긴다. dec 가 null 이면(NOT NULL 컬럼이라 생기지 않는다)
//      0 을 주고 오류 로그를 남긴다.
//    최상위 필드와 중첩 JSON(purchase_items[] 등)에 같은 함수를 쓴다. SQL 의 ::int·ROUND() 로 응답 숫자를 만들지 않는다.
//
// 2) legacyInt(): 옛 컬럼에 쓰는 값을 같은 문장에서 새 컬럼에 쓰는 식(e)에서 다시 계산하는 SQL 조각
//      L(e) = CASE WHEN abs(ROUND(e)) <= 2147483647 THEN ROUND(e)::int END
//    int4 범위를 넘으면 쓰기를 실패시키지 않고 NULL 을 쓴다(0006 전에는 원화 행 0003 CHECK 에 걸려 지금의 ::int 오버플로와
//    같이 실패하고, 0006 뒤에는 NULL 로 들어간다). 모든 쓰기 경로가 이 조각 하나를 쓴다 — `::int` 를 직접 붙이지 않는다.
//    e 는 sql`…` 조각이다(Neon 의 sql 태그는 조각을 다른 sql`…` 안에 넣을 수 있다).
import { sql } from "@/lib/db";
import { parseDecimal, roundTo } from "@/lib/money";

/** 옛 컬럼 값이 있는 통화(= mc_legacy_currency_code(), 기준 통화). valuation.ts 의 BASE_CURRENCY 와 같다. */
export const LEGACY_CURRENCY_CODE = "KRW";

/** int4 상한 — L(e) 의 범위 */
export const LEGACY_INT_MAX = 2_147_483_647;

type Logger = Pick<Console, "warn" | "error">;
let logger: Logger = console;

/** 테스트에서 로그를 가로챈다. 돌려준 함수로 원래 로거로 되돌린다. */
export function setLegacyContractLogger(next: Logger): () => void {
  const previous = logger;
  logger = next;
  return () => {
    logger = previous;
  };
}

/**
 * 응답의 옛 숫자 필드 하나. dec 는 같은 행의 *_dec 를 ::text 로 읽은 값(Decimal 문자열), currency 는 그 행의 통화 코드
 * (없으면 기준 통화로 본다 — read-contract.ts 와 같은 규칙). field 는 로그용 이름.
 */
export function legacyNumber(dec: unknown, currency: string | null | undefined, field = "value"): number | null {
  if ((currency ?? LEGACY_CURRENCY_CODE) !== LEGACY_CURRENCY_CODE) return null;
  if (dec === null || dec === undefined || dec === "") {
    logger.error(`[legacy-contract] 원화 ${field} 의 *_dec 가 비어 있어 0 으로 응답합니다.`);
    return 0;
  }
  const rounded = roundTo(parseDecimal(dec as string | number), 0);
  const value = rounded.toNumber();
  if (!Number.isSafeInteger(value)) {
    logger.warn(`[legacy-contract] 원화 ${field} = ${rounded.toFixed()} 가 2^53 을 넘어 정밀도를 잃은 number 로 응답합니다.`);
  }
  return value;
}

/**
 * 행의 옛 숫자 필드들을 legacyNumber 로 바꾼다(키 순서 유지). SQL 은 그 필드 자리에 `x_dec::text AS x` 를 읽어 둔다.
 * currencyKey 는 행의 통화 코드 키. dropCurrencyKey 가 참이면 응답에서 그 키를 뺀다(원래 응답에 없던 보조 키).
 */
export function withLegacyNumbers<T extends Record<string, unknown>>(
  row: T,
  fields: readonly string[],
  currencyKey: string,
  dropCurrencyKey = false
): T {
  const currency = row[currencyKey] as string | null | undefined;
  const out: Record<string, unknown> = { ...row };
  for (const field of fields) {
    if (field in out) out[field] = legacyNumber(out[field], currency, field);
  }
  if (dropCurrencyKey) delete out[currencyKey];
  return out as T;
}

/** 응답 보조 키 — 원래 응답에 통화 키가 없을 때 SQL 이 `currency_code AS legacy_currency` 로 읽고 withLegacyNumbers 가 뺀다. */
export const LEGACY_CURRENCY_KEY = "legacy_currency";

/** 보유 행 응답(holdings)의 옛 숫자 필드 */
export const HOLDING_LEGACY_FIELDS = ["current_price", "shares"] as const;
/** 원가 행 응답(cost_basis)의 옛 숫자 필드 */
export const COST_BASIS_LEGACY_FIELDS = ["total_cost", "total_shares"] as const;
/** 자녀 보유 행 응답(child_holdings)의 옛 숫자 필드 */
export const CHILD_HOLDING_LEGACY_FIELDS = ["shares", "avg_price", "current_price"] as const;
/** 매수 항목(purchase_items) 응답의 옛 숫자 필드와 그 값을 만드는 새 필드 */
export const PURCHASE_ITEM_LEGACY_SOURCES = { quantity: "quantity_dec", price_at_purchase: "price_dec", cost: "amount_dec" } as const;

/** sql`…` 조각(다른 sql`…` 안에 넣는다) */
export type SqlFragment = ReturnType<typeof sql>;

/** L(e) — 새 컬럼에 쓰는 식 e 에서 옛 INTEGER 컬럼 값을 만든다. 범위 밖이면 NULL. */
export function legacyInt(e: SqlFragment): SqlFragment {
  return sql`CASE WHEN abs(ROUND(${e})) <= 2147483647 THEN ROUND(${e})::int END`;
}

/** 매수 기록 행(최상위 total_spent + 중첩 purchase_items[])의 옛 숫자 필드를 새 필드에서 만든다. */
export function withLegacyPurchaseRecord<T extends Record<string, unknown>>(record: T): T {
  const currency = record.currency as string | null | undefined;
  const out: Record<string, unknown> = { ...record, total_spent: legacyNumber(record.total_spent_dec, currency, "total_spent") };
  const items = record.purchase_items as Record<string, unknown>[] | null | undefined;
  if (Array.isArray(items)) {
    out.purchase_items = items.map((item) => {
      const itemCurrency = (item.currency as string | null | undefined) ?? currency;
      const next: Record<string, unknown> = { ...item };
      for (const [field, source] of Object.entries(PURCHASE_ITEM_LEGACY_SOURCES)) {
        next[field] = legacyNumber(item[source], itemCurrency, field);
      }
      return next;
    });
  }
  return out as T;
}

/**
 * 쓰기 응답의 보유·원가 행(POST/PATCH /api/holdings, POST /api/trades). 예전과 같은 키·순서이고,
 * 옛 숫자 필드(current_price·shares·total_cost·total_shares)는 *_dec 에서 legacyNumber 로 만든다(외화 보유는 null).
 */
export async function readLegacyHoldingResult(userId: string, accountId: string, holdingId: string) {
  const [holding] = await sql`
    SELECT id, user_id, account_id, code, name, category, sub_category,
           current_price_dec::text AS current_price, shares_dec::text AS shares,
           target_pct::float, expense_ratio::float,
           created_at::text, updated_at::text, currency_code AS legacy_currency
    FROM holdings
    WHERE id = ${holdingId} AND user_id = ${userId} AND account_id = ${accountId}
  `;
  const [costBasis] = await sql`
    SELECT id, user_id, account_id, holding_id, total_cost_dec::text AS total_cost, total_shares_dec::text AS total_shares,
           updated_at::text, currency_code AS legacy_currency
    FROM cost_basis
    WHERE holding_id = ${holdingId} AND user_id = ${userId} AND account_id = ${accountId}
  `;
  return {
    holding: holding ? withLegacyNumbers(holding, HOLDING_LEGACY_FIELDS, LEGACY_CURRENCY_KEY, true) : undefined,
    costBasis: costBasis ? withLegacyNumbers(costBasis, COST_BASIS_LEGACY_FIELDS, LEGACY_CURRENCY_KEY, true) : undefined,
  };
}
