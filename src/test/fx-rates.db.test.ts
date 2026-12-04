// 환율 저장(src/lib/fx.ts) 통합 테스트 — 실제 Postgres 에 neon-schema.sql 을 적용하고
//   - 네이버 응답(가짜)으로 받은 현재 환율이 fx_rates 정규화 CHECK·유일 인덱스를 통과해 저장되는지
//   - 100 단위 고시가 1 단위로 정규화되어 저장되는지
//   - 같은 고시를 다시 저장하면 같은 행을 돌려주는지
//   - 조회 실패 시 저장된 마지막 값으로 대체되는지
//   - 일별 고시 '불러오기'는 저장하지 않는지
// 를 확인한다. TEST_DATABASE_URL 이 없으면 전체를 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after, afterEach, before, beforeEach, mock } from "node:test";

import { createPgTestDb, type PgTestDb } from "@/test/pg-sql";

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString ? false : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

let db: PgTestDb;
let fx: typeof import("@/lib/fx");

const realFetch = globalThis.fetch;
let route: (url: URL) => Response = () => new Response("", { status: 500 });

function currentBody(currency: string, closePrice: string, localTradedAt: string, fullName: string | null = null) {
  return {
    exchangeInfo: {
      stockExchangeType: { code: "HANA" },
      reutersCode: `FX_${currency}KRW`,
      name: `${currency}`,
      fullName,
      localTradedAt,
      closePrice,
      unit: "KRW",
    },
  };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

before(async () => {
  if (!connectionString) return;
  db = await createPgTestDb(connectionString);
  mock.module("@/lib/db", { namedExports: { sql: db.sql } });
  await db.pool.query(readFileSync("neon-schema.sql", "utf8"));
  await db.pool.query(`INSERT INTO currencies (code, minor_unit, name) VALUES ('JPY', 0, '일본 엔') ON CONFLICT DO NOTHING`);
  fx = await import("@/lib/fx");
});

after(async () => {
  globalThis.fetch = realFetch;
  if (db) await db.pool.end();
});

beforeEach(async () => {
  if (!db) return;
  await db.pool.query("DELETE FROM fx_rates");
  fx.clearFxCache();
  globalThis.fetch = (async (input: RequestInfo | URL) => route(new URL(String(input)))) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("USD 현재 환율을 정규화 CHECK 를 통과해 저장한다(고시 시각·출처·기준 종류 포함)", { skip }, async () => {
  route = () => json(currentBody("USD", "1,318.30", "2026-12-05T00:18:32+09:00"));
  const quote = await fx.getCurrentFxRate("USD");
  const { rows } = await db.pool.query(
    `SELECT id::text, base_currency, quote_currency, rate::text, quoted_rate::text, quoted_unit, rate_kind, source,
            to_char(rate_date, 'YYYY-MM-DD') AS rate_date, quoted_at = '2026-12-04T15:18:32Z'::timestamptz AS quoted_at_ok
     FROM fx_rates`
  );
  assert.deepEqual(rows, [
    {
      id: quote.fxRateId,
      base_currency: "USD",
      quote_currency: "KRW",
      rate: "1318.30000000",
      quoted_rate: "1318.30000000",
      quoted_unit: 1,
      rate_kind: "base_rate",
      source: "naver_hana",
      rate_date: "2026-12-05",
      quoted_at_ok: true,
    },
  ]);
});

test("100 단위 고시는 1 단위로 정규화해 저장한다", { skip }, async () => {
  route = () => json(currentBody("JPY", "821.09", "2026-12-05T00:18:32+09:00", "일본 JPY 100"));
  await fx.getCurrentFxRate("JPY");
  const { rows } = await db.pool.query(
    "SELECT rate::text, quoted_rate::text, quoted_unit, rate = ROUND(quoted_rate / quoted_unit, 8) AS normalized FROM fx_rates"
  );
  assert.deepEqual(rows, [{ rate: "8.21090000", quoted_rate: "821.09000000", quoted_unit: 100, normalized: true }]);
});

test("값이 나누어떨어지지 않아도 8자리 반올림이 CHECK 와 같다", { skip }, async () => {
  const id = await fx.saveFxQuote({
    baseCurrency: "JPY",
    quoteCurrency: "KRW",
    quotedRate: "822.97",
    quotedUnit: 100,
    rate: "8.22970000",
    rateKind: "base_rate",
    source: "naver_hana",
    rateDate: "2026-12-04",
    quotedAt: null,
  });
  assert.ok(id);
  // 정규화하지 않은 값은 CHECK 가 막는다(모듈이 이런 값을 만들지 않는지의 기준)
  await assert.rejects(
    fx.saveFxQuote({
      baseCurrency: "JPY",
      quoteCurrency: "KRW",
      quotedRate: "822.97",
      quotedUnit: 100,
      rate: "822.97",
      rateKind: "base_rate",
      source: "naver_hana",
      rateDate: "2026-12-03",
      quotedAt: null,
    }),
    (error: { code?: string }) => error.code === "23514"
  );
});

test("같은 고시를 다시 저장하면 새 행 없이 같은 id", { skip }, async () => {
  route = () => json(currentBody("USD", "1,318.30", "2026-12-05T00:18:32+09:00"));
  const first = await fx.getCurrentFxRate("USD");
  fx.clearFxCache();
  const second = await fx.getCurrentFxRate("USD");
  assert.equal(second.fxRateId, first.fxRateId);
  // 시각 없는(날짜만) 고시도 날짜당 한 번
  const quote = { ...fx.parseNaverCurrentFx(currentBody("USD", "1,321.00", "2026-12-03T16:00:00+09:00"), "USD"), quotedAt: null };
  const a = await fx.saveFxQuote(quote);
  const b = await fx.saveFxQuote(quote);
  assert.equal(a, b);
  const { rows } = await db.pool.query("SELECT COUNT(*)::int AS n FROM fx_rates");
  assert.equal(rows[0].n, 2);
});

test("조회 실패 시 저장된 마지막 값과 고시 시각으로 대체, 저장값이 없으면 환율 없음", { skip }, async () => {
  route = () => json({ code: "StockConflict" }, 409);
  assert.deepEqual(await fx.getFxRateWithFallback("USD"), { status: "unavailable", error: "not_found" });

  route = () => json(currentBody("USD", "1,321.00", "2026-12-03T16:00:00+09:00"));
  await fx.getCurrentFxRate("USD");
  route = () => json(currentBody("USD", "1,318.30", "2026-12-04T16:00:00+09:00"));
  fx.clearFxCache();
  const latest = await fx.getCurrentFxRate("USD");

  fx.clearFxCache();
  route = () => new Response("bad gateway", { status: 502 });
  const result = await fx.getFxRateWithFallback("USD", { now: () => Date.parse("2026-12-10T00:00:00Z") });
  assert.equal(result.status, "stored");
  if (result.status !== "stored") return;
  assert.equal(result.error, "http_error");
  assert.equal(result.quote.fxRateId, latest.fxRateId);
  assert.equal(result.quote.rate, "1318.30000000");
  assert.equal(result.asOf, "2026-12-04T07:00:00Z");
  assert.equal(result.isStale, true);
});

test("일별 고시 불러오기는 fx_rates 에 저장하지 않는다", { skip }, async () => {
  route = (url) =>
    url.pathname.endsWith("/prices")
      ? json([
          { localTradedAt: "2026-12-04", closePrice: "1,318.30" },
          { localTradedAt: "2026-12-03", closePrice: "1,321.00" },
        ])
      : json(currentBody("USD", "1,318.30", "2026-12-04T16:00:00+09:00"));
  const result = await fx.findNaverFxRateOnDate("USD", "2026-12-03", { now: () => Date.parse("2026-12-05T01:00:00+09:00") });
  assert.equal(result.status, "found");
  const { rows } = await db.pool.query("SELECT to_char(rate_date, 'YYYY-MM-DD') AS d FROM fx_rates");
  // 단위 확인에 쓴 현재 환율 1건만 있다
  assert.deepEqual(rows, [{ d: "2026-12-04" }]);
});
