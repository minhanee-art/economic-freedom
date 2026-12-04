// 이중 기록(다중 통화 PR2) 통합 테스트 — 실제 Postgres 에 neon-schema.sql(0001·0002 포함)을 적용하고 실제 API 라우트를 호출해
//   - 모든 쓰기 경로가 옛 INTEGER 컬럼과 새 NUMERIC 컬럼에 같은 값을 쓰는지(경로마다 "옛 컬럼 = 새 컬럼")
//   - 매도·매수 삭제 뒤 원가(원본 통화 원가·제거 원가·원화 결제액 합)가 money.ts 로 계산한 값과 같은지
//   - 같은 종목·같은 날 배당 여러 건, 자동 조회 재입력·가져오기 재실행 중복 방지, 0002 전(예전 방식) 동작
//   - 새 코드가 새 컬럼을 함께 지정하면 동기화 트리거가 덮어쓰지 않는지
//   - 응답 JSON 키가 그대로인지
// 를 확인한다. TEST_DATABASE_URL이 없으면 전체를 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after, before, beforeEach, mock } from "node:test";

import { authRequest } from "@/test/api-helpers";
import { createPgTestDb, type PgTestDb } from "@/test/pg-sql";
import { Dec, multiply, roundTo, toDecimalString } from "@/lib/money";

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString ? false : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const U1 = "dddddddd-0000-4000-8000-000000000001";
const ACC = "dddddddd-0000-4000-8000-0000000000a1";
const CHILD = "dddddddd-0000-4000-8000-0000000000c1";
const URL_BASE = "https://pension.test/api";

const session = { userId: null as string | null };
mock.module("@/lib/session", {
  namedExports: {
    getSession: async () => (session.userId ? { userId: session.userId } : null),
    getBearerSession: async () => null,
    getRequestSession: async () => (session.userId ? { userId: session.userId, source: "cookie" as const } : null),
  },
});

let db: PgTestDb;
let holdingsRoute: typeof import("@/app/api/holdings/route");
let tradesRoute: typeof import("@/app/api/trades/route");
let purchasesRoute: typeof import("@/app/api/purchases/route");
let purchaseDeleteRoute: typeof import("@/app/api/purchases/[id]/route");
let dividendsRoute: typeof import("@/app/api/dividends/route");
let batchRoute: typeof import("@/app/api/dividends/batch/route");
let importRoute: typeof import("@/app/api/import/route");
let dangerPurchasesRoute: typeof import("@/app/api/danger/purchases/route");
let childHoldingsRoute: typeof import("@/app/api/children/[id]/holdings/route");
let childHoldingRoute: typeof import("@/app/api/children/[id]/holdings/[hid]/route");
let returns: typeof import("@/lib/portfolio-returns");

const UP_0002 = readFileSync("scripts/migrations/0002_dividends_multiple_per_day.up.sql", "utf8");
const DOWN_0002 = readFileSync("scripts/migrations/0002_dividends_multiple_per_day.down.sql", "utf8");

before(async () => {
  if (!connectionString) return;
  db = await createPgTestDb(connectionString);
  mock.module("@/lib/db", { namedExports: { sql: db.sql } });
  await db.pool.query(readFileSync("neon-schema.sql", "utf8"));
  const accounts = await import("@/lib/portfolio-accounts");
  await accounts.ensurePortfolioAccountSchema();
  returns = await import("@/lib/portfolio-returns");
  await returns.ensurePortfolioReturnSchema();
  holdingsRoute = await import("@/app/api/holdings/route");
  tradesRoute = await import("@/app/api/trades/route");
  purchasesRoute = await import("@/app/api/purchases/route");
  purchaseDeleteRoute = await import("@/app/api/purchases/[id]/route");
  dividendsRoute = await import("@/app/api/dividends/route");
  batchRoute = await import("@/app/api/dividends/batch/route");
  importRoute = await import("@/app/api/import/route");
  dangerPurchasesRoute = await import("@/app/api/danger/purchases/route");
  childHoldingsRoute = await import("@/app/api/children/[id]/holdings/route");
  childHoldingRoute = await import("@/app/api/children/[id]/holdings/[hid]/route");
});

after(async () => {
  if (db) await db.pool.end();
});

beforeEach(async () => {
  if (!db) return;
  await db.sql`DELETE FROM users`;
  await db.sql`INSERT INTO users (id, email) VALUES (${U1}, ${"dual@pension.local"})`;
  await db.sql`INSERT INTO profiles (id, email) VALUES (${U1}, ${"dual@pension.local"})`;
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name, display_order) VALUES (${ACC}, ${U1}, ${"내 계좌"}, ${0})`;
  session.userId = U1;
});

async function one(text: string, values: unknown[] = []) {
  const { rows } = await db.pool.query(text, values);
  return rows[0] as Record<string, unknown>;
}

async function rowsOf(text: string, values: unknown[] = []) {
  return (await db.pool.query(text, values)).rows as Record<string, unknown>[];
}

/** 모든 금액 표에서 옛 컬럼과 새 컬럼이 다른 행 수(0 이어야 한다). 매도 행의 체결금액은 수량 × 단가와 같아야 한다. */
async function assertLegacyEqualsDecimal(step: string) {
  const checks: [string, string][] = [
    ["holdings", "shares_dec <> shares OR current_price_dec <> current_price"],
    ["cost_basis", "total_cost_dec <> total_cost OR total_shares_dec <> total_shares"],
    ["purchase_records", "total_spent_dec <> total_spent"],
    ["purchase_items", "quantity_dec <> quantity OR price_dec <> price_at_purchase OR amount_dec <> cost"],
    ["sell_items", "quantity_dec <> quantity OR price_dec <> price"],
    ["dividends", "amount_dec <> amount"],
    ["child_holdings", "shares_dec <> shares OR avg_price_dec <> avg_price OR current_price_dec <> current_price"],
    ["portfolio_value_snapshots", "total_value_dec <> total_value OR total_cost_dec <> total_cost"],
  ];
  for (const [table, cond] of checks) {
    const { n } = await one(`SELECT COUNT(*)::int AS n FROM ${table} WHERE ${cond}`);
    assert.equal(n, 0, `${step}: ${table} 옛 컬럼 ≠ 새 컬럼`);
  }
  const { n: made } = await one(
    "SELECT COUNT(*)::int AS n FROM purchase_items WHERE fx_rate IS NOT NULL OR settled_krw IS NOT NULL OR fee IS NOT NULL OR fx_source IS NOT NULL"
  );
  assert.equal(made, 0, `${step}: 매수 항목에 지어낸 환율·결제액·수수료가 있다`);
  const { n: sellMade } = await one(
    "SELECT COUNT(*)::int AS n FROM sell_items WHERE settled_krw IS NOT NULL OR fx_rate IS NOT NULL OR fee IS NOT NULL OR tax IS NOT NULL"
  );
  assert.equal(sellMade, 0, `${step}: 매도 행에 지어낸 결제액·환율·수수료·세금이 있다`);
  const { n: basis } = await one("SELECT COUNT(*)::int AS n FROM dividends WHERE amount_basis <> 'unknown'");
  assert.equal(basis, 0, `${step}: amount_basis 는 unknown 이어야 한다`);
}

async function call(label: string, promise: Promise<Response>, status: number) {
  const response = await promise;
  const text = await response.clone().text();
  assert.equal(response.status, status, `${label}: ${text}`);
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

const post = (path: string, body: unknown) => authRequest("POST", { url: `${URL_BASE}${path}`, body });
const patch = (path: string, body: unknown) => authRequest("PATCH", { url: `${URL_BASE}${path}`, body });

async function createHolding(code: string, shares: number, avgPrice: number, currentPrice: number) {
  const body = await call(
    "보유 추가",
    holdingsRoute.POST(
      post("/holdings", { code, name: `종목 ${code}`, category: "국내주식", sub_category: "국내ETF", shares, avg_price: avgPrice, current_price: currentPrice })
    ),
    201
  );
  return String(body.id);
}

async function trade(holdingId: string, action: "buy" | "sell", quantity: number, price: number, status = 200) {
  return call(`${action}`, tradesRoute.POST(post("/trades", { holdingId, action, quantity, price, date: "2026-11-20" })), status);
}

async function costBasis(holdingId: string) {
  return one(
    "SELECT total_cost, total_cost_dec::text, total_shares, total_shares_dec::text, total_settled_krw::text FROM cost_basis WHERE holding_id = $1",
    [holdingId]
  );
}

/** money.ts 로 계산한 평균원가 매도 결과(원 단위): 새 원가, 제거 원가 */
function expectedSell(cost: number, shares: number, quantity: number) {
  if (shares <= quantity) return { next: "0", removed: String(cost) };
  const next = roundTo(new Dec(cost).minus(multiply(cost, quantity).dividedBy(shares)), 0);
  const nextValue = next.lessThan(0) ? new Dec(0) : next;
  return { next: toDecimalString(nextValue), removed: toDecimalString(new Dec(cost).minus(nextValue)) };
}

test("보유 추가(POST)·수정(PATCH 현재가·수량+평단·평단만) — 옛 컬럼 = 새 컬럼, 결제액 합은 NULL", { skip }, async () => {
  const holdingId = await createHolding("069500", 10, 1234.6, 1500.5);
  await assertLegacyEqualsDecimal("보유 추가");
  let cb = await costBasis(holdingId);
  assert.deepEqual(cb, { total_cost: 12350, total_cost_dec: "12350.0000", total_shares: 10, total_shares_dec: "10.00000000", total_settled_krw: null });
  const h = await one("SELECT current_price, current_price_dec::text FROM holdings WHERE id = $1", [holdingId]);
  assert.deepEqual(h, { current_price: 1501, current_price_dec: "1501.000000" });

  await call("현재가", holdingsRoute.PATCH(patch("/holdings", { id: holdingId, current_price: 1777.4 })), 200);
  await assertLegacyEqualsDecimal("현재가 수정");
  await call("수량+평단", holdingsRoute.PATCH(patch("/holdings", { id: holdingId, shares: 7, avg_price: 1100 })), 200);
  await assertLegacyEqualsDecimal("수량+평단 수정");
  cb = await costBasis(holdingId);
  assert.equal(cb.total_cost_dec, "7700.0000");

  // 결제액 합이 있었어도 사용자가 직접 원가를 맞추면 결제액 합은 모름(NULL)이 된다
  await db.pool.query("UPDATE cost_basis SET total_settled_krw = 7800 WHERE holding_id = $1", [holdingId]);
  await call("평단만", holdingsRoute.PATCH(patch("/holdings", { id: holdingId, avg_price: 1234.5 })), 200);
  await assertLegacyEqualsDecimal("평단만 수정");
  cb = await costBasis(holdingId);
  assert.deepEqual(cb, { total_cost: 7 * 1235, total_cost_dec: `${7 * 1235}.0000`, total_shares: 7, total_shares_dec: "7.00000000", total_settled_krw: null });

  await call("수량 0", holdingsRoute.PATCH(patch("/holdings", { id: holdingId, shares: 0 })), 200);
  await assertLegacyEqualsDecimal("수량 0");
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM cost_basis WHERE holding_id = $1", [holdingId])).n, 0);
});

test("일괄 매수(purchases POST)·즉시 매수 — 옛 컬럼 = 새 컬럼, 0원 현재가만 기록 단가로 채운다", { skip }, async () => {
  const a = await createHolding("305050", 0, 0, 0);
  const b = await createHolding("102110", 2, 500, 600);
  const body = await call(
    "일괄 매수",
    purchasesRoute.POST(post("/purchases", {
      date: "2026-11-10",
      items: [
        { holdingId: a, quantity: 3, price: 10_000, cost: 30_015 },
        { holdingId: b, quantity: 1, price: 700, cost: 700 },
      ],
    })),
    201
  );
  assert.ok(body.recordId);
  await assertLegacyEqualsDecimal("일괄 매수");
  const rec = await one("SELECT total_spent, total_spent_dec::text FROM purchase_records WHERE id = $1", [body.recordId]);
  assert.deepEqual(rec, { total_spent: 30_715, total_spent_dec: "30715.0000" });
  const ha = await one("SELECT current_price_dec::text, shares_dec::text FROM holdings WHERE id = $1", [a]);
  assert.deepEqual(ha, { current_price_dec: "10000.000000", shares_dec: "3.00000000" });
  const hb = await one("SELECT current_price_dec::text FROM holdings WHERE id = $1", [b]);
  assert.equal(hb.current_price_dec, "600.000000", "이미 있는 현재가는 그대로");

  await trade(b, "buy", 3, 333.4);
  await assertLegacyEqualsDecimal("즉시 매수");
  const item = await one(
    "SELECT quantity, price_at_purchase, cost, amount_dec::text FROM purchase_items pi JOIN purchase_records pr ON pr.id = pi.record_id WHERE pi.holding_id = $1 AND pr.date = '2026-11-20'",
    [b]
  );
  // 체결금액은 수량 × 원래 단가를 한 번만 반올림(3 × 333.4 = 1000.2 → 1000), 단가는 333
  assert.deepEqual(item, { quantity: 3, price_at_purchase: 333, cost: 1000, amount_dec: "1000.0000" });
  assert.equal((await costBasis(b)).total_settled_krw, null);
});

test("매도: 평균원가 비율로 원본 통화 원가를 줄이고 제거 원가·체결금액을 매도 행에 남긴다(결제액 NULL 유지)", { skip }, async () => {
  const holdingId = await createHolding("005930", 3, 1000, 1000);
  await trade(holdingId, "buy", 1, 1001); // C = 4001, S = 4
  let cb = await costBasis(holdingId);
  assert.equal(cb.total_cost_dec, "4001.0000");

  await trade(holdingId, "sell", 1, 1200);
  await assertLegacyEqualsDecimal("매도 1");
  let expected = expectedSell(4001, 4, 1); // 4001 − 1000.25 = 3000.75 → 3001, 제거 1000
  cb = await costBasis(holdingId);
  assert.equal(cb.total_cost_dec, `${expected.next}.0000`);
  assert.equal(cb.total_shares_dec, "3.00000000");
  assert.equal(cb.total_settled_krw, null, "결제액 합을 모르면 매도 뒤에도 NULL");
  let sell = await one(
    "SELECT amount_dec::text, settled_krw, removed_cost_dec::text, removed_cost_krw FROM sell_items WHERE holding_id = $1 ORDER BY created_at DESC LIMIT 1",
    [holdingId]
  );
  assert.deepEqual(sell, { amount_dec: "1200.0000", settled_krw: null, removed_cost_dec: `${expected.removed}.0000`, removed_cost_krw: null });

  // 0.5 경계: C = 5, S = 2 → 1주 매도하면 2.5 → 3(ROUND_HALF_UP, money.ts 와 같다)
  const half = await createHolding("000660", 2, 2.5, 3); // 평단 2.5 → 3 으로 반올림되므로 원가를 직접 맞춘다
  await db.pool.query("UPDATE cost_basis SET total_cost = 5, total_cost_dec = 5 WHERE holding_id = $1", [half]);
  await trade(half, "sell", 1, 3);
  expected = expectedSell(5, 2, 1);
  assert.equal(expected.next, "3");
  assert.equal((await costBasis(half)).total_cost_dec, "3.0000");

  // 결제액 합이 있으면 같은 비율로 원 단위까지 줄이고, 줄인 결제액을 매도 행에 남긴다
  await db.pool.query("UPDATE cost_basis SET total_settled_krw = 4100 WHERE holding_id = $1", [holdingId]);
  await trade(holdingId, "sell", 1, 1300);
  await assertLegacyEqualsDecimal("매도 2");
  cb = await costBasis(holdingId);
  const krwNext = toDecimalString(roundTo(new Dec(4100).minus(new Dec(4100).dividedBy(3)), 0)); // 4100 − 1366.67 → 2733
  assert.equal(cb.total_settled_krw, krwNext);
  sell = await one("SELECT removed_cost_krw::text FROM sell_items WHERE holding_id = $1 ORDER BY created_at DESC LIMIT 1", [holdingId]);
  assert.equal(sell.removed_cost_krw, toDecimalString(new Dec(4100).minus(krwNext)));

  // 결제액을 모르는 매수가 더해지면 합은 모름(NULL)
  await trade(holdingId, "buy", 1, 1000);
  assert.equal((await costBasis(holdingId)).total_settled_krw, null);

  // 전량 매도 → 원가 0, 제거 원가 = 남은 원가 전부
  const before = await costBasis(holdingId);
  const { shares } = await one("SELECT shares FROM holdings WHERE id = $1", [holdingId]);
  await trade(holdingId, "sell", Number(shares), 1000);
  await assertLegacyEqualsDecimal("전량 매도");
  cb = await costBasis(holdingId);
  assert.deepEqual([cb.total_cost_dec, cb.total_shares_dec], ["0.0000", "0.00000000"]);
  sell = await one("SELECT removed_cost_dec::text FROM sell_items WHERE holding_id = $1 ORDER BY created_at DESC LIMIT 1", [holdingId]);
  assert.equal(sell.removed_cost_dec, String(before.total_cost_dec));

  // 보유보다 많이 팔면 409, 아무것도 바뀌지 않는다
  const count = (await one("SELECT COUNT(*)::int AS n FROM sell_items")).n;
  await trade(holdingId, "sell", 1, 1000, 409);
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM sell_items")).n, count);
});

test("매수 기록 삭제: 옛·새 원가를 함께 되돌리고, 결제액 합은 모르는 항목이 있으면 NULL", { skip }, async () => {
  const holdingId = await createHolding("069500", 2, 1000, 1000);
  const body = await call(
    "매수",
    purchasesRoute.POST(post("/purchases", { date: "2026-11-10", items: [{ holdingId, quantity: 3, price: 1100, cost: 3300 }] })),
    201
  );
  await db.pool.query("UPDATE cost_basis SET total_settled_krw = 5400 WHERE holding_id = $1", [holdingId]);
  await call(
    "삭제",
    purchaseDeleteRoute.DELETE(authRequest("DELETE", { url: `${URL_BASE}/purchases/${body.recordId}` }), { params: Promise.resolve({ id: String(body.recordId) }) }),
    200
  );
  await assertLegacyEqualsDecimal("매수 삭제");
  const cb = await costBasis(holdingId);
  assert.deepEqual(cb, { total_cost: 2000, total_cost_dec: "2000.0000", total_shares: 2, total_shares_dec: "2.00000000", total_settled_krw: null });
  assert.equal((await one("SELECT shares_dec::text FROM holdings WHERE id = $1", [holdingId])).shares_dec, "2.00000000");
});

test("가져오기(import): 매수·매도·배당 옛 컬럼 = 새 컬럼, 매도 제거 원가, 다시 가져와도 중복 없음", { skip }, async () => {
  const items = [
    { date: "2026-10-01", code: "305050", name: "KODEX 200", type: "매수", qty: 4, price: 1000, amount: 4000 },
    { date: "2026-10-02", code: "305050", name: "KODEX 200", type: "매수", qty: 2, price: 1300, amount: 2600 },
    { date: "2026-10-03", code: "305050", name: "KODEX 200", type: "매도", qty: 3, price: 1500, amount: 4500 },
    { date: "2026-10-04", code: "305050", name: "KODEX 200", type: "배당", qty: 0, price: 0, amount: 1200 },
    { date: "2026-10-04", code: "305050", name: "KODEX 200", type: "배당", qty: 0, price: 0, amount: 300 },
  ];
  const first = await call("가져오기", importRoute.POST(post("/import", { items })), 200);
  assert.deepEqual([first.buyCount, first.sellCount, first.dividendCount, first.dupSkipped], [2, 1, 2, 0]);
  await assertLegacyEqualsDecimal("가져오기");
  const { id: holdingId } = await one("SELECT id FROM holdings WHERE code = '305050'");
  const expected = expectedSell(6600, 6, 3);
  const cb = await costBasis(String(holdingId));
  assert.equal(cb.total_cost_dec, `${expected.next}.0000`);
  const sell = await one("SELECT amount_dec::text, removed_cost_dec::text, settled_krw FROM sell_items WHERE holding_id = $1", [holdingId]);
  assert.deepEqual(sell, { amount_dec: "4500.0000", removed_cost_dec: `${expected.removed}.0000`, settled_krw: null });
  const divs = await rowsOf("SELECT amount, source, source_key FROM dividends WHERE holding_id = $1 ORDER BY amount", [holdingId]);
  assert.deepEqual(divs, [
    { amount: 300, source: "import", source_key: "2026-10-04|300|0" },
    { amount: 1200, source: "import", source_key: "2026-10-04|1200|0" },
  ]);

  const again = await call("다시 가져오기", importRoute.POST(post("/import", { items })), 200);
  assert.deepEqual([again.buyCount, again.sellCount, again.dividendCount, again.dupSkipped], [0, 0, 0, 5]);
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM dividends")).n, 2);
  assert.equal((await costBasis(String(holdingId))).total_cost_dec, `${expected.next}.0000`);
});

test("배당 단건: 같은 종목·같은 날 두 건은 두 행, 수정은 id 로(PATCH), 응답 키는 그대로", { skip }, async () => {
  const holdingId = await createHolding("SCHD1", 1, 100, 100);
  const keys = ["id", "user_id", "account_id", "holding_id", "amount", "date", "memo", "created_at", "holding_name", "holding_code"];
  const firstBody = await call("배당 1", dividendsRoute.POST(post("/dividends", { holdingId, amount: 1500, date: "2026-11-02" })), 201);
  const secondBody = await call("배당 2(특별배당)", dividendsRoute.POST(post("/dividends", { holdingId, amount: 700, date: "2026-11-02", memo: "특별" })), 201);
  assert.deepEqual(Object.keys(firstBody), keys);
  assert.deepEqual(Object.keys(secondBody), keys);
  assert.notEqual(firstBody.id, secondBody.id);
  let rows = await rowsOf("SELECT amount, amount_dec::text, source, source_key FROM dividends WHERE holding_id = $1 ORDER BY amount", [holdingId]);
  assert.deepEqual(rows, [
    { amount: 700, amount_dec: "700.0000", source: "manual", source_key: null },
    { amount: 1500, amount_dec: "1500.0000", source: "manual", source_key: null },
  ]);

  const patched = await call("수정", dividendsRoute.PATCH(patch("/dividends", { id: secondBody.id, amount: 800, memo: null })), 200);
  assert.deepEqual(Object.keys(patched), keys);
  assert.deepEqual([patched.amount, patched.memo, patched.date], [800, null, "2026-11-02"]);
  rows = await rowsOf("SELECT amount, amount_dec::text FROM dividends WHERE holding_id = $1 ORDER BY amount", [holdingId]);
  assert.deepEqual(rows, [{ amount: 800, amount_dec: "800.0000" }, { amount: 1500, amount_dec: "1500.0000" }]);
  await assertLegacyEqualsDecimal("배당 수정");

  // 다른 사용자의 행은 고칠 수 없다(404)
  session.userId = "dddddddd-0000-4000-8000-00000000ffff";
  await db.sql`INSERT INTO users (id, email) VALUES (${session.userId}, ${"other@pension.local"})`;
  await call("남의 행", dividendsRoute.PATCH(patch("/dividends", { id: firstBody.id, amount: 1 })), 404);
});

test("분배금 자동 조회 일괄 입력: 다시 넣어도 중복이 생기지 않고 갱신된다, 0002 이전 행은 예전처럼 갱신", { skip }, async () => {
  const holdingId = await createHolding("SCHD2", 10, 100, 100);
  const items = [
    { holdingId, amount: 1000, date: "2026-09-01", memo: "자동조회" },
    { holdingId, amount: 1100, date: "2026-10-01", memo: "자동조회" },
  ];
  let body = await call("일괄 1", batchRoute.POST(post("/dividends/batch", { items })), 200);
  assert.deepEqual(body, { inserted: 2, updated: 0 });
  body = await call("일괄 다시", batchRoute.POST(post("/dividends/batch", { items: items.map((i) => ({ ...i, amount: i.amount + 5 })) })), 200);
  assert.deepEqual(body, { inserted: 0, updated: 2 });
  let rows = await rowsOf("SELECT date::text, amount, amount_dec::text, source, source_key FROM dividends WHERE holding_id = $1 ORDER BY date", [holdingId]);
  assert.deepEqual(rows, [
    { date: "2026-09-01", amount: 1005, amount_dec: "1005.0000", source: "auto_etf", source_key: "2026-09-01" },
    { date: "2026-10-01", amount: 1105, amount_dec: "1105.0000", source: "auto_etf", source_key: "2026-10-01" },
  ]);

  // 같은 날 단건 입력(manual)은 자동 조회가 건드리지 않는다 / 0002 이전 행(source NULL)은 예전처럼 갱신하고 키를 붙인다
  await call("단건", dividendsRoute.POST(post("/dividends", { holdingId, amount: 50, date: "2026-09-01" })), 201);
  await db.pool.query(
    "INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date, memo) VALUES ($1, $2, $3, 900, 900, '2026-11-03', '옛 행')",
    [U1, ACC, holdingId]
  );
  body = await call(
    "일괄 3",
    batchRoute.POST(post("/dividends/batch", { items: [...items, { holdingId, amount: 1200, date: "2026-11-03", memo: "자동조회" }] })),
    200
  );
  assert.deepEqual(body, { inserted: 0, updated: 3 });
  rows = await rowsOf("SELECT date::text, amount, source, source_key FROM dividends WHERE holding_id = $1 ORDER BY date, amount", [holdingId]);
  assert.deepEqual(rows, [
    { date: "2026-09-01", amount: 50, source: "manual", source_key: null },
    { date: "2026-09-01", amount: 1000, source: "auto_etf", source_key: "2026-09-01" },
    { date: "2026-10-01", amount: 1100, source: "auto_etf", source_key: "2026-10-01" },
    { date: "2026-11-03", amount: 1200, source: "auto_etf", source_key: "2026-11-03" },
  ]);
  await assertLegacyEqualsDecimal("일괄 입력");
});

test("0002 적용 전(예전 스키마)에도 새 코드가 예전 방식으로 동작한다 — 단건 덮어쓰기·일괄·가져오기·PATCH 충돌 409", { skip }, async () => {
  await db.pool.query("DELETE FROM dividends");
  await db.pool.query(DOWN_0002);
  try {
    const holdingId = await createHolding("OLD01", 1, 100, 100);
    await call("배당", dividendsRoute.POST(post("/dividends", { holdingId, amount: 1500, date: "2026-11-02" })), 201);
    await call("같은 날", dividendsRoute.POST(post("/dividends", { holdingId, amount: 1700, date: "2026-11-02" })), 201);
    let rows = await rowsOf("SELECT amount, amount_dec::text FROM dividends WHERE holding_id = $1", [holdingId]);
    assert.deepEqual(rows, [{ amount: 1700, amount_dec: "1700.0000" }], "0002 전에는 같은 날 한 건(덮어쓰기)");

    const body = await call("일괄", batchRoute.POST(post("/dividends/batch", { items: [
      { holdingId, amount: 1800, date: "2026-11-02", memo: "자동조회" },
      { holdingId, amount: 100, date: "2026-11-03", memo: "자동조회" },
    ] })), 200);
    assert.deepEqual(body, { inserted: 1, updated: 1 });

    const other = await call("다른 날", dividendsRoute.POST(post("/dividends", { holdingId, amount: 10, date: "2026-11-04" })), 201);
    await call("같은 날로 옮기기", dividendsRoute.PATCH(patch("/dividends", { id: other.id, date: "2026-11-03" })), 409);

    const imported = await call("가져오기", importRoute.POST(post("/import", { items: [
      { date: "2026-11-05", code: "OLD01", name: "x", type: "배당", qty: 0, price: 0, amount: 5 },
      { date: "2026-11-05", code: "OLD01", name: "x", type: "배당", qty: 0, price: 0, amount: 5 },
    ] })), 200);
    assert.deepEqual([imported.dividendCount, imported.dupSkipped], [1, 1]);
    rows = await rowsOf("SELECT amount FROM dividends WHERE holding_id = $1 ORDER BY date", [holdingId]);
    assert.deepEqual(rows.map((r) => r.amount), [1800, 100, 10, 5]);
    await assertLegacyEqualsDecimal("0002 전");
  } finally {
    await db.pool.query("DELETE FROM dividends");
    await db.pool.query(UP_0002);
  }
});

test("0002 down 은 같은 종목·같은 날 배당이 여러 건이면 아무것도 바꾸지 않고 멈춘다", { skip }, async () => {
  const holdingId = await createHolding("DUP01", 1, 100, 100);
  await call("1", dividendsRoute.POST(post("/dividends", { holdingId, amount: 1, date: "2026-11-02" })), 201);
  await call("2", dividendsRoute.POST(post("/dividends", { holdingId, amount: 2, date: "2026-11-02" })), 201);
  // 여러 문장을 한 번에 보내면 암묵적 트랜잭션 하나로 실행된다 — 검사에서 멈추면 앞 문장도 모두 되돌아간다
  await assert.rejects(db.pool.query(DOWN_0002), /0002 down 을 멈춤/);
  const { n } = await one("SELECT COUNT(*)::int AS n FROM information_schema.columns WHERE table_name = 'dividends' AND column_name = 'source_key'");
  assert.equal(n, 1, "컬럼이 그대로 남아 있어야 한다");
});

test("매수 기록 전체 초기화(danger)·자녀 보유·스냅샷 — 옛 컬럼 = 새 컬럼", { skip }, async () => {
  const holdingId = await createHolding("069500", 5, 1000, 1200);
  await call("초기화", dangerPurchasesRoute.DELETE(authRequest("DELETE", { url: `${URL_BASE}/danger/purchases` })), 200);
  assert.deepEqual(await one("SELECT shares, shares_dec::text FROM holdings WHERE id = $1", [holdingId]), { shares: 0, shares_dec: "0.00000000" });
  await assertLegacyEqualsDecimal("초기화");

  await db.sql`INSERT INTO children (id, user_id, name, birth_date) VALUES (${CHILD}, ${U1}, ${"첫째"}, ${"2020-01-01"})`;
  const params = { params: Promise.resolve({ id: CHILD }) };
  const created = await call(
    "자녀 보유",
    childHoldingsRoute.POST(post(`/children/${CHILD}/holdings`, { code: "069500", name: "KODEX 200", shares: 10.6, avgPrice: 50_000.4, currentPrice: 57_000.5 }), params as never),
    201
  );
  assert.deepEqual([created.shares, created.avg_price, created.current_price], [11, 50000, 57001]);
  await call(
    "자녀 보유 수정",
    childHoldingRoute.PATCH(patch(`/children/${CHILD}/holdings/${created.id}`, { shares: 3.4 }), { params: Promise.resolve({ id: CHILD, hid: String(created.id) }) } as never),
    200
  );
  assert.deepEqual(
    await one("SELECT shares, shares_dec::text, avg_price_dec::text FROM child_holdings WHERE id = $1", [created.id]),
    { shares: 3, shares_dec: "3.00000000", avg_price_dec: "50000.000000" }
  );

  await createHolding("102110", 3, 1000, 1333);
  await returns.getPortfolioReturnSummary(U1, ACC);
  const snap = await one("SELECT total_value::text, total_value_dec::text, total_cost::text, total_cost_dec::text FROM portfolio_value_snapshots WHERE account_id = $1", [ACC]);
  assert.deepEqual(snap, { total_value: "3999", total_value_dec: "3999.0000", total_cost: "3000", total_cost_dec: "3000.0000" });
  await assertLegacyEqualsDecimal("자녀·스냅샷");
});

test("트리거: 새 코드가 새 컬럼을 함께 지정하면 덮어쓰지 않는다(값이 다를 때), 같은 값이면 옛 값으로 맞춘다(한계 고정)", { skip }, async () => {
  const holdingId = await createHolding("TRG01", 4, 1000, 1000);
  // 라우트처럼 옛·새 컬럼을 함께 바꾸면 새 컬럼 값이 남는다(트리거가 옛 값으로 덮지 않는다)
  await db.pool.query("UPDATE cost_basis SET total_cost = 3000, total_cost_dec = 2999.5 WHERE holding_id = $1", [holdingId]);
  assert.equal((await costBasis(holdingId)).total_cost_dec, "2999.5000");
  await db.pool.query(
    "INSERT INTO sell_items (user_id, account_id, holding_id, code, name, quantity, price, date, quantity_dec, price_dec) VALUES ($1, $2, $3, 'TRG01', 'x', 1, 10, '2026-11-01', 0.5, 9.75)",
    [U1, ACC, holdingId]
  );
  assert.deepEqual(
    await one("SELECT quantity_dec::text, price_dec::text FROM sell_items WHERE holding_id = $1", [holdingId]),
    { quantity_dec: "0.50000000", price_dec: "9.750000" }
  );
  // 한계(0001 주석): 새 컬럼을 이전과 같은 값으로 SET 하면서 옛 컬럼을 바꾸면 "지정 안 함"으로 보고 옛 값으로 맞춘다.
  // 이 PR 의 쓰기 경로는 항상 두 컬럼을 같은 값으로 바꾸므로 이 경우가 생기지 않는다.
  await db.pool.query("UPDATE cost_basis SET total_cost = 4000, total_cost_dec = 2999.5 WHERE holding_id = $1", [holdingId]);
  assert.equal((await costBasis(holdingId)).total_cost_dec, "4000.0000");
});
