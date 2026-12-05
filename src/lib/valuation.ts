// 보유 평가 모듈 (다중 통화 PR4) — 순수 계산. 서버와 클라이언트가 함께 쓴다(DB·환율 조회는 valuation-data.ts).
//
// 하는 일
// - 보유 하나를 원본 통화(평가액·원가·평단)와 기준 통화(원화 환산 평가액·원가, 주가 손익, 환율 손익)로 평가한다.
// - 기준 통화와 같은 통화의 보유는 환율 1, 환율 손익 0 이다.
// - 환율이 없는(unavailable) 외화 보유는 기준 통화 합계에서 빼고, 합계에 '불완전'(incomplete)을 표시한다.
// - 손익은 주가 (q·P − C)·R / 환율 C·R − Cb / 수수료·기타 K − Cb 로 나눈다(Cb = 체결금액을 거래 당시 환율로 환산한 원가 합,
//   cost_basis.total_cost_at_trade_fx_krw. K = 실제 원화 결제액 합, cost_basis.total_settled_krw). Cb 가 없으면 환율 손익과
//   수수료·기타가, K 가 없으면 수수료·기타가 null(알 수 없음)이다. 다른 값으로 채우지 않는다.
//
// 규칙
// - 금액 계산·합산은 모두 money.ts(Decimal)로 한다. number 는 기존 응답 필드에 넣을 때만 마지막에 바꾼다.
// - 통화 코드로 분기하지 않는다. 기준 통화는 BASE_CURRENCY 하나이고, 비교는 "보유 통화 = 기준 통화"뿐이다.
// - 결과의 Decimal 은 서버 안에서만 쓴다. 화면(클라이언트 컴포넌트)·API 로 넘길 때는 toHoldingValuationFields 의
//   문자열·숫자 필드로 바꾼다(Decimal 객체는 직렬화되지 않는다).
import {
  Dec,
  multiply,
  parseDecimal,
  parseNullableDecimal,
  roundMoney,
  splitPnl,
  sumDecimals,
  sumNullableDecimals,
  toDecimalString,
  type CurrencyInfo,
  type DecimalInput,
} from "@/lib/money";

/**
 * 기준(표시) 통화 — 설정은 여기 한 곳이다. 원화 합계·기존 숫자 응답 필드(원)가 이 통화다.
 * 환율 모듈(fx.ts)의 대상 통화(NAVER_FX_QUOTE_CURRENCY)와 같아야 한다(valuation-data.ts 가 시작할 때 확인한다).
 * minorUnit 은 currencies 표의 이 통화 minor_unit 과 같다(src/test/valuation.db.test.ts 가 확인한다).
 */
export const BASE_CURRENCY: Readonly<CurrencyInfo> = Object.freeze({ code: "KRW", minorUnit: 0 });

/** 기준 통화가 아닌(외화) 보유의 소수 수량 자릿수(사용자 결정 2026-12-04: 미국 종목 소수 8자리). */
export const FOREIGN_QUANTITY_DECIMALS = 8;

/** 보유 통화에 따른 수량 소수 자릿수. 기준 통화 보유는 정수(0), 외화 보유는 FOREIGN_QUANTITY_DECIMALS. */
export function quantityDecimalsFor(currencyCode: string | null | undefined, base: CurrencyInfo = BASE_CURRENCY): number {
  return !currencyCode || currencyCode === base.code ? 0 : FOREIGN_QUANTITY_DECIMALS;
}

/** 평가에 쓴 환율 상태: base = 기준 통화라 환율 불필요, 나머지는 fx.ts getFxRateWithFallback 의 status */
export type FxStatus = "base" | "fresh" | "stored" | "unavailable";

/** 통화 하나의 현재 환율 정보(평가 시점). rate 는 "그 통화 1 단위 = rate 기준 통화"(fx_rates.rate). */
export type FxSnapshot = {
  currency: string;
  status: Exclude<FxStatus, "base">;
  /** Decimal 문자열. unavailable 이면 null */
  rate: string | null;
  /** 기준 시각(고시 시각, 없으면 고시일). unavailable 이면 null */
  asOf: string | null;
  isStale: boolean;
  /** 평가에 쓴 fx_rates 행 id. unavailable 이면 null */
  fxRateId: string | null;
};

export type HoldingValuationInput = {
  currencyCode: string;
  /** holdings.shares_dec. null 이면 값이 없는 행(평가에서 뺀다) */
  shares: DecimalInput | null;
  /** holdings.current_price_dec. null 이면 값이 없는 행(평가에서 뺀다) */
  currentPrice: DecimalInput | null;
  /** cost_basis.total_cost_dec. 원가 행이 없으면 null(기존 계산처럼 0 으로 본다) */
  costOriginal: DecimalInput | null;
  /** cost_basis.total_shares_dec. 원가 행이 없으면 null(0) */
  costShares: DecimalInput | null;
  /** cost_basis.total_settled_krw(실제 기준 통화 결제액 합). 모르면 null */
  settledBase: DecimalInput | null;
  /** cost_basis.total_cost_at_trade_fx_krw(체결금액 × 거래 당시 환율 합, 수수료 제외). 모르면 null */
  costAtTradeFxBase?: DecimalInput | null;
};

/**
 * 기준 통화 원가를 어떻게 정했는지: original = 같은 통화, settled = 실제 결제액 합(K),
 * trade_fx = 거래 당시 환율 원가(Cb, K 가 없을 때), current_fx = 원본 원가 × 현재 환율(K·Cb 모두 없을 때)
 */
export type CostBaseBasis = "original" | "settled" | "trade_fx" | "current_fx";

export type HoldingValuation = {
  currencyCode: string;
  isBaseCurrency: boolean;
  shares: Dec;
  currentPrice: Dec;
  costOriginal: Dec;
  costShares: Dec;
  /** 원본 통화 평가액 q·P */
  marketValueOriginal: Dec;
  /** 원본 통화 평단 C / 원가 수량. 원가 수량이 0 이면 null */
  avgPriceOriginal: Dec | null;
  fx: { status: FxStatus; rate: Dec | null; asOf: string | null; isStale: boolean; fxRateId: string | null };
  /** 기준 통화 합계에 넣었는지(환율이 없거나 값이 빈 행은 false) */
  included: boolean;
  /** shares/current_price 값이 비어 평가하지 못한 행 */
  dataMissing: boolean;
  /** 기준 통화 단가 P·R */
  currentPriceBase: Dec | null;
  /** 기준 통화 평가액 q·P·R */
  marketValueBase: Dec | null;
  /** 기준 통화 원가 */
  costBase: Dec | null;
  costBaseBasis: CostBaseBasis | null;
  /** 실제 결제액 합 K (모르면 null) */
  settledBase: Dec | null;
  /** 거래 당시 환율 원가 Cb (모르면 null). 같은 통화면 C */
  costAtTradeFxBase: Dec | null;
  /** 주가 손익 (q·P − C)·R */
  pricePnlBase: Dec | null;
  /** 환율 손익 C·R − Cb. 같은 통화면 0, 거래 당시 환율 원가를 모르면 null(알 수 없음) */
  fxPnlBase: Dec | null;
  /**
   * 수수료·기타 K − Cb (실제 결제액 중 체결금액 밖의 부분 — 수수료·환전 비용 등). 손익에서 빠지는 쪽(+면 비용).
   * 같은 통화면 0(원화 원가는 수수료 포함 금액이라 따로 나누지 않는다 — 환율 손익 0 과 같은 취급). K 또는 Cb 를 모르면 null.
   */
  feeOtherBase: Dec | null;
  /** 기준 통화 손익 = 평가액 − 원가 */
  pnlBase: Dec | null;
};

const ZERO = new Dec(0);
const ONE = new Dec(1);

/**
 * 보유 하나를 평가한다.
 * - 같은 통화: R = 1, 원가 = C, 주가 손익 = q·P − C, 환율 손익 = 0, 수수료·기타 = 0.
 * - 외화 + 환율 있음: 주가 손익 = (q·P − C)·R, 환율 손익 = C·R − Cb(Cb 없으면 null), 수수료·기타 = K − Cb(K 또는 Cb 없으면 null).
 *   원가는 K → Cb → C·R(현재 환율) 순. 따라서 K 가 있으면 손익 = 주가 + 환율 − 수수료·기타,
 *   K 없이 Cb 만 있으면 손익 = 주가 + 환율(수수료·기타 null), 둘 다 없으면 손익 = 주가(환율·수수료·기타 null).
 *   (money.ts splitPnl 과 같은 식이다.)
 * - 외화 + 환율 없음: 기준 통화 값은 모두 null, 합계에서 뺀다.
 */
export function valueHolding(
  input: HoldingValuationInput,
  fx: FxSnapshot | null | undefined,
  base: CurrencyInfo = BASE_CURRENCY
): HoldingValuation {
  const isBaseCurrency = input.currencyCode === base.code;
  const sharesRaw = parseNullableDecimal(input.shares);
  const priceRaw = parseNullableDecimal(input.currentPrice);
  const dataMissing = sharesRaw === null || priceRaw === null;
  const shares = sharesRaw ?? ZERO;
  const currentPrice = priceRaw ?? ZERO;
  const costOriginal = parseNullableDecimal(input.costOriginal) ?? ZERO;
  const costShares = parseNullableDecimal(input.costShares) ?? ZERO;
  const settledBase = parseNullableDecimal(input.settledBase);
  const costAtTradeFxBase = isBaseCurrency ? costOriginal : parseNullableDecimal(input.costAtTradeFxBase);
  const marketValueOriginal = shares.times(currentPrice);
  const avgPriceOriginal = costShares.greaterThan(0) ? costOriginal.dividedBy(costShares) : null;

  const fxInfo: HoldingValuation["fx"] = isBaseCurrency
    ? { status: "base", rate: ONE, asOf: null, isStale: false, fxRateId: null }
    : fx && fx.currency === input.currencyCode && fx.status !== "unavailable" && fx.rate !== null
      ? { status: fx.status, rate: parseDecimal(fx.rate), asOf: fx.asOf, isStale: fx.isStale, fxRateId: fx.fxRateId }
      : { status: "unavailable", rate: null, asOf: null, isStale: false, fxRateId: null };

  const empty = {
    currencyCode: input.currencyCode,
    isBaseCurrency,
    shares,
    currentPrice,
    costOriginal,
    costShares,
    marketValueOriginal,
    avgPriceOriginal,
    fx: fxInfo,
    dataMissing,
    settledBase,
    costAtTradeFxBase,
  };
  if (dataMissing || fxInfo.rate === null) {
    return {
      ...empty,
      included: false,
      currentPriceBase: null,
      marketValueBase: null,
      costBase: null,
      costBaseBasis: null,
      pricePnlBase: null,
      fxPnlBase: null,
      feeOtherBase: null,
      pnlBase: null,
    };
  }

  const rate = fxInfo.rate;
  const split = splitPnl({
    quantity: shares,
    currentPrice,
    costInOriginal: costOriginal,
    costInBaseAtTradeRate: costAtTradeFxBase,
    settledInBase: settledBase,
    currentFxRate: rate,
    currencyCode: input.currencyCode,
    baseCurrencyCode: base.code,
  });
  const marketValueBase = split.marketValueBase as Dec;
  let costBase: Dec;
  let costBaseBasis: CostBaseBasis;
  if (isBaseCurrency) {
    costBase = costOriginal;
    costBaseBasis = "original";
  } else if (settledBase !== null) {
    costBase = settledBase;
    costBaseBasis = "settled";
  } else if (costAtTradeFxBase !== null) {
    costBase = costAtTradeFxBase;
    costBaseBasis = "trade_fx";
  } else {
    costBase = costOriginal.times(rate);
    costBaseBasis = "current_fx";
  }

  return {
    ...empty,
    included: true,
    currentPriceBase: currentPrice.times(rate),
    marketValueBase,
    costBase,
    costBaseBasis,
    pricePnlBase: split.pricePnl,
    fxPnlBase: split.fxPnl,
    feeOtherBase: isBaseCurrency ? ZERO : split.costsInBase,
    pnlBase: marketValueBase.minus(costBase),
  };
}

export type ValuationTotals = {
  /** 합계에 넣은 보유의 기준 통화 평가액 합 */
  marketValueBase: Dec;
  costBase: Dec;
  pnlBase: Dec;
  pricePnlBase: Dec;
  /** 합계에 넣은 보유 중 하나라도 환율 손익을 모르면 null */
  fxPnlBase: Dec | null;
  /** 합계에 넣은 보유 중 하나라도 수수료·기타를 모르면 null */
  feeOtherBase: Dec | null;
  /** 환율이 없거나 값이 비어 합계에서 뺀 보유가 있으면 true */
  incomplete: boolean;
  includedCount: number;
  excludedCount: number;
};

/** 보유 평가 목록의 기준 통화 합계. 뺀 보유가 있으면 incomplete. */
export function summarizeValuations(valuations: readonly HoldingValuation[]): ValuationTotals {
  const included = valuations.filter((v) => v.included);
  const excludedCount = valuations.length - included.length;
  return {
    marketValueBase: sumDecimals(included.map((v) => v.marketValueBase as Dec)),
    costBase: sumDecimals(included.map((v) => v.costBase as Dec)),
    pnlBase: sumDecimals(included.map((v) => v.pnlBase as Dec)),
    pricePnlBase: sumDecimals(included.map((v) => v.pricePnlBase as Dec)),
    fxPnlBase: sumNullableDecimals(included.map((v) => v.fxPnlBase)),
    feeOtherBase: sumNullableDecimals(included.map((v) => v.feeOtherBase)),
    incomplete: excludedCount > 0,
    includedCount: included.length,
    excludedCount,
  };
}

// ── 배당 ──────────────────────────────────────────────────────────────

export type DividendValuationInput = {
  currencyCode: string;
  /** dividends.amount_dec (원본 통화) */
  amount: DecimalInput | null;
  /** dividends.received_krw — 실제 받은 기준 통화 금액. 모르면 null */
  receivedBase: DecimalInput | null;
  /** dividends.pay_fx_rate — 지급일 환율. 모르면 null */
  payFxRate: DecimalInput | null;
};

/** 배당의 기준 통화 금액을 어디서 얻었는지 */
export type DividendBaseBasis = "original" | "received" | "pay_fx" | "current_fx";

export type DividendValuation = {
  currencyCode: string;
  amountOriginal: Dec | null;
  /** 기준 통화 금액. 구하지 못하면 null(합계에서 뺀다) */
  amountBase: Dec | null;
  basis: DividendBaseBasis | null;
};

/**
 * 배당 한 건의 기준 통화 금액: 같은 통화면 그대로, 외화면 실제 받은 금액 → 지급일 환율 → 현재 환율 순.
 * 셋 다 없으면 null(합계에서 빼고 incomplete). 계산한 값은 저장하지 않는다.
 */
export function valueDividend(
  input: DividendValuationInput,
  fx: FxSnapshot | null | undefined,
  base: CurrencyInfo = BASE_CURRENCY
): DividendValuation {
  const amountOriginal = parseNullableDecimal(input.amount);
  if (input.currencyCode === base.code) {
    return { currencyCode: input.currencyCode, amountOriginal, amountBase: amountOriginal, basis: amountOriginal ? "original" : null };
  }
  const received = parseNullableDecimal(input.receivedBase);
  if (received !== null) return { currencyCode: input.currencyCode, amountOriginal, amountBase: received, basis: "received" };
  if (amountOriginal === null) return { currencyCode: input.currencyCode, amountOriginal, amountBase: null, basis: null };
  const payRate = parseNullableDecimal(input.payFxRate);
  if (payRate !== null) {
    return { currencyCode: input.currencyCode, amountOriginal, amountBase: multiply(amountOriginal, payRate), basis: "pay_fx" };
  }
  if (fx && fx.currency === input.currencyCode && fx.status !== "unavailable" && fx.rate !== null) {
    return { currencyCode: input.currencyCode, amountOriginal, amountBase: multiply(amountOriginal, fx.rate), basis: "current_fx" };
  }
  return { currencyCode: input.currencyCode, amountOriginal, amountBase: null, basis: null };
}

/** 배당 기준 통화 합계. 구하지 못한 건은 빼고 incomplete. */
export function sumDividendsInBase(valuations: readonly DividendValuation[]): { total: Dec; incomplete: boolean } {
  const known = valuations.filter((v) => v.amountBase !== null);
  return { total: sumDecimals(known.map((v) => v.amountBase as Dec)), incomplete: known.length !== valuations.length };
}

/** 배당 기록이 기준 통화 금액이 아닌 외화 원본으로 환산이 필요한지(현재 환율을 미리 조회할 통화 고르기용) */
export function dividendNeedsCurrentFx(input: DividendValuationInput, base: CurrencyInfo = BASE_CURRENCY): boolean {
  return input.currencyCode !== base.code && input.receivedBase === null && input.payFxRate === null;
}

// ── 응답(직렬화) 필드 ─────────────────────────────────────────────────

/** 기존 숫자 응답 필드(기준 통화, number)로 바꾼다 — 반올림하지 않는다(기존 계산과 같은 값). */
export function toLegacyNumber(value: DecimalInput): number {
  return parseDecimal(value).toNumber();
}

/** 새 기준 통화 응답 필드: 기준 통화 자릿수로 반올림한 number. null 은 null(알 수 없음). */
export function toBaseAmount(value: Dec | null, base: CurrencyInfo = BASE_CURRENCY): number | null {
  return value === null ? null : roundMoney(value, base).toNumber();
}

/** 보유 하나의 새 응답 필드(직렬화 가능). 원본 통화 금액·단가는 Decimal 문자열. */
export type HoldingValuationFields = {
  currency_code: string;
  shares_dec: string;
  current_price_original: string;
  avg_price_original: string | null;
  market_value_original: string;
  total_cost_original: string;
  /** 기준 통화 평가액·원가(Decimal 문자열, 반올림 안 함). 합계에서 뺀 보유는 null — 외화 보유 합산은 이 값으로 한다 */
  market_value_krw: string | null;
  cost_krw: string | null;
  /** 주가 손익(기준 통화). 합계에서 뺀 보유는 null */
  price_pnl_krw: number | null;
  /** 환율 손익 C·R − Cb (기준 통화). null = 알 수 없음(거래 당시 환율 원가 미상 또는 환율 없음) */
  fx_pnl_krw: number | null;
  /** 수수료·기타 K − Cb (기준 통화, +면 비용). null = 알 수 없음(결제액·거래 당시 환율 원가 미상 또는 환율 없음) */
  fee_other_krw: number | null;
  /** 거래 당시 환율 원가 Cb (Decimal 문자열). 모르면 null */
  cost_at_trade_fx_krw: string | null;
  /** 기준 통화 원가를 정한 방법 */
  cost_krw_basis: CostBaseBasis | null;
  fx_rate: string | null;
  fx_status: FxStatus;
  fx_as_of: string | null;
  fx_is_stale: boolean;
  /** false 면 환율이 없거나 값이 비어 기준 통화 합계에서 뺀 보유(기존 숫자 필드는 0) */
  valuation_included: boolean;
};

export function toHoldingValuationFields(v: HoldingValuation, base: CurrencyInfo = BASE_CURRENCY): HoldingValuationFields {
  return {
    currency_code: v.currencyCode,
    shares_dec: toDecimalString(v.shares),
    current_price_original: toDecimalString(v.currentPrice),
    avg_price_original: v.avgPriceOriginal === null ? null : toDecimalString(v.avgPriceOriginal),
    market_value_original: toDecimalString(v.marketValueOriginal),
    total_cost_original: toDecimalString(v.costOriginal),
    market_value_krw: v.marketValueBase === null ? null : toDecimalString(v.marketValueBase),
    cost_krw: v.costBase === null ? null : toDecimalString(v.costBase),
    price_pnl_krw: toBaseAmount(v.pricePnlBase, base),
    fx_pnl_krw: toBaseAmount(v.fxPnlBase, base),
    fee_other_krw: toBaseAmount(v.feeOtherBase, base),
    cost_at_trade_fx_krw: v.costAtTradeFxBase === null ? null : toDecimalString(v.costAtTradeFxBase),
    cost_krw_basis: v.costBaseBasis,
    fx_rate: v.fx.rate === null ? null : toDecimalString(v.fx.rate),
    fx_status: v.fx.status,
    fx_as_of: v.fx.asOf,
    fx_is_stale: v.fx.isStale,
    valuation_included: v.included,
  };
}

/** 합계의 새 응답 필드 */
export type ValuationTotalsFields = {
  base_currency: string;
  total_price_pnl_krw: number;
  /** null = 하나라도 환율 손익을 알 수 없음 */
  total_fx_pnl_krw: number | null;
  /** null = 하나라도 수수료·기타를 알 수 없음 */
  total_fee_other_krw: number | null;
  /** true = 환율이 없어 원화 합계에서 뺀 보유가 있음 */
  valuation_incomplete: boolean;
  excluded_holding_count: number;
};

export function toValuationTotalsFields(t: ValuationTotals, base: CurrencyInfo = BASE_CURRENCY): ValuationTotalsFields {
  return {
    base_currency: base.code,
    total_price_pnl_krw: toBaseAmount(t.pricePnlBase, base) as number,
    total_fx_pnl_krw: toBaseAmount(t.fxPnlBase, base),
    total_fee_other_krw: toBaseAmount(t.feeOtherBase, base),
    valuation_incomplete: t.incomplete,
    excluded_holding_count: t.excludedCount,
  };
}

/** 응답용 환율 목록 항목 */
export type FxSnapshotFields = { currency: string; rate: string | null; status: FxSnapshot["status"]; as_of: string | null; is_stale: boolean };

export function toFxSnapshotFields(fx: FxSnapshot): FxSnapshotFields {
  return { currency: fx.currency, rate: fx.rate, status: fx.status, as_of: fx.asOf, is_stale: fx.isStale };
}
