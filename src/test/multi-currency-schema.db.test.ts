// 다중 통화 기반 스키마(scripts/migrations/0001) 통합 테스트 — 실제 Postgres 에 테스트 스키마(applyTestSchema: base.sql + 마이그레이션 실행기)를 적용하고
//   - 실제 API 라우트가 새 NUMERIC 컬럼에만 쓰고 옛 INTEGER 컬럼은 쓰지 않는지(PR-3b — 기본 스키마는 0007 뒤라 옛 컬럼이 없고,
//     TEST_SCHEMA_TO=0006 이면 옛 컬럼이 NULL 로 남는지 본다)
//   - 동기화 트리거가 없어(0005) 옛 컬럼만 바꾸면 새 컬럼이 따라가지 않는지(옛 컬럼이 있는 0006 스키마에서만)
//   - API 응답에 새 컬럼이 섞이지 않는지(응답 형식 그대로)
//   - 통화 혼합 금지·환율 정규화·예수금 원장 제약
//   - pg 드라이버가 NUMERIC/BIGINT 를 문자열로 돌려주는지
// 를 확인한다. TEST_DATABASE_URL이 없으면 전체를 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import test, { after, before, beforeEach, mock } from "node:test";

import { authRequest } from "@/test/api-helpers";
import { applyTestSchema, createPgTestDb, legacyColumnState, type PgTestDb } from "@/test/pg-sql";

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString
  ? false
  : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const U1 = "eeeeeeee-0000-4000-8000-000000000001";
const ACC = "eeeeeeee-0000-4000-8000-0000000000a1";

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
let dividendsRoute: typeof import("@/app/api/dividends/route");
let legacyCurrency: string;

before(async () => {
  if (!connectionString) return;
  db = await createPgTestDb(connectionString);
  mock.module("@/lib/db", { namedExports: { sql: db.sql } });
  await applyTestSchema(db.pool);
  const history = async () => (await db.pool.query("SELECT version, applied_at::text FROM schema_migrations ORDER BY version")).rows;
  const first = await history();
  await applyTestSchema(db.pool); // 두 번 불러도 이력으로 건너뛴다
  assert.deepEqual(await history(), first, "두 번째 적용은 이미 적용된 버전을 다시 돌리지 않는다");
  // 런타임 스키마 보정이 새 스키마와 충돌하지 않아야 한다
  const accounts = await import("@/lib/portfolio-accounts");
  await accounts.ensurePortfolioAccountSchema();
  const returns = await import("@/lib/portfolio-returns");
  await returns.ensurePortfolioReturnSchema();
  holdingsRoute = await import("@/app/api/holdings/route");
  tradesRoute = await import("@/app/api/trades/route");
  purchasesRoute = await import("@/app/api/purchases/route");
  dividendsRoute = await import("@/app/api/dividends/route");
  const [row] = (await db.pool.query("SELECT mc_legacy_currency_code() AS code")).rows;
  legacyCurrency = String(row.code);
});

after(async () => {
  if (db) await db.pool.end();
});

beforeEach(async () => {
  if (!db) return;
  await db.sql`DELETE FROM fx_rates`;
  await db.sql`DELETE FROM instruments`;
  await db.sql`DELETE FROM users`;
  await db.sql`INSERT INTO users (id, email) VALUES (${U1}, ${"mc@pension.local"})`;
  await db.sql`INSERT INTO profiles (id, email) VALUES (${U1}, ${"mc@pension.local"})`;
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name, display_order) VALUES (${ACC}, ${U1}, ${"내 계좌"}, ${0})`;
  session.userId = U1;
});

async function one(text: string, values: unknown[] = []) {
  const { rows } = await db.pool.query(text, values);
  return rows[0] as Record<string, unknown>;
}

async function createHoldingViaApi(code: string, shares: number, avgPrice: number, currentPrice: number) {
  const response = await holdingsRoute.POST(
    authRequest("POST", {
      url: "https://pension.test/api/holdings",
      body: { code, name: `종목 ${code}`, category: "국내주식", sub_category: "국내ETF", shares, avg_price: avgPrice, current_price: currentPrice },
    })
  );
  assert.equal(response.status, 201);
  const body = (await response.json()) as { id: string };
  return body.id;
}

test("pg 드라이버는 NUMERIC·BIGINT 를 문자열로, INTEGER 를 숫자로 돌려준다", { skip }, async () => {
  const row = await one(
    "SELECT 1::int AS i, 9007199254740993::bigint AS b, 1.5::numeric AS n, 1::numeric(24,8) AS q, 0.1::float8 AS f"
  );
  assert.equal(row.i, 1);
  assert.equal(row.b, "9007199254740993");
  assert.equal(row.n, "1.5");
  assert.equal(row.q, "1.00000000");
  assert.equal(row.f, 0.1);
});

test("API 로 보유 추가·매수·매도·현재가 수정 → 새 컬럼만 쓰고 옛 컬럼은 NULL(PR-3b)", { skip }, async () => {
  const holdingId = await createHoldingViaApi("AAPL", 10, 1000, 1200);

  let h = await one("SELECT currency_code, shares_dec::text, current_price_dec::text, instrument_id FROM holdings WHERE id = $1", [holdingId]);
  assert.deepEqual(h, { currency_code: legacyCurrency, shares_dec: "10.00000000", current_price_dec: "1200.000000", instrument_id: null });
  let cb = await one("SELECT total_cost_dec::text, total_shares_dec::text, total_settled_krw FROM cost_basis WHERE holding_id = $1", [holdingId]);
  assert.deepEqual(cb, { total_cost_dec: "10000.0000", total_shares_dec: "10.00000000", total_settled_krw: null });
  const item = await one(
    "SELECT quantity_dec::text, price_dec::text, amount_dec::text, fx_rate, settled_krw, fee, fx_source FROM purchase_items WHERE holding_id = $1",
    [holdingId]
  );
  assert.deepEqual(item, { quantity_dec: "10.00000000", price_dec: "1000.000000", amount_dec: "10000.0000", fx_rate: null, settled_krw: null, fee: null, fx_source: null });

  // 즉시 매수(UPDATE shares = shares + q) — 새 컬럼도 따라간다
  let response = await tradesRoute.POST(
    authRequest("POST", { url: "https://pension.test/api/trades", body: { holdingId, action: "buy", quantity: 5, price: 1100 } })
  );
  assert.equal(response.status, 200, await response.clone().text());
  // 매도(ROUND 로 원가 차감)
  response = await tradesRoute.POST(
    authRequest("POST", { url: "https://pension.test/api/trades", body: { holdingId, action: "sell", quantity: 3, price: 1300 } })
  );
  assert.equal(response.status, 200, await response.clone().text());
  // 현재가 수정(PATCH)
  response = await holdingsRoute.PATCH(
    authRequest("PATCH", { url: "https://pension.test/api/holdings", body: { id: holdingId, current_price: 1234 } })
  );
  assert.equal(response.status, 200, await response.clone().text());

  h = await one("SELECT shares_dec::text, current_price_dec::text FROM holdings WHERE id = $1", [holdingId]);
  assert.equal(h.shares_dec, "12.00000000");
  assert.equal(h.current_price_dec, "1234.000000");
  cb = await one("SELECT total_cost_dec::text, total_shares_dec::text FROM cost_basis WHERE holding_id = $1", [holdingId]);
  // 원가 = 10,000 + 5,500 − 15,500 × 3/15(= 3,100) = 12,400
  assert.deepEqual(cb, { total_cost_dec: "12400.0000", total_shares_dec: "12.00000000" });
  const sell = await one(
    "SELECT quantity_dec::text, price_dec::text, amount_dec, removed_cost_dec, removed_cost_krw, tax, currency_code FROM sell_items WHERE holding_id = $1",
    [holdingId]
  );
  assert.deepEqual(sell, {
    quantity_dec: "3.00000000",
    price_dec: "1300.000000",
    // 이중 기록(PR2)부터 새 매도 행은 체결금액(3 × 1300)과 줄인 원가(15,500 × 3/15 = 3,100)를 남긴다.
    // 실제 원화 결제액 합을 모르므로(NULL) 줄인 결제액도 NULL 이다.
    amount_dec: "3900.0000",
    removed_cost_dec: "3100.0000",
    removed_cost_krw: null,
    tax: null,
    currency_code: legacyCurrency,
  });

  // 앱은 옛 컬럼을 쓰지 않는다 — 0007 전(TEST_SCHEMA_TO=0006)이면 전체 표에서 옛 컬럼이 모두 NULL, 0007 뒤면 컬럼이 없다
  if ((await legacyColumnState(db.pool)) === "present") {
    const written = await one(`
      SELECT
        (SELECT COUNT(*) FROM holdings WHERE shares IS NOT NULL OR current_price IS NOT NULL)
      + (SELECT COUNT(*) FROM cost_basis WHERE total_cost IS NOT NULL OR total_shares IS NOT NULL)
      + (SELECT COUNT(*) FROM purchase_records WHERE total_spent IS NOT NULL)
      + (SELECT COUNT(*) FROM purchase_items WHERE quantity IS NOT NULL OR price_at_purchase IS NOT NULL OR cost IS NOT NULL)
      + (SELECT COUNT(*) FROM sell_items WHERE quantity IS NOT NULL OR price IS NOT NULL) AS n
    `);
    assert.equal(Number(written.n), 0);
  }
});

test("API 응답 형식: 기존 필드는 그대로이고, 새 컬럼은 날것으로 섞이지 않고 계약(docs/multi-currency-api.md)의 필드만 뒤에 붙는다", { skip }, async () => {
  await createHoldingViaApi("069500", 2, 30000, 31000);

  const holdings = (await (await holdingsRoute.GET(authRequest("GET", { url: "https://pension.test/api/holdings" }))).json()) as Record<string, unknown>[];
  assert.equal(holdings.length, 1);
  assert.deepEqual(Object.keys(holdings[0]), [
    "id", "user_id", "code", "name", "category", "sub_category", "current_price", "shares", "target_pct",
    "expense_ratio", "created_at", "updated_at", "account_id",
    // 다중 통화 조회 계약(추가 필드)
    "currency", "instrument_id", "valuation",
  ]);
  assert.equal(holdings[0].shares, 2);
  assert.equal(holdings[0].target_pct, "0.00");

  const purchases = (await (await purchasesRoute.GET(authRequest("GET", { url: "https://pension.test/api/purchases" }))).json()) as {
    records: { purchase_items: Record<string, unknown>[] }[];
  };
  assert.deepEqual(Object.keys(purchases.records[0].purchase_items[0]), [
    "id", "record_id", "holding_id", "code", "name", "quantity", "price_at_purchase", "cost",
    // 다중 통화 조회 계약(추가 필드)
    "currency", "quantity_dec", "price_dec", "amount_dec", "fx_rate", "settled_krw", "fee", "fx_source",
  ]);
  assert.equal(purchases.records[0].purchase_items[0].cost, 60000);
});

test("배당: API 저장 → amount_dec 같은 값, 세전·세후는 모름, 옵션 없이 같은 날 두 번 저장하면 덮어쓰기(배포된 앱 계약)", { skip }, async () => {
  const holdingId = await createHoldingViaApi("SCHD", 1, 100, 100);
  for (const amount of [1500, 1700]) {
    const response = await dividendsRoute.POST(
      authRequest("POST", { url: "https://pension.test/api/dividends", body: { holdingId, amount, date: "2026-11-02" } })
    );
    assert.equal(response.status, 201, await response.clone().text());
    const body = (await response.json()) as Record<string, unknown>;
    assert.ok(!("amount_dec" in body) && !("currency_code" in body), "응답에 새 컬럼이 없어야 한다");
  }
  const { rows } = await db.pool.query(
    "SELECT amount_dec::text, amount_basis, gross_amount, withholding_tax, net_amount, pay_fx_rate, received_krw FROM dividends WHERE holding_id = $1 ORDER BY amount_dec",
    [holdingId]
  );
  const unknownTax = { amount_basis: "unknown", gross_amount: null, withholding_tax: null, net_amount: null, pay_fx_rate: null, received_krw: null };
  assert.deepEqual(rows, [{ amount_dec: "1700.0000", ...unknownTax }]);
  if ((await legacyColumnState(db.pool)) === "present") {
    assert.equal((await one("SELECT COUNT(*)::int AS n FROM dividends WHERE amount IS NOT NULL")).n, 0, "옛 amount 는 쓰지 않는다(0007 전)");
  }
});

test("동기화 트리거 없음(0005): 옛 컬럼만 바꿔도 새 컬럼은 그대로(0007 전 스키마), 새 컬럼을 비우면 원화 행도 NOT NULL 위반", { skip }, async () => {
  const { n } = await one(
    "SELECT (SELECT COUNT(*) FROM pg_trigger WHERE tgname LIKE 'trg_mc_sync_%') + (SELECT COUNT(*) FROM pg_proc WHERE proname LIKE 'mc_sync_%_legacy') AS n"
  );
  assert.equal(Number(n), 0);
  const holdingId = await createHoldingViaApi("005930", 10, 50000, 60000);

  const legacyPresent = (await legacyColumnState(db.pool)) === "present";
  let h: Record<string, unknown>;
  if (legacyPresent) {
    // (0007 전) 옛 컬럼과 새 컬럼을 함께 바꾸면 각자 쓴 값이 남는다
    await db.pool.query("UPDATE holdings SET shares = 11, shares_dec = 10.5 WHERE id = $1", [holdingId]);
    h = await one("SELECT shares_dec::text FROM holdings WHERE id = $1", [holdingId]);
    assert.equal(h.shares_dec, "10.50000000");
    // 원화 행에서 옛 컬럼만 바꾸면 새 컬럼은 따라가지 않는다(예전에는 트리거가 옛 값으로 맞췄다)
    await db.pool.query("UPDATE holdings SET shares = 12, current_price = 61000 WHERE id = $1", [holdingId]);
    h = await one("SELECT shares_dec::text, current_price_dec::text FROM holdings WHERE id = $1", [holdingId]);
    assert.deepEqual(h, { shares_dec: "10.50000000", current_price_dec: "60000.000000" });
  }
  // 원화 행도 새 컬럼을 비우면 NOT NULL 위반(예전에는 트리거가 옛 값으로 채웠다)
  await assert.rejects(
    db.pool.query(
      `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category)
       VALUES ($1, $2, 'X0', 'x', '국내주식', '국내ETF')`,
      [U1, ACC]
    ),
    (error: { code?: string }) => error.code === "23502"
  );
  // INSERT 에서 새 컬럼을 지정하면 그 값이 남는다
  const [{ id: other }] = (
    await db.pool.query(
      `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, current_price_dec, shares_dec)
       VALUES ($1, $2, 'X1', 'x', '국내주식', '국내ETF', 99.5, 0.75) RETURNING id`,
      [U1, ACC]
    )
  ).rows;
  h = await one("SELECT shares_dec::text, current_price_dec::text FROM holdings WHERE id = $1", [other]);
  assert.deepEqual(h, { shares_dec: "0.75000000", current_price_dec: "99.500000" });

  // 다른 통화(USD) 행도 마찬가지: 옛 컬럼을 바꿔도 새 컬럼은 그대로
  const [{ id: usd }] = (
    await db.pool.query(
      `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, currency_code, current_price_dec, shares_dec)
       VALUES ($1, $2, 'AAPLX', 'Apple', '해외주식', '해외주식', 'USD', 187.12, 0.12345678) RETURNING id`,
      [U1, ACC]
    )
  ).rows;
  if (legacyPresent) {
    await db.pool.query("UPDATE holdings SET shares = 5, current_price = 250000 WHERE id = $1", [usd]);
    h = await one("SELECT shares_dec::text, current_price_dec::text FROM holdings WHERE id = $1", [usd]);
    assert.deepEqual(h, { shares_dec: "0.12345678", current_price_dec: "187.120000" });
  }

  // 다른 통화 행도 새 컬럼을 비우면 NOT NULL 위반(옛 값으로 지어내 채우지 않는다)
  await assert.rejects(
    db.pool.query(
      `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, currency_code)
       VALUES ($1, $2, 'MSFTX', 'Microsoft', '해외주식', '해외주식', 'USD')`,
      [U1, ACC]
    ),
    (error: { code?: string }) => error.code === "23502"
  );
});

test("한 매수 기록 안 통화 혼합·보유와 다른 통화의 배당은 거부된다", { skip }, async () => {
  const krwHolding = await createHoldingViaApi("069500", 1, 100, 100);
  const [{ id: usdHolding }] = (
    await db.pool.query(
      `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, currency_code, current_price_dec, shares_dec)
       VALUES ($1, $2, 'VOO', 'Vanguard', '해외주식', '해외ETF', 'USD', 500, 1) RETURNING id`,
      [U1, ACC]
    )
  ).rows;
  const [{ id: record }] = (
    await db.pool.query("INSERT INTO purchase_records (user_id, account_id, total_spent_dec) VALUES ($1, $2, 100) RETURNING id", [U1, ACC])
  ).rows;
  await db.pool.query(
    "INSERT INTO purchase_items (record_id, holding_id, code, name, quantity_dec, price_dec, amount_dec) VALUES ($1, $2, '069500', 'k', 1, 100, 100)",
    [record, krwHolding]
  );
  const isFkViolation = (error: { code?: string }) => error.code === "23503";
  // USD 종목 항목을 원화 기록에 넣을 수 없다
  await assert.rejects(
    db.pool.query(
      `INSERT INTO purchase_items (record_id, holding_id, code, name, currency_code, quantity_dec, price_dec, amount_dec)
       VALUES ($1, $2, 'VOO', 'v', 'USD', 1, 500, 500)`,
      [record, usdHolding]
    ),
    isFkViolation
  );
  // 원화로 적은 항목도 USD 보유와는 이어질 수 없다
  await assert.rejects(
    db.pool.query(
      "INSERT INTO purchase_items (record_id, holding_id, code, name, quantity_dec, price_dec, amount_dec) VALUES ($1, $2, 'VOO', 'v', 1, 100, 100)",
      [record, usdHolding]
    ),
    isFkViolation
  );
  await assert.rejects(
    db.pool.query("INSERT INTO dividends (user_id, account_id, holding_id, amount_dec) VALUES ($1, $2, $3, 100)", [U1, ACC, usdHolding]),
    isFkViolation
  );
  // 매수 기록이 있는 보유 종목의 통화는 바꿀 수 없다
  await assert.rejects(db.pool.query("UPDATE holdings SET currency_code = 'USD' WHERE id = $1", [krwHolding]), isFkViolation);
});

test("종목 마스터: 보유 통화와 종목 통화가 같아야 하고, 형식이 틀린 값은 받지 않는다", { skip }, async () => {
  const [{ id: instrument }] = (
    await db.pool.query(
      `INSERT INTO instruments (ticker, quote_source, quote_code, market, nation_code, currency_code, name, asset_type)
       VALUES ('BRK.B', 'naver', 'BRK.B', 'NYSE', 'USA', 'USD', 'Berkshire Hathaway B', 'stock') RETURNING id`
    )
  ).rows;
  await assert.rejects(
    db.pool.query(
      `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, instrument_id, shares_dec, current_price_dec)
       VALUES ($1, $2, 'BRKB', 'b', '해외주식', '해외주식', $3, 0, 0)`,
      [U1, ACC, instrument]
    ),
    (error: { code?: string }) => error.code === "23503"
  );
  await assert.rejects(
    db.pool.query(
      `INSERT INTO instruments (ticker, quote_source, quote_code, market, currency_code, name) VALUES ('bad ticker', 'naver', 'X', 'NYSE', 'USD', 'x')`
    ),
    (error: { code?: string }) => error.code === "23514"
  );
  await assert.rejects(
    db.pool.query(
      `INSERT INTO instruments (ticker, quote_source, quote_code, market, currency_code, name) VALUES ('ABC', 'naver', 'ABC', 'NYSE', 'ZZZ', 'x')`
    ),
    (error: { code?: string }) => error.code === "23503"
  );
});

test("환율: 1 단위로 정규화한 값만 받고, 고시 시각이 없으면 날짜당 한 번", { skip }, async () => {
  await db.pool.query(
    `INSERT INTO fx_rates (base_currency, quote_currency, rate, quoted_rate, quoted_unit, rate_kind, source, rate_date, quoted_at)
     VALUES ('USD', 'KRW', 1324.4, 1324.40, 1, 'base_rate', 'naver_hana', '2026-12-04', '2026-12-04T16:28:33+09:00')`
  );
  // 100 단위 고시를 정규화하지 않고 넣으면 거부
  await db.pool.query(`INSERT INTO currencies (code, minor_unit, name) VALUES ('JPY', 0, '일본 엔') ON CONFLICT DO NOTHING`);
  await assert.rejects(
    db.pool.query(
      `INSERT INTO fx_rates (base_currency, quote_currency, rate, quoted_rate, quoted_unit, rate_kind, source, rate_date)
       VALUES ('JPY', 'KRW', 822.97, 822.97, 100, 'base_rate', 'naver_hana', '2026-12-04')`
    ),
    (error: { code?: string }) => error.code === "23514"
  );
  await db.pool.query(
    `INSERT INTO fx_rates (base_currency, quote_currency, rate, quoted_rate, quoted_unit, rate_kind, source, rate_date)
     VALUES ('JPY', 'KRW', 8.2297, 822.97, 100, 'base_rate', 'naver_hana', '2026-12-04')`
  );
  await assert.rejects(
    db.pool.query(
      `INSERT INTO fx_rates (base_currency, quote_currency, rate, rate_kind, source, rate_date)
       VALUES ('JPY', 'KRW', 8.23, 'base_rate', 'naver_hana', '2026-12-04')`
    ),
    (error: { code?: string }) => error.code === "23505"
  );
  await assert.rejects(
    db.pool.query(
      `INSERT INTO fx_rates (base_currency, quote_currency, rate, rate_kind, source, rate_date) VALUES ('KRW', 'KRW', 1, 'close', 'x', '2026-12-04')`
    ),
    (error: { code?: string }) => error.code === "23514"
  );
  await db.pool.query(`DELETE FROM fx_rates WHERE base_currency = 'JPY'`);
  await db.pool.query(`DELETE FROM currencies WHERE code = 'JPY'`);
});

test("예수금: 행을 자동으로 만들지 않고, 원장 부호·환전 묶음 규칙을 지킨다", { skip }, async () => {
  // 계좌·보유를 만들어도 예수금 행은 생기지 않는다(= 미입력)
  await createHoldingViaApi("069500", 1, 100, 100);
  const counts = await one("SELECT (SELECT COUNT(*) FROM cash_balance_checks) AS checks, (SELECT COUNT(*) FROM cash_ledger_entries) AS entries");
  assert.deepEqual(counts, { checks: "0", entries: "0" });

  // 확인된 0 은 잔액 확인 행으로 남긴다
  await db.pool.query(
    `INSERT INTO cash_balance_checks (user_id, account_id, currency_code, as_of, balance, source) VALUES ($1, $2, 'USD', NOW(), 0, 'user')`,
    [U1, ACC]
  );
  const isCheck = (error: { code?: string }) => error.code === "23514";
  await assert.rejects(
    db.pool.query(
      `INSERT INTO cash_ledger_entries (user_id, account_id, currency_code, entry_date, kind, amount) VALUES ($1, $2, 'USD', '2026-12-04', 'deposit', -10)`,
      [U1, ACC]
    ),
    isCheck
  );
  await assert.rejects(
    db.pool.query(
      `INSERT INTO cash_ledger_entries (user_id, account_id, currency_code, entry_date, kind, amount) VALUES ($1, $2, 'USD', '2026-12-04', 'fx_in', 10)`,
      [U1, ACC]
    ),
    isCheck
  );
  await db.pool.query(
    `INSERT INTO cash_ledger_entries (user_id, account_id, currency_code, entry_date, kind, amount, fx_group_id, fx_rate)
     VALUES ($1, $2, 'KRW', '2026-12-04', 'fx_out', -132440, '00000000-0000-4000-8000-00000000f001', 1324.4),
            ($1, $2, 'USD', '2026-12-04', 'fx_in', 100, '00000000-0000-4000-8000-00000000f001', 1324.4)`,
    [U1, ACC]
  );
});

test("currencies 에는 기본 통화 두 개가 있고 옛 컬럼 통화는 그중 하나다", { skip }, async () => {
  const { rows } = await db.pool.query("SELECT code, minor_unit, enabled FROM currencies ORDER BY code");
  assert.deepEqual(rows, [
    { code: "KRW", minor_unit: 0, enabled: true },
    { code: "USD", minor_unit: 2, enabled: true },
  ]);
  assert.ok(rows.some((row) => row.code === legacyCurrency));
});
