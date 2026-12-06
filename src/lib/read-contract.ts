// 조회 응답의 다중 통화 추가 필드(다중 통화 화면 1단계) — 서버 전용.
//
// 계약은 docs/multi-currency-api.md 에 적는다. 규칙:
// - 기존 필드의 값은 바꾸지 않는다. 새 필드만 더한다(구버전 앱·웹은 읽지 않는다).
// - 원본 통화 수량·단가·금액은 Decimal 문자열, 모르는 값은 null(0 으로 채우지 않는다).
// - 통화 코드로 분기하지 않는다. 표시 자릿수는 currencies 표의 minor_unit 을 그대로 내려준다.
import { sql } from "@/lib/db";
import { foreignWritesEnabled } from "@/lib/foreign-write";
import { multiply, parseMinorUnit } from "@/lib/money";
import {
  BASE_CURRENCY,
  dividendNeedsCurrentFx,
  toBaseAmount,
  toHoldingValuationFields,
  valueDividend,
  valueHolding,
  type FxSnapshot,
} from "@/lib/valuation";
import { resolveFxSnapshots, type FxResolver } from "@/lib/valuation-data";
import { withLegacyNumbers } from "@/lib/legacy-contract";

import type { CurrencyField } from "@/lib/currency-format";
export type { CurrencyField };

/** 켜진 통화 목록(코드순). */
export async function listCurrencies(): Promise<CurrencyField[]> {
  const rows = (await sql`
    SELECT code, minor_unit, name, symbol FROM currencies WHERE enabled = true ORDER BY code
  `) as { code: string; minor_unit: unknown; name: string; symbol: string | null }[];
  return rows.map((row) => ({ code: row.code, minor_unit: parseMinorUnit(row.minor_unit), name: row.name, symbol: row.symbol ?? null }));
}

/** GET /api/config 응답 */
export type ClientConfig = {
  /** 외화 입력(해외 종목 등록·외화 매수·소수 수량·세전/세후 배당)이 열렸는지 — 서버 플래그 + 0003 적용 여부 */
  foreign_writes_enabled: boolean;
  /** 기존 숫자 금액 필드의 통화 */
  base_currency: string;
  currencies: CurrencyField[];
};

export async function loadClientConfig(): Promise<ClientConfig> {
  const [enabled, currencies] = await Promise.all([foreignWritesEnabled().catch(() => false), listCurrencies().catch(() => [])]);
  return { foreign_writes_enabled: enabled, base_currency: BASE_CURRENCY.code, currencies };
}

// ── 배당 ──────────────────────────────────────────────────────────────

/** 배당 조회 SQL 이 함께 읽는 새 컬럼(문자열) */
export type DividendExtraRow = {
  currency_code?: string | null;
  amount_dec?: string | null;
  amount_basis?: string | null;
  gross_amount?: string | null;
  withholding_tax?: string | null;
  net_amount?: string | null;
  pay_fx_rate?: string | null;
  received_krw?: string | null;
  source?: string | null;
};

/** 배당 한 건의 새 응답 필드 */
export type DividendFields = {
  currency: string;
  /** 원본 통화 금액(세후가 있으면 세후, 없으면 세전, 옛 행은 옛 금액) */
  amount_dec: string | null;
  /** 세전·세후 구분: unknown(모름) | gross(세전) | net(세후) */
  basis: string;
  gross_amount: string | null;
  withholding_tax: string | null;
  net_amount: string | null;
  pay_fx_rate: string | null;
  received_krw: string | null;
  /** 행을 만든 경로: manual | auto_etf | import | null(0002 이전·모름) */
  source: string | null;
  /** 원화 금액(원 단위 반올림). 외화인데 실제 입금액·지급일 환율·현재 환율이 모두 없으면 null(알 수 없음) */
  amount_krw: number | null;
  /** amount_krw 를 정한 방법: original | received | pay_fx | current_fx | null */
  amount_krw_basis: string | null;
};

/** 배당 한 건의 새 응답 필드. fx 는 현재 환율(resolveDividendFx) — 실제 입금액·지급일 환율이 없을 때만 쓴다. */
export function dividendFields(row: DividendExtraRow, fx: Map<string, FxSnapshot>): DividendFields {
  const currency = row.currency_code ?? BASE_CURRENCY.code;
  const valuation = valueDividend(
    { currencyCode: currency, amount: row.amount_dec ?? null, receivedBase: row.received_krw ?? null, payFxRate: row.pay_fx_rate ?? null },
    fx.get(currency)
  );
  return {
    currency,
    amount_dec: row.amount_dec ?? null,
    basis: row.amount_basis ?? "unknown",
    gross_amount: row.gross_amount ?? null,
    withholding_tax: row.withholding_tax ?? null,
    net_amount: row.net_amount ?? null,
    pay_fx_rate: row.pay_fx_rate ?? null,
    received_krw: row.received_krw ?? null,
    source: row.source ?? null,
    amount_krw: toBaseAmount(valuation.amountBase),
    amount_krw_basis: valuation.basis,
  };
}

/** 현재 환율로 환산해야 하는 외화 배당의 통화만 환율을 조회한다(원화만 있으면 조회하지 않는다). */
export async function resolveDividendFx(rows: DividendExtraRow[], resolver?: FxResolver): Promise<Map<string, FxSnapshot>> {
  const currencies = new Set<string>();
  for (const row of rows) {
    const currency = row.currency_code ?? BASE_CURRENCY.code;
    if (dividendNeedsCurrentFx({ currencyCode: currency, amount: row.amount_dec ?? null, receivedBase: row.received_krw ?? null, payFxRate: row.pay_fx_rate ?? null })) {
      currencies.add(currency);
    }
  }
  if (currencies.size === 0) return new Map();
  return resolveFxSnapshots(currencies, resolver);
}

/**
 * 배당 행 목록에 새 필드를 더한다. 새 컬럼(currency_code 등)은 응답에서 빼고 이름을 정리한 필드로만 둔다.
 * 옛 숫자 필드 amount 는 옛 컬럼을 읽지 않는다 — SQL 이 그 자리에 amount_dec 텍스트를 읽어 두면 여기서
 * legacyNumber(원화 정수, 외화 null)로 바꾼다(src/lib/legacy-contract.ts).
 */
export async function withDividendFields<T extends Record<string, unknown>>(rows: T[], resolver?: FxResolver) {
  const extras = rows as unknown as DividendExtraRow[];
  const fx = await resolveDividendFx(extras, resolver);
  return rows.map((row) => {
    const legacy: Record<string, unknown> = withLegacyNumbers(row, ["amount"], "currency_code");
    for (const key of DIVIDEND_EXTRA_COLUMNS) delete legacy[key];
    return { ...legacy, ...dividendFields(row as DividendExtraRow, fx) };
  });
}

const DIVIDEND_EXTRA_COLUMNS = [
  "currency_code", "amount_dec", "amount_basis", "gross_amount", "withholding_tax", "net_amount", "pay_fx_rate", "received_krw", "source",
] as const;

// ── 매수 기록 ─────────────────────────────────────────────────────────

/** 매수 항목의 새 응답 필드(purchase_items JSON 에 더한다) */
export type PurchaseItemFields = {
  currency: string;
  quantity_dec: string | null;
  price_dec: string | null;
  amount_dec: string | null;
  /** 거래 당시 환율(원본 1 단위 = ? 원). 모르면 null */
  fx_rate: string | null;
  /** 실제 원화 결제액. 모르면 null */
  settled_krw: string | null;
  /** 수수료(원본 통화). 모르면 null */
  fee: string | null;
  fx_source: string | null;
};

// ── 자녀 보유 ─────────────────────────────────────────────────────────

export type ChildHoldingRow = Record<string, unknown> & {
  id: string;
  currency?: string | null;
  shares_dec?: string | null;
  avg_price_dec?: string | null;
  current_price_dec?: string | null;
};

/**
 * 자녀 보유 행에 valuation(HoldingValuationFields)을 더한다. 원가 = 수량 × 평단(원본 통화, 반올림 없음 — 화면 계산과 같다).
 * 자녀 보유는 매수 기록·결제액이 없으므로 외화 보유의 원화 원가는 현재 환율 기준(current_fx)이고 환율 손익·수수료·기타는 null(알 수 없음).
 */
export async function withChildValuation(rows: ChildHoldingRow[], resolver?: FxResolver) {
  const currencies = rows.map((row) => row.currency ?? BASE_CURRENCY.code);
  const fx = currencies.some((c) => c !== BASE_CURRENCY.code) ? await resolveFxSnapshots(currencies, resolver) : new Map<string, FxSnapshot>();
  return rows.map((row) => {
    const currency = row.currency ?? BASE_CURRENCY.code;
    const shares = row.shares_dec ?? null;
    const avg = row.avg_price_dec ?? null;
    const cost = shares !== null && avg !== null ? multiply(shares, avg) : null;
    const valuation = valueHolding(
      {
        currencyCode: currency,
        shares,
        currentPrice: row.current_price_dec ?? null,
        costOriginal: cost,
        costShares: cost === null ? null : shares,
        settledBase: null,
        costAtTradeFxBase: null,
      },
      fx.get(currency)
    );
    return { ...row, currency, valuation: toHoldingValuationFields(valuation) };
  });
}
