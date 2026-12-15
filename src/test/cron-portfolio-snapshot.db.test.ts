// 크론(/api/cron/portfolio)이 계좌별 오늘 스냅샷을 저장하는지 실제 Postgres로 확인한다.
// 시세(KIS·네이버)와 텔레그램은 목으로 바꿔 밖으로 나가지 않는다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import test, { after, before, beforeEach, mock } from "node:test";
import { NextRequest } from "next/server";

import { createPgTestDb, applyTestSchema, todayKst, type PgTestDb } from "@/test/pg-sql";

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString ? false : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const USER = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const ACCOUNT_2 = "33333333-3333-4333-8333-444444444444";
const H_A = "55555555-5555-4555-8555-555555555555";
const H_B = "66666666-6666-4666-8666-666666666666";
const H_C = "77777777-7777-4777-8777-777777777777";

let db: PgTestDb;
let route: typeof import("@/app/api/cron/portfolio/route");
let lib: typeof import("@/lib/portfolio-returns");
let livePrices: Record<string, number | null> = {};
let telegramCalls: string[] = [];
let telegramFails = false;

before(async () => {
  if (!connectionString) return;
  process.env.REPORT_USER_ID = USER;
  process.env.KIS_APP_KEY = "test-key";
  process.env.KIS_APP_SECRET = "test-secret";
  db = await createPgTestDb(connectionString);
  await applyTestSchema(db.pool);
  mock.module("@/lib/db", { namedExports: { sql: db.sql } });
  mock.module("@/lib/cron-auth", { namedExports: { isCronAuthorized: () => true } });
  mock.module("@/lib/kis", {
    namedExports: {
      getKisToken: async () => "token",
      getKisPrice: async (code: string) => {
        const price = livePrices[code];
        return price == null ? null : { price };
      },
    },
  });
  mock.module("@/lib/naver-world-price", { namedExports: { fetchNaverWorldQuotes: async () => ({ quotes: {} }) } });
  mock.module("@/lib/telegram", {
    namedExports: {
      sendTelegramMessage: async (text: string) => {
        if (telegramFails) throw new Error("telegram down");
        telegramCalls.push(text);
      },
    },
  });
  lib = await import("@/lib/portfolio-returns");
  route = await import("@/app/api/cron/portfolio/route");
});

after(async () => {
  if (!db) return;
  await cleanup();
  await db.pool.end();
});

async function cleanup() {
  await db.sql`DELETE FROM users WHERE id = ${USER}`;
}

async function seed() {
  await cleanup();
  telegramCalls = [];
  telegramFails = false;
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
  await call();
  const before = await snapshots();
  await call();
  assert.deepEqual(await snapshots(), before);
});

test("화면 방문 경로가 같은 입력(같은 현재가)에서 쓴 값과 크론 값이 같다", { skip }, async () => {
  await call();
  const fromCron = await snapshots();
  await db.sql`DELETE FROM portfolio_value_snapshots WHERE user_id = ${USER}`;
  await db.sql`UPDATE holdings SET current_price_dec = 42000 WHERE id = ${H_A}`;
  await db.sql`UPDATE holdings SET current_price_dec = 23000 WHERE id = ${H_B}`;
  await db.sql`UPDATE holdings SET current_price_dec = 70000 WHERE id = ${H_C}`;
  await lib.getPortfolioReturnSummary(USER, ACCOUNT);
  await lib.getPortfolioReturnSummary(USER, ACCOUNT_2);
  assert.deepEqual(await snapshots(), fromCron);
});

test("?accountId= 로 한 계좌만 돌리면 그 계좌만 저장한다", { skip }, async () => {
  await call(`?accountId=${ACCOUNT_2}`);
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

test("스냅샷 저장이 실패해도 텔레그램 리포트는 나간다", { skip }, async () => {
  await db.sql`ALTER TABLE portfolio_value_snapshots RENAME TO portfolio_value_snapshots_x`;
  try {
    const res = await call();
    assert.equal(res.status, 200);
    const body = (await res.json()) as { snapshots: { status: string }[] };
    assert.deepEqual(body.snapshots.map((s) => s.status), ["failed", "failed"]);
    assert.equal(telegramCalls.length, 1);
  } finally {
    await db.sql`ALTER TABLE portfolio_value_snapshots_x RENAME TO portfolio_value_snapshots`;
  }
});

test("크론 뒤 화면 방문 경로(getPortfolioReturnSummary)를 불러도 그날 스냅샷 값이 바뀌지 않는다", { skip }, async () => {
  await call();
  const afterCron = await snapshots();
  await lib.getPortfolioReturnSummary(USER, ACCOUNT);
  await lib.getPortfolioReturnSummary(USER, ACCOUNT_2);
  assert.deepEqual(await snapshots(), afterCron);
  const [a] = await db.sql`SELECT current_price_dec::text AS p FROM holdings WHERE id = ${H_A}`;
  assert.equal(Number(a.p), 42_000);
});

test("시세를 못 받은 보유의 저장 현재가는 그대로이고, 받은 보유만 저장된다", { skip }, async () => {
  livePrices["360750"] = null;
  await call();
  const prices = Object.fromEntries(
    ((await db.sql`SELECT id, current_price_dec::text AS p FROM holdings WHERE user_id = ${USER}`) as unknown as { id: string; p: string }[]).map((r) => [r.id, Number(r.p)])
  );
  assert.equal(prices[H_A], 42_000);
  assert.equal(prices[H_B], 22_480);
  assert.equal(prices[H_C], 70_000);
});

test("시세 저장이 실패해도 스냅샷과 텔레그램은 진행한다", { skip }, async () => {
  await db.sql`ALTER TABLE holdings ADD CONSTRAINT no_price_write CHECK (current_price_dec IN (41250, 22480, 60000))`;
  try {
    const res = await call();
    assert.equal(res.status, 200);
    const body = (await res.json()) as { priceStore: { stored: number; error?: string } };
    assert.equal(body.priceStore.stored, 0);
    assert.ok(body.priceStore.error);
    assert.equal((await snapshots()).length, 2);
    assert.equal(telegramCalls.length, 1);
  } finally {
    await db.sql`ALTER TABLE holdings DROP CONSTRAINT no_price_write`;
  }
});
