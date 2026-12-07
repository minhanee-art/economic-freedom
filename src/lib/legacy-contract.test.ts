// legacyNumber(응답의 옛 숫자 필드)·legacyInt(옛 컬럼에 쓰는 L(e) SQL 조각) 단위 테스트
import assert from "node:assert/strict";
import { before, mock, test } from "node:test";

import { createFakeSql } from "@/test/api-helpers";

const fake = createFakeSql();
mock.module("@/lib/db", { namedExports: { sql: fake.sql } });

let contract: typeof import("@/lib/legacy-contract");
before(async () => {
  contract = await import("@/lib/legacy-contract");
});
const legacyNumber: typeof contract.legacyNumber = (...args) => contract.legacyNumber(...args);
const legacyInt: typeof contract.legacyInt = (...args) => contract.legacyInt(...args);
const setLegacyContractLogger: typeof contract.setLegacyContractLogger = (...args) => contract.setLegacyContractLogger(...args);
const withLegacyNumbers: typeof contract.withLegacyNumbers = (...args) => contract.withLegacyNumbers(...args);
const withLegacyPurchaseRecord: typeof contract.withLegacyPurchaseRecord = (...args) => contract.withLegacyPurchaseRecord(...args);

function captureLogs() {
  const logs = { warn: [] as string[], error: [] as string[] };
  const restore = setLegacyContractLogger({
    warn: (message: string) => logs.warn.push(message),
    error: (message: string) => logs.error.push(message),
  });
  return { logs, restore };
}

test("legacyNumber: 외화는 null", () => {
  assert.equal(legacyNumber("12.5", "USD"), null);
  assert.equal(legacyNumber(null, "USD"), null);
});

test("legacyNumber: 원화 정수는 그대로 number", () => {
  assert.equal(legacyNumber("10", "KRW"), 10);
  assert.equal(legacyNumber("10.0000", "KRW"), 10);
  assert.equal(legacyNumber("0", "KRW"), 0);
  assert.equal(legacyNumber("2147483647", "KRW"), 2147483647);
  assert.equal(legacyNumber("-3", "KRW"), -3);
});

test("legacyNumber: 원화 소수는 ROUND_HALF_UP 정수(0.5 는 0 에서 먼 쪽)", () => {
  assert.equal(legacyNumber("2.5", "KRW"), 3);
  assert.equal(legacyNumber("2.4999", "KRW"), 2);
  assert.equal(legacyNumber("-2.5", "KRW"), -3);
  assert.equal(legacyNumber("0.5", "KRW"), 1);
});

test("legacyNumber: 통화가 없으면 기준 통화(원화)로 본다", () => {
  assert.equal(legacyNumber("7", null), 7);
  assert.equal(legacyNumber("7", undefined), 7);
});

test("legacyNumber: int4 를 넘어도 null 이 아니라 number", () => {
  assert.equal(legacyNumber("3000000000", "KRW"), 3000000000);
});

test("legacyNumber: 2^53 초과는 정밀도를 잃은 number + 경고 로그(null 을 주지 않는다)", () => {
  const { logs, restore } = captureLogs();
  try {
    const value = legacyNumber("9007199254740993", "KRW", "total_cost");
    assert.equal(typeof value, "number");
    assert.equal(value, 9007199254740992);
    assert.equal(logs.warn.length, 1);
    assert.match(logs.warn[0], /total_cost/);
    assert.equal(logs.error.length, 0);
  } finally {
    restore();
  }
});

test("legacyNumber: 원화인데 dec 가 null 이면 0 + 오류 로그", () => {
  const { logs, restore } = captureLogs();
  try {
    assert.equal(legacyNumber(null, "KRW", "shares"), 0);
    assert.equal(legacyNumber(undefined, "KRW", "shares"), 0);
    assert.equal(logs.error.length, 2);
    assert.equal(logs.warn.length, 0);
  } finally {
    restore();
  }
});

test("withLegacyNumbers: 지정한 필드만 바꾸고 키 순서를 지키며, 보조 통화 키를 뺄 수 있다", () => {
  const row = { id: "h1", current_price: "1000.0000", shares: "3", name: "A", legacy_currency: "KRW" };
  const out = withLegacyNumbers(row, ["current_price", "shares"], "legacy_currency", true);
  assert.deepEqual(Object.keys(out), ["id", "current_price", "shares", "name"]);
  assert.deepEqual(out, { id: "h1", current_price: 1000, shares: 3, name: "A" });
  const foreign = withLegacyNumbers({ shares: "0.5", currency: "USD" }, ["shares"], "currency");
  assert.deepEqual(foreign, { shares: null, currency: "USD" });
});

test("withLegacyPurchaseRecord: 최상위 total_spent 와 중첩 purchase_items[] 를 같은 규칙으로 만든다", () => {
  const record = {
    id: "r1",
    total_spent: null,
    currency: "KRW",
    total_spent_dec: "30000",
    purchase_items: [
      { id: 1, quantity: null, price_at_purchase: null, cost: null, currency: "KRW", quantity_dec: "3", price_dec: "10000", amount_dec: "30000" },
      { id: 2, quantity: null, price_at_purchase: null, cost: null, currency: "KRW", quantity_dec: "2.5", price_dec: "1", amount_dec: "2.5" },
    ],
  };
  const out = withLegacyPurchaseRecord(record);
  assert.equal(out.total_spent, 30000);
  assert.deepEqual(
    out.purchase_items.map((item) => [item.quantity, item.price_at_purchase, item.cost]),
    [[3, 10000, 30000], [3, 1, 3]]
  );
  const foreign = withLegacyPurchaseRecord({
    total_spent: null,
    currency: "USD",
    total_spent_dec: "12.34",
    purchase_items: [{ quantity: null, price_at_purchase: null, cost: null, currency: "USD", quantity_dec: "0.1", price_dec: "123.4", amount_dec: "12.34" }],
  });
  assert.equal(foreign.total_spent, null);
  assert.deepEqual(foreign.purchase_items.map((item) => [item.quantity, item.price_at_purchase, item.cost]), [[null, null, null]]);
  assert.equal(withLegacyPurchaseRecord({ currency: "KRW", total_spent_dec: "1", purchase_items: null }).purchase_items, null);
});

test("legacyInt: L(e) = CASE WHEN abs(ROUND(e)) <= 2147483647 THEN ROUND(e)::int END — 조각을 펼쳐 넣는다", async () => {
  fake.reset();
  // 가짜 sql 조각(운영에서는 Neon 의 sql`…` 조각)
  const e = fake.sql`shares_dec + ${"3"}::numeric` as unknown as Parameters<typeof legacyInt>[0];
  await fake.sql`UPDATE holdings SET shares = ${legacyInt(e)}, shares_dec = ${e} WHERE id = ${"h1"}`;
  assert.equal(fake.calls.length, 1, "조각 자체의 호출 기록은 남지 않는다");
  assert.equal(
    fake.calls[0].query,
    "UPDATE holdings SET shares = CASE WHEN abs(ROUND(shares_dec + ?::numeric)) <= 2147483647 THEN ROUND(shares_dec + ?::numeric)::int END, shares_dec = shares_dec + ?::numeric WHERE id = ?"
  );
  assert.deepEqual(fake.calls[0].values, ["3", "3", "3", "h1"]);
});
