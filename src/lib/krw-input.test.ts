// krw-input(원화 정수 입력 반올림 — 옛 dual-write.ts 에서 쓰기와 상관없는 부분) 단위 테스트
import assert from "node:assert/strict";
import test from "node:test";

import { krwInput, krwInputProduct, krwInputProductWithin, krwInputSum } from "@/lib/krw-input";

test("krwInput: 0자리 ROUND_HALF_UP — dec 는 새 컬럼에 쓸 Decimal 문자열, num 은 입력 검사용 같은 값", () => {
  assert.deepEqual(krwInput(10), { dec: "10", num: 10 });
  assert.deepEqual(krwInput(1234.5), { dec: "1235", num: 1235 });
  assert.deepEqual(krwInput("1234.4"), { dec: "1234", num: 1234 });
  assert.deepEqual(krwInput(0), { dec: "0", num: 0 });
});

test("krwInputProduct: 곱을 반올림 없이 계산한 뒤 한 번만 반올림한다(3 × 1000.4 = 3001.2 → 3001)", () => {
  assert.deepEqual(krwInputProduct(3, 1000.4), { dec: "3001", num: 3001 });
  assert.deepEqual(krwInputProduct("10", "1234.5"), { dec: "12345", num: 12345 });
});

test("krwInputProductWithin: 반올림한 곱이 max 이하면 그 값, 넘으면 null(2^53 을 넘는 곱도 RangeError 없이 null)", () => {
  assert.deepEqual(krwInputProductWithin(1, 2_147_483_647, 2_147_483_647), { dec: "2147483647", num: 2_147_483_647 });
  assert.deepEqual(krwInputProductWithin(3, 1000.4, 2_147_483_647), { dec: "3001", num: 3001 });
  assert.equal(krwInputProductWithin(2, 1_073_741_824, 2_147_483_647), null);
  assert.equal(krwInputProductWithin(2_147_483_647, 2_147_483_647, 2_147_483_647), null);
});

test("krwInputSum: 합계", () => {
  assert.deepEqual(krwInputSum([30_015, 700]), { dec: "30715", num: 30715 });
  assert.deepEqual(krwInputSum([]), { dec: "0", num: 0 });
});

test("안전한 정수 범위를 넘으면 RangeError(예전 dual() 과 같은 동작) — int4 상한 검사는 호출한 쪽이 num 으로 한다", () => {
  assert.throws(() => krwInputProduct(2_147_483_647, 2_147_483_647), RangeError);
  assert.equal(krwInputProduct(2_147_483_647, 2).num, 4_294_967_294);
});
