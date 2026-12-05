// 보유 평가 데이터 읽기 (서버 전용, 다중 통화 PR4) — 새 NUMERIC 컬럼과 환율 모듈로 평가한다.
//
// - holdings·cost_basis·dividends 의 새 컬럼(shares_dec, current_price_dec, total_cost_dec, total_shares_dec,
//   total_settled_krw, amount_dec, currency_code …)을 읽는다. 새 컬럼이 비어 있으면 옛 통화(mc_legacy_currency_code())
//   행일 때만 같은 값인 옛 정수 컬럼을 쓴다(0001 이 복사·동기화한 값). 다른 통화의 빈 값은 채우지 않는다.
// - 기준 통화가 아닌 통화만 환율을 조회한다(getFxRateWithFallback: fresh/stored/unavailable). 원화만 있으면 환율을 부르지 않는다.
// - 기존 소비처(대시보드·손익·매수 계산·리포트 등)에는 기준 통화로 환산한 기존 모양(Holding/CostBasis/Dividend)을 넘긴다.
//   원화 보유는 기존과 같은 값이 나온다. 새 정보는 Holding.valuation 등 추가 필드로만 넣는다.
import { sql } from "@/lib/db";
import { getFxRateWithFallback, getLatestStoredFxRate, isFxStale, NAVER_FX_QUOTE_CURRENCY, type FxRateResult } from "@/lib/fx";
import { getActivePortfolioAccountId } from "@/lib/portfolio-accounts";
import {
  BASE_CURRENCY,
  dividendNeedsCurrentFx,
  sumDividendsInBase,
  summarizeValuations,
  toHoldingValuationFields,
  toLegacyNumber,
  valueDividend,
  valueHolding,
  type DividendValuation,
  type FxSnapshot,
  type HoldingValuation,
  type ValuationTotals,
} from "@/lib/valuation";
import type { CostBasis, Dividend, Holding } from "@/types";

if (BASE_CURRENCY.code !== NAVER_FX_QUOTE_CURRENCY) {
  // 환율(fx_rates)은 "외화 1 = rate 원" 하나뿐이라 기준 통화가 환율 대상 통화와 다르면 환산할 수 없다.
  throw new Error(`기준 통화(${BASE_CURRENCY.code})와 환율 대상 통화(${NAVER_FX_QUOTE_CURRENCY})가 다릅니다.`);
}

/** 환율 조회 함수(테스트에서 바꿔 끼운다) */
export type FxResolver = (currency: string) => Promise<FxRateResult>;

export function toFxSnapshot(currency: string, result: FxRateResult): FxSnapshot {
  if (result.status === "unavailable") {
    return { currency, status: "unavailable", rate: null, asOf: null, isStale: false, fxRateId: null };
  }
  return {
    currency,
    status: result.status,
    rate: result.quote.rate,
    asOf: result.asOf,
    isStale: result.isStale,
    fxRateId: result.quote.fxRateId,
  };
}

/**
 * 최신 환율 조회가 실패한 통화는 이 시간 동안 외부 조회를 다시 하지 않고 저장된 값(fx_rates 마지막 값)만 쓴다 —
 * 출처가 막혔을 때 화면 요청마다 외부 재시도·타임아웃을 기다리지 않게(fx.ts 는 실패를 캐시하지 않는다).
 */
export const FX_FAILURE_GRACE_MS = 60 * 1000;
const fxFailedUntil = new Map<string, number>();

/** 테스트용: 실패 유예 기록을 지운다 */
export function clearFxFailureGrace() {
  fxFailedUntil.clear();
}

/** 기본 환율 조회: getFxRateWithFallback + 실패 유예. now 는 테스트에서 바꾼다. */
export async function resolveFxWithGrace(currency: string, now: () => number = Date.now): Promise<FxRateResult> {
  const until = fxFailedUntil.get(currency);
  if (until !== undefined && until > now()) {
    const stored = await getLatestStoredFxRate(currency).catch(() => null);
    if (!stored) return { status: "unavailable", error: "unknown" };
    return { status: "stored", quote: stored, asOf: stored.quotedAt ?? stored.rateDate, isStale: isFxStale(stored, now()), error: "unknown" };
  }
  const result = await getFxRateWithFallback(currency, { now });
  if (result.status === "fresh") fxFailedUntil.delete(currency);
  else fxFailedUntil.set(currency, now() + FX_FAILURE_GRACE_MS);
  return result;
}

/** 기준 통화가 아닌 통화들의 현재 환율. 조회 함수가 던져도 그 통화만 unavailable 로 둔다. */
export async function resolveFxSnapshots(
  currencies: Iterable<string>,
  resolver: FxResolver = (currency) => resolveFxWithGrace(currency)
): Promise<Map<string, FxSnapshot>> {
  const unique = [...new Set(currencies)].filter((c) => c && c !== BASE_CURRENCY.code).sort();
  const entries = await Promise.all(
    unique.map(async (currency) => {
      try {
        return [currency, toFxSnapshot(currency, await resolver(currency))] as const;
      } catch {
        return [currency, toFxSnapshot(currency, { status: "unavailable", error: "unknown" })] as const;
      }
    })
  );
  return new Map(entries);
}

// ── 행 읽기 ───────────────────────────────────────────────────────────

type HoldingRow = {
  id: string;
  user_id: string;
  account_id: string;
  code: string;
  name: string;
  category: string;
  sub_category: string;
  current_price: number;
  shares: number;
  target_pct: number;
  expense_ratio: number;
  created_at: string;
  updated_at: string;
  currency_code: string;
  shares_dec: string | null;
  current_price_dec: string | null;
};

type CostBasisRow = {
  id: string;
  user_id: string;
  account_id: string;
  holding_id: string;
  total_cost: number;
  total_shares: number;
  updated_at: string;
  currency_code: string;
  total_cost_dec: string | null;
  total_shares_dec: string | null;
  total_settled_krw: string | null;
  total_cost_at_trade_fx_krw: string | null;
};

type DividendRow = {
  id: string;
  user_id: string;
  account_id: string;
  holding_id: string;
  amount: number;
  memo: string | null;
  date: string;
  created_at: string;
  currency_code: string;
  amount_dec: string | null;
  received_krw: string | null;
  pay_fx_rate: string | null;
};

/** accountId 가 null 이면 사용자의 모든 계좌. 정렬은 getHoldings 와 같다(target_pct DESC). */
async function readHoldingRows(userId: string, accountId: string | null): Promise<HoldingRow[]> {
  const rows = await sql`
    SELECT id, user_id, account_id, code, name, category, sub_category,
           current_price, shares,
           target_pct::float, expense_ratio::float,
           created_at::text, updated_at::text,
           currency_code,
           COALESCE(shares_dec, CASE WHEN currency_code = mc_legacy_currency_code() THEN shares END)::text AS shares_dec,
           COALESCE(current_price_dec, CASE WHEN currency_code = mc_legacy_currency_code() THEN current_price END)::text
             AS current_price_dec
    FROM holdings
    WHERE user_id = ${userId} AND (${accountId}::uuid IS NULL OR account_id = ${accountId}::uuid)
    ORDER BY target_pct DESC
  `;
  return rows as unknown as HoldingRow[];
}

async function readCostBasisRows(userId: string, accountId: string | null): Promise<CostBasisRow[]> {
  const rows = await sql`
    SELECT id, user_id, account_id, holding_id, total_cost, total_shares,
           updated_at::text,
           currency_code,
           COALESCE(total_cost_dec, CASE WHEN currency_code = mc_legacy_currency_code() THEN total_cost END)::text
             AS total_cost_dec,
           COALESCE(total_shares_dec, CASE WHEN currency_code = mc_legacy_currency_code() THEN total_shares END)::text
             AS total_shares_dec,
           total_settled_krw::text AS total_settled_krw,
           total_cost_at_trade_fx_krw::text AS total_cost_at_trade_fx_krw
    FROM cost_basis
    WHERE user_id = ${userId} AND (${accountId}::uuid IS NULL OR account_id = ${accountId}::uuid)
  `;
  return rows as unknown as CostBasisRow[];
}

/** sinceLastYear: 연금 계산과 같은 최근 1년(DB 기준 CURRENT_DATE − 1년 초과) 배당만 */
async function readDividendRows(userId: string, accountId: string | null, sinceLastYear = false): Promise<DividendRow[]> {
  const rows = await sql`
    SELECT id, user_id, account_id, holding_id, amount, memo,
           date::text, created_at::text,
           currency_code,
           COALESCE(amount_dec, CASE WHEN currency_code = mc_legacy_currency_code() THEN amount END)::text AS amount_dec,
           received_krw::text AS received_krw,
           pay_fx_rate::text AS pay_fx_rate
    FROM dividends
    WHERE user_id = ${userId} AND (${accountId}::uuid IS NULL OR account_id = ${accountId}::uuid)
      AND (NOT ${sinceLastYear}::boolean OR date > CURRENT_DATE - INTERVAL '1 year')
    ORDER BY date DESC
  `;
  return rows as unknown as DividendRow[];
}

// ── 평가 ──────────────────────────────────────────────────────────────

export type ValuedHolding = {
  /** 기존 모양 + valuation 필드(current_price = 기준 통화 단가, shares = 수량 number) */
  holding: Holding;
  valuation: HoldingValuation;
};

export type ValuedDividend = {
  /** 기존 모양(amount = 기준 통화 금액 number, 구하지 못하면 0) + 새 필드 */
  dividend: Dividend & {
    currency_code: string;
    amount_dec: string | null;
    amount_krw: number | null;
    amount_krw_basis: DividendValuation["basis"];
  };
  valuation: DividendValuation;
};

export type PortfolioValuation = {
  holdings: ValuedHolding[];
  /** 기존 getCostBases 와 같은 행 목록. total_cost 는 기준 통화 원가(같은 통화면 원래 값) */
  costBases: CostBasis[];
  totals: ValuationTotals;
  dividends: ValuedDividend[];
  dividendTotal: ReturnType<typeof sumDividendsInBase>;
  /** 평가에 쓴 외화 환율(통화 코드순) */
  fx: FxSnapshot[];
};

function legacyHolding(row: HoldingRow, valuation: HoldingValuation): Holding {
  return {
    id: row.id,
    user_id: row.user_id,
    account_id: row.account_id,
    code: row.code,
    name: row.name,
    category: row.category,
    sub_category: row.sub_category,
    // 기준 통화 단가(같은 통화면 원래 단가). 합계에서 뺀 보유는 0 → 평가액 0 으로 기존 계산에서도 빠진다.
    current_price: valuation.included ? toLegacyNumber(valuation.currentPriceBase!) : 0,
    shares: toLegacyNumber(valuation.shares),
    target_pct: row.target_pct,
    expense_ratio: row.expense_ratio,
    created_at: row.created_at,
    updated_at: row.updated_at,
    valuation: toHoldingValuationFields(valuation),
  };
}

function legacyCostBasis(row: CostBasisRow, valuation: HoldingValuation | undefined): CostBasis {
  let totalCost: number;
  if (valuation) {
    totalCost = valuation.included ? toLegacyNumber(valuation.costBase!) : 0;
  } else {
    // 보유 행이 없는 원가 행(기존 응답에도 그대로 있던 것) — 같은 통화일 때만 값을 둔다
    totalCost = row.currency_code === BASE_CURRENCY.code && row.total_cost_dec !== null ? toLegacyNumber(row.total_cost_dec) : 0;
  }
  return {
    id: row.id,
    user_id: row.user_id,
    account_id: row.account_id,
    holding_id: row.holding_id,
    total_cost: totalCost,
    total_shares: row.total_shares_dec === null ? 0 : toLegacyNumber(row.total_shares_dec),
    updated_at: row.updated_at,
  };
}

export type LoadOptions = {
  /** 배당도 읽어 기준 통화로 환산한다 */
  dividends?: boolean | "last-year";
  fxResolver?: FxResolver;
};

/** 읽은 행을 평가한다(환율 조회 포함). 계좌 하나 또는 여러 계좌의 행을 받는다. */
export async function valueRows(
  holdingRows: HoldingRow[],
  costRows: CostBasisRow[],
  dividendRows: DividendRow[],
  fxResolver?: FxResolver
): Promise<PortfolioValuation> {
  const currencies = new Set<string>(holdingRows.map((h) => h.currency_code));
  for (const d of dividendRows) {
    if (dividendNeedsCurrentFx({ currencyCode: d.currency_code, amount: d.amount_dec, receivedBase: d.received_krw, payFxRate: d.pay_fx_rate })) {
      currencies.add(d.currency_code);
    }
  }
  const fxMap = await resolveFxSnapshots(currencies, fxResolver);

  // 기존 computeHoldingsWithPnL 과 같이 holding_id 로 찾고, 같은 id 가 여럿이면 마지막 행
  const cbMap = new Map(costRows.map((cb) => [cb.holding_id, cb]));
  const holdings = holdingRows.map((row) => {
    const cb = cbMap.get(row.id);
    const valuation = valueHolding(
      {
        currencyCode: row.currency_code,
        shares: row.shares_dec,
        currentPrice: row.current_price_dec,
        costOriginal: cb ? cb.total_cost_dec : null,
        costShares: cb ? cb.total_shares_dec : null,
        settledBase: cb ? cb.total_settled_krw : null,
        costAtTradeFxBase: cb ? cb.total_cost_at_trade_fx_krw : null,
      },
      fxMap.get(row.currency_code)
    );
    return { holding: legacyHolding(row, valuation), valuation };
  });
  const byId = new Map(holdings.map((h) => [h.holding.id, h.valuation]));
  const costBases = costRows.map((row) => legacyCostBasis(row, byId.get(row.holding_id)));

  const dividends = dividendRows.map((row) => {
    const valuation = valueDividend(
      { currencyCode: row.currency_code, amount: row.amount_dec, receivedBase: row.received_krw, payFxRate: row.pay_fx_rate },
      fxMap.get(row.currency_code)
    );
    const amountKrw = valuation.amountBase === null ? null : toLegacyNumber(valuation.amountBase);
    return {
      dividend: {
        id: row.id,
        user_id: row.user_id,
        account_id: row.account_id,
        holding_id: row.holding_id,
        amount: amountKrw ?? 0,
        memo: row.memo,
        date: row.date,
        created_at: row.created_at,
        currency_code: row.currency_code,
        amount_dec: row.amount_dec,
        amount_krw: amountKrw,
        amount_krw_basis: valuation.basis,
      },
      valuation,
    };
  });
  const totals = summarizeValuations(holdings.map((h) => h.valuation));
  const dividendTotal = sumDividendsInBase(dividends.map((d) => d.valuation));
  // 실제로 쓴 환율만(보유 또는 현재 환율로 환산한 배당)
  const usedFx = [...fxMap.values()];
  return { holdings, costBases, totals, dividends, dividendTotal, fx: usedFx };
}

/** 계좌 하나(accountId 생략 시 활성 계좌 — 쿠키)를 평가한다. */
export async function loadAccountValuation(userId: string, accountId?: string, options: LoadOptions = {}): Promise<PortfolioValuation> {
  const id = accountId ?? (await getActivePortfolioAccountId(userId));
  return loadValuation(userId, id, options);
}

/** accountId 가 null 이면 사용자의 모든 계좌를 한 번에 읽어 평가한다(계좌별로 나누려면 groupByAccount). */
export async function loadValuation(userId: string, accountId: string | null, options: LoadOptions = {}): Promise<PortfolioValuation> {
  const [holdingRows, costRows, dividendRows] = await Promise.all([
    readHoldingRows(userId, accountId),
    readCostBasisRows(userId, accountId),
    options.dividends ? readDividendRows(userId, accountId, options.dividends === "last-year") : Promise.resolve([] as DividendRow[]),
  ]);
  return valueRows(holdingRows, costRows, dividendRows, options.fxResolver);
}

/** 보유·배당이 없는 계좌의 평가 결과 */
export function emptyValuation(fx: FxSnapshot[] = []): PortfolioValuation {
  return { holdings: [], costBases: [], totals: summarizeValuations([]), dividends: [], dividendTotal: sumDividendsInBase([]), fx };
}

/** 여러 계좌를 읽은 평가 결과를 계좌별 평가로 나눈다(환율은 한 번만 조회한 값을 같이 쓴다). */
export function splitByAccount(valuation: PortfolioValuation): Map<string, PortfolioValuation> {
  const ids = new Set<string>([
    ...valuation.holdings.map((h) => String(h.holding.account_id)),
    ...valuation.dividends.map((d) => String(d.dividend.account_id)),
  ]);
  const result = new Map<string, PortfolioValuation>();
  for (const id of ids) {
    const holdings = valuation.holdings.filter((h) => String(h.holding.account_id) === id);
    const dividends = valuation.dividends.filter((d) => String(d.dividend.account_id) === id);
    result.set(id, {
      holdings,
      costBases: valuation.costBases.filter((cb) => String(cb.account_id) === id),
      totals: summarizeValuations(holdings.map((h) => h.valuation)),
      dividends,
      dividendTotal: sumDividendsInBase(dividends.map((d) => d.valuation)),
      fx: valuation.fx,
    });
  }
  return result;
}

// ── 매수 후 평가액(purchase_records.total_value_after) ────────────────
//
// 매수 기록의 total_value_after 는 "그 매수를 반영한 뒤 계좌의 기준 통화 평가액"이다. 예전에는 옛 INTEGER 컬럼의
// SUM(shares × current_price)라 외화 보유(옛 컬럼 NULL)가 빠졌다. 이제 평가 모듈과 같은 규칙으로 계산한다:
//   - 보유마다 q·P·R (기준 통화 보유는 R = 1, 외화는 현재 환율 — resolveFxSnapshots, fresh/stored/unavailable).
//   - 환율이 없는(unavailable) 외화 보유는 합계에서 빼고 purchase_records.fx_missing = true (valueHolding 의 included = false,
//     summarizeValuations 의 incomplete 와 같다). 없는 환율을 지어내지 않는다.
//   - 합계는 반올림 없이 더한 뒤 기준 통화 자릿수로 한 번 반올림한다(ROUND(numeric) = money.ts ROUNDING_MODE).
// 매수 문장들과 같은 트랜잭션 안에서 실행해야 그 매수가 반영된 수량·현재가로 계산된다(원자적). Neon HTTP 트랜잭션은
// 중간에 외부 조회를 할 수 없으므로 환율은 트랜잭션 전에 받아 두고(resolveValueAfterFx), 합계만 SQL 로 계산한다.
// 원화만 있는 계좌는 환율을 조회하지 않고, 값은 예전 SUM(shares × current_price)와 같다(원화 행은 옛·새 컬럼이 같은 값).
// src/test/value-after.db.test.ts 가 이 SQL 의 결과와 loadValuation 의 totals 가 같은지 확인한다.

/** 매수 후 평가액 계산에 쓸 현재 환율: 계좌 보유 통화 + extraCurrencies(이번에 새로 생길 보유의 통화). */
export async function resolveValueAfterFx(
  userId: string,
  accountId: string,
  extraCurrencies: Iterable<string | null | undefined> = [],
  fxResolver?: FxResolver
): Promise<Map<string, FxSnapshot>> {
  const rows = (await sql`
    SELECT DISTINCT currency_code FROM holdings WHERE user_id = ${userId} AND account_id = ${accountId}::uuid
  `) as { currency_code: string }[];
  const currencies = new Set<string>(rows.map((r) => r.currency_code));
  for (const c of extraCurrencies) if (c) currencies.add(c);
  return resolveFxSnapshots(currencies, fxResolver);
}

/** 매수 기록 하나의 total_value_after·fx_missing 을 같은 트랜잭션 안에서 채우는 문장. */
export function updateTotalValueAfter(recordId: string, userId: string, accountId: string, fx: Map<string, FxSnapshot>) {
  const known = [...fx.values()].filter((s) => s.status !== "unavailable" && s.rate !== null);
  const codes = known.map((s) => s.currency);
  const rates = known.map((s) => s.rate as string);
  return sql`
    UPDATE purchase_records
    SET (total_value_after, fx_missing) = (
      SELECT COALESCE(ROUND(SUM(v.qty * v.price * v.rate) FILTER (WHERE v.rate IS NOT NULL), ${BASE_CURRENCY.minorUnit}::int), 0),
             COALESCE(bool_or(v.rate IS NULL OR v.qty IS NULL OR v.price IS NULL), false)
      FROM (
        SELECT COALESCE(h.shares_dec, CASE WHEN h.currency_code = mc_legacy_currency_code() THEN h.shares END) AS qty,
               COALESCE(h.current_price_dec, CASE WHEN h.currency_code = mc_legacy_currency_code() THEN h.current_price END) AS price,
               CASE WHEN h.currency_code = ${BASE_CURRENCY.code} THEN 1::numeric ELSE fx.rate END AS rate
        FROM holdings h
        LEFT JOIN unnest(${codes}::text[], ${rates}::numeric[]) AS fx(code, rate) ON fx.code = h.currency_code
        WHERE h.user_id = ${userId} AND h.account_id = ${accountId}::uuid
      ) v
    )
    WHERE id = ${recordId}
  `;
}
