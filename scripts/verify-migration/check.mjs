#!/usr/bin/env node
// 마이그레이션 0001 전후 비교 검사.
// ※ 0001~0004 전용으로 고정한 도구다(scripts/verify-migration.sh 와 함께). 옛 INTEGER 컬럼·동기화 트리거가 있다고 가정하므로
//   0005 이후(옛 컬럼 정리) 스키마에는 쓰지 않는다.
//
//   capture      --database-url <URL> --out before.json   마이그레이션 전 기준값 기록(읽기 전용)
//   check        --database-url <URL> --before before.json --expect applied|reverted
//                                                          기준값과 지금 DB 비교(읽기 전용)
//   trigger-test --database-url <URL>                      옛 방식 INSERT/UPDATE 뒤 트리거 동작 확인
//                                                          (localhost 전용, 트랜잭션 안에서 하고 ROLLBACK)
//
// capture/check 는 READ ONLY 트랜잭션에서만 실행한다 — 운영 복제본(Neon 브랜치 등)에 그대로 돌려도 아무것도 쓰지 않는다.
// --database-url-env <환경변수 이름> 으로 URL 을 넘길 수 있다.
//
// 기준값: 모든 public 테이블의 행 수와 "마이그레이션 전 컬럼 전체" 체크섬, 계좌·자녀별 금액 집계.
// check(applied): 행 수·옛 컬럼 체크섬·집계가 같은지, 새 컬럼 = 옛 값인지, 지어낸 값이 없는지(NULL 이어야 할 컬럼),
//                 새 표가 비어 있는지. check(reverted): 위 기준값이 같고 마이그레이션이 더한 것이 하나도 없는지.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
const UP_SQL_PATH = join(MIGRATIONS_DIR, "0001_multi_currency_foundation.up.sql");
const UP_0002_SQL_PATH = join(MIGRATIONS_DIR, "0002_dividends_multiple_per_day.up.sql");
/** up 파일의 사전 검사 블록(표시 줄 사이) — capture 가 READ ONLY 로 그대로 실행한다 */
function precheckSql(path = UP_SQL_PATH) {
  const text = readFileSync(path, "utf8");
  const begin = text.indexOf("-- >>> precheck\n");
  const end = text.indexOf("-- <<< precheck\n");
  if (begin < 0 || end < begin) throw new Error("up 파일에서 사전 검사 블록을 찾지 못했습니다.");
  return text.slice(begin, end);
}
/** 마이그레이션이 ALTER(ACCESS EXCLUSIVE 잠금)·UPDATE·FK 검증으로 훑는 기존 표 */
const LOCKED_TABLES = ["holdings", "cost_basis", "purchase_records", "purchase_items", "sell_items", "dividends", "child_holdings", "portfolio_value_snapshots", "users", "portfolio_accounts"];
/** 런타임 ensure*Schema 가 만드는 표 — 마이그레이션에는 필요 없지만 없으면 알린다 */
const RUNTIME_TABLES = ["portfolio_accounts", "sell_items", "portfolio_value_snapshots", "pension_contributions", "pension_income_sources", "telegram_link_codes", "mobile_auth_codes"];

// ── 마이그레이션 0001 이 더한 것 ───────────────────────────────────────
const NEW_TABLES = [
  "currencies",
  "instruments",
  "fx_rates",
  "cash_balance_checks",
  "cash_ledger_entries",
  "portfolio_value_snapshot_fx_rates",
];
const NEW_FUNCTIONS = [
  "mc_legacy_currency_code",
  "mc_sync_holdings_legacy",
  "mc_sync_cost_basis_legacy",
  "mc_sync_purchase_records_legacy",
  "mc_sync_purchase_items_legacy",
  "mc_sync_sell_items_legacy",
  "mc_sync_dividends_legacy",
  "mc_sync_child_holdings_legacy",
  "mc_sync_portfolio_value_snapshots_legacy",
];
/** 옛 컬럼 → 새 컬럼(값이 같아야 함) */
const PAIRS = {
  holdings: [["shares", "shares_dec"], ["current_price", "current_price_dec"]],
  cost_basis: [["total_cost", "total_cost_dec"], ["total_shares", "total_shares_dec"]],
  purchase_records: [["total_spent", "total_spent_dec"]],
  purchase_items: [["quantity", "quantity_dec"], ["price_at_purchase", "price_dec"], ["cost", "amount_dec"]],
  sell_items: [["quantity", "quantity_dec"], ["price", "price_dec"]],
  dividends: [["amount", "amount_dec"]],
  child_holdings: [["shares", "shares_dec"], ["avg_price", "avg_price_dec"], ["current_price", "current_price_dec"]],
  portfolio_value_snapshots: [["total_value", "total_value_dec"], ["total_cost", "total_cost_dec"]],
};
/** 기존 데이터에 없던 값 — 기존 행에서는 NULL 이어야 한다(지어내지 않음) */
const MUST_BE_NULL = {
  holdings: ["instrument_id"],
  cost_basis: ["total_settled_krw"],
  purchase_items: ["fx_rate", "fx_rate_id", "settled_krw", "fee", "fx_source"],
  // amount_dec(체결금액)·removed_cost_dec(줄인 원가)는 이중 기록 코드(PR2)가 새 매도 행에 쓴다 — 아래 PR2_SELL_CHECKS 로 본다.
  sell_items: ["fx_rate", "fx_rate_id", "settled_krw", "fee", "fx_source", "removed_cost_krw", "tax"],
  dividends: ["gross_amount", "withholding_tax", "net_amount", "pay_fx_rate", "pay_fx_rate_id", "received_krw"],
  child_holdings: ["instrument_id"],
};
const OTHER_NEW_COLUMNS = {
  holdings: ["currency_code"],
  cost_basis: ["currency_code"],
  purchase_records: ["currency_code"],
  purchase_items: ["currency_code"],
  sell_items: ["currency_code"],
  dividends: ["currency_code", "amount_basis"],
  child_holdings: ["currency_code"],
  portfolio_value_snapshots: ["currency_code", "fx_missing"],
};
/** 이중 기록 코드가 쓰는 매도 행 컬럼 — 옛 행은 NULL, 새 행은 체결금액 = 수량 × 단가, 줄인 원가 ≥ 0 */
const PR2_WRITTEN = { sell_items: ["amount_dec", "removed_cost_dec"] };
const PR2_SELL_CHECKS = [
  ["sell_items 체결금액(amount_dec) = 수량 × 단가 (값이 있는 행)", "SELECT COUNT(*)::int AS n FROM sell_items WHERE amount_dec IS NOT NULL AND amount_dec <> quantity::numeric * price"],
  ["sell_items 줄인 원가(removed_cost_dec) ≥ 0, 체결금액 없이 생기지 않음", "SELECT COUNT(*)::int AS n FROM sell_items WHERE removed_cost_dec < 0 OR (removed_cost_dec IS NOT NULL AND amount_dec IS NULL)"],
];
const NEW_COLUMNS = Object.fromEntries(
  Object.keys(OTHER_NEW_COLUMNS).map((t) => [
    t,
    [...OTHER_NEW_COLUMNS[t], ...(PAIRS[t] ?? []).map(([, n]) => n), ...(MUST_BE_NULL[t] ?? []), ...(PR2_WRITTEN[t] ?? [])],
  ])
);
/** API 가 나열해 돌려주는 옛 컬럼(refactor 커밋) — 운영 DB 에 다른 컬럼이 더 있으면 응답에서 빠지므로 알린다 */
const API_LISTED_COLUMNS = {
  holdings: ["id", "user_id", "code", "name", "category", "sub_category", "current_price", "shares", "target_pct", "expense_ratio", "created_at", "updated_at", "account_id"],
  purchase_items: ["id", "record_id", "holding_id", "code", "name", "quantity", "price_at_purchase", "cost"],
};

/** 계좌·자녀별 집계. legacy 는 옛 컬럼, next 는 새 컬럼으로 같은 값을 구한다. */
const AGGREGATES = [
  {
    name: "holdings 평가액·수량(계좌별)",
    legacy: "SELECT account_id::text AS k, SUM(shares::numeric * current_price)::text AS a, SUM(shares)::text AS b, COUNT(*)::text AS n FROM holdings GROUP BY 1",
    next: "SELECT account_id::text AS k, SUM(shares_dec * current_price_dec)::text AS a, SUM(shares_dec)::text AS b, COUNT(*)::text AS n FROM holdings GROUP BY 1",
  },
  {
    name: "cost_basis 원가·수량(계좌별)",
    legacy: "SELECT account_id::text AS k, SUM(total_cost)::text AS a, SUM(total_shares)::text AS b, COUNT(*)::text AS n FROM cost_basis GROUP BY 1",
    next: "SELECT account_id::text AS k, SUM(total_cost_dec)::text AS a, SUM(total_shares_dec)::text AS b, COUNT(*)::text AS n FROM cost_basis GROUP BY 1",
  },
  {
    name: "매수 항목 금액·수량(계좌별)",
    legacy: "SELECT pr.account_id::text AS k, SUM(pi.cost)::text AS a, SUM(pi.quantity)::text AS b, COUNT(*)::text AS n FROM purchase_records pr JOIN purchase_items pi ON pi.record_id = pr.id GROUP BY 1",
    next: "SELECT pr.account_id::text AS k, SUM(pi.amount_dec)::text AS a, SUM(pi.quantity_dec)::text AS b, COUNT(*)::text AS n FROM purchase_records pr JOIN purchase_items pi ON pi.record_id = pr.id GROUP BY 1",
  },
  {
    name: "매수 기록 합계(계좌별)",
    legacy: "SELECT account_id::text AS k, SUM(total_spent)::text AS a, MAX(total_spent)::text AS b, COUNT(*)::text AS n FROM purchase_records GROUP BY 1",
    next: "SELECT account_id::text AS k, SUM(total_spent_dec)::text AS a, MAX(total_spent_dec)::text AS b, COUNT(*)::text AS n FROM purchase_records GROUP BY 1",
  },
  {
    name: "매도 금액·수량(계좌별)",
    legacy: "SELECT account_id::text AS k, SUM(quantity::numeric * price)::text AS a, SUM(quantity)::text AS b, COUNT(*)::text AS n FROM sell_items GROUP BY 1",
    next: "SELECT account_id::text AS k, SUM(quantity_dec * price_dec)::text AS a, SUM(quantity_dec)::text AS b, COUNT(*)::text AS n FROM sell_items GROUP BY 1",
  },
  {
    name: "배당 합계(계좌별)",
    legacy: "SELECT account_id::text AS k, SUM(amount)::text AS a, MAX(amount)::text AS b, COUNT(*)::text AS n FROM dividends GROUP BY 1",
    next: "SELECT account_id::text AS k, SUM(amount_dec)::text AS a, MAX(amount_dec)::text AS b, COUNT(*)::text AS n FROM dividends GROUP BY 1",
  },
  {
    name: "스냅샷 평가·원가(계좌별)",
    legacy: "SELECT account_id::text AS k, SUM(total_value)::text AS a, SUM(total_cost)::text AS b, COUNT(*)::text AS n FROM portfolio_value_snapshots GROUP BY 1",
    next: "SELECT account_id::text AS k, SUM(total_value_dec)::text AS a, SUM(total_cost_dec)::text AS b, COUNT(*)::text AS n FROM portfolio_value_snapshots GROUP BY 1",
  },
  {
    name: "자녀 보유 평가·원가(자녀별)",
    legacy: "SELECT child_id::text AS k, SUM(shares::numeric * current_price)::text AS a, SUM(shares::numeric * avg_price)::text AS b, COUNT(*)::text AS n FROM child_holdings GROUP BY 1",
    next: "SELECT child_id::text AS k, SUM(shares_dec * current_price_dec)::text AS a, SUM(shares_dec * avg_price_dec)::text AS b, COUNT(*)::text AS n FROM child_holdings GROUP BY 1",
  },
];
// ── 공통 ───────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const args = { command: argv[0], url: null, out: null, before: null, expect: null };
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--database-url") args.url = argv[++i];
    else if (arg === "--database-url-env") args.url = process.env[argv[++i]];
    else if (arg === "--out") args.out = argv[++i];
    else if (arg === "--before") args.before = argv[++i];
    else if (arg === "--expect") args.expect = argv[++i];
    else throw new Error(`알 수 없는 인자: ${arg}`);
  }
  if (!["capture", "check", "trigger-test"].includes(args.command)) throw new Error("명령: capture | check | trigger-test");
  if (!args.url) throw new Error("--database-url 이 필요합니다(대상 DB 를 명시).");
  return args;
}

const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;
const results = { ok: 0, fail: 0, warn: 0 };
function ok(message) {
  results.ok++;
  console.log(`  OK   ${message}`);
}
function fail(message) {
  results.fail++;
  console.log(`  FAIL ${message}`);
}
function warn(message) {
  results.warn++;
  console.log(`  WARN ${message}`);
}
function expectEqual(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) ok(label);
  else fail(`${label}\n         기대: ${e}\n         실제: ${a}`);
}

async function withReadOnly(url, fn) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL TimeZone = 'UTC'");
    await client.query("SET LOCAL DateStyle = 'ISO, YMD'");
    await client.query("SET LOCAL extra_float_digits = 3");
    await client.query("SET LOCAL statement_timeout = '60s'");
    const value = await fn(client);
    await client.query("ROLLBACK");
    return value;
  } finally {
    await client.end();
  }
}

async function listTables(client) {
  const { rows } = await client.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1"
  );
  return rows.map((r) => r.table_name);
}

async function listColumns(client, table) {
  const { rows } = await client.query(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position",
    [table]
  );
  return rows.map((r) => r.column_name);
}

/** 행 수와, 지정한 컬럼 전체로 만든 행 순서와 무관한 체크섬 */
async function tableChecksum(client, table, columns) {
  const row = `ROW(${columns.map(quoteIdent).join(", ")})::text`;
  const { rows } = await client.query(
    `SELECT COUNT(*)::text AS n, md5(COALESCE(string_agg(md5(${row}), '' ORDER BY md5(${row})), '')) AS sum FROM ${quoteIdent(table)}`
  );
  return { rows: rows[0].n, checksum: rows[0].sum };
}

async function runAggregates(client, kind, only = null) {
  const out = {};
  const tables = new Set(await listTables(client));
  for (const agg of AGGREGATES) {
    // 표가 없는 집계(예: 스냅샷 표가 아직 없는 DB)는 건너뛴다. only 가 있으면 그 이름만.
    const needed = [...agg.legacy.matchAll(/FROM (\w+)|JOIN (\w+)/g)].map((m) => m[1] ?? m[2]);
    if (!needed.every((t) => tables.has(t))) continue;
    if (only && !only.includes(agg.name)) continue;
    const { rows } = await client.query(`${agg[kind]} ORDER BY 1 NULLS FIRST`);
    out[agg.name] = rows.map((r) => [r.k, r.a, r.b, r.n]);
  }
  return out;
}

/** NUMERIC 텍스트를 비교용으로 정규화(끝의 0 제거) */
function normNum(value) {
  if (value === null || value === undefined) return value;
  const text = String(value);
  if (!/^-?\d+(\.\d+)?$/.test(text)) return text;
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}
const normAgg = (agg) =>
  Object.fromEntries(Object.entries(agg).map(([k, rows]) => [k, rows.map((r) => r.map(normNum))]));

async function migrationObjects(client) {
  const tables = new Set(await listTables(client));
  const presentTables = NEW_TABLES.filter((t) => tables.has(t)).sort();
  const presentColumns = [];
  for (const [table, columns] of Object.entries(NEW_COLUMNS)) {
    if (!tables.has(table)) continue;
    const existing = new Set(await listColumns(client, table));
    for (const column of columns) if (existing.has(column)) presentColumns.push(`${table}.${column}`);
  }
  const { rows } = await client.query(
    "SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = ANY($1) ORDER BY 1",
    [NEW_FUNCTIONS]
  );
  const { rows: triggers } = await client.query(
    "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'trg_mc_sync_%' ORDER BY 1"
  );
  return {
    tables: presentTables,
    columns: presentColumns,
    functions: rows.map((r) => r.proname),
    triggers: triggers.map((r) => r.tgname),
  };
}

// ── capture ────────────────────────────────────────────────────────────
async function capture(args) {
  const snapshot = await withReadOnly(args.url, async (client) => {
    const [{ server_version: version }] = (await client.query("SHOW server_version")).rows;
    const tables = await listTables(client);
    const perTable = {};
    for (const table of tables) {
      const columns = await listColumns(client, table);
      perTable[table] = { columns, ...(await tableChecksum(client, table, columns)) };
    }
    const sizes = Object.fromEntries(
      (
        await client.query(
          "SELECT c.relname AS t, pg_total_relation_size(c.oid)::text AS bytes FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'"
        )
      ).rows.map((r) => [r.t, Number(r.bytes)])
    );
    const migrations = tables.includes("schema_migrations")
      ? (await client.query("SELECT version FROM schema_migrations ORDER BY 1")).rows.map((r) => r.version)
      : [];
    // 0001 이 이미 적용된 DB(0002 를 적용하기 전 기준값 기록)는 0001 사전 점검 대신 0002 사전 점검만 한다.
    const precheckVersion = migrations.includes("0001") ? (migrations.includes("0002") ? null : "0002") : "0001";
    await client.query("SAVEPOINT precheck");
    let precheck = { ok: true, message: "", version: precheckVersion };
    if (precheckVersion) {
      try {
        await client.query(precheckSql(precheckVersion === "0001" ? UP_SQL_PATH : UP_0002_SQL_PATH));
      } catch (error) {
        precheck = { ok: false, message: error.message, version: precheckVersion };
        await client.query("ROLLBACK TO SAVEPOINT precheck");
      }
    }
    const objects = await migrationObjects(client);
    const aggregates = precheck.ok ? await runAggregates(client, "legacy") : {};
    return { capturedAt: new Date().toISOString(), serverVersion: version, tables: perTable, sizes, precheck, aggregates, objects, migrations };
  });

  console.log(`기준값 기록 (Postgres ${snapshot.serverVersion}, 테이블 ${Object.keys(snapshot.tables).length}개)`);
  for (const [table, info] of Object.entries(snapshot.tables)) {
    console.log(`  ${table.padEnd(34)} 행 ${String(info.rows).padStart(6)}  컬럼 ${String(info.columns.length).padStart(2)}  ${info.checksum}`);
  }
  console.log("잠금·재작성 대상 표 (마이그레이션이 ALTER·UPDATE·FK 검증으로 훑는다 — 잠금 시간은 행 수·크기에 비례)");
  for (const table of LOCKED_TABLES) {
    const info = snapshot.tables[table];
    if (!info) console.log(`  ${table.padEnd(34)} 없음`);
    else console.log(`  ${table.padEnd(34)} 행 ${String(info.rows).padStart(8)}  크기 ${(snapshot.sizes[table] / 1024).toFixed(0).padStart(8)} KiB`);
  }
  console.log("사전 점검");
  const pv = snapshot.precheck.version;
  if (pv !== "0001") {
    // 0001 은 이미 적용됨 — 0001 출발 스키마 점검(새 객체가 아직 없는지, API 나열 컬럼)은 해당 없음
    ok(`0001 은 이미 적용됨(schema_migrations) — 0001 사전 점검은 건너뛴다`);
    if (pv === null) ok("0002 도 이미 적용됨 — 사전 점검 없음");
    else if (snapshot.precheck.ok) ok("0002 사전 검사 통과(dividends 표·holding_id·date 컬럼, 새 컬럼 타입)");
    else fail(`0002 사전 검사 실패 — 이 DB 에 0002 up 을 돌리면 아무것도 바꾸지 않고 멈춘다: ${snapshot.precheck.message}`);
    const [{ n: sameDay }] = await withReadOnly(args.url, async (client) =>
      (await client.query("SELECT COUNT(*)::int AS n FROM (SELECT 1 FROM dividends GROUP BY holding_id, date HAVING COUNT(*) > 1) d")).rows
    );
    if (pv === "0002") ok(`같은 종목·같은 날 배당 여러 건: ${sameDay}곳(0002 전이면 0 이어야 한다)`);
    if (args.out) {
      writeFileSync(args.out, JSON.stringify(snapshot, null, 2));
      console.log(`저장: ${args.out}`);
    }
    return;
  }
  if (snapshot.precheck.ok) ok("0001 사전 검사 통과(지원하는 출발 스키마)");
  else fail(`0001 사전 검사 실패 — 이 DB 에 up 을 돌리면 아무것도 바꾸지 않고 멈춘다: ${snapshot.precheck.message}`);
  for (const table of RUNTIME_TABLES) {
    if (!snapshot.tables[table]) warn(`런타임 표 ${table} 없음 (${table === "portfolio_value_snapshots" ? "마이그레이션이 만든다" : "마이그레이션과 무관 — 런타임이 만든다"})`);
  }
  const o = snapshot.objects;
  if (o.tables.length || o.columns.length || o.functions.length) {
    warn(`마이그레이션이 만들 객체가 이미 있음: ${JSON.stringify(o)}`);
  } else ok("마이그레이션이 만들 표·컬럼·함수가 아직 없다");
  if (!snapshot.tables.portfolio_value_snapshots) warn("portfolio_value_snapshots 표가 없다(마이그레이션이 만든다)");
  for (const [table, expected] of Object.entries(API_LISTED_COLUMNS)) {
    const actual = snapshot.tables[table]?.columns ?? [];
    const extra = actual.filter((c) => !expected.includes(c));
    const missing = expected.filter((c) => !actual.includes(c));
    if (extra.length || missing.length) {
      warn(`${table} 컬럼이 API 나열 목록과 다르다(추가 ${JSON.stringify(extra)}, 없음 ${JSON.stringify(missing)}) — GET 응답이 달라질 수 있다`);
    } else ok(`${table} 옛 컬럼 = API 가 나열하는 컬럼`);
  }
  if (args.out) {
    writeFileSync(args.out, JSON.stringify(snapshot, null, 2));
    console.log(`저장: ${args.out}`);
  }
}

// ── check ──────────────────────────────────────────────────────────────
async function check(args) {
  if (!args.before) throw new Error("--before 가 필요합니다.");
  if (!["applied", "reverted"].includes(args.expect)) throw new Error("--expect applied|reverted");
  const before = JSON.parse(readFileSync(args.before, "utf8"));

  await withReadOnly(args.url, async (client) => {
    console.log(`비교 (기대 상태: ${args.expect === "applied" ? "마이그레이션 적용" : "되돌림"})`);
    const tables = await listTables(client);

    // 1) 행 수·옛 컬럼 체크섬
    let checksumFailures = 0;
    for (const [table, info] of Object.entries(before.tables)) {
      if (table === "schema_migrations") continue;
      if (!tables.includes(table)) {
        fail(`${table} 표가 사라졌다`);
        checksumFailures++;
        continue;
      }
      const now = await tableChecksum(client, table, info.columns);
      if (now.rows !== info.rows || now.checksum !== info.checksum) {
        checksumFailures++;
        fail(`${table}: 행 ${info.rows}→${now.rows}, 체크섬 ${info.checksum}→${now.checksum}`);
      }
    }
    if (checksumFailures === 0) {
      ok(`모든 기존 테이블(${Object.keys(before.tables).filter((t) => t !== "schema_migrations").length}개)의 행 수와 옛 컬럼 전체 체크섬이 같다`);
    }

    // 2) 옛 컬럼 집계
    const names = Object.keys(before.aggregates);
    const legacyNow = await runAggregates(client, "legacy", names);
    expectEqual("계좌·자녀별 집계(옛 컬럼)가 마이그레이션 전과 같다", normAgg(legacyNow), normAgg(before.aggregates));

    const objects = await migrationObjects(client);
    if (args.expect === "reverted") {
      const leftovers = [...objects.tables, ...objects.columns, ...objects.functions, ...objects.triggers];
      expectEqual("마이그레이션이 더한 표·컬럼·함수·트리거가 남아 있지 않다", leftovers, []);
      const extraTables = tables.filter((t) => !(t in before.tables) && t !== "schema_migrations");
      expectEqual("마이그레이션 전에 없던 표가 없다", extraTables, []);
      if (tables.includes("schema_migrations")) {
        const { rows } = await client.query("SELECT version FROM schema_migrations WHERE version = '0001'");
        expectEqual("schema_migrations 에 0001 기록이 없다", rows.length, 0);
      }
      return;
    }

    // applied
    expectEqual("새 표가 모두 있다", objects.tables, [...NEW_TABLES].sort());
    expectEqual("동기화 트리거 8개가 있다", objects.triggers.length, 8);
    const missingColumns = Object.entries(NEW_COLUMNS).flatMap(([t, cols]) =>
      cols.filter((c) => !objects.columns.includes(`${t}.${c}`)).map((c) => `${t}.${c}`)
    );
    expectEqual("새 컬럼이 모두 있다", missingColumns, []);

    // 3) 새 컬럼 = 옛 값
    for (const [table, pairs] of Object.entries(PAIRS)) {
      const cond = pairs.map(([o, n]) => `${quoteIdent(n)} IS DISTINCT FROM ${quoteIdent(o)}::numeric`).join(" OR ");
      const { rows } = await client.query(`SELECT COUNT(*)::int AS n, (SELECT COUNT(*)::int FROM ${quoteIdent(table)}) AS total FROM ${quoteIdent(table)} WHERE ${cond}`);
      if (rows[0].n === 0) ok(`${table}: 새 컬럼 ${pairs.map(([, n]) => n).join(", ")} = 옛 값 (${rows[0].total}행)`);
      else fail(`${table}: 새 컬럼이 옛 값과 다른 행 ${rows[0].n}개`);
    }
    // 집계(새 컬럼) = 집계(옛 컬럼, 마이그레이션 전)
    const nextNow = await runAggregates(client, "next", names);
    for (const agg of AGGREGATES.filter((a) => names.includes(a.name))) {
      expectEqual(`집계 "${agg.name}" 새 컬럼 = 옛 컬럼`, normAgg(nextNow)[agg.name], normAgg(before.aggregates)[agg.name]);
    }

    // 4) 지어낸 값이 없는지
    for (const [table, columns] of Object.entries(MUST_BE_NULL)) {
      const cond = columns.map((c) => `${quoteIdent(c)} IS NOT NULL`).join(" OR ");
      const { rows } = await client.query(`SELECT COUNT(*)::int AS n FROM ${quoteIdent(table)} WHERE ${cond}`);
      if (rows[0].n === 0) ok(`${table}: ${columns.join(", ")} 모두 NULL(지어낸 값 없음)`);
      else fail(`${table}: NULL 이어야 할 컬럼에 값이 있는 행 ${rows[0].n}개`);
    }
    for (const [label, query] of PR2_SELL_CHECKS) {
      const [{ n }] = (await client.query(query)).rows;
      expectEqual(label, n, 0);
    }
    const [{ legacy }] = (await client.query("SELECT mc_legacy_currency_code() AS legacy")).rows;
    for (const table of Object.keys(OTHER_NEW_COLUMNS)) {
      const { rows } = await client.query(`SELECT COUNT(*)::int AS n FROM ${quoteIdent(table)} WHERE currency_code IS DISTINCT FROM $1`, [legacy]);
      if (rows[0].n === 0) ok(`${table}: 모든 행의 currency_code = ${legacy}`);
      else fail(`${table}: currency_code 가 ${legacy} 가 아닌 행 ${rows[0].n}개`);
    }
    const [{ n: basis }] = (await client.query("SELECT COUNT(*)::int AS n FROM dividends WHERE amount_basis <> 'unknown'")).rows;
    expectEqual("dividends.amount_basis 는 모두 unknown", basis, 0);
    const [{ n: fxMissing }] = (await client.query("SELECT COUNT(*)::int AS n FROM portfolio_value_snapshots WHERE fx_missing")).rows;
    expectEqual("portfolio_value_snapshots.fx_missing 은 모두 false", fxMissing, 0);
    for (const table of NEW_TABLES.filter((t) => t !== "currencies")) {
      const [{ n }] = (await client.query(`SELECT COUNT(*)::int AS n FROM ${quoteIdent(table)}`)).rows;
      expectEqual(`${table} 는 비어 있다(자동 생성 없음)`, n, 0);
    }
    const { rows: currencies } = await client.query("SELECT code, minor_unit FROM currencies ORDER BY code");
    expectEqual("currencies 시드", currencies, [{ code: "KRW", minor_unit: 0 }, { code: "USD", minor_unit: 2 }]);
    const { rows: applied } = await client.query("SELECT version FROM schema_migrations ORDER BY 1").catch(() => ({ rows: [] }));
    if (applied.some((r) => r.version === "0001")) ok("schema_migrations 에 0001 기록이 있다");
    else warn("schema_migrations 에 0001 기록이 없다(마이그레이션 도구 없이 적용했나?)");
    if (applied.some((r) => r.version === "0002")) {
      const [row] = (
        await client.query(`
          SELECT (SELECT COUNT(*)::int FROM pg_constraint WHERE conrelid = 'dividends'::regclass AND contype = 'u') AS uniques,
                 (SELECT COUNT(*)::int FROM information_schema.columns WHERE table_name = 'dividends' AND column_name IN ('source', 'source_key')) AS cols,
                 (SELECT COUNT(*)::int FROM pg_indexes WHERE tablename = 'dividends' AND indexname IN ('idx_dividends_source_key', 'idx_dividends_holding_date')) AS idx,
                 (SELECT COUNT(*)::int FROM dividends WHERE source_key IS NOT NULL AND source IS NULL) AS orphan_keys
        `)
      ).rows;
      expectEqual("0002: dividends UNIQUE (holding_id, date) 없음·source/source_key 컬럼·인덱스 있음·출처 없는 키 없음", row, { uniques: 0, cols: 2, idx: 2, orphan_keys: 0 });
      if (before.migrations && !before.migrations.includes("0002")) {
        const [{ n }] = (await client.query("SELECT COUNT(*)::int AS n FROM dividends WHERE source IS NOT NULL OR source_key IS NOT NULL")).rows;
        if (n === 0) ok("0002: 기존 배당 행의 source·source_key 는 모두 NULL(지어낸 출처 없음)");
        else warn(`0002: 출처가 있는 배당 ${n}행 — 0002 뒤에 새 코드가 저장한 행이면 정상(기준값 뒤 쓰기)`);
      }
    }
  });
}

// ── trigger-test (localhost 전용, ROLLBACK) ─────────────────────────────
async function triggerTest(args) {
  const host = new URL(args.url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
    throw new Error("trigger-test 는 DB 에 쓰므로 localhost 에서만 실행한다.");
  }
  const client = new pg.Client({ connectionString: args.url });
  await client.connect();
  const q = async (text, values = []) => (await client.query(text, values)).rows;
  const one = async (text, values = []) => (await q(text, values))[0];
  try {
    await client.query("BEGIN");
    console.log("트리거 (옛 방식 INSERT/UPDATE — 실제 라우트의 SQL 모양, 끝나면 ROLLBACK)");
    const user = "a0000000-0000-4000-8000-000000000001";
    const account = "b0000000-0000-4000-8000-000000000011";
    const holding = "c0000000-0000-4000-8000-000000000101";

    // holdings INSERT (POST /api/holdings) + cost_basis upsert + purchase
    const [{ id: h }] = await q(
      `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, current_price, shares, target_pct)
       VALUES ($1, $2, 'QQQM', 'Invesco(원화 입력)', '해외주식', '해외ETF', 300000, 4, 5) RETURNING id`,
      [user, account]
    );
    await q(
      `INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares) VALUES ($1, $2, $3, 1200000, 4)
       ON CONFLICT (user_id, holding_id) DO UPDATE SET total_cost = EXCLUDED.total_cost, total_shares = EXCLUDED.total_shares`,
      [user, account, h]
    );
    const [{ id: record }] = await q(
      "INSERT INTO purchase_records (user_id, account_id, date, total_spent, total_value_after) VALUES ($1, $2, '2026-12-01', 1200000, 0) RETURNING id",
      [user, account]
    );
    await q(
      "INSERT INTO purchase_items (record_id, holding_id, code, name, quantity, price_at_purchase, cost) VALUES ($1, $2, 'QQQM', 'q', 4, 300000, 1200000)",
      [record, h]
    );
    await q("UPDATE purchase_records SET total_spent = total_spent + 1 WHERE id = $1", [record]);
    // 즉시 매수/매도 (POST /api/trades)
    await q("UPDATE holdings SET shares = shares + 2 WHERE id = $1", [holding]);
    await q("UPDATE cost_basis SET total_cost = total_cost + 82500, total_shares = total_shares + 2 WHERE holding_id = $1", [holding]);
    await q(
      "INSERT INTO sell_items (user_id, account_id, holding_id, code, name, quantity, price, date) VALUES ($1, $2, $3, '069500', 'KODEX 200', 3, 41000, '2026-12-02')",
      [user, account, holding]
    );
    await q("UPDATE holdings SET shares = shares - 3 WHERE id = $1", [holding]);
    await q(
      "UPDATE cost_basis SET total_cost = ROUND(total_cost - (total_cost::numeric / total_shares) * 3), total_shares = total_shares - 3 WHERE holding_id = $1",
      [holding]
    );
    // 현재가 갱신 (PATCH /api/holdings)
    await q("UPDATE holdings SET current_price = 41999 WHERE id = $1", [holding]);
    // 배당 upsert (POST /api/dividends)
    for (const amount of [7000, 7100]) {
      await q(
        `INSERT INTO dividends (user_id, account_id, holding_id, amount, date) VALUES ($1, $2, $3, $4, '2026-12-03')
         ON CONFLICT (holding_id, date) DO UPDATE SET amount = EXCLUDED.amount`,
        [user, account, holding, amount]
      );
    }
    // 스냅샷 upsert (getPortfolioReturnSummary)
    for (const [value, cost] of [[5800000, 5260351], [5811111, 5260352]]) {
      await q(
        `INSERT INTO portfolio_value_snapshots (user_id, account_id, snapshot_date, total_value, total_cost) VALUES ($1, $2, '2026-12-03', $3, $4)
         ON CONFLICT (user_id, account_id, snapshot_date) DO UPDATE SET total_value = EXCLUDED.total_value, total_cost = EXCLUDED.total_cost, updated_at = NOW()`,
        [user, account, value, cost]
      );
    }
    // 자녀 보유 수정 (PATCH /api/children/[id]/holdings/[hid])
    await q("UPDATE child_holdings SET shares = 401, avg_price = 35001, current_price = 42000 WHERE id = '96000000-0000-4000-8000-000000000001'");
    await q(
      "INSERT INTO child_holdings (child_id, user_id, code, name, shares, avg_price, current_price) VALUES ('94000000-0000-4000-8000-000000000002', $1, 'SPY', 's', 1, 700000, 710000)",
      [user]
    );

    for (const [table, pairs] of Object.entries(PAIRS)) {
      const cond = pairs.map(([o, n]) => `${quoteIdent(n)} IS DISTINCT FROM ${quoteIdent(o)}::numeric`).join(" OR ");
      const [{ n }] = await q(`SELECT COUNT(*)::int AS n FROM ${quoteIdent(table)} WHERE ${cond}`);
      expectEqual(`옛 방식 쓰기 뒤 ${table} 새 컬럼 = 옛 컬럼`, n, 0);
    }
    const div = await one("SELECT amount_dec::text, amount_basis, gross_amount, net_amount FROM dividends WHERE holding_id = $1 AND date = '2026-12-03'", [holding]);
    expectEqual("배당 같은 날 덮어쓰기: amount_dec 7100, 세전·세후 NULL, basis unknown", div, {
      amount_dec: "7100.0000",
      amount_basis: "unknown",
      gross_amount: null,
      net_amount: null,
    });

    // 새 코드처럼 새 컬럼을 함께 쓰면 덮어쓰지 않는다
    await q("UPDATE holdings SET shares = 999, shares_dec = 998.5 WHERE id = $1", [holding]);
    expectEqual("새 컬럼을 함께 지정한 UPDATE 는 새 값을 유지", (await one("SELECT shares_dec::text AS v FROM holdings WHERE id = $1", [holding])).v, "998.50000000");
    // 다른 통화 행은 트리거가 건드리지 않는다
    const [{ id: usd }] = await q(
      `INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, current_price, shares, currency_code, shares_dec, current_price_dec)
       VALUES ($1, $2, 'MSFT', 'Microsoft', '해외주식', '해외주식', 0, 0, 'USD', 0.5, 420.25) RETURNING id`,
      [user, account]
    );
    await q("UPDATE holdings SET shares = 7, current_price = 600000 WHERE id = $1", [usd]);
    expectEqual(
      "USD 행은 옛 컬럼이 바뀌어도 새 컬럼 유지",
      await one("SELECT shares_dec::text, current_price_dec::text FROM holdings WHERE id = $1", [usd]),
      { shares_dec: "0.50000000", current_price_dec: "420.250000" }
    );
    // updated_at 트리거는 그대로 동작한다
    const ts = await one("SELECT updated_at > '2026-11-30T01:02:03Z'::timestamptz AS moved FROM holdings WHERE id = $1", [holding]);
    expectEqual("기존 updated_at 트리거도 계속 동작", ts.moved, true);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === "capture") await capture(args);
  else if (args.command === "check") await check(args);
  else await triggerTest(args);
  console.log(`결과: OK ${results.ok}, WARN ${results.warn}, FAIL ${results.fail}`);
  if (results.fail > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message ?? error);
  process.exit(1);
});
