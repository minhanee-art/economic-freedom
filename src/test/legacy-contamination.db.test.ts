// 옛 INTEGER 컬럼 오염 테스트(PR-3b 전제 — 계획 v2.1 §5-5) — 앱이 옛 컬럼을 읽지도 쓰지도 않아, 옛 컬럼 값이 무엇이든
// 앱 동작이 바뀌지 않고 옛 컬럼은 다시 맞춰지지 않는지 본다. 모두 실제 0006 이 적용된 스키마(PR-3b 가 도는 유일한 스키마)에서 돈다.
//
// 같은 시드 → (오염) → 같은 쓰기 경로(§3-3 변환표 전부)를 세 번 실행해 비교한다.
//   - 기준 실행 "synced": 원화 행의 옛 컬럼 = L(새 값)(PR-1 이 쓰던 값 — 운영의 기존 행과 같은 상태)
//   - ⓐ "틀린 비NULL": 원화 행의 옛 컬럼을 L(새 값)*7+13 으로 바꾼다
//   - ⓑ "NULL": 원화 행의 옛 컬럼을 NULL 로 바꾼다(PR-3b 뒤 새로 생기는 행과 같은 상태)
// 확인
//   1) 오염 직후 모든 조회(GET API·화면 조회 함수·서버 컴포넌트 props·평가)가 오염 전과 같다
//   2) 쓰기 경로를 모두 실행한 뒤 응답·조회·*_dec 가 기준 실행과 같다. 경로마다 실행 직전에 원화 행 전부를 다시 오염(기준 실행은
//      다시 L(새 값)으로)시키고, 그 경로가 읽거나 고칠 행(중복 판정의 비교 대상 포함)이 실제로 그 상태인지 단언한 뒤 실행한다(recontaminate)
//   3) 쓰기 경로마다 옛 컬럼은 실행 직전 값 그대로다 — 그 경로가 고친 행도 다시 맞추지 않고(오염된 값·NULL 그대로), 새로 만든 행은 NULL
//      (assertStale·assertLegacyUntouched). PR-1 까지는 여기서 L(새 값)으로 돌아왔다.
//   4) v9 기대값: 구버전 앱(4529e59 mobile/src/api/records.ts 의 listPurchases·listDividends)이 목록 응답에서 읽는 옛 필드가
//      DB *_dec 에서 계산한 값(원화 ROUND_HALF_UP 정수, 외화 Number(null) = 0)과 같고 0·null·NaN 으로 조용히 바뀐 값이 없다.
//      ⓑ 에서는 그 행들의 옛 컬럼이 실제로 NULL 인지도 본다. DELETE /api/purchases/:id 의 200·404·409 의미도 기준 실행과 같다.
// 0001 동기화 트리거(trg_mc_sync_*, 옛→새 방향)는 0005 가 지웠다 — 남아 있으면 옛 값 오염이 새 값으로 복사된다.
// 첫 테스트가 트리거·함수가 없고 0006 이 적용돼 있음을 확인한다(이 파일은 TEST_SCHEMA_TO 와 상관없이 0006 에 고정한다).
// 마지막 테스트는 실제 0007 을 올려, 옛 컬럼을 지워도 조회·v9 기대값이 그대로인지 본 뒤 0007 을 되돌린다.
// TEST_DATABASE_URL 이 없으면 전체를 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import test, { after, before, mock } from "node:test";

import { authRequest } from "@/test/api-helpers";
import { migrateDown, migrateUp as migrateUpUntyped } from "../../scripts/migrate.mjs";
import { applyTestSchema, createPgTestDb, legacyColumnState, type PgTestDb } from "@/test/pg-sql";

// migrate.mjs 는 JSDoc 이 없어 기본값 null 에서 to 의 타입을 null 로 추론한다 — 여기서만 타입을 넓힌다.
const migrateUp = migrateUpUntyped as (
  client: unknown,
  options?: { to?: string | null; log?: (message: string) => void }
) => Promise<void>;

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString ? false : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const U1 = "eeeeeeee-0000-4000-8000-000000000001";
const ACC = "eeeeeeee-0000-4000-8000-0000000000a1";
const CHILD = "eeeeeeee-0000-4000-8000-0000000000c1";
const URL_BASE = "https://pension.test/api";
const MISSING_RECORD = "eeeeeeee-0000-4000-8000-0000000000ff";

const session = { userId: null as string | null };
mock.module("@/lib/session", {
  namedExports: {
    getSession: async () => (session.userId ? { userId: session.userId } : null),
    getBearerSession: async () => null,
    getRequestSession: async () => (session.userId ? { userId: session.userId, source: "cookie" as const } : null),
  },
});
// 서버 컴포넌트(손익·배당 화면)가 활성 계좌 쿠키를 읽는다 — 요청 밖이라 쿠키 없음으로 둔다(첫 계좌)
mock.module("next/headers", {
  namedExports: { cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() },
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
let queries: typeof import("@/lib/queries");
let valuationData: typeof import("@/lib/valuation-data");
let onboarding: typeof import("@/lib/onboarding");
let pnlPage: typeof import("@/app/dashboard/pnl/page");
let dividendPage: typeof import("@/app/dashboard/dividend/page");

const previousFlag = process.env.FOREIGN_WRITES_ENABLED;

before(async () => {
  if (!connectionString) return;
  // 세전·세후 배당 PATCH/POST 경로(§3-3 "세전·세후 PUT")를 타려면 외화 입력 플래그가 켜져 있어야 한다
  process.env.FOREIGN_WRITES_ENABLED = "1";
  db = await createPgTestDb(connectionString);
  mock.module("@/lib/db", { namedExports: { sql: db.sql } });
  // 옛 컬럼 값(오염)이 앱 동작에 영향을 주지 않는지 보는 테스트라 옛 컬럼이 있는 0006 뒤 스키마에 고정한다(0007 은 마지막 테스트가 올린다).
  await applyTestSchema(db.pool, { to: "0006" });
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
  queries = await import("@/lib/queries");
  valuationData = await import("@/lib/valuation-data");
  onboarding = await import("@/lib/onboarding");
  pnlPage = await import("@/app/dashboard/pnl/page");
  dividendPage = await import("@/app/dashboard/dividend/page");
});

after(async () => {
  if (previousFlag === undefined) delete process.env.FOREIGN_WRITES_ENABLED;
  else process.env.FOREIGN_WRITES_ENABLED = previousFlag;
  if (!db) return;
  await db.pool.end();
});

/** 표마다 옛 컬럼 → 새 컬럼 짝(옛 컬럼 16개) */
const LEGACY_PAIRS: Record<string, [string, string][]> = {
  holdings: [["shares", "shares_dec"], ["current_price", "current_price_dec"]],
  cost_basis: [["total_cost", "total_cost_dec"], ["total_shares", "total_shares_dec"]],
  purchase_records: [["total_spent", "total_spent_dec"]],
  purchase_items: [["quantity", "quantity_dec"], ["price_at_purchase", "price_dec"], ["cost", "amount_dec"]],
  sell_items: [["quantity", "quantity_dec"], ["price", "price_dec"]],
  dividends: [["amount", "amount_dec"]],
  child_holdings: [["shares", "shares_dec"], ["avg_price", "avg_price_dec"], ["current_price", "current_price_dec"]],
  portfolio_value_snapshots: [["total_value", "total_value_dec"], ["total_cost", "total_cost_dec"]],
};
const L = (dec: string) => `(CASE WHEN abs(ROUND(${dec})) <= 2147483647 THEN ROUND(${dec})::int END)`;
// 스냅샷 옛 컬럼(total_value·total_cost)은 INTEGER 가 아니라 NUMERIC 이라 int4 범위 제한이 없다 — 기대값은 새 값 그대로.
// 나머지 14개 INTEGER 컬럼만 L(e).
const expected = (table: string, dec: string) => (table === "portfolio_value_snapshots" ? `(${dec})` : L(dec));

async function rowsOf(text: string, values: unknown[] = []) {
  return (await db.pool.query(text, values)).rows as Record<string, unknown>[];
}
async function one(text: string, values: unknown[] = []) {
  return (await rowsOf(text, values))[0];
}

// ── 비교용 정규화 ─────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TS_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/;
const RUN_SPECIFIC_KEYS = new Set(["created_at", "updated_at", "fetched_at", "fetchedAt", "as_of", "asOf"]);

/**
 * 실행마다 달라지는 값(라우트가 만든 UUID, 시각)을 지우고 배열은 정렬한다. 같은 실행 안의 비교(오염 전후)는 keepIds 로
 * UUID·시각을 그대로 둔다(같은 행이므로 같아야 한다).
 */
function normalize(value: unknown, keepIds = false): unknown {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, inner] of Object.entries(v as Record<string, unknown>)) {
        if (!keepIds && RUN_SPECIFIC_KEYS.has(k)) continue;
        out[k] = walk(inner);
      }
      return out;
    }
    if (!keepIds && typeof v === "string" && UUID_RE.test(v)) return "<uuid>";
    if (!keepIds && typeof v === "string" && TS_RE.test(v)) return "<ts>";
    return v;
  };
  return walk(JSON.parse(JSON.stringify(value ?? null)));
}

// ── 요청 도우미 ───────────────────────────────────────────────────────

async function call(label: string, promise: Promise<Response>, status: number) {
  const response = await promise;
  const text = await response.clone().text();
  assert.equal(response.status, status, `${label}: ${text}`);
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}
const get = (path: string) => authRequest("GET", { url: `${URL_BASE}${path}` });
const post = (path: string, body: unknown) => authRequest("POST", { url: `${URL_BASE}${path}`, body });
const patch = (path: string, body: unknown) => authRequest("PATCH", { url: `${URL_BASE}${path}`, body });
const del = (path: string, body?: unknown) => authRequest("DELETE", { url: `${URL_BASE}${path}`, body });

async function createHolding(code: string, shares: number, avgPrice: number, currentPrice: number) {
  const body = await call(
    `보유 추가 ${code}`,
    holdingsRoute.POST(post("/holdings", { code, name: `종목 ${code}`, category: "국내주식", sub_category: "국내ETF", shares, avg_price: avgPrice, current_price: currentPrice })),
    201
  );
  return String(body.id);
}

/** 표마다 행 id → 옛 컬럼 값(텍스트, 컬럼 순서대로) */
type LegacySnapshot = Record<string, Map<string, (string | null)[]>>;

async function legacySnapshot(): Promise<LegacySnapshot> {
  const out: LegacySnapshot = {};
  for (const [table, pairs] of Object.entries(LEGACY_PAIRS)) {
    const rows = await rowsOf(`SELECT id::text AS id, ${pairs.map(([legacy]) => `${legacy}::text AS ${legacy}`).join(", ")} FROM ${table}`);
    out[table] = new Map(rows.map((r) => [String(r.id), pairs.map(([legacy]) => (r[legacy] ?? null) as string | null)]));
  }
  return out;
}

/** 경로 실행 직전의 옛 컬럼 값(recontaminate 가 채운다) */
let beforePath: LegacySnapshot | null = null;

/** 직전 스냅샷 뒤로 옛 컬럼이 바뀐 행: 있던 행은 값이 달라진 것, 새 행은 NULL 이 아닌 것 */
async function legacyChanges(table: string, where?: string, values: unknown[] = []) {
  assert.ok(beforePath, "경로 실행 전 스냅샷이 없다");
  const pairs = LEGACY_PAIRS[table];
  const rows = await rowsOf(
    `SELECT id::text AS id, ${pairs.map(([legacy]) => `${legacy}::text AS ${legacy}`).join(", ")} FROM ${table}${where ? ` WHERE ${where}` : ""}`,
    values
  );
  const changed: unknown[] = [];
  for (const r of rows) {
    const now = pairs.map(([legacy]) => (r[legacy] ?? null) as string | null);
    const was = beforePath![table].get(String(r.id));
    if (was ? JSON.stringify(was) !== JSON.stringify(now) : now.some((v) => v !== null)) changed.push({ table, id: r.id, was: was ?? "(새 행)", now });
  }
  return { rows: rows.length, changed };
}

/**
 * 쓰기 경로가 고친(만든) 행: 조건에 맞는 행이 있고, 그 행들의 옛 컬럼이 실행 직전 값 그대로(새 행은 NULL)인지.
 * PR-1 까지는 여기서 옛 컬럼이 L(새 값)으로 다시 맞춰졌다 — PR-3b 뒤에는 앱이 옛 컬럼을 쓰지 않는다.
 */
async function assertStale(label: string, table: string, where: string, values: unknown[] = []) {
  const { rows, changed } = await legacyChanges(table, where, values);
  assert.ok(rows > 0, `${label}: ${table} 에서 확인할 행이 없다(${where})`);
  assert.deepEqual(changed, [], `${label}: ${table} 옛 컬럼을 앱이 썼다`);
}

/** 전체 표에서 옛 컬럼이 실행 직전 값 그대로(새 행은 NULL)인지 — 경로가 assertStale 로 짚지 않은 행까지 */
async function assertLegacyUntouched(label: string) {
  const all: unknown[] = [];
  for (const table of Object.keys(LEGACY_PAIRS)) all.push(...(await legacyChanges(table)).changed);
  assert.deepEqual(all, [], `${label}: 옛 컬럼을 앱이 썼다`);
}

// ── 시드·오염·조회·쓰기 ────────────────────────────────────────────────

type Ids = { a: string; b: string; z: string; c: string; recordC: string; recordB: string; k1: string; d: Record<string, string> };

async function resetUser() {
  await db.sql`DELETE FROM users WHERE id = ${U1}`;
  await db.sql`INSERT INTO users (id, email) VALUES (${U1}, ${"contamination@pension.local"})`;
  await db.sql`INSERT INTO profiles (id, email) VALUES (${U1}, ${"contamination@pension.local"})`;
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name, display_order) VALUES (${ACC}, ${U1}, ${"내 계좌"}, ${0})`;
  await db.sql`INSERT INTO children (id, user_id, name, birth_date) VALUES (${CHILD}, ${U1}, ${"첫째"}, ${"2020-01-01"})`;
  session.userId = U1;
}

/** 모든 실행에 같은 데이터 — 라우트로 만든다(옛·새 컬럼이 같은 상태에서 시작) */
async function seed(): Promise<Ids> {
  const a = await createHolding("A00001", 10, 1000, 1200);
  const b = await createHolding("B00002", 20, 500, 600);
  const z = await createHolding("Z00009", 0, 0, 0);
  const c = await createHolding("C00003", 0, 0, 2100);
  const recC = await call("시드 매수 C", purchasesRoute.POST(post("/purchases", { date: "2026-10-01", items: [{ holdingId: c, quantity: 5, price: 2000, cost: 10_000 }] })), 201);
  const recB = await call("시드 매수 B", purchasesRoute.POST(post("/purchases", { date: "2026-10-02", items: [{ holdingId: b, quantity: 4, price: 550, cost: 2_200 }] })), 201);
  await call("시드 매도 B", tradesRoute.POST(post("/trades", { holdingId: b, action: "sell", quantity: 1, price: 620, date: "2026-10-03" })), 200);
  const d: Record<string, string> = {};
  for (const [key, holdingId, amount, date] of [
    ["d1", a, 1000, "2026-10-05"], ["d2", a, 2000, "2026-10-06"], ["d3", b, 3000, "2026-10-07"], ["d4", b, 4000, "2026-10-08"], ["d5", a, 500, "2026-10-09"],
  ] as const) {
    const body = await call(`시드 배당 ${key}`, dividendsRoute.POST(post("/dividends", { holdingId, amount, date })), 201);
    d[key] = String(body.id);
  }
  const k1 = await call(
    "시드 자녀 보유",
    childHoldingsRoute.POST(post(`/children/${CHILD}/holdings`, { code: "K00001", name: "자녀 종목", shares: 10, avgPrice: 50_000, currentPrice: 57_000 }), { params: Promise.resolve({ id: CHILD }) } as never),
    201
  );
  // 지난 스냅샷(수익률 계산이 읽는다) — PR-1 시절 행처럼 옛·새 컬럼이 같은 값(스냅샷 옛 컬럼은 NUMERIC 이라 int4 를 넘어도 그대로)
  await db.pool.query(
    `INSERT INTO portfolio_value_snapshots (user_id, account_id, snapshot_date, total_value, total_cost, total_value_dec, total_cost_dec, currency_code, fx_missing)
     VALUES ($1, $2, CURRENT_DATE - 10, 3000000000, 2500000000, 3000000000, 2500000000, 'KRW', false)`,
    [U1, ACC]
  );
  return { a, b, z, c, recordC: String(recC.recordId), recordB: String(recB.recordId), k1: String(k1.id), d };
}

/** 사용자 트리거(updated_at)를 잠시 끈다 — 오염 UPDATE 가 updated_at 을 바꾸지 않게 */
async function withUserTriggersOff(run: () => Promise<void>) {
  const triggers = await rowsOf(`
    SELECT tgrelid::regclass::text AS tbl, tgname FROM pg_trigger
    WHERE NOT tgisinternal
      AND tgrelid::regclass::text = ANY($1::text[])
  `, [Object.keys(LEGACY_PAIRS)]);
  for (const t of triggers) await db.pool.query(`ALTER TABLE ${t.tbl} DISABLE TRIGGER ${t.tgname}`);
  try {
    await run();
  } finally {
    for (const t of triggers) await db.pool.query(`ALTER TABLE ${t.tbl} ENABLE TRIGGER ${t.tgname}`);
  }
}

type Mode = "synced" | "wrong" | "null";
/** [표, WHERE, 값] — 다음 경로가 읽거나 고칠 행 */
type Target = [string, string, unknown[]];

/** 원화 행의 옛 컬럼이 mode 상태인지(행마다)를 고르는 조건 */
function inMode(mode: Mode, table: string) {
  const pairs = LEGACY_PAIRS[table];
  if (mode === "synced") return pairs.map(([legacy, dec]) => `${legacy} IS NOT DISTINCT FROM ${expected(table, dec)}`).join(" AND ");
  if (mode === "null") return pairs.map(([legacy]) => `${legacy} IS NULL`).join(" AND ");
  return pairs.map(([legacy, dec]) => `${legacy} IS DISTINCT FROM ${expected(table, dec)} AND ${legacy} IS NOT NULL`).join(" AND ");
}

/**
 * 원화 행 전부의 옛 컬럼을 mode 상태로 만든다. 기준 "synced" 는 L(새 값)(PR-1 이 쓰던 값), ⓐ "wrong" 은 새 값에서 계산한 틀린
 * 비NULL(L(새)*7+13 — 몇 번을 다시 오염시켜도 커지지 않는다), ⓑ "null" 은 NULL. 옛 컬럼에서 계산하지 않으므로 앞 경로가
 * 만든 행(옛 컬럼 NULL)도 같은 상태가 된다. updated_at 트리거는 끈 채로 돌려 비교를 흐리지 않는다.
 * 끝나면 원화 행 전부가 실제로 그 상태인지를 단언한다.
 */
async function contaminate(mode: Mode, label = "오염") {
  await withUserTriggersOff(async () => {
    for (const [table, pairs] of Object.entries(LEGACY_PAIRS)) {
      const value = (dec: string) =>
        mode === "null" ? "NULL" : mode === "synced" ? expected(table, dec) : `COALESCE(${expected(table, dec)}, 0) * 7 + 13`;
      const set = pairs.map(([legacy, dec]) => `${legacy} = ${value(dec)}`).join(", ");
      await db.pool.query(`UPDATE ${table} SET ${set} WHERE currency_code = mc_legacy_currency_code()`);
    }
  });
  for (const table of Object.keys(LEGACY_PAIRS)) {
    const { total, ok } = await one(
      `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE ${inMode(mode, table)})::int AS ok FROM ${table} WHERE currency_code = mc_legacy_currency_code()`
    );
    assert.equal(ok, total, `${label}: ${table} 에 ${mode} 상태가 아닌 원화 행이 있다`);
  }
}

/**
 * 쓰기 경로 직전. 앞 경로가 옛 컬럼을 쓰지 않았는지 전체 표로 확인한 뒤(assertLegacyUntouched), 원화 행 전부를 다시 mode 상태로
 * 만들고(앞 경로가 만든 NULL 행 포함), targets 의 행이 있고 그 상태인지 단언한다. 그리고 옛 컬럼 스냅샷을 찍는다 — 경로가 끝나면
 * assertStale 이 고친 행의 옛 컬럼이 이 값 그대로(새 행은 NULL)인지 본다.
 */
async function recontaminate(mode: Mode, label: string, targets: Target[]) {
  if (beforePath) await assertLegacyUntouched(`${label} 직전(앞 경로)`);
  await contaminate(mode, `${label} 직전 재오염`);
  for (const [table, where, values] of targets) {
    const { total, ok } = await one(
      `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE ${inMode(mode, table)})::int AS ok FROM ${table} WHERE (${where}) AND currency_code = mc_legacy_currency_code()`,
      values
    );
    assert.ok(Number(total) > 0, `${label}: 실행 직전 확인할 ${table} 행이 없다(${where})`);
    assert.equal(ok, total, `${label}: 실행 직전 ${table} 행이 ${mode} 상태가 아니다(${where})`);
  }
  beforePath = await legacySnapshot();
}

/** 조회 전부 — API GET, 화면 조회 함수, 서버 컴포넌트 props, 평가, 온보딩 */
async function readAll() {
  const out: Record<string, unknown> = {};
  out["GET /api/holdings"] = await call("GET holdings", holdingsRoute.GET(get("/holdings")), 200);
  out["GET /api/purchases"] = await call("GET purchases", purchasesRoute.GET(get("/purchases?limit=100")), 200);
  out["GET /api/dividends"] = await call("GET dividends", dividendsRoute.GET(get("/dividends")), 200);
  out["GET /api/children/:id/holdings"] = await call(
    "GET child holdings",
    childHoldingsRoute.GET(get(`/children/${CHILD}/holdings`), { params: Promise.resolve({ id: CHILD }) } as never),
    200
  );
  out["queries.getHoldings"] = await queries.getHoldings(U1, ACC);
  out["queries.getPurchaseRecords"] = await queries.getPurchaseRecords(U1, 100, 0, ACC);
  out["queries.getChildHoldings"] = await queries.getChildHoldings(U1, CHILD);
  out["valuation.loadValuation"] = await valuationData.loadValuation(U1, ACC, { dividends: true });
  out["onboarding"] = await onboarding.getOnboardingFacts(U1);
  const pnl = (await pnlPage.default()) as { props: Record<string, unknown> };
  out["page /dashboard/pnl props"] = { holdings: pnl.props.holdings, costBases: pnl.props.costBases, purchaseRecords: pnl.props.purchaseRecords, totalDividend: pnl.props.totalDividend };
  const dividend = (await dividendPage.default()) as { props: Record<string, unknown> };
  out["page /dashboard/dividend props"] = { holdings: dividend.props.holdings, initialDividends: dividend.props.initialDividends };
  return out;
}

/** 새 컬럼 전부(행 순서·id 와 무관하게 비교) */
async function decState() {
  const out: Record<string, unknown> = {};
  out.holdings = await rowsOf("SELECT code, shares_dec::text, current_price_dec::text FROM holdings WHERE user_id = $1 ORDER BY code", [U1]);
  out.cost_basis = await rowsOf(
    "SELECT h.code, cb.total_cost_dec::text, cb.total_shares_dec::text, cb.total_settled_krw::text FROM cost_basis cb JOIN holdings h ON h.id = cb.holding_id WHERE cb.user_id = $1 ORDER BY h.code",
    [U1]
  );
  out.purchase_records = await rowsOf("SELECT date::text, total_spent_dec::text, total_value_after::text FROM purchase_records WHERE user_id = $1 ORDER BY 1, 2", [U1]);
  out.purchase_items = await rowsOf(
    "SELECT pr.date::text, pi.code, pi.quantity_dec::text, pi.price_dec::text, pi.amount_dec::text FROM purchase_items pi JOIN purchase_records pr ON pr.id = pi.record_id WHERE pr.user_id = $1 ORDER BY 1, 2, 3",
    [U1]
  );
  out.sell_items = await rowsOf("SELECT date::text, code, quantity_dec::text, price_dec::text, amount_dec::text, removed_cost_dec::text FROM sell_items WHERE user_id = $1 ORDER BY 1, 2, 3", [U1]);
  out.dividends = await rowsOf("SELECT date::text, amount_dec::text, amount_basis, net_amount::text, source FROM dividends WHERE user_id = $1 ORDER BY 1, 2", [U1]);
  out.child_holdings = await rowsOf("SELECT code, shares_dec::text, avg_price_dec::text, current_price_dec::text FROM child_holdings WHERE user_id = $1 ORDER BY code", [U1]);
  out.snapshots = await rowsOf("SELECT snapshot_date::text, total_value_dec::text, total_cost_dec::text FROM portfolio_value_snapshots WHERE user_id = $1 ORDER BY 1", [U1]);
  return out;
}

/**
 * §3-3 변환표의 쓰기 경로를 모두 실행한다. 경로마다 응답을 모으고, 그 경로가 건드린 행의 옛 컬럼이 L(새 값)인지 본다.
 * covered 는 경로 이름 목록(표의 행이 빠지지 않았는지 마지막에 확인한다).
 */
async function runWrites(ids: Ids, mode: Mode) {
  const responses: Record<string, unknown> = {};
  const covered = new Set<string>();
  const { a, b, z, c } = ids;
  const holdingIn = "holding_id = ANY($1::uuid[])";
  // 경로를 실행하기 직전에 다시 오염시키고, 그 경로가 읽거나 고칠 행이 실제로 오염돼 있는지 단언한다
  const dirty = (label: string, targets: Target[]) => recontaminate(mode, label, targets);

  // 원화 매수(purchases POST) — 현재가 0원 종목(Z)과 현재가가 있는 종목(A), 원가 행 충돌 누적
  await dirty("원화 매수", [["holdings", "id = ANY($1::uuid[])", [[z, a]]], ["cost_basis", holdingIn, [[z, a]]]]);
  responses["원화 매수"] = await call("원화 매수", purchasesRoute.POST(post("/purchases", {
    date: "2026-11-01",
    items: [{ holdingId: z, quantity: 3, price: 10_000, cost: 30_015 }, { holdingId: a, quantity: 1, price: 1300, cost: 1300 }],
  })), 201);
  await assertStale("원화 매수", "holdings", "id = ANY($1::uuid[])", [[z, a]]);
  await assertStale("원화 매수 원가", "cost_basis", "holding_id = ANY($1::uuid[])", [[z, a]]);
  const buyRecordId = (responses["원화 매수"] as { recordId: string }).recordId;
  await assertStale("원화 매수 기록", "purchase_records", "id = $1", [buyRecordId]);
  await assertStale("원화 매수 항목", "purchase_items", "record_id = $1", [buyRecordId]);
  covered.add("원화 매수").add("원화 매수 원가");

  // 즉시 매수
  await dirty("즉시 매수", [["holdings", "id = $1", [a]], ["cost_basis", "holding_id = $1", [a]]]);
  responses["즉시 매수"] = await call("즉시 매수", tradesRoute.POST(post("/trades", { holdingId: a, action: "buy", quantity: 2, price: 1250, date: "2026-11-02" })), 200);
  await assertStale("즉시 매수", "holdings", "id = $1", [a]);
  await assertStale("즉시 매수 원가", "cost_basis", "holding_id = $1", [a]);
  await assertStale("즉시 매수 기록", "purchase_records", "user_id = $1 AND date = '2026-11-02'", [U1]);
  covered.add("즉시 매수");

  // 즉시 매도 — 판정·필터·차감, 원가 plan. 그리고 보유보다 많이 팔면 409(응답 shares)
  await dirty("즉시 매도", [["holdings", "id = $1", [b]], ["cost_basis", "holding_id = $1", [b]]]);
  responses["즉시 매도"] = await call("즉시 매도", tradesRoute.POST(post("/trades", { holdingId: b, action: "sell", quantity: 4, price: 700, date: "2026-11-03" })), 200);
  await assertStale("즉시 매도", "holdings", "id = $1", [b]);
  await assertStale("즉시 매도 원가", "cost_basis", "holding_id = $1", [b]);
  await assertStale("즉시 매도 행", "sell_items", "holding_id = $1 AND date = '2026-11-03'", [b]);
  await dirty("즉시 매도 409", [["holdings", "id = $1", [b]]]);
  responses["즉시 매도 409"] = await call("즉시 매도 409", tradesRoute.POST(post("/trades", { holdingId: b, action: "sell", quantity: 999, price: 700, date: "2026-11-03" })), 409);
  covered.add("즉시 매도");

  // 매수 삭제 — 되돌림(C), 되돌릴 수 없는 기록(B: 이후 매도 있음)은 409
  await dirty("매수 삭제", [
    ["holdings", "id = $1", [c]], ["cost_basis", "holding_id = $1", [c]],
    ["purchase_items", "record_id = $1", [ids.recordC]], ["purchase_records", "id = $1", [ids.recordC]],
  ]);
  responses["매수 삭제"] = await call(
    "매수 삭제",
    purchaseDeleteRoute.DELETE(del(`/purchases/${ids.recordC}`), { params: Promise.resolve({ id: ids.recordC }) }),
    200
  );
  await assertStale("매수 삭제", "holdings", "id = $1", [c]);
  await assertStale("매수 삭제 원가", "cost_basis", "holding_id = $1", [c]);
  await dirty("매수 삭제 409", [["holdings", "id = $1", [b]], ["purchase_items", "record_id = $1", [ids.recordB]]]);
  responses["매수 삭제 409"] = await call(
    "매수 삭제 409",
    purchaseDeleteRoute.DELETE(del(`/purchases/${ids.recordB}`), { params: Promise.resolve({ id: ids.recordB }) }),
    409
  );
  // 없는 기록은 404 — 구버전 앱(v9)은 이 문구를 그대로 보여 준다(4529e59 records.ts)
  const missing = await call(
    "매수 삭제 404",
    purchaseDeleteRoute.DELETE(del(`/purchases/${MISSING_RECORD}`), { params: Promise.resolve({ id: MISSING_RECORD }) }),
    404
  );
  assert.equal(missing.error, "매수 기록을 찾을 수 없습니다.");
  responses["매수 삭제 404"] = missing;
  covered.add("매수 삭제");

  // 가져오기 — 매수 CTE(기존 종목 A 원가 충돌 누적, 새 종목 N 원가 INSERT), 날짜 두 개(total_value_after 누적), 매도, 배당
  const items = [
    { date: "2026-11-04", code: "A00001", name: "종목 A00001", type: "매수", qty: 1, price: 1400, amount: 1400 },
    { date: "2026-11-04", code: "N00005", name: "새 종목", type: "매수", qty: 2, price: 3000, amount: 6000 },
    { date: "2026-11-05", code: "A00001", name: "종목 A00001", type: "매수", qty: 1, price: 1500, amount: 1500 },
    { date: "2026-11-06", code: "B00002", name: "종목 B00002", type: "매도", qty: 2, price: 800, amount: 1600 },
    { date: "2026-11-07", code: "A00001", name: "종목 A00001", type: "배당", qty: 0, price: 0, amount: 700 },
  ];
  // 기존 종목 A(원가 충돌 누적 bumped)·B(매도 원가 행 필터)의 보유·원가, 같은 날짜의 기존 기록이 오염된 채로 실행한다
  await dirty("가져오기", [
    ["holdings", "id = ANY($1::uuid[])", [[a, b]]], ["cost_basis", holdingIn, [[a, b]]],
    ["purchase_items", "holding_id = ANY($1::uuid[])", [[a, b]]], ["dividends", "holding_id = $1", [a]],
  ]);
  responses["가져오기"] = await call("가져오기", importRoute.POST(post("/import", { items })), 200);
  await assertStale("가져오기 매수", "holdings", "user_id = $1 AND code = ANY($2::text[])", [U1, ["A00001", "N00005", "B00002"]]);
  await assertStale("가져오기 매수 원가", "cost_basis", "holding_id IN (SELECT id FROM holdings WHERE user_id = $1 AND code = ANY($2::text[]))", [U1, ["A00001", "N00005", "B00002"]]);
  await assertStale("가져오기 기록", "purchase_records", "user_id = $1 AND date IN ('2026-11-04', '2026-11-05')", [U1]);
  await assertStale("가져오기 항목", "purchase_items", "record_id IN (SELECT id FROM purchase_records WHERE user_id = $1 AND date IN ('2026-11-04', '2026-11-05'))", [U1]);
  await assertStale("가져오기 매도", "sell_items", "user_id = $1 AND date = '2026-11-06'", [U1]);
  await assertStale("가져오기 배당", "dividends", "user_id = $1 AND date = '2026-11-07'", [U1]);
  // 같은 파일을 다시 — 중복 판정(새 컬럼 비교)으로 모두 건너뛴다
  // 중복 판정의 비교 대상(앞에서 가져온 매수·매도·배당 행)이 오염된 채로 실행한다
  await dirty("가져오기 다시(중복)", [
    ["purchase_items", "record_id IN (SELECT id FROM purchase_records WHERE user_id = $1 AND date IN ('2026-11-04', '2026-11-05'))", [U1]],
    ["purchase_records", "user_id = $1 AND date IN ('2026-11-04', '2026-11-05')", [U1]],
    ["sell_items", "user_id = $1 AND date = '2026-11-06'", [U1]],
    ["dividends", "user_id = $1 AND date = '2026-11-07'", [U1]],
    ["holdings", "id = ANY($1::uuid[])", [[a, b]]], ["cost_basis", holdingIn, [[a, b]]],
  ]);
  responses["가져오기 다시(중복)"] = await call("가져오기 다시", importRoute.POST(post("/import", { items })), 200);
  covered.add("가져오기 매수 CTE").add("가져오기 기록").add("가져오기 중복 판정").add("가져오기 매도").add("가져오기 배당");

  // 평단만 수정 — 잠근 shares_dec × 평단, 옛 원가 컬럼은 L(e)
  await dirty("평단만 수정", [["holdings", "id = $1", [a]], ["cost_basis", "holding_id = $1", [a]]]);
  responses["평단만 수정"] = await call("평단만 수정", holdingsRoute.PATCH(patch("/holdings", { id: a, avg_price: 1111 })), 200);
  await assertStale("평단만 수정 원가", "cost_basis", "holding_id = $1", [a]);
  covered.add("평단만 수정");

  // 수량 수정·보유 추가·자녀 추가(입력 상수)
  await dirty("수량 수정", [["holdings", "id = $1", [b]], ["cost_basis", "holding_id = $1", [b]]]);
  responses["수량 수정"] = await call("수량 수정", holdingsRoute.PATCH(patch("/holdings", { id: b, shares: 15, avg_price: 550 })), 200);
  await assertStale("수량 수정", "holdings", "id = $1", [b]);
  await assertStale("수량 수정 원가", "cost_basis", "holding_id = $1", [b]);
  await dirty("보유 추가", []);
  const e = await call(
    "보유 추가",
    holdingsRoute.POST(post("/holdings", { code: "E00006", name: "종목 E", category: "국내주식", sub_category: "국내ETF", shares: 4, avg_price: 700, current_price: 800 })),
    201
  );
  responses["보유 추가"] = e;
  await assertStale("보유 추가", "holdings", "id = $1", [e.id]);
  await assertStale("보유 추가 원가", "cost_basis", "holding_id = $1", [e.id]);
  await dirty("자녀 추가", [["child_holdings", "child_id = $1", [CHILD]]]);
  responses["자녀 추가"] = await call(
    "자녀 추가",
    childHoldingsRoute.POST(post(`/children/${CHILD}/holdings`, { code: "K00002", name: "자녀 종목 2", shares: 3, avgPrice: 1000, currentPrice: 1100 }), { params: Promise.resolve({ id: CHILD }) } as never),
    201
  );
  await assertStale("자녀 추가", "child_holdings", "child_id = $1 AND code = 'K00002'", [CHILD]);
  covered.add("수량 수정").add("보유 추가").add("자녀 추가");

  // 현재가
  await dirty("현재가", [["holdings", "id = $1", [a]]]);
  responses["현재가"] = await call("현재가", holdingsRoute.PATCH(patch("/holdings", { id: a, current_price: 1350 })), 200);
  await assertStale("현재가", "holdings", "id = $1", [a]);
  covered.add("현재가");

  // 자녀 수정 — 수량만 보내도 평단·현재가의 옛 컬럼이 L(새 값)으로 맞춰진다
  await dirty("자녀 수정", [["child_holdings", "id = $1", [ids.k1]]]);
  responses["자녀 수정"] = await call(
    "자녀 수정",
    childHoldingRoute.PATCH(patch(`/children/${CHILD}/holdings/${ids.k1}`, { shares: 7 }), { params: Promise.resolve({ id: CHILD, hid: ids.k1 }) } as never),
    200
  );
  await assertStale("자녀 수정", "child_holdings", "id = $1", [ids.k1]);
  covered.add("자녀 수정");

  // 배당 PUT(PATCH) — 금액 수정, 날짜만 수정(금액은 그대로 L(amount_dec)), 세전·세후 PUT(세 값 / 메모만)
  await dirty("배당 PATCH 금액", [["dividends", "id = $1", [ids.d.d1]]]);
  responses["배당 PATCH 금액"] = await call("배당 PATCH 금액", dividendsRoute.PATCH(patch("/dividends", { id: ids.d.d1, amount: 1111 })), 200);
  await assertStale("배당 PATCH 금액", "dividends", "id = $1", [ids.d.d1]);
  await dirty("배당 PATCH 날짜", [["dividends", "id = $1", [ids.d.d2]]]);
  responses["배당 PATCH 날짜"] = await call("배당 PATCH 날짜", dividendsRoute.PATCH(patch("/dividends", { id: ids.d.d2, date: "2026-10-16" })), 200);
  await assertStale("배당 PATCH 날짜", "dividends", "id = $1", [ids.d.d2]);
  await dirty("세전·세후 PATCH 세후", [["dividends", "id = $1", [ids.d.d3]]]);
  responses["세전·세후 PATCH 세후"] = await call("세전·세후 PATCH 세후", dividendsRoute.PATCH(patch("/dividends", { id: ids.d.d3, currency: "KRW", netAmount: "3333" })), 200);
  await assertStale("세전·세후 PATCH 세후", "dividends", "id = $1", [ids.d.d3]);
  await dirty("세전·세후 PATCH 메모", [["dividends", "id = $1", [ids.d.d4]]]);
  responses["세전·세후 PATCH 메모"] = await call("세전·세후 PATCH 메모", dividendsRoute.PATCH(patch("/dividends", { id: ids.d.d4, currency: "KRW", memo: "메모" })), 200);
  await assertStale("세전·세후 PATCH 메모", "dividends", "id = $1", [ids.d.d4]);
  covered.add("배당 PUT").add("세전·세후 PUT");

  // 배당 POST(덮어쓰기·추가)·batch·세전·세후 POST — 입력 상수
  await dirty("배당 POST 덮어쓰기", [["dividends", "id = $1", [ids.d.d5]]]);
  responses["배당 POST 덮어쓰기"] = await call("배당 POST 덮어쓰기", dividendsRoute.POST(post("/dividends", { holdingId: a, amount: 555, date: "2026-10-09" })), 201);
  await assertStale("배당 POST 덮어쓰기", "dividends", "id = $1", [(responses["배당 POST 덮어쓰기"] as { id: string }).id]);
  await dirty("배당 POST 추가", [["dividends", "holding_id = $1 AND date = '2026-10-09'", [a]]]);
  responses["배당 POST 추가"] = await call(
    "배당 POST 추가",
    dividendsRoute.POST(post("/dividends", { holdingId: a, amount: 556, date: "2026-10-09", mode: "add", requestKey: "contamination-add-1" })),
    201
  );
  await assertStale("배당 POST 추가", "dividends", "id = $1", [(responses["배당 POST 추가"] as { id: string }).id]);
  await dirty("배당 batch", [["dividends", "holding_id = $1", [b]]]);
  responses["배당 batch"] = await call("배당 batch", batchRoute.POST(post("/dividends/batch", { items: [{ holdingId: b, amount: 999, date: "2026-11-10", memo: "자동조회" }] })), 200);
  await assertStale("배당 batch", "dividends", "user_id = $1 AND date = '2026-11-10'", [U1]);
  await dirty("세전·세후 POST", [["dividends", "holding_id = $1", [b]]]);
  responses["세전·세후 POST"] = await call("세전·세후 POST", dividendsRoute.POST(post("/dividends", { holdingId: b, date: "2026-11-11", currency: "KRW", netAmount: "1234" })), 201);
  await assertStale("세전·세후 POST", "dividends", "user_id = $1 AND date = '2026-11-11'", [U1]);
  covered.add("배당 POST·batch·가져오기 배당");

  // 스냅샷(수익률 요약이 오늘 스냅샷을 쓰고 지난 스냅샷을 읽는다)
  // 지난 스냅샷(수익률 계산이 읽는다)과 보유·원가가 오염된 채로 오늘 스냅샷을 쓴다
  await dirty("스냅샷", [["portfolio_value_snapshots", "user_id = $1", [U1]], ["holdings", "user_id = $1", [U1]], ["cost_basis", "user_id = $1", [U1]]]);
  responses["스냅샷·수익률"] = await returns.getPortfolioReturnSummary(U1, ACC);
  await assertStale("스냅샷", "portfolio_value_snapshots", "user_id = $1 AND snapshot_date = (SELECT MAX(snapshot_date) FROM portfolio_value_snapshots WHERE user_id = $1)", [U1]);
  covered.add("스냅샷");

  return { responses, covered };
}

/** 전체 초기화(danger) — 맨 마지막(기록·원가를 지운다). 새 수량만 0 으로 맞추고 옛 수량은 그대로 둔다 */
async function runDanger(mode: Mode) {
  await recontaminate(mode, "전체 초기화", [["holdings", "user_id = $1", [U1]]]);
  const response = await call("전체 초기화", dangerPurchasesRoute.DELETE(del("/danger/purchases")), 200);
  await assertStale("전체 초기화", "holdings", "user_id = $1", [U1]);
  await assertLegacyUntouched("전체 초기화");
  return response;
}

/**
 * v9 기대값 검사(§5-5) — 구버전 앱 v9(4529e59 mobile/src/api/records.ts 의 listPurchases·listDividends)와 같은 변환으로
 * 목록 응답의 옛 필드를 읽어, DB *_dec 에서 계산한 기대값(원화 = ROUND_HALF_UP 정수, 외화 = Number(null) = 0 — 지금 계약)과
 * 행마다 같은지 본다. 원화 행의 새 값이 0 이 아니면 v9 값도 0 이 아니어야 한다(0·null 로 조용히 바뀐 값이 없다).
 * 돌려준 값은 옛 컬럼이 NULL 인 원화 행 수 — ⓑ 에서는 모든 원화 행이 그 상태여야 한다.
 */
async function assertV9Contract(label: string) {
  const purchases = await call("v9 GET purchases", purchasesRoute.GET(get("/purchases?limit=100")), 200);
  type Row = Record<string, unknown>;
  const v9Records = ((purchases.records ?? []) as Row[]).map((row) => ({
    id: row.id,
    totalSpent: Number(row.total_spent),
    items: ((row.purchase_items ?? []) as Row[]).map((item) => ({
      id: item.id, quantity: Number(item.quantity), price: Number(item.price_at_purchase), cost: Number(item.cost),
    })).sort((x, y) => (String(x.id) < String(y.id) ? -1 : 1)),
  }));
  const dividendRows = (await (await dividendsRoute.GET(get("/dividends"))).json()) as Row[];
  const v9Dividends = (Array.isArray(dividendRows) ? dividendRows : []).map((row) => ({ id: row.id, amount: Number(row.amount) }));

  const krw = (dec: string, alias = "") =>
    `CASE WHEN ${alias ? `${alias}.` : ""}currency_code = mc_legacy_currency_code() THEN ROUND(${alias ? `${alias}.` : ""}${dec})::bigint ELSE 0 END`;
  const expectedRecords = await rowsOf(
    `SELECT pr.id::text AS id, ${krw("total_spent_dec", "pr")} AS total,
            COALESCE((SELECT json_agg(json_build_object('id', pi.id, 'quantity', ${krw("quantity_dec", "pi")},
                       'price', ${krw("price_dec", "pi")}, 'cost', ${krw("amount_dec", "pi")}) ORDER BY pi.id)
                      FROM purchase_items pi WHERE pi.record_id = pr.id), '[]'::json) AS items
     FROM purchase_records pr WHERE pr.user_id = $1 AND pr.account_id = $2`,
    [U1, ACC]
  );
  const want = expectedRecords
    .map((r) => ({
      id: r.id,
      totalSpent: Number(r.total),
      items: (r.items as Row[]).map((i) => ({ id: i.id, quantity: Number(i.quantity), price: Number(i.price), cost: Number(i.cost) })),
    }))
    .sort((x, y) => (String(x.id) < String(y.id) ? -1 : 1));
  const got = [...v9Records].sort((x, y) => (String(x.id) < String(y.id) ? -1 : 1));
  assert.ok(want.length > 0, `${label}: 매수 기록이 없다`);
  assert.deepEqual(got, want, `${label}: v9 매수 목록의 옛 필드가 *_dec 기대값과 다르다`);
  const expectedDividends = await rowsOf(
    `SELECT id::text AS id, ${krw("amount_dec")} AS amount FROM dividends WHERE user_id = $1 AND account_id = $2`,
    [U1, ACC]
  );
  const wantDiv = expectedDividends.map((r) => ({ id: r.id, amount: Number(r.amount) })).sort((x, y) => (String(x.id) < String(y.id) ? -1 : 1));
  const gotDiv = [...v9Dividends].sort((x, y) => (String(x.id) < String(y.id) ? -1 : 1));
  assert.ok(wantDiv.length > 0, `${label}: 배당이 없다`);
  assert.deepEqual(gotDiv, wantDiv, `${label}: v9 배당 목록의 amount 가 *_dec 기대값과 다르다`);
  // 0·null·NaN 으로 조용히 바뀐 값이 없다 — 위 비교가 행마다 DB 기대값과 같음을 보였다. 원화 행은 모두 0 보다 큰 값이어야 한다
  // (외화 행은 지금 계약대로 Number(null) = 0).
  const krwIds = new Set((await rowsOf("SELECT id::text AS id FROM purchase_records WHERE user_id = $1 AND currency_code = mc_legacy_currency_code()", [U1])).map((r) => r.id));
  assert.ok(got.filter((r) => krwIds.has(r.id)).every((r) => Number.isFinite(r.totalSpent) && r.totalSpent > 0), `${label}: 원화 매수 합계가 0·NaN`);
  assert.ok(gotDiv.every((d) => Number.isFinite(d.amount) && d.amount > 0), `${label}: 0·NaN 배당`);
  // 옛 컬럼이 NULL 인 원화 행(PR-3b 뒤 새로 생기는 행과 같은 상태) 수 — 0007 뒤에는 옛 컬럼이 없어 세지 않는다
  if ((await legacyColumnState(db.pool)) === "dropped") {
    return { records: 0, items: 0, dividends: 0, totalRecords: want.length, totalDividends: wantDiv.length };
  }
  const nulls = await one(
    `SELECT (SELECT COUNT(*)::int FROM purchase_records WHERE user_id = $1 AND currency_code = mc_legacy_currency_code() AND total_spent IS NULL) AS records,
            (SELECT COUNT(*)::int FROM purchase_items pi JOIN purchase_records pr ON pr.id = pi.record_id
              WHERE pr.user_id = $1 AND pi.currency_code = mc_legacy_currency_code() AND pi.quantity IS NULL AND pi.cost IS NULL) AS items,
            (SELECT COUNT(*)::int FROM dividends WHERE user_id = $1 AND currency_code = mc_legacy_currency_code() AND amount IS NULL) AS dividends`,
    [U1]
  );
  return { records: Number(nulls.records), items: Number(nulls.items), dividends: Number(nulls.dividends), totalRecords: want.length, totalDividends: wantDiv.length };
}

/** §3-3 변환표의 행(경로) — 오염 테스트가 하나도 빠뜨리지 않는지 본다 */
const PLAN_PATHS = [
  "원화 매수", "원화 매수 원가", "즉시 매수", "즉시 매도", "매수 삭제", "가져오기 매수 CTE", "가져오기 기록", "가져오기 중복 판정",
  "가져오기 매도", "평단만 수정", "수량 수정", "보유 추가", "자녀 추가", "자녀 수정", "배당 PUT", "세전·세후 PUT",
  "배당 POST·batch·가져오기 배당", "가져오기 배당", "전체 초기화", "스냅샷", "현재가",
];

type Run = {
  before: unknown;
  afterContamination: unknown;
  beforeRaw: unknown;
  afterContaminationRaw: unknown;
  writes: unknown;
  afterWrites: unknown;
  dec: unknown;
  danger: unknown;
  decAfterDanger: unknown;
  readsAfterDanger: unknown;
  /** v9 기대값 검사에서 옛 컬럼이 NULL 이던 원화 행 수(기준 실행은 섞인 상태, ⓑ 는 전부 NULL 인 상태의 검사) */
  v9Nulls: Awaited<ReturnType<typeof assertV9Contract>>;
};

async function scenario(mode: Mode): Promise<Run> {
  beforePath = null;
  await resetUser();
  const ids = await seed();
  const beforeReads = await readAll();
  await contaminate(mode, "시드 직후 오염");
  const afterReads = await readAll();
  const { responses, covered } = await runWrites(ids, mode);
  await assertLegacyUntouched("마지막 경로");
  const afterWrites = await readAll();
  const dec = await decState();
  // v9 기대값: 쓰기 경로를 모두 지난 뒤(오염된 행 + 마지막 경로들이 만든 옛 컬럼 NULL 행이 섞인 상태)와, 원화 행 전부를 다시 mode 로
  await assertV9Contract(`${mode} 쓰기 뒤`);
  await contaminate(mode, "v9 검사 전 재오염");
  const v9AfterRecontaminate = await assertV9Contract(`${mode} 재오염 뒤`);
  let v9Mixed: Awaited<ReturnType<typeof assertV9Contract>> | null = null;
  if (mode === "synced") {
    // PR-3b 배포 뒤 운영과 같은 섞인 상태: 기존 행은 옛 = L(새), 배포 뒤 새로 생긴 행(여기서는 11월 4일 이후 기록·11월 7일 이후 배당)은 옛 NULL
    await withUserTriggersOff(async () => {
      await db.pool.query("UPDATE purchase_records SET total_spent = NULL WHERE user_id = $1 AND date >= '2026-11-04'", [U1]);
      await db.pool.query(
        "UPDATE purchase_items SET quantity = NULL, price_at_purchase = NULL, cost = NULL WHERE record_id IN (SELECT id FROM purchase_records WHERE user_id = $1 AND date >= '2026-11-04')",
        [U1]
      );
      await db.pool.query("UPDATE dividends SET amount = NULL WHERE user_id = $1 AND date >= '2026-11-07'", [U1]);
    });
    v9Mixed = await assertV9Contract("synced 혼합(기존 행 L(새) + 새 행 NULL)");
    await contaminate(mode, "혼합 뒤 되돌림");
  }
  if (mode === "null") {
    assert.deepEqual(
      [v9AfterRecontaminate.records, v9AfterRecontaminate.dividends],
      [v9AfterRecontaminate.totalRecords, v9AfterRecontaminate.totalDividends],
      "ⓑ: v9 검사 대상의 원화 행 옛 컬럼이 모두 NULL"
    );
  }
  beforePath = await legacySnapshot();
  const danger = await runDanger(mode);
  covered.add("전체 초기화");
  const missing = PLAN_PATHS.filter((path) => !covered.has(path));
  assert.deepEqual(missing, [], "§3-3 경로 중 실행하지 않은 것");
  return {
    before: normalize(beforeReads),
    afterContamination: normalize(afterReads),
    beforeRaw: normalize(beforeReads, true),
    afterContaminationRaw: normalize(afterReads, true),
    writes: normalize(responses),
    afterWrites: normalize(afterWrites),
    dec: normalize(dec),
    danger: normalize(danger),
    decAfterDanger: normalize(await decState()),
    readsAfterDanger: normalize(await readAll()),
    v9Nulls: v9Mixed ?? v9AfterRecontaminate,
  };
}

function assertSameAsClean(run: Run, clean: Run, label: string) {
  // 1) 오염 직후 조회 = 오염 전(같은 실행 — id·시각까지 같다)
  assert.deepEqual(run.afterContaminationRaw, run.beforeRaw, `${label}: 오염 직후 조회가 오염 전과 다르다`);
  // 2) 시드 조회도 깨끗한 실행과 같다(같은 시드)
  assert.deepEqual(run.before, clean.before, `${label}: 시드 조회가 깨끗한 실행과 다르다`);
  // 3) 쓰기 응답·쓰기 뒤 조회·새 컬럼 = 깨끗한 실행
  const writes = run.writes as Record<string, unknown>;
  const cleanWrites = clean.writes as Record<string, unknown>;
  assert.deepEqual(Object.keys(writes).sort(), Object.keys(cleanWrites).sort());
  for (const key of Object.keys(cleanWrites)) assert.deepEqual(writes[key], cleanWrites[key], `${label}: 쓰기 응답 "${key}"`);
  const reads = run.afterWrites as Record<string, unknown>;
  const cleanReads = clean.afterWrites as Record<string, unknown>;
  for (const key of Object.keys(cleanReads)) assert.deepEqual(reads[key], cleanReads[key], `${label}: 쓰기 뒤 조회 "${key}"`);
  const dec = run.dec as Record<string, unknown>;
  const cleanDec = clean.dec as Record<string, unknown>;
  for (const key of Object.keys(cleanDec)) assert.deepEqual(dec[key], cleanDec[key], `${label}: 쓰기 뒤 새 컬럼 ${key}`);
  assert.deepEqual(run.danger, clean.danger, `${label}: 전체 초기화 응답`);
  assert.deepEqual(run.decAfterDanger, clean.decAfterDanger, `${label}: 전체 초기화 뒤 새 컬럼`);
  const afterDanger = run.readsAfterDanger as Record<string, unknown>;
  const cleanAfterDanger = clean.readsAfterDanger as Record<string, unknown>;
  for (const key of Object.keys(cleanAfterDanger)) assert.deepEqual(afterDanger[key], cleanAfterDanger[key], `${label}: 전체 초기화 뒤 조회 "${key}"`);
}

let clean: Run | null = null;

test("동기화 트리거·함수가 없고(0005) 실제 0006 이 적용돼 있다(CHECK 0개·DEFAULT 없음·스냅샷 NULL 허용)", { skip }, async () => {
  const state = await one(
    `SELECT (SELECT COUNT(*)::int FROM pg_trigger WHERE tgname LIKE 'trg_mc_sync_%') AS triggers,
            (SELECT COUNT(*)::int FROM pg_proc WHERE proname LIKE 'mc_sync_%_legacy') AS functions,
            (SELECT max(version) FROM schema_migrations) AS version,
            (SELECT COUNT(*)::int FROM pg_constraint WHERE conname LIKE '%\\_legacy\\_values\\_present') AS checks,
            (SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'portfolio_value_snapshots' AND column_name = 'total_value') AS snapshot_nullable,
            (SELECT column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'holdings' AND column_name = 'shares') AS shares_default`
  );
  assert.deepEqual(state, { triggers: 0, functions: 0, version: "0006", checks: 0, snapshot_nullable: "YES", shares_default: null });
});

test("기준 \"synced\": 원화 행 옛 컬럼 = L(새 값)(PR-1 시절 행) — 쓰기 경로마다 옛 컬럼은 직전 값 그대로, 새 행은 NULL", { skip }, async () => {
  clean = await scenario("synced");
  // 시드 응답이 실제 값을 담고 있는지(빈 비교가 아닌지)
  const holdings = (clean.before as Record<string, unknown>)["GET /api/holdings"] as Record<string, unknown>[];
  assert.ok(holdings.some((h) => h.code === "A00001" && h.shares === 10 && h.current_price === 1200));
  const purchases = (clean.afterWrites as Record<string, { records: Record<string, unknown>[] }>)["GET /api/purchases"].records;
  assert.ok(purchases.some((r) => r.total_spent === 31_315), "원화 매수 기록 total_spent(30015 + 1300)");
  // 섞인 상태(기존 행 L(새) + 새 행 NULL)로 v9 검사를 했다 — 두 종류가 모두 있었다
  const m = clean.v9Nulls;
  assert.ok(m.records > 0 && m.records < m.totalRecords, `옛 total_spent NULL 기록과 아닌 기록이 섞여 있었다: ${JSON.stringify(m)}`);
  assert.ok(m.items > 0 && m.dividends > 0 && m.dividends < m.totalDividends, `옛 값 NULL 항목·배당이 섞여 있었다: ${JSON.stringify(m)}`);
});

test("ⓐ 틀린 비NULL(옛 = L(새)*7+13, 경로마다 재오염): 조회·쓰기 결과가 기준 실행과 같고 옛 컬럼은 오염된 값 그대로", { skip }, async () => {
  assert.ok(clean, "기준 실행이 먼저 돌아야 한다");
  const run = await scenario("wrong");
  assertSameAsClean(run, clean!, "ⓐ");
});

test("ⓑ NULL(옛 = NULL — PR-3b 뒤 새 행과 같은 상태, 경로마다 재오염): 조회·쓰기 결과가 기준 실행과 같고 옛 컬럼은 NULL 그대로", { skip }, async () => {
  assert.ok(clean, "기준 실행이 먼저 돌아야 한다");
  const run = await scenario("null");
  assertSameAsClean(run, clean!, "ⓑ");
  assert.ok(run.v9Nulls.records > 0 && run.v9Nulls.items > 0 && run.v9Nulls.dividends > 0, "옛 컬럼 NULL 원화 행으로 v9 검사를 했다");
});

test("0007 적용 뒤(실제 0007 up): 같은 DB 의 조회(GET·화면 조회 함수·서버 컴포넌트 props·평가)가 0007 전과 같고 v9 기대값도 같다 — 응답 계약 불변", { skip }, async () => {
  // 오염된(ⓑ NULL) 행과 PR-3b 가 만든 새 행이 섞인 상태에서 옛 컬럼을 지운다 — 앱이 옛 컬럼을 읽지 않으므로 아무것도 바뀌지 않아야 한다
  beforePath = null;
  await resetUser();
  const ids = await seed();
  await contaminate("null", "0007 전 오염");
  await runWrites(ids, "null");
  const before = normalize(await readAll(), true);
  const v9Before = await assertV9Contract("0007 전");
  const client = await db.pool.connect();
  try {
    await migrateUp(client, { to: "0007", log: () => {} });
    try {
      assert.equal(await legacyColumnState(db.pool), "dropped", "0007 뒤 옛 컬럼 16개 없음");
      assert.deepEqual(normalize(await readAll(), true), before, "0007 뒤 조회가 0007 전과 다르다");
      const v9After = await assertV9Contract("0007 뒤");
      assert.deepEqual([v9After.totalRecords, v9After.totalDividends], [v9Before.totalRecords, v9Before.totalDividends]);
    } finally {
      await migrateDown(client, "0007", { log: () => {} });
    }
  } finally {
    client.release();
  }
  assert.equal(await legacyColumnState(db.pool), "present", "0007 down 뒤 옛 컬럼 16개(빈 컬럼)");
});
