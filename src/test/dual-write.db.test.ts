// 이중 기록(다중 통화 PR2) 통합 테스트 — 실제 Postgres 에 테스트 스키마(applyTestSchema: base.sql + 마이그레이션 0001·0002 포함)을 적용하고 실제 API 라우트를 호출해
//   - 모든 쓰기 경로가 옛 INTEGER 컬럼과 새 NUMERIC 컬럼에 같은 값을 쓰는지(경로마다 "옛 컬럼 = 새 컬럼")
//   - 매도·매수 삭제 뒤 원가(원본 통화 원가·제거 원가·원화 결제액 합)가 money.ts 로 계산한 값과 같은지
//   - 같은 종목·같은 날 배당 여러 건, 자동 조회 재입력·가져오기 재실행 중복 방지, 0002 전(예전 방식) 동작
//   - 새 코드가 새 컬럼을 함께 지정하면 동기화 트리거가 덮어쓰지 않는지
//   - 응답 JSON 키가 그대로인지
//   - 동시 실행(즉시 매도·가져오기 매도·일괄 매수 역순·평단 수정)에서 교착·500 이 없는지
// 이 파일은 0001 동기화 트리거(trg_mc_sync_*)를 끈 채로 돌린다 — 트리거가 새 컬럼을 대신 채워 "직접 쓰지 않은 경로"를
// 숨기지 못하게 하기 위해서다(새 컬럼은 NOT NULL 이라 빠뜨리면 바로 실패하고, 값이 다르면 옛=새 검사에서 걸린다).
// 라우트는 풀의 다른 연결에서 실행되므로 테스트 트랜잭션 안의 DISABLE 은 라우트에 보이지 않고 그 연결을 잠근다 — 그래서
// 일회용 테스트 DB 에서 커밋된 상태로 끄고, 끝나면(after) 다시 켠다. 트리거 동작 자체를 보는 테스트만 잠깐 켠다.
// 를 확인한다. TEST_DATABASE_URL이 없으면 전체를 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after, before, beforeEach, mock } from "node:test";

import { authRequest } from "@/test/api-helpers";
import { applyTestSchema, createPgTestDb, type PgTestDb } from "@/test/pg-sql";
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
  mock.module("@/lib/db", { namedExports: { sql: hookedSql(db.sql) } });
  await applyTestSchema(db.pool);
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
  await setSyncTriggers(false);
});

/**
 * 라우트가 쓰는 sql — db.sql 그대로이되, afterQuery 훅이 걸려 있으면 그 문장이 끝난 직후(라우트가 결과를 받기 전)
 * 훅을 한 번 실행한다. 경합 테스트가 "스키마 확인 → (다른 연결에서 0002 적용·되돌림) → 쓰기" 순서를 강제하는 데 쓴다.
 */
let afterQuery: { match: string; run: () => Promise<void> } | null = null;
function hookedSql(base: PgTestDb["sql"]): PgTestDb["sql"] {
  const wrapped = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = base(strings, ...values) as unknown as PromiseLike<Record<string, unknown>[]> & Record<string, unknown>;
    const hook = afterQuery;
    if (!hook || !strings.join("?").includes(hook.match)) return query;
    let started: Promise<Record<string, unknown>[]> | null = null;
    const run = () => (started ??= Promise.resolve(query).then(async (rows) => {
      if (afterQuery === hook) {
        afterQuery = null;
        await hook.run();
      }
      return rows;
    }));
    return {
      runOn: query.runOn,
      sqlParts: query.sqlParts,
      then: (onFulfilled: never, onRejected: never) => run().then(onFulfilled, onRejected),
      catch: (onRejected: never) => run().catch(onRejected),
      finally: (onFinally: never) => run().finally(onFinally),
    };
  }) as unknown as PgTestDb["sql"];
  wrapped.transaction = base.transaction;
  return wrapped;
}

const SYNC_TRIGGERS: [string, string][] = [
  ["holdings", "trg_mc_sync_holdings"], ["cost_basis", "trg_mc_sync_cost_basis"],
  ["purchase_records", "trg_mc_sync_purchase_records"], ["purchase_items", "trg_mc_sync_purchase_items"],
  ["sell_items", "trg_mc_sync_sell_items"], ["dividends", "trg_mc_sync_dividends"],
  ["child_holdings", "trg_mc_sync_child_holdings"], ["portfolio_value_snapshots", "trg_mc_sync_portfolio_value_snapshots"],
];
async function setSyncTriggers(enabled: boolean) {
  for (const [table, trigger] of SYNC_TRIGGERS) {
    await db.pool.query(`ALTER TABLE ${table} ${enabled ? "ENABLE" : "DISABLE"} TRIGGER ${trigger}`);
  }
}

after(async () => {
  if (!db) return;
  await setSyncTriggers(true);
  await db.pool.end();
});

test("동기화 트리거 8개가 모두 꺼져 있다(직접 쓰기만 검사)", { skip }, async () => {
  const { n } = await one("SELECT COUNT(*)::int AS n FROM pg_trigger WHERE tgname LIKE 'trg_mc_sync_%' AND tgenabled = 'D'");
  assert.equal(n, 8);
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

test("가져오기(import): 매수·매도·배당 옛 컬럼 = 새 컬럼, 매도 제거 원가, 다시 가져오면 매수·매도는 중복, 배당은 '확인 필요'", { skip }, async () => {
  const items = [
    { date: "2026-10-01", code: "305050", name: "KODEX 200", type: "매수", qty: 4, price: 1000, amount: 4000 },
    { date: "2026-10-02", code: "305050", name: "KODEX 200", type: "매수", qty: 2, price: 1300, amount: 2600 },
    { date: "2026-10-03", code: "305050", name: "KODEX 200", type: "매도", qty: 3, price: 1500, amount: 4500 },
    { date: "2026-10-04", code: "305050", name: "KODEX 200", type: "배당", qty: 0, price: 0, amount: 1200 },
    { date: "2026-10-04", code: "305050", name: "KODEX 200", type: "배당", qty: 0, price: 0, amount: 300 },
  ];
  const first = await call("가져오기", importRoute.POST(post("/import", { items })), 200);
  assert.deepEqual([first.buyCount, first.sellCount, first.dividendCount, first.dupSkipped, first.needsReview], [2, 1, 2, 0, []]);
  await assertLegacyEqualsDecimal("가져오기");
  const { id: holdingId } = await one("SELECT id FROM holdings WHERE code = '305050'");
  const expected = expectedSell(6600, 6, 3);
  const cb = await costBasis(String(holdingId));
  assert.equal(cb.total_cost_dec, `${expected.next}.0000`);
  const sell = await one("SELECT amount_dec::text, removed_cost_dec::text, settled_krw FROM sell_items WHERE holding_id = $1", [holdingId]);
  assert.deepEqual(sell, { amount_dec: "4500.0000", removed_cost_dec: `${expected.removed}.0000`, settled_krw: null });
  const divs = await rowsOf("SELECT amount, source, source_key FROM dividends WHERE holding_id = $1 ORDER BY amount", [holdingId]);
  assert.deepEqual(divs, [
    { amount: 300, source: "import", source_key: null },
    { amount: 1200, source: "import", source_key: null },
  ]);

  // 같은 파일을 다시: 매수·매도는 중복으로 건너뛰고, 식별자 없는 배당은 조용히 건너뛰지 않고 '확인 필요'로 돌려준다
  const again = await call("다시 가져오기", importRoute.POST(post("/import", { items })), 200);
  assert.deepEqual([again.buyCount, again.sellCount, again.dividendCount, again.dupSkipped], [0, 0, 0, 3]);
  const review = again.needsReview as { date: string; code: string; amount: number; reason: string }[];
  assert.deepEqual(review.map((r) => [r.date, r.code, r.amount]), [["2026-10-04", "305050", 1200], ["2026-10-04", "305050", 300]]);
  assert.ok(review.every((r) => /같은 날·같은 금액/.test(r.reason)));
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM dividends")).n, 2);
  assert.equal((await costBasis(String(holdingId))).total_cost_dec, `${expected.next}.0000`);

  // 다른 파일의 같은 날·같은 금액이라도 거래 식별자가 다르면 각각 들어가고, 같은 식별자는 다시 넣지 않는다(중복)
  const withIds = [
    { date: "2026-10-05", code: "305050", name: "KODEX 200", type: "배당", qty: 0, price: 0, amount: 500, externalId: "TX-1" },
    { date: "2026-10-05", code: "305050", name: "KODEX 200", type: "배당", qty: 0, price: 0, amount: 500, externalId: "TX-2" },
  ];
  const ided = await call("식별자 있는 배당", importRoute.POST(post("/import", { items: withIds })), 200);
  assert.deepEqual([ided.dividendCount, ided.dupSkipped, (ided.needsReview as unknown[]).length], [2, 0, 0]);
  const idedAgain = await call("식별자 있는 배당 다시", importRoute.POST(post("/import", { items: withIds })), 200);
  assert.deepEqual([idedAgain.dividendCount, idedAgain.dupSkipped, (idedAgain.needsReview as unknown[]).length], [0, 2, 0]);

  // 자동 조회와 가져오기 사이: 같은 날 자동 조회 배당이 있으면 가져오기 배당(다른 금액)은 '확인 필요'
  await call("자동 조회", batchRoute.POST(post("/dividends/batch", { items: [{ holdingId, amount: 999, date: "2026-10-06", memo: "자동조회" }] })), 200);
  const cross = await call("자동 조회 날의 가져오기", importRoute.POST(post("/import", { items: [
    { date: "2026-10-06", code: "305050", name: "KODEX 200", type: "배당", qty: 0, price: 0, amount: 850 },
  ] })), 200);
  assert.equal(cross.dividendCount, 0);
  assert.match((cross.needsReview as { reason: string }[])[0].reason, /자동 조회/);
  await assertLegacyEqualsDecimal("가져오기 배당");
});

test("가져오기: 정수가 아닌 수량·단가·금액은 줄 번호와 함께 400, 아무것도 쓰지 않는다", { skip }, async () => {
  const response = await importRoute.POST(post("/import", { items: [
    { date: "2026-10-01", code: "305050", name: "KODEX 200", type: "매수", qty: 1.5, price: 1000, amount: 1500 },
  ] }));
  assert.equal(response.status, 400);
  const body = (await response.json()) as { invalidRows: { row: number; field: string }[] };
  assert.deepEqual(body.invalidRows.map((r) => [r.row, r.field]), [[1, "qty"]]);
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM holdings")).n, 0);
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM purchase_items")).n, 0);
});

test("배당 단건(구버전 앱 방식): 옵션 없는 POST 두 번은 같은 행을 덮어쓴다, 응답 키는 그대로", { skip }, async () => {
  const holdingId = await createHolding("SCHD1", 1, 100, 100);
  const keys = ["id", "user_id", "account_id", "holding_id", "amount", "date", "memo", "created_at", "holding_name", "holding_code"];
  const firstBody = await call("배당 1", dividendsRoute.POST(post("/dividends", { holdingId, amount: 1500, date: "2026-11-02" })), 201);
  const secondBody = await call("같은 날 다시 저장", dividendsRoute.POST(post("/dividends", { holdingId, amount: 1700, date: "2026-11-02", memo: "고침" })), 201);
  assert.deepEqual(Object.keys(firstBody), keys);
  assert.deepEqual(Object.keys(secondBody), keys);
  assert.equal(secondBody.id, firstBody.id, "같은 행을 덮어쓴다");
  const rows = await rowsOf("SELECT amount, amount_dec::text, memo, source, source_key FROM dividends WHERE holding_id = $1", [holdingId]);
  assert.deepEqual(rows, [{ amount: 1700, amount_dec: "1700.0000", memo: "고침", source: "manual", source_key: null }]);

  // 0002 이전 행(출처 모름) 하나도 예전처럼 덮어쓰고 수동 행이 된다
  await db.pool.query(
    "INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date) VALUES ($1, $2, $3, 10, 10, '2026-11-01')",
    [U1, ACC, holdingId]
  );
  await call("옛 행 덮어쓰기", dividendsRoute.POST(post("/dividends", { holdingId, amount: 20, date: "2026-11-01" })), 201);
  assert.deepEqual(
    await rowsOf("SELECT amount, source FROM dividends WHERE holding_id = $1 AND date = '2026-11-01'", [holdingId]),
    [{ amount: 20, source: "manual" }]
  );
  await assertLegacyEqualsDecimal("단건 덮어쓰기");
});

test("배당 단건 mode add: 같은 날 추가 행, 같은 요청 키 재전송은 새 행 없음(200), 수동 행이 둘이면 옵션 없는 POST 는 409", { skip }, async () => {
  const holdingId = await createHolding("SCHD3", 1, 100, 100);
  await call("기본", dividendsRoute.POST(post("/dividends", { holdingId, amount: 1500, date: "2026-11-02" })), 201);
  const add = { holdingId, amount: 700, date: "2026-11-02", memo: "특별", mode: "add", requestKey: "req-abc-1" };
  const added = await call("추가", dividendsRoute.POST(post("/dividends", add)), 201);
  const replay = await call("이중 클릭", dividendsRoute.POST(post("/dividends", add)), 200);
  assert.equal(replay.id, added.id);
  assert.ok(!("created" in replay));
  let rows = await rowsOf("SELECT amount, source, source_key FROM dividends WHERE holding_id = $1 ORDER BY amount", [holdingId]);
  assert.deepEqual(rows, [
    { amount: 700, source: "manual", source_key: "req-abc-1" },
    { amount: 1500, source: "manual", source_key: null },
  ]);
  // 어느 행을 덮어쓸지 모르면 아무것도 바꾸지 않고 409
  await call("모호한 덮어쓰기", dividendsRoute.POST(post("/dividends", { holdingId, amount: 1, date: "2026-11-02" })), 409);
  rows = await rowsOf("SELECT amount FROM dividends WHERE holding_id = $1 ORDER BY amount", [holdingId]);
  assert.deepEqual(rows.map((r) => r.amount), [700, 1500]);
  // 자동 조회 행은 옵션 없는 POST 가 덮어쓰지 않는다(새 수동 행)
  const other = await createHolding("SCHD4", 1, 100, 100);
  await call("자동 조회", batchRoute.POST(post("/dividends/batch", { items: [{ holdingId: other, amount: 300, date: "2026-11-05", memo: "자동조회" }] })), 200);
  await call("같은 날 수동", dividendsRoute.POST(post("/dividends", { holdingId: other, amount: 280, date: "2026-11-05" })), 201);
  assert.deepEqual(
    await rowsOf("SELECT amount, source FROM dividends WHERE holding_id = $1 ORDER BY amount", [other]),
    [{ amount: 280, source: "manual" }, { amount: 300, source: "auto_etf" }]
  );
});

test("배당 PATCH: id 로 수정, 자동 조회 행의 날짜·금액을 바꾸면 수동(키 없음)으로 바뀐다, 메모만이면 그대로", { skip }, async () => {
  const holdingId = await createHolding("SCHD5", 1, 100, 100);
  const keys = ["id", "user_id", "account_id", "holding_id", "amount", "date", "memo", "created_at", "holding_name", "holding_code"];
  await call("자동 조회", batchRoute.POST(post("/dividends/batch", { items: [
    { holdingId, amount: 300, date: "2026-09-01", memo: "자동조회" },
    { holdingId, amount: 310, date: "2026-10-01", memo: "자동조회" },
  ] })), 200);
  const [a, b] = await rowsOf("SELECT id FROM dividends WHERE holding_id = $1 ORDER BY date", [holdingId]);
  const memoOnly = await call("메모만", dividendsRoute.PATCH(patch("/dividends", { id: a.id, memo: "확인함" })), 200);
  assert.deepEqual(Object.keys(memoOnly), keys);
  const moved = await call("날짜 변경", dividendsRoute.PATCH(patch("/dividends", { id: b.id, date: "2026-10-02", amount: 320 })), 200);
  assert.deepEqual([moved.date, moved.amount], ["2026-10-02", 320]);
  assert.deepEqual(
    await rowsOf("SELECT date::text, amount, amount_dec::text, memo, source, source_key FROM dividends WHERE holding_id = $1 ORDER BY date", [holdingId]),
    [
      { date: "2026-09-01", amount: 300, amount_dec: "300.0000", memo: "확인함", source: "auto_etf", source_key: "2026-09-01" },
      { date: "2026-10-02", amount: 320, amount_dec: "320.0000", memo: "자동조회", source: "manual", source_key: null },
    ]
  );
  await assertLegacyEqualsDecimal("배당 수정");
  // 다른 사용자의 행은 고칠 수 없다(404)
  session.userId = "dddddddd-0000-4000-8000-00000000ffff";
  await db.sql`INSERT INTO users (id, email) VALUES (${session.userId}, ${"other@pension.local"})`;
  await call("남의 행", dividendsRoute.PATCH(patch("/dividends", { id: a.id, amount: 1 })), 404);
});

test("분배금 자동 조회 일괄 입력: 다시 넣으면 갱신(중복 없음), 같은 날 출처 모름·수동·가져오기 행은 건드리지 않고 skipped", { skip }, async () => {
  const holdingId = await createHolding("SCHD2", 10, 100, 100);
  const items = [
    { holdingId, amount: 1000, date: "2026-09-01", memo: "자동조회" },
    { holdingId, amount: 1100, date: "2026-10-01", memo: "자동조회" },
  ];
  let body = await call("일괄 1", batchRoute.POST(post("/dividends/batch", { items })), 200);
  assert.deepEqual(body, { inserted: 2, updated: 0, skipped: 0 });
  body = await call("일괄 다시", batchRoute.POST(post("/dividends/batch", { items: items.map((i) => ({ ...i, amount: i.amount + 5 })) })), 200);
  assert.deepEqual(body, { inserted: 0, updated: 2, skipped: 0 });
  let rows = await rowsOf("SELECT date::text, amount, amount_dec::text, source, source_key FROM dividends WHERE holding_id = $1 ORDER BY date", [holdingId]);
  assert.deepEqual(rows, [
    { date: "2026-09-01", amount: 1005, amount_dec: "1005.0000", source: "auto_etf", source_key: "2026-09-01" },
    { date: "2026-10-01", amount: 1105, amount_dec: "1105.0000", source: "auto_etf", source_key: "2026-10-01" },
  ]);

  // 자동 조회 행이 없는 날짜에 출처 모름(0002 이전)·수동·가져오기 행이 있으면 건드리지 않고 건너뛴다
  await db.pool.query(
    "INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date, memo) VALUES ($1, $2, $3, 900, 900, '2026-11-03', '옛 행')",
    [U1, ACC, holdingId]
  );
  await call("수동", dividendsRoute.POST(post("/dividends", { holdingId, amount: 50, date: "2026-11-04" })), 201);
  await db.pool.query(
    "INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date, memo, source) VALUES ($1, $2, $3, 77, 77, '2026-11-05', 'CSV', 'import')",
    [U1, ACC, holdingId]
  );
  body = await call(
    "일괄 3",
    batchRoute.POST(post("/dividends/batch", { items: [
      ...items,
      { holdingId, amount: 1200, date: "2026-11-03", memo: "자동조회" },
      { holdingId, amount: 60, date: "2026-11-04", memo: "자동조회" },
      { holdingId, amount: 80, date: "2026-11-05", memo: "자동조회" },
    ] })),
    200
  );
  assert.deepEqual(body, { inserted: 0, updated: 2, skipped: 3 });
  rows = await rowsOf("SELECT date::text, amount, source, source_key FROM dividends WHERE holding_id = $1 ORDER BY date, amount", [holdingId]);
  assert.deepEqual(rows, [
    { date: "2026-09-01", amount: 1000, source: "auto_etf", source_key: "2026-09-01" },
    { date: "2026-10-01", amount: 1100, source: "auto_etf", source_key: "2026-10-01" },
    { date: "2026-11-03", amount: 900, source: null, source_key: null },
    { date: "2026-11-04", amount: 50, source: "manual", source_key: null },
    { date: "2026-11-05", amount: 77, source: "import", source_key: null },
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
    assert.deepEqual(body, { inserted: 1, updated: 1, skipped: 0 });
    // mode add 는 0002 전에는 같은 날 행이 있으면 409(유니크 제약)
    await call("같은 날 추가(0002 전)", dividendsRoute.POST(post("/dividends", { holdingId, amount: 1, date: "2026-11-02", mode: "add", requestKey: "k-legacy" })), 409);

    const other = await call("다른 날", dividendsRoute.POST(post("/dividends", { holdingId, amount: 10, date: "2026-11-04" })), 201);
    await call("같은 날로 옮기기", dividendsRoute.PATCH(patch("/dividends", { id: other.id, date: "2026-11-03" })), 409);

    const imported = await call("가져오기", importRoute.POST(post("/import", { items: [
      { date: "2026-11-05", code: "OLD01", name: "x", type: "배당", qty: 0, price: 0, amount: 5 },
      { date: "2026-11-05", code: "OLD01", name: "x", type: "배당", qty: 0, price: 0, amount: 5 },
    ] })), 200);
    assert.deepEqual([imported.dividendCount, imported.dupSkipped], [1, 1]);
    rows = await rowsOf("SELECT amount FROM dividends WHERE holding_id = $1 ORDER BY date", [holdingId]);
    assert.deepEqual(rows.map((r) => r.amount), [1800, 100, 10, 5]);
    assert.deepEqual(imported.needsReview, []);
    await assertLegacyEqualsDecimal("0002 전");
  } finally {
    await db.pool.query("DELETE FROM dividends");
    await db.pool.query(UP_0002);
  }
});

// ── 배당 쓰기 경합: 테스트가 연결 하나를 따로 잡아 잠금을 쥔 채, 라우트가 그 잠금을 기다리는 것을 확인한 뒤 풀어 순서를 강제한다
type HeldClient = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; release: () => void };

async function openHeld(): Promise<HeldClient> {
  const client = await (db.pool as unknown as { connect: () => Promise<HeldClient> }).connect();
  await client.query("BEGIN");
  return client;
}

/** 잠금을 기다리는 연결이 n 개가 될 때까지 기다린다 */
async function waitForLockWaiters(n: number) {
  for (let i = 0; i < 500; i++) {
    const { waiting } = await one(
      "SELECT COUNT(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
    );
    if (Number(waiting) >= n) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`잠금 대기 ${n}개가 생기지 않았다`);
}

test("경합: mode add 는 0002 전에는 저장하지 않고 409 — 0002 뒤 같은 키 재전송이 중복을 만들지 않는다, 확인·쓰기 사이 0002 적용·되돌림에도 키 없는 add 행이 없다", { skip }, async () => {
  const holdingId = await createHolding("RACE1", 1, 100, 100);
  const add = { holdingId, amount: 700, date: "2026-11-02", mode: "add", requestKey: "race-add-1" };
  const count = async () => Number((await one("SELECT COUNT(*)::int AS n FROM dividends WHERE holding_id = $1", [holdingId])).n);
  await db.pool.query("DELETE FROM dividends");
  await db.pool.query(DOWN_0002);
  let held: HeldClient | null = null;
  try {
    // 0002 전: 같은 날 행이 없어도 저장하지 않는다
    const refused = await call("0002 전 add", dividendsRoute.POST(post("/dividends", add)), 409);
    assert.match(String(refused.error), /아직 같은 날 추가를 지원하지 않습니다/);
    assert.equal(await count(), 0);

    // 스키마 확인(0002 전) 직후, 라우트가 다음 문장을 보내기 전에 다른 연결이 0002 를 적용한다(계좌 선택이 매 요청
    // dividends 를 UPDATE 하므로 DDL 잠금을 쥐고 기다리게 하면 확인보다 앞에서 막힌다 — 그래서 확인 쿼리 직후 훅으로 끼운다)
    afterQuery = { match: "attname = 'source_key'", run: async () => { await db.pool.query(UP_0002); } };
    await call("확인 직후 0002 적용", dividendsRoute.POST(post("/dividends", add)), 409);
    assert.equal(afterQuery, null, "훅이 실행돼야 한다");
    assert.equal(await count(), 0, "키 없는 add 행이 생기면 안 된다");

    // 0002 뒤: 처음 저장 201, 같은 키 재전송은 같은 행 200(중복 없음)
    const created = await call("0002 뒤 add", dividendsRoute.POST(post("/dividends", add)), 201);
    const replay = await call("0002 뒤 재전송", dividendsRoute.POST(post("/dividends", add)), 200);
    assert.equal(replay.id, created.id);
    assert.equal(await count(), 1);

    // 스키마 확인(0002 후) 직후 다른 연결이 0002 를 되돌리는 경우: source_key 를 명시한 INSERT 가 컬럼 없음으로 실패하고,
    // 다시 확인해 409 — 쓰기 없음. 되돌림은 다른 연결이 DDL 잠금을 쥔 채 라우트의 INSERT 가 기다리게 한 뒤 커밋한다.
    await db.pool.query("DELETE FROM dividends");
    held = await openHeld();
    const heldNow = held;
    afterQuery = {
      match: "attname = 'source_key'",
      run: async () => { await heldNow.query(DOWN_0002); },
    };
    const racing = dividendsRoute.POST(post("/dividends", { ...add, requestKey: "race-add-2" }));
    await waitForLockWaiters(1);
    await held.query("COMMIT");
    held.release();
    held = null;
    await call("확인 직후 0002 되돌림", racing, 409);
    assert.equal(afterQuery, null, "훅이 실행돼야 한다");
    assert.equal(await count(), 0, "키 없는 add 행이 생기면 안 된다");
  } finally {
    afterQuery = null;
    if (held) {
      await held.query("ROLLBACK");
      held.release();
    }
    await db.pool.query("DELETE FROM dividends");
    await db.pool.query(UP_0002);
  }
});

test("경합: 자동 조회 행을 PATCH 로 수동 전환하는 중에 일괄 입력이 돌면 새 자동 행을 만들지 않고 skipped 로 알린다", { skip }, async () => {
  const holdingId = await createHolding("RACE2", 1, 100, 100);
  const item = { holdingId, amount: 300, date: "2026-10-01", memo: "자동조회" };
  await call("자동 조회", batchRoute.POST(post("/dividends/batch", { items: [item] })), 200);
  const { id } = await one("SELECT id FROM dividends WHERE holding_id = $1", [holdingId]);
  // 테스트 연결이 그 행을 잠근 채 PATCH(먼저) → 일괄 입력(나중) 순서로 기다리게 한 뒤 푼다
  const held = await openHeld();
  let released = false;
  try {
    await held.query("SELECT id FROM dividends WHERE id = $1 FOR UPDATE", [id]);
    const patching = dividendsRoute.PATCH(patch("/dividends", { id, amount: 320 }));
    await waitForLockWaiters(1);
    const batching = batchRoute.POST(post("/dividends/batch", { items: [{ ...item, amount: 310 }] }));
    await waitForLockWaiters(2);
    await held.query("COMMIT");
    released = true;
    const patched = await call("PATCH", patching, 200);
    assert.equal(patched.amount, 320);
    assert.deepEqual(await call("일괄 입력", batching, 200), { inserted: 0, updated: 0, skipped: 1 });
  } finally {
    if (!released) await held.query("ROLLBACK");
    held.release();
  }
  assert.deepEqual(
    await rowsOf("SELECT date::text, amount, source, source_key FROM dividends WHERE holding_id = $1", [holdingId]),
    [{ date: "2026-10-01", amount: 320, source: "manual", source_key: null }]
  );
  await assertLegacyEqualsDecimal("PATCH·일괄 경합");
});

test("경합: 같은 requestKey 요청이 겹치면 뒤 요청은 앞 요청이 커밋한 행을 200 으로 돌려준다(처리 중 409 아님)", { skip }, async () => {
  const holdingId = await createHolding("RACE3", 1, 100, 100);
  const add = { holdingId, amount: 700, date: "2026-11-02", memo: "특별", mode: "add", requestKey: "race-key-1" };
  // 앞 요청: 같은 키 행을 넣고 아직 커밋하지 않았다
  const held = await openHeld();
  let released = false;
  let firstId: unknown;
  try {
    ({ id: firstId } = (await held.query(
      `INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date, memo, source, source_key)
       VALUES ($1, $2, $3, 700, 700, '2026-11-02', '특별', 'manual', 'race-key-1') RETURNING id`,
      [U1, ACC, holdingId]
    )).rows[0]);
    const second = dividendsRoute.POST(post("/dividends", add));
    await waitForLockWaiters(1);
    await held.query("COMMIT");
    released = true;
    const replay = await call("뒤 요청", second, 200);
    assert.equal(replay.id, firstId);
    assert.deepEqual(
      Object.keys(replay),
      ["id", "user_id", "account_id", "holding_id", "amount", "date", "memo", "created_at", "holding_name", "holding_code"]
    );
  } finally {
    if (!released) await held.query("ROLLBACK");
    held.release();
  }
  const { n } = await one("SELECT COUNT(*)::int AS n FROM dividends WHERE holding_id = $1", [holdingId]);
  assert.equal(n, 1);
});

test("0002 down 은 같은 종목·같은 날 배당이 여러 건이면 아무것도 바꾸지 않고 멈춘다", { skip }, async () => {
  const holdingId = await createHolding("DUP01", 1, 100, 100);
  await call("1", dividendsRoute.POST(post("/dividends", { holdingId, amount: 1, date: "2026-11-02" })), 201);
  await call("2", dividendsRoute.POST(post("/dividends", { holdingId, amount: 2, date: "2026-11-02", mode: "add", requestKey: "dup-2" })), 201);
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
  await setSyncTriggers(true);
  try {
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
  } finally {
    await setSyncTriggers(false);
  }
});

test("동시 실행: 즉시 매도·가져오기 매도·일괄 매수(종목 순서 반대)·평단 수정이 섞여도 교착·500 없이 끝나고 옛=새", { skip }, async () => {
  const a = await createHolding("CONC1", 500, 1000, 1000);
  const b = await createHolding("CONC2", 500, 2000, 2000);
  const tasks: Promise<Response>[] = [];
  for (let i = 0; i < 8; i++) {
    const day = `2026-11-${String(i + 1).padStart(2, "0")}`;
    tasks.push(tradesRoute.POST(post("/trades", { holdingId: a, action: "sell", quantity: 1, price: 1100, date: day })));
    tasks.push(tradesRoute.POST(post("/trades", { holdingId: b, action: "sell", quantity: 1, price: 2100, date: day })));
    tasks.push(importRoute.POST(post("/import", { items: [
      { date: day, code: "CONC1", name: "x", type: "매도", qty: 1, price: 1200 + i, amount: 1200 + i },
      { date: day, code: "CONC2", name: "y", type: "매도", qty: 1, price: 2200 + i, amount: 2200 + i },
    ] })));
    const order = i % 2 === 0 ? [a, b] : [b, a];
    tasks.push(purchasesRoute.POST(post("/purchases", { date: day, items: order.map((holdingId) => ({ holdingId, quantity: 1, price: 1000, cost: 1000 })) })));
    tasks.push(holdingsRoute.PATCH(patch("/holdings", { id: i % 2 === 0 ? a : b, avg_price: 1000 + i })));
  }
  const responses = await Promise.all(tasks);
  const statuses = await Promise.all(responses.map(async (r) => `${r.status}${r.status >= 400 ? ` ${await r.text()}` : ""}`));
  assert.deepEqual(statuses.filter((s) => !/^20[01]/.test(s)), [], "모든 요청이 성공해야 한다(교착은 재시도로 흡수)");
  await assertLegacyEqualsDecimal("동시 실행");
  const shares = await rowsOf("SELECT code, shares FROM holdings WHERE code IN ('CONC1', 'CONC2') ORDER BY code");
  // 500 − 즉시 매도 8 − 가져오기 매도 8 + 매수 8
  assert.deepEqual(shares, [{ code: "CONC1", shares: 492 }, { code: "CONC2", shares: 492 }]);
});
