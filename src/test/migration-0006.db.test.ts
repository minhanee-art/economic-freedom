// 마이그레이션 0006(옛 컬럼 제약·DEFAULT·스냅샷 NOT NULL 해제) 왕복 통합 테스트 — 실제 Postgres 에 base.sql + 실행기로 0005 까지
// 적용해 기준 정의를 잡은 뒤 실행기(scripts/migrate.mjs)로 up → down → up → down 을 돌린다(up 은 to 0006 — 0007 은
// migration-0007.db.test.ts 가 본다).
//   - up 뒤: CHECK *_legacy_values_present 0개, 옛 컬럼 DEFAULT 없음, 스냅샷 옛 컬럼 NULL 허용, 행 전체 체크섬 그대로
//   - down 뒤: pg_get_constraintdef·컬럼 DEFAULT·NOT NULL 이 0005 까지만 적용한 상태와 같다(두 번 왕복해도), 행 전체 체크섬 그대로
//   - 게이트 G1: 0006 이 적용된 DB 에서 migration0003Ready() = true, 플래그 ON 이면 GET /api/config 의 foreign_writes_enabled = true
//   - 0006 전·후 원화 쓰기(PR-3b 코드 — 옛 컬럼을 쓰지 않는다): 0006 전(실제 0006 down)에는 0003 CHECK 로 실패하고 아무것도
//     남기지 않는다, 0006 뒤에는 성공하고 옛 컬럼은 NULL(운영 절차 "0006 적용 뒤에만 PR-3b 병합"의 근거)
//   - down 되채우기: 0006 뒤 원화 옛 값이 NULL·틀린 값이어도 down 뒤 옛 = ROUND(새), 외화 옛 값은 NULL 그대로, updated_at 불변,
//     값이 같은 행은 건드리지 않는다(xmin 그대로). down 뒤 CHECK 가 다시 원화 행 옛 NULL 을 거절한다
//     스냅샷 옛 값은 앱(LEGACY_SCALE 0)과 같은 0자리 표기로 되채우고, 수치가 같은 행(410000.0000)은 건드리지 않는다
//   - down 은 트리거 실행 모드를 보존한다: 끈 트리거를 원래 모드(O·R·A)로 다시 켜고, 원래 꺼져 있던(D) 트리거는 그대로 둔다
//   - down 사전 검사 실패 경로: 원화 *_dec 소수(A-3, 원화 행·스냅샷 각각), int4 범위 밖(A-4, 원화 행), 스냅샷 2^53 초과(A-4),
//     옛 컬럼 없음(0007 흉내) — 원인을 하나씩 따로 넣고, 멈추면 이력·스키마·행이 그대로. 스냅샷 int4 초과(2^53 이하)는 멈추지 않는다
//   - up 사전 검사 실패 경로: 동기화 트리거·함수가 남아 있음(실제 0005 down 뒤), 옛 컬럼 없음. 다른 스키마의 같은 이름 트리거는 무시
//   - up·down 본문은 여러 번 실행해도 안전하다. down 은 statement_timeout 30s, lock_timeout 0 이면 3s 를 건다(SET LOCAL)
// TEST_DATABASE_URL 이 없으면 전체를 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after, before, mock } from "node:test";

import { bootstrapSchema } from "../../scripts/schema/bootstrap.mjs";
import { migrateDown, migrateUp as migrateUpUntyped } from "../../scripts/migrate.mjs";
import { krwInput } from "@/lib/krw-input";
import { authRequest } from "@/test/api-helpers";
import { createPgTestDb, type PgTestDb } from "@/test/pg-sql";

// migrate.mjs 는 JSDoc 이 없어 기본값 null 에서 to 의 타입을 null 로 추론한다 — 여기서만 타입을 넓힌다.
const migrateUp = migrateUpUntyped as (
  client: unknown,
  options?: { to?: string | null; log?: (message: string) => void }
) => Promise<void>;

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString ? false : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const UP = readFileSync("scripts/migrations/0006_legacy_columns_unmaintained.up.sql", "utf8");
const DOWN = readFileSync("scripts/migrations/0006_legacy_columns_unmaintained.down.sql", "utf8");

const U1 = "acacacac-0000-4000-8000-000000000001";
const ACC = "acacacac-0000-4000-8000-0000000000a1";
const CHILD = "acacacac-0000-4000-8000-0000000000c1";
const FLAG = "FOREIGN_WRITES_ENABLED";

const session = { userId: null as string | null };
mock.module("@/lib/session", {
  namedExports: {
    getSession: async () => (session.userId ? { userId: session.userId } : null),
    getBearerSession: async () => null,
    getRequestSession: async () => (session.userId ? { userId: session.userId, source: "cookie" as const } : null),
  },
});

/** 옛 컬럼 16개 [표, 옛 컬럼, 짝 새 컬럼] */
const LEGACY: [string, string, string][] = [
  ["holdings", "shares", "shares_dec"],
  ["holdings", "current_price", "current_price_dec"],
  ["cost_basis", "total_cost", "total_cost_dec"],
  ["cost_basis", "total_shares", "total_shares_dec"],
  ["purchase_records", "total_spent", "total_spent_dec"],
  ["purchase_items", "quantity", "quantity_dec"],
  ["purchase_items", "price_at_purchase", "price_dec"],
  ["purchase_items", "cost", "amount_dec"],
  ["sell_items", "quantity", "quantity_dec"],
  ["sell_items", "price", "price_dec"],
  ["dividends", "amount", "amount_dec"],
  ["child_holdings", "shares", "shares_dec"],
  ["child_holdings", "avg_price", "avg_price_dec"],
  ["child_holdings", "current_price", "current_price_dec"],
  ["portfolio_value_snapshots", "total_value", "total_value_dec"],
  ["portfolio_value_snapshots", "total_cost", "total_cost_dec"],
];
const TABLES = [...new Set(LEGACY.map(([t]) => t))];
/** 0006 up 이 DEFAULT 0 을 지우는 옛 컬럼(계획 §5-1, 실제 스키마와 같다) */
const DEFAULT_TARGETS = [
  "holdings.shares", "holdings.current_price", "cost_basis.total_cost", "cost_basis.total_shares", "purchase_records.total_spent",
  "child_holdings.shares", "child_holdings.avg_price", "child_holdings.current_price",
  "portfolio_value_snapshots.total_value", "portfolio_value_snapshots.total_cost",
];
const updatedAtTables = ["holdings", "cost_basis", "child_holdings", "portfolio_value_snapshots"];

type Client = Awaited<ReturnType<PgTestDb["pool"]["connect"]>>;

let db: PgTestDb;
let client: Client;
let writes: typeof import("@/lib/foreign-write");
let configRoute: typeof import("@/app/api/config/route");
let purchasesRoute: typeof import("@/app/api/purchases/route");
let holdingsRoute: typeof import("@/app/api/holdings/route");
let dividendsRoute: typeof import("@/app/api/dividends/route");
const silent = () => {};

type Definitions = {
  checks: Record<string, string>;
  columns: Record<string, { default: string | null; nullable: string; type: string }>;
};
/** 0005 까지만 적용한 상태의 정의(기준) */
let baseline: Definitions;
/** 시드 직후 8개 표 행 전체 체크섬 */
let seedRows: Record<string, string>;

const CHECKS_SQL = "SELECT conname FROM pg_constraint WHERE contype = 'c' AND conname LIKE '%\\_legacy\\_values\\_present'";

async function q(text: string, values: unknown[] = []) {
  return (await client.query(text, values)).rows as Record<string, unknown>[];
}

async function definitions(): Promise<Definitions> {
  const checks = await q(
    `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
     WHERE contype = 'c' AND conname LIKE '%\\_legacy\\_values\\_present' ORDER BY 1`
  );
  const columns = await q(
    `SELECT table_name || '.' || column_name AS col, column_default, is_nullable, data_type FROM information_schema.columns
     WHERE table_schema = 'public' AND (table_name, column_name) IN (${LEGACY.map(([t, c]) => `('${t}', '${c}')`).join(", ")})
     ORDER BY 1`
  );
  return {
    checks: Object.fromEntries(checks.map((r) => [String(r.conname), String(r.def)])),
    columns: Object.fromEntries(
      columns.map((r) => [String(r.col), { default: r.column_default === null ? null : String(r.column_default), nullable: String(r.is_nullable), type: String(r.data_type) }])
    ),
  };
}

/** 표마다 행 전체(옛·새 값, updated_at 포함)의 체크섬 */
async function rowChecksums(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of TABLES) {
    const [row] = await q(`SELECT COUNT(*)::int AS n, md5(COALESCE(string_agg(x::text, '|' ORDER BY x.id), '')) AS h FROM ${t} x`);
    out[t] = `${row.n}:${row.h}`;
  }
  return out;
}

/** 표마다 새 컬럼(*_dec)만의 체크섬 */
async function decChecksums(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of TABLES) {
    const cols = LEGACY.filter(([table]) => table === t).map(([, , dec]) => dec);
    const [row] = await q(`SELECT md5(COALESCE(string_agg(concat_ws(',', id, ${cols.join(", ")}), '|' ORDER BY id), '')) AS h FROM ${t}`);
    out[t] = String(row.h);
  }
  return out;
}

async function updatedAts(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of updatedAtTables) {
    const [row] = await q(`SELECT COALESCE(string_agg(id || '=' || updated_at::text, ',' ORDER BY id), '') AS v FROM ${t}`);
    out[t] = String(row.v);
  }
  return out;
}

/** 원화 행(스냅샷은 모든 행)에서 옛 ≠ ROUND(새) 인 행 수(부록 A-2 와 같은 기준) */
async function mismatches(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of TABLES) {
    const pairs = LEGACY.filter(([table]) => table === t);
    const cond = pairs
      .map(([, legacy, dec]) => (t === "portfolio_value_snapshots" ? `${legacy} IS DISTINCT FROM ${dec}` : `${legacy} IS DISTINCT FROM ROUND(${dec})`))
      .join(" OR ");
    const where = t === "portfolio_value_snapshots" ? "" : "WHERE currency_code = mc_legacy_currency_code()";
    const [row] = await q(`SELECT COUNT(*) FILTER (WHERE ${cond})::int AS n FROM ${t} ${where}`);
    out[t] = Number(row.n);
  }
  return out;
}
const ZERO = Object.fromEntries(TABLES.map((t) => [t, 0]));

async function foreignLegacyNotNull(): Promise<number> {
  let total = 0;
  for (const t of TABLES.filter((x) => x !== "portfolio_value_snapshots")) {
    const cond = LEGACY.filter(([table]) => table === t).map(([, legacy]) => `${legacy} IS NOT NULL`).join(" OR ");
    const [row] = await q(`SELECT COUNT(*)::int AS n FROM ${t} WHERE currency_code <> mc_legacy_currency_code() AND (${cond})`);
    total += Number(row.n);
  }
  return total;
}

async function lastVersion() {
  return String((await q("SELECT max(version) AS v FROM schema_migrations"))[0].v);
}

/** 0006 이 적용된 상태인지(제약·DEFAULT·NOT NULL 해제) */
async function assertUnmaintained(label: string) {
  const defs = await definitions();
  assert.deepEqual(defs.checks, {}, `${label}: CHECK 0개`);
  for (const col of DEFAULT_TARGETS) assert.equal(defs.columns[col].default, null, `${label}: ${col} DEFAULT 없음`);
  for (const [col, c] of Object.entries(defs.columns)) assert.equal(c.nullable, "YES", `${label}: ${col} NULL 허용`);
  // 타입은 바꾸지 않는다
  for (const [col, c] of Object.entries(defs.columns)) assert.equal(c.type, baseline.columns[col].type, `${label}: ${col} 타입`);
}

/** 실행기 밖에서 SQL 을 트랜잭션 안에서 돌리고 결과와 상관없이 되돌린다(실패 경로·재실행 확인용). */
async function inRolledBackTx<T>(run: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    return await run();
  } finally {
    await client.query("ROLLBACK");
  }
}

async function seed() {
  await q("INSERT INTO users (id, email) VALUES ($1, 'm0006@pension.local')", [U1]);
  await q("INSERT INTO profiles (id, email) VALUES ($1, 'm0006@pension.local')", [U1]);
  await q("INSERT INTO portfolio_accounts (id, user_id, name, display_order) VALUES ($1, $2, '계좌', 0)", [ACC, U1]);
  await q("INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, '첫째', '2020-01-01')", [CHILD, U1]);
  // 앱(PR-1)처럼 원화 행은 옛 = 새, 외화 행은 옛 NULL
  const [k] = await q(
    `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares, current_price, shares_dec, current_price_dec)
     VALUES ($1, $2, 'K0006', 'k', '주식', '국장', 3, 1000, 3, 1000) RETURNING id`,
    [U1, ACC]
  );
  const [k2] = await q(
    `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares, current_price, shares_dec, current_price_dec)
     VALUES ($1, $2, 'K0006B', 'k2', '주식', '국장', 5, 2000, 5, 2000) RETURNING id`,
    [U1, ACC]
  );
  const [u] = await q(
    `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares, current_price, shares_dec, current_price_dec, currency_code)
     VALUES ($1, $2, 'U0006', 'u', '주식', '미장', NULL, NULL, 0.5, 210.25, 'USD') RETURNING id`,
    [U1, ACC]
  );
  await q(
    `INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares, total_cost_dec, total_shares_dec)
     VALUES ($1, $2, $3, 2900, 3, 2900, 3), ($1, $2, $4, 9000, 5, 9000, 5)`,
    [U1, ACC, k.id, k2.id]
  );
  await q(
    `INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares, total_cost_dec, total_shares_dec, currency_code)
     VALUES ($1, $2, $3, NULL, NULL, 100.12, 0.5, 'USD')`,
    [U1, ACC, u.id]
  );
  const [r] = await q(
    "INSERT INTO purchase_records (user_id, account_id, date, total_spent, total_spent_dec) VALUES ($1, $2, '2026-12-01', 2900, 2900) RETURNING id",
    [U1, ACC]
  );
  const [ru] = await q(
    "INSERT INTO purchase_records (user_id, account_id, date, total_spent, total_spent_dec, currency_code) VALUES ($1, $2, '2026-12-01', NULL, 100.12, 'USD') RETURNING id",
    [U1, ACC]
  );
  await q(
    `INSERT INTO purchase_items (record_id, holding_id, code, name, quantity, price_at_purchase, cost, quantity_dec, price_dec, amount_dec)
     VALUES ($1, $2, 'K0006', 'k', 3, 967, 2900, 3, 967, 2900)`,
    [r.id, k.id]
  );
  await q(
    `INSERT INTO purchase_items (record_id, holding_id, code, name, quantity, price_at_purchase, cost, quantity_dec, price_dec, amount_dec, currency_code)
     VALUES ($1, $2, 'U0006', 'u', NULL, NULL, NULL, 0.5, 200.24, 100.12, 'USD')`,
    [ru.id, u.id]
  );
  await q(
    `INSERT INTO sell_items (user_id, account_id, holding_id, code, name, date, quantity, price, quantity_dec, price_dec)
     VALUES ($1, $2, $3, 'K0006', 'k', '2026-12-02', 1, 1100, 1, 1100)`,
    [U1, ACC, k.id]
  );
  await q(
    `INSERT INTO sell_items (user_id, account_id, holding_id, code, name, date, quantity, price, quantity_dec, price_dec, currency_code)
     VALUES ($1, $2, $3, 'U0006', 'u', '2026-12-02', NULL, NULL, 0.1, 211.5, 'USD')`,
    [U1, ACC, u.id]
  );
  await q(
    "INSERT INTO dividends (user_id, account_id, holding_id, date, amount, amount_dec) VALUES ($1, $2, $3, '2026-12-03', 150, 150)",
    [U1, ACC, k.id]
  );
  await q(
    "INSERT INTO dividends (user_id, account_id, holding_id, date, amount, amount_dec, currency_code) VALUES ($1, $2, $3, '2026-12-03', NULL, 0.37, 'USD')",
    [U1, ACC, u.id]
  );
  await q(
    `INSERT INTO child_holdings (child_id, user_id, code, name, shares, avg_price, current_price, shares_dec, avg_price_dec, current_price_dec)
     VALUES ($1, $2, '069500', 'KODEX 200', 11, 40000, 41000, 11, 40000, 41000)`,
    [CHILD, U1]
  );
  await q(
    `INSERT INTO child_holdings (child_id, user_id, code, name, shares, avg_price, current_price, shares_dec, avg_price_dec, current_price_dec, currency_code)
     VALUES ($1, $2, 'AAPL', '애플', NULL, NULL, NULL, 0.75, 180.5, 210.5, 'USD')`,
    [CHILD, U1]
  );
  await q(
    `INSERT INTO portfolio_value_snapshots (user_id, account_id, snapshot_date, total_value, total_cost, total_value_dec, total_cost_dec)
     VALUES ($1, $2, '2026-12-01', 400000, 390000, 400000, 390000), ($1, $2, '2026-12-02', 410000, 390000, 410000, 390000)`,
    [U1, ACC]
  );
}

before(async () => {
  if (!connectionString) return;
  db = await createPgTestDb(connectionString);
  mock.module("@/lib/db", { namedExports: { sql: db.sql } });
  client = await db.pool.connect();
  await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await bootstrapSchema(client, { to: "0005" });
  baseline = await definitions();
  await seed();
  seedRows = await rowChecksums();
  writes = await import("@/lib/foreign-write");
  configRoute = await import("@/app/api/config/route");
  purchasesRoute = await import("@/app/api/purchases/route");
  holdingsRoute = await import("@/app/api/holdings/route");
  dividendsRoute = await import("@/app/api/dividends/route");
});

after(async () => {
  delete process.env[FLAG];
  if (!db) return;
  client.release();
  await db.pool.end();
});

test("기준: 0005 까지만 적용한 상태에 CHECK 7개(0003 식), DEFAULT 0 10개, 스냅샷 옛 컬럼 NOT NULL", { skip }, async () => {
  assert.equal(await lastVersion(), "0005");
  assert.deepEqual(Object.keys(baseline.checks), [
    "child_holdings_legacy_values_present", "cost_basis_legacy_values_present", "dividends_legacy_values_present",
    "holdings_legacy_values_present", "purchase_items_legacy_values_present", "purchase_records_legacy_values_present",
    "sell_items_legacy_values_present",
  ]);
  assert.equal(
    baseline.checks.holdings_legacy_values_present,
    "CHECK (((currency_code IS DISTINCT FROM mc_legacy_currency_code()) OR ((shares IS NOT NULL) AND (current_price IS NOT NULL))))"
  );
  assert.equal(Object.keys(baseline.columns).length, 16);
  const withDefault = Object.entries(baseline.columns).filter(([, c]) => c.default !== null).map(([col, c]) => `${col}=${c.default}`);
  assert.deepEqual(withDefault.sort(), DEFAULT_TARGETS.map((c) => `${c}=0`).sort(), "DEFAULT 0 은 계획 §5-1 의 10개뿐이다");
  const notNull = Object.entries(baseline.columns).filter(([, c]) => c.nullable === "NO").map(([col]) => col);
  assert.deepEqual(notNull.sort(), ["portfolio_value_snapshots.total_cost", "portfolio_value_snapshots.total_value"]);
});

test("up → down → up → down: up 뒤 제약·DEFAULT·NOT NULL 해제, down 뒤 정의가 0005 와 같고, 행은 그대로", { skip }, async () => {
  for (const round of [1, 2]) {
    await migrateUp(client, { to: "0006", log: silent });
    assert.equal(await lastVersion(), "0006", `${round}회차 up 이력`);
    await assertUnmaintained(`${round}회차 up 뒤`);
    assert.deepEqual(await rowChecksums(), seedRows, `${round}회차 up 뒤 행 값(옛·새·updated_at) 그대로`);

    await migrateDown(client, "0006", { log: silent });
    assert.equal(await lastVersion(), "0005", `${round}회차 down 이력`);
    assert.deepEqual(await definitions(), baseline, `${round}회차 down 뒤 pg_get_constraintdef·DEFAULT·NOT NULL = 0005`);
    assert.deepEqual(await rowChecksums(), seedRows, `${round}회차 down 뒤 행 값 그대로(옛 = 새 라 되채울 행 없음)`);
  }
  await migrateUp(client, { to: "0006", log: silent });
  await assertUnmaintained("마지막 up 뒤");
});

test("게이트 G1: 0006 이 적용된 DB 에서 migration0003Ready() = true, 플래그 ON 이면 GET /api/config 의 foreign_writes_enabled = true", { skip }, async () => {
  assert.equal(await lastVersion(), "0006");
  session.userId = U1;
  const config = async () => {
    const response = await configRoute.GET(authRequest("GET", { url: "https://pension.test/api/config" }));
    assert.equal(response.status, 200);
    return (await response.json()) as Record<string, unknown>;
  };
  try {
    assert.equal(await writes.migration0003Ready(), true);
    process.env[FLAG] = "1";
    assert.equal((await config()).foreign_writes_enabled, true, "플래그 ON");
    delete process.env[FLAG];
    assert.equal((await config()).foreign_writes_enabled, false, "플래그 OFF");
  } finally {
    delete process.env[FLAG];
    session.userId = null;
  }
});

test("PR-3b 코드는 0006 이 적용된 DB 에서만 동작한다: 0006 전(실제 0006 down) 스키마에서는 원화 매수·보유 추가·배당이 CHECK 로 실패하고 아무것도 남기지 않는다, 0006 뒤에는 성공하고 옛 컬럼은 NULL", { skip }, async () => {
  // 운영 절차의 근거: PR-3b 는 운영 DB 에 0005·0006 을 적용한 뒤에만 병합한다(그 전에 배포되면 원화 저장이 모두 실패한다).
  const [h] = await q(
    `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares, current_price, shares_dec, current_price_dec)
     VALUES ($1, $2, 'PR3B06', 'pr3b', '주식', '국장', 0, 0, 0, 0) RETURNING id`,
    [U1, ACC]
  );
  const buy = (date: string) =>
    purchasesRoute.POST(
      authRequest("POST", { url: "https://pension.test/api/purchases", body: { date, items: [{ holdingId: h.id, quantity: 2, price: 1500, cost: 3000 }] } })
    );
  const addHolding = () =>
    holdingsRoute.POST(
      authRequest("POST", { url: "https://pension.test/api/holdings", body: { code: "PR3B07", name: "pr3b 추가", category: "주식", shares: 3, avg_price: 1000, current_price: 1100 } })
    );
  const addDividend = () =>
    dividendsRoute.POST(authRequest("POST", { url: "https://pension.test/api/dividends", body: { holdingId: h.id, amount: 500, date: "2026-12-05" } }));
  const footprint = async () =>
    (await q(
      `SELECT (SELECT COUNT(*)::int FROM purchase_items WHERE holding_id = $1) AS items,
              (SELECT COUNT(*)::int FROM purchase_records WHERE user_id = $2 AND id NOT IN (SELECT record_id FROM purchase_items)) AS empty_records,
              (SELECT COUNT(*)::int FROM cost_basis WHERE holding_id = $1) AS cost_rows,
              (SELECT shares_dec::text FROM holdings WHERE id = $1) AS shares_dec,
              (SELECT COUNT(*)::int FROM holdings WHERE user_id = $2 AND code = 'PR3B07') AS added,
              (SELECT COUNT(*)::int FROM dividends WHERE holding_id = $1) AS dividends`,
      [h.id, U1]
    ))[0];
  const nothing = { items: 0, empty_records: 0, cost_rows: 0, shares_dec: "0.00000000", added: 0, dividends: 0 };
  session.userId = U1;
  try {
    await migrateDown(client, "0006", { log: silent });
    try {
      assert.equal((await q(CHECKS_SQL)).length, 7, "0006 전: 0003 CHECK 7개");
      // 라우트가 500 을 돌려주거나(매수·배당) 오류를 그대로 던진다(보유 추가 — Next 가 500 으로 바꾼다). 둘 다 0003 CHECK 위반이어야 한다.
      const failure = async (run: () => Promise<Response>) => {
        try {
          const response = await run();
          return { status: response.status, text: await response.text() };
        } catch (error) {
          return { status: 500, text: `${(error as Error).message} ${(error as { constraint?: string }).constraint ?? ""}` };
        }
      };
      for (const [label, run] of [["매수", () => buy("2026-12-04")], ["보유 추가", addHolding], ["배당", addDividend]] as const) {
        const { status, text } = await failure(run);
        assert.equal(status, 500, `0006 전 ${label}는 실패: ${text}`);
        assert.match(text, /legacy_values_present/, `${label}: 0003 CHECK 위반`);
      }
      assert.deepEqual(await footprint(), nothing, "실패한 쓰기는 아무것도 남기지 않는다(트랜잭션 전체가 되돌려진다)");
    } finally {
      await migrateUp(client, { to: "0006", log: silent });
    }
    assert.equal((await buy("2026-12-04")).status, 201, "0006 뒤 매수 성공");
    assert.equal((await addHolding()).status, 201, "0006 뒤 보유 추가 성공");
    assert.equal((await addDividend()).status, 201, "0006 뒤 배당 성공");
    const cb = (await q("SELECT total_cost, total_shares, total_cost_dec::text, total_shares_dec::text FROM cost_basis WHERE holding_id = $1", [h.id]))[0];
    assert.deepEqual(cb, { total_cost: null, total_shares: null, total_cost_dec: "3000.0000", total_shares_dec: "2.00000000" }, "새 값만 쓰고 옛 컬럼은 NULL");
    const hold = (await q("SELECT shares, shares_dec::text FROM holdings WHERE id = $1", [h.id]))[0];
    assert.deepEqual(hold, { shares: 0, shares_dec: "2.00000000" }, "기존 행의 옛 값(0)은 다시 맞추지 않는다");
  } finally {
    session.userId = null;
    await q("DELETE FROM purchase_records WHERE id IN (SELECT record_id FROM purchase_items WHERE holding_id IN (SELECT id FROM holdings WHERE user_id = $1 AND code IN ('PR3B06', 'PR3B07')))", [U1]);
    await q("DELETE FROM holdings WHERE user_id = $1 AND code IN ('PR3B06', 'PR3B07')", [U1]);
  }
});

test("0006 뒤 원화 행 옛 컬럼 NULL·DEFAULT 없음, down 은 옛 = ROUND(새)로 되채우고 updated_at·같은 행·외화 행을 건드리지 않는다", { skip }, async () => {
  assert.equal(await lastVersion(), "0006");
  const decBefore = await decChecksums();
  // 0006 뒤에는 CHECK 가 없어 원화 행에 옛 값 NULL 이 들어간다. 옛 컬럼을 빼고 넣으면 DEFAULT 0 이 아니라 NULL 이다.
  const [h] = await q(
    `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares_dec, current_price_dec)
     VALUES ($1, $2, 'K0006N', 'kn', '주식', '국장', 7, 1500) RETURNING id, shares, current_price`,
    [U1, ACC]
  );
  assert.deepEqual([h.shares, h.current_price], [null, null], "DEFAULT 없음 → NULL");
  const [s] = await q(
    `INSERT INTO portfolio_value_snapshots (user_id, account_id, snapshot_date, total_value_dec, total_cost_dec)
     VALUES ($1, $2, '2026-12-03', 420000, 395000) RETURNING total_value, total_cost`,
    [U1, ACC]
  );
  assert.deepEqual([s.total_value, s.total_cost], [null, null], "스냅샷 옛 컬럼 NOT NULL·DEFAULT 없음 → NULL");
  // 원화 행 옛 값을 틀린 값·NULL 로 만든다(K0006B 는 그대로 둔다 — 값이 같은 행은 건드리지 않는지 본다)
  await q("UPDATE holdings SET shares = NULL, current_price = 1 WHERE code = 'K0006'");
  await q("UPDATE cost_basis SET total_cost = total_cost * 7 + 13, total_shares = NULL WHERE holding_id = (SELECT id FROM holdings WHERE code = 'K0006')");
  await q("UPDATE purchase_records SET total_spent = NULL WHERE currency_code = mc_legacy_currency_code()");
  await q("UPDATE purchase_items SET quantity = NULL, price_at_purchase = 1, cost = NULL WHERE currency_code = mc_legacy_currency_code()");
  await q("UPDATE sell_items SET quantity = 99, price = NULL WHERE currency_code = mc_legacy_currency_code()");
  await q("UPDATE dividends SET amount = NULL WHERE currency_code = mc_legacy_currency_code()");
  await q("UPDATE child_holdings SET shares = NULL, avg_price = 0, current_price = NULL WHERE currency_code = mc_legacy_currency_code()");
  await q("UPDATE portfolio_value_snapshots SET total_value = NULL, total_cost = 1 WHERE snapshot_date = '2026-12-01'");
  // 수치는 같고 표기만 다른 스냅샷(410000.0000) — 건너뛰기 조건은 수치 비교라 이 행은 건드리지 않는다
  await q("UPDATE portfolio_value_snapshots SET total_value = total_value_dec WHERE snapshot_date = '2026-12-02'");
  assert.equal(String((await q("SELECT total_value::text AS v FROM portfolio_value_snapshots WHERE snapshot_date = '2026-12-02'"))[0].v), "410000.0000");
  const dirty = await mismatches();
  assert.deepEqual(dirty, {
    holdings: 2, cost_basis: 1, purchase_records: 1, purchase_items: 1, sell_items: 1, dividends: 1, child_holdings: 1,
    portfolio_value_snapshots: 2,
  }, "오염 확인");
  const stamps = await updatedAts();
  const untouched = String((await q("SELECT xmin::text AS x FROM holdings WHERE code = 'K0006B'"))[0].x);
  const untouchedSnapshot = String((await q("SELECT xmin::text AS x FROM portfolio_value_snapshots WHERE snapshot_date = '2026-12-02'"))[0].x);

  await migrateDown(client, "0006", { log: silent });

  assert.equal(await lastVersion(), "0005");
  assert.deepEqual(await mismatches(), ZERO, "원화 행 옛 = ROUND(새), 스냅샷 옛 = 새");
  assert.equal(await foreignLegacyNotNull(), 0, "외화 행 옛 값은 NULL 그대로");
  assert.deepEqual(await updatedAts(), stamps, "updated_at 은 바뀌지 않는다");
  assert.equal(String((await q("SELECT xmin::text AS x FROM holdings WHERE code = 'K0006B'"))[0].x), untouched, "값이 같은 행은 갱신하지 않는다");
  // 스냅샷 옛 값 표기: 되채운 행은 PR-1 앱(portfolio-returns.ts 의 dual(x).legacy — 0자리 반올림, 지금 krwInput(x).num 과 같은 값)이 쓰던 표기와 같다
  const snapshots = await q(
    "SELECT snapshot_date::text AS d, total_value::text AS tv, total_cost::text AS tc, total_value_dec::text AS tvd, total_cost_dec::text AS tcd FROM portfolio_value_snapshots ORDER BY 1"
  );
  for (const r of snapshots.filter((x) => x.d !== "2026-12-02")) {
    assert.deepEqual([r.tv, r.tc], [String(krwInput(String(r.tvd)).num), String(krwInput(String(r.tcd)).num)], `${r.d} 스냅샷 옛 값 0자리 표기`);
  }
  assert.deepEqual(snapshots.map((r) => [r.d, r.tv, r.tc]), [
    ["2026-12-01", "400000", "390000"], ["2026-12-02", "410000.0000", "390000"], ["2026-12-03", "420000", "395000"],
  ]);
  assert.equal(
    String((await q("SELECT xmin::text AS x FROM portfolio_value_snapshots WHERE snapshot_date = '2026-12-02'"))[0].x),
    untouchedSnapshot,
    "수치가 같은 스냅샷(410000.0000 = 410000)은 건드리지 않는다"
  );
  const decAfter = await decChecksums();
  for (const t of TABLES) {
    if (t === "holdings" || t === "portfolio_value_snapshots") continue; // 새 행을 넣은 표
    assert.equal(decAfter[t], decBefore[t], `${t} *_dec 그대로`);
  }
  assert.deepEqual(
    (await q("SELECT shares, current_price FROM holdings WHERE code = 'K0006N'"))[0],
    { shares: 7, current_price: 1500 },
    "0006 뒤 옛 값 없이 넣은 원화 행도 채운다"
  );
  // 되살린 트리거는 다시 켜져 있다(updated_at 이 실제로 갱신된다)
  const triggers = await q(
    "SELECT tgname, tgenabled FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'trg\\_%\\_updated\\_at' AND tgrelid::regclass::text IN ('holdings', 'cost_basis', 'child_holdings') ORDER BY 1"
  );
  assert.deepEqual(triggers.map((r) => `${r.tgname}:${r.tgenabled}`), [
    "trg_child_holdings_updated_at:O", "trg_cost_basis_updated_at:O", "trg_holdings_updated_at:O",
  ]);
  // down 뒤에는 CHECK 가 다시 원화 행 옛 NULL 을 거절한다(0003 동작), 외화 행 NULL 은 허용
  await inRolledBackTx(async () => {
    await assert.rejects(
      client.query(
        "INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares, current_price, shares_dec, current_price_dec) VALUES ($1, $2, 'X1', 'x', '주식', '기타', NULL, 0, 0, 0)",
        [U1, ACC]
      ),
      (error: { code?: string; constraint?: string }) => error.code === "23514" && error.constraint === "holdings_legacy_values_present"
    );
  });
  await q(
    "INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares, current_price, shares_dec, current_price_dec, currency_code) VALUES ($1, $2, 'X2', 'x', '주식', '기타', NULL, NULL, 0, 0, 'USD')",
    [U1, ACC]
  );
  await q("DELETE FROM holdings WHERE code IN ('X2', 'K0006N')");
  await q("DELETE FROM portfolio_value_snapshots WHERE snapshot_date = '2026-12-03'");
  await q("UPDATE portfolio_value_snapshots SET total_value = 410000 WHERE snapshot_date = '2026-12-02'");
  await migrateUp(client, { to: "0006", log: silent });
});

test("down 은 트리거 실행 모드를 보존한다 — 켜진 트리거(O·R·A)는 되채우는 동안 끄고 원래 모드로 켜며, 꺼져 있던(D) 트리거는 그대로 둔다", { skip }, async () => {
  assert.equal(await lastVersion(), "0006");
  // 실행되면 down 을 실패시키는 트리거 — 되채우는 동안 꺼져 있지 않으면(ALWAYS 는 일반 세션에서도 실행된다) down 이 멈춘다
  await q(`CREATE FUNCTION m0006_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'm0006 트리거 실행: %', TG_NAME; END $$`);
  const created = [
    ["holdings", "trg_m0006_replica", "REPLICA"],
    ["holdings", "trg_m0006_always", "ALWAYS"],
    ["dividends", "trg_m0006_always_div", "ALWAYS"],
    ["holdings", "trg_m0006_off", null],
  ] as const;
  try {
    for (const [table, name, mode] of created) {
      await q(`CREATE TRIGGER ${name} BEFORE UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION m0006_fail()`);
      await q(mode ? `ALTER TABLE ${table} ENABLE ${mode} TRIGGER ${name}` : `ALTER TABLE ${table} DISABLE TRIGGER ${name}`);
    }
    const modes = async () =>
      Object.fromEntries(
        (await q(
          `SELECT tgname, tgenabled::text AS m FROM pg_trigger WHERE NOT tgisinternal
             AND (tgname LIKE 'trg\\_m0006\\_%' OR tgname LIKE 'trg\\_%\\_updated\\_at') AND tgrelid::regclass::text <> 'instruments' ORDER BY 1`
        )).map((r) => [String(r.tgname), String(r.m)])
      );
    const before = await modes();
    assert.deepEqual(before, {
      trg_child_holdings_updated_at: "O", trg_cost_basis_updated_at: "O", trg_holdings_updated_at: "O",
      trg_m0006_always: "A", trg_m0006_always_div: "A", trg_m0006_off: "D", trg_m0006_replica: "R",
    });
    // 되채울 행을 만든다(트리거를 끈 채 — ALWAYS 트리거가 UPDATE 를 막으므로)
    await q("ALTER TABLE holdings DISABLE TRIGGER USER");
    await q("ALTER TABLE dividends DISABLE TRIGGER USER");
    await q("UPDATE holdings SET shares = NULL WHERE code = 'K0006'");
    await q("UPDATE dividends SET amount = NULL WHERE currency_code = mc_legacy_currency_code()");
    // 원래 모드로 되돌린다
    for (const [table, name, mode] of created) {
      await q(mode ? `ALTER TABLE ${table} ENABLE ${mode} TRIGGER ${name}` : `ALTER TABLE ${table} DISABLE TRIGGER ${name}`);
    }
    await q("ALTER TABLE holdings ENABLE TRIGGER trg_holdings_updated_at");
    assert.deepEqual(await modes(), before, "준비 뒤 모드 그대로");
    assert.equal((await mismatches()).holdings, 1);

    await migrateDown(client, "0006", { log: silent });
    assert.deepEqual(await mismatches(), ZERO, "되채움(트리거가 실행됐다면 down 이 멈췄다)");
    assert.deepEqual(await modes(), before, "down 뒤 모드 그대로: O·R·A 는 원래 모드, D 는 꺼진 채");
  } finally {
    for (const [table, name] of created) await q(`DROP TRIGGER IF EXISTS ${name} ON ${table}`);
    await q("DROP FUNCTION IF EXISTS m0006_fail()");
  }
  if ((await lastVersion()) === "0005") await migrateUp(client, { to: "0006", log: silent });
  assert.equal(await lastVersion(), "0006");
});

test("down 사전 검사: 원인을 하나씩 — 원화 *_dec 소수(A-3), 스냅샷 소수(A-3), 원화 int4 초과(A-4), 스냅샷 2^53 초과(A-4)면 멈추고 이력·스키마·행을 바꾸지 않는다", { skip }, async () => {
  assert.equal(await lastVersion(), "0006");
  const expectUnchanged = async (label: string, rows: Record<string, string>) => {
    assert.equal(await lastVersion(), "0006", `${label}: 이력 그대로`);
    await assertUnmaintained(`${label}: 스키마 그대로`);
    assert.deepEqual(await rowChecksums(), rows, `${label}: 행 그대로`);
  };
  // [이름, 오염 SQL, 되돌림 SQL, 기대 메시지] — 사례마다 다른 값은 모두 정상이다(앞 사례를 되돌린 뒤 다음 사례)
  const cases: [string, string, string, RegExp][] = [
    [
      "A-3 원화 행 소수(외화 행 소수는 세지 않는다 — 시드의 USD 행은 모두 소수다)",
      "UPDATE holdings SET shares_dec = 3.5 WHERE code = 'K0006'",
      "UPDATE holdings SET shares_dec = 3 WHERE code = 'K0006'",
      /0006 down 을 멈춤: 옛 INTEGER 로 옮길 수 없는 원화 값 — 소수\(A-3\) 1행 \(holdings 1행\), 범위 밖\(A-4\) 0행$/,
    ],
    [
      "A-3 스냅샷만 소수",
      "UPDATE portfolio_value_snapshots SET total_cost_dec = 390000.5 WHERE snapshot_date = '2026-12-02'",
      "UPDATE portfolio_value_snapshots SET total_cost_dec = 390000 WHERE snapshot_date = '2026-12-02'",
      /0006 down 을 멈춤: 옛 INTEGER 로 옮길 수 없는 원화 값 — 소수\(A-3\) 1행 \(snapshots 1행\), 범위 밖\(A-4\) 0행$/,
    ],
    [
      "A-4 원화 행 int4 초과(정수지만 옛 INTEGER 에 담을 수 없다)",
      "UPDATE dividends SET amount_dec = 3000000000 WHERE currency_code = mc_legacy_currency_code()",
      "UPDATE dividends SET amount_dec = 150 WHERE currency_code = mc_legacy_currency_code()",
      /0006 down 을 멈춤: 옛 INTEGER 로 옮길 수 없는 원화 값 — 소수\(A-3\) 0행, 범위 밖\(A-4\) 1행 \(dividends 1행\)$/,
    ],
    [
      "A-4 스냅샷만 2^53 초과",
      "UPDATE portfolio_value_snapshots SET total_value_dec = 9007199254740992 WHERE snapshot_date = '2026-12-02'",
      "UPDATE portfolio_value_snapshots SET total_value_dec = 410000 WHERE snapshot_date = '2026-12-02'",
      /0006 down 을 멈춤: 옛 INTEGER 로 옮길 수 없는 원화 값 — 소수\(A-3\) 0행, 범위 밖\(A-4\) 1행 \(snapshots_over_2\^53 1행\)$/,
    ],
  ];
  for (const [label, dirty, restore, message] of cases) {
    await q(dirty);
    try {
      const rows = await rowChecksums();
      await assert.rejects(migrateDown(client, "0006", { log: silent }), (error: Error) => {
        assert.match(error.message, message, label);
        return true;
      });
      await expectUnchanged(label, rows);
      // 힌트(실행기 메시지에는 빠진다)는 본문을 직접 돌려 확인한다
      await inRolledBackTx(async () => {
        await assert.rejects(client.query(DOWN), (error: Error & { hint?: string }) => {
          assert.match(String(error.hint), /0006 상태\(PR-1 이후 코드\)에 머무릅니다\(계획 D14\)/, label);
          return true;
        });
      });
    } finally {
      await q(restore);
    }
  }
  assert.deepEqual(await mismatches(), ZERO, "되돌린 뒤 원화 옛 = ROUND(새)");

  // 스냅샷은 int4 를 넘어도(2^53 이하) 멈추지 않는다 — 옛 컬럼이 NUMERIC 이다. 0자리 표기로 되채운다.
  await q("UPDATE portfolio_value_snapshots SET total_value_dec = 3000000000 WHERE snapshot_date = '2026-12-02'");
  try {
    await migrateDown(client, "0006", { log: silent });
    assert.deepEqual(await definitions(), baseline);
    assert.deepEqual(await mismatches(), ZERO);
    const [snap] = await q("SELECT total_value::text AS v FROM portfolio_value_snapshots WHERE snapshot_date = '2026-12-02'");
    assert.equal(snap.v, String(krwInput("3000000000").num), "앱과 같은 0자리 표기(3000000000)");
    await migrateUp(client, { to: "0006", log: silent });
  } finally {
    await q("UPDATE portfolio_value_snapshots SET total_value_dec = 410000, total_value = 410000 WHERE snapshot_date = '2026-12-02'");
  }
  assert.equal(await lastVersion(), "0006");
});

test("down 사전 검사: 옛 컬럼이 없으면(0007 흉내) 멈춘다", { skip }, async () => {
  await inRolledBackTx(async () => {
    await client.query("ALTER TABLE portfolio_value_snapshots DROP COLUMN total_cost");
    await client.query("ALTER TABLE child_holdings DROP COLUMN avg_price");
    await assert.rejects(client.query(DOWN), (error: Error & { hint?: string }) => {
      assert.match(error.message, /^0006 down 을 멈춤: 옛 컬럼 child_holdings\.avg_price 없음; 옛 컬럼 portfolio_value_snapshots\.total_cost 없음$/);
      assert.match(String(error.hint), /0007 을 먼저 되돌려/);
      return true;
    });
  });
  await assertUnmaintained("되돌린 트랜잭션은 남지 않는다");
});

test("up 사전 검사: 동기화 트리거·함수가 남아 있으면(실제 0005 down 뒤) 멈추고, 옛 컬럼이 없어도(0007 흉내) 멈춘다", { skip }, async () => {
  await migrateDown(client, "0006", { log: silent });
  await migrateDown(client, "0005", { log: silent });
  try {
    await inRolledBackTx(async () => {
      await assert.rejects(client.query(UP), (error: Error & { hint?: string }) => {
        assert.match(error.message, /^0006 사전 검사 실패: 동기화 트리거 trg_mc_sync_\* 8개 남음\(0005 필요\); 동기화 함수 mc_sync_\*_legacy 8개 남음\(0005 필요\)$/);
        assert.match(String(error.hint), /0005\(동기화 트리거 삭제\)가 적용되고/);
        return true;
      });
    });
    // 멈춘 본문은 아무것도 남기지 않는다 — 0005 down 뒤 상태(이력 0004, 정의 = 기준) 그대로
    assert.equal(await lastVersion(), "0004");
    assert.deepEqual(await definitions(), baseline);
  } finally {
    await migrateUp(client, { to: "0006", log: silent });
  }
  assert.equal(await lastVersion(), "0006");
  // 트리거 검사는 public 의 대상 8개 표만 본다 — 다른 스키마에 같은 이름의 트리거가 남아 있어도 막지 않는다
  await inRolledBackTx(async () => {
    await client.query("CREATE SCHEMA m0006_archive");
    await client.query("CREATE TABLE m0006_archive.holdings (id int)");
    await client.query("CREATE FUNCTION m0006_archive.noop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$");
    await client.query("CREATE TRIGGER trg_mc_sync_holdings BEFORE UPDATE ON m0006_archive.holdings FOR EACH ROW EXECUTE FUNCTION m0006_archive.noop()");
    await client.query(UP);
    await assertUnmaintained("다른 스키마의 trg_mc_sync_* 는 무시");
  });
  await inRolledBackTx(async () => {
    await client.query("ALTER TABLE sell_items DROP COLUMN price");
    await assert.rejects(client.query(UP), /0006 사전 검사 실패: 옛 컬럼 sell_items\.price 없음/);
  });
});

test("up·down 본문은 여러 번 실행해도 안전하다", { skip }, async () => {
  assert.equal(await lastVersion(), "0006");
  const rows = await rowChecksums();
  await inRolledBackTx(async () => {
    await client.query(UP);
    await client.query(UP);
    await assertUnmaintained("UP 두 번");
    await client.query(DOWN);
    await client.query(DOWN);
    assert.deepEqual(await definitions(), baseline, "DOWN 두 번");
    await client.query(UP);
    await assertUnmaintained("다시 UP");
  });
  await assertUnmaintained("되돌린 트랜잭션은 남지 않는다");
  assert.deepEqual(await rowChecksums(), rows, "행 그대로");
});

test("down 은 트랜잭션 안에서 statement_timeout 30s, lock_timeout 이 0(직접 실행)이면 3s 를 걸고, 끝나면 풀린다", { skip }, async () => {
  const setting = async (name: string) => String((await q(`SELECT current_setting('${name}') AS v`))[0].v);
  const before = { statement: await setting("statement_timeout"), lock: await setting("lock_timeout") };
  assert.equal(before.statement, "0", "기준: 세션 기본값은 제한 없음");
  await inRolledBackTx(async () => {
    await client.query("SET LOCAL lock_timeout = 0");
    await client.query(DOWN);
    assert.equal(await setting("statement_timeout"), "30s");
    assert.equal(await setting("lock_timeout"), "3s");
  });
  await inRolledBackTx(async () => {
    await client.query("SET LOCAL lock_timeout = '500ms'");
    await client.query(DOWN);
    assert.equal(await setting("statement_timeout"), "30s");
    assert.equal(await setting("lock_timeout"), "500ms");
  });
  assert.deepEqual({ statement: await setting("statement_timeout"), lock: await setting("lock_timeout") }, before, "SET LOCAL 이라 트랜잭션이 끝나면 풀린다");
  await assertUnmaintained("되돌린 트랜잭션은 남지 않는다");
});
