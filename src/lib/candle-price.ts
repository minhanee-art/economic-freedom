// 차트 캔들 가격 반올림 — 종목 통화의 소수 자릿수로 반올림한다(미국 종목의 센트가 사라지지 않게).
// 자릿수는 통화 코드로 분기하지 않고 Intl 의 통화 정보(ISO 4217 소수 자릿수)에서 읽는다.
// 통화를 모르면 예전 동작(원 단위 정수 반올림)을 유지한다.
import { MAX_MINOR_UNIT, roundTo } from "@/lib/money";

/** 예전 Math.round 와 같은 자릿수(통화 정보가 없을 때) */
export const LEGACY_CANDLE_DECIMALS = 0;

/** 통화의 표준 소수 자릿수(KRW 0, USD 2 …). 모르는·잘못된 코드는 null */
export function currencyDecimals(currency: string | null | undefined): number | null {
  if (!currency || !/^[A-Z]{3}$/.test(currency)) return null;
  try {
    const digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;
    return typeof digits === "number" && Number.isInteger(digits) && digits >= 0 && digits <= MAX_MINOR_UNIT ? digits : null;
  } catch {
    return null;
  }
}

/** 캔들 가격 하나를 통화 자릿수로 반올림(ROUND_HALF_UP — 양수에서 Math.round 와 같다) */
export function roundCandlePrice(value: number, currency: string | null | undefined): number {
  const decimals = currencyDecimals(currency) ?? LEGACY_CANDLE_DECIMALS;
  return roundTo(value, decimals).toNumber();
}
