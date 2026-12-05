// 이중 기록(다중 통화 PR2) 공통 헬퍼 — 쓰기 경로가 옛 INTEGER 컬럼과 새 NUMERIC 컬럼(*_dec)에 같은 값을
// 직접 함께 쓰도록 값을 만든다. 계산은 src/lib/money.ts(Decimal)로 하고, 새 컬럼에는 Decimal 문자열을 넘긴다.
//
// 규칙
// - 지금 입력 경로는 옛 통화(원화)·정수만 받는다(입력 검증은 뒤 PR 에서 연다). 옛 INTEGER 컬럼은 소수 자릿수가 0 이므로
//   두 컬럼이 같은 값이 되도록 요청 값을 LEGACY_SCALE(0)자리로 한 번 반올림하고, 옛 컬럼 값은 그 결과에서 만든다.
//   (예전 코드의 Math.round 와 같은 결과 — 양수에서 ROUND_HALF_UP = Math.round)
// - DB 의 현재 값에 따라 달라지는 계산(매도 때 평균원가 비율로 원가 줄이기, 평단만 수정할 때 수량 × 평단)은 동시 요청과
//   원자적이어야 해서 SQL 한 문장 안에서 한다. 그때도 반올림은 money.ts 와 같은 규칙(ROUND(numeric, minor_unit) =
//   0.5 는 0 에서 먼 쪽 = ROUND_HALF_UP)으로 하고, 옛 컬럼에는 같은 값을 넣는다. src/test/dual-write.db.test.ts 가
//   SQL 결과와 money.ts 계산이 같은지 확인한다.
import { multiply, parseDecimal, roundTo, sumDecimals, toDecimalString, type DecimalInput } from "@/lib/money";

/** 옛 INTEGER 금액·수량 컬럼의 소수 자릿수 */
export const LEGACY_SCALE = 0;

/** 옛 컬럼(INTEGER, number)과 새 컬럼(NUMERIC, Decimal 문자열)에 함께 쓸 같은 값 */
export type DualValue = { legacy: number; dec: string };

function toDual(value: DecimalInput): DualValue {
  const rounded = roundTo(value, LEGACY_SCALE);
  const legacy = rounded.toNumber();
  if (!Number.isSafeInteger(legacy)) throw new RangeError(`옛 정수 컬럼에 담을 수 없는 값입니다: ${rounded.toFixed()}`);
  return { legacy, dec: toDecimalString(rounded) };
}

/** 값 하나를 옛 컬럼 자릿수로 반올림해 두 컬럼 값으로 만든다. */
export function dual(value: DecimalInput): DualValue {
  return toDual(parseDecimal(value));
}

/** 곱(수량 × 단가 등)을 반올림 없이 계산한 뒤 한 번만 반올림한다. */
export function dualProduct(a: DecimalInput, b: DecimalInput): DualValue {
  return toDual(multiply(a, b));
}

/** 합계 */
export function dualSum(values: Iterable<DecimalInput>): DualValue {
  return toDual(sumDecimals(values));
}
