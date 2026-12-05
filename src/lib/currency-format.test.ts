import test from "node:test";
import assert from "node:assert/strict";

import { formatFxAsOf, formatMoney, formatMoneyOrUnknown, formatQuantity, formatUnitPrice, UNKNOWN_LABEL } from "@/lib/currency-format";

const currencies = [
  { code: "KRW", minor_unit: 0, name: "원", symbol: "₩" },
  { code: "USD", minor_unit: 2, name: "달러", symbol: "$" },
];

test("formatMoney: 서버 통화·소수 자릿수로 Intl 표시(코드·기호 하드코딩 없음)", () => {
  assert.equal(formatMoney("421", "USD", currencies), new Intl.NumberFormat("ko-KR", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(421));
  assert.equal(formatMoney(589400, "KRW", currencies), new Intl.NumberFormat("ko-KR", { style: "currency", currency: "KRW", minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(589400));
  assert.match(formatMoney(1000, "KRW", currencies, { signed: true }), /^\+/);
});

test("null·빈 값은 '알 수 없음'(0 으로 그리지 않는다)", () => {
  assert.equal(formatMoneyOrUnknown(null, "USD", currencies), UNKNOWN_LABEL);
  assert.equal(formatMoneyOrUnknown(undefined, "USD", currencies), UNKNOWN_LABEL);
  assert.equal(formatQuantity(null), UNKNOWN_LABEL);
  assert.notEqual(formatMoneyOrUnknown("0", "USD", currencies), UNKNOWN_LABEL);
});

test("단가는 통화 자릿수보다 소수가 많으면 6자리까지 더 보인다, 수량은 8자리", () => {
  assert.match(formatUnitPrice("210.123456", "USD", currencies), /210\.123456/);
  assert.match(formatUnitPrice("210.5", "USD", currencies), /210\.50/);
  assert.equal(formatQuantity("0.12345678"), "0.12345678");
  assert.equal(formatQuantity("2"), "2");
});

test("알 수 없는 통화 코드는 숫자 + 코드(기호를 지어내지 않는다)", () => {
  assert.match(formatMoney(5, "ZZZ1", currencies), /ZZZ1/);
});

test("formatFxAsOf: 한국 날짜로 'M월 D일 환율 기준'", () => {
  assert.equal(formatFxAsOf("2026-12-04T16:28:33Z"), "12월 5일 환율 기준");
  assert.equal(formatFxAsOf("2026-12-04"), "12월 4일 환율 기준");
  assert.equal(formatFxAsOf(null), null);
  assert.equal(formatFxAsOf("nope"), null);
});
