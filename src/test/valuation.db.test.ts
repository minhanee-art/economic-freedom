// 평가 데이터 읽기(valuation-data)·스냅샷 환율 처리 통합 테스트 — 실제 Postgres(applyTestSchema: base.sql + 마이그레이션 0001~).
// 원화 + USD 보유, 환율 fresh / unavailable, 결제액 있음 / 없음, USD 배당(지급일 환율)을 심고 합계·손익 분리·불완전 전파,
// 스냅샷 fx_missing·환율 연결·불완전 기간 제외를 확인한다. 환율 조회는 가짜(네트워크 없음).
// TEST_DATABASE_URL이 없으면 전체를 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import test, { after, before, beforeEach, mock } from "node:test";

import { applyTestSchema, createPgTestDb, shiftDate, todayKst, type PgTestDb } from "@/test/pg-sql";
import type { FxRateResult } from "@/lib/fx";

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString ? false : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const U1 = "abababab-0000-4000-8000-000000000001";
const ACC = "abababab-0000-4000-8000-0000000000a1";
const ACC2 = "abababab-0000-4000-8000-0000000000a2";

// 환율 조회 가짜: mode 로 fresh / unavailable 을 고른다
const fx = { mode: "fresh" as "fresh" | "unavailable", fxRateId: "", calls: [] as string[], storedCalls: [] as string[], storedAvailable: false };
async function fakeFx(currency: string): Promise<FxRateResult> {
  fx.calls.push(currency);
  if (fx.mode === "unavailable") return { status: "unavailable", error: "network" };
  return {
    status: "fresh",
    quote: {
      baseCurrency: currency, quoteCurrency: "KRW", rate: "1300.00000000", quotedRate: "1300", quotedUnit: 1,
      rateKind: "base_rate", source: "naver_hana", rateDate: "2026-12-05", quotedAt: "2026-12-05T01:00:00Z", fxRateId: fx.fxRateId,
    },
    asOf: "2026-12-05T01:00:00Z",
    isStale: false,
  };
}

let db: PgTestDb;
let data: typeof import("@/lib/valuation-data");
let returns: typeof import("@/lib/portfolio-returns");
let pension: typeof import("@/lib/pension-data");
let valuation: typeof import("@/lib/valuation");
let krwHolding = "";
let usdHolding = "";
let usdNoSettled = "";

before(async () => {
  if (!connectionString) return;
  db = await createPgTestDb(connectionString);
  mock.module("@/lib/db", { namedExports: { sql: db.sql } });
  mock.module("@/lib/fx", {
    namedExports: {
      getFxRateWithFallback: fakeFx,
      NAVER_FX_QUOTE_CURRENCY: "KRW",
      // 실패 유예 중에는 저장된 값만 본다 — 저장값 조회는 기록만 하고 fakeFx 와 같은 환율을 돌려준다
      getLatestStoredFxRate: async (currency: string) => {
        fx.storedCalls.push(currency);
        return fx.storedAvailable
          ? { baseCurrency: currency, quoteCurrency: "KRW", rate: "1300.00000000", quotedRate: "1300", quotedUnit: 1,
              rateKind: "base_rate", source: "naver_hana", rateDate: "2026-12-05", quotedAt: "2026-12-05T01:00:00Z", fxRateId: fx.fxRateId }
          : null;
      },
      isFxStale: () => true,
    },
  });
  await applyTestSchema(db.pool);
  const accounts = await import("@/lib/portfolio-accounts");
  await accounts.ensurePortfolioAccountSchema();
  data = await import("@/lib/valuation-data");
  returns = await import("@/lib/portfolio-returns");
  await returns.ensurePortfolioReturnSchema();
  pension = await import("@/lib/pension-data");
  valuation = await import("@/lib/valuation");
});

after(async () => {
  if (db) await db.pool.end();
});

async function q(text: string, values: unknown[] = []) {
  return (await db.pool.query(text, values)).rows as Record<string, unknown>[];
}

beforeEach(async () => {
  if (!db) return;
  fx.mode = "fresh";
  fx.calls = [];
  fx.storedCalls = [];
  fx.storedAvailable = false;
  data.clearFxFailureGrace();
  await q("DELETE FROM portfolio_value_snapshots");
  await q("DELETE FROM users");
  await q("DELETE FROM fx_rates");
  await q("INSERT INTO users (id, email) VALUES ($1, 'val@pension.local')", [U1]);
  await q("INSERT INTO profiles (id, email) VALUES ($1, 'val@pension.local')", [U1]);
  await q("INSERT INTO portfolio_accounts (id, user_id, name, display_order) VALUES ($1, $2, '연금', 0), ($3, $2, '일반', 1)", [ACC, U1, ACC2]);
  const [rate] = await q(
    `INSERT INTO fx_rates (base_currency, quote_currency, rate, quoted_rate, quoted_unit, rate_kind, source, rate_date, quoted_at)
     VALUES ('USD', 'KRW', 1300, 1300, 1, 'base_rate', 'naver_hana', '2026-12-05', '2026-12-05T01:00:00Z') RETURNING id`
  );
  fx.fxRateId = String(rate.id);

  // 원화: 10주 × 10,000원, 원가 90,000원 (앱의 이중 기록처럼 옛·새 컬럼에 같은 값 — 0005 뒤에는 동기화 트리거가 없다)
  [{ id: krwHolding }] = (await q(
    `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, current_price, shares, target_pct,
                           current_price_dec, shares_dec)
     VALUES ($1, $2, '069500', 'KODEX 200', '주식', '국장', 10000, 10, 50, 10000, 10) RETURNING id`, [U1, ACC]
  )) as { id: string }[];
  await q(
    "INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares, total_cost_dec, total_shares_dec) VALUES ($1, $2, $3, 90000, 10, 90000, 10)",
    [U1, ACC, krwHolding]
  );
  // USD: 2.5주 × $120.25, 원가 $250, 결제액 320,000원(수수료 포함), 거래 당시 환율 원가 317,000원
  [{ id: usdHolding }] = (await q(
    `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, current_price, shares, target_pct,
                           currency_code, current_price_dec, shares_dec)
     VALUES ($1, $2, 'SCHD', 'Schwab', '주식', '배당', 0, 0, 50, 'USD', 120.25, 2.5) RETURNING id`, [U1, ACC]
  )) as { id: string }[];
  await q(
    `INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares, currency_code, total_cost_dec, total_shares_dec,
                             total_settled_krw, total_cost_at_trade_fx_krw)
     VALUES ($1, $2, $3, 0, 0, 'USD', 250, 2.5, 320000, 317000)`, [U1, ACC, usdHolding]
  );
  // 다른 계좌의 USD: 1주 × $100, 원가 $90, 결제액 모름
  [{ id: usdNoSettled }] = (await q(
    `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, current_price, shares, currency_code, current_price_dec, shares_dec)
     VALUES ($1, $2, 'VOO', 'Vanguard', '주식', '미국', 0, 0, 'USD', 100, 1) RETURNING id`, [U1, ACC2]
  )) as { id: string }[];
  await q(
    `INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares, currency_code, total_cost_dec, total_shares_dec)
     VALUES ($1, $2, $3, 0, 0, 'USD', 90, 1)`, [U1, ACC2, usdNoSettled]
  );
  // 배당: 원화 5,000원 / USD $10 지급일 환율 1290.5 / USD $3 환율 정보 없음(현재 환율로 환산)
  await q("INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date) VALUES ($1, $2, $3, 5000, 5000, CURRENT_DATE - 10)", [U1, ACC, krwHolding]);
  await q(
    `INSERT INTO dividends (user_id, account_id, holding_id, amount, date, currency_code, amount_dec, pay_fx_rate)
     VALUES ($1, $2, $3, 0, CURRENT_DATE - 20, 'USD', 10, 1290.5)`, [U1, ACC, usdHolding]
  );
  await q(
    `INSERT INTO dividends (user_id, account_id, holding_id, amount, date, currency_code, amount_dec)
     VALUES ($1, $2, $3, 0, CURRENT_DATE - 30, 'USD', 3)`, [U1, ACC2, usdNoSettled]
  );
});

test("기준 통화 설정은 currencies 표와 환율 대상 통화에 맞다", { skip }, async () => {
  const [row] = await q("SELECT minor_unit FROM currencies WHERE code = $1", [valuation.BASE_CURRENCY.code]);
  assert.equal(Number(row.minor_unit), valuation.BASE_CURRENCY.minorUnit);
});

test("계좌 평가: 새 컬럼 + 환율 fresh — 원화 환산 합계·손익 분리, 기존 모양 값", { skip }, async () => {
  const v = await data.loadValuation(U1, ACC, { dividends: true });
  assert.deepEqual(fx.calls, ["USD"]);
  assert.equal(v.totals.incomplete, false);
  assert.equal(v.totals.marketValueBase.toFixed(), "490812.5");
  assert.equal(v.totals.costBase.toFixed(), "410000");
  assert.equal(v.totals.pricePnlBase.toFixed(), "75812.5");
  assert.equal(v.totals.fxPnlBase!.toFixed(), "8000"); // C·R − Cb = 250 × 1300 − 317000
  assert.equal(v.totals.feeOtherBase!.toFixed(), "3000"); // K − Cb
  const usd = v.holdings.find((h) => h.holding.id === usdHolding)!;
  assert.equal(usd.holding.current_price, 156325);
  assert.equal(usd.holding.shares, 2.5);
  assert.equal(usd.holding.valuation?.currency_code, "USD");
  assert.equal(usd.holding.valuation?.current_price_original, "120.25");
  assert.equal(usd.holding.valuation?.fx_status, "fresh");
  assert.equal(v.costBases.find((cb) => cb.holding_id === usdHolding)?.total_cost, 320000);
  const krw = v.holdings.find((h) => h.holding.id === krwHolding)!;
  assert.equal(krw.holding.current_price, 10000);
  assert.equal(krw.holding.shares, 10);
  assert.equal(v.costBases.find((cb) => cb.holding_id === krwHolding)?.total_cost, 90000);
  // 배당: 5,000 + 10 × 1290.5
  assert.equal(v.dividendTotal.total.toFixed(), "17905");
  assert.equal(v.dividendTotal.incomplete, false);
});

test("원화만 있는 계좌는 환율을 조회하지 않는다", { skip }, async () => {
  await q("DELETE FROM dividends WHERE currency_code <> 'KRW'");
  await q("DELETE FROM cost_basis WHERE currency_code <> 'KRW'");
  await q("DELETE FROM holdings WHERE currency_code <> 'KRW'");
  const v = await data.loadValuation(U1, ACC, { dividends: true });
  assert.deepEqual(fx.calls, []);
  assert.equal(v.totals.marketValueBase.toFixed(), "100000");
  assert.equal(v.fx.length, 0);
});

test("환율 unavailable: 외화 보유는 합계에서 빠지고 incomplete, 기존 숫자 필드는 0", { skip }, async () => {
  fx.mode = "unavailable";
  const v = await data.loadValuation(U1, ACC, { dividends: true });
  assert.equal(v.totals.incomplete, true);
  assert.equal(v.totals.excludedCount, 1);
  assert.equal(v.totals.marketValueBase.toFixed(), "100000");
  const usd = v.holdings.find((h) => h.holding.id === usdHolding)!;
  assert.equal(usd.holding.current_price, 0);
  assert.equal(usd.holding.valuation?.valuation_included, false);
  assert.equal(v.costBases.find((cb) => cb.holding_id === usdHolding)?.total_cost, 0);
  // 지급일 환율이 있는 배당은 그대로 환산된다
  assert.equal(v.dividendTotal.incomplete, false);
});

test("연금 입력: 계좌별 원화 환산 평가·배당, 결제액 없는 USD 는 현재 환율 원가, 불완전 표시", { skip }, async () => {
  let rows = await pension.getAccountSnapshots(U1);
  assert.deepEqual(
    rows.map((r) => [r.id, r.value, r.annual_dividend, r.value_incomplete, r.annual_dividend_incomplete]),
    [
      [ACC, 490812.5, 17905, false, false],
      [ACC2, 130000, 3900, false, false],
    ]
  );
  fx.mode = "unavailable";
  data.clearFxFailureGrace();
  rows = await pension.getAccountSnapshots(U1);
  assert.deepEqual(
    rows.map((r) => [r.id, r.value, r.annual_dividend, r.value_incomplete, r.annual_dividend_incomplete]),
    [
      [ACC, 100000, 17905, true, false],
      [ACC2, 0, 0, true, true],
    ]
  );
});

test("스냅샷: 환율이 없으면 fx_missing=true·연결 없음·기간 수익률 제외, 환율이 생기면 연결·계산", { skip }, async () => {
  const today = todayKst();
  // 어제 완전한 스냅샷(원화 기준)
  await q(
    `INSERT INTO portfolio_value_snapshots (user_id, account_id, snapshot_date, total_value, total_cost, total_value_dec, total_cost_dec)
     VALUES ($1, $2, $3, 480000, 410000, 480000, 410000)`, [U1, ACC, shiftDate(today, -1)]
  );

  fx.mode = "unavailable";
  let summary = await returns.getPortfolioReturnSummary(U1, ACC);
  assert.equal(summary.valuationIncomplete, true);
  assert.equal(summary.totalValue, 100000);
  assert.equal(summary.periods.day.excludedReason, "fx_missing");
  assert.equal(summary.periods.day.returnPct, null);
  let [snap] = await q(
    "SELECT id, fx_missing, currency_code, total_value_dec::text AS v FROM portfolio_value_snapshots WHERE account_id = $1 AND snapshot_date = $2",
    [ACC, today]
  );
  assert.equal(snap.fx_missing, true);
  assert.equal(snap.currency_code, "KRW");
  assert.equal(snap.v, "100000.0000");
  assert.equal((await q("SELECT 1 FROM portfolio_value_snapshot_fx_rates WHERE snapshot_id = $1", [snap.id])).length, 0);
  assert.match(returns.formatReturnReport(summary), /환율 없는 종목이 있어 계산하지 않음/);

  fx.mode = "fresh";
  data.clearFxFailureGrace();
  summary = await returns.getPortfolioReturnSummary(U1, ACC);
  assert.equal(summary.valuationIncomplete, false);
  assert.equal(summary.totalValue, 490812.5);
  assert.equal(summary.periods.day.excludedReason, null);
  assert.equal(summary.periods.day.valueChange, 10812.5);
  assert.equal(summary.periods.day.returnAmount, 10812.5);
  [snap] = await q(
    "SELECT id, fx_missing, total_value_dec::text AS v, total_value::text AS legacy FROM portfolio_value_snapshots WHERE account_id = $1 AND snapshot_date = $2",
    [ACC, today]
  );
  assert.equal(snap.fx_missing, false);
  assert.equal(snap.v, "490813.0000", "원 단위로 반올림해 저장");
  assert.equal(snap.legacy, null, "옛 컬럼은 쓰지 않는다(PR-3b)");
  const links = await q("SELECT fx_rate_id::text AS id FROM portfolio_value_snapshot_fx_rates WHERE snapshot_id = $1", [snap.id]);
  assert.deepEqual(links.map((l) => l.id), [fx.fxRateId]);

  // 어제 스냅샷이 불완전하면 그 기간은 제외
  await q("UPDATE portfolio_value_snapshots SET fx_missing = true WHERE snapshot_date = $1", [shiftDate(today, -1)]);
  summary = await returns.getPortfolioReturnSummary(U1, ACC);
  assert.equal(summary.periods.day.excludedReason, "fx_missing");

  // 외화를 모두 정리하면 같은 날 다시 쓸 때 연결도 지운다
  await q("DELETE FROM dividends WHERE currency_code <> 'KRW'");
  await q("DELETE FROM cost_basis WHERE currency_code <> 'KRW'");
  await q("DELETE FROM holdings WHERE currency_code <> 'KRW'");
  await returns.getPortfolioReturnSummary(U1, ACC);
  assert.equal((await q("SELECT 1 FROM portfolio_value_snapshot_fx_rates WHERE snapshot_id = $1", [snap.id])).length, 0);
});

test("환율 조회 실패 뒤 유예 시간 동안은 외부 조회 없이 저장값을 쓰고, 지나면 다시 조회한다", { skip }, async () => {
  let now = 1_000_000;
  fx.mode = "unavailable";
  assert.equal((await data.resolveFxWithGrace("USD", () => now)).status, "unavailable");
  assert.deepEqual(fx.calls, ["USD"]);
  fx.mode = "fresh";
  fx.storedAvailable = true;
  now += data.FX_FAILURE_GRACE_MS - 1;
  const graced = await data.resolveFxWithGrace("USD", () => now);
  assert.equal(graced.status, "stored", "유예 중에는 저장값");
  assert.deepEqual(fx.calls, ["USD"], "외부 조회를 다시 하지 않는다");
  assert.deepEqual(fx.storedCalls, ["USD"]);
  now += 2;
  assert.equal((await data.resolveFxWithGrace("USD", () => now)).status, "fresh");
  assert.deepEqual(fx.calls, ["USD", "USD"]);
});

test("스냅샷 새 컬럼은 currencies.minor_unit 자릿수로 쓰고 옛 컬럼은 쓰지 않는다(같은 계좌·날짜 동시 요청도 연결이 하나)", { skip }, async () => {
  const today = todayKst();
  await Promise.all([returns.getPortfolioReturnSummary(U1, ACC), returns.getPortfolioReturnSummary(U1, ACC)]);
  const [snap] = await q(
    "SELECT id, total_value::text AS legacy, total_value_dec::text AS v FROM portfolio_value_snapshots WHERE account_id = $1 AND snapshot_date = $2",
    [ACC, today]
  );
  assert.equal(snap.legacy, null, "옛 컬럼은 쓰지 않는다(PR-3b)");
  assert.equal(snap.v, "490813.0000", "원화 minor_unit 0 → money.ts 규칙(ROUND_HALF_UP)으로 원 단위");
  assert.equal((await q("SELECT 1 FROM portfolio_value_snapshot_fx_rates WHERE snapshot_id = $1", [snap.id])).length, 1);
});
