// 생성물 neon-schema.sql(scripts/schema/snapshot.mjs) 통합 테스트 — 같은 서버에 빈 DB 두 개를 만들어
//   ⓐ 생성물을 적용한 DB 와 ⓑ 새 DB 절차(base.sql + 마이그레이션 실행기, applyTestSchema)를 돌린 DB 의
//      스키마(카탈로그)·기준 데이터·이력이 같은지 본다 — 마이그레이션을 고치고 생성물을 다시 만들지 않으면 여기서 걸린다.
//   ⓑ 생성물만 적용한 빈 DB 에서 실제 API 라우트로 원화 보유 추가 → 매수 → 외화(USD) 보유 추가가 성공하는지 본다
//      (기준 데이터 currencies 가 빠지면 통화 FK·기본값 mc_legacy_currency_code() 때문에 실패한다).
// 바이트 단위 최신 여부(pg_dump 재생성 비교)는 Docker 가 필요해 `npm run schema:snapshot -- --check` 가 본다
// (scripts/verify-snapshot-db.sh 가 함께 돌린다).
// TEST_DATABASE_URL 이 없으면 전체를 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after, before, mock } from "node:test";

import { authRequest } from "@/test/api-helpers";
import { applyTestSchema, createPgTestDb, type PgTestDb } from "@/test/pg-sql";

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString ? false : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const U1 = "ffffffff-0000-4000-8000-000000000001";
const ACC = "ffffffff-0000-4000-8000-0000000000a1";
const INST = "ffffffff-0000-4000-8000-0000000000e1";
const URL_BASE = "https://pension.test/api";
const FLAG = "FOREIGN_WRITES_ENABLED";
const suffix = randomBytes(4).toString("hex");
const GENERATED_DB = `snap_generated_${suffix}`;
const BOOTSTRAP_DB = `snap_bootstrap_${suffix}`;

const session = { userId: null as string | null };
mock.module("@/lib/session", {
  namedExports: {
    getSession: async () => (session.userId ? { userId: session.userId } : null),
    getBearerSession: async () => null,
    getRequestSession: async () => (session.userId ? { userId: session.userId, source: "cookie" as const } : null),
  },
});

// 외화 보유 추가가 시세를 한 번 조회한다 — 고정 응답(외부에 요청하지 않는다).
const realFetch = globalThis.fetch;
function stubFetch(input: RequestInfo | URL): Response {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.hostname === "polling.finance.naver.com" && url.pathname.startsWith("/api/realtime/worldstock/stock/")) {
    const datas = [
      {
        reutersCode: "AAPL.O", closePriceRaw: "210.5", currencyType: { code: "USD" },
        marketStatus: "CLOSE", localTradedAt: "2026-12-04T16:00:00-05:00",
      },
    ];
    return new Response(JSON.stringify({ pollingInterval: 70000, datas, time: "20261205120000" }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  }
  return new Response(JSON.stringify({ error: "stub: 없는 경로" }), { status: 404 });
}

let admin: PgTestDb;
let generated: PgTestDb;
let bootstrapped: PgTestDb;
let holdingsRoute: typeof import("@/app/api/holdings/route");
let purchasesRoute: typeof import("@/app/api/purchases/route");

function urlFor(database: string) {
  const url = new URL(connectionString!);
  url.pathname = `/${database}`;
  return url.toString();
}

before(async () => {
  if (!connectionString) return;
  admin = await createPgTestDb(connectionString);
  await admin.pool.query(`CREATE DATABASE ${GENERATED_DB}`);
  await admin.pool.query(`CREATE DATABASE ${BOOTSTRAP_DB}`);
  generated = await createPgTestDb(urlFor(GENERATED_DB));
  bootstrapped = await createPgTestDb(urlFor(BOOTSTRAP_DB));
  await generated.pool.query(readFileSync("neon-schema.sql", "utf8"));
  await applyTestSchema(bootstrapped.pool);
  mock.module("@/lib/db", { namedExports: { sql: generated.sql } });
  holdingsRoute = await import("@/app/api/holdings/route");
  purchasesRoute = await import("@/app/api/purchases/route");
});

after(async () => {
  globalThis.fetch = realFetch;
  delete process.env[FLAG];
  if (!admin) return;
  await generated?.pool.end();
  await bootstrapped?.pool.end();
  await admin.pool.query(`DROP DATABASE IF EXISTS ${GENERATED_DB} WITH (FORCE)`);
  await admin.pool.query(`DROP DATABASE IF EXISTS ${BOOTSTRAP_DB} WITH (FORCE)`);
  await admin.pool.end();
});

/** public 스키마의 구조를 정렬된 텍스트 줄로 — 두 DB 를 비교하는 지문(같은 서버라 정의 출력 형식이 같다). */
const FINGERPRINT: Record<string, string> = {
  columns: `
    SELECT c.relname || '.' || a.attname || ' #' || row_number() OVER (PARTITION BY c.oid ORDER BY a.attnum)
           || ' ' || format_type(a.atttypid, a.atttypmod)
           || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END
           || coalesce(' DEFAULT ' || pg_get_expr(d.adbin, d.adrelid), '')
           || CASE WHEN a.attidentity <> '' THEN ' IDENTITY ' || a.attidentity::text ELSE '' END
           || CASE WHEN a.attgenerated <> '' THEN ' GENERATED ' || a.attgenerated::text ELSE '' END AS line
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm') AND a.attnum > 0 AND NOT a.attisdropped`,
  // CHECK 안의 BETWEEN 은 원본에서 AND 한 덩어리로 중첩되지만, pg_dump 가 펼쳐 쓴 식을 다시 읽으면 AND 가 평평해져
  // 괄호만 달라진다(의미 같음). 그래서 제약 정의는 괄호를 빼고 비교한다 — 글자(토큰)가 달라지는 변경은 그대로 걸린다.
  constraints: `
    SELECT cl.relname || ' ' || co.conname || ' ' || regexp_replace(pg_get_constraintdef(co.oid), '[()]', '', 'g') AS line
    FROM pg_constraint co JOIN pg_class cl ON cl.oid = co.conrelid JOIN pg_namespace n ON n.oid = co.connamespace
    WHERE n.nspname = 'public'`,
  indexes: `SELECT indexdef AS line FROM pg_indexes WHERE schemaname = 'public'`,
  triggers: `
    SELECT pg_get_triggerdef(t.oid) || CASE t.tgenabled WHEN 'D' THEN ' (DISABLED)' ELSE '' END AS line
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND NOT t.tgisinternal`,
  functions: `
    SELECT pg_get_functiondef(p.oid) AS line
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')`,
  sequences: `SELECT sequencename || ' ' || data_type || ' ' || increment_by AS line FROM pg_sequences WHERE schemaname = 'public'`,
  views: `SELECT viewname || ' ' || definition AS line FROM pg_views WHERE schemaname = 'public'`,
  extensions: `SELECT extname AS line FROM pg_extension`,
  relations: `
    SELECT c.relname || ' ' || c.relkind::text || CASE WHEN c.relrowsecurity THEN ' RLS' ELSE '' END AS line
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S')`,
  // 기준 데이터 — 생성물은 created_at 을 빼고 쓰므로(snapshot.mjs REFERENCE_TABLES.omit) 비교에서도 뺀다
  currencies: `SELECT concat_ws(' | ', code, minor_unit, name, symbol, enabled) AS line FROM currencies`,
  history: `SELECT concat_ws(' | ', version, name, checksum, down_checksum) AS line FROM schema_migrations`,
};

async function fingerprint(db: PgTestDb) {
  const result: Record<string, string[]> = {};
  for (const [key, query] of Object.entries(FINGERPRINT)) {
    const { rows } = await db.pool.query(query);
    result[key] = rows.map((row) => String(row.line)).sort();
  }
  return result;
}

test("생성물(neon-schema.sql)을 적용한 빈 DB = base.sql + 마이그레이션 실행기를 돌린 빈 DB (스키마·기준 데이터·이력)", { skip }, async () => {
  const a = await fingerprint(generated);
  const b = await fingerprint(bootstrapped);
  for (const key of Object.keys(FINGERPRINT)) {
    assert.deepEqual(a[key], b[key], `${key} 가 다르다 — npm run schema:snapshot 으로 생성물을 다시 만든다`);
  }
  assert.ok(a.columns.length > 100 && a.functions.length > 0 && a.triggers.length > 0, "비교 대상이 비어 있지 않다");
  assert.deepEqual(
    a.currencies.map((line) => line.split(" | ")[0]),
    ["KRW", "USD"],
    "기준 데이터(currencies)가 들어 있다"
  );
});

test("생성물만 적용한 빈 DB 에서 원화 보유 추가 → 매수 → 외화(USD) 보유 추가가 실제 라우트로 성공한다", { skip }, async () => {
  await generated.sql`INSERT INTO users (id, email) VALUES (${U1}, ${"snapshot@pension.local"})`;
  await generated.sql`INSERT INTO profiles (id, email) VALUES (${U1}, ${"snapshot@pension.local"})`;
  await generated.sql`INSERT INTO portfolio_accounts (id, user_id, name, display_order) VALUES (${ACC}, ${U1}, ${"내 계좌"}, ${0})`;
  session.userId = U1;
  const post = (path: string, body: unknown) => authRequest("POST", { url: `${URL_BASE}${path}`, body });
  const call = async (label: string, promise: Promise<Response>, status: number) => {
    const response = await promise;
    const text = await response.text();
    assert.equal(response.status, status, `${label}: ${text}`);
    return JSON.parse(text) as Record<string, unknown>;
  };

  // 1) 원화 보유 추가 — currency_code 를 주지 않으므로 기본값 mc_legacy_currency_code() → currencies FK
  const krw = await call(
    "원화 보유 추가",
    holdingsRoute.POST(post("/holdings", { code: "069500", name: "KODEX 200", category: "국내주식", sub_category: "국내ETF", shares: 2, avg_price: 30_000, current_price: 31_000 })),
    201
  );
  const krwId = String(krw.id);

  // 2) 매수
  await call(
    "매수",
    purchasesRoute.POST(post("/purchases", { date: "2026-11-10", items: [{ holdingId: krwId, quantity: 3, price: 31_000, cost: 93_000 }] })),
    201
  );

  // 3) 외화(USD) 보유 추가 — 종목 마스터는 서버가 확인해 넣는 표라 SQL 로 넣고, 보유는 실제 라우트로 만든다
  await generated.sql`
    INSERT INTO instruments (id, ticker, quote_source, quote_code, market, nation_code, currency_code, name, asset_type)
    VALUES (${INST}, ${"AAPL"}, ${"naver"}, ${"AAPL.O"}, ${"NASDAQ"}, ${"USA"}, ${"USD"}, ${"애플"}, ${"stock"})`;
  process.env[FLAG] = "1";
  globalThis.fetch = (async (input: RequestInfo | URL) => stubFetch(input)) as typeof fetch;
  const usd = await call("외화 보유 추가", holdingsRoute.POST(post("/holdings", { instrument_id: INST, shares: "1.5", avg_price: "200.25" })), 201);

  const rows = await generated.sql`
    SELECT h.id::text, h.currency_code, h.shares_dec::text AS shares, cb.total_shares_dec::text AS cb_shares
    FROM holdings h LEFT JOIN cost_basis cb ON cb.holding_id = h.id
    WHERE h.user_id = ${U1} ORDER BY h.currency_code`;
  assert.deepEqual(
    rows.map((row) => [row.id, row.currency_code, row.shares, row.cb_shares]),
    [
      [krwId, "KRW", "5.00000000", "5.00000000"],
      [String(usd.id), "USD", "1.50000000", "1.50000000"],
    ]
  );
  // 보유 추가(수량 있음)도 첫 매수 기록을 남긴다 — 2) 의 매수 기록이 따로 있는지 본다
  const bought = await generated.sql`
    SELECT pr.date::text AS date, pi.quantity_dec::text AS quantity, pi.currency_code
    FROM purchase_items pi JOIN purchase_records pr ON pr.id = pi.record_id
    WHERE pr.user_id = ${U1} AND pi.holding_id = ${krwId} AND pr.date = ${"2026-11-10"}`;
  assert.deepEqual(bought, [{ date: "2026-11-10", quantity: "3.00000000", currency_code: "KRW" }], "2) 의 매수 기록이 남는다");
});
