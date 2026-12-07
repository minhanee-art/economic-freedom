// 옛 INTEGER 컬럼 오염 테스트(PR-1, PLAN-legacy-cols v2.1 §5-5) — 옛 컬럼 값이 무엇이든 앱 동작이 바뀌지 않는지 본다.
//
// 같은 시드 → (오염) → 같은 쓰기 경로(§3-3 변환표 전부)를 세 번 실행해 비교한다.
//   - 깨끗한 실행: 오염 없음(기준)
//   - ⓐ "틀린 비NULL": 0003 제약(*_legacy_values_present)을 그대로 두고 원화 행의 옛 컬럼을 L(새 값)*7+13 으로 바꾼다
//   - ⓑ "NULL": 테스트 DB 에 0006 상당(CHECK 7개·DEFAULT 0·스냅샷 NOT NULL 해제)을 적용하고 원화 행의 옛 컬럼을 NULL 로 바꾼다
// 확인
//   1) 오염 직후 모든 조회(GET API·화면 조회 함수·서버 컴포넌트 props·평가)가 오염 전과 같다
//   2) 쓰기 경로를 모두 실행한 뒤 응답·조회·*_dec 가 깨끗한 실행과 같다. 오염 실행은 경로마다 실행 직전에 원화 행 전부를
//      다시 오염시키고, 그 경로가 읽거나 고칠 행(중복 판정의 비교 대상 포함)이 실제로 오염돼 있는지 단언한 뒤 실행한다
//      — 앞 경로가 복구한 행을 뒤 경로가 읽어 옛 컬럼 읽기가 숨지 않게(recontaminate)
//   3) 쓰기 경로마다 그 경로가 건드린 행의 옛 컬럼이 L(새 값) = CASE WHEN abs(ROUND(dec)) <= 2147483647 THEN ROUND(dec)::int END
//      으로 돌아와 있다(src/lib/legacy-contract.ts)
// 동기화 트리거(trg_mc_sync_*)는 끈 채로 돌린다 — 켜 두면 옛 값 오염이 새 값으로 복사된다(0001 트리거는 옛→새 방향).
// 라우트는 풀의 다른 연결에서 실행되므로 일회용 테스트 DB 에서 커밋된 상태로 끄고 끝나면 다시 켠다(dual-write.db.test.ts 와 같다).
// TEST_DATABASE_URL 이 없으면 전체를 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import test, { after, before, mock } from "node:test";

import { authRequest } from "@/test/api-helpers";
import { applyTestSchema, createPgTestDb, type PgTestDb } from "@/test/pg-sql";

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString ? false : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const U1 = "eeeeeeee-0000-4000-8000-000000000001";
const ACC = "eeeeeeee-0000-4000-8000-0000000000a1";
const CHILD = "eeeeeeee-0000-4000-8000-0000000000c1";
const URL_BASE = "https://pension.test/api";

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
  queries = await import("@/lib/queries");
  valuationData = await import("@/lib/valuation-data");
  onboarding = await import("@/lib/onboarding");
  pnlPage = await import("@/app/dashboard/pnl/page");
  dividendPage = await import("@/app/dashboard/dividend/page");
  await setSyncTriggers(false);
});

after(async () => {
  if (previousFlag === undefined) delete process.env.FOREIGN_WRITES_ENABLED;
  else process.env.FOREIGN_WRITES_ENABLED = previousFlag;
  if (!db) return;
  await setSyncTriggers(true).catch(() => undefined);
  await db.pool.end();
});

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

/**
 * 조건에 맞는 행이 있고, 그 행들의 옛 컬럼이 모두 L(새 값)인지. cols 를 주면 그 옛 컬럼만 본다.
 * 표가 portfolio_value_snapshots 면 옛 컬럼이 NUMERIC 이라 int4 범위 제한 없이 새 값 그대로 비교한다(expected).
 */
async function assertSynced(label: string, table: string, where: string, values: unknown[] = [], cols?: string[]) {
  const pairs = LEGACY_PAIRS[table].filter(([legacy]) => !cols || cols.includes(legacy));
  const matched = await one(`SELECT COUNT(*)::int AS n FROM ${table} WHERE ${where}`, values);
  assert.ok(Number(matched.n) > 0, `${label}: ${table} 에서 확인할 행이 없다(${where})`);
  const cond = pairs.map(([legacy, dec]) => `${legacy} IS DISTINCT FROM ${expected(table, dec)}`).join(" OR ");
  const bad = await rowsOf(
    `SELECT ${pairs.map(([legacy, dec]) => `${legacy}::text AS ${legacy}, ${dec}::text AS ${dec}`).join(", ")} FROM ${table} WHERE (${where}) AND (${cond})`,
    values
  );
  assert.deepEqual(bad, [], `${label}: ${table} 옛 컬럼이 L(새 값)이 아니다`);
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
  // 지난 스냅샷(수익률 계산이 읽는다) — 옛·새 컬럼이 같은 값
  await db.pool.query(
    `INSERT INTO portfolio_value_snapshots (user_id, account_id, snapshot_date, total_value, total_cost, total_value_dec, total_cost_dec, currency_code, fx_missing)
     VALUES ($1, $2, CURRENT_DATE - 10, 3000000000, 2500000000, 3000000000, 2500000000, 'KRW', false)`,
    [U1, ACC]
  );
  // 스냅샷 옛 컬럼은 NUMERIC 이라 int4(21억)를 넘는 값도 그대로가 기대값이다 — L(e)를 쓰면 NULL 을 기대해 여기서 실패한다
  await assertSynced("시드 스냅샷(int4 초과)", "portfolio_value_snapshots", "user_id = $1 AND total_value_dec > 2147483647", [U1]);
  return { a, b, z, c, recordC: String(recC.recordId), recordB: String(recB.recordId), k1: String(k1.id), d };
}

/** 동기화 외의 사용자 트리거(updated_at)를 잠시 끈다 — 오염 UPDATE 가 updated_at 을 바꾸지 않게 */
async function withUserTriggersOff(run: () => Promise<void>) {
  const triggers = await rowsOf(`
    SELECT tgrelid::regclass::text AS tbl, tgname FROM pg_trigger
    WHERE NOT tgisinternal AND tgname NOT LIKE 'trg_mc_sync_%'
      AND tgrelid::regclass::text = ANY($1::text[])
  `, [Object.keys(LEGACY_PAIRS)]);
  for (const t of triggers) await db.pool.query(`ALTER TABLE ${t.tbl} DISABLE TRIGGER ${t.tgname}`);
  try {
    await run();
  } finally {
    for (const t of triggers) await db.pool.query(`ALTER TABLE ${t.tbl} ENABLE TRIGGER ${t.tgname}`);
  }
}

/**
 * 원화 행 전부의 옛 컬럼을 오염시킨다. ⓐ "wrong" 은 새 값에서 계산한 틀린 비NULL(L(새)*7+13 — 0003 CHECK 의 NOT NULL 을
 * 지키고, 몇 번을 다시 오염시켜도 커지지 않는다), ⓑ "null" 은 NULL. 옛 컬럼에서 계산하지 않으므로 앞 경로가 L(새 값)으로
 * 복구한 행도 다시 틀린 값이 된다. updated_at 트리거는 끈 채로 돌려 비교를 흐리지 않는다.
 * 끝나면 원화 행 전부(특히 다음 경로가 읽거나 고칠 행)가 실제로 오염돼 있는지(옛 ≠ L(새))를 단언한다.
 */
async function contaminate(mode: "wrong" | "null", label = "오염") {
  await withUserTriggersOff(async () => {
    for (const [table, pairs] of Object.entries(LEGACY_PAIRS)) {
      const set = pairs.map(([legacy, dec]) => (mode === "null" ? `${legacy} = NULL` : `${legacy} = COALESCE(${expected(table, dec)}, 0) * 7 + 13`)).join(", ");
      await db.pool.query(`UPDATE ${table} SET ${set} WHERE currency_code = mc_legacy_currency_code()`);
    }
  });
  // 정말 오염됐는지(원화 행의 옛 컬럼이 하나도 빠짐없이 ≠ L(새))
  for (const [table, pairs] of Object.entries(LEGACY_PAIRS)) {
    const cond = pairs.map(([legacy, dec]) => `${legacy} IS DISTINCT FROM ${expected(table, dec)}`).join(" AND ");
    const { total, dirty } = await one(
      `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE ${cond})::int AS dirty FROM ${table} WHERE currency_code = mc_legacy_currency_code()`
    );
    assert.equal(dirty, total, `${label}: ${table} 에 오염되지 않은 원화 행이 있다`);
  }
}

type Mode = "clean" | "wrong" | "null";
/** [표, WHERE, 값] — 다음 경로가 읽거나 고칠 행 */
type Target = [string, string, unknown[]];

/**
 * 쓰기 경로 직전의 재오염. 깨끗한 실행에서는 아무것도 하지 않는다. 오염 실행에서는 원화 행 전부를 다시 오염시키고
 * (앞 경로가 L(새 값)으로 복구한 행 포함), targets 의 행이 있고 그 옛 컬럼이 모두 L(새 값)과 다른지 단언한다.
 * 경로가 건드리지 않은 행은 오염된 채 남는다 — 비교는 응답·조회(새 컬럼만 읽는다)·*_dec 와, 경로마다 그 경로가 건드린 행의
 * 옛 컬럼(assertSynced)만 보므로 그 차이로 헐거워지거나 깨지지 않는다.
 */
async function recontaminate(mode: Mode, label: string, targets: Target[]) {
  if (mode === "clean") return;
  await contaminate(mode, `${label} 직전 재오염`);
  for (const [table, where, values] of targets) {
    const cond = LEGACY_PAIRS[table].map(([legacy, dec]) => `${legacy} IS DISTINCT FROM ${expected(table, dec)}`).join(" AND ");
    const { total, dirty } = await one(
      `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE ${cond})::int AS dirty FROM ${table} WHERE (${where}) AND currency_code = mc_legacy_currency_code()`,
      values
    );
    assert.ok(Number(total) > 0, `${label}: 실행 직전 오염을 확인할 ${table} 행이 없다(${where})`);
    assert.equal(dirty, total, `${label}: 실행 직전 ${table} 행이 오염돼 있지 않다(${where})`);
  }
}

/** 0006 상당 — CHECK 7개, DEFAULT 0, 스냅샷 NOT NULL 해제(행 값은 바꾸지 않는다) */
async function applyMigration0006Equivalent() {
  const checks = await rowsOf(`SELECT conrelid::regclass::text AS tbl, conname FROM pg_constraint WHERE conname LIKE '%\\_legacy\\_values\\_present'`);
  assert.equal(checks.length, 7, "0003 CHECK 7개");
  for (const c of checks) await db.pool.query(`ALTER TABLE ${c.tbl} DROP CONSTRAINT ${c.conname}`);
  for (const [table, cols] of [
    ["holdings", ["shares", "current_price"]], ["cost_basis", ["total_cost", "total_shares"]], ["purchase_records", ["total_spent"]],
    ["child_holdings", ["shares", "avg_price", "current_price"]], ["portfolio_value_snapshots", ["total_value", "total_cost"]],
  ] as const) {
    for (const col of cols) await db.pool.query(`ALTER TABLE ${table} ALTER COLUMN ${col} DROP DEFAULT`);
  }
  await db.pool.query("ALTER TABLE portfolio_value_snapshots ALTER COLUMN total_value DROP NOT NULL, ALTER COLUMN total_cost DROP NOT NULL");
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
  await assertSynced("원화 매수", "holdings", "id = ANY($1::uuid[])", [[z, a]]);
  await assertSynced("원화 매수 원가", "cost_basis", "holding_id = ANY($1::uuid[])", [[z, a]]);
  const buyRecordId = (responses["원화 매수"] as { recordId: string }).recordId;
  await assertSynced("원화 매수 기록", "purchase_records", "id = $1", [buyRecordId]);
  await assertSynced("원화 매수 항목", "purchase_items", "record_id = $1", [buyRecordId]);
  covered.add("원화 매수").add("원화 매수 원가");

  // 즉시 매수
  await dirty("즉시 매수", [["holdings", "id = $1", [a]], ["cost_basis", "holding_id = $1", [a]]]);
  responses["즉시 매수"] = await call("즉시 매수", tradesRoute.POST(post("/trades", { holdingId: a, action: "buy", quantity: 2, price: 1250, date: "2026-11-02" })), 200);
  await assertSynced("즉시 매수", "holdings", "id = $1", [a]);
  await assertSynced("즉시 매수 원가", "cost_basis", "holding_id = $1", [a]);
  await assertSynced("즉시 매수 기록", "purchase_records", "user_id = $1 AND date = '2026-11-02'", [U1]);
  covered.add("즉시 매수");

  // 즉시 매도 — 판정·필터·차감, 원가 plan. 그리고 보유보다 많이 팔면 409(응답 shares)
  await dirty("즉시 매도", [["holdings", "id = $1", [b]], ["cost_basis", "holding_id = $1", [b]]]);
  responses["즉시 매도"] = await call("즉시 매도", tradesRoute.POST(post("/trades", { holdingId: b, action: "sell", quantity: 4, price: 700, date: "2026-11-03" })), 200);
  await assertSynced("즉시 매도", "holdings", "id = $1", [b]);
  await assertSynced("즉시 매도 원가", "cost_basis", "holding_id = $1", [b]);
  await assertSynced("즉시 매도 행", "sell_items", "holding_id = $1 AND date = '2026-11-03'", [b]);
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
  await assertSynced("매수 삭제", "holdings", "id = $1", [c], ["shares"]);
  await assertSynced("매수 삭제 원가", "cost_basis", "holding_id = $1", [c]);
  await dirty("매수 삭제 409", [["holdings", "id = $1", [b]], ["purchase_items", "record_id = $1", [ids.recordB]]]);
  responses["매수 삭제 409"] = await call(
    "매수 삭제 409",
    purchaseDeleteRoute.DELETE(del(`/purchases/${ids.recordB}`), { params: Promise.resolve({ id: ids.recordB }) }),
    409
  );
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
  await assertSynced("가져오기 매수", "holdings", "user_id = $1 AND code = ANY($2::text[])", [U1, ["A00001", "N00005", "B00002"]], ["shares"]);
  await assertSynced("가져오기 매수 원가", "cost_basis", "holding_id IN (SELECT id FROM holdings WHERE user_id = $1 AND code = ANY($2::text[]))", [U1, ["A00001", "N00005", "B00002"]]);
  await assertSynced("가져오기 기록", "purchase_records", "user_id = $1 AND date IN ('2026-11-04', '2026-11-05')", [U1]);
  await assertSynced("가져오기 항목", "purchase_items", "record_id IN (SELECT id FROM purchase_records WHERE user_id = $1 AND date IN ('2026-11-04', '2026-11-05'))", [U1]);
  await assertSynced("가져오기 매도", "sell_items", "user_id = $1 AND date = '2026-11-06'", [U1]);
  await assertSynced("가져오기 배당", "dividends", "user_id = $1 AND date = '2026-11-07'", [U1]);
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
  await assertSynced("평단만 수정 원가", "cost_basis", "holding_id = $1", [a]);
  covered.add("평단만 수정");

  // 수량 수정·보유 추가·자녀 추가(입력 상수)
  await dirty("수량 수정", [["holdings", "id = $1", [b]], ["cost_basis", "holding_id = $1", [b]]]);
  responses["수량 수정"] = await call("수량 수정", holdingsRoute.PATCH(patch("/holdings", { id: b, shares: 15, avg_price: 550 })), 200);
  await assertSynced("수량 수정", "holdings", "id = $1", [b], ["shares"]);
  await assertSynced("수량 수정 원가", "cost_basis", "holding_id = $1", [b]);
  await dirty("보유 추가", []);
  const e = await call(
    "보유 추가",
    holdingsRoute.POST(post("/holdings", { code: "E00006", name: "종목 E", category: "국내주식", sub_category: "국내ETF", shares: 4, avg_price: 700, current_price: 800 })),
    201
  );
  responses["보유 추가"] = e;
  await assertSynced("보유 추가", "holdings", "id = $1", [e.id]);
  await assertSynced("보유 추가 원가", "cost_basis", "holding_id = $1", [e.id]);
  await dirty("자녀 추가", [["child_holdings", "child_id = $1", [CHILD]]]);
  responses["자녀 추가"] = await call(
    "자녀 추가",
    childHoldingsRoute.POST(post(`/children/${CHILD}/holdings`, { code: "K00002", name: "자녀 종목 2", shares: 3, avgPrice: 1000, currentPrice: 1100 }), { params: Promise.resolve({ id: CHILD }) } as never),
    201
  );
  await assertSynced("자녀 추가", "child_holdings", "child_id = $1 AND code = 'K00002'", [CHILD]);
  covered.add("수량 수정").add("보유 추가").add("자녀 추가");

  // 현재가
  await dirty("현재가", [["holdings", "id = $1", [a]]]);
  responses["현재가"] = await call("현재가", holdingsRoute.PATCH(patch("/holdings", { id: a, current_price: 1350 })), 200);
  await assertSynced("현재가", "holdings", "id = $1", [a], ["current_price"]);
  covered.add("현재가");

  // 자녀 수정 — 수량만 보내도 평단·현재가의 옛 컬럼이 L(새 값)으로 맞춰진다
  await dirty("자녀 수정", [["child_holdings", "id = $1", [ids.k1]]]);
  responses["자녀 수정"] = await call(
    "자녀 수정",
    childHoldingRoute.PATCH(patch(`/children/${CHILD}/holdings/${ids.k1}`, { shares: 7 }), { params: Promise.resolve({ id: CHILD, hid: ids.k1 }) } as never),
    200
  );
  await assertSynced("자녀 수정", "child_holdings", "id = $1", [ids.k1]);
  covered.add("자녀 수정");

  // 배당 PUT(PATCH) — 금액 수정, 날짜만 수정(금액은 그대로 L(amount_dec)), 세전·세후 PUT(세 값 / 메모만)
  await dirty("배당 PATCH 금액", [["dividends", "id = $1", [ids.d.d1]]]);
  responses["배당 PATCH 금액"] = await call("배당 PATCH 금액", dividendsRoute.PATCH(patch("/dividends", { id: ids.d.d1, amount: 1111 })), 200);
  await assertSynced("배당 PATCH 금액", "dividends", "id = $1", [ids.d.d1]);
  await dirty("배당 PATCH 날짜", [["dividends", "id = $1", [ids.d.d2]]]);
  responses["배당 PATCH 날짜"] = await call("배당 PATCH 날짜", dividendsRoute.PATCH(patch("/dividends", { id: ids.d.d2, date: "2026-10-16" })), 200);
  await assertSynced("배당 PATCH 날짜", "dividends", "id = $1", [ids.d.d2]);
  await dirty("세전·세후 PATCH 세후", [["dividends", "id = $1", [ids.d.d3]]]);
  responses["세전·세후 PATCH 세후"] = await call("세전·세후 PATCH 세후", dividendsRoute.PATCH(patch("/dividends", { id: ids.d.d3, currency: "KRW", netAmount: "3333" })), 200);
  await assertSynced("세전·세후 PATCH 세후", "dividends", "id = $1", [ids.d.d3]);
  await dirty("세전·세후 PATCH 메모", [["dividends", "id = $1", [ids.d.d4]]]);
  responses["세전·세후 PATCH 메모"] = await call("세전·세후 PATCH 메모", dividendsRoute.PATCH(patch("/dividends", { id: ids.d.d4, currency: "KRW", memo: "메모" })), 200);
  await assertSynced("세전·세후 PATCH 메모", "dividends", "id = $1", [ids.d.d4]);
  covered.add("배당 PUT").add("세전·세후 PUT");

  // 배당 POST(덮어쓰기·추가)·batch·세전·세후 POST — 입력 상수
  await dirty("배당 POST 덮어쓰기", [["dividends", "id = $1", [ids.d.d5]]]);
  responses["배당 POST 덮어쓰기"] = await call("배당 POST 덮어쓰기", dividendsRoute.POST(post("/dividends", { holdingId: a, amount: 555, date: "2026-10-09" })), 201);
  await assertSynced("배당 POST 덮어쓰기", "dividends", "id = $1", [(responses["배당 POST 덮어쓰기"] as { id: string }).id]);
  await dirty("배당 POST 추가", [["dividends", "holding_id = $1 AND date = '2026-10-09'", [a]]]);
  responses["배당 POST 추가"] = await call(
    "배당 POST 추가",
    dividendsRoute.POST(post("/dividends", { holdingId: a, amount: 556, date: "2026-10-09", mode: "add", requestKey: "contamination-add-1" })),
    201
  );
  await assertSynced("배당 POST 추가", "dividends", "id = $1", [(responses["배당 POST 추가"] as { id: string }).id]);
  await dirty("배당 batch", [["dividends", "holding_id = $1", [b]]]);
  responses["배당 batch"] = await call("배당 batch", batchRoute.POST(post("/dividends/batch", { items: [{ holdingId: b, amount: 999, date: "2026-11-10", memo: "자동조회" }] })), 200);
  await assertSynced("배당 batch", "dividends", "user_id = $1 AND date = '2026-11-10'", [U1]);
  await dirty("세전·세후 POST", [["dividends", "holding_id = $1", [b]]]);
  responses["세전·세후 POST"] = await call("세전·세후 POST", dividendsRoute.POST(post("/dividends", { holdingId: b, date: "2026-11-11", currency: "KRW", netAmount: "1234" })), 201);
  await assertSynced("세전·세후 POST", "dividends", "user_id = $1 AND date = '2026-11-11'", [U1]);
  covered.add("배당 POST·batch·가져오기 배당");

  // 스냅샷(수익률 요약이 오늘 스냅샷을 쓰고 지난 스냅샷을 읽는다)
  // 지난 스냅샷(수익률 계산이 읽는다)과 보유·원가가 오염된 채로 오늘 스냅샷을 쓴다
  await dirty("스냅샷", [["portfolio_value_snapshots", "user_id = $1", [U1]], ["holdings", "user_id = $1", [U1]], ["cost_basis", "user_id = $1", [U1]]]);
  responses["스냅샷·수익률"] = await returns.getPortfolioReturnSummary(U1, ACC);
  await assertSynced("스냅샷", "portfolio_value_snapshots", "user_id = $1 AND snapshot_date = (SELECT MAX(snapshot_date) FROM portfolio_value_snapshots WHERE user_id = $1)", [U1]);
  covered.add("스냅샷");

  return { responses, covered };
}

/** 전체 초기화(danger) — 맨 마지막(기록·원가를 지운다). 원화 보유의 옛 수량은 0 */
async function runDanger(mode: Mode) {
  await recontaminate(mode, "전체 초기화", [["holdings", "user_id = $1", [U1]]]);
  const response = await call("전체 초기화", dangerPurchasesRoute.DELETE(del("/danger/purchases")), 200);
  await assertSynced("전체 초기화", "holdings", "user_id = $1", [U1], ["shares"]);
  return response;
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
};

async function scenario(mode: Mode): Promise<Run> {
  await resetUser();
  const ids = await seed();
  const beforeReads = await readAll();
  if (mode !== "clean") await contaminate(mode, "시드 직후 오염");
  const afterReads = await readAll();
  const { responses, covered } = await runWrites(ids, mode);
  const afterWrites = await readAll();
  const dec = await decState();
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

test("동기화 트리거 8개가 모두 꺼져 있다", { skip }, async () => {
  const { n } = await one("SELECT COUNT(*)::int AS n FROM pg_trigger WHERE tgname LIKE 'trg_mc_sync_%' AND tgenabled = 'D'");
  assert.equal(n, 8);
});

test("기준: 오염 없는 실행 — 쓰기 경로마다 옛 컬럼 = L(새 값)", { skip }, async () => {
  clean = await scenario("clean");
  // 시드 응답이 실제 값을 담고 있는지(빈 비교가 아닌지)
  const holdings = (clean.before as Record<string, unknown>)["GET /api/holdings"] as Record<string, unknown>[];
  assert.ok(holdings.some((h) => h.code === "A00001" && h.shares === 10 && h.current_price === 1200));
  const purchases = (clean.afterWrites as Record<string, { records: Record<string, unknown>[] }>)["GET /api/purchases"].records;
  assert.ok(purchases.some((r) => r.total_spent === 31_315), "원화 매수 기록 total_spent(30015 + 1300)");
});

test("ⓐ 틀린 비NULL(0003 제약 유지, 옛 = L(새)*7+13, 경로마다 재오염): 조회·쓰기 결과가 오염 없는 실행과 같고 옛 컬럼은 L(새 값)으로 돌아온다", { skip }, async () => {
  assert.ok(clean, "기준 실행이 먼저 돌아야 한다");
  const { n } = await one("SELECT COUNT(*)::int AS n FROM pg_constraint WHERE conname LIKE '%\\_legacy\\_values\\_present'");
  assert.equal(n, 7, "0003 CHECK 7개가 그대로 있다");
  const run = await scenario("wrong");
  assertSameAsClean(run, clean!, "ⓐ");
});

test("ⓑ NULL(0006 상당 적용, 옛 = NULL, 경로마다 재오염): 조회·쓰기 결과가 오염 없는 실행과 같고 옛 컬럼은 L(새 값)으로 돌아온다", { skip }, async () => {
  assert.ok(clean, "기준 실행이 먼저 돌아야 한다");
  await applyMigration0006Equivalent();
  const run = await scenario("null");
  assertSameAsClean(run, clean!, "ⓑ");
});
