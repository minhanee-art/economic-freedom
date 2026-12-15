// 크론(/api/cron/portfolio)이 계좌별 오늘 스냅샷을 저장하는지 실제 Postgres로 확인한다.
// 시세(KIS·네이버)와 텔레그램은 목으로 바꿔 밖으로 나가지 않는다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import test, { after, before, beforeEach, mock } from "node:test";
import { NextRequest } from "next/server";

import type { FxRateResult } from "@/lib/fx";
import { createPgTestDb, applyTestSchema, todayKst, type PgTestDb } from "@/test/pg-sql";

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString ? false : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const USER = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const ACCOUNT_2 = "33333333-3333-4333-8333-444444444444";
const H_A = "55555555-5555-4555-8555-555555555555";
const H_B = "66666666-6666-4666-8666-666666666666";
const H_C = "77777777-7777-4777-8777-777777777777";
const H_USD = "88888888-8888-4888-8888-888888888888";
const H_LATE = "99999999-9999-4999-8999-999999999999";
const ACCOUNT_3 = "33333333-3333-4333-8333-555555555555";
const USER_2 = "22222222-2222-4222-8222-222222222222";
const ACCOUNT_U2 = "33333333-3333-4333-8333-666666666666";
const H_U2 = "55555555-5555-4555-8555-666666666666";
const INSTRUMENT_USD = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const INSTRUMENT_USD_2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const FX_A = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FX_B = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

let db: PgTestDb;
let route: typeof import("@/app/api/cron/portfolio/route");
let lib: typeof import("@/lib/portfolio-returns");
let valuationData: typeof import("@/lib/valuation-data");
let livePrices: Record<string, number | null> = {};
let telegramCalls: string[] = [];
let telegramFails = false;
/** 네이버 해외 시세 응답(quote_code → { price, currency }) */
let worldQuotes: Record<string, { price: string; currency: string }> = {};
/** KIS 시세를 돌려주기 직전에 부른다(시세 조회 도중의 쓰기를 흉내 낸다) */
let onKisPrice: ((code: string) => Promise<void>) | null = null;
/** 네이버 해외 시세를 돌려주기 직전에 부른다 */
let onWorldQuotes: (() => Promise<void>) | null = null;
/** 이 정규식에 맞는 sql 문장은 예외를 낸다 */
let failSql: RegExp | null = null;
/** false 면 기본 환율 조회가 실패한다(저장값도 없음 → unavailable) */
let fxAvailable = true;

/** 환율 목 — 크론·화면 경로의 기본 환율 조회(resolveFxWithGrace → getFxRateWithFallback) */
function fakeFx(fxRateId: string): (currency: string) => Promise<FxRateResult> {
  return async (currency) => ({
    status: "fresh" as const,
    quote: {
      baseCurrency: currency, quoteCurrency: "KRW", rate: "1000.00000000", quotedRate: "1000", quotedUnit: 1,
      rateKind: "base_rate", source: "naver_hana", rateDate: "2026-12-15", quotedAt: "2026-12-15T01:00:00Z", fxRateId,
    },
    asOf: "2026-12-15T01:00:00Z",
    isStale: false,
  });
}

before(async () => {
  if (!connectionString) return;
  process.env.REPORT_USER_ID = USER;
  process.env.KIS_APP_KEY = "test-key";
  process.env.KIS_APP_SECRET = "test-secret";
  db = await createPgTestDb(connectionString);
  await applyTestSchema(db.pool);
  // failSql 에 맞는 문장만 예외를 낸다(그 조회 하나의 실패를 흉내 낸다). 나머지는 실제 Postgres 로 간다.
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    if (failSql && failSql.test(strings.join("?"))) return Promise.reject(new Error("query timeout"));
    return db.sql(strings, ...values);
  }) as typeof db.sql;
  sql.transaction = db.sql.transaction;
  mock.module("@/lib/db", { namedExports: { sql } });
  mock.module("@/lib/cron-auth", { namedExports: { isCronAuthorized: () => true } });
  mock.module("@/lib/kis", {
    namedExports: {
      getKisToken: async () => "token",
      getKisPrice: async (code: string) => {
        if (onKisPrice) await onKisPrice(code);
        const price = livePrices[code];
        return price == null ? null : { price };
      },
    },
  });
  mock.module("@/lib/naver-world-price", {
    namedExports: {
      fetchNaverWorldQuotes: async (codes: string[]) => {
        if (onWorldQuotes) await onWorldQuotes();
        return {
        quotes: Object.fromEntries(codes.filter((c) => worldQuotes[c]).map((c) => [c, worldQuotes[c]])),
        errors: {},
        };
      },
    },
  });
  mock.module("@/lib/fx", {
    namedExports: {
      getFxRateWithFallback: async (currency: string): Promise<FxRateResult> =>
        fxAvailable ? fakeFx(FX_A)(currency) : { status: "unavailable", error: "network" },
      getLatestStoredFxRate: async () => null,
      isFxStale: () => false,
      NAVER_FX_QUOTE_CURRENCY: "KRW",
    },
  });
  mock.module("@/lib/telegram", {
    namedExports: {
      sendTelegramMessage: async (text: string) => {
        if (telegramFails) throw new Error("telegram down");
        telegramCalls.push(text);
      },
    },
  });
  lib = await import("@/lib/portfolio-returns");
  valuationData = await import("@/lib/valuation-data");
  route = await import("@/app/api/cron/portfolio/route");
});

after(async () => {
  if (!db) return;
  await cleanup();
  await db.pool.end();
});

async function cleanup() {
  await db.sql`DELETE FROM users WHERE id IN (${USER}, ${USER_2})`;
  await db.sql`DELETE FROM instruments WHERE id IN (${INSTRUMENT_USD}, ${INSTRUMENT_USD_2})`;
  await db.sql`DELETE FROM fx_rates WHERE id IN (${FX_A}, ${FX_B})`;
}

async function seed() {
  await cleanup();
  telegramCalls = [];
  telegramFails = false;
  worldQuotes = {};
  onKisPrice = null;
  onWorldQuotes = null;
  failSql = null;
  fxAvailable = true;
  valuationData.clearFxFailureGrace();
  delete process.env.FOREIGN_WRITES_ENABLED;
  livePrices = { "069500": 42_000, "360750": 23_000, "005930": 70_000 };
  await db.sql`INSERT INTO users (id, email) VALUES (${USER}, ${"cron-snapshot@pension.local"})`;
  await db.sql`INSERT INTO profiles (id, email, display_name) VALUES (${USER}, ${"cron-snapshot@pension.local"}, ${"검증용"})`;
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name) VALUES (${ACCOUNT}, ${USER}, ${"내 계좌"})`;
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name) VALUES (${ACCOUNT_2}, ${USER}, ${"둘째 계좌"})`;
  const holding = (id: string, account: string, code: string, price: number, shares: number) => db.sql`
    INSERT INTO holdings (id, user_id, account_id, code, name, category, sub_category, current_price_dec, shares_dec)
    VALUES (${id}, ${USER}, ${account}, ${code}, ${code}, ${"국내주식"}, ${"국내ETF"}, ${price}, ${shares})`;
  await holding(H_A, ACCOUNT, "069500", 41_250, 30);
  await holding(H_B, ACCOUNT, "360750", 22_480, 45);
  await holding(H_C, ACCOUNT_2, "005930", 60_000, 10);
  const cost = (holdingId: string, account: string, total: number, shares: number) => db.sql`
    INSERT INTO cost_basis (user_id, holding_id, account_id, total_cost_dec, total_shares_dec)
    VALUES (${USER}, ${holdingId}, ${account}, ${total}, ${shares})`;
  await cost(H_A, ACCOUNT, 1_200_000, 30);
  await cost(H_B, ACCOUNT, 800_000, 45);
  await cost(H_C, ACCOUNT_2, 500_000, 10);
  // 같은 환율 값, 고시 시각만 다른 두 줄(화면·크론이 서로 다른 환율 행을 썼는지 연결로 구분한다)
  const fxRow = (id: string, quotedAt: string) => db.sql`
    INSERT INTO fx_rates (id, base_currency, quote_currency, rate, quoted_rate, quoted_unit, rate_kind, source, rate_date, quoted_at)
    VALUES (${id}, 'USD', 'KRW', 1000, 1000, 1, 'base_rate', 'naver_hana', '2026-12-15', ${quotedAt})`;
  await fxRow(FX_A, "2026-12-15T01:00:00Z");
  await fxRow(FX_B, "2026-12-15T00:00:00Z");
}

/** 둘째 계좌에 USD 보유 1주(저장 현재가 $10, 원가 $9)를 더한다. 네이버 시세는 $20. */
async function seedUsd() {
  await db.sql`
    INSERT INTO instruments (id, ticker, quote_source, quote_code, market, currency_code, name)
    VALUES (${INSTRUMENT_USD}, 'AAPL', 'naver_world', 'AAPL.O', 'NASDAQ', 'USD', 'Apple')
    ON CONFLICT DO NOTHING`;
  await db.sql`
    INSERT INTO holdings (id, user_id, account_id, code, name, category, sub_category, currency_code, instrument_id, current_price_dec, shares_dec)
    VALUES (${H_USD}, ${USER}, ${ACCOUNT_2}, 'AAPL', 'Apple', '해외주식', '미국', 'USD', ${INSTRUMENT_USD}, 10, 1)`;
  await db.sql`
    INSERT INTO cost_basis (user_id, holding_id, account_id, currency_code, total_cost_dec, total_shares_dec)
    VALUES (${USER}, ${H_USD}, ${ACCOUNT_2}, 'USD', 9, 1)`;
  worldQuotes = { "AAPL.O": { price: "20", currency: "USD" } };
}

/** 크론이 쓴 줄은 이후 화면 방문 경로(getPortfolioReturnSummary)가 같은 날 다시 써도 값이 같아야 한다. 확인할 줄이 없으면 실패한다. */
async function assertScreenKeepsCronRows() {
  const afterCron = await snapshots();
  assert.ok(afterCron.length > 0, "크론이 쓴 줄이 없어 화면 조회 뒤 값을 비교할 수 없다");
  for (const r of afterCron) await lib.getPortfolioReturnSummary(USER, r.account_id);
  const afterScreen = await snapshots();
  for (const r of afterCron) {
    assert.deepEqual(afterScreen.find((x) => x.account_id === r.account_id), r, `계좌 ${r.account_id} 스냅샷이 화면 조회로 바뀌었다`);
  }
}

/** 크론이 건너뛴 계좌를 화면 방문 경로로 열면, 화면은 저장된 현재가로 자기 값을 쓴다(크론의 새 시세 값이 아니다). */
async function assertScreenWritesStoredValue(accountId: string, expectedValue: number) {
  assert.equal((await snapshots()).find((r) => r.account_id === accountId), undefined, "크론이 이 계좌를 쓰지 않았어야 한다");
  await lib.getPortfolioReturnSummary(USER, accountId);
  const row = (await snapshots()).find((r) => r.account_id === accountId);
  assert.ok(row, "화면 조회가 그날 줄을 써야 한다");
  assert.equal(Number(row.v), expectedValue);
}

type Outcome = { accountId: string; status: string; reason?: string };
async function outcomes(res: Response): Promise<Record<string, Outcome>> {
  const body = (await res.json()) as { snapshots: Outcome[] };
  return Object.fromEntries(body.snapshots.map((o) => [o.accountId, o]));
}

async function snapshots() {
  return (await db.sql`
    SELECT account_id, snapshot_date::text AS d, total_value_dec::text AS v, total_cost_dec::text AS c, fx_missing
    FROM portfolio_value_snapshots WHERE user_id = ${USER} ORDER BY account_id
  `) as unknown as { account_id: string; d: string; v: string; c: string; fx_missing: boolean }[];
}

const call = (query = "") => route.GET(new NextRequest(`http://localhost/api/cron/portfolio${query}`));

beforeEach(async () => {
  if (db) await seed();
});

test("크론이 계좌마다 오늘(KST) 스냅샷 한 줄을 쓰고 텔레그램도 보낸다", { skip }, async () => {
  const res = await call();
  assert.equal(res.status, 200);
  const rows = await snapshots();
  assert.equal(rows.length, 2);
  const first = rows.find((r) => r.account_id === ACCOUNT)!;
  assert.equal(first.d, todayKst());
  assert.equal(Number(first.v), 30 * 42_000 + 45 * 23_000);
  assert.equal(Number(first.c), 2_000_000);
  assert.equal(first.fx_missing, false);
  assert.equal(Number(rows.find((r) => r.account_id === ACCOUNT_2)!.v), 700_000);
  assert.equal(telegramCalls.length, 1);
});

test("같은 날 두 번 돌려도 한 줄이고 값이 같다", { skip }, async () => {
  assert.equal((await call()).status, 200);
  const before = await snapshots();
  assert.equal(before.length, 2); // 계좌마다 한 줄 — 빈 결과끼리 같아서 통과하지 않게
  assert.equal((await call()).status, 200);
  assert.deepEqual(await snapshots(), before);
});

test("화면 방문 경로가 같은 입력(같은 현재가)에서 쓴 값과 크론 값이 같다", { skip }, async () => {
  assert.equal((await call()).status, 200);
  const fromCron = await snapshots();
  assert.equal(fromCron.length, 2);
  await db.sql`DELETE FROM portfolio_value_snapshots WHERE user_id = ${USER}`;
  await db.sql`UPDATE holdings SET current_price_dec = 42000 WHERE id = ${H_A}`;
  await db.sql`UPDATE holdings SET current_price_dec = 23000 WHERE id = ${H_B}`;
  await db.sql`UPDATE holdings SET current_price_dec = 70000 WHERE id = ${H_C}`;
  await lib.getPortfolioReturnSummary(USER, ACCOUNT);
  await lib.getPortfolioReturnSummary(USER, ACCOUNT_2);
  assert.deepEqual(await snapshots(), fromCron);
});

test("?accountId= 로 한 계좌만 돌리면 그 계좌만 저장한다", { skip }, async () => {
  assert.equal((await call(`?accountId=${ACCOUNT_2}`)).status, 200);
  const rows = await snapshots();
  assert.deepEqual(rows.map((r) => r.account_id), [ACCOUNT_2]);
});

test("시세를 못 받아 저장된 현재가로 대신한 계좌는 저장하지 않고, 다른 계좌와 리포트는 정상이다", { skip }, async () => {
  livePrices["360750"] = null;
  const res = await call();
  assert.equal(res.status, 200);
  const rows = await snapshots();
  assert.deepEqual(rows.map((r) => r.account_id), [ACCOUNT_2]);
  assert.equal(telegramCalls.length, 1);
  assert.match(telegramCalls[0], /저장된 현재가/);
});

test("텔레그램 전송이 실패해도 스냅샷은 저장된다", { skip }, async () => {
  telegramFails = true;
  const res = await call();
  assert.equal(res.status, 500);
  assert.equal((await snapshots()).length, 2);
});

test("스냅샷 저장이 실패해도 텔레그램 리포트는 나가고, 응답은 500 이다", { skip }, async () => {
  // 새 줄 쓰기만 실패시킨다(NOT VALID — 기존 줄은 검사하지 않는다). 판정 조회는 되고 계좌별 저장만 failed 가 된다.
  await db.sql`ALTER TABLE portfolio_value_snapshots ADD CONSTRAINT no_snapshot_write CHECK (false) NOT VALID`;
  try {
    const res = await call();
    assert.equal(res.status, 500);
    const body = (await res.json()) as { snapshots: { status: string }[] };
    assert.deepEqual(body.snapshots.map((s) => s.status), ["failed", "failed"]);
    assert.equal(telegramCalls.length, 1);
  } finally {
    await db.sql`ALTER TABLE portfolio_value_snapshots DROP CONSTRAINT no_snapshot_write`;
  }
});

test("스냅샷 표를 읽지 못해 한 번도 없던 계좌 판정 조회가 실패하면 snapshotError 로 격리한다(리포트는 나가고, 스냅샷은 쓰지 않으며 500)", { skip }, async () => {
  await db.sql`ALTER TABLE portfolio_value_snapshots RENAME TO portfolio_value_snapshots_x`;
  try {
    const res = await call();
    assert.equal(res.status, 500);
    const body = (await res.json()) as { snapshotError: string | null; snapshots: unknown[] };
    assert.match(body.snapshotError ?? "", /계좌 목록 조회 실패/);
    assert.deepEqual(body.snapshots, []);
    assert.equal(telegramCalls.length, 1);
  } finally {
    await db.sql`ALTER TABLE portfolio_value_snapshots_x RENAME TO portfolio_value_snapshots`;
  }
});

test("크론 뒤 화면 방문 경로(getPortfolioReturnSummary)를 불러도 그날 스냅샷 값이 바뀌지 않는다", { skip }, async () => {
  assert.equal((await call()).status, 200);
  const afterCron = await snapshots();
  assert.equal(afterCron.length, 2);
  await lib.getPortfolioReturnSummary(USER, ACCOUNT);
  await lib.getPortfolioReturnSummary(USER, ACCOUNT_2);
  assert.deepEqual(await snapshots(), afterCron);
  const [a] = await db.sql`SELECT current_price_dec::text AS p FROM holdings WHERE id = ${H_A}`;
  assert.equal(Number(a.p), 42_000);
});

test("시세를 못 받은 보유의 저장 현재가는 그대로이고, 받은 보유만 저장된다", { skip }, async () => {
  livePrices["360750"] = null;
  assert.equal((await call()).status, 200);
  const prices = Object.fromEntries(
    ((await db.sql`SELECT id, current_price_dec::text AS p FROM holdings WHERE user_id = ${USER}`) as unknown as { id: string; p: string }[]).map((r) => [r.id, Number(r.p)])
  );
  assert.equal(prices[H_A], 42_000);
  assert.equal(prices[H_B], 22_480);
  assert.equal(prices[H_C], 70_000);
});

test("[결함1] 현재가 UPDATE 가 실패하면 보유 계좌 스냅샷을 쓰지 않고(500), 텔레그램은 나가며, 이후 화면 조회는 저장된 현재가로 쓴다", { skip }, async () => {
  await db.sql`ALTER TABLE holdings ADD CONSTRAINT no_price_write CHECK (current_price_dec IN (41250, 22480, 60000))`;
  try {
    const res = await call();
    assert.equal(res.status, 500);
    const body = (await res.clone().json()) as { priceStore: { stored: number; error?: string } };
    assert.equal(body.priceStore.stored, 0);
    assert.ok(body.priceStore.error);
    const o = await outcomes(res);
    assert.equal(o[ACCOUNT].status, "skipped");
    assert.equal(o[ACCOUNT].reason, "price_not_stored");
    assert.equal(o[ACCOUNT_2].status, "skipped");
    assert.equal((await snapshots()).length, 0);
    assert.equal(telegramCalls.length, 1);
    await assertScreenWritesStoredValue(ACCOUNT, 30 * 41_250 + 45 * 22_480);
    await assertScreenWritesStoredValue(ACCOUNT_2, 10 * 60_000);
  } finally {
    await db.sql`ALTER TABLE holdings DROP CONSTRAINT no_price_write`;
  }
});

test("[결함1] 외화 입력 플래그가 꺼져 USD 현재가를 저장하지 못하면 그 계좌는 건너뛰고(화면은 저장된 현재가로 씀), 크론이 쓴 줄은 화면 조회로 바뀌지 않는다", { skip }, async () => {
  await seedUsd();
  const res = await call();
  assert.equal(res.status, 200);
  const o = await outcomes(res);
  assert.equal(o[ACCOUNT].status, "saved");
  assert.equal(o[ACCOUNT_2].status, "skipped");
  assert.equal(o[ACCOUNT_2].reason, "price_not_stored");
  assert.deepEqual((await snapshots()).map((r) => r.account_id), [ACCOUNT]);
  const [usd] = await db.sql`SELECT current_price_dec::text AS p FROM holdings WHERE id = ${H_USD}`;
  assert.equal(Number(usd.p), 10);
  await assertScreenKeepsCronRows();
  await assertScreenWritesStoredValue(ACCOUNT_2, 10 * 70_000 + 1 * 10 * 1000); // 원화는 저장된 새 시세, USD 는 저장된 옛 $10
});

test("외화 입력 플래그가 켜져 있으면 USD 현재가를 저장하고 그 값으로 스냅샷·환율 연결을 쓴다", { skip }, async () => {
  process.env.FOREIGN_WRITES_ENABLED = "1";
  await seedUsd();
  const res = await call();
  assert.equal(res.status, 200);
  const row = (await snapshots()).find((r) => r.account_id === ACCOUNT_2)!;
  assert.equal(Number(row.v), 700_000 + 20 * 1000);
  assert.equal(Number(row.c), 500_000 + 9 * 1000);
  const links = await db.sql`
    SELECT l.fx_rate_id::text AS id FROM portfolio_value_snapshot_fx_rates l
    JOIN portfolio_value_snapshots s ON s.id = l.snapshot_id WHERE s.account_id = ${ACCOUNT_2}`;
  assert.deepEqual(links.map((l) => l.id), [FX_A]);
  await assertScreenKeepsCronRows();
});

test("알려진 한계: 화면 조회가 크론의 현재가 저장 전에 읽고 크론 스냅샷 뒤에 쓰면 그날 줄은 옛 값이 되고, 화면을 다시 열면 고쳐진다", { skip }, async () => {
  process.env.FOREIGN_WRITES_ENABLED = "1";
  await seedUsd();
  // 화면 경로의 환율 조회는 보유·원가를 읽은 뒤, 스냅샷을 쓰기 전에 불린다 — 그 사이에 크론을 끝까지 돌린다.
  // (환율 조회 안에서 던진 예외는 resolveFxSnapshots 가 삼키므로 확인은 바깥에서 한다.)
  let cronStatus: number | null = null;
  let cronValue: number | null = null;
  const screenFx = async (currency: string) => {
    if (cronStatus === null) {
      cronStatus = (await call()).status;
      cronValue = Number((await snapshots()).find((r) => r.account_id === ACCOUNT_2)?.v);
    }
    return fakeFx(FX_B)(currency);
  };
  await lib.getPortfolioReturnSummary(USER, ACCOUNT_2, { fxResolver: screenFx });
  assert.equal(cronStatus, 200);
  assert.equal(cronValue, 700_000 + 20 * 1000); // 크론은 새 시세로 썼다
  // 스냅샷 upsert 는 무조건 갱신(main 과 같다) — 늦게 도착한 화면의 옛 평가가 남는다.
  assert.equal(Number((await snapshots()).find((r) => r.account_id === ACCOUNT_2)!.v), 600_000 + 10 * 1000);
  // 그날 화면을 다시 열면 크론이 저장한 새 현재가로 다시 계산된다.
  await lib.getPortfolioReturnSummary(USER, ACCOUNT_2);
  assert.equal(Number((await snapshots()).find((r) => r.account_id === ACCOUNT_2)!.v), 700_000 + 20 * 1000);
});

test("같은 날 화면을 다시 방문하면 그때의 현재가로 갱신된다(마지막으로 읽은 값이 남는다)", { skip }, async () => {
  assert.equal((await call()).status, 200);
  await db.sql`UPDATE holdings SET current_price_dec = 80000 WHERE id = ${H_C}`;
  await lib.getPortfolioReturnSummary(USER, ACCOUNT_2);
  assert.equal(Number((await snapshots()).find((r) => r.account_id === ACCOUNT_2)!.v), 800_000);
  await db.sql`UPDATE holdings SET current_price_dec = 90000 WHERE id = ${H_C}`;
  await lib.getPortfolioReturnSummary(USER, ACCOUNT_2);
  assert.equal(Number((await snapshots()).find((r) => r.account_id === ACCOUNT_2)!.v), 900_000);
});

test("[결함3] 시세 조회 도중 추가된 보유가 있는 계좌는 시세를 받지 않았으므로 건너뛴다", { skip }, async () => {
  onKisPrice = async (code) => {
    if (code !== "069500") return;
    onKisPrice = null;
    await db.sql`
      INSERT INTO holdings (id, user_id, account_id, code, name, category, sub_category, current_price_dec, shares_dec)
      VALUES (${H_LATE}, ${USER}, ${ACCOUNT}, '114800', '114800', '국내주식', '국내ETF', 0, 5)`;
  };
  const res = await call();
  assert.equal(res.status, 200);
  const o = await outcomes(res);
  assert.equal(o[ACCOUNT].status, "skipped");
  assert.equal(o[ACCOUNT].reason, "holding_changed");
  assert.equal(o[ACCOUNT_2].status, "saved");
  assert.deepEqual((await snapshots()).map((r) => r.account_id), [ACCOUNT_2]);
});

test("[결함4] 전량 매도한 계좌도 화면 경로와 같은 0원 스냅샷을 쓴다", { skip }, async () => {
  await db.sql`UPDATE holdings SET shares_dec = 0 WHERE id = ${H_C}`;
  await db.sql`UPDATE cost_basis SET total_cost_dec = 0, total_shares_dec = 0 WHERE holding_id = ${H_C}`;
  const res = await call();
  assert.equal(res.status, 200);
  const o = await outcomes(res);
  assert.equal(o[ACCOUNT_2].status, "saved");
  const row = (await snapshots()).find((r) => r.account_id === ACCOUNT_2)!;
  assert.equal(Number(row.v), 0);
  const fromCron = await snapshots();
  await db.sql`DELETE FROM portfolio_value_snapshots WHERE user_id = ${USER}`;
  await lib.getPortfolioReturnSummary(USER, ACCOUNT_2);
  assert.deepEqual((await snapshots()).find((r) => r.account_id === ACCOUNT_2), fromCron.find((r) => r.account_id === ACCOUNT_2));
});

test("[결함4] 모든 계좌가 비면 '보유 종목 없음'(400)으로 끝나되 보유 행이 남은 계좌의 0원 스냅샷은 먼저 쓴다(한 번도 없던 계좌는 never_held 로 건너뜀)", { skip }, async () => {
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name) VALUES (${ACCOUNT_3}, ${USER}, ${"빈 계좌"})`;
  await db.sql`UPDATE holdings SET shares_dec = 0 WHERE user_id = ${USER}`;
  const res = await call();
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: string; snapshots: Outcome[] };
  assert.equal(body.error, "보유 종목 없음");
  assert.deepEqual(body.snapshots.map((x) => x.status), ["saved", "saved", "skipped"]);
  assert.equal(body.snapshots[2].reason, "never_held");
  const rows = await snapshots();
  assert.deepEqual(rows.map((r) => r.account_id).sort(), [ACCOUNT, ACCOUNT_2].sort());
  assert.ok(rows.every((r) => Number(r.v) === 0));
  assert.equal(telegramCalls.length, 0);
  await assertScreenKeepsCronRows();
});

/** 지난 날짜의 스냅샷 한 줄을 직접 넣는다 */
async function insertSnapshot(userId: string, accountId: string, date: string, value: number, cost: number, fxMissing = false) {
  await db.sql`
    INSERT INTO portfolio_value_snapshots (user_id, account_id, snapshot_date, total_value_dec, total_cost_dec, fx_missing)
    VALUES (${userId}, ${accountId}, ${date}, ${value}, ${cost}, ${fxMissing})`;
}

async function snapshotRowsWithTimes() {
  return db.sql`
    SELECT account_id, snapshot_date::text AS d, total_value_dec::text AS v, total_cost_dec::text AS c, fx_missing,
           created_at::text AS created, updated_at::text AS updated
    FROM portfolio_value_snapshots WHERE user_id = ${USER} ORDER BY account_id, snapshot_date`;
}

test("[never_held] 종목이 한 번도 없던 계좌는 0원 스냅샷을 쓰지 않고 never_held 로 건너뛴다. 다른 계좌는 정상 저장이고 HTTP 200 이다", { skip }, async () => {
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name) VALUES (${ACCOUNT_3}, ${USER}, ${"빈 계좌"})`;
  const res = await call();
  assert.equal(res.status, 200);
  const o = await outcomes(res);
  assert.equal(o[ACCOUNT_3].status, "skipped");
  assert.equal(o[ACCOUNT_3].reason, "never_held");
  assert.equal(o[ACCOUNT].status, "saved");
  assert.equal(o[ACCOUNT_2].status, "saved");
  assert.deepEqual((await snapshots()).map((r) => r.account_id).sort(), [ACCOUNT, ACCOUNT_2].sort());
  assert.equal(telegramCalls.length, 1);
});

test("[never_held] 보유 행이 지워졌어도 0원이 아닌 과거 스냅샷이 있는 계좌는 0원 스냅샷을 쓴다(비교 기준이 매도 전 값으로 남지 않게)", { skip }, async () => {
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name) VALUES (${ACCOUNT_3}, ${USER}, ${"지운 계좌"})`;
  await insertSnapshot(USER, ACCOUNT_3, "2026-12-01", 1_000_000, 900_000);
  const res = await call();
  assert.equal(res.status, 200);
  const o = await outcomes(res);
  assert.equal(o[ACCOUNT_3].status, "saved");
  const today = (await snapshots()).find((r) => r.account_id === ACCOUNT_3 && r.d === todayKst());
  assert.ok(today, "오늘 0원 줄이 있어야 한다");
  assert.equal(Number(today.v), 0);
  assert.equal(Number(today.c), 0);
});

test("[never_held] 과거 스냅샷이 fx_missing=true 뿐이어도(값은 0) 한 번 있었던 계좌로 보고 0원 스냅샷을 쓴다", { skip }, async () => {
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name) VALUES (${ACCOUNT_3}, ${USER}, ${"환율 없던 계좌"})`;
  await insertSnapshot(USER, ACCOUNT_3, "2026-12-01", 0, 0, true);
  const res = await call();
  assert.equal(res.status, 200);
  assert.equal((await outcomes(res))[ACCOUNT_3].status, "saved");
});

test("[never_held] 원가만 0 이 아닌 과거 스냅샷도 의미 있는 행이다", { skip }, async () => {
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name) VALUES (${ACCOUNT_3}, ${USER}, ${"원가만 있던 계좌"})`;
  await insertSnapshot(USER, ACCOUNT_3, "2026-12-01", 0, 500_000);
  assert.equal((await outcomes(await call()))[ACCOUNT_3].status, "saved");
});

test("[never_held] 0원 스냅샷(오늘 줄 포함)만 있는 계좌는 새로 쓰지 않고 기존 행은 그대로 둔다", { skip }, async () => {
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name) VALUES (${ACCOUNT_3}, ${USER}, ${"0원 기록만"})`;
  await insertSnapshot(USER, ACCOUNT_3, "2026-12-01", 0, 0);
  await insertSnapshot(USER, ACCOUNT_3, todayKst(), 0, 0);
  const before = (await snapshotRowsWithTimes()).filter((r) => r.account_id === ACCOUNT_3);
  assert.equal(before.length, 2);
  const res = await call();
  assert.equal(res.status, 200);
  const o = await outcomes(res);
  assert.equal(o[ACCOUNT_3].status, "skipped");
  assert.equal(o[ACCOUNT_3].reason, "never_held");
  assert.deepEqual((await snapshotRowsWithTimes()).filter((r) => r.account_id === ACCOUNT_3), before); // 값·updated_at 모두 그대로
});

test("[never_held] 다른 사용자·다른 계좌의 기록은 판정에 섞이지 않는다", { skip }, async () => {
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name) VALUES (${ACCOUNT_3}, ${USER}, ${"빈 계좌"})`;
  // 같은 사용자의 다른 계좌(ACCOUNT_2)에 0원이 아닌 과거 스냅샷이 있어도 ACCOUNT_3 은 한 번도 없던 계좌다
  await insertSnapshot(USER, ACCOUNT_2, "2026-12-01", 700_000, 500_000);
  // 다른 사용자의 계좌에 보유·스냅샷이 있어도 섞이지 않고, 그 사용자의 기록은 건드리지 않는다
  await db.sql`INSERT INTO users (id, email) VALUES (${USER_2}, ${"cron-snapshot-2@pension.local"})`;
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name) VALUES (${ACCOUNT_U2}, ${USER_2}, ${"남의 계좌"})`;
  await db.sql`
    INSERT INTO holdings (id, user_id, account_id, code, name, category, sub_category, current_price_dec, shares_dec)
    VALUES (${H_U2}, ${USER_2}, ${ACCOUNT_U2}, '069500', '069500', '국내주식', '국내ETF', 41250, 3)`;
  await db.sql`
    INSERT INTO portfolio_value_snapshots (user_id, account_id, snapshot_date, total_value_dec, total_cost_dec)
    VALUES (${USER_2}, ${ACCOUNT_U2}, '2026-12-01', 123456, 100000)`;
  const otherBefore = await db.sql`SELECT * FROM portfolio_value_snapshots WHERE user_id = ${USER_2}`;
  const res = await call();
  assert.equal(res.status, 200);
  const o = await outcomes(res);
  assert.equal(o[ACCOUNT_3].status, "skipped");
  assert.equal(o[ACCOUNT_3].reason, "never_held");
  assert.equal(o[ACCOUNT_U2], undefined);
  assert.deepEqual(await db.sql`SELECT * FROM portfolio_value_snapshots WHERE user_id = ${USER_2}`, otherBefore);
  // 같은 계좌 id 로 다른 사용자 이름의 스냅샷이 있어도(소유가 다른 줄) 판정에 쓰지 않는다
  await db.sql`DELETE FROM portfolio_value_snapshots WHERE user_id = ${USER}`;
  await db.sql`
    INSERT INTO portfolio_value_snapshots (user_id, account_id, snapshot_date, total_value_dec, total_cost_dec)
    VALUES (${USER_2}, ${ACCOUNT_3}, '2026-12-01', 999, 999)`;
  const res2 = await call();
  assert.equal((await outcomes(res2))[ACCOUNT_3].reason, "never_held");
});

// 스냅샷이 남기 전에 보유를 지운 계좌도 이 상태와 같다 — 알려진 한계
test("[never_held] 모든 계좌에 보유 행도 의미 있는 스냅샷도 없으면 400 이고 스냅샷 행은 0개다", { skip }, async () => {
  await db.sql`DELETE FROM holdings WHERE user_id = ${USER}`;
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name) VALUES (${ACCOUNT_3}, ${USER}, ${"빈 계좌"})`;
  const res = await call();
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: string; snapshots: Outcome[] };
  assert.equal(body.error, "보유 종목 없음");
  assert.deepEqual(body.snapshots.map((x) => [x.status, x.reason]), [
    ["skipped", "never_held"], ["skipped", "never_held"], ["skipped", "never_held"],
  ]);
  assert.equal((await snapshots()).length, 0);
  assert.equal(telegramCalls.length, 0);
});

test("[never_held] ?accountId= 로 지정한 한 번도 없던 계좌도 같은 규칙이다(400, 행 0개)", { skip }, async () => {
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name) VALUES (${ACCOUNT_3}, ${USER}, ${"빈 계좌"})`;
  const res = await call(`?accountId=${ACCOUNT_3}`);
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: string; snapshots: Outcome[] };
  assert.equal(body.error, "보유 종목 없음");
  assert.deepEqual(body.snapshots.map((x) => [x.accountId, x.status, x.reason]), [[ACCOUNT_3, "skipped", "never_held"]]);
  assert.equal((await snapshots()).length, 0);
});

test("[never_held] 판정 뒤 시세 조회 중 보유가 생긴 계좌는 never_held 가 아니라 기존 guard 규칙(holding_changed)을 따른다", { skip }, async () => {
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name) VALUES (${ACCOUNT_3}, ${USER}, ${"빈 계좌"})`;
  onKisPrice = async (code) => {
    if (code !== "069500") return;
    onKisPrice = null;
    await db.sql`
      INSERT INTO holdings (id, user_id, account_id, code, name, category, sub_category, current_price_dec, shares_dec)
      VALUES (${H_LATE}, ${USER}, ${ACCOUNT_3}, '114800', '114800', '국내주식', '국내ETF', 0, 5)`;
  };
  const res = await call();
  assert.equal(res.status, 200);
  const o = await outcomes(res);
  assert.equal(o[ACCOUNT_3].status, "skipped");
  assert.equal(o[ACCOUNT_3].reason, "holding_changed");
  assert.deepEqual((await snapshots()).map((r) => r.account_id).sort(), [ACCOUNT, ACCOUNT_2].sort());
});

test("?accountId= 가 이 사용자의 계좌가 아니면 400 이고 아무것도 쓰지 않는다", { skip }, async () => {
  const res = await call("?accountId=33333333-3333-4333-8333-999999999999");
  assert.equal(res.status, 400);
  assert.equal((await snapshots()).length, 0);
});

test("[재검토3] 전량 매도해 수량·원가가 0 인 외화 보유만 환율이 없으면 그 계좌 스냅샷은 fx_missing=false 다", { skip }, async () => {
  await seedUsd();
  worldQuotes = {};
  await db.sql`UPDATE holdings SET shares_dec = 0 WHERE id = ${H_USD}`;
  await db.sql`UPDATE cost_basis SET total_cost_dec = 0, total_shares_dec = 0 WHERE holding_id = ${H_USD}`;
  fxAvailable = false;
  const res = await call();
  assert.equal(res.status, 200);
  const row = (await snapshots()).find((r) => r.account_id === ACCOUNT_2)!;
  assert.equal(row.fx_missing, false);
  assert.equal(Number(row.v), 700_000);
  assert.equal(Number(row.c), 500_000);
  // 화면 경로도 같은 함수 — 같은 값을 쓴다
  await assertScreenKeepsCronRows();
});

test("[재검토3] 수량이 0 이어도 원가가 남은 외화 보유가 환율이 없어 빠지면 fx_missing=true 다(원가 합계가 달라진다)", { skip }, async () => {
  await seedUsd();
  worldQuotes = {};
  await db.sql`UPDATE holdings SET shares_dec = 0 WHERE id = ${H_USD}`; // 원가 $9 는 남김
  fxAvailable = false;
  assert.equal((await call()).status, 200);
  assert.equal((await snapshots()).find((r) => r.account_id === ACCOUNT_2)!.fx_missing, true);
});

test("[재검토3] 수량이 있는 외화 보유가 환율이 없어 빠지면 fx_missing=true 다", { skip }, async () => {
  process.env.FOREIGN_WRITES_ENABLED = "1";
  await seedUsd();
  fxAvailable = false;
  assert.equal((await call()).status, 200);
  const row = (await snapshots()).find((r) => r.account_id === ACCOUNT_2)!;
  assert.equal(row.fx_missing, true);
  assert.equal(Number(row.v), 700_000);
});

test("[재검토4] 스냅샷용 계좌 목록 조회가 실패해도 리포트는 나가고, 스냅샷은 쓰지 않으며 500 이다", { skip }, async () => {
  failSql = /AS never_held/;
  const res = await call();
  assert.equal(res.status, 500);
  const body = (await res.json()) as { snapshotError: string | null; snapshots: Outcome[] };
  assert.match(body.snapshotError ?? "", /계좌 목록 조회 실패/);
  assert.deepEqual(body.snapshots, []);
  assert.equal(telegramCalls.length, 1);
  assert.equal((await snapshots()).length, 0);
  // 현재가 저장은 리포트 흐름이라 그대로 한다
  const [a] = await db.sql`SELECT current_price_dec::text AS p FROM holdings WHERE id = ${H_A}`;
  assert.equal(Number(a.p), 42_000);
});

test("[재검토4] 모든 계좌가 비어 있고 계좌 목록 조회가 실패하면 500 이다", { skip }, async () => {
  failSql = /AS never_held/;
  await db.sql`UPDATE holdings SET shares_dec = 0 WHERE user_id = ${USER}`;
  const res = await call();
  assert.equal(res.status, 500);
  const body = (await res.json()) as { error: string; snapshotError: string | null };
  assert.equal(body.error, "보유 종목 없음");
  assert.ok(body.snapshotError);
});

test("[종목확인] 시세 조회 중 같은 보유의 종목코드가 바뀌면 이전 종목 시세를 저장하지 않고 그 계좌를 건너뛴다", { skip }, async () => {
  onKisPrice = async (code) => {
    if (code !== "069500") return;
    onKisPrice = null;
    // 화면에서 종목코드를 고친다(PATCH /api/holdings — 같은 id). 다른 계좌라 005930 이 겹쳐도 된다.
    await db.sql`UPDATE holdings SET code = '005930', current_price_dec = 70000 WHERE id = ${H_A}`;
  };
  const res = await call();
  assert.equal(res.status, 200);
  const o = await outcomes(res);
  assert.equal(o[ACCOUNT].status, "skipped");
  assert.equal(o[ACCOUNT].reason, "price_not_stored");
  assert.equal(o[ACCOUNT_2].status, "saved");
  const [a] = await db.sql`SELECT code, current_price_dec::text AS p FROM holdings WHERE id = ${H_A}`;
  assert.equal(a.code, "005930");
  assert.equal(Number(a.p), 70_000); // 069500 의 시세 42,000 이 들어가지 않았다
  const [b] = await db.sql`SELECT current_price_dec::text AS p FROM holdings WHERE id = ${H_B}`;
  assert.equal(Number(b.p), 23_000); // 같은 계좌의 다른 보유는 저장된다
  assert.deepEqual((await snapshots()).map((r) => r.account_id), [ACCOUNT_2]);
});

test("[종목확인] 시세 조회 중 외화 보유의 종목 연결(instrument)이 바뀌면 저장하지 않고 건너뛴다", { skip }, async () => {
  process.env.FOREIGN_WRITES_ENABLED = "1";
  await seedUsd();
  await db.sql`
    INSERT INTO instruments (id, ticker, quote_source, quote_code, market, currency_code, name)
    VALUES (${INSTRUMENT_USD_2}, 'MSFT', 'naver_world', 'MSFT.O', 'NASDAQ', 'USD', 'Microsoft')`;
  onWorldQuotes = async () => {
    onWorldQuotes = null;
    await db.sql`UPDATE holdings SET instrument_id = ${INSTRUMENT_USD_2}, code = 'MSFT', current_price_dec = 400 WHERE id = ${H_USD}`;
  };
  const res = await call();
  assert.equal(res.status, 200);
  const o = await outcomes(res);
  assert.equal(o[ACCOUNT_2].status, "skipped");
  assert.equal(o[ACCOUNT_2].reason, "price_not_stored");
  const [u] = await db.sql`SELECT current_price_dec::text AS p FROM holdings WHERE id = ${H_USD}`;
  assert.equal(Number(u.p), 400);
});

test("[종목확인] 시세 조회 중 연결된 종목의 조회 코드(quote_code)가 바뀌어도 저장하지 않고 건너뛴다", { skip }, async () => {
  process.env.FOREIGN_WRITES_ENABLED = "1";
  await seedUsd();
  onWorldQuotes = async () => {
    onWorldQuotes = null;
    await db.sql`UPDATE instruments SET quote_code = 'AAPL.K' WHERE id = ${INSTRUMENT_USD}`;
  };
  const res = await call();
  assert.equal(res.status, 200);
  const o = await outcomes(res);
  assert.equal(o[ACCOUNT_2].status, "skipped");
  assert.equal(o[ACCOUNT_2].reason, "price_not_stored");
  const [u] = await db.sql`SELECT current_price_dec::text AS p FROM holdings WHERE id = ${H_USD}`;
  assert.equal(Number(u.p), 10);
});
