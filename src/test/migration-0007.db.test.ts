// 마이그레이션 0007(옛 금액·수량 컬럼 16개 삭제) 통합 테스트 — 실제 Postgres 에 base.sql + 실행기로 0004 까지 적용해 "0004 정의"를,
// 0006 까지 올려 "0006 정의"를 잡은 뒤 실행기(scripts/migrate.mjs)로 0007 을 오간다.
//   - up 뒤: 옛 컬럼 16개 없음, *_dec·행 수 그대로. up·down 본문은 여러 번 실행해도 안전하다. up 은 원화 옛 ≠ ROUND(새) 를 NOTICE 로 남긴다
//   - down 뒤: 옛 컬럼 16개의 타입(INTEGER 14·NUMERIC 2)·NULL 허용·DEFAULT 없음이 0006 정의와 같다(두 번 왕복해도). 값은 모두 NULL
//   - up 사전 검사 실패 경로 — 원인을 하나씩 따로 넣고, 멈추면 이력·스키마·행이 그대로이고 메시지에는 그 원인 하나만 있다:
//     동기화 트리거 남음(다른 스키마의 같은 이름은 무시), 동기화 함수 남음, 0003 CHECK 남음, 옛 컬럼에 기대는 인덱스·뷰,
//     옛 값이 남은 외화 행(D15 — 사람이 NULL 로 정리한 뒤 다시 실행하면 지나간다)
//   - up 사전 검사: 저장소가 모르는 트리거(함수 본문의 옛 컬럼 참조는 pg_depend 에 안 잡힌다)가 있으면 멈추고, 아는 updated_at 트리거는 통과
//   - down 사전 검사: 같은 이름의 컬럼이 다른 타입으로 있으면 멈춘다
//   - public 한정: search_path 앞쪽 스키마에 같은 이름의 표가 있어도 up·down 은 public 표만 보고 바꾼다
//   - 잠금: up·down 은 사전 검사 전에 대상 8개 표를 ACCESS EXCLUSIVE NOWAIT 로 잠근다 — 앱 쓰기 트랜잭션(매수: purchase_records →
//     purchase_items → holdings → cost_basis)이 표를 쥐고 있으면 기다리지 않고 바로 종료 코드 3, 아무것도 바뀌지 않고, 앱 트랜잭션은
//     막힘 없이 끝난다(교착 없음). 잠금은 사전 검사 전에 있고 커밋까지 다른 연결의 쓰기·DDL 을 막는다
//   - 기준 함수 public.update_updated_at() 가 없으면 아는 이름의 트리거도 모르는 트리거로 본다(NULL 비교로 빠지지 않는다)
//   - public 한정: search_path 앞쪽 스키마의 같은 이름 mc_legacy_currency_code() 를 쓰지 않는다
//   - public 한정: 실행기 이력도 public.schema_migrations 에만 남는다(앞쪽 스키마에 이력 표를 만들지 않고, public 전체 이력·체크섬이 맞다)
//     앞쪽 스키마에 같은 이름의 빈 이력 표가 이미 있어도 실행기는 public 이력만 읽고·쓰고·지운다(앞쪽 표는 0행 그대로)
//   - 오염 뒤 되돌리기(계획 §5-3 을 DB 안에서): 0007 적용 → 이 PR 코드(API 라우트·스냅샷)로 값을 바꾸는 쓰기 → 0007 down → 0006 down →
//     0005 down 뒤 원화 옛 = ROUND(새) 불일치 0, 외화 옛 값 NULL, 스냅샷 옛 값은 0자리 표기, CHECK 7·트리거 8·함수 8, 옛 컬럼
//     DEFAULT·NOT NULL·타입·CHECK 식이 0004 정의와 같고(물리적 컬럼 순서만 다르다), down 동안 updated_at 이 바뀌지 않는다
// TEST_DATABASE_URL 이 없으면 전체를 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after, before, mock } from "node:test";

import { bootstrapSchema } from "../../scripts/schema/bootstrap.mjs";
import { migrateDown, migrateUp as migrateUpUntyped } from "../../scripts/migrate.mjs";
import { authRequest } from "@/test/api-helpers";
import { LEGACY_AMOUNT_COLUMNS, createPgTestDb, legacyColumnState, type PgTestDb } from "@/test/pg-sql";

// migrate.mjs 는 JSDoc 이 없어 기본값 null 에서 to 의 타입을 null 로 추론한다 — 여기서만 타입을 넓힌다.
const migrateUp = migrateUpUntyped as (
  client: unknown,
  options?: { to?: string | null; lockTimeout?: string; log?: (message: string) => void }
) => Promise<void>;

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString ? false : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const UP = readFileSync("scripts/migrations/0007_drop_legacy_amount_columns.up.sql", "utf8");
const DOWN = readFileSync("scripts/migrations/0007_drop_legacy_amount_columns.down.sql", "utf8");

const U1 = "a7a7a7a7-0000-4000-8000-000000000001";
const ACC = "a7a7a7a7-0000-4000-8000-0000000000a1";
const CHILD = "a7a7a7a7-0000-4000-8000-0000000000c1";
const URL_BASE = "https://pension.test/api";
const silent = () => {};

const session = { userId: null as string | null };
mock.module("@/lib/session", {
  namedExports: {
    getSession: async () => (session.userId ? { userId: session.userId } : null),
    getBearerSession: async () => null,
    getRequestSession: async () => (session.userId ? { userId: session.userId, source: "cookie" as const } : null),
  },
});

/** [표, 옛 컬럼, 짝 새 컬럼] */
const PAIRS: Record<string, string> = {
  "holdings.shares": "shares_dec", "holdings.current_price": "current_price_dec",
  "cost_basis.total_cost": "total_cost_dec", "cost_basis.total_shares": "total_shares_dec",
  "purchase_records.total_spent": "total_spent_dec",
  "purchase_items.quantity": "quantity_dec", "purchase_items.price_at_purchase": "price_dec", "purchase_items.cost": "amount_dec",
  "sell_items.quantity": "quantity_dec", "sell_items.price": "price_dec",
  "dividends.amount": "amount_dec",
  "child_holdings.shares": "shares_dec", "child_holdings.avg_price": "avg_price_dec", "child_holdings.current_price": "current_price_dec",
  "portfolio_value_snapshots.total_value": "total_value_dec", "portfolio_value_snapshots.total_cost": "total_cost_dec",
};
const TABLES = [...new Set(LEGACY_AMOUNT_COLUMNS.map(([t]) => t))];
const UPDATED_AT_TABLES = ["holdings", "cost_basis", "child_holdings", "portfolio_value_snapshots"];
const CHECKS_SQL = "SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE contype = 'c' AND conname LIKE '%\\_legacy\\_values\\_present' ORDER BY 1";

type Client = Awaited<ReturnType<PgTestDb["pool"]["connect"]>>;

let db: PgTestDb;
let client: Client;
let holdingsRoute: typeof import("@/app/api/holdings/route");
let purchasesRoute: typeof import("@/app/api/purchases/route");
let tradesRoute: typeof import("@/app/api/trades/route");
let dividendsRoute: typeof import("@/app/api/dividends/route");
let childHoldingsRoute: typeof import("@/app/api/children/[id]/holdings/route");
let returns: typeof import("@/lib/portfolio-returns");

type Definitions = {
  columns: Record<string, { type: string; nullable: string; default: string | null }>;
  checks: Record<string, string>;
  triggers: string[];
  functions: Record<string, string>;
};
/** 0004 까지만 적용한 상태(옛 컬럼 NOT NULL·DEFAULT 0·CHECK 7·동기화 트리거 8) */
let def0004: Definitions;
/** 0006 까지 적용한 상태(옛 컬럼 NULL 허용·DEFAULT 없음·CHECK 0·트리거 0) */
let def0006: Definitions;

async function q(text: string, values: unknown[] = []) {
  return (await client.query(text, values)).rows as Record<string, unknown>[];
}
async function one(text: string, values: unknown[] = []) {
  return (await q(text, values))[0];
}

async function definitions(): Promise<Definitions> {
  const columns = await q(
    `SELECT table_name || '.' || column_name AS col, data_type, is_nullable, column_default FROM information_schema.columns
     WHERE table_schema = 'public' AND (table_name, column_name) IN (${LEGACY_AMOUNT_COLUMNS.map(([t, c]) => `('${t}', '${c}')`).join(", ")})
     ORDER BY 1`
  );
  const checks = await q(CHECKS_SQL);
  const triggers = await q(
    `SELECT c.relname || '.' || t.tgname || ':' || t.tgenabled::text AS t FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE NOT t.tgisinternal AND t.tgname LIKE 'trg\\_mc\\_sync\\_%' ORDER BY 1`
  );
  const functions = await q(
    `SELECT p.proname, pg_get_functiondef(p.oid) AS def FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
     WHERE ns.nspname = 'public' AND p.proname LIKE 'mc\\_sync\\_%\\_legacy' ORDER BY 1`
  );
  return {
    columns: Object.fromEntries(
      columns.map((r) => [String(r.col), { type: String(r.data_type), nullable: String(r.is_nullable), default: r.column_default === null ? null : String(r.column_default) }])
    ),
    checks: Object.fromEntries(checks.map((r) => [String(r.conname), String(r.def)])),
    triggers: triggers.map((r) => String(r.t)),
    functions: Object.fromEntries(functions.map((r) => [String(r.proname), String(r.def)])),
  };
}

// 이력은 늘 public.schema_migrations 를 읽는다(search_path 를 바꾼 연결에서도 앞쪽 스키마의 같은 이름 표를 읽지 않게).
async function lastVersion() {
  return String((await one("SELECT max(version) AS v FROM public.schema_migrations")).v);
}

/** public 이력 전체(버전·이름·up/down 체크섬, 적용 시각은 뺀다) */
async function publicHistory() {
  return (await q("SELECT version, name, checksum, down_checksum FROM public.schema_migrations ORDER BY version")).map((r) => ({ ...r }));
}

/** 이 연결(client)이 쥔 대상 8개 public 표의 잠금 수 — relation::regclass::text 는 search_path 에 보이는 표를 스키마 없이 찍으므로 카탈로그로 거른다 */
async function heldTargetLocks(mode?: string) {
  const row = await one(
    `SELECT COUNT(*)::int AS n FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
     WHERE l.pid = pg_backend_pid() AND l.locktype = 'relation' AND c.relnamespace = 'public'::regnamespace
       AND c.relname = ANY($1::text[]) AND ($2::text IS NULL OR l.mode = $2)`,
    [TABLES, mode ?? null]
  );
  return Number(row.n);
}

/** 표마다 *_dec 와 행 수의 체크섬(옛 컬럼과 상관없이 같아야 한다) */
async function decChecksums(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of TABLES) {
    const decs = Object.entries(PAIRS).filter(([k]) => k.startsWith(`${t}.`)).map(([, d]) => d);
    const [row] = await q(`SELECT COUNT(*)::int AS n, md5(COALESCE(string_agg(concat_ws(',', id, currency_code, ${decs.join(", ")}), '|' ORDER BY id), '')) AS h FROM ${t}`);
    out[t] = `${row.n}:${row.h}`;
  }
  return out;
}

async function updatedAts(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of UPDATED_AT_TABLES) {
    const [row] = await q(`SELECT COALESCE(string_agg(id || '=' || updated_at::text, ',' ORDER BY id), '') AS v FROM ${t}`);
    out[t] = String(row.v);
  }
  return out;
}

/** 원화 행(스냅샷은 모든 행)에서 옛 ≠ ROUND(새) 인 행 수(부록 A-2) */
async function mismatches(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of TABLES) {
    const cond = LEGACY_AMOUNT_COLUMNS.filter(([table]) => table === t)
      .map(([, c]) => `${c} IS DISTINCT FROM ROUND(${PAIRS[`${t}.${c}`]})`)
      .join(" OR ");
    const where = t === "portfolio_value_snapshots" ? "" : "WHERE currency_code = mc_legacy_currency_code()";
    out[t] = Number((await one(`SELECT COUNT(*) FILTER (WHERE ${cond})::int AS n FROM ${t} ${where}`)).n);
  }
  return out;
}
const ZERO = Object.fromEntries(TABLES.map((t) => [t, 0]));

/** 옛 컬럼에 값이 있는 행 수(표마다, 통화 구분 없이) */
async function legacyNotNull(where = "true"): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of TABLES) {
    const cond = LEGACY_AMOUNT_COLUMNS.filter(([table]) => table === t).map(([, c]) => `${c} IS NOT NULL`).join(" OR ");
    out[t] = Number((await one(`SELECT COUNT(*) FILTER (WHERE (${cond}) AND ${where})::int AS n FROM ${t}`)).n);
  }
  return out;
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

async function captureNotices(run: () => Promise<void>): Promise<string[]> {
  const notices: string[] = [];
  const raw = client as unknown as { on: (e: string, f: (n: { message: string }) => void) => void; off: (e: string, f: (n: { message: string }) => void) => void };
  const listener = (n: { message: string }) => notices.push(n.message);
  raw.on("notice", listener);
  try {
    await run();
  } finally {
    raw.off("notice", listener);
  }
  return notices;
}

async function call(label: string, promise: Promise<Response>, status: number) {
  const response = await promise;
  const text = await response.clone().text();
  assert.equal(response.status, status, `${label}: ${text}`);
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}
const post = (path: string, body: unknown) => authRequest("POST", { url: `${URL_BASE}${path}`, body });
const patch = (path: string, body: unknown) => authRequest("PATCH", { url: `${URL_BASE}${path}`, body });

/** 0006 상태에서 심는 행 — PR-1 시절 원화 행(옛 = 새), PR-3b 뒤 원화 행(옛 NULL), 외화 행(옛 NULL) */
async function seed() {
  await q("INSERT INTO users (id, email) VALUES ($1, 'm0007@pension.local')", [U1]);
  await q("INSERT INTO profiles (id, email) VALUES ($1, 'm0007@pension.local')", [U1]);
  await q("INSERT INTO portfolio_accounts (id, user_id, name, display_order) VALUES ($1, $2, '계좌', 0)", [ACC, U1]);
  await q("INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, '첫째', '2020-01-01')", [CHILD, U1]);
  const [k] = await q(
    `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares, current_price, shares_dec, current_price_dec)
     VALUES ($1, $2, 'K0007', 'k', '주식', '국장', 3, 1000, 3, 1000) RETURNING id`,
    [U1, ACC]
  );
  await q(
    `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares_dec, current_price_dec)
     VALUES ($1, $2, 'K0007N', 'k3b', '주식', '국장', 4, 500)`,
    [U1, ACC]
  );
  const [u] = await q(
    `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares_dec, current_price_dec, currency_code)
     VALUES ($1, $2, 'U0007', 'u', '주식', '미장', 0.5, 210.25, 'USD') RETURNING id`,
    [U1, ACC]
  );
  await q(
    `INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares, total_cost_dec, total_shares_dec)
     VALUES ($1, $2, $3, 2900, 3, 2900, 3)`,
    [U1, ACC, k.id]
  );
  await q(
    `INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost_dec, total_shares_dec, currency_code)
     VALUES ($1, $2, $3, 100.12, 0.5, 'USD')`,
    [U1, ACC, u.id]
  );
  const [r] = await q(
    "INSERT INTO purchase_records (user_id, account_id, date, total_spent, total_spent_dec) VALUES ($1, $2, '2026-12-01', 2900, 2900) RETURNING id",
    [U1, ACC]
  );
  const [ru] = await q(
    "INSERT INTO purchase_records (user_id, account_id, date, total_spent_dec, currency_code) VALUES ($1, $2, '2026-12-01', 100.12, 'USD') RETURNING id",
    [U1, ACC]
  );
  await q(
    `INSERT INTO purchase_items (record_id, holding_id, code, name, quantity, price_at_purchase, cost, quantity_dec, price_dec, amount_dec)
     VALUES ($1, $2, 'K0007', 'k', 3, 967, 2900, 3, 967, 2900)`,
    [r.id, k.id]
  );
  await q(
    `INSERT INTO purchase_items (record_id, holding_id, code, name, quantity_dec, price_dec, amount_dec, currency_code)
     VALUES ($1, $2, 'U0007', 'u', 0.5, 200.24, 100.12, 'USD')`,
    [ru.id, u.id]
  );
  await q(
    `INSERT INTO sell_items (user_id, account_id, holding_id, code, name, date, quantity_dec, price_dec, currency_code)
     VALUES ($1, $2, $3, 'U0007', 'u', '2026-12-02', 0.1, 211.5, 'USD')`,
    [U1, ACC, u.id]
  );
  await q(
    "INSERT INTO dividends (user_id, account_id, holding_id, date, amount, amount_dec) VALUES ($1, $2, $3, '2026-12-03', 150, 150)",
    [U1, ACC, k.id]
  );
  await q(
    "INSERT INTO dividends (user_id, account_id, holding_id, date, amount_dec, currency_code) VALUES ($1, $2, $3, '2026-12-03', 0.37, 'USD')",
    [U1, ACC, u.id]
  );
  await q(
    `INSERT INTO child_holdings (child_id, user_id, code, name, shares, avg_price, current_price, shares_dec, avg_price_dec, current_price_dec)
     VALUES ($1, $2, '069500', 'KODEX 200', 11, 40000, 41000, 11, 40000, 41000)`,
    [CHILD, U1]
  );
  await q(
    `INSERT INTO child_holdings (child_id, user_id, code, name, shares_dec, avg_price_dec, current_price_dec, currency_code)
     VALUES ($1, $2, 'AAPL', '애플', 0.75, 180.5, 210.5, 'USD')`,
    [CHILD, U1]
  );
  await q(
    `INSERT INTO portfolio_value_snapshots (user_id, account_id, snapshot_date, total_value, total_cost, total_value_dec, total_cost_dec)
     VALUES ($1, $2, '2026-12-01', 400000, 390000, 400000, 390000)`,
    [U1, ACC]
  );
  return { k: String(k.id), u: String(u.id) };
}
let ids: { k: string; u: string };

before(async () => {
  if (!connectionString) return;
  db = await createPgTestDb(connectionString);
  mock.module("@/lib/db", { namedExports: { sql: db.sql } });
  client = await db.pool.connect();
  await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await bootstrapSchema(client, { to: "0004" });
  def0004 = await definitions();
  await migrateUp(client, { to: "0006", log: silent });
  def0006 = await definitions();
  ids = await seed();
  holdingsRoute = await import("@/app/api/holdings/route");
  purchasesRoute = await import("@/app/api/purchases/route");
  tradesRoute = await import("@/app/api/trades/route");
  dividendsRoute = await import("@/app/api/dividends/route");
  childHoldingsRoute = await import("@/app/api/children/[id]/holdings/route");
  returns = await import("@/lib/portfolio-returns");
});

after(async () => {
  session.userId = null;
  if (!db) return;
  client.release();
  await db.pool.end();
});

test("기준: 0004 는 옛 컬럼 NOT NULL·DEFAULT 0·CHECK 7·트리거 8, 0006 은 옛 컬럼 16개 NULL 허용·DEFAULT 없음·CHECK 0·트리거 0", { skip }, async () => {
  assert.equal(Object.keys(def0004.columns).length, 16);
  assert.equal(Object.keys(def0004.checks).length, 7);
  assert.equal(def0004.triggers.length, 8);
  assert.ok(def0004.triggers.every((t) => t.endsWith(":O")), "트리거는 일반 모드");
  assert.equal(Object.keys(def0004.functions).length, 8);
  assert.equal(Object.keys(def0006.columns).length, 16);
  for (const [col, c] of Object.entries(def0006.columns)) {
    assert.deepEqual([c.nullable, c.default], ["YES", null], `0006: ${col}`);
    assert.equal(c.type, col.startsWith("portfolio_value_snapshots.") ? "numeric" : "integer", `0006: ${col} 타입`);
    assert.equal(c.type, def0004.columns[col].type, `${col} 타입은 0004 와 같다`);
  }
  assert.deepEqual([def0006.checks, def0006.triggers, def0006.functions], [{}, [], {}]);
});

test("up → down → up → down: up 뒤 옛 컬럼 없음·*_dec 그대로, down 뒤 옛 컬럼 정의가 0006 과 같고 값은 NULL, 본문은 여러 번 실행해도 안전", { skip }, async () => {
  assert.equal(await lastVersion(), "0006");
  const decs = await decChecksums();
  for (const round of [1, 2]) {
    const notices = await captureNotices(() => migrateUp(client, { log: silent }));
    assert.equal(await lastVersion(), "0007", `${round}회차 up 이력`);
    assert.equal(await legacyColumnState(client), "dropped", `${round}회차 up 뒤 옛 컬럼 16개 없음`);
    assert.deepEqual(await decChecksums(), decs, `${round}회차 up 뒤 *_dec·행 수 그대로`);
    const notice = notices.find((n) => n.startsWith("0007: 지우기 전 원화 행 옛 ≠ ROUND(새)"));
    assert.ok(notice, `${round}회차 up NOTICE: ${JSON.stringify(notices)}`);
    // 1회차: PR-3b 뒤 원화 보유(K0007N) 1행만 옛 NULL. 2회차: down 이 빈 컬럼으로 되살려 원화 행 전부가 NULL
    if (round === 1) assert.match(notice, /holdings 1행, cost_basis 0행, purchase_records 0행, purchase_items 0행, sell_items 0행, dividends 0행, child_holdings 0행, portfolio_value_snapshots 0행/);
    // up 본문 재실행(이미 지운 컬럼은 건너뛴다)
    await inRolledBackTx(() => client.query(UP));

    await migrateDown(client, "0007", { log: silent });
    assert.equal(await lastVersion(), "0006", `${round}회차 down 이력`);
    assert.deepEqual(await definitions(), def0006, `${round}회차 down 뒤 옛 컬럼 타입·NULL 허용·DEFAULT 없음, CHECK·트리거·함수 없음 = 0006`);
    assert.deepEqual(await legacyNotNull(), ZERO, `${round}회차 down 뒤 옛 컬럼은 비어 있다(값은 0006 down 이 채운다)`);
    assert.deepEqual(await decChecksums(), decs, `${round}회차 down 뒤 *_dec 그대로`);
    // down 본문 재실행(있는 컬럼은 다시 만들지 않는다)
    await inRolledBackTx(async () => {
      await client.query(DOWN);
      assert.deepEqual(await definitions(), def0006);
    });
  }
  // 이 뒤 테스트를 위해 0006 상태의 원래 옛 값을 되살린다(down 이 빈 컬럼으로 만들었다)
  await q("UPDATE holdings SET shares = ROUND(shares_dec), current_price = ROUND(current_price_dec) WHERE code = 'K0007'");
});

/** up 을 실행기로 돌려 멈추는지, 멈추면 이력·옛 컬럼·*_dec 가 그대로인지, 메시지에 원인이 하나뿐인지 본다. */
async function expectUpStops(label: string, pattern: RegExp) {
  assert.equal(await lastVersion(), "0006", `${label}: 출발 0006`);
  const decs = await decChecksums();
  let message = "";
  await assert.rejects(migrateUp(client, { log: silent }), (error: Error) => {
    message = error.message;
    return true;
  });
  assert.match(message, /0007 사전 검사 실패: /, label);
  assert.match(message, pattern, label);
  const causes = message.replace(/^[\s\S]*0007 사전 검사 실패: /, "").split("; ");
  assert.equal(causes.length, 1, `${label}: 원인 하나만 보고 — ${message}`);
  assert.equal(await lastVersion(), "0006", `${label}: 이력 그대로`);
  assert.equal(await legacyColumnState(client), "present", `${label}: 옛 컬럼 그대로`);
  assert.deepEqual(await decChecksums(), decs, `${label}: 행 그대로`);
  return message;
}

test("up 사전 검사: 동기화 트리거가 남아 있으면 멈춘다(그 원인만), 다른 스키마의 같은 이름 트리거는 무시한다", { skip }, async () => {
  await q("CREATE FUNCTION public.t0007_noop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$");
  await q("CREATE TRIGGER trg_mc_sync_holdings BEFORE UPDATE ON holdings FOR EACH ROW EXECUTE FUNCTION public.t0007_noop()");
  try {
    await expectUpStops("트리거 남음", /동기화 트리거 trg_mc_sync_\* 1개 남음\(0005 필요\)/);
  } finally {
    await q("DROP TRIGGER trg_mc_sync_holdings ON holdings");
  }
  // 다른 스키마의 같은 이름 표·트리거는 보지 않는다(0006 up 과 같은 범위)
  await q("CREATE SCHEMA archive0007");
  await q("CREATE TABLE archive0007.holdings (id int)");
  await q("CREATE TRIGGER trg_mc_sync_holdings BEFORE UPDATE ON archive0007.holdings FOR EACH ROW EXECUTE FUNCTION public.t0007_noop()");
  try {
    await inRolledBackTx(async () => {
      await client.query(UP);
      assert.equal(await legacyColumnState(client), "dropped", "다른 스키마 트리거가 있어도 지나간다");
    });
  } finally {
    await q("DROP SCHEMA archive0007 CASCADE");
    await q("DROP FUNCTION public.t0007_noop()");
  }
});

test("up 사전 검사: 동기화 함수가 남아 있으면 멈춘다(그 원인만)", { skip }, async () => {
  await q("CREATE FUNCTION public.mc_sync_holdings_legacy() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$");
  try {
    await expectUpStops("함수 남음", /동기화 함수 mc_sync_\*_legacy 1개 남음\(0005 필요\)/);
  } finally {
    await q("DROP FUNCTION public.mc_sync_holdings_legacy()");
  }
});

test("up 사전 검사: 0003 CHECK 가 남아 있으면 멈춘다(그 원인만 — 옛 컬럼 의존 객체로 다시 세지 않는다)", { skip }, async () => {
  await q(
    `ALTER TABLE dividends ADD CONSTRAINT dividends_legacy_values_present
     CHECK (currency_code IS DISTINCT FROM mc_legacy_currency_code() OR (amount IS NOT NULL)) NOT VALID`
  );
  try {
    await expectUpStops("CHECK 남음", /CHECK \*_legacy_values_present 1개 남음\(0006 필요\)/);
  } finally {
    await q("ALTER TABLE dividends DROP CONSTRAINT dividends_legacy_values_present");
  }
});

test("up 사전 검사: 옛 컬럼에 기대는 인덱스·뷰가 있으면 멈춘다(DROP COLUMN 이 조용히 지우거나 실패하지 않게)", { skip }, async () => {
  await q("CREATE INDEX idx_t0007_sell_price ON sell_items (price)");
  try {
    await expectUpStops("인덱스", /옛 컬럼에 기대는 객체가 있음: index idx_t0007_sell_price\(sell_items\.price\)/);
  } finally {
    await q("DROP INDEX idx_t0007_sell_price");
  }
  await q("CREATE VIEW v_t0007 AS SELECT id, total_spent FROM purchase_records");
  try {
    await expectUpStops("뷰", /옛 컬럼에 기대는 객체가 있음: .*v_t0007.*\(purchase_records\.total_spent\)/);
  } finally {
    await q("DROP VIEW v_t0007");
  }
});

test("up 사전 검사: 옛 값이 남은 외화 행이 있으면 멈추고(D15 안내), 사람이 NULL 로 정리한 뒤에는 지나간다", { skip }, async () => {
  await q("UPDATE holdings SET shares = 0 WHERE id = $1", [ids.u]);
  await q("UPDATE child_holdings SET current_price = 210 WHERE currency_code = 'USD'");
  await expectUpStops("외화 옛 값", /옛 값이 남은 외화 행: holdings 1행, child_holdings 1행 — 지우면 되살릴 수 없다\(D15\)\. .*UPDATE public\.<표> SET <옛 컬럼들> = NULL WHERE currency_code <> public\.mc_legacy_currency_code\(\)/);
  // 원화 행의 옛 값은 남아 있어도 멈추지 않는다(0006 down 이 *_dec 에서 다시 만든다) — 정리 절차(D15)대로 외화 행만 NULL 로
  await q("UPDATE holdings SET shares = NULL, current_price = NULL WHERE currency_code <> mc_legacy_currency_code()");
  await q("UPDATE child_holdings SET shares = NULL, avg_price = NULL, current_price = NULL WHERE currency_code <> mc_legacy_currency_code()");
  await inRolledBackTx(async () => {
    await client.query(UP);
    assert.equal(await legacyColumnState(client), "dropped", "정리 뒤에는 지나간다");
  });
  assert.equal(await lastVersion(), "0006");
});

test("up 사전 검사: 저장소가 모르는 트리거(함수 본문이 옛 컬럼 참조 — pg_depend 에 안 잡힌다)가 있으면 멈춘다, 아는 updated_at 트리거는 통과", { skip }, async () => {
  await q("CREATE FUNCTION public.t0007_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM NEW.shares; RETURN NEW; END $$");
  await q("CREATE TRIGGER trg_audit_holdings BEFORE UPDATE ON public.holdings FOR EACH ROW EXECUTE FUNCTION public.t0007_audit()");
  try {
    await expectUpStops("모르는 트리거", /저장소가 모르는 트리거가 있음: holdings\.trg_audit_holdings\(t0007_audit\(\)\)/);
    // 검사가 없었다면: 컬럼을 지운 뒤 그 표의 쓰기가 모두 실패한다(이 검사가 막는 결과)
    await inRolledBackTx(async () => {
      await client.query("ALTER TABLE public.holdings DROP COLUMN shares");
      await assert.rejects(client.query("UPDATE public.holdings SET name = name WHERE id = $1", [ids.k]), /record "new" has no field "shares"/);
    });
  } finally {
    await q("DROP TRIGGER trg_audit_holdings ON public.holdings");
  }
  // 아는 이름이어도 함수가 public.update_updated_at() 가 아니면 모르는 트리거다
  await q("DROP TRIGGER trg_cost_basis_updated_at ON public.cost_basis");
  await q("CREATE TRIGGER trg_cost_basis_updated_at BEFORE UPDATE ON public.cost_basis FOR EACH ROW EXECUTE FUNCTION public.t0007_audit()");
  try {
    await expectUpStops("이름만 같은 트리거", /저장소가 모르는 트리거가 있음: cost_basis\.trg_cost_basis_updated_at\(t0007_audit\(\)\)/);
  } finally {
    await q("DROP TRIGGER trg_cost_basis_updated_at ON public.cost_basis");
    await q("CREATE TRIGGER trg_cost_basis_updated_at BEFORE UPDATE ON public.cost_basis FOR EACH ROW EXECUTE FUNCTION public.update_updated_at()");
    await q("DROP FUNCTION public.t0007_audit()");
  }
  // 기준 함수 public.update_updated_at() 가 없으면(to_regprocedure → NULL) 아는 이름의 트리거도 모르는 트리거다 — NULL 비교로
  // 조건이 NULL 이 되어 목록에서 조용히 빠지지 않는다. 이름은 같고 함수 본문이 옛 컬럼을 참조하는 경우가 지나가면 안 된다.
  await q("CREATE FUNCTION public.t0007_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM NEW.shares; RETURN NEW; END $$");
  await q("ALTER FUNCTION public.update_updated_at() RENAME TO update_updated_at_t0007");
  await q("DROP TRIGGER trg_holdings_updated_at ON public.holdings");
  await q("CREATE TRIGGER trg_holdings_updated_at BEFORE UPDATE ON public.holdings FOR EACH ROW EXECUTE FUNCTION public.t0007_audit()");
  try {
    assert.equal((await one("SELECT to_regprocedure('public.update_updated_at()') IS NULL AS missing")).missing, true, "기준 함수 없음");
    const message = await expectUpStops("기준 함수 없음", /저장소가 모르는 트리거가 있음: /);
    assert.match(message, /holdings\.trg_holdings_updated_at\(t0007_audit\(\)\)/);
    assert.match(message, /cost_basis\.trg_cost_basis_updated_at\(update_updated_at_t0007\(\)\)/);
  } finally {
    await q("DROP TRIGGER trg_holdings_updated_at ON public.holdings");
    await q("ALTER FUNCTION public.update_updated_at_t0007() RENAME TO update_updated_at");
    await q("CREATE TRIGGER trg_holdings_updated_at BEFORE UPDATE ON public.holdings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at()");
    await q("DROP FUNCTION public.t0007_audit()");
  }
  // 저장소가 아는 updated_at 트리거 3개만 있으면 지나간다(트리거는 그대로 남는다)
  const known = await q(
    `SELECT c.relname || '.' || t.tgname AS t FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace
       AND c.relname IN ('holdings', 'cost_basis', 'purchase_records', 'purchase_items', 'sell_items', 'dividends', 'child_holdings', 'portfolio_value_snapshots')
     ORDER BY 1`
  );
  assert.deepEqual(known.map((r) => r.t), ["child_holdings.trg_child_holdings_updated_at", "cost_basis.trg_cost_basis_updated_at", "holdings.trg_holdings_updated_at"]);
  await inRolledBackTx(async () => {
    await client.query(UP);
    assert.equal(await legacyColumnState(client), "dropped", "아는 트리거만 있으면 지나간다");
  });
});

test("public 한정: search_path 앞쪽 스키마에 같은 이름의 표가 있어도 up·down 은 public 표만 보고 바꾸고, 그 표는 그대로다", { skip }, async () => {
  assert.equal(await lastVersion(), "0006");
  await q("CREATE SCHEMA shadow0007");
  await q("CREATE TABLE shadow0007.holdings (LIKE public.holdings INCLUDING DEFAULTS)");
  // 앞쪽 표에는 옛 값이 남은 외화 행이 있다 — 사전 검사가 이 표를 본다면 D15 로 멈춘다
  await q(
    `INSERT INTO shadow0007.holdings (id, user_id, account_id, code, name, category, sub_category, shares, shares_dec, current_price_dec, currency_code)
     VALUES (gen_random_uuid(), $1, $2, 'SH0007', 'shadow', '주식', '미장', 9, 1, 1, 'USD')`,
    [U1, ACC]
  );
  const shadowCols = async () =>
    (await q("SELECT column_name FROM information_schema.columns WHERE table_schema = 'shadow0007' AND table_name = 'holdings' AND column_name IN ('shares', 'current_price') ORDER BY 1"))
      .map((r) => r.column_name);
  // 앞쪽 스키마의 같은 이름 통화 함수는 'USD' 를 돌려준다 — 사전 검사가 이 함수를 쓰면 public 의 원화 행(옛 값 있음)을 외화로 보고
  // D15 로 멈춘다(통화 함수 한정만 되돌리는 회귀를 잡는다)
  await q("CREATE FUNCTION shadow0007.mc_legacy_currency_code() RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$ SELECT 'USD'::text $$");
  await q("UPDATE public.holdings SET shares = 5 WHERE id = $1", [ids.k]);
  assert.equal(String((await one("SELECT currency_code AS c FROM public.holdings WHERE id = $1", [ids.k])).c), "KRW");
  // 실행기의 이력 표도 public 이어야 한다 — 한정하지 않으면 CREATE TABLE IF NOT EXISTS 가 앞쪽 스키마에 새 이력 표를 만들고
  // 0007 이력이 그곳에 남는다(public 컬럼은 지웠는데 public 이력은 0006).
  const before = await publicHistory();
  assert.deepEqual(before.map((r) => r.version), ["0001", "0002", "0003", "0004", "0005", "0006"]);
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const shadowHistory = async () => (await one("SELECT to_regclass('shadow0007.schema_migrations') IS NOT NULL AS has")).has;
  await q("SET search_path = shadow0007, public");
  try {
    assert.equal(String((await one("SELECT relnamespace::regnamespace::text AS r FROM pg_class WHERE oid = to_regclass('holdings')")).r), "shadow0007", "이름만 쓰면 앞쪽 표를 가리킨다");
    assert.equal(String((await one("SELECT mc_legacy_currency_code() AS c")).c), "USD", "이름만 쓰면 앞쪽 함수를 부른다");
    await migrateUp(client, { log: silent });
    assert.deepEqual(
      await publicHistory(),
      [...before, { version: "0007", name: "drop_legacy_amount_columns", checksum: sha(UP), down_checksum: sha(DOWN) }],
      "public 이력 = 0001~0006 그대로 + 0007(up/down 체크섬 = 파일)"
    );
    assert.equal(await shadowHistory(), false, "앞쪽 스키마에 이력 표를 만들지 않는다");
    assert.equal(await legacyColumnState(client), "dropped", "public 옛 컬럼 16개 없음");
    assert.deepEqual(await shadowCols(), ["current_price", "shares"], "앞쪽 표의 컬럼은 그대로");
    await migrateDown(client, "0007", { log: silent });
    assert.deepEqual(await publicHistory(), before, "down 뒤 public 이력 = 0001~0006(체크섬 그대로)");
    assert.equal(await shadowHistory(), false);
    assert.equal(await legacyColumnState(client), "present", "down 은 public 표에 옛 컬럼을 되살린다");
    assert.deepEqual(await shadowCols(), ["current_price", "shares"]);
    assert.equal(Number((await one("SELECT shares FROM shadow0007.holdings")).shares), 9, "앞쪽 표의 값도 그대로");
  } finally {
    await q("RESET search_path");
    await q("DROP SCHEMA shadow0007 CASCADE");
  }
  assert.deepEqual(await definitions(), def0006);
});

test("public 한정: search_path 앞쪽 스키마에 같은 이름의 이력 표가 이미 있어도 실행기는 public 이력만 읽고·쓰고·지운다", { skip }, async () => {
  // 앞쪽 스키마에 빈 schema_migrations 가 있으면 CREATE 를 public 으로 한정해도, 읽기·INSERT·DELETE 를 한정하지 않으면 그 빈 표를
  // 쓴다(읽기: 아무것도 적용 안 된 것으로 봄, INSERT: 0007 이력이 그곳에, DELETE: public 의 0007 이력이 남음).
  assert.equal(await lastVersion(), "0006");
  const before = await publicHistory();
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  await q("CREATE SCHEMA shadow0007h");
  await q("CREATE TABLE shadow0007h.schema_migrations (LIKE public.schema_migrations INCLUDING ALL)");
  const shadowRows = async () => Number((await one("SELECT COUNT(*)::int AS n FROM shadow0007h.schema_migrations")).n);
  await q("SET search_path = shadow0007h, public");
  try {
    assert.equal(String((await one("SELECT relnamespace::regnamespace::text AS r FROM pg_class WHERE oid = to_regclass('schema_migrations')")).r), "shadow0007h", "이름만 쓰면 앞쪽 이력 표를 가리킨다");
    await migrateUp(client, { log: silent });
    assert.deepEqual(
      await publicHistory(),
      [...before, { version: "0007", name: "drop_legacy_amount_columns", checksum: sha(UP), down_checksum: sha(DOWN) }],
      "up 뒤 public 이력 = 0001~0006 + 0007"
    );
    assert.equal(await shadowRows(), 0, "up 뒤 앞쪽 이력 표는 여전히 0행");
    assert.equal(await legacyColumnState(client), "dropped");
    await migrateDown(client, "0007", { log: silent });
    assert.deepEqual(await publicHistory(), before, "down 뒤 public 이력 = 0001~0006");
    assert.equal(await shadowRows(), 0, "down 뒤 앞쪽 이력 표는 여전히 0행");
    assert.equal(await legacyColumnState(client), "present");
  } finally {
    await q("RESET search_path");
    await q("DROP SCHEMA shadow0007h CASCADE");
  }
  assert.equal(await lastVersion(), "0006");
  assert.deepEqual(await definitions(), def0006);
});

/**
 * 앱 매수 경로(src/app/api/purchases/route.ts)처럼 다른 연결이 한 트랜잭션에서 purchase_records 에 먼저 쓴 상태에서 migrate 를 부른다.
 * migrate 는 기다리지 않고 바로 종료 코드 3 으로 멈춰야 하고, 그 뒤 앱 트랜잭션은 나머지 표(purchase_items → holdings → cost_basis)를
 * 막힘 없이(lock_timeout 1s) 쓸 수 있어야 한다 — 0007 이 일부 표를 잡은 채 기다리면 여기서 교착하거나 lock_timeout 으로 실패한다.
 * 앱 트랜잭션은 끝에 되돌린다(픽스처를 바꾸지 않게).
 */
async function againstAppPurchaseTx(migrate: () => Promise<void>) {
  const other = await db.pool.connect();
  const recordId = "a7a7a7a7-0000-4000-8000-0000000000e1";
  try {
    await other.query("BEGIN");
    await other.query("SET LOCAL lock_timeout = '1s'");
    await other.query(
      "INSERT INTO public.purchase_records (id, user_id, account_id, date, total_value_after, total_spent_dec) VALUES ($1, $2, $3, '2026-12-01', 0, 10)",
      [recordId, U1, ACC]
    );
    const started = Date.now();
    let error: (Error & { exitCode?: number }) | null = null;
    await migrate().catch((e: Error & { exitCode?: number }) => {
      error = e;
    });
    const elapsed = Date.now() - started;
    assert.ok(error, "앱 트랜잭션이 표를 쥐고 있으면 멈춰야 한다");
    const e = error as unknown as Error & { exitCode?: number };
    assert.equal(e.exitCode, 3, "종료 코드 3(다시 실행)");
    assert.match(e.message, /기다리지 않고 바로 전부 되돌렸습니다\(아무것도 바뀌지 않음\)\. 잠시 뒤 다시 실행하세요/);
    assert.ok(elapsed < 3000, `기다리지 않는다(lock_timeout 10s 인데 ${elapsed}ms)`);
    assert.equal(await heldTargetLocks(), 0, "실행기 연결은 대상 표 잠금을 남기지 않는다");
    // 앱 트랜잭션의 다음 문장들이 막힘 없이 끝난다
    const holding = await one("SELECT code, name FROM public.holdings WHERE id = $1", [ids.k]);
    await other.query(
      "INSERT INTO public.purchase_items (record_id, holding_id, code, name, quantity_dec, price_dec, amount_dec) VALUES ($1, $2, $3, $4, 1, 10, 10)",
      [recordId, ids.k, holding.code, holding.name]
    );
    await other.query("UPDATE public.holdings SET shares_dec = shares_dec + 1 WHERE id = $1", [ids.k]);
    await other.query("UPDATE public.cost_basis SET total_cost_dec = total_cost_dec + 10 WHERE holding_id = $1", [ids.k]);
  } finally {
    await other.query("ROLLBACK").catch(() => {});
    other.release();
  }
}

test("잠금: up 은 대상 표를 기다리지 않고 잠근다 — 앱 매수 트랜잭션이 purchase_records 를 쥐고 있으면 바로 종료 코드 3, 아무것도 바뀌지 않고 앱은 교착 없이 끝난다", { skip }, async () => {
  assert.equal(await lastVersion(), "0006");
  const decs = await decChecksums();
  await againstAppPurchaseTx(() => migrateUp(client, { lockTimeout: "10s", log: silent }));
  assert.equal(await lastVersion(), "0006");
  assert.equal(await legacyColumnState(client), "present");
  assert.deepEqual(await decChecksums(), decs);
  // 읽기만 하는 연결(ACCESS SHARE)이 있어도 바로 멈춘다
  const other = await db.pool.connect();
  try {
    await other.query("BEGIN");
    await other.query("LOCK TABLE public.dividends IN ACCESS SHARE MODE");
    await assert.rejects(migrateUp(client, { lockTimeout: "10s", log: silent }), (e: Error & { exitCode?: number }) => e.exitCode === 3);
    await other.query("ROLLBACK");
  } finally {
    other.release();
  }
  assert.equal(await lastVersion(), "0006");
  // 다시 실행하면 지나간다
  await migrateUp(client, { log: silent });
  assert.equal(await legacyColumnState(client), "dropped");
  await migrateDown(client, "0007", { log: silent });
  assert.deepEqual(await definitions(), def0006);
});

test("잠금: down 도 기다리지 않는다 — 앱 매수 트랜잭션이 쥐고 있으면 바로 종료 코드 3, 아무것도 바뀌지 않는다", { skip }, async () => {
  await migrateUp(client, { log: silent });
  await againstAppPurchaseTx(() => migrateDown(client, "0007", { lockTimeout: "10s", log: silent }));
  assert.equal(await lastVersion(), "0007");
  assert.equal(await legacyColumnState(client), "dropped");
  await migrateDown(client, "0007", { log: silent });
  assert.deepEqual(await definitions(), def0006);
});

test("잠금: up·down 의 대상 표 잠금은 사전 검사보다 앞에 있고, 커밋까지 다른 연결의 쓰기·DDL 을 막는다(검사와 DROP 사이에 끼어들 수 없다)", { skip }, async () => {
  const LOCK_RE = /^LOCK TABLE public\.holdings, public\.cost_basis, public\.purchase_records, public\.purchase_items, public\.sell_items, public\.dividends,\s+public\.child_holdings, public\.portfolio_value_snapshots IN ACCESS EXCLUSIVE MODE NOWAIT;/m;
  for (const [label, body, firstCheck] of [["up", UP, "-- >>> precheck"], ["down", DOWN, "problems TEXT[]"]] as const) {
    const lock = body.search(LOCK_RE);
    assert.ok(lock >= 0, `${label}: 8개 표를 NOWAIT 로 잠근다`);
    assert.ok(lock < body.indexOf(firstCheck), `${label}: 잠금이 사전 검사보다 앞`);
    assert.ok(lock < body.search(/^ALTER TABLE/m), `${label}: 잠금이 ALTER 보다 앞`);
  }
  // 잠금 수 도우미 자체 확인: search_path 에 보이는 public 표의 잠금도 센다(스키마 없이 찍히는 이름 때문에 빠지지 않는다)
  await inRolledBackTx(async () => {
    assert.equal(await heldTargetLocks(), 0);
    await client.query("LOCK TABLE public.holdings IN ACCESS SHARE MODE");
    assert.equal(await heldTargetLocks(), 1, "쥔 잠금을 센다");
  });
  // 본문을 실행한 트랜잭션이 열려 있는 동안 대상 8개 표 모두 ACCESS EXCLUSIVE 이고, 다른 연결은 쓰거나 인덱스를 만들 수 없다.
  // up 은 0006 에서, down 은 0007 이 커밋된 뒤 새 트랜잭션에서 down 본문만 돌려 각각 따로 본다(앞 본문의 잠금을 빌리지 않는다).
  const other = await db.pool.connect();
  const blocked = async (label: string) => {
    assert.equal(await heldTargetLocks("AccessExclusiveLock"), TABLES.length, `${label}: 대상 ${TABLES.length}개 표 모두 ACCESS EXCLUSIVE`);
    await assert.rejects(other.query("UPDATE public.holdings SET name = name WHERE id = $1", [ids.k]), /lock timeout/, `${label}: 쓰기는 기다린다`);
    await assert.rejects(other.query("CREATE INDEX idx_t0007_late ON public.portfolio_value_snapshots (total_value_dec)"), /lock timeout/, `${label}: DDL 도 기다린다`);
  };
  try {
    await other.query("SET lock_timeout = '200ms'");
    assert.equal(await lastVersion(), "0006");
    await inRolledBackTx(async () => {
      await client.query(UP);
      await blocked("up");
    });
    await migrateUp(client, { log: silent });
    assert.equal(await lastVersion(), "0007");
    await inRolledBackTx(async () => {
      assert.equal(await heldTargetLocks(), 0, "down 전에는 대상 표 잠금이 없다");
      await client.query(DOWN);
      await blocked("down");
    });
    await migrateDown(client, "0007", { log: silent });
  } finally {
    other.release();
  }
  assert.equal(await lastVersion(), "0006");
  assert.equal(await legacyColumnState(client), "present");
  assert.deepEqual(await definitions(), def0006);
});

test("down 사전 검사: 같은 이름의 컬럼이 다른 타입으로 있으면 멈추고 아무것도 바꾸지 않는다", { skip }, async () => {
  await migrateUp(client, { log: silent });
  await q("ALTER TABLE dividends ADD COLUMN amount TEXT");
  try {
    await assert.rejects(migrateDown(client, "0007", { log: silent }), /0007 down 을 멈춤: dividends\.amount 가 text 로 이미 있음\(integer 여야 함\)/);
    assert.equal(await lastVersion(), "0007");
    const others = await one(
      "SELECT COUNT(*)::int AS n FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'holdings' AND column_name IN ('shares', 'current_price')"
    );
    assert.equal(others.n, 0, "다른 옛 컬럼도 만들지 않았다");
  } finally {
    await q("ALTER TABLE dividends DROP COLUMN amount");
  }
  await migrateDown(client, "0007", { log: silent });
  assert.deepEqual(await definitions(), def0006);
});

test("오염 뒤 되돌리기: 0007 → 이 PR 코드로 쓰기 → 0007 down → 0006 down → 0005 down 뒤 원화 옛 = ROUND(새), CHECK 7·트리거 8, 정의 = 0004, updated_at 불변", { skip }, async () => {
  assert.equal(await lastVersion(), "0006");
  await migrateUp(client, { log: silent });
  assert.equal(await legacyColumnState(client), "dropped");
  session.userId = U1;
  try {
    // 0007 스키마에서 값을 바꾸는 쓰기 — 기존 행(K0007·자녀·스냅샷)을 고치고 새 행을 만든다
    await call("현재가", holdingsRoute.PATCH(patch("/holdings", { id: ids.k, current_price: 1250 })), 200);
    await call("매수", purchasesRoute.POST(post("/purchases", { date: "2026-12-05", items: [{ holdingId: ids.k, quantity: 2, price: 1201, cost: 2402 }] })), 201);
    await call("매도", tradesRoute.POST(post("/trades", { holdingId: ids.k, action: "sell", quantity: 1, price: 1300, date: "2026-12-06" })), 200);
    await call("배당", dividendsRoute.POST(post("/dividends", { holdingId: ids.k, amount: 333, date: "2026-12-06" })), 201);
    const added = await call("보유 추가", holdingsRoute.POST(post("/holdings", { code: "K0007B", name: "추가", category: "국내주식", shares: 7, avg_price: 1001, current_price: 1111 })), 201);
    assert.ok(added.id);
    await call(
      "자녀 보유",
      childHoldingsRoute.POST(post(`/children/${CHILD}/holdings`, { code: "360750", name: "TIGER 미국S&P500", shares: 5.4, avgPrice: 20_000.4, currentPrice: 21_000.5 }), { params: Promise.resolve({ id: CHILD }) } as never),
      201
    );
    // 오늘 스냅샷(값이 정수가 아닐 수 있는 평가액 — 0006 down 은 0자리 표기로 되채운다)
    // 외부 환율 조회는 하지 않는다 — USD 보유는 환율 없음(fx_missing)으로 평가된다
    await returns.getPortfolioReturnSummary(U1, ACC, { fxResolver: async () => ({ status: "unavailable" }) as never });
  } finally {
    session.userId = null;
  }
  // 이전 날짜 스냅샷 값을 소수 없이 바꿔 둔다(되채우기가 실제로 값을 바꾸는 행)
  await q("UPDATE portfolio_value_snapshots SET total_value_dec = 412345 WHERE snapshot_date = '2026-12-01'");
  const decs = await decChecksums();
  const stamps = await updatedAts();

  await migrateDown(client, "0007", { log: silent });
  assert.deepEqual(await legacyNotNull(), ZERO, "0007 down 뒤 옛 컬럼은 비어 있다");
  assert.deepEqual(await definitions(), def0006, "0007 down 뒤 = 0006 정의");
  await migrateDown(client, "0006", { log: silent });
  assert.deepEqual(await mismatches(), ZERO, "0006 down 뒤 원화 옛 = ROUND(새)");
  assert.deepEqual(await legacyNotNull("currency_code <> mc_legacy_currency_code()"), ZERO, "외화 행 옛 값은 NULL 그대로");
  const snaps = await q("SELECT snapshot_date::text AS d, total_value::text AS v, total_cost::text AS c FROM portfolio_value_snapshots ORDER BY 1");
  assert.ok(snaps.length >= 2, "스냅샷 2행 이상(시드 + 오늘)");
  for (const s of snaps) assert.match(`${s.v}|${s.c}`, /^-?\d+\|-?\d+$/, `스냅샷 ${s.d} 옛 값은 0자리 표기(앱 LEGACY_SCALE 0): ${s.v}|${s.c}`);
  assert.deepEqual(snaps.find((s) => s.d === "2026-12-01"), { d: "2026-12-01", v: "412345", c: "390000" });
  await migrateDown(client, "0005", { log: silent });
  assert.equal(await lastVersion(), "0004");

  const back = await definitions();
  assert.deepEqual(back, def0004, "0005 down 뒤 옛 컬럼 타입·NOT NULL·DEFAULT, CHECK 식, 트리거(이름·모드), 함수 정의가 0004 와 같다");
  assert.equal(Object.keys(back.checks).length, 7);
  assert.equal(back.triggers.length, 8);
  assert.deepEqual(await mismatches(), ZERO, "0005 down 뒤에도 원화 옛 = ROUND(새)");
  assert.deepEqual(await decChecksums(), decs, "되돌리는 동안 *_dec·행 수 그대로");
  assert.deepEqual(await updatedAts(), stamps, "되돌리는 동안 updated_at 그대로");

  // 0004 로 되돌린 DB 에 0005~0007 을 다시 올릴 수 있다
  await migrateUp(client, { log: silent });
  assert.equal(await lastVersion(), "0007");
  assert.equal(await legacyColumnState(client), "dropped");
  assert.deepEqual(await decChecksums(), decs);
});
