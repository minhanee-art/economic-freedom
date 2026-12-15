// loadValueSnapshots 통합 테스트 — 실제 Postgres 에 스냅샷을 넣고 손익 추이 차트용 읽기를 확인한다.
// TEST_DATABASE_URL 이 없으면 전체를 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { mock } from "node:test";

import { applyTestSchema, createPgTestDb, type PgTestDb } from "@/test/pg-sql";

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString ? false : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const USER = "11111111-1111-4111-8111-1111111111a1";
const OTHER_USER = "22222222-2222-4222-8222-2222222222a2";
const ACCOUNT = "33333333-3333-4333-8333-3333333333a3";
const SECOND_ACCOUNT = "44444444-4444-4444-8444-4444444444a4";
const OTHER_ACCOUNT = "55555555-5555-4555-8555-5555555555a5";

let db: PgTestDb;
let lib: typeof import("@/lib/portfolio-history");

before(async () => {
  if (!connectionString) return;
  db = await createPgTestDb(connectionString);
  await applyTestSchema(db.pool);
  mock.module("@/lib/db", { namedExports: { sql: db.sql } });
  lib = await import("@/lib/portfolio-history");

  await db.sql`INSERT INTO users (id, email) VALUES (${USER}, ${"history-test@pension.local"}), (${OTHER_USER}, ${"history-other@pension.local"})`;
  await db.sql`
    INSERT INTO portfolio_accounts (id, user_id, name)
    VALUES (${ACCOUNT}, ${USER}, ${"내 계좌"}), (${SECOND_ACCOUNT}, ${USER}, ${"내 두 번째 계좌"}), (${OTHER_ACCOUNT}, ${OTHER_USER}, ${"남의 계좌"})
  `;
  const rows: [string, string, string, string, string, boolean][] = [
    // 날짜 순서를 섞어 넣는다 — 읽을 때 날짜순이어야 한다
    [USER, ACCOUNT, "2026-10-23", "2400000.5", "2000000", false],
    [USER, ACCOUNT, "2026-09-17", "2100000", "2000000", false],
    [USER, ACCOUNT, "2026-11-02", "1800000", "2000000", true],
    [USER, SECOND_ACCOUNT, "2026-09-18", "777", "700", false],
    [OTHER_USER, OTHER_ACCOUNT, "2026-09-17", "999", "900", false],
  ];
  for (const [user, account, date, value, cost, fxMissing] of rows) {
    await db.sql`
      INSERT INTO portfolio_value_snapshots (user_id, account_id, snapshot_date, total_value_dec, total_cost_dec, fx_missing)
      VALUES (${user}, ${account}, ${date}, ${value}, ${cost}, ${fxMissing})
    `;
  }
});

after(async () => {
  if (!db) return;
  await db.sql`DELETE FROM users WHERE id IN (${USER}, ${OTHER_USER})`;
  await db.pool.end();
});

test("계좌의 스냅샷을 날짜순으로, 금액은 숫자로, fx_missing 은 그대로 돌려준다", { skip }, async () => {
  assert.deepEqual(await lib.loadValueSnapshots(USER, ACCOUNT), [
    { date: "2026-09-17", value: 2_100_000, cost: 2_000_000, fxMissing: false },
    { date: "2026-10-23", value: 2_400_000.5, cost: 2_000_000, fxMissing: false },
    { date: "2026-11-02", value: 1_800_000, cost: 2_000_000, fxMissing: true },
  ]);
});

test("다른 계좌·다른 사용자의 스냅샷은 섞이지 않는다", { skip }, async () => {
  assert.deepEqual(await lib.loadValueSnapshots(USER, SECOND_ACCOUNT), [
    { date: "2026-09-18", value: 777, cost: 700, fxMissing: false },
  ]);
  // 남의 계좌 id 를 넣어도 내 user_id 로는 읽히지 않는다
  assert.deepEqual(await lib.loadValueSnapshots(USER, OTHER_ACCOUNT), []);
  assert.deepEqual(await lib.loadValueSnapshots(OTHER_USER, ACCOUNT), []);
});

test("스냅샷이 없는 계좌는 빈 목록", { skip }, async () => {
  await db.sql`DELETE FROM portfolio_value_snapshots WHERE account_id = ${SECOND_ACCOUNT}`;
  assert.deepEqual(await lib.loadValueSnapshots(USER, SECOND_ACCOUNT), []);
});
