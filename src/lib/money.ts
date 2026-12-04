// 금액·수량·환율 계산 공통 모듈 (다중 통화 기반).
//
// 원칙
// - 부동소수점(number) 대신 decimal.js 로 계산한다. DB 의 NUMERIC 은 드라이버가 문자열로 돌려주므로
//   문자열을 그대로 Decimal 로 받는다(JS number 를 거치지 않는다).
// - 반올림 모드는 이 파일의 ROUNDING_MODE 한 곳에서만 정한다. Postgres ROUND(numeric) 과 같은
//   "0.5 는 0 에서 먼 쪽으로"(ROUND_HALF_UP)이다. 예: 2.5 → 3, -2.5 → -3.
// - 통화별 소수 자릿수는 인자(또는 currencies.minor_unit 에서 온 값)로 받는다. 이 파일은 통화 코드를
//   분기문에 쓰지 않는다. 통화를 비교할 때도 호출한 쪽이 넘긴 코드 문자열끼리만 비교한다.
// - 계산 중간값은 반올림하지 않는다. 저장·표시 직전에 roundToMinorUnit/roundMoney 로 한 번만 반올림한다.
// - 값이 없으면(환율 없음, 실제 원화 결제액 없음) 0 으로 바꾸지 않고 null 로 돌려준다.
//
// 이 PR 에서는 기존 계산 코드가 이 모듈을 쓰도록 바꾸지 않는다(뒤 PR 에서 옮긴다).
import Decimal from "decimal.js";

/** 반올림 모드 — 프로젝트 전체에서 이 값 하나만 쓴다. */
export const ROUNDING_MODE = Decimal.ROUND_HALF_UP;

/**
 * 이 모듈 전용 Decimal 생성자. 전역 Decimal 설정을 바꾸지 않도록 clone 한다.
 * precision 은 유효숫자 수다. NUMERIC(24,8) 수량 × NUMERIC(20,6) 단가 × NUMERIC(18,8) 환율도
 * 잘리지 않도록 넉넉히 둔다(곱의 유효숫자 합 ≈ 62).
 */
export const Dec = Decimal.clone({
  precision: 80,
  rounding: ROUNDING_MODE,
  toExpNeg: -80,
  toExpPos: 80,
});
export type Dec = InstanceType<typeof Dec>;

export type DecimalInput = Dec | Decimal | string | number | bigint;

/** NUMERIC 문자열 형식: 부호, 정수부, 선택적 소수부. 지수 표기·쉼표·공백 포함 값은 받지 않는다. */
const NUMERIC_TEXT = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

/** 통화별 소수 자릿수 허용 범위. currencies.minor_unit CHECK(0..4) 와 같다. */
export const MAX_MINOR_UNIT = 4;

export class MoneyParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyParseError";
  }
}

/**
 * DB 의 NUMERIC/BIGINT 문자열, INTEGER 숫자, bigint, Decimal 을 Decimal 로 바꾼다.
 * - 문자열은 NUMERIC 텍스트 형식만 받는다("1,234"·"1e3"·"" 는 오류).
 * - number 는 유한한 값만 받는다. JS 가 출력하는 가장 짧은 십진 표현으로 바꾼다(0.1 → "0.1").
 *   2^53 을 넘는 정수 number 는 이미 정밀도를 잃었을 수 있어 오류로 본다 — 큰 값은 문자열로 넘긴다.
 * - null/undefined 는 오류. 없을 수 있는 값은 parseNullableDecimal 을 쓴다.
 */
export function parseDecimal(value: unknown): Dec {
  if (Decimal.isDecimal(value)) {
    const decimal = value as Decimal;
    if (!decimal.isFinite()) throw new MoneyParseError("유한한 숫자가 아닙니다.");
    // decimal.js 의 clone 들은 prototype 을 공유해 instanceof 로는 구분되지 않는다.
    // 연산 정밀도는 생성자 설정을 따르므로, 이 모듈의 Dec 로 만든 값만 그대로 쓴다.
    if (decimal.constructor === Dec) return decimal as Dec;
    return new Dec(decimal.toFixed());
  }
  if (typeof value === "string") {
    const text = value.trim();
    if (!NUMERIC_TEXT.test(text)) throw new MoneyParseError(`숫자 형식이 아닙니다: ${JSON.stringify(value)}`);
    return new Dec(text);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new MoneyParseError("유한한 숫자가 아닙니다.");
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
      throw new MoneyParseError("안전한 정수 범위를 넘는 number 입니다. 문자열로 넘기세요.");
    }
    return new Dec(String(value));
  }
  if (typeof value === "bigint") return new Dec(value.toString());
  throw new MoneyParseError(`숫자로 바꿀 수 없는 값입니다: ${value === null ? "null" : typeof value}`);
}

/** null/undefined 는 null 로(값 없음) 두고, 나머지는 parseDecimal 과 같다. */
export function parseNullableDecimal(value: unknown): Dec | null {
  if (value === null || value === undefined) return null;
  return parseDecimal(value);
}

function checkMinorUnit(minorUnit: number): number {
  if (!Number.isInteger(minorUnit) || minorUnit < 0 || minorUnit > MAX_MINOR_UNIT) {
    throw new RangeError(`minorUnit 은 0~${MAX_MINOR_UNIT} 정수여야 합니다: ${minorUnit}`);
  }
  return minorUnit;
}

/** 소수 자릿수(dp)로 반올림한다. 반올림 모드는 ROUNDING_MODE. */
export function roundTo(value: DecimalInput, decimalPlaces: number): Dec {
  if (!Number.isInteger(decimalPlaces) || decimalPlaces < 0) {
    throw new RangeError(`decimalPlaces 는 0 이상 정수여야 합니다: ${decimalPlaces}`);
  }
  return parseDecimal(value).toDecimalPlaces(decimalPlaces, ROUNDING_MODE);
}

/** 통화의 최소 단위 자릿수(currencies.minor_unit)로 반올림한다. */
export function roundToMinorUnit(value: DecimalInput, minorUnit: number): Dec {
  return roundTo(value, checkMinorUnit(minorUnit));
}

/** currencies 행에서 온 통화 정보. minor_unit 은 SMALLINT 라 숫자로 오지만 문자열도 받는다. */
export type CurrencyInfo = { code: string; minorUnit: number };

/** currencies 표의 행({ code, minor_unit })을 CurrencyInfo 로 바꾼다. */
export function toCurrencyInfo(row: { code: unknown; minor_unit: unknown }): CurrencyInfo {
  const code = String(row.code ?? "").trim();
  if (!code) throw new MoneyParseError("통화 코드가 비어 있습니다.");
  const minorUnit = Number(row.minor_unit);
  return { code, minorUnit: checkMinorUnit(minorUnit) };
}

/** 통화 정보로 금액을 반올림한다. */
export function roundMoney(value: DecimalInput, currency: CurrencyInfo): Dec {
  return roundToMinorUnit(value, currency.minorUnit);
}

/** 여러 값을 더한다. 빈 목록은 0. null 이 섞이면 오류다(없는 값을 0 으로 취급하지 않는다). */
export function sumDecimals(values: Iterable<DecimalInput>): Dec {
  let total = new Dec(0);
  for (const value of values) total = total.plus(parseDecimal(value));
  return total;
}

/** 값이 하나라도 null 이면 null(합계를 알 수 없음), 아니면 합. */
export function sumNullableDecimals(values: Iterable<DecimalInput | null | undefined>): Dec | null {
  let total = new Dec(0);
  for (const value of values) {
    if (value === null || value === undefined) return null;
    total = total.plus(parseDecimal(value));
  }
  return total;
}

export function multiply(a: DecimalInput, b: DecimalInput): Dec {
  return parseDecimal(a).times(parseDecimal(b));
}

/**
 * 원본 통화 금액을 환율로 환산한다(반올림하지 않음).
 * rate 는 "원본 통화 1 단위 = rate 대상 통화"로 정규화된 값(fx_rates.rate)이어야 한다.
 */
export function convert(amount: DecimalInput, rate: DecimalInput): Dec {
  const r = parseDecimal(rate);
  if (!r.greaterThan(0)) throw new RangeError("환율은 0보다 커야 합니다.");
  return parseDecimal(amount).times(r);
}

/** 환산 후 대상 통화 자릿수로 반올림한다. */
export function convertAndRound(amount: DecimalInput, rate: DecimalInput, target: CurrencyInfo): Dec {
  return roundMoney(convert(amount, rate), target);
}

/**
 * 고시 단위가 1이 아닌 환율(예: 100 단위 고시)을 1 단위 기준으로 바꾼다. fx_rates.rate 를 만들 때 쓴다.
 * 저장 자릿수(NUMERIC(18,8))에 맞춰 8자리로 반올림한다.
 */
export function normalizeQuotedRate(quotedRate: DecimalInput, quotedUnit: DecimalInput): Dec {
  const unit = parseDecimal(quotedUnit);
  if (!unit.isInteger() || !unit.greaterThan(0)) throw new RangeError("고시 단위는 1 이상 정수여야 합니다.");
  const rate = parseDecimal(quotedRate);
  if (!rate.greaterThan(0)) throw new RangeError("환율은 0보다 커야 합니다.");
  return rate.dividedBy(unit).toDecimalPlaces(8, ROUNDING_MODE);
}

/**
 * 문자열로 직렬화한다(지수 표기 없음). API 응답·DB 파라미터에 쓴다.
 * - decimalPlaces 를 주면 그 자릿수로 반올림해 0 을 채운다("1.50").
 * - 주지 않으면 값 그대로, 끝의 0 은 없앤다("123.4500" → "123.45").
 * - 음의 0 은 "0" 으로 쓴다.
 */
export function toDecimalString(value: DecimalInput, decimalPlaces?: number): string {
  const decimal = parseDecimal(value);
  const text =
    decimalPlaces === undefined ? decimal.toFixed() : roundTo(decimal, decimalPlaces).toFixed(decimalPlaces);
  return /^-0(\.0*)?$/.test(text) ? text.slice(1) : text;
}

/** null 은 null 로 둔다. */
export function toNullableDecimalString(value: DecimalInput | null | undefined, decimalPlaces?: number): string | null {
  if (value === null || value === undefined) return null;
  return toDecimalString(value, decimalPlaces);
}

export type PnlInput = {
  /** 보유 수량 q */
  quantity: DecimalInput;
  /** 원본 통화 현재가 P */
  currentPrice: DecimalInput;
  /** 원본 통화 취득원가 C (cost_basis.total_cost_dec) */
  costInOriginal: DecimalInput;
  /** 실제 원화(기준 통화) 결제액 합 K. 모르면 null. */
  settledInBase: DecimalInput | null | undefined;
  /** 현재 환율 R(원본 1 단위 = R 기준 통화). 모르면 null. */
  currentFxRate: DecimalInput | null | undefined;
  /** 종목 통화 코드(호출한 쪽이 DB 값을 넘긴다) */
  currencyCode: string;
  /** 기준(표시) 통화 코드 */
  baseCurrencyCode: string;
};

export type PnlMissing = "fxRate" | "settledInBase";

export type PnlResult = {
  /** 원본 통화 평가액 q·P (항상 계산된다) */
  marketValueOriginal: Dec;
  /** 기준 통화 평가액 q·P·R. R 이 없으면 null */
  marketValueBase: Dec | null;
  /** 주가 손익 (q·P − C)·R. R 이 없으면 null */
  pricePnl: Dec | null;
  /** 환율 손익 C·R − K. R 또는 K 가 없으면 null */
  fxPnl: Dec | null;
  /** 합계 손익 q·P·R − K. R 또는 K 가 없으면 null */
  totalPnl: Dec | null;
  /** 계산하지 못한 이유 */
  missing: PnlMissing[];
};

/**
 * 주가 손익과 환율 손익을 나눠 계산한다(반올림하지 않음 — 표시할 때 roundMoney).
 *
 *   주가 손익 = (q·P − C) × R
 *   환율 손익 = C × R − K
 *   합계      = q·P·R − K   (= 주가 손익 + 환율 손익)
 *
 * 종목 통화와 기준 통화가 같으면 환산이 없으므로 R = 1 이고, K 를 모르면 K = C 로 본다
 * (같은 통화로 산 금액이 곧 결제액이다 — 환율 손익은 정의상 0). 이것은 값을 지어내는 것이 아니라
 * 항등식이다. 통화가 다를 때 K 나 R 이 없으면 해당 결과를 null 로 두고 missing 에 이유를 적는다.
 */
export function splitPnl(input: PnlInput): PnlResult {
  const q = parseDecimal(input.quantity);
  const p = parseDecimal(input.currentPrice);
  const c = parseDecimal(input.costInOriginal);
  const sameCurrency = input.currencyCode === input.baseCurrencyCode;

  const rate = sameCurrency ? new Dec(1) : parseNullableDecimal(input.currentFxRate);
  if (rate !== null && !rate.greaterThan(0)) throw new RangeError("환율은 0보다 커야 합니다.");
  const settled = parseNullableDecimal(input.settledInBase) ?? (sameCurrency ? c : null);

  const missing: PnlMissing[] = [];
  if (rate === null) missing.push("fxRate");
  if (settled === null) missing.push("settledInBase");

  const marketValueOriginal = q.times(p);
  const marketValueBase = rate === null ? null : marketValueOriginal.times(rate);
  const pricePnl = rate === null ? null : marketValueOriginal.minus(c).times(rate);
  const fxPnl = rate === null || settled === null ? null : c.times(rate).minus(settled);
  const totalPnl = marketValueBase === null || settled === null ? null : marketValueBase.minus(settled);

  return { marketValueOriginal, marketValueBase, pricePnl, fxPnl, totalPnl, missing };
}
