// 외화 플래그를 켜기 전 서버 후속 4건 통합 테스트 — 실제 Postgres 에 테스트 스키마(applyTestSchema: base.sql + 마이그레이션 0001~0004)를 적용하고 실제 라우트를 호출한다.
//   (a) 매수 후 평가액(total_value_after): 원화만 있는 계좌는 예전 SUM(shares × current_price)와 같고 환율을 부르지 않는다.
//       외화 보유는 현재 환율로 환산해 더하고, 환율이 없으면 빼고 fx_missing = true. SQL 결과 = loadValuation 합계.
//   (b) 거래 당시 환율 원가(cost_basis.total_cost_at_trade_fx_krw): 매수 Σ ROUND(체결금액 × fx_rate), 환율 모르면 NULL,
//       매도는 결제액 합과 같은 비율로 줄이고 sell_items 에 뺀 몫, 매수 삭제는 되돌림. 평가: 환율 손익 C·R − Cb, 수수료·기타 K − Cb.
//   (c) 외화 보유에 원화 크기 단가(시세 × 환율의 0.5~2배)는 400. 시세를 모르면 통과.
//   (d) GET /api/fx/rate — 현재/지정일 환율, 지정일 저장(잠정값 제외), 고시 없으면 404 + 가장 가까운 이전 고시일.
//   (e) 조회 계약(docs/multi-currency-api.md): GET holdings·dividends·purchases·children holdings·mobile summary·config 의
//       추가 필드 — 원화만 있으면 기존 필드 그대로, 외화는 원본 통화 값·손익 3분할·환율 기준 시각·환율 없음.
// 네이버 응답은 고정값(외부에 요청하지 않는다). TEST_DATABASE_URL 이 없으면 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import test, { after, before, beforeEach, mock } from "node:test";

import { authRequest } from "@/test/api-helpers";
import { applyTestSchema, createPgTestDb, todayKst, type PgTestDb } from "@/test/pg-sql";
import { roundTo, toDecimalString } from "@/lib/money";

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString ? false : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const U1 = "abababab-0000-4000-8000-000000000001";
const ACC = "abababab-0000-4000-8000-0000000000a1";
const URL_BASE = "https://pension.test/api";
const FLAG = "FOREIGN_WRITES_ENABLED";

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
let instrumentsRoute: typeof import("@/app/api/instruments/route");
let tradesRoute: typeof import("@/app/api/trades/route");
let purchasesRoute: typeof import("@/app/api/purchases/route");
let purchaseDeleteRoute: typeof import("@/app/api/purchases/[id]/route");
let fxRateRoute: typeof import("@/app/api/fx/rate/route");
let valuationData: typeof import("@/lib/valuation-data");
let fxModule: typeof import("@/lib/fx");
let dividendsRoute: typeof import("@/app/api/dividends/route");
let mobileSummaryRoute: typeof import("@/app/api/mobile/portfolio-summary/route");
let childHoldingsRoute: typeof import("@/app/api/children/[id]/holdings/route");
let configRoute: typeof import("@/app/api/config/route");

// ── 네이버 응답 고정값 ────────────────────────────────────────────────
const BASIC: Record<string, { symbolCode: string; stockName: string; stockEndType: string; exchange: string }> = {
  "AAPL.O": { symbolCode: "AAPL", stockName: "애플", stockEndType: "stock", exchange: "NASDAQ" },
  "SCHD.K": { symbolCode: "SCHD", stockName: "Schwab US Dividend Equity ETF", stockEndType: "etf", exchange: "AMEX" },
};
const QUOTES: Record<string, string> = {};
/** 현재 환율 응답: null 이면 실패(409) */
let fxClose: string | null = "1,400.00";
/** 일별 고시 목록(날짜 내림차순) */
let history: { localTradedAt: string; closePrice: string }[] = [];

const realFetch = globalThis.fetch;
const fetched: string[] = [];
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
function stubFetch(input: RequestInfo | URL): Response {
  const url = new URL(String(input instanceof Request ? input.url : input));
  fetched.push(url.href);
  if (url.hostname === "api.stock.naver.com" && url.pathname.startsWith("/marketindex/exchange/FX_USDKRW")) {
    if (fxClose === null) return json({ code: "StockConflict" }, 409);
    if (url.pathname.endsWith("/prices")) {
      const page = Number(url.searchParams.get("page"));
      const size = Number(url.searchParams.get("pageSize"));
      return json(history.slice((page - 1) * size, page * size));
    }
    return json({
      exchangeInfo: {
        stockExchangeType: { code: "HANA", nameKor: "하나은행" }, reutersCode: "FX_USDKRW", symbolCode: "USD", name: "미국 USD",
        fullName: null, description: "하나은행 고시회차", localTradedAt: "2026-12-04T16:28:33+09:00", closePrice: fxClose,
        marketStatus: "OPEN", priceDataType: "NOTICE_ROUND", unit: "KRW", degreeCount: 413,
      },
    });
  }
  if (url.hostname === "api.stock.naver.com" && url.pathname.startsWith("/stock/")) {
    const code = decodeURIComponent(url.pathname.split("/")[2] ?? "");
    const b = BASIC[code];
    if (!b) return json({ code: "StockConflict" }, 409);
    return json({
      stockName: b.stockName, stockNameEng: b.stockName, reutersCode: code, symbolCode: b.symbolCode,
      stockEndType: b.stockEndType, nationType: "USA", nationCode: null,
      currencyType: { code: "USD", text: "USD", name: "USD" },
      stockExchangeType: { code: "X", nationType: "USA", name: b.exchange, nationCode: "USA" },
      stockExchangeName: b.exchange, closePrice: QUOTES[code] ?? "1",
    });
  }
  if (url.hostname === "polling.finance.naver.com" && url.pathname.startsWith("/api/realtime/worldstock/stock/")) {
    const codes = decodeURIComponent(url.pathname.slice("/api/realtime/worldstock/stock/".length)).split(",");
    const datas = codes.filter((c) => QUOTES[c]).map((c) => ({
      reutersCode: c, closePriceRaw: QUOTES[c], currencyType: { code: "USD" }, marketStatus: "CLOSE", localTradedAt: "2026-12-04T16:00:00-05:00",
    }));
    return json({ pollingInterval: 70000, datas, time: "20261205120000" });
  }
  return json({ error: "stub: 없는 경로" }, 404);
}

before(async () => {
  if (!connectionString) return;
  db = await createPgTestDb(connectionString);
  mock.module("@/lib/db", { namedExports: { sql: db.sql } });
  await applyTestSchema(db.pool);
  const accounts = await import("@/lib/portfolio-accounts");
  await accounts.ensurePortfolioAccountSchema();
  holdingsRoute = await import("@/app/api/holdings/route");
  instrumentsRoute = await import("@/app/api/instruments/route");
  tradesRoute = await import("@/app/api/trades/route");
  purchasesRoute = await import("@/app/api/purchases/route");
  purchaseDeleteRoute = await import("@/app/api/purchases/[id]/route");
  fxRateRoute = await import("@/app/api/fx/rate/route");
  valuationData = await import("@/lib/valuation-data");
  fxModule = await import("@/lib/fx");
  dividendsRoute = await import("@/app/api/dividends/route");
  mobileSummaryRoute = await import("@/app/api/mobile/portfolio-summary/route");
  childHoldingsRoute = await import("@/app/api/children/[id]/holdings/route");
  configRoute = await import("@/app/api/config/route");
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
  fxClose = "1,400.00";
  history = [];
  for (const k of Object.keys(QUOTES)) delete QUOTES[k];
  QUOTES["AAPL.O"] = "210.5";
  QUOTES["SCHD.K"] = "27.81";
  fxModule.clearFxCache();
  valuationData.clearFxFailureGrace();
  await db.sql`DELETE FROM users`;
  await db.sql`DELETE FROM instruments`;
  await db.sql`DELETE FROM fx_rates`;
  await db.sql`INSERT INTO users (id, email) VALUES (${U1}, ${"preflag@pension.local"})`;
  await db.sql`INSERT INTO profiles (id, email) VALUES (${U1}, ${"preflag@pension.local"})`;
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name, display_order) VALUES (${ACC}, ${U1}, ${"내 계좌"}, ${0})`;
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
const del = (id: string, status: number) =>
  call(`삭제 ${id}`, purchaseDeleteRoute.DELETE(authRequest("DELETE", { url: `${URL_BASE}/purchases/${id}` }), { params: Promise.resolve({ id }) }), status);

async function krwHolding(code: string, shares: number, avg: number, current: number) {
  const body = await call(`원화 보유 ${code}`, holdingsRoute.POST(post("/holdings", { code, name: `종목${code}`, category: "주식", current_price: current, shares, avg_price: avg })), 201);
  return String(body.id);
}

async function foreignHolding(quoteCode: string, extra: Record<string, unknown> = {}) {
  const reg = await call(`등록 ${quoteCode}`, instrumentsRoute.POST(post("/instruments", { quoteCode })), 201);
  const inst = reg.instrument as Record<string, string>;
  const body = await call("외화 보유 추가", holdingsRoute.POST(post("/holdings", { instrument_id: inst.id, ...extra })), 201);
  return String(body.id);
}

/** 예전 계산(원화 보유만의 수량 × 현재가 합 — 예전에는 옛 INTEGER 컬럼 합이었고, 외화 행은 옛 컬럼이 NULL 이라 빠졌다) */
async function legacySum() {
  return String((await one(
    "SELECT COALESCE(ROUND(SUM(shares_dec * current_price_dec) FILTER (WHERE currency_code = mc_legacy_currency_code())), 0)::text AS v FROM holdings WHERE account_id = $1",
    [ACC]
  )).v);
}

async function latestRecord() {
  return one("SELECT id, total_value_after::text AS v, fx_missing FROM purchase_records WHERE account_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1", [ACC]);
}

/** loadValuation 합계(평가 모듈)를 기준 통화 자릿수로 반올림 */
async function valuationTotal() {
  const v = await valuationData.loadValuation(U1, ACC);
  return { value: toDecimalString(roundTo(v.totals.marketValueBase, 0)), incomplete: v.totals.incomplete, v };
}

// ── (a) 매수 후 평가액 ─────────────────────────────────────────────────

test("(a) 원화만 있는 계좌: 매수 후 평가액은 예전 SUM(shares × current_price)와 같고, 환율을 부르지 않는다", { skip }, async () => {
  const a = await krwHolding("069500", 10, 30000, 31000);
  let rec = await latestRecord();
  assert.deepEqual([rec.v, rec.fx_missing], [await legacySum(), false]);
  const b = await krwHolding("360750", 0, 0, 15000);
  await call("원화 매수", purchasesRoute.POST(post("/purchases", {
    date: "2026-11-10", items: [{ holdingId: a, quantity: 3, price: 31500, cost: 94600 }, { holdingId: b, quantity: 7, price: 15020, cost: 105200 }],
  })), 201);
  rec = await latestRecord();
  assert.deepEqual([rec.v, rec.fx_missing], [await legacySum(), false]);
  assert.equal(rec.v, String(13 * 31000 + 7 * 15000));
  await call("원화 즉시 매수", tradesRoute.POST(post("/trades", { holdingId: b, action: "buy", quantity: 2, price: 15100, date: "2026-11-11" })), 200);
  rec = await latestRecord();
  assert.deepEqual([rec.v, rec.fx_missing], [await legacySum(), false]);
  assert.deepEqual([rec.v, false], [(await valuationTotal()).value, (await valuationTotal()).incomplete]);
  assert.ok(!fetched.some((u) => u.includes("marketindex")), "원화만 있으면 환율을 조회하지 않는다");
});

test("(a) 외화 보유가 있으면 현재 환율로 환산해 더하고(평가 모듈 합계와 같다), 환율이 없으면 빼고 fx_missing", { skip }, async () => {
  process.env[FLAG] = "1";
  const k = await krwHolding("069500", 10, 30000, 31000);
  await foreignHolding("AAPL.O", { shares: "2", avg_price: "200" });
  let rec = await latestRecord();
  // 원화 310,000 + 2 × 210.5 × 1,400 = 899,400
  assert.deepEqual([rec.v, rec.fx_missing], ["899400", false]);
  assert.equal(await legacySum(), "310000", "예전 계산은 외화 보유를 빼먹었다");
  const t1 = await valuationTotal();
  assert.deepEqual([t1.value, t1.incomplete], ["899400", false]);

  // 원화 매수여도 계좌의 외화 보유를 함께 평가한다
  await call("원화 즉시 매수", tradesRoute.POST(post("/trades", { holdingId: k, action: "buy", quantity: 1, price: 31000, date: "2026-11-12" })), 200);
  rec = await latestRecord();
  assert.deepEqual([rec.v, rec.fx_missing], ["930400", false]);

  // 환율 조회 실패 + 저장된 값도 없음 → 외화 보유를 빼고 fx_missing = true (지어내지 않는다)
  fxClose = null;
  fxModule.clearFxCache();
  valuationData.clearFxFailureGrace();
  await db.sql`DELETE FROM fx_rates`;
  await call("원화 즉시 매수(환율 없음)", tradesRoute.POST(post("/trades", { holdingId: k, action: "buy", quantity: 1, price: 31000, date: "2026-11-13" })), 200);
  rec = await latestRecord();
  assert.deepEqual([rec.v, rec.fx_missing], ["372000", true]);
  valuationData.clearFxFailureGrace();
  const t2 = await valuationTotal();
  assert.deepEqual([t2.value, t2.incomplete], ["372000", true]);

  // 조회 경로가 fx_missing 을 돌려줘 부분 합계를 구분할 수 있다(기존 필드는 그대로, 필드 추가만)
  await db.pool.query(
    "INSERT INTO purchase_records (user_id, account_id, date, total_spent, total_value_after, total_spent_dec) VALUES ($1, $2, '2026-01-02', 1000, 1000, 1000)",
    [U1, ACC]
  );
  const listed = await call("매수 기록 조회", purchasesRoute.GET(authRequest("GET", { url: `${URL_BASE}/purchases?limit=10` })), 200);
  const byDate = new Map((listed.records as Record<string, unknown>[]).map((r) => [String(r.date), r]));
  assert.deepEqual(
    ["2026-11-12", "2026-11-13", "2026-01-02"].map((d) => [byDate.get(d)?.fx_missing, byDate.get(d)?.total_value_after]),
    [[false, "930400"], [true, "372000"], [null, "1000"]], // BIGINT 는 문자열(기존 응답과 같다)
    "false = 완전, true = 환율 없는 외화 보유를 뺀 부분 합계, null = 기록 안 함(0004 이전)"
  );
  const { getPurchaseRecords } = await import("@/lib/queries");
  const rows = await getPurchaseRecords(U1, 10, 0, ACC);
  assert.deepEqual(rows.filter((r) => r.date === "2026-11-13").map((r) => r.fx_missing), [true]);
});

test("(a) 환율 조회 실패여도 저장된 환율이 있으면 그 값으로 환산한다(stored)", { skip }, async () => {
  process.env[FLAG] = "1";
  await foreignHolding("SCHD.K"); // 수량 0 → 기록 없음
  const s = String((await one("SELECT id FROM holdings WHERE code = 'SCHD'")).id);
  fxClose = null;
  fxModule.clearFxCache();
  await db.pool.query(
    `INSERT INTO fx_rates (base_currency, quote_currency, rate, quoted_rate, quoted_unit, rate_kind, source, rate_date, quoted_at)
     VALUES ('USD', 'KRW', 1350, 1350, 1, 'base_rate', 'naver_hana', '2026-12-01', '2026-12-01T01:00:00Z')`
  );
  await call("외화 매수", purchasesRoute.POST(post("/purchases", { date: "2026-12-01", currency: "USD", items: [{ holdingId: s, quantity: "3", price: "27.5" }] })), 201);
  const rec = await latestRecord();
  // 3 × 27.81(시세, 현재가 그대로) × 1,350 = 112,630.5 → 112,631
  assert.deepEqual([rec.v, rec.fx_missing], ["112631", false]);
});

// ── (b) 거래 당시 환율 원가 · 수수료 분리 ───────────────────────────────

async function cb(holdingId: string) {
  return one(
    `SELECT total_cost_dec::text AS c, total_shares_dec::text AS s, total_settled_krw::text AS k, total_cost_at_trade_fx_krw::text AS cb
     FROM cost_basis WHERE holding_id = $1`,
    [holdingId]
  );
}

test("(b) 매수는 Σ ROUND(체결금액 × 거래 환율)을 쌓고, 매도는 결제액 합과 같은 비율로 줄인다. 평가: 주가/환율/수수료·기타", { skip }, async () => {
  process.env[FLAG] = "1";
  const a = await foreignHolding("AAPL.O");
  await call("매수 1", purchasesRoute.POST(post("/purchases", {
    date: "2026-11-01", currency: "USD", items: [{ holdingId: a, quantity: "2", price: "200", fxRate: "1300", settledKrw: "525000" }],
  })), 201);
  assert.deepEqual(await cb(a), { c: "400.0000", s: "2.00000000", k: "525000", cb: "520000" });
  await call("매수 2", tradesRoute.POST(post("/trades", {
    holdingId: a, action: "buy", quantity: "1", price: "210", fxRate: "1350.5", settledKrw: "285000", date: "2026-11-02", currency: "USD",
  })), 200);
  // 210 × 1350.5 = 283,605
  assert.deepEqual(await cb(a), { c: "610.0000", s: "3.00000000", k: "810000", cb: "803605" });

  // 평가: 현재가 210.5(시세 — 매매 체결가 210 이 덮어쓰지 않는다), 환율 1,400
  let { v } = await valuationTotal();
  let h = v.holdings[0].holding.valuation!;
  assert.equal(h.cost_at_trade_fx_krw, "803605");
  assert.equal(h.fx_pnl_krw, 610 * 1400 - 803605); // 50,395 — 수수료가 섞이지 않는다
  assert.equal(h.fee_other_krw, 810000 - 803605); // 6,395
  assert.equal(h.price_pnl_krw, (3 * 210.5 - 610) * 1400);
  assert.equal(v.totals.feeOtherBase!.toFixed(), "6395");

  // 매도 1.5주: 남는 원가 = ROUND(803605 − 803605 × 1.5 / 3) = ROUND(401802.5) = 401803
  await call("매도", tradesRoute.POST(post("/trades", {
    holdingId: a, action: "sell", quantity: "1.5", price: "220", settledKrw: "460000", fxRate: "1390", date: "2026-11-03", currency: "USD",
  })), 200);
  assert.deepEqual(await cb(a), { c: "305.0000", s: "1.50000000", k: "405000", cb: "401803" });
  const sell = await one("SELECT removed_cost_krw::text AS k, removed_cost_at_trade_fx_krw::text AS cb FROM sell_items WHERE holding_id = $1", [a]);
  assert.deepEqual(sell, { k: "405000", cb: "401802" });

  // 거래 환율 없는 매수 → 모름(NULL), 환율 손익·수수료·기타는 null
  await call("매수(환율 없음)", tradesRoute.POST(post("/trades", {
    holdingId: a, action: "buy", quantity: "0.5", price: "200", settledKrw: "140000", date: "2026-11-04", currency: "USD",
  })), 200);
  assert.equal((await cb(a)).cb, null);
  ({ v } = await valuationTotal());
  h = v.holdings[0].holding.valuation!;
  assert.deepEqual([h.fx_pnl_krw, h.fee_other_krw, h.cost_at_trade_fx_krw], [null, null, null]);
  assert.notEqual(h.price_pnl_krw, null, "주가 손익은 그대로 계산된다");
  // 매도해도 NULL 유지, 매도 행의 뺀 몫도 NULL
  await call("매도(모름)", tradesRoute.POST(post("/trades", { holdingId: a, action: "sell", quantity: "0.5", price: "220", date: "2026-11-05", currency: "USD" })), 200);
  assert.equal((await cb(a)).cb, null);
  assert.equal((await one("SELECT removed_cost_at_trade_fx_krw FROM sell_items WHERE date = '2026-11-05'")).removed_cost_at_trade_fx_krw, null);
  // 모두 판 뒤 다시 사면 새로 시작한다(결제액 합과 같은 규칙)
  await call("전량 매도", tradesRoute.POST(post("/trades", { holdingId: a, action: "sell", quantity: "1.5", price: "220", date: "2026-11-06", currency: "USD" })), 200);
  assert.equal((await cb(a)).cb, null, "모르는 값은 전량 매도해도 0 으로 바꾸지 않는다");
  await call("다시 매수", tradesRoute.POST(post("/trades", {
    holdingId: a, action: "buy", quantity: "1", price: "205", fxRate: "1400", date: "2026-11-07", currency: "USD",
  })), 200);
  assert.equal((await cb(a)).cb, "287000");
});

test("(b) 보유 추가 초기 수량·직접 수정·매수 삭제", { skip }, async () => {
  process.env[FLAG] = "1";
  const a = await foreignHolding("AAPL.O", { shares: "1.5", avg_price: "200.25", fx_rate: "1300.5", settled_krw: "390800" });
  // 300.375 → 300.38 × 1300.5 = 390,644.19 → 390,644
  assert.deepEqual(await cb(a), { c: "300.3800", s: "1.50000000", k: "390800", cb: "390644" });
  const buy = async (date: string, fxRate?: string) => {
    const body = await call(`매수 ${date}`, purchasesRoute.POST(post("/purchases", {
      date, currency: "USD", items: [{ holdingId: a, quantity: "1", price: "200", settledKrw: "270000", ...(fxRate ? { fxRate } : {}) }],
    })), 201);
    return String(body.recordId);
  };
  const r1 = await buy("2026-11-10", "1330");
  assert.equal((await cb(a)).cb, String(390644 + 266000));
  const removed = await del(r1, 200);
  assert.equal((removed.foreignHoldings as Record<string, unknown>[])[0].totalCostAtTradeFxKrw, "390644");
  assert.equal((await cb(a)).cb, "390644", "매수 삭제는 그 매수의 몫을 정확히 뺀다");
  const r2 = await buy("2026-11-11"); // 환율 모름 → 합 NULL
  assert.equal((await cb(a)).cb, null);
  await del(r2, 200);
  assert.equal((await cb(a)).cb, null, "모르는 값은 되돌려도 모름");
  // 직접 수정한 원가는 거래 환율 원가를 모른다
  const s2 = await foreignHolding("SCHD.K", { shares: "1", avg_price: "27", fx_rate: "1300" });
  assert.equal((await cb(s2)).cb, "35100");
  await call("평단만 수정", holdingsRoute.PATCH(patch("/holdings", { id: s2, avg_price_dec: "28", currency_code: "USD" })), 200);
  assert.equal((await cb(s2)).cb, null);
});

// ── (c) 원화 크기 단가 거절 ─────────────────────────────────────────────

test("(c) 외화 보유에 원화로 환산한 단가(시세 × 환율의 0.5~2배)는 경로마다 400, 아무것도 바뀌지 않는다", { skip }, async () => {
  process.env[FLAG] = "1";
  const a = await foreignHolding("AAPL.O", { shares: "1", avg_price: "200" });
  const before = await cb(a);
  const records = async () => Number((await one("SELECT COUNT(*)::int AS n FROM purchase_records")).n);
  const n0 = await records();
  // AAPL 210.5 × 1,400 = 294,700
  const r1 = await call("매수 기록", purchasesRoute.POST(post("/purchases", {
    date: "2026-11-01", currency: "USD", items: [{ holdingId: a, quantity: "1", price: "294700" }],
  })), 400);
  assert.equal(r1.code, "base_scale_price");
  assert.match(String(r1.error), /294700원/);
  const r2 = await call("즉시 매수", tradesRoute.POST(post("/trades", { holdingId: a, action: "buy", quantity: "1", price: "300000", currency: "USD" })), 400);
  assert.equal(r2.code, "base_scale_price");
  await call("즉시 매도", tradesRoute.POST(post("/trades", { holdingId: a, action: "sell", quantity: "0.5", price: "200000", currency: "USD" })), 400);
  await call("평단 수정", holdingsRoute.PATCH(patch("/holdings", { id: a, avg_price_dec: "290000", currency_code: "USD" })), 400);
  await call("수량·평단 수정", holdingsRoute.PATCH(patch("/holdings", { id: a, shares_dec: "2", avg_price_dec: "290000", currency_code: "USD" })), 400);
  // SCHD 27.81 × 1,400 = 38,934
  const reg = await call("SCHD 등록", instrumentsRoute.POST(post("/instruments", { quoteCode: "SCHD.K" })), 201);
  const r3 = await call("보유 추가 평단", holdingsRoute.POST(post("/holdings", {
    instrument_id: (reg.instrument as Record<string, string>).id, shares: "1", avg_price: "38000",
  })), 400);
  assert.equal(r3.code, "base_scale_price");
  assert.equal(Number((await one("SELECT COUNT(*)::int AS n FROM holdings WHERE code = 'SCHD'")).n), 0);
  assert.deepEqual(await cb(a), before);
  assert.equal(await records(), n0);
  assert.equal((await one("SELECT current_price_dec::text AS p FROM holdings WHERE id = $1", [a])).p, "210.500000");

  // 원본 통화 단가는 통과(두 배 비싸도)
  await call("정상 매수", purchasesRoute.POST(post("/purchases", { date: "2026-11-02", currency: "USD", items: [{ holdingId: a, quantity: "1", price: "421" }] })), 201);
  // 시세를 모르면 막지 않는다(기록만)
  delete QUOTES["AAPL.O"];
  const warn = mock.method(console, "warn", () => {});
  try {
    await call("시세 모름", purchasesRoute.POST(post("/purchases", { date: "2026-11-03", currency: "USD", items: [{ holdingId: a, quantity: "1", price: "294700" }] })), 201);
    assert.ok(warn.mock.calls.some((c) => String(c.arguments[0]).includes("POST /api/purchases") && String(c.arguments[0]).includes("no_quote")));
  } finally {
    warn.mock.restore();
  }
});

test("(c) 환율을 모르면 막지 않는다(기록만)", { skip }, async () => {
  process.env[FLAG] = "1";
  const a = await foreignHolding("AAPL.O");
  fxClose = null;
  fxModule.clearFxCache();
  valuationData.clearFxFailureGrace();
  await db.sql`DELETE FROM fx_rates`;
  const warn = mock.method(console, "warn", () => {});
  try {
    await call("환율 모름", tradesRoute.POST(post("/trades", { holdingId: a, action: "buy", quantity: "1", price: "294700", currency: "USD" })), 200);
    assert.ok(warn.mock.calls.some((c) => String(c.arguments[0]).includes("no_fx")));
  } finally {
    warn.mock.restore();
  }
});

// ── (d) GET /api/fx/rate ───────────────────────────────────────────────

/** 오늘(KST) 이전 평일들의 일별 고시(내림차순). skip 에 든 날은 뺀다(휴일). */
function weekdayHistory(count: number, skipDates: string[] = []) {
  const rows: { localTradedAt: string; closePrice: string }[] = [];
  const today = todayKst();
  let t = Date.parse(`${today}T00:00:00Z`) - 86400000;
  while (rows.length < count) {
    const d = new Date(t);
    const date = d.toISOString().slice(0, 10);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6 && !skipDates.includes(date)) {
      rows.push({ localTradedAt: date, closePrice: `1,${300 + (rows.length % 90)}.50` });
    }
    t -= 86400000;
  }
  return rows;
}

test("(d) 현재 환율: 같은 응답 형태, fx_rates 에 저장", { skip }, async () => {
  const body = await call("현재 환율", fxRateRoute.GET(get("/fx/rate?base=USD")), 200);
  assert.deepEqual(
    [body.base, body.quote, body.rate, body.quoted_unit, body.source, body.status, body.stored, body.provisional, body.rate_date, body.quoted_at],
    ["USD", "KRW", "1400.00000000", 1, "naver_hana", "fresh", true, false, "2026-12-04", "2026-12-04T07:28:33Z"]
  );
  assert.equal((await one("SELECT id::text FROM fx_rates")).id, body.fx_rate_id);
});

test("(d) 지정일 환율: 고시를 돌려주고 저장(rate_date = 고시일, 시각 없음), 잠정값은 저장하지 않는다", { skip }, async () => {
  history = weekdayHistory(80);
  const target = history[3];
  const body = await call("지정일", fxRateRoute.GET(get(`/fx/rate?base=USD&date=${target.localTradedAt}`)), 200);
  assert.deepEqual(
    [body.status, body.rate_date, body.quoted_at, body.quoted_rate, body.provisional, body.stored],
    ["historical", target.localTradedAt, null, toDecimalString(target.closePrice.replace(",", "")), false, true]
  );
  const row = await one("SELECT rate::text, to_char(rate_date, 'YYYY-MM-DD') AS d, quoted_at FROM fx_rates WHERE id = $1", [body.fx_rate_id]);
  assert.deepEqual(row, { rate: toDecimalString(target.closePrice.replace(",", ""), 8), d: target.localTradedAt, quoted_at: null });
  // 같은 날을 다시 불러도 같은 행
  const again = await call("지정일 다시", fxRateRoute.GET(get(`/fx/rate?base=USD&date=${target.localTradedAt}`)), 200);
  assert.equal(again.fx_rate_id, body.fx_rate_id);
  // 목록의 최신 행 = 잠정값 → 저장하지 않는다
  const latest = await call("최신 행", fxRateRoute.GET(get(`/fx/rate?base=USD&date=${history[0].localTradedAt}`)), 200);
  assert.deepEqual([latest.provisional, latest.stored, latest.fx_rate_id], [true, false, null]);
  assert.equal(Number((await one("SELECT COUNT(*)::int AS n FROM fx_rates WHERE quoted_at IS NULL")).n), 1);
});

test("(d) 그날 고시가 없으면 404 + 가장 가까운 이전 고시일(참고), 저장·대입 없음", { skip }, async () => {
  const all = weekdayHistory(80);
  history = all;
  // 주말
  const saturday = (() => {
    let t = Date.parse(`${all[10].localTradedAt}T00:00:00Z`);
    while (new Date(t).getUTCDay() !== 6) t += 86400000;
    return new Date(t).toISOString().slice(0, 10);
  })();
  const weekend = await call("주말", fxRateRoute.GET(get(`/fx/rate?base=USD&date=${saturday}`)), 404);
  assert.equal(weekend.nearest_previous_date, new Date(Date.parse(`${saturday}T00:00:00Z`) - 86400000).toISOString().slice(0, 10));
  assert.ok(!("rate" in weekend), "다른 날의 값을 대신 돌려주지 않는다");
  // 평일 휴일
  const holiday = all[5].localTradedAt;
  history = all.filter((r) => r.localTradedAt !== holiday);
  const res = await call("휴일", fxRateRoute.GET(get(`/fx/rate?base=USD&date=${holiday}`)), 404);
  assert.deepEqual([res.code, res.date, res.nearest_previous_date], ["no_quote", holiday, all[6].localTradedAt]);
  assert.equal(Number((await one("SELECT COUNT(*)::int AS n FROM fx_rates WHERE quoted_at IS NULL")).n), 0);
});

test("(d) 인증·입력 검사", { skip }, async () => {
  await call("잘못된 통화", fxRateRoute.GET(get("/fx/rate?base=US")), 400);
  await call("currencies 에 없는 통화", fxRateRoute.GET(get("/fx/rate?base=JPY&date=2026-12-01")), 400);
  await call("currencies 에 없는 통화(현재)", fxRateRoute.GET(get("/fx/rate?base=JPY")), 400);
  await call("날짜 형식", fxRateRoute.GET(get("/fx/rate?base=USD&date=2026-1-1")), 400);
  await call("미래 날짜", fxRateRoute.GET(get("/fx/rate?base=USD&date=2999-01-01")), 400);
  session.userId = null;
  await call("인증 없음", fxRateRoute.GET(get("/fx/rate?base=USD")), 401);
});

// ── (e) 조회 계약 ─────────────────────────────────────────────────────

async function getJson(label: string, promise: Promise<Response>) {
  const response = await promise;
  const text = await response.text();
  assert.equal(response.status, 200, `${label}: ${text}`);
  return JSON.parse(text);
}

test("(e) 원화만 있는 계좌: 기존 필드는 그대로, 추가 필드는 원화·환율 조회 없음, 플래그 꺼짐", { skip }, async () => {
  const a = await krwHolding("069500", 10, 30000, 31000);
  await call("원화 매수", purchasesRoute.POST(post("/purchases", { date: "2026-11-10", items: [{ holdingId: a, quantity: 3, price: 31500, cost: 94600 }] })), 201);
  await call("원화 배당", dividendsRoute.POST(post("/dividends", { holdingId: a, amount: 1200, date: "2026-11-15" })), 201);

  const [h] = await getJson("holdings", holdingsRoute.GET(get("/holdings")));
  assert.equal(h.current_price, 31000);
  assert.equal(h.shares, 13);
  assert.equal(h.currency, "KRW");
  assert.equal(h.instrument_id, null);
  assert.equal(h.valuation.currency_code, "KRW");
  assert.equal(h.valuation.fx_status, "base");
  assert.equal(h.valuation.fx_pnl_krw, 0);
  assert.equal(h.valuation.fee_other_krw, 0);
  assert.equal(h.valuation.price_pnl_krw, 13 * 31000 - (300000 + 94600));

  const [d] = await getJson("dividends", dividendsRoute.GET(get("/dividends")));
  assert.deepEqual(
    [d.amount, d.currency, d.amount_dec, d.basis, d.source, d.amount_krw, d.amount_krw_basis, d.pay_fx_rate, d.received_krw],
    [1200, "KRW", "1200", "unknown", "manual", 1200, "original", null, null]
  );

  const purchases = await getJson("purchases", purchasesRoute.GET(get("/purchases")));
  const rec = purchases.records.find((r: { total_spent: number }) => r.total_spent === 94600);
  assert.equal(rec.currency, "KRW");
  assert.equal(rec.total_spent_dec, "94600");
  assert.deepEqual(
    [rec.purchase_items[0].quantity, rec.purchase_items[0].currency, rec.purchase_items[0].quantity_dec, rec.purchase_items[0].price_dec,
      rec.purchase_items[0].amount_dec, rec.purchase_items[0].fx_rate, rec.purchase_items[0].settled_krw, rec.purchase_items[0].fee],
    [3, "KRW", "3", "31500", "94600", null, null, null]
  );

  const summary = await getJson("summary", mobileSummaryRoute.GET(get("/mobile/portfolio-summary")));
  assert.equal(summary.foreignWritesEnabled, false);
  assert.deepEqual(summary.currencies.map((c: { code: string; minorUnit: number }) => [c.code, c.minorUnit]), [["KRW", 0], ["USD", 2]]);
  assert.equal(summary.totalFeeOtherPnL, 0);
  assert.equal(summary.holdings[0].feeOtherPnL, 0);
  assert.equal(summary.holdings[0].costKrwBasis, "original");

  const config = await getJson("config", configRoute.GET(get("/config")));
  assert.equal(config.foreign_writes_enabled, false);
  assert.ok(!fetched.some((u) => u.includes("marketindex")), "원화만 있으면 환율을 조회하지 않는다");
});

test("(e) USD 보유: 원본 통화 값·손익 3분할·환율 기준 시각, 매수 항목 환율·결제액·수수료, 배당 세전/세후, 자녀 보유", { skip }, async () => {
  process.env[FLAG] = "1";
  const config = await getJson("config", configRoute.GET(get("/config")));
  assert.equal(config.foreign_writes_enabled, true);
  const usd = await foreignHolding("AAPL.O", { shares: "2", avg_price: "200", fx_rate: "1300", settled_krw: "521000", fee: "1" });

  const [h] = await getJson("holdings", holdingsRoute.GET(get("/holdings")));
  // 기존 필드: 외화 보유의 옛 숫자 필드는 null(바뀌지 않음)
  assert.deepEqual([h.current_price, h.shares, h.currency], [null, null, "USD"]);
  const v = h.valuation;
  assert.deepEqual([v.shares_dec, v.current_price_original, v.avg_price_original, v.total_cost_original], ["2", "210.5", "200", "400"]);
  // 평가 2 × 210.5 × 1400 = 589,400. 주가 (421 − 400) × 1400 = 29,400 / 환율 400 × 1400 − 520,000 = 40,000 / 수수료·기타 521,000 − 520,000 = 1,000
  assert.deepEqual([v.market_value_krw, v.cost_krw, v.cost_krw_basis], ["589400", "521000", "settled"]);
  assert.deepEqual([v.price_pnl_krw, v.fx_pnl_krw, v.fee_other_krw], [29400, 40000, 1000]);
  assert.equal(v.fx_status, "fresh");
  assert.equal(v.fx_rate, "1400");
  assert.ok(v.fx_as_of, "환율 기준 시각");
  assert.equal(v.valuation_included, true);

  const purchases = await getJson("purchases", purchasesRoute.GET(get("/purchases")));
  const rec = purchases.records[0];
  assert.deepEqual([rec.total_spent, rec.currency, rec.total_spent_dec], [null, "USD", "400"]);
  const item = rec.purchase_items[0];
  assert.deepEqual(
    [item.quantity, item.currency, item.quantity_dec, item.price_dec, item.amount_dec, item.fx_rate, item.settled_krw, item.fee, item.fx_source],
    [null, "USD", "2", "200", "400", "1300", "521000", "1", "user"]
  );

  await call("USD 배당(세전·세후·지급일 환율·입금액)", dividendsRoute.POST(post("/dividends", {
    holdingId: usd, date: "2026-11-20", currency: "USD", grossAmount: "1.00", withholdingTax: "0.15", netAmount: "0.85",
    payFxRate: "1350", receivedKrw: "1147", mode: "add", requestKey: "e-usd-1",
  })), 201);
  await call("USD 배당(세후만, 환율·입금액 모름)", dividendsRoute.POST(post("/dividends", {
    holdingId: usd, date: "2026-11-20", currency: "USD", netAmount: "0.50", mode: "add", requestKey: "e-usd-2",
  })), 201);
  const dividends = await getJson("dividends", dividendsRoute.GET(get("/dividends")));
  const full = dividends.find((d: { net_amount: string }) => d.net_amount === "0.85");
  assert.deepEqual(
    [full.amount, full.currency, full.basis, full.gross_amount, full.withholding_tax, full.pay_fx_rate, full.received_krw, full.source, full.amount_krw, full.amount_krw_basis],
    [null, "USD", "net", "1", "0.15", "1350", "1147", "manual", 1147, "received"]
  );
  const netOnly = dividends.find((d: { net_amount: string }) => d.net_amount === "0.5");
  // 세전은 지어내지 않는다(null). 원화 금액은 현재 환율로 환산(current_fx)
  assert.deepEqual([netOnly.gross_amount, netOnly.withholding_tax, netOnly.amount_krw, netOnly.amount_krw_basis], [null, null, 700, "current_fx"]);

  const summary = await getJson("summary", mobileSummaryRoute.GET(get("/mobile/portfolio-summary")));
  assert.equal(summary.foreignWritesEnabled, true);
  assert.deepEqual([summary.totalPricePnL, summary.totalFxPnL, summary.totalFeeOtherPnL], [29400, 40000, 1000]);
  assert.deepEqual([summary.holdings[0].feeOtherPnL, summary.holdings[0].costKrwBasis], [1000, "settled"]);

  // 자녀 계좌: 원본 통화 값과 원화 평가(결제액 기록이 없어 환율 손익·수수료·기타는 알 수 없음)
  const child = (await db.pool.query("INSERT INTO children (user_id, name, birth_date) VALUES ($1, '첫째', '2015-01-01') RETURNING id::text AS id", [U1])).rows[0] as { id: string };
  const reg = await call("등록", instrumentsRoute.POST(post("/instruments", { quoteCode: "SCHD.K" })), 201);
  await call("자녀 외화 보유", childHoldingsRoute.POST(post(`/children/${child.id}/holdings`, {
    instrumentId: (reg.instrument as Record<string, string>).id, shares: "1.5", avgPrice: "25",
  }), { params: Promise.resolve({ id: child.id }) }), 201);
  const [ch] = await getJson("child holdings", childHoldingsRoute.GET(get(`/children/${child.id}/holdings`), { params: Promise.resolve({ id: child.id }) }));
  assert.deepEqual([ch.shares, ch.current_price, ch.currency, ch.shares_dec, ch.avg_price_dec, ch.current_price_dec], [null, null, "USD", "1.5", "25", "27.81"]);
  assert.deepEqual([ch.valuation.market_value_krw, ch.valuation.cost_krw_basis, ch.valuation.fx_pnl_krw, ch.valuation.fee_other_krw], ["58401", "current_fx", null, null]);

  // 환율 없음: 원화 합계에서 빼고(valuation_included false) 원화 값은 null, 원본 통화 값은 남는다
  fxClose = null;
  fxModule.clearFxCache();
  valuationData.clearFxFailureGrace();
  await db.sql`DELETE FROM fx_rates`;
  const [h2] = await getJson("holdings(환율 없음)", holdingsRoute.GET(get("/holdings")));
  assert.deepEqual([h2.valuation.valuation_included, h2.valuation.fx_status, h2.valuation.market_value_krw, h2.valuation.price_pnl_krw], [false, "unavailable", null, null]);
  assert.equal(h2.valuation.market_value_original, "421");
  const summary2 = await getJson("summary(환율 없음)", mobileSummaryRoute.GET(get("/mobile/portfolio-summary")));
  assert.deepEqual([summary2.valuationIncomplete, summary2.excludedHoldingCount], [true, 1]);
});
