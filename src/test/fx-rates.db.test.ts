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

import { normalizeQuotedRate, toDecimalString } from "@/lib/money";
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

function jpyQuote(quotedRate: string, rateDate: string, quotedAt: string | null = null) {
  return {
    baseCurrency: "JPY",
    quoteCurrency: "KRW",
    quotedRate,
    quotedUnit: 100,
    rate: fx_normalize(quotedRate, 100),
    rateKind: "base_rate" as const,
    source: "naver_hana" as const,
    rateDate,
    quotedAt,
  };
}
function fx_normalize(quotedRate: string, unit: number) {
  return toDecimalString(normalizeQuotedRate(quotedRate, unit), 8);
}

test("9번째 소수 자리가 생기는 값·반올림 경계값도 모듈 정규화가 PostgreSQL ROUND 와 같고 CHECK 를 통과한다", { skip }, async () => {
  // quoted_rate NUMERIC(20,8) 안의 값 / 100 → 소수 9~10 자리가 생긴다
  const cases = [
    "822.12345678", // 8.2212345678 → 8.22123457
    "822.12345650", // 8.221234565  → 9번째 자리 5 정확히(반올림 경계) → 8.22123457
    "822.12345649", // 8.2212345649 → 8.22123456
    "822.12345651", // 8.2212345651 → 8.22123457
    "0.00000050", // 0.000000005  → 경계 → 0.00000001
    "999999.99999999", // 9999.9999999999 → 10000.00000000 (자릿수 올림)
  ];
  for (const [index, quotedRate] of cases.entries()) {
    const ours = fx_normalize(quotedRate, 100);
    const { rows } = await db.pool.query("SELECT ROUND($1::numeric / 100, 8)::text AS pg", [quotedRate]);
    assert.equal(ours, rows[0].pg, quotedRate);
    const saved = await fx.saveFxQuote(jpyQuote(quotedRate, `2026-11-${String(index + 1).padStart(2, "0")}`));
    assert.equal(saved.rate, rows[0].pg);
  }
  const { rows } = await db.pool.query("SELECT COUNT(*)::int AS n FROM fx_rates WHERE rate = ROUND(quoted_rate / quoted_unit, 8)");
  assert.equal(rows[0].n, cases.length);
  // 정규화하지 않았거나 반올림을 잘못한 값은 CHECK 가 막는다(모듈이 이런 값을 만들지 않는지의 기준)
  for (const rate of ["822.97", "8.22123456" /* 8.221234565 를 내림 */]) {
    await assert.rejects(
      fx.saveFxQuote({ ...jpyQuote(rate === "822.97" ? "822.97" : "822.12345650", "2026-10-01"), rate }),
      (error: { code?: string }) => error.code === "23514",
      rate
    );
  }
});

test("같은 고시 시각에 다른 값이 오면 기존 값을 섞지 않고 value_mismatch(순차)", { skip }, async () => {
  const at = "2026-12-04T16:00:00+09:00";
  const first = await fx.saveFxQuote(jpyQuote("821.09", "2026-12-04", at));
  // 같은 값은 저장된 행 전체를 돌려준다
  const again = await fx.saveFxQuote(jpyQuote("821.09", "2026-12-04", at));
  assert.deepEqual(again, first);
  assert.equal(again.quotedAt, "2026-12-04T07:00:00Z");
  await assert.rejects(
    fx.saveFxQuote(jpyQuote("821.10", "2026-12-04", at)),
    (error: unknown) => error instanceof fx.FxError && error.code === "value_mismatch"
  );
  const { rows } = await db.pool.query("SELECT quoted_rate::text AS q FROM fx_rates");
  assert.deepEqual(rows, [{ q: "821.09000000" }]);

  // 현재 환율 경로: 같은 고시 시각에 값이 바뀌어 오면 오류로 끝나고 캐시하지 않는다
  route = () => json(currentBody("JPY", "821.10", at, "일본 JPY 100"));
  await assert.rejects(fx.getCurrentFxRate("JPY"), (error: unknown) => error instanceof fx.FxError && error.code === "value_mismatch");
  route = () => json(currentBody("JPY", "821.09", at, "일본 JPY 100"));
  const ok = await fx.getCurrentFxRate("JPY");
  assert.equal(ok.cached, false);
  assert.equal(ok.fxRateId, first.fxRateId);
});

test("같은 고시 시각에 다른 값이 동시에 오면 하나만 저장되고 나머지는 value_mismatch(동시)", { skip }, async () => {
  const at = "2026-12-04T16:00:00+09:00";
  const values = ["821.09", "821.10", "821.11", "821.12"];
  const results = await Promise.allSettled(values.map((v) => fx.saveFxQuote(jpyQuote(v, "2026-12-04", at))));
  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, values.length - 1);
  for (const r of rejected) assert.ok(r.reason instanceof fx.FxError && r.reason.code === "value_mismatch", String(r.reason));
  const { rows } = await db.pool.query("SELECT id::text, quoted_rate::text AS q FROM fx_rates");
  assert.equal(rows.length, 1);
  const winner = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof fx.saveFxQuote>>>).value;
  assert.equal(winner.fxRateId, rows[0].id);
  assert.equal(winner.quotedRate, toDecimalString(rows[0].q as string));

  // 같은 값이 동시에 오면 모두 같은 행
  await db.pool.query("DELETE FROM fx_rates");
  const same = await Promise.all([1, 2, 3, 4].map(() => fx.saveFxQuote(jpyQuote("821.09", "2026-12-04", at))));
  assert.equal(new Set(same.map((q) => q.fxRateId)).size, 1);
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
  assert.equal(a.fxRateId, b.fxRateId);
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
