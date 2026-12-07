// 외화 쓰기(다중 통화 PR5) 통합 테스트 — 실제 Postgres 에 applyTestSchema(base.sql + 실행기 up, 0006 까지)를 적용하고 실제 API 라우트를 호출한다.
//   - 기능 플래그 OFF: 해외 종목이 검색·등록되지 않고, instrument_id 로 보유를 만들 수 없다. 환경변수가 켜져 있어도 0003 이
//     없는(shares 가 NOT NULL 인) DB 면 꺼진 것으로 본다.
//   - 게이트 G1: 실제 0006 이 적용된 DB 에서 플래그 ON 이면 GET /api/config 가 foreign_writes_enabled: true. 0006 down(0003 제약
//     있음)에서도 켜짐, 컬럼 없음(0007 흉내)도 켜짐.
//   - 스키마 두 가지에서 파일 전체를 같은 단언으로 돈다(scripts/verify-snapshot-db.sh 가 두 번 실행한다)
//       기본                         실행기로 끝까지(0006 뒤)
//       FOREIGN_WRITE_SCHEMA=pre-0006 실제 0006 down 상태(0003 CHECK 있음 — 운영이 0006 적용 전까지 도는 스키마)
//     스키마에 따라 기대가 다른 것은 두 가지뿐이다: 원화 행 옛 NULL INSERT(0006 전 CHECK 거절 / 0006 뒤 허용), ⓒ 원복 정의(DEFAULT 0 / 없음)
//   - 기능 플래그 ON: 해외 종목 검색(include=foreign)·확인·등록 → USD 보유 추가 → 소수 매수(환율·결제액 있음/없음) →
//     부분 매도(원본통화 원가·결제액 합을 평균원가 비율로 줄임) → 매수 삭제 되돌림 → 배당 세전/세후 → 자녀 계좌
//   - 한 매수 기록 안 통화 혼합 거절, 구버전 앱의 원화 숫자 쓰기(PATCH current_price 등) 거절, /api/prices 의 외화 분리,
//     서버 외화 시세 저장
//   - 외화 행의 옛 INTEGER 컬럼은 모두 NULL(지어낸 근사값 없음). 0006 뒤에는 원화 행도 옛 컬럼 NULL 이 들어간다(CHECK 없음)
// 네이버 응답은 실제로 받은 응답(2026-12-05, AAPL.O·SCHD.K·BRKb)의 필드 모양을 줄여 쓴 고정값이다(외부에 요청하지 않는다).
// TEST_DATABASE_URL 이 없으면 전체를 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import test, { after, before, beforeEach, mock } from "node:test";

import { migrateDown, migrateUp } from "../../scripts/migrate.mjs";
import { authRequest } from "@/test/api-helpers";
import { applyTestSchema, createPgTestDb, type PgTestDb } from "@/test/pg-sql";
import { Dec, multiply, roundTo, toDecimalString } from "@/lib/money";

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString ? false : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const U1 = "eeeeeeee-0000-4000-8000-000000000001";
const ACC = "eeeeeeee-0000-4000-8000-0000000000a1";
const CHILD = "eeeeeeee-0000-4000-8000-0000000000c1";
const URL_BASE = "https://pension.test/api";
const FLAG = "FOREIGN_WRITES_ENABLED";
/** FOREIGN_WRITE_SCHEMA=pre-0006 이면 실제 0006 down 상태(0006 적용 전 운영 스키마)에서 돈다 */
const PRE_0006 = process.env.FOREIGN_WRITE_SCHEMA === "pre-0006";
const SCHEMA_LABEL = PRE_0006 ? "0006 전(0003 CHECK)" : "0006 뒤";
const silent = () => {};
const legacyCheckSql = "SELECT COUNT(*)::int AS n FROM pg_constraint WHERE contype = 'c' AND conname LIKE '%\\_legacy\\_values\\_present'";

/** 연결 하나를 빌려 실행기(scripts/migrate.mjs)를 돌린다 — 실행기는 같은 연결에서 BEGIN/COMMIT 을 연다. */
async function withClient(run: (client: unknown) => Promise<void>) {
  const client = await db.pool.connect();
  try {
    await run(client);
  } finally {
    client.release();
  }
}

const session = { userId: null as string | null };
mock.module("@/lib/session", {
  namedExports: {
    getSession: async () => (session.userId ? { userId: session.userId } : null),
    getBearerSession: async () => null,
    getRequestSession: async () => (session.userId ? { userId: session.userId, source: "cookie" as const } : null),
  },
});

let db: PgTestDb;
let configRoute: typeof import("@/app/api/config/route");
let writes: typeof import("@/lib/foreign-write");
let holdingsRoute: typeof import("@/app/api/holdings/route");
let foreignPricesRoute: typeof import("@/app/api/holdings/foreign-prices/route");
let instrumentsRoute: typeof import("@/app/api/instruments/route");
let searchRoute: typeof import("@/app/api/market/search-stocks/route");
let tradesRoute: typeof import("@/app/api/trades/route");
let purchasesRoute: typeof import("@/app/api/purchases/route");
let purchaseDeleteRoute: typeof import("@/app/api/purchases/[id]/route");
let dividendsRoute: typeof import("@/app/api/dividends/route");
let batchRoute: typeof import("@/app/api/dividends/batch/route");
let importRoute: typeof import("@/app/api/import/route");
let pricesRoute: typeof import("@/app/api/prices/route");
let childHoldingsRoute: typeof import("@/app/api/children/[id]/holdings/route");
let childHoldingRoute: typeof import("@/app/api/children/[id]/holdings/[hid]/route");
let legacyCurrency = "";
const failCurrencyLookup = { on: false };

// ── 네이버 응답 고정값 ────────────────────────────────────────────────
type BasicFixture = { reutersCode: string; symbolCode: string; stockName: string; stockEndType: string; nationType: string; currency: string; exchange: string };
const BASIC: Record<string, BasicFixture> = {
  "AAPL.O": { reutersCode: "AAPL.O", symbolCode: "AAPL", stockName: "애플", stockEndType: "stock", nationType: "USA", currency: "USD", exchange: "NASDAQ" },
  "SCHD.K": { reutersCode: "SCHD.K", symbolCode: "SCHD", stockName: "Schwab US Dividend Equity ETF", stockEndType: "etf", nationType: "USA", currency: "USD", exchange: "AMEX" },
  BRKb: { reutersCode: "BRKb", symbolCode: "BRK B", stockName: "버크셔 해서웨이 Class B", stockEndType: "stock", nationType: "USA", currency: "USD", exchange: "NYSE" },
  "2788.T": { reutersCode: "2788.T", symbolCode: "2788", stockName: "애플인터내셔널", stockEndType: "stock", nationType: "JPN", currency: "JPY", exchange: "TOKYO" },
  "SHOP.K": { reutersCode: "SHOP.K", symbolCode: "SHOP", stockName: "쇼피파이", stockEndType: "stock", nationType: "USA", currency: "CAD", exchange: "NYSE" },
  "MIX.O": { reutersCode: "MIX.O", symbolCode: "MIX", stockName: "통화 다름", stockEndType: "stock", nationType: "USA", currency: "USD", exchange: "NASDAQ" },
};
/** polling 시세: 가격과 통화(기본은 basic 통화) */
const QUOTES: Record<string, { price: string; currency?: string }> = {
  "AAPL.O": { price: "210.5" },
  "SCHD.K": { price: "27.81" },
  BRKb: { price: "498.12" },
  "SHOP.K": { price: "100.1" },
  "MIX.O": { price: "10", currency: "CAD" },
};
const AUTOCOMPLETE = [
  { code: "005930", name: "삼성전자", typeCode: "KOSPI", url: "/domestic/stock/005930/total", reutersCode: "005930", nationCode: "KOR", category: "stock" },
  { code: "AAPL", name: "애플", typeCode: "NASDAQ", url: "/worldstock/stock/AAPL.O/total", reutersCode: "AAPL.O", nationCode: "USA", category: "stock" },
  { code: "BRK B", name: "버크셔 해서웨이 Class B", typeCode: "NYSE", url: "/worldstock/stock/BRKb/total", reutersCode: "BRKb", nationCode: "USA", category: "stock" },
  { code: "SCHD", name: "Schwab US Dividend Equity ETF", typeCode: "AMEX", url: "/worldstock/etf/SCHD.K", reutersCode: "SCHD.K", nationCode: "USA", category: "stock" },
  { code: "2788", name: "애플인터내셔널", typeCode: "TOKYO", url: "/worldstock/stock/2788.T/total", reutersCode: "2788.T", nationCode: "JPN", category: "stock" },
];

const realFetch = globalThis.fetch;
const fetched: string[] = [];
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
function stubFetch(input: RequestInfo | URL): Response {
  const url = new URL(String(input instanceof Request ? input.url : input));
  fetched.push(url.href);
  if (url.hostname === "ac.stock.naver.com") return json({ query: url.searchParams.get("q"), items: AUTOCOMPLETE });
  if (url.hostname === "finance.naver.com" && url.pathname.includes("etfItemList")) {
    return json({ result: { etfItemList: [{ itemcode: "069500", itemname: "KODEX 200", nowVal: 40000 }] } });
  }
  if (url.hostname === "api.stock.naver.com") {
    const code = decodeURIComponent(url.pathname.split("/")[2] ?? "");
    const b = BASIC[code];
    if (!b) return json({ code: "StockConflict", message: `Not Exist Master [${code}]` }, 409);
    return json({
      stockName: b.stockName, stockNameEng: b.stockName, reutersCode: b.reutersCode, symbolCode: b.symbolCode,
      stockEndType: b.stockEndType, nationType: b.nationType, nationCode: null,
      currencyType: { code: b.currency, text: b.currency, name: b.currency },
      stockExchangeType: { code: "X", nationType: b.nationType, name: b.exchange, nationCode: b.nationType },
      stockExchangeName: b.exchange, closePrice: QUOTES[code]?.price ?? "1",
    });
  }
  if (url.hostname === "polling.finance.naver.com" && url.pathname.startsWith("/api/realtime/worldstock/stock/")) {
    const codes = decodeURIComponent(url.pathname.slice("/api/realtime/worldstock/stock/".length)).split(",");
    const datas = codes.filter((c) => QUOTES[c]).map((c) => ({
      reutersCode: c, closePriceRaw: QUOTES[c].price, currencyType: { code: QUOTES[c].currency ?? BASIC[c].currency },
      marketStatus: "CLOSE", localTradedAt: "2026-12-04T16:00:00-05:00",
    }));
    return json({ pollingInterval: 70000, datas, time: "20261205120000" });
  }
  if (url.hostname === "polling.finance.naver.com" && url.pathname.startsWith("/api/realtime/domestic/stock/")) {
    const code = url.pathname.split("/").pop();
    return json({ datas: code === "005930" ? [{ itemCode: "005930", closePriceRaw: "70000", currencyType: { code: "KRW" } }] : [] });
  }
  return json({ error: "stub: 없는 경로" }, 404);
}

before(async () => {
  if (!connectionString) return;
  db = await createPgTestDb(connectionString);
  // 통화 조회(trades 라우트의 lookupCurrency) 실패를 흉내 내기 위한 가로채기 — failCurrencyLookup 이 켜져 있을 때만 그 조회가 거절된다.
  const realSql = db.sql;
  const wrappedSql = ((strings: TemplateStringsArray, ...values: unknown[]) =>
    failCurrencyLookup.on && strings.join("?").includes("AS legacy, cur.minor_unit")
      ? Promise.reject(new Error("통화 조회 실패(테스트)"))
      : realSql(strings, ...values)) as typeof realSql;
  wrappedSql.transaction = realSql.transaction;
  mock.module("@/lib/db", { namedExports: { sql: wrappedSql } });
  await applyTestSchema(db.pool);
  if (PRE_0006) await withClient((client) => migrateDown(client, "0006", { log: silent }));
  const schema = (await db.pool.query(`SELECT (SELECT max(version) FROM schema_migrations) AS v, (${legacyCheckSql}) AS checks`)).rows[0];
  assert.deepEqual(schema, PRE_0006 ? { v: "0005", checks: 7 } : { v: "0006", checks: 0 }, `테스트 스키마: ${SCHEMA_LABEL}`);
  const accounts = await import("@/lib/portfolio-accounts");
  await accounts.ensurePortfolioAccountSchema();
  configRoute = await import("@/app/api/config/route");
  writes = await import("@/lib/foreign-write");
  holdingsRoute = await import("@/app/api/holdings/route");
  foreignPricesRoute = await import("@/app/api/holdings/foreign-prices/route");
  instrumentsRoute = await import("@/app/api/instruments/route");
  searchRoute = await import("@/app/api/market/search-stocks/route");
  tradesRoute = await import("@/app/api/trades/route");
  purchasesRoute = await import("@/app/api/purchases/route");
  purchaseDeleteRoute = await import("@/app/api/purchases/[id]/route");
  dividendsRoute = await import("@/app/api/dividends/route");
  batchRoute = await import("@/app/api/dividends/batch/route");
  importRoute = await import("@/app/api/import/route");
  pricesRoute = await import("@/app/api/prices/route");
  childHoldingsRoute = await import("@/app/api/children/[id]/holdings/route");
  childHoldingRoute = await import("@/app/api/children/[id]/holdings/[hid]/route");
  legacyCurrency = String((await one("SELECT mc_legacy_currency_code() AS code")).code);
  globalThis.fetch = (async (input: RequestInfo | URL) => stubFetch(input)) as typeof fetch;
});

after(async () => {
  globalThis.fetch = realFetch;
  delete process.env[FLAG];
  if (db) await db.pool.end();
});

beforeEach(async () => {
  if (!db) return;
  delete process.env[FLAG];
  fetched.length = 0;
  QUOTES["AAPL.O"] = { price: "210.5" };
  await db.sql`DELETE FROM users`;
  await db.sql`DELETE FROM instruments`;
  await db.sql`INSERT INTO users (id, email) VALUES (${U1}, ${"foreign@pension.local"})`;
  await db.sql`INSERT INTO profiles (id, email) VALUES (${U1}, ${"foreign@pension.local"})`;
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name, display_order) VALUES (${ACC}, ${U1}, ${"내 계좌"}, ${0})`;
  await db.sql`INSERT INTO children (id, user_id, name, birth_date) VALUES (${CHILD}, ${U1}, ${"첫째"}, ${"2020-01-01"})`;
  session.userId = U1;
});

async function one(text: string, values: unknown[] = []) {
  const { rows } = await db.pool.query(text, values);
  return rows[0] as Record<string, unknown>;
}

async function call(label: string, promise: Promise<Response>, status: number) {
  const response = await promise;
  const text = await response.clone().text();
  assert.equal(response.status, status, `${label}: ${text}`);
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

const post = (path: string, body: unknown) => authRequest("POST", { url: `${URL_BASE}${path}`, body });
const patch = (path: string, body: unknown) => authRequest("PATCH", { url: `${URL_BASE}${path}`, body });
const get = (path: string) => new Request(`${URL_BASE}${path}`);
const childParams = (hid?: string) => ({ params: Promise.resolve(hid ? { id: CHILD, hid } : { id: CHILD }) }) as never;

function flagOn() {
  process.env[FLAG] = "1";
}

async function register(quoteCode: string) {
  const body = await call(`등록 ${quoteCode}`, instrumentsRoute.POST(post("/instruments", { quoteCode })), 201);
  return body.instrument as Record<string, string>;
}

/** 외화 행 중 옛 INTEGER 컬럼에 값이 있는 행 수 — 0 이어야 한다(지어낸 근사값 없음) */
async function assertForeignLegacyNull(step: string) {
  const checks: [string, string][] = [
    ["holdings", "shares IS NOT NULL OR current_price IS NOT NULL"],
    ["cost_basis", "total_cost IS NOT NULL OR total_shares IS NOT NULL"],
    ["purchase_records", "total_spent IS NOT NULL"],
    ["purchase_items", "quantity IS NOT NULL OR price_at_purchase IS NOT NULL OR cost IS NOT NULL"],
    ["sell_items", "quantity IS NOT NULL OR price IS NOT NULL"],
    ["dividends", "amount IS NOT NULL"],
    ["child_holdings", "shares IS NOT NULL OR avg_price IS NOT NULL OR current_price IS NOT NULL"],
  ];
  for (const [table, cond] of checks) {
    const { n } = await one(`SELECT COUNT(*)::int AS n FROM ${table} WHERE currency_code <> mc_legacy_currency_code() AND (${cond})`);
    assert.equal(n, 0, `${step}: 외화 ${table} 행에 옛 정수 값이 있다`);
  }
}

function money(value: Dec | string | number, dp: number) {
  return toDecimalString(roundTo(value, dp), dp);
}

// ── 기능 플래그 OFF ───────────────────────────────────────────────────

test("플래그 OFF: 해외 종목이 검색되지 않고, 등록 API 는 404, instrument_id 보유 추가는 409", { skip }, async () => {
  const search = await call("검색", searchRoute.GET(get("/market/search-stocks?q=%EC%95%A0%ED%94%8C%EA%B0%80&include=foreign")), 200);
  const items = search.items as Record<string, unknown>[];
  assert.deepEqual(items.map((i) => i.code), ["005930"], "국내만 돌려준다");
  assert.ok(items.every((i) => !("quoteCode" in i)), "해외 필드가 없다");
  assert.ok(!fetched.some((u) => u.includes("api.stock.naver.com") || u.includes("worldstock")), "해외 출처를 부르지 않는다");

  await call("등록", instrumentsRoute.POST(post("/instruments", { quoteCode: "AAPL.O" })), 404);
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM instruments")).n, 0);

  const [inst] = (await db.pool.query(
    `INSERT INTO instruments (ticker, quote_source, quote_code, market, nation_code, currency_code, name, asset_type)
     VALUES ('AAPL', 'naver', 'AAPL.O', 'NASDAQ', 'USA', 'USD', '애플', 'stock') RETURNING id`
  )).rows;
  await call("instrument_id 보유", holdingsRoute.POST(post("/holdings", { instrument_id: inst.id, shares: "1" })), 409);
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM holdings")).n, 0);

  const prices = await call("시세", pricesRoute.POST(post("/prices", { codes: ["AAPL", "005930"] })), 200);
  assert.deepEqual(prices.prices, { "005930": 70000 });
  assert.ok(!("foreign" in prices), "플래그 OFF 면 응답 모양이 예전과 같다");
});

test(`게이트 G1·구조 판단(${SCHEMA_LABEL} 에서 시작): 실제 0006 이 적용된 DB 와 0006 down(0003 제약) DB 는 켜짐, NOT NULL 이면 꺼짐, 컬럼 없음이면 켜짐`, { skip }, async () => {
  const enabled = async () => (await call("config", configRoute.GET(authRequest("GET", { url: `${URL_BASE}/config` })), 200)).foreign_writes_enabled;
  const q = (text: string) => db.pool.query(text);
  const legacyChecks = async () => (await one(legacyCheckSql)).n;
  /** ⓐ 0006 down(CHECK 7개) / ⓑ 0006(CHECK 0개, 게이트 G1) — 둘 다 NULL 허용이라 플래그 ON 이면 켜진다 */
  const expectEnabledBy = async (label: string, version: string, checks: number) => {
    assert.equal((await one("SELECT max(version) AS v FROM schema_migrations")).v, version, `${label}: 이력 마지막`);
    assert.equal(await legacyChecks(), checks, `${label}: CHECK ${checks}개`);
    assert.equal(await writes.migration0003Ready(), true, label);
    flagOn();
    assert.equal(await enabled(), true, `${label}: 플래그 ON → foreign_writes_enabled true`);
    delete process.env[FLAG];
    assert.equal(await enabled(), false, `${label}: 플래그 OFF`);
  };
  const g1 = () => expectEnabledBy("ⓑ 게이트 G1 — 실제 0006 적용", "0006", 0);
  const pre = () => expectEnabledBy("ⓐ 실제 0006 down(0003 제약 있음 + NULL 허용, 0006 전 운영)", "0005", 7);

  // 지금 스키마를 먼저 보고, 실행기로 다른 쪽으로 바꿔 본 뒤 되돌린다
  await (PRE_0006 ? pre() : g1());
  await withClient(async (client) => {
    if (PRE_0006) {
      await migrateUp(client, { log: silent });
      try {
        await g1();
      } finally {
        await migrateDown(client, "0006", { log: silent });
      }
    } else {
      await migrateDown(client, "0006", { log: silent });
      try {
        await pre();
      } finally {
        await migrateUp(client, { log: silent });
      }
    }
  });
  assert.equal(await legacyChecks(), PRE_0006 ? 7 : 0, `${SCHEMA_LABEL} 로 되돌림`);

  // ⓓ NOT NULL(0003 미적용·0003 down 뒤) → 꺼짐. holdings 는 이 시점에 비어 있다(beforeEach 가 users 를 지워 CASCADE).
  await q("ALTER TABLE holdings ALTER COLUMN shares SET NOT NULL");
  try {
    assert.equal(await writes.migration0003Ready(), false, "ⓓ NOT NULL");
    flagOn();
    assert.equal(await enabled(), false, "ⓓ 플래그 ON 이어도 꺼짐");
    await call("등록(0003 없음)", instrumentsRoute.POST(post("/instruments", { quoteCode: "AAPL.O" })), 404);
  } finally {
    await q("ALTER TABLE holdings ALTER COLUMN shares DROP NOT NULL");
    delete process.env[FLAG];
  }

  // ⓒ 컬럼 없음(0007 흉내) → 켜짐. NEW.shares 를 참조하던 동기화 트리거는 0005 가 지웠으므로 컬럼만 지웠다가 원복한다.
  await q("ALTER TABLE holdings DROP COLUMN shares");
  try {
    assert.equal(await writes.migration0003Ready(), true, "ⓒ 컬럼 없음(attisdropped)");
    flagOn();
    assert.equal(await enabled(), true, "ⓒ 플래그 ON");
  } finally {
    // 원래 정의로: 0006 전은 INTEGER DEFAULT 0, 0006 뒤는 DEFAULT 없음(둘 다 NULL 허용)
    await q(PRE_0006 ? "ALTER TABLE holdings ADD COLUMN shares INTEGER DEFAULT 0" : "ALTER TABLE holdings ADD COLUMN shares INTEGER");
    // 컬럼을 지우면 그 컬럼을 참조하던 CHECK 도 함께 지워진다 — 0006 전 스키마면 0003 과 같은 식으로 되살린다
    if (PRE_0006) {
      await q(
        "ALTER TABLE holdings ADD CONSTRAINT holdings_legacy_values_present CHECK (currency_code IS DISTINCT FROM mc_legacy_currency_code() OR (shares IS NOT NULL AND current_price IS NOT NULL))"
      );
    }
    delete process.env[FLAG];
  }
  assert.equal(await legacyChecks(), PRE_0006 ? 7 : 0, `ⓒ 원복 뒤 CHECK: ${SCHEMA_LABEL}`);
  const col = await one("SELECT column_default, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'holdings' AND column_name = 'shares'");
  assert.deepEqual(col, { column_default: PRE_0006 ? "0" : null, is_nullable: "YES" }, `shares 원복: ${SCHEMA_LABEL} 정의`);
  assert.equal(await writes.migration0003Ready(), true, "원복 확인");
  flagOn();
  await register("AAPL.O");
});

// ── 기능 플래그 ON: 검색·등록 ─────────────────────────────────────────

test("플래그 ON: include=foreign 일 때만 미국 종목을 표시 티커·조회 코드로 돌려준다(가격은 넣지 않는다)", { skip }, async () => {
  flagOn();
  const plain = await call("검색(include 없음)", searchRoute.GET(get("/market/search-stocks?q=%EC%95%A0%ED%94%8C%EB%82%98")), 200);
  assert.deepEqual((plain.items as Record<string, unknown>[]).map((i) => i.code), ["005930"], "구버전 앱(include 없음)은 국내만");

  const body = await call("검색", searchRoute.GET(get("/market/search-stocks?q=%EC%95%A0%ED%94%8C%EB%82%98&include=foreign")), 200);
  const foreign = (body.items as Record<string, unknown>[]).filter((i) => i.quoteCode);
  assert.deepEqual(
    foreign.map((i) => [i.code, i.quoteCode, i.nationCode, i.kind, i.price]),
    [
      ["AAPL", "AAPL.O", "USA", "stock", null],
      ["BRK.B", "BRKb", "USA", "stock", null],
      ["SCHD", "SCHD.K", "USA", "etf", null],
    ],
    "일본 종목은 빠지고, BRK B 는 BRK.B 로"
  );
});

test("플래그 ON: 등록은 서버가 basic·시세로 다시 확인한다 — 티커·통화·거래소는 응답에서, 오류는 거절", { skip }, async () => {
  flagOn();
  const aapl = await register("AAPL.O");
  assert.deepEqual(
    [aapl.ticker, aapl.quoteCode, aapl.currency, aapl.market, aapl.assetType, aapl.nationCode],
    ["AAPL", "AAPL.O", "USD", "NASDAQ", "stock", "USA"]
  );
  const brk = await register("BRKb");
  assert.equal(brk.ticker, "BRK.B");
  const schd = await register("SCHD.K");
  assert.equal(schd.assetType, "etf");
  // 같은 종목을 다시 등록하면 같은 행
  assert.equal((await register("AAPL.O")).id, aapl.id);
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM instruments")).n, 3);

  const fail = async (quoteCode: string, status: number, code: string) => {
    const res = await call(`등록 ${quoteCode}`, instrumentsRoute.POST(post("/instruments", { quoteCode })), status);
    assert.equal(res.code, code, quoteCode);
  };
  await fail("ZZZZQ.O", 404, "not_found");
  await fail("2788.T", 422, "unsupported_nation");
  await fail("SHOP.K", 422, "unsupported_currency"); // currencies 표에 없는 통화
  await fail("MIX.O", 409, "currency_mismatch"); // basic USD, 시세 CAD
  await fail("bad code!", 400, "invalid_code");
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM instruments")).n, 3);
  // 요청 본문으로 통화·조회 코드를 정할 수 없다(무시된다)
  const forced = await call("통화 지정 시도", instrumentsRoute.POST(post("/instruments", { quoteCode: "SCHD.K", currency: "KRW", ticker: "X" })), 201);
  assert.equal((forced.instrument as Record<string, string>).currency, "USD");
});

// ── 기능 플래그 ON: USD 보유 → 소수 매수 → 매도 → 삭제 ─────────────────

async function createForeignHolding(quoteCode: string, extra: Record<string, unknown> = {}) {
  const inst = await register(quoteCode);
  const body = await call("외화 보유 추가", holdingsRoute.POST(post("/holdings", { instrument_id: inst.id, ...extra })), 201);
  return { id: String(body.id), instrument: inst, body };
}

async function cb(holdingId: string) {
  return one(
    `SELECT total_cost, total_shares, total_cost_dec::text, total_shares_dec::text, total_settled_krw::text, currency_code
     FROM cost_basis WHERE holding_id = $1`,
    [holdingId]
  );
}

test("플래그 ON: USD 보유 추가 → 소수 매수(결제액 있음/없음) → 부분 매도 → 원가·결제액 합을 평균원가 비율로 줄인다", { skip }, async () => {
  flagOn();
  const { id: a, body: created } = await createForeignHolding("AAPL.O", {
    shares: "1.5", avg_price: "200.25", fx_rate: "1300.5", settled_krw: "390800", fx_source: "naver_daily",
  });
  assert.equal(created.code, "AAPL");
  assert.equal(created.shares, null, "옛 숫자 필드는 외화 보유에서 null");
  assert.deepEqual((created.foreign as Record<string, unknown>).shares, "1.50000000");
  let h = await one("SELECT code, currency_code, shares, current_price, shares_dec::text, current_price_dec::text, instrument_id FROM holdings WHERE id = $1", [a]);
  assert.deepEqual(
    [h.code, h.currency_code, h.shares, h.current_price, h.shares_dec, h.current_price_dec],
    ["AAPL", "USD", null, null, "1.50000000", "210.500000"],
    "현재가는 서버가 받은 시세(원본 통화)"
  );
  assert.deepEqual(await cb(a), {
    total_cost: null, total_shares: null, total_cost_dec: "300.3800", total_shares_dec: "1.50000000", total_settled_krw: "390800", currency_code: "USD",
  });
  const firstItem = await one("SELECT fx_rate::text, settled_krw::text, fee, fx_source, amount_dec::text FROM purchase_items WHERE holding_id = $1", [a]);
  assert.deepEqual(firstItem, { fx_rate: "1300.50000000", settled_krw: "390800", fee: null, fx_source: "naver_daily", amount_dec: "300.3800" });

  // 소수 매수 + 결제액 있음
  const q1 = "0.12345678";
  const p1 = "190.123456";
  const c1 = roundTo(multiply(q1, p1), 2);
  await call("소수 매수", purchasesRoute.POST(post("/purchases", {
    date: "2026-11-10", currency: "USD", items: [{ holdingId: a, quantity: q1, price: p1, fxRate: "1310", settledKrw: "30800", fee: "0.25" }],
  })), 201);
  let c = new Dec("300.38").plus(c1);
  let s = new Dec("1.5").plus(q1);
  let k = new Dec(421600);
  assert.deepEqual(await cb(a), {
    total_cost: null, total_shares: null, total_cost_dec: money(c, 4), total_shares_dec: money(s, 8), total_settled_krw: "421600", currency_code: "USD",
  });
  const rec = await one("SELECT total_spent, total_spent_dec::text, currency_code FROM purchase_records WHERE date = '2026-11-10'");
  assert.deepEqual(rec, { total_spent: null, total_spent_dec: money(c1, 4), currency_code: "USD" });

  // 부분 매도(결제액 합이 있을 때)
  const sold = await call("부분 매도", tradesRoute.POST(post("/trades", {
    holdingId: a, action: "sell", quantity: "0.5", price: "220.1", date: "2026-11-20", currency: "USD", settledKrw: "143000", fxRate: "1300",
  })), 200);
  assert.equal((sold.holding as Record<string, unknown>).shares, null);
  const newCost = roundTo(c.minus(c.times("0.5").dividedBy(s)), 2);
  const newKrw = roundTo(k.minus(k.times("0.5").dividedBy(s)), 0);
  const sell = await one(
    `SELECT quantity, price, quantity_dec::text, price_dec::text, amount_dec::text, settled_krw::text, fx_rate::text, fx_source,
            removed_cost_dec::text, removed_cost_krw::text, currency_code FROM sell_items WHERE holding_id = $1`,
    [a]
  );
  assert.deepEqual(sell, {
    quantity: null, price: null, quantity_dec: "0.50000000", price_dec: "220.100000", amount_dec: "110.0500",
    settled_krw: "143000", fx_rate: "1300.00000000", fx_source: "user",
    removed_cost_dec: money(c.minus(newCost), 4), removed_cost_krw: toDecimalString(k.minus(newKrw)), currency_code: "USD",
  });
  c = newCost;
  s = s.minus("0.5");
  k = newKrw;
  assert.deepEqual(await cb(a), {
    total_cost: null, total_shares: null, total_cost_dec: money(c, 4), total_shares_dec: money(s, 8), total_settled_krw: toDecimalString(k), currency_code: "USD",
  });
  h = await one("SELECT shares_dec::text, current_price_dec::text FROM holdings WHERE id = $1", [a]);
  assert.deepEqual(h, { shares_dec: money(s, 8), current_price_dec: "210.500000" }, "매도 체결가가 시세 현재가를 덮어쓰지 않는다");

  // 결제액 없는 매수 → 결제액 합은 모름(NULL)
  await call("결제액 없는 매수", tradesRoute.POST(post("/trades", {
    holdingId: a, action: "buy", quantity: "1", price: "200", date: "2026-11-21", currency: "USD",
  })), 200);
  c = c.plus(200);
  s = s.plus(1);
  assert.equal((await cb(a)).total_settled_krw, null);
  // 매도 — 결제액 합이 NULL 이면 removed_cost_krw 도 NULL
  await call("매도(결제액 합 모름)", tradesRoute.POST(post("/trades", {
    holdingId: a, action: "sell", quantity: "0.25", price: "230", date: "2026-11-22", currency: "USD",
  })), 200);
  const second = await one("SELECT removed_cost_dec::text, removed_cost_krw, settled_krw FROM sell_items WHERE holding_id = $1 AND date = '2026-11-22'", [a]);
  const afterCost = roundTo(c.minus(c.times("0.25").dividedBy(s)), 2);
  assert.deepEqual(second, { removed_cost_dec: money(c.minus(afterCost), 4), removed_cost_krw: null, settled_krw: null });
  // 보유보다 많이 팔 수 없다
  const over = await call("초과 매도", tradesRoute.POST(post("/trades", {
    holdingId: a, action: "sell", quantity: "999", price: "230", currency: "USD",
  })), 409);
  assert.equal(over.shares, money(s.minus("0.25"), 8));
  // 저장 자릿수를 넘는 입력은 반올림하지 않고 거절
  await call("수량 9자리", tradesRoute.POST(post("/trades", { holdingId: a, action: "buy", quantity: "0.123456789", price: "1", currency: "USD" })), 400);
  await call("단가 7자리", tradesRoute.POST(post("/trades", { holdingId: a, action: "buy", quantity: "1", price: "1.1234567", currency: "USD" })), 400);
  await call("수수료 3자리", tradesRoute.POST(post("/trades", { holdingId: a, action: "buy", quantity: "1", price: "1", fee: "0.001", currency: "USD" })), 400);
  await call("출처만", tradesRoute.POST(post("/trades", { holdingId: a, action: "buy", quantity: "1", price: "1", fxSource: "user", currency: "USD" })), 400);
  await assertForeignLegacyNull("매수·매도");
});

test("플래그 ON: 외화 즉시 매수·매도는 시세 현재가를 그대로 두고, 현재가가 0(모름)이면 체결가로 채운다", { skip }, async () => {
  flagOn();
  const { id: a } = await createForeignHolding("AAPL.O", { shares: "2", avg_price: "150" });
  const price = async () => (await one("SELECT current_price_dec::text FROM holdings WHERE id = $1", [a])).current_price_dec;
  assert.equal(await price(), "210.500000", "시세 현재가");
  // 현재가가 있으면 매수·매도 뒤에도 유지(응답의 foreign.current_price 도 같은 값)
  const bought = await call("매수(시세 있음)", tradesRoute.POST(post("/trades", {
    holdingId: a, action: "buy", quantity: "1", price: "200", date: "2026-11-21", currency: "USD",
  })), 200);
  assert.equal(await price(), "210.500000");
  assert.equal((bought.foreign as Record<string, unknown>).current_price, "210.500000");
  const sold = await call("매도(시세 있음)", tradesRoute.POST(post("/trades", {
    holdingId: a, action: "sell", quantity: "0.5", price: "345", date: "2026-11-22", currency: "USD",
  })), 200);
  assert.equal(await price(), "210.500000");
  assert.equal((sold.foreign as Record<string, unknown>).current_price, "210.500000");
  // 현재가 0(보유 추가 때 시세를 받지 못해 모름 — 컬럼이 NOT NULL 이라 모름은 0 이다)이면 체결가로 채운다
  await db.pool.query("UPDATE holdings SET current_price_dec = 0 WHERE id = $1", [a]);
  await call("매수(현재가 0)", tradesRoute.POST(post("/trades", {
    holdingId: a, action: "buy", quantity: "1", price: "205", date: "2026-11-25", currency: "USD",
  })), 200);
  assert.equal(await price(), "205.000000");
  await db.pool.query("UPDATE holdings SET current_price_dec = 0 WHERE id = $1", [a]);
  await call("매도(현재가 0)", tradesRoute.POST(post("/trades", {
    holdingId: a, action: "sell", quantity: "0.5", price: "206", date: "2026-11-26", currency: "USD",
  })), 200);
  assert.equal(await price(), "206.000000");
  await assertForeignLegacyNull("현재가 유지");
});

test("플래그 ON: 외화 매수 기록 삭제는 원본통화 원가·결제액 합을 되돌리고, 이후 매도가 있으면 409", { skip }, async () => {
  flagOn();
  const { id: b } = await createForeignHolding("SCHD.K");
  assert.equal((await one("SELECT shares_dec::text FROM holdings WHERE id = $1", [b])).shares_dec, "0.00000000");
  const buy = async (date: string, quantity: string, price: string, settledKrw?: string) => {
    const body = await call(`매수 ${date}`, purchasesRoute.POST(post("/purchases", {
      date, currency: "USD", items: [{ holdingId: b, quantity, price, ...(settledKrw ? { settledKrw } : {}) }],
    })), 201);
    return String(body.recordId);
  };
  const del = (id: string, status: number) =>
    call(`삭제 ${id}`, purchaseDeleteRoute.DELETE(authRequest("DELETE", { url: `${URL_BASE}/purchases/${id}` }), { params: Promise.resolve({ id }) }), status);

  const r1 = await buy("2026-11-01", "2", "27.5", "72000");
  const r2 = await buy("2026-11-02", "1.5", "28", "55000");
  assert.deepEqual(await cb(b), {
    total_cost: null, total_shares: null, total_cost_dec: "97.0000", total_shares_dec: "3.50000000", total_settled_krw: "127000", currency_code: "USD",
  });
  const removed = await del(r2, 200);
  const fh = (removed.foreignHoldings as Record<string, unknown>[])[0];
  assert.deepEqual([fh.removedQuantity, fh.removedCost, fh.shares, fh.totalSettledKrw], ["1.50000000", "42.0000", "2.00000000", "72000"]);
  assert.deepEqual(await cb(b), {
    total_cost: null, total_shares: null, total_cost_dec: "55.0000", total_shares_dec: "2.00000000", total_settled_krw: "72000", currency_code: "USD",
  });
  // 결제액을 모르는 기록을 지우면 결제액 합은 정확히 뺄 수 없다 → NULL
  const r3 = await buy("2026-11-03", "1", "30");
  assert.equal((await cb(b)).total_settled_krw, null);
  await del(r3, 200);
  assert.equal((await cb(b)).total_settled_krw, null);
  // 이후 매도가 있으면 되돌리지 않는다
  await call("매도", tradesRoute.POST(post("/trades", { holdingId: b, action: "sell", quantity: "0.5", price: "29", date: "2026-11-04", currency: "USD" })), 200);
  const conflict = await del(r1, 409);
  assert.equal((conflict.conflicts as Record<string, unknown>[])[0].reason, "sold_after");
  await assertForeignLegacyNull("매수 삭제");
});

test("플래그 ON: 체결금액이 0.00 으로 반올림된 소수 매수 기록도 삭제된다(원가 부족 409 아님)", { skip }, async () => {
  flagOn();
  const { id: b } = await createForeignHolding("SCHD.K");
  const buy = async (date: string) => {
    const body = await call(`매수 ${date}`, purchasesRoute.POST(post("/purchases", {
      date, currency: "USD", items: [{ holdingId: b, quantity: "0.00000001", price: "1" }],
    })), 201);
    return String(body.recordId);
  };
  await buy("2026-11-01");
  const r2 = await buy("2026-11-02");
  assert.deepEqual(await cb(b), {
    total_cost: null, total_shares: null, total_cost_dec: "0.0000", total_shares_dec: "0.00000002", total_settled_krw: null, currency_code: "USD",
  });
  await call("삭제", purchaseDeleteRoute.DELETE(authRequest("DELETE", { url: `${URL_BASE}/purchases/${r2}` }), { params: Promise.resolve({ id: r2 }) }), 200);
  assert.deepEqual(await cb(b), {
    total_cost: null, total_shares: null, total_cost_dec: "0.0000", total_shares_dec: "0.00000001", total_settled_krw: null, currency_code: "USD",
  });
  assert.equal((await one("SELECT shares_dec::text FROM holdings WHERE id = $1", [b])).shares_dec, "0.00000001");
  await assertForeignLegacyNull("반올림 0 원가 삭제");
});

test("플래그 ON: 매수 삭제는 외화 행을 새 컬럼으로 비교·차감한다(0001 시절 옛 컬럼 0 이 남은 외화 행)", { skip }, async () => {
  flagOn();
  const { id: b } = await createForeignHolding("SCHD.K");
  const body = await call("매수", purchasesRoute.POST(post("/purchases", {
    date: "2026-11-01", currency: "USD", items: [{ holdingId: b, quantity: "1.5", price: "28" }],
  })), 201);
  const r = String(body.recordId);
  // 0001 시절 손으로 넣은 외화 행처럼 옛 INTEGER 컬럼이 0 이다 — COALESCE(옛, 새) 면 0 을 골라 '수량 부족'으로 거절됐다
  await db.pool.query("UPDATE holdings SET shares = 0 WHERE id = $1", [b]);
  await db.pool.query("UPDATE cost_basis SET total_shares = 0, total_cost = 0 WHERE holding_id = $1", [b]);
  await call("삭제", purchaseDeleteRoute.DELETE(authRequest("DELETE", { url: `${URL_BASE}/purchases/${r}` }), { params: Promise.resolve({ id: r }) }), 200);
  assert.deepEqual(await cb(b), {
    total_cost: 0, total_shares: 0, total_cost_dec: "0.0000", total_shares_dec: "0.00000000", total_settled_krw: null, currency_code: "USD",
  }, "새 컬럼만 차감하고 외화 행의 옛 값은 건드리지 않는다");
  assert.deepEqual(await one("SELECT shares, shares_dec::text FROM holdings WHERE id = $1", [b]), { shares: 0, shares_dec: "0.00000000" });
});

test("플래그 ON: 한 매수 기록 안 통화 혼합은 거절, 원화 매수는 예전 그대로", { skip }, async () => {
  flagOn();
  const { id: usd } = await createForeignHolding("AAPL.O");
  const krwBody = await call("원화 보유", holdingsRoute.POST(post("/holdings", { code: "069500", name: "KODEX 200", category: "국내주식", shares: 0 })), 201);
  const krw = String(krwBody.id);
  await call("혼합", purchasesRoute.POST(post("/purchases", {
    date: "2026-11-10", currency: "USD",
    items: [{ holdingId: usd, quantity: "1", price: "200" }, { holdingId: krw, quantity: 1, price: 40000, cost: 40000 }],
  })), 400);
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM purchase_records")).n, 0, "아무것도 쓰지 않는다");
  // 보유 통화와 다른 currency 를 보내면 거절
  await call("통화 다름", purchasesRoute.POST(post("/purchases", {
    date: "2026-11-10", currency: legacyCurrency, items: [{ holdingId: usd, quantity: "1", price: "200" }],
  })), 409);
  // 원화 매수(새 필드 없이)는 예전 그대로 — 정수만
  await call("원화 소수 거절", purchasesRoute.POST(post("/purchases", { date: "2026-11-10", items: [{ holdingId: krw, quantity: 1.5, price: 40000, cost: 60000 }] })), 400);
  await call("원화 매수", purchasesRoute.POST(post("/purchases", { date: "2026-11-10", items: [{ holdingId: krw, quantity: 2, price: 40000, cost: 80000 }] })), 201);
  const k = await one("SELECT shares, shares_dec::text, currency_code FROM holdings WHERE id = $1", [krw]);
  assert.deepEqual(k, { shares: 2, shares_dec: "2.00000000", currency_code: legacyCurrency });
});

test("구버전 앱 보호: 외화 보유에 옛 방식 숫자(현재가·수량·평단·매수·매도·배당·가져오기)를 쓰면 거절", { skip }, async () => {
  flagOn();
  const { id: a } = await createForeignHolding("AAPL.O", { shares: "1", avg_price: "200" });
  const before = await one("SELECT shares_dec::text, current_price_dec::text FROM holdings WHERE id = $1", [a]);

  const pat = await call("PATCH current_price", holdingsRoute.PATCH(patch("/holdings", { id: a, current_price: 300000 })), 409);
  assert.equal(pat.code, "foreign_holding_legacy_field");
  await call("PATCH shares", holdingsRoute.PATCH(patch("/holdings", { id: a, shares: 3, avg_price: 250000 })), 409);
  await call("PATCH avg_price", holdingsRoute.PATCH(patch("/holdings", { id: a, avg_price: 250000 })), 409);
  await call("PATCH code", holdingsRoute.PATCH(patch("/holdings", { id: a, code: "AAPL2" })), 409);
  await call("즉시 매수(통화 없음)", tradesRoute.POST(post("/trades", { holdingId: a, action: "buy", quantity: 1, price: 250000 })), 409);
  await call("즉시 매도(통화 없음)", tradesRoute.POST(post("/trades", { holdingId: a, action: "sell", quantity: 1, price: 250000 })), 409);
  await call("일괄 매수(통화 없음)", purchasesRoute.POST(post("/purchases", { date: "2026-11-10", items: [{ holdingId: a, quantity: 1, price: 250000, cost: 250000 }] })), 409);
  await call("배당(amount 숫자)", dividendsRoute.POST(post("/dividends", { holdingId: a, amount: 500, date: "2026-11-10" })), 409);
  const batch = await call("자동 조회 배당", batchRoute.POST(post("/dividends/batch", { items: [{ holdingId: a, amount: 500, date: "2026-11-10", memo: "x" }] })), 200);
  assert.equal(batch.inserted, 0);
  await call("가져오기", importRoute.POST(post("/import", { items: [{ date: "2026-11-10", code: "AAPL", name: "애플", type: "매수", qty: 1, price: 250000, amount: 250000 }] })), 400);
  // 이름·목표 비중 같은 금액이 아닌 값은 바꿀 수 있다
  await call("PATCH 이름", holdingsRoute.PATCH(patch("/holdings", { id: a, name: "애플(미국)", target_pct: 10 })), 200);

  const afterRow = await one("SELECT shares_dec::text, current_price_dec::text FROM holdings WHERE id = $1", [a]);
  assert.deepEqual(afterRow, before, "외화 보유 값은 바뀌지 않았다");
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM dividends")).n, 0);
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM sell_items")).n, 0);
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM purchase_records")).n, 1, "보유 추가 때의 기록 하나뿐");

  // 플래그를 끄면 외화 보유에 새로 쓰는 입력도 막힌다(보호는 그대로)
  delete process.env[FLAG];
  await call("플래그 OFF 매수", tradesRoute.POST(post("/trades", { holdingId: a, action: "buy", quantity: "1", price: "200", currency: "USD" })), 409);
  await call("플래그 OFF PATCH current_price", holdingsRoute.PATCH(patch("/holdings", { id: a, current_price: 1 })), 409);
});

test("구버전 앱 보호: 통화 조회가 실패(빈 결과)해도 통화 없는 원화 매도 요청은 외화 보유에서 409 — 보유·원가·매도 행 그대로", { skip }, async () => {
  flagOn();
  const { id: a } = await createForeignHolding("AAPL.O", { shares: "1.5", avg_price: "200.25" });
  const snap = async () => ({
    h: await one("SELECT shares, shares_dec::text, current_price_dec::text FROM holdings WHERE id = $1", [a]),
    c: await cb(a),
  });
  const before = await snap();
  failCurrencyLookup.on = true;
  try {
    const res = await call("조회 실패 + 통화 없는 매도", tradesRoute.POST(post("/trades", { holdingId: a, action: "sell", quantity: 1, price: 250000 })), 409);
    assert.equal(res.shares, 0, "외화 보유 수량은 옛 계약대로 0");
    assert.equal(res.code, undefined, "사전 조회가 아니라 매도 SQL 이 거절했다");
  } finally {
    failCurrencyLookup.on = false;
  }
  assert.deepEqual(await snap(), before, "보유·원가 그대로");
  assert.equal((await one("SELECT COUNT(*)::int AS n FROM sell_items")).n, 0);
});

test("구버전 앱 보호: 하이픈 없는·중괄호 UUID 같은 비표준 id 는 400 — 외화 보유 현재가 보호를 우회하지 못한다(플래그 OFF·ON)", { skip }, async () => {
  flagOn();
  const { id: a } = await createForeignHolding("AAPL.O", { shares: "1", avg_price: "200" });
  const created = await call("자녀 외화 보유", childHoldingsRoute.POST(post(`/children/${CHILD}/holdings`, { instrumentId: (await one("SELECT instrument_id FROM holdings WHERE id = $1", [a])).instrument_id, shares: "0.5", avgPrice: "180.5" }), childParams()), 201);
  const hid = String(created.id);
  const snapshot = async () => ({
    h: await one("SELECT shares, current_price, shares_dec::text, current_price_dec::text, code FROM holdings WHERE id = $1", [a]),
    c: await one("SELECT shares, current_price, shares_dec::text, current_price_dec::text FROM child_holdings WHERE id = $1", [hid]),
  });
  const before = await snapshot();
  for (const flag of ["ON", "OFF"]) {
    if (flag === "OFF") delete process.env[FLAG];
    for (const [form, id] of [["하이픈 없음", a.replaceAll("-", "")], ["중괄호", `{${a}}`], ["대문자 하이픈 없음", a.replaceAll("-", "").toUpperCase()]]) {
      await call(`${flag} ${form} current_price`, holdingsRoute.PATCH(patch("/holdings", { id, current_price: 300000 })), 400);
      await call(`${flag} ${form} code`, holdingsRoute.PATCH(patch("/holdings", { id, code: "AAPL2" })), 400);
    }
    const childId = hid.replaceAll("-", "");
    await call(`${flag} 자녀 하이픈 없음`, childHoldingRoute.PATCH(patch(`/children/${CHILD}/holdings/${childId}`, { currentPrice: 300000 }), childParams(childId)), 400);
    // 표준 id 는 예전처럼 외화 보유에서 409
    await call(`${flag} 표준 id current_price`, holdingsRoute.PATCH(patch("/holdings", { id: a, current_price: 300000 })), 409);
    await call(`${flag} 자녀 표준 id`, childHoldingRoute.PATCH(patch(`/children/${CHILD}/holdings/${hid}`, { currentPrice: 300000 }), childParams(hid)), 409);
  }
  assert.deepEqual(await snapshot(), before, "외화 보유 값은 바뀌지 않았다");
  await assertForeignLegacyNull("비표준 id");
});

test("플래그 ON: 외화 보유 수량·평단 직접 수정은 shares_dec·avg_price_dec 와 보유 통화로", { skip }, async () => {
  flagOn();
  const { id: a } = await createForeignHolding("AAPL.O", { shares: "1", avg_price: "200", settled_krw: "260000" });
  await call("통화 없음", holdingsRoute.PATCH(patch("/holdings", { id: a, shares_dec: "2.5", avg_price_dec: "201" })), 409);
  await call("수량+평단", holdingsRoute.PATCH(patch("/holdings", { id: a, currency_code: "USD", shares_dec: "2.5", avg_price_dec: "201" })), 200);
  assert.deepEqual(await cb(a), {
    total_cost: null, total_shares: null, total_cost_dec: "502.5000", total_shares_dec: "2.50000000", total_settled_krw: null, currency_code: "USD",
  });
  await call("평단만", holdingsRoute.PATCH(patch("/holdings", { id: a, currency_code: "USD", avg_price_dec: "200.123" })), 200);
  assert.equal((await cb(a)).total_cost_dec, money(roundTo(multiply("2.5", "200.123"), 2), 4));
  await call("평단 0(수량 있음)", holdingsRoute.PATCH(patch("/holdings", { id: a, currency_code: "USD", avg_price_dec: "0" })), 400);
  await call("수량 0", holdingsRoute.PATCH(patch("/holdings", { id: a, currency_code: "USD", shares_dec: "0" })), 200);
  assert.equal(await cb(a), undefined);
  await assertForeignLegacyNull("직접 수정");
});

// ── 배당 세전·세후 ─────────────────────────────────────────────────────

test("플래그 ON: 배당 세전/세후 — 하나만 있어도 저장, 없는 값은 NULL, 외화는 옛 amount NULL", { skip }, async () => {
  flagOn();
  const { id: a } = await createForeignHolding("AAPL.O", { shares: "3", avg_price: "200" });
  const gross = await call("세전만", dividendsRoute.POST(post("/dividends", { holdingId: a, date: "2026-11-15", currency: "USD", grossAmount: "0.39" })), 201);
  assert.deepEqual(
    [gross.amount, gross.amount_dec, gross.amount_basis, gross.gross_amount, gross.withholding_tax, gross.net_amount, gross.currency_code],
    [null, "0.3900", "gross", "0.3900", null, null, "USD"]
  );
  const add = { holdingId: a, date: "2026-11-15", currency: "USD", mode: "add", requestKey: "div-1",
    grossAmount: "1.15", withholdingTax: "0.17", netAmount: "0.98", payFxRate: "1320.5", receivedKrw: "1290" };
  const net = await call("세전·원천징수·세후 + 같은 날 추가", dividendsRoute.POST(post("/dividends", add)), 201);
  assert.deepEqual(
    [net.amount, net.amount_dec, net.amount_basis, net.net_amount, net.pay_fx_rate, net.received_krw],
    [null, "0.9800", "net", "0.9800", "1320.50000000", "1290"]
  );
  const replay = await call("같은 요청 키", dividendsRoute.POST(post("/dividends", add)), 200);
  assert.equal(replay.id, net.id);
  await call("세전−원천징수≠세후", dividendsRoute.POST(post("/dividends", { holdingId: a, date: "2026-11-16", currency: "USD", grossAmount: "1", withholdingTax: "0.1", netAmount: "0.95" })), 400);
  await call("소수 3자리", dividendsRoute.POST(post("/dividends", { holdingId: a, date: "2026-11-16", currency: "USD", grossAmount: "0.123" })), 400);
  await call("세전·세후 없음", dividendsRoute.POST(post("/dividends", { holdingId: a, date: "2026-11-16", currency: "USD", withholdingTax: "0.1" })), 400);
  await call("통화 없음", dividendsRoute.POST(post("/dividends", { holdingId: a, date: "2026-11-16", grossAmount: "1" })), 409);
  await call("amount 와 함께", dividendsRoute.POST(post("/dividends", { holdingId: a, date: "2026-11-16", currency: "USD", grossAmount: "1", amount: 1 })), 400);

  // 수정: 세후만 보내면 세 칸을 그 값으로 바꾼다(세전·원천징수 NULL)
  const edited = await call("세후로 수정", dividendsRoute.PATCH(patch("/dividends", { id: gross.id, currency: "USD", netAmount: "0.40" })), 200);
  assert.deepEqual([edited.amount_dec, edited.amount_basis, edited.gross_amount, edited.net_amount], ["0.4000", "net", null, "0.4000"]);
  await call("옛 방식 amount 수정", dividendsRoute.PATCH(patch("/dividends", { id: gross.id, amount: 500 })), 409);
  await call("메모만(옛 방식)", dividendsRoute.PATCH(patch("/dividends", { id: gross.id, memo: "분기 배당" })), 200);
  const memoRow = await one("SELECT memo, amount_dec::text FROM dividends WHERE id = $1", [gross.id]);
  assert.deepEqual(memoRow, { memo: "분기 배당", amount_dec: "0.4000" });
  await call("환율 지우기", dividendsRoute.PATCH(patch("/dividends", { id: net.id, currency: "USD", payFxRate: null })), 200);
  assert.equal((await one("SELECT pay_fx_rate FROM dividends WHERE id = $1", [net.id])).pay_fx_rate, null);
  await assertForeignLegacyNull("배당");
});

test("플래그 ON: 원화 보유 배당 세전/세후 — 옛 amount 도 같은 정수, 옛 방식으로 다시 쓰면 구분을 지운다", { skip }, async () => {
  flagOn();
  const krwBody = await call("원화 보유", holdingsRoute.POST(post("/holdings", { code: "069500", name: "KODEX 200", category: "국내주식", shares: 10, avg_price: 40000 })), 201);
  const krw = String(krwBody.id);
  const row = await call("세전·세후", dividendsRoute.POST(post("/dividends", { holdingId: krw, date: "2026-11-15", currency: legacyCurrency, grossAmount: "1000", netAmount: "846" })), 201);
  assert.deepEqual([row.amount, row.amount_dec, row.amount_basis, row.gross_amount], [846, "846.0000", "net", "1000.0000"]);
  await call("원화에 지급일 환율", dividendsRoute.POST(post("/dividends", { holdingId: krw, date: "2026-11-16", currency: legacyCurrency, grossAmount: "1000", payFxRate: "1" })), 400);
  await call("원화 소수", dividendsRoute.POST(post("/dividends", { holdingId: krw, date: "2026-11-16", currency: legacyCurrency, grossAmount: "1000.5" })), 400);
  // 구버전 앱이 같은 날 옛 방식으로 덮어쓰면 세전·세후 구분을 알 수 없게 된다
  await call("옛 방식 덮어쓰기", dividendsRoute.POST(post("/dividends", { holdingId: krw, amount: 900, date: "2026-11-15" })), 201);
  const after = await one("SELECT amount, amount_dec::text, amount_basis, gross_amount, net_amount FROM dividends WHERE id = $1", [row.id]);
  assert.deepEqual(after, { amount: 900, amount_dec: "900.0000", amount_basis: "unknown", gross_amount: null, net_amount: null });
});

// ── /api/prices · 서버 시세 저장 · 자녀 계좌 ───────────────────────────

test("플래그 ON: /api/prices 는 외화 티커를 prices 숫자 맵에 넣지 않고 foreign 에 원본 통화 Decimal 로 준다", { skip }, async () => {
  flagOn();
  await register("AAPL.O");
  const body = await call("시세", pricesRoute.POST(post("/prices", { codes: ["AAPL", "005930"] })), 200);
  assert.deepEqual(body.prices, { "005930": 70000 });
  assert.deepEqual(body.foreign, { AAPL: { currency: "USD", price: "210.5", marketStatus: "CLOSE", localTradedAt: "2026-12-04T16:00:00-05:00" } });
  assert.ok(!fetched.some((u) => u.includes("/domestic/stock/AAPL")), "외화 티커는 국내 시세로 조회하지 않는다");
});

test("플래그 ON: 서버가 외화 보유·자녀 외화 보유 현재가를 시세 출처에서 받아 저장한다", { skip }, async () => {
  flagOn();
  const { id: a, instrument } = await createForeignHolding("AAPL.O", { shares: "1", avg_price: "200" });
  const krwBody = await call("원화 보유", holdingsRoute.POST(post("/holdings", { code: "069500", name: "KODEX 200", category: "국내주식", current_price: 40000 })), 201);
  const child = await call("자녀 외화 보유", childHoldingsRoute.POST(post(`/children/${CHILD}/holdings`, { instrumentId: instrument.id, shares: "0.5", avgPrice: "180.5" }), childParams()), 201);
  assert.deepEqual([child.shares, child.shares_dec, child.avg_price_dec, child.current_price_dec, child.currency_code], [null, "0.50000000", "180.500000", "210.500000", "USD"]);

  QUOTES["AAPL.O"] = { price: "215.257" };
  const res = await call("현재가 갱신", foreignPricesRoute.POST(post("/holdings/foreign-prices", {})), 200);
  assert.deepEqual(res.updated, { holdings: 1, childHoldings: 1 });
  assert.equal((await one("SELECT current_price_dec::text FROM holdings WHERE id = $1", [a])).current_price_dec, "215.257000");
  assert.equal((await one("SELECT current_price_dec::text FROM child_holdings WHERE id = $1", [child.id])).current_price_dec, "215.257000");
  const k = await one("SELECT current_price, current_price_dec::text FROM holdings WHERE id = $1", [krwBody.id]);
  assert.deepEqual(k, { current_price: 40000, current_price_dec: "40000.000000" }, "원화 보유는 건드리지 않는다");
  await assertForeignLegacyNull("시세 저장");
});

test("플래그 OFF: 서버 외화 시세 저장은 거절하고 아무것도 바꾸지 않는다(시세도 조회하지 않는다)", { skip }, async () => {
  flagOn();
  const { id: a, instrument } = await createForeignHolding("AAPL.O", { shares: "1", avg_price: "200" });
  const child = await call("자녀 외화 보유", childHoldingsRoute.POST(post(`/children/${CHILD}/holdings`, { instrumentId: instrument.id, shares: "0.5", avgPrice: "180.5" }), childParams()), 201);
  delete process.env[FLAG];
  QUOTES["AAPL.O"] = { price: "215.257" };
  fetched.length = 0;
  await call("현재가 갱신(OFF)", foreignPricesRoute.POST(post("/holdings/foreign-prices", {})), 409);
  assert.equal(fetched.length, 0, "시세 출처를 부르지 않는다");
  assert.equal((await one("SELECT current_price_dec::text FROM holdings WHERE id = $1", [a])).current_price_dec, "210.500000");
  assert.equal((await one("SELECT current_price_dec::text FROM child_holdings WHERE id = $1", [child.id])).current_price_dec, "210.500000");
});

test("플래그 ON: 자녀 계좌 외화 보유 — 소수 수량, 옛 방식 숫자 수정 거절, 같은 코드 원화 덮어쓰기 거절", { skip }, async () => {
  flagOn();
  const inst = await register("AAPL.O");
  const created = await call("자녀 외화 보유", childHoldingsRoute.POST(post(`/children/${CHILD}/holdings`, { instrumentId: inst.id, shares: "0.12345678", avgPrice: "180.5" }), childParams()), 201);
  const hid = String(created.id);
  await call("현재가 직접 지정", childHoldingsRoute.POST(post(`/children/${CHILD}/holdings`, { instrumentId: inst.id, shares: "1", currentPrice: 300000 }), childParams()), 400);
  await call("옛 방식 shares", childHoldingRoute.PATCH(patch(`/children/${CHILD}/holdings/${hid}`, { shares: 3 }), childParams(hid)), 409);
  await call("통화 없음", childHoldingRoute.PATCH(patch(`/children/${CHILD}/holdings/${hid}`, { sharesDec: "0.75" }), childParams(hid)), 409);
  const edited = await call("소수 수정", childHoldingRoute.PATCH(patch(`/children/${CHILD}/holdings/${hid}`, { currency: "USD", sharesDec: "0.75" }), childParams(hid)), 200);
  assert.deepEqual([edited.shares, edited.shares_dec, edited.avg_price_dec], [null, "0.75000000", "180.500000"]);
  // 구버전 앱이 같은 코드(AAPL)로 원화 보유를 추가하면 외화 행을 덮어쓰지 않는다
  await call("같은 코드 원화 추가", childHoldingsRoute.POST(post(`/children/${CHILD}/holdings`, { code: "AAPL", name: "애플", shares: 1, avgPrice: 250000, currentPrice: 250000 }), childParams()), 409);
  const row = await one("SELECT shares_dec::text, currency_code FROM child_holdings WHERE id = $1", [hid]);
  assert.deepEqual(row, { shares_dec: "0.75000000", currency_code: "USD" });
  // 원화 자녀 보유는 예전 그대로(정수 반올림)
  const krw = await call("자녀 원화 보유", childHoldingsRoute.POST(post(`/children/${CHILD}/holdings`, { code: "069500", name: "KODEX 200", shares: 10.6, avgPrice: 40000, currentPrice: 41000 }), childParams()), 201);
  assert.equal(krw.shares, 11);
  await assertForeignLegacyNull("자녀 계좌");
});

test(`${SCHEMA_LABEL}: 원화 행 옛 컬럼 NULL 은 ${PRE_0006 ? "CHECK 로 거절" : "들어간다(CHECK 없음)"}, 외화 행은 옛 컬럼 NULL 허용`, { skip }, async () => {
  const krwNull = db.pool.query(
    "INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares, current_price, shares_dec, current_price_dec) VALUES ($1, $2, 'X1', 'x', '주식', '기타', NULL, 0, 0, 0)",
    [U1, ACC]
  );
  if (PRE_0006) {
    await assert.rejects(krwNull, (error: { code?: string; constraint?: string }) => error.code === "23514" && error.constraint === "holdings_legacy_values_present");
  } else {
    await krwNull;
  }
  await db.pool.query(
    "INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares, current_price, shares_dec, current_price_dec, currency_code) VALUES ($1, $2, 'X2', 'x', '주식', '기타', NULL, NULL, 0, 0, 'USD')",
    [U1, ACC]
  );
  const nullable = await one(
    "SELECT COUNT(*)::int AS n FROM information_schema.columns WHERE table_name = 'holdings' AND column_name IN ('shares', 'current_price') AND is_nullable = 'YES'"
  );
  assert.equal(nullable.n, 2);
});
