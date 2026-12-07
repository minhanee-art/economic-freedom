// 원화 정수 입력 값 — 옛 이중 기록 헬퍼(dual-write.ts)에서 쓰기와 상관없는 부분만 남긴 것(옛 INTEGER 컬럼 정리 PR-3b).
//
// 원화 입력 경로(POST /api/purchases·/api/trades·/api/holdings·/api/dividends, 가져오기, 자녀 보유)는 아직 정수만 받는다
// (입력 int4 상한은 D12 에 따라 PR-5 까지 그대로). 이 모듈은
// - 요청 값을 0자리(ROUND_HALF_UP, money.ts)로 한 번 반올림해 *_dec 컬럼에 쓸 Decimal 문자열(dec)을 만들고,
// - 같은 값의 number(num)를 입력 검사(int4 상한, 0 초과 등)에 쓰도록 함께 돌려준다.
// num 은 DB 에 쓰지 않는다. 옛 INTEGER 컬럼은 이제 앱이 읽지도 쓰지도 않는다(0007 에서 지운다).
import { multiply, parseDecimal, roundTo, sumDecimals, toDecimalString, type DecimalInput } from "@/lib/money";

/** 원화 정수 입력의 소수 자릿수 */
export const KRW_INPUT_SCALE = 0;

/** 0자리로 반올림한 원화 입력 값: 새 컬럼에 쓰는 Decimal 문자열과 입력 검사용 number */
export type KrwInput = { dec: string; num: number };

function toKrwInput(value: DecimalInput): KrwInput {
  const rounded = roundTo(value, KRW_INPUT_SCALE);
  const num = rounded.toNumber();
  if (!Number.isSafeInteger(num)) throw new RangeError(`정수 입력 범위를 넘는 값입니다: ${rounded.toFixed()}`);
  return { dec: toDecimalString(rounded), num };
}

/** 값 하나를 0자리로 반올림한다. */
export function krwInput(value: DecimalInput): KrwInput {
  return toKrwInput(parseDecimal(value));
}

/** 곱(수량 × 단가 등)을 반올림 없이 계산한 뒤 한 번만 반올림한다. */
export function krwInputProduct(a: DecimalInput, b: DecimalInput): KrwInput {
  return toKrwInput(multiply(a, b));
}

/**
 * 곱을 한 번 반올림한 값이 max 이하면 그 값, 넘으면 null — 입력 상한 검사용. 곱이 2^53 을 넘어도 RangeError 대신 null 이라
 * 호출한 쪽이 400 으로 거절할 수 있다(krwInputProduct 는 그런 곱에서 RangeError 를 던진다).
 */
export function krwInputProductWithin(a: DecimalInput, b: DecimalInput, max: number): KrwInput | null {
  const rounded = roundTo(multiply(a, b), KRW_INPUT_SCALE);
  if (rounded.greaterThan(max)) return null;
  return toKrwInput(rounded);
}

/** 합계 */
export function krwInputSum(values: Iterable<DecimalInput>): KrwInput {
  return toKrwInput(sumDecimals(values));
}
