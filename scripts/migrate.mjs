#!/usr/bin/env node
// DB 마이그레이션 실행기 — scripts/migrations/NNNN_<이름>.up.sql / .down.sql 를 적용하고
// schema_migrations 표에 이력을 남긴다.
//
//   node scripts/migrate.mjs status --database-url <URL>              # 적용 여부 목록(읽기 전용)
//   node scripts/migrate.mjs up     --database-url <URL> --dry-run    # 적용할 목록만 보여 준다(읽기 전용)
//   node scripts/migrate.mjs up     --database-url <URL> [--to 0001] [--yes]
//   node scripts/migrate.mjs down   0001 --database-url <URL> [--dry-run] [--yes]
//
// URL 대신 --database-url-env <환경변수 이름> 으로 넘길 수 있다(셸 기록에 비밀번호를 남기지 않으려면).
// DATABASE_URL 을 저절로 읽지 않는다 — 대상 DB 는 항상 명시해야 한다.
//
// 동작
// - 파일 하나 = 트랜잭션 하나. 파일 실행과 schema_migrations 기록이 함께 커밋되거나 함께 되돌아간다.
// - 이미 적용된 버전은 건너뛴다. 적용된 파일 내용이 바뀌었으면(체크섬 불일치) 아무것도 하지 않고 멈춘다.
// - 동시에 두 번 돌지 않도록 트랜잭션 advisory lock 을 잡는다.
// - down 은 가장 마지막에 적용된 버전만 되돌린다.
// - localhost 가 아닌 DB 에 쓰려면 --yes 가 필요하다(실수로 운영 DB 에 적용하는 것을 막는다).
// - 런타임(ensure*Schema)은 이 스크립트를 부르지 않는다. 사람이 직접 실행한다.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");
const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.(up|down)\.sql$/;
const LOCK_KEY = 728_391_001; // pg_advisory_xact_lock 키(임의 상수)

function usage(message) {
  if (message) console.error(`오류: ${message}\n`);
  console.error(
    [
      "사용법:",
      "  node scripts/migrate.mjs status --database-url <URL>",
      "  node scripts/migrate.mjs up   --database-url <URL> [--dry-run] [--to NNNN] [--yes]",
      "  node scripts/migrate.mjs down NNNN --database-url <URL> [--dry-run] [--yes]",
      "  (--database-url 대신 --database-url-env <환경변수 이름>)",
    ].join("\n")
  );
  process.exit(2);
}

function parseArgs(argv) {
  const args = { command: null, version: null, url: null, dryRun: false, yes: false, to: null };
  const rest = [...argv];
  while (rest.length) {
    const arg = rest.shift();
    if (arg === "--database-url") args.url = rest.shift() ?? usage("--database-url 값이 없습니다.");
    else if (arg === "--database-url-env") {
      const name = rest.shift() ?? usage("--database-url-env 값이 없습니다.");
      args.url = process.env[name] ?? usage(`환경변수 ${name} 이(가) 비어 있습니다.`);
    } else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--yes") args.yes = true;
    else if (arg === "--to") args.to = rest.shift() ?? usage("--to 값이 없습니다.");
    else if (arg === "-h" || arg === "--help") usage();
    else if (arg.startsWith("--")) usage(`알 수 없는 옵션: ${arg}`);
    else if (!args.command) args.command = arg;
    else if (!args.version) args.version = arg;
    else usage(`인자가 너무 많습니다: ${arg}`);
  }
  if (!["status", "up", "down"].includes(args.command ?? "")) usage("명령은 status | up | down 중 하나입니다.");
  if (!args.url) usage("대상 DB 를 --database-url 로 명시해야 합니다.");
  if (args.command === "down" && !/^\d{4}$/.test(args.version ?? "")) usage("down 에는 되돌릴 버전(NNNN)이 필요합니다.");
  if (args.to !== null && !/^\d{4}$/.test(args.to)) usage("--to 는 NNNN 형식입니다.");
  return args;
}

export function loadMigrations(dir = MIGRATIONS_DIR) {
  const byVersion = new Map();
  for (const file of readdirSync(dir).sort()) {
    const match = FILE_PATTERN.exec(file);
    if (!match) continue;
    const [, version, name, direction] = match;
    const entry = byVersion.get(version) ?? { version, name, up: null, down: null };
    if (entry.name !== name) throw new Error(`버전 ${version} 의 up/down 이름이 다릅니다: ${entry.name} / ${name}`);
    const sql = readFileSync(join(dir, file), "utf8");
    entry[direction] = { file, sql, checksum: createHash("sha256").update(sql).digest("hex") };
    byVersion.set(version, entry);
  }
  const list = [...byVersion.values()].sort((a, b) => a.version.localeCompare(b.version));
  for (const m of list) {
    if (!m.up || !m.down) throw new Error(`버전 ${m.version} 에 up 과 down 이 모두 있어야 합니다.`);
  }
  return list;
}

function describeTarget(url) {
  const parsed = new URL(url);
  return { host: parsed.hostname, database: parsed.pathname.replace(/^\//, ""), user: decodeURIComponent(parsed.username) };
}

function isLocalHost(host) {
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

async function readApplied(client) {
  const [{ exists }] = (await client.query("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS exists")).rows;
  if (!exists) return new Map();
  const { rows } = await client.query(
    "SELECT version, name, checksum, applied_at::text AS applied_at FROM schema_migrations ORDER BY version"
  );
  return new Map(rows.map((row) => [row.version, row]));
}

const ENSURE_HISTORY_TABLE = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY CHECK (version ~ '^[0-9]{4}$'),
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
`;

function printStatus(migrations, applied) {
  console.log("버전  상태      이름");
  for (const m of migrations) {
    const row = applied.get(m.version);
    let state = "대기";
    if (row) state = row.checksum === m.up.checksum ? "적용됨" : "적용됨(파일 바뀜!)";
    console.log(`${m.version}  ${state.padEnd(8)}  ${m.name}${row ? `  (${row.applied_at})` : ""}`);
  }
  for (const [version, row] of applied) {
    if (!migrations.some((m) => m.version === version)) console.log(`${version}  적용됨(파일 없음!)  ${row.name}`);
  }
}

function checkChecksums(migrations, applied) {
  const problems = [];
  for (const m of migrations) {
    const row = applied.get(m.version);
    if (row && row.checksum !== m.up.checksum) problems.push(`${m.version} 이미 적용된 up 파일 내용이 바뀌었습니다.`);
  }
  for (const version of applied.keys()) {
    if (!migrations.some((m) => m.version === version)) problems.push(`${version} 은 적용되어 있지만 파일이 없습니다.`);
  }
  return problems;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const target = describeTarget(args.url);
  const migrations = loadMigrations();
  const writes = args.command !== "status" && !args.dryRun;

  console.log(`대상: ${target.user}@${target.host}/${target.database}`);
  if (writes && !isLocalHost(target.host) && !args.yes) {
    console.error("localhost 가 아닌 DB 에 쓰려면 --yes 를 붙이세요. 먼저 --dry-run 으로 목록을 확인하세요.");
    process.exit(2);
  }

  const client = new pg.Client({ connectionString: args.url });
  await client.connect();
  try {
    if (!writes) await client.query("SET default_transaction_read_only = on");
    const applied = await readApplied(client);

    if (args.command === "status") {
      printStatus(migrations, applied);
      return;
    }

    const problems = checkChecksums(migrations, applied);
    if (problems.length) {
      for (const p of problems) console.error(`중단: ${p}`);
      process.exitCode = 1;
      return;
    }

    if (args.command === "up") {
      const pending = migrations.filter((m) => !applied.has(m.version) && (args.to === null || m.version <= args.to));
      const skipped = migrations.filter((m) => applied.has(m.version));
      for (const m of skipped) console.log(`건너뜀(이미 적용): ${m.version} ${m.name}`);
      if (pending.length === 0) {
        console.log("적용할 마이그레이션이 없습니다.");
        return;
      }
      console.log(`적용할 목록${args.dryRun ? " (dry-run — 실행하지 않음)" : ""}:`);
      for (const m of pending) console.log(`  ${m.version} ${m.name}  (${m.up.file}, sha256 ${m.up.checksum.slice(0, 12)})`);
      if (args.dryRun) return;

      for (const m of pending) {
        const started = Date.now();
        await client.query("BEGIN");
        try {
          await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
          await client.query(ENSURE_HISTORY_TABLE);
          const { rowCount } = await client.query("SELECT 1 FROM schema_migrations WHERE version = $1", [m.version]);
          if (rowCount) {
            await client.query("ROLLBACK");
            console.log(`건너뜀(다른 실행이 먼저 적용): ${m.version}`);
            continue;
          }
          await client.query(m.up.sql);
          await client.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)", [
            m.version,
            m.name,
            m.up.checksum,
          ]);
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK").catch(() => {});
          console.error(`실패(되돌림): ${m.version} ${m.name}: ${error.message}`);
          process.exitCode = 1;
          return;
        }
        console.log(`적용함: ${m.version} ${m.name} (${Date.now() - started}ms)`);
      }
      return;
    }

    // down
    const m = migrations.find((item) => item.version === args.version);
    if (!m) usage(`버전 ${args.version} 파일이 없습니다.`);
    if (!applied.has(m.version)) {
      console.log(`${m.version} 은 적용되어 있지 않습니다. 할 일이 없습니다.`);
      return;
    }
    const latest = [...applied.keys()].sort().at(-1);
    if (latest !== m.version) {
      console.error(`중단: 가장 마지막에 적용된 버전(${latest})부터 되돌려야 합니다.`);
      process.exitCode = 1;
      return;
    }
    console.log(`되돌릴 버전${args.dryRun ? " (dry-run — 실행하지 않음)" : ""}: ${m.version} ${m.name} (${m.down.file})`);
    if (args.dryRun) return;
    await client.query("BEGIN");
    try {
      await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
      await client.query(m.down.sql);
      await client.query("DELETE FROM schema_migrations WHERE version = $1", [m.version]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.error(`실패(되돌림): ${m.version} down: ${error.message}`);
      process.exitCode = 1;
      return;
    }
    console.log(`되돌림: ${m.version} ${m.name}`);
  } finally {
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
