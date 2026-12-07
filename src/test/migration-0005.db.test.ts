// 마이그레이션 0005(동기화 트리거·함수 삭제) 왕복 통합 테스트 — 실제 Postgres 에 base.sql + 실행기로 0001 까지 적용해
// 기준 정의를 잡은 뒤 실행기(scripts/migrate.mjs)로 up → down → up → down 을 돌린다.
//   - up 뒤: trg_mc_sync_* 트리거 0개, mc_sync_*_legacy 함수 0개, 원화 불일치 수 NOTICE
//   - down 뒤: pg_get_functiondef·pg_get_triggerdef 가 0001 만 적용한 상태와 같다(두 번 왕복해도)
//   - down 사전 검사 실패 경로: 원화 행 옛 ≠ 새 가 있으면 멈추고(힌트에 D8 절차), 0006 흉내(CHECK 없음)·0007 흉내(옛 컬럼 없음)도 멈춘다
//     — 멈추면 아무것도 바뀌지 않는다(트리거 0개 그대로, 이력에 0005 그대로)
//   - up·down 본문은 여러 번 실행해도 안전하다
//   - down 은 트랜잭션 안에서 statement_timeout 30s(계획 §6-2), lock_timeout 0 이면 3s 를 건다(SET LOCAL — 끝나면 풀린다)
// TEST_DATABASE_URL 이 없으면 전체를 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after, before } from "node:test";

import { bootstrapSchema } from "../../scripts/schema/bootstrap.mjs";
import { migrateDown, migrateUp as migrateUpUntyped } from "../../scripts/migrate.mjs";
import { createPgTestDb, type PgTestDb } from "@/test/pg-sql";

// migrate.mjs 는 JSDoc 이 없어 기본값 null 에서 to 의 타입을 null 로 추론한다 — 여기서만 타입을 넓힌다.
const migrateUp = migrateUpUntyped as (
  client: unknown,
  options?: { to?: string | null; log?: (message: string) => void }
) => Promise<void>;

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString ? false : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const UP = readFileSync("scripts/migrations/0005_drop_legacy_sync_triggers.up.sql", "utf8");
const DOWN = readFileSync("scripts/migrations/0005_drop_legacy_sync_triggers.down.sql", "utf8");

const U1 = "abababab-0000-4000-8000-000000000001";
const ACC = "abababab-0000-4000-8000-0000000000a1";

type Client = Awaited<ReturnType<PgTestDb["pool"]["connect"]>> & {
  on?: (event: "notice", listener: (notice: { message?: string }) => void) => void;
  removeAllListeners?: (event: string) => void;
};

let db: PgTestDb;
let client: Client;
const silent = () => {};

/** 0001 만 적용한 상태의 함수·트리거 정의(기준) */
let baseline: Definitions;

type Definitions = { functions: Record<string, string>; triggers: Record<string, string> };

async function definitions(): Promise<Definitions> {
  const functions = (await client.query(
    `SELECT p.proname, pg_get_functiondef(p.oid) AS def FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname LIKE 'mc_sync_%_legacy' ORDER BY 1`
  )).rows;
  const triggers = (await client.query(
    `SELECT tgname, pg_get_triggerdef(oid) AS def, tgenabled FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'trg_mc_sync_%' ORDER BY 1`
  )).rows;
  return {
    functions: Object.fromEntries(functions.map((r) => [String(r.proname), String(r.def)])),
    triggers: Object.fromEntries(triggers.map((r) => [String(r.tgname), `${r.def} [${r.tgenabled}]`])),
  };
}

async function counts() {
  const [row] = (await client.query(
    `SELECT (SELECT COUNT(*)::int FROM pg_trigger WHERE tgname LIKE 'trg_mc_sync_%') AS triggers,
            (SELECT COUNT(*)::int FROM pg_proc WHERE proname LIKE 'mc_sync_%_legacy') AS functions`
  )).rows;
  return { triggers: row.triggers, functions: row.functions };
}

async function appliedVersions() {
  return (await client.query("SELECT version FROM schema_migrations ORDER BY version")).rows.map((r) => String(r.version));
}

/** 실행기 밖에서 SQL 을 트랜잭션 안에서 돌리고 결과와 상관없이 되돌린다(실패 경로·재실행 확인용). */
async function inRolledBackTx<T>(run: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    return await run();
  } finally {
    await client.query("ROLLBACK");
  }
}

async function captureNotices<T>(run: () => Promise<T>): Promise<{ result: T; notices: string[] }> {
  const notices: string[] = [];
  const listener = (notice: { message?: string }) => notices.push(String(notice.message));
  client.on?.("notice", listener);
  try {
    return { result: await run(), notices };
  } finally {
    client.removeAllListeners?.("notice");
  }
}

before(async () => {
  if (!connectionString) return;
  db = await createPgTestDb(connectionString);
  client = (await db.pool.connect()) as Client;
  await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await bootstrapSchema(client, { to: "0001" });
  baseline = await definitions();
  // 0002~0004 는 트리거·함수를 건드리지 않는다 — 0004 까지 올린 뒤에도 같아야 한다
  await migrateUp(client, { to: "0004", log: silent });
  assert.deepEqual(await definitions(), baseline, "0002~0004 는 동기화 트리거·함수를 바꾸지 않는다");
  // 원화 행 하나(앱처럼 옛·새 같은 값)와 외화 행 하나 — 불일치 0 이어야 한다
  await client.query("INSERT INTO users (id, email) VALUES ($1, 'm0005@pension.local')", [U1]);
  await client.query("INSERT INTO portfolio_accounts (id, user_id, name, display_order) VALUES ($1, $2, '계좌', 0)", [ACC, U1]);
  await client.query(
    `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares, current_price, shares_dec, current_price_dec)
     VALUES ($1, $2, 'K0005', 'k', '주식', '국장', 3, 1000, 3, 1000)`,
    [U1, ACC]
  );
  await client.query(
    `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares, current_price, shares_dec, current_price_dec, currency_code)
     VALUES ($1, $2, 'U0005', 'u', '주식', '미장', NULL, NULL, 0.5, 210.25, 'USD')`,
    [U1, ACC]
  );
});

after(async () => {
  if (!db) return;
  client.release();
  await db.pool.end();
});

test("기준: 0001 만 적용한 상태에 동기화 트리거 8개(활성)와 함수 8개가 있다", { skip }, async () => {
  assert.equal(Object.keys(baseline.functions).length, 8);
  assert.equal(Object.keys(baseline.triggers).length, 8);
  for (const def of Object.values(baseline.triggers)) assert.match(def, /\[O\]$/);
});

test("up → down → up → down: up 뒤 트리거·함수 0, down 뒤 정의가 0001 과 같다", { skip }, async () => {
  for (const round of [1, 2]) {
    const { notices } = await captureNotices(() => migrateUp(client, { to: "0005", log: silent }));
    assert.deepEqual(await counts(), { triggers: 0, functions: 0 }, `${round}회차 up 뒤 트리거·함수 0`);
    assert.ok(notices.some((m) => /^0005: 원화 행 옛 ≠ 새 불일치 0 행 \(holdings 0, .*snapshots 0\)$/.test(m)), `${round}회차 NOTICE: ${notices.join(" | ")}`);
    assert.deepEqual((await appliedVersions()).at(-1), "0005");

    await migrateDown(client, "0005", { log: silent });
    assert.deepEqual(await definitions(), baseline, `${round}회차 down 뒤 pg_get_functiondef·pg_get_triggerdef = 0001`);
    assert.deepEqual((await appliedVersions()).at(-1), "0004");
  }
  // 되살린 트리거가 실제로 동작한다(0001 동작: 옛 컬럼만 쓰면 새 컬럼이 따라간다)
  await inRolledBackTx(async () => {
    await client.query(
      "INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares, current_price) VALUES ($1, $2, 'T0005', 't', '주식', '국장', 7, 500)",
      [U1, ACC]
    );
    const [row] = (await client.query("SELECT shares_dec::text, current_price_dec::text FROM holdings WHERE code = 'T0005'")).rows;
    assert.deepEqual(row, { shares_dec: "7.00000000", current_price_dec: "500.000000" });
  });
  await migrateUp(client, { to: "0005", log: silent });
  assert.deepEqual(await counts(), { triggers: 0, functions: 0 });
});

test("up·down 본문은 여러 번 실행해도 안전하다", { skip }, async () => {
  assert.deepEqual((await appliedVersions()).at(-1), "0005");
  await inRolledBackTx(async () => {
    await client.query(UP);
    await client.query(UP);
    assert.deepEqual(await counts(), { triggers: 0, functions: 0 });
    await client.query(DOWN);
    await client.query(DOWN);
    assert.deepEqual(await definitions(), baseline);
  });
  assert.deepEqual(await counts(), { triggers: 0, functions: 0 }, "되돌린 트랜잭션은 남지 않는다");
});

test("up 은 원화 불일치를 NOTICE 로 남기고 멈추지 않는다", { skip }, async () => {
  await inRolledBackTx(async () => {
    await client.query("UPDATE holdings SET shares = 4 WHERE code = 'K0005'");
    const { notices } = await captureNotices(() => client.query(UP));
    assert.ok(notices.some((m) => /^0005: 원화 행 옛 ≠ 새 불일치 1 행 \(holdings 1, cost_basis 0,/.test(m)), notices.join(" | "));
  });
});

test("down 은 트랜잭션 안에서 statement_timeout 30s, lock_timeout 이 0(직접 실행)이면 3s 를 걸고, 끝나면 풀린다", { skip }, async () => {
  const setting = async (name: string) => String((await client.query(`SELECT current_setting('${name}') AS v`)).rows[0].v);
  const before = { statement: await setting("statement_timeout"), lock: await setting("lock_timeout") };
  assert.equal(before.statement, "0", "기준: 세션 기본값은 제한 없음");
  // 직접 실행(lock_timeout 0)
  await inRolledBackTx(async () => {
    await client.query("SET LOCAL lock_timeout = 0");
    await client.query(DOWN);
    assert.equal(await setting("statement_timeout"), "30s");
    assert.equal(await setting("lock_timeout"), "3s");
  });
  // 실행기처럼 lock_timeout 을 이미 건 경우 그 값을 그대로 둔다
  await inRolledBackTx(async () => {
    await client.query("SET LOCAL lock_timeout = '500ms'");
    await client.query(DOWN);
    assert.equal(await setting("statement_timeout"), "30s");
    assert.equal(await setting("lock_timeout"), "500ms");
  });
  assert.deepEqual(
    { statement: await setting("statement_timeout"), lock: await setting("lock_timeout") },
    before,
    "SET LOCAL 이라 트랜잭션이 끝나면 풀린다"
  );
  assert.deepEqual(await counts(), { triggers: 0, functions: 0 });
});

test("down 사전 검사: 원화 행 옛 ≠ 새 가 있으면 멈추고 아무것도 바꾸지 않는다(힌트에 D8 절차)", { skip }, async () => {
  // 외화 행의 옛 값(NULL ≠ 새 값)은 불일치로 세지 않는다 — 원화 행만 본다
  await client.query("UPDATE holdings SET shares = 4 WHERE code = 'K0005'");
  try {
    await assert.rejects(migrateDown(client, "0005", { log: silent }), (error: Error) => {
      assert.match(error.message, /0005 down 을 멈춤: 원화 행 옛 ≠ 새 불일치 1행 — holdings 1행/);
      return true;
    });
    assert.deepEqual(await counts(), { triggers: 0, functions: 0 }, "멈추면 트리거를 만들지 않는다");
    assert.deepEqual((await appliedVersions()).at(-1), "0005", "이력도 그대로");
    // 힌트(실행기 메시지에는 빠진다)는 본문을 직접 돌려 확인한다
    await inRolledBackTx(async () => {
      await assert.rejects(client.query(DOWN), (error: Error & { hint?: string }) => {
        assert.match(String(error.hint), /D8 절차로 옛 값을 ROUND\(새\)로 맞춘 뒤 다시/);
        return true;
      });
    });
    // 스냅샷은 통화로 거르지 않는다(부록 A-2 와 같다)
    await client.query(
      "INSERT INTO portfolio_value_snapshots (user_id, account_id, snapshot_date, total_value, total_cost, total_value_dec, total_cost_dec) VALUES ($1, $2, '2026-12-01', 100, 90, 100, 89.5)",
      [U1, ACC]
    );
    await assert.rejects(migrateDown(client, "0005", { log: silent }), /불일치 2행 — holdings 1행, snapshots 1행/);
  } finally {
    await client.query("DELETE FROM portfolio_value_snapshots WHERE user_id = $1", [U1]);
    // D8: 새 값이 기준 — 옛 값을 ROUND(새)로 맞춘다
    await client.query("UPDATE holdings SET shares = ROUND(shares_dec)::int WHERE code = 'K0005'");
  }
  // 맞춘 뒤에는 되돌릴 수 있다
  await migrateDown(client, "0005", { log: silent });
  assert.deepEqual(await definitions(), baseline);
  await migrateUp(client, { to: "0005", log: silent });
});

test("down 사전 검사: CHECK 가 없거나(0006 흉내·실제 0006) 옛 컬럼이 없으면(0007 흉내) 멈춘다", { skip }, async () => {
  await inRolledBackTx(async () => {
    await client.query("ALTER TABLE dividends DROP CONSTRAINT dividends_legacy_values_present");
    await assert.rejects(client.query(DOWN), /0005 down 을 멈춤: CHECK dividends_legacy_values_present 없음/);
  });
  // 실제 0006 본문을 적용한 상태도 같다(CHECK 7개가 모두 없다)
  await inRolledBackTx(async () => {
    await client.query(readFileSync("scripts/migrations/0006_legacy_columns_unmaintained.up.sql", "utf8"));
    await assert.rejects(client.query(DOWN), /0005 down 을 멈춤: CHECK holdings_legacy_values_present 없음; .*CHECK child_holdings_legacy_values_present 없음/);
  });
  await inRolledBackTx(async () => {
    await client.query("ALTER TABLE child_holdings DROP COLUMN avg_price");
    await assert.rejects(client.query(DOWN), /0005 down 을 멈춤: 옛 컬럼 child_holdings\.avg_price 없음; CHECK child_holdings_legacy_values_present 없음/);
  });
  assert.deepEqual(await counts(), { triggers: 0, functions: 0 });
});

test("up 사전 검사: 0007 흉내(옛 컬럼 없음)면 멈춘다", { skip }, async () => {
  await inRolledBackTx(async () => {
    await client.query("ALTER TABLE sell_items DROP COLUMN price");
    await assert.rejects(client.query(UP), /0005 사전 검사 실패: 컬럼 sell_items\.price 없음/);
  });
});
