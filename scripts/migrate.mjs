#!/usr/bin/env node
// DB 마이그레이션 실행기 — scripts/migrations/NNNN_<이름>.up.sql / .down.sql 를 적용하고
// schema_migrations 표에 이력을 남긴다.
//
//   node scripts/migrate.mjs status --database-url <URL>              # 적용 여부 목록(읽기 전용)
//   node scripts/migrate.mjs up     --database-url <URL> --dry-run    # 적용할 목록만 보여 준다(읽기 전용)
//   node scripts/migrate.mjs up     --database-url <URL> [--to 0001] [--yes] [--lock-timeout 3s]
//   node scripts/migrate.mjs down   0001 --database-url <URL> [--dry-run] [--yes] [--lock-timeout 3s]
//                                   [--force-discard-new-data]
//
// URL 대신 --database-url-env <환경변수 이름> 으로 넘길 수 있다(셸 기록에 비밀번호를 남기지 않으려면).
// DATABASE_URL 을 저절로 읽지 않는다 — 대상 DB 는 항상 명시해야 한다.
//
// 동작
// - 파일 하나 = 트랜잭션 하나. 파일 실행과 schema_migrations 기록이 함께 커밋되거나 함께 되돌아간다.
// - 동시에 두 번 돌지 않도록 트랜잭션 advisory lock 을 잡고, 잠금을 잡은 "뒤에" 이력·최신 버전·체크섬을 다시 읽어
//   판단한다(잠금 전에 읽은 목록은 화면 표시용일 뿐이다). 다른 실행이 잠금을 쥐고 있으면 기다리지 않고 멈춘다.
// - 이미 적용된 버전은 건너뛴다. 적용된 up 파일 내용이 바뀌었으면(체크섬 불일치) 아무것도 하지 않고 멈춘다.
// - 적용할 때 up 과 down 파일의 체크섬을 함께 기록한다. down 은 가장 마지막에 적용된 버전만, 기록된 down 체크섬과
//   지금 파일이 같을 때만 실행한다. 이미 적용된 버전의 down 파일을 일부러 고친 경우(안전 검사 강화 등)는
//   SUPERSEDED_DOWN_CHECKSUMS 에 "기록된 옛 체크섬 → 지금 파일 체크섬"을 고정해 두었을 때만 받는다(up·status 는 up 체크섬만 본다).
// - 트랜잭션에 lock_timeout(기본 3s)을 건다. ALTER TABLE 이 운영 요청이 쥔 잠금을 오래 기다리면, 그 뒤에 줄 선
//   다른 요청까지 막히기 때문이다. 시간 안에 잠금을 못 잡으면 전부 되돌리고(아무것도 바뀌지 않음) 종료 코드 3 으로 끝난다.
// - down 파일이 "새 컬럼·새 표에만 있는 정보"가 있으면 스스로 멈추게 짜여 있다. --force-discard-new-data 를 줄 때만
//   그 정보를 버리고 되돌린다(트랜잭션 안에서 mc.allow_data_loss = on).
// - localhost 가 아닌 DB 에 쓰려면 --yes 가 필요하다(실수로 운영 DB 에 적용하는 것을 막는다).
// - 런타임(ensure*Schema)은 이 스크립트를 부르지 않는다. 사람이 직접 실행한다.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");
const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.(up|down)\.sql$/;
const LOCK_KEY = 728_391_001; // advisory lock 키(임의 상수)
const DEFAULT_LOCK_TIMEOUT = "3s";
const EXIT_LOCK_TIMEOUT = 3;

function usage(message) {
  if (message) console.error(`오류: ${message}\n`);
  console.error(
    [
      "사용법:",
      "  node scripts/migrate.mjs status --database-url <URL>",
      "  node scripts/migrate.mjs up   --database-url <URL> [--dry-run] [--to NNNN] [--yes] [--lock-timeout 3s]",
      "  node scripts/migrate.mjs down NNNN --database-url <URL> [--dry-run] [--yes] [--lock-timeout 3s] [--force-discard-new-data]",
      "  (--database-url 대신 --database-url-env <환경변수 이름>)",
    ].join("\n")
  );
  process.exit(2);
}

function parseArgs(argv) {
  const args = {
    command: null,
    version: null,
    url: null,
    dryRun: false,
    yes: false,
    to: null,
    lockTimeout: DEFAULT_LOCK_TIMEOUT,
    forceDiscard: false,
  };
  const rest = [...argv];
  while (rest.length) {
    const arg = rest.shift();
    if (arg === "--database-url") args.url = rest.shift() ?? usage("--database-url 값이 없습니다.");
    else if (arg === "--database-url-env") {
      const name = rest.shift() ?? usage("--database-url-env 값이 없습니다.");
      args.url = process.env[name] ?? usage(`환경변수 ${name} 이(가) 비어 있습니다.`);
    } else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--yes") args.yes = true;
    else if (arg === "--force-discard-new-data") args.forceDiscard = true;
    else if (arg === "--to") args.to = rest.shift() ?? usage("--to 값이 없습니다.");
    else if (arg === "--lock-timeout") args.lockTimeout = rest.shift() ?? usage("--lock-timeout 값이 없습니다.");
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
  if (!validLockTimeout(args.lockTimeout)) usage("--lock-timeout 은 1ms~600s 사이, 예: 500ms, 3s");
  if (args.forceDiscard && args.command !== "down") usage("--force-discard-new-data 는 down 에만 쓴다.");
  return args;
}

/** 1ms ~ 10분. 0(무제한)은 받지 않는다 — 운영 요청을 무한정 막을 수 있다. */
function validLockTimeout(value) {
  const lock = /^(\d+)(ms|s)$/.exec(value);
  const lockMs = lock ? Number(lock[1]) * (lock[2] === "s" ? 1000 : 1) : NaN;
  return lockMs >= 1 && lockMs <= 600_000;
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

// 이력 표는 늘 public.schema_migrations 다. search_path 앞쪽에 다른 스키마가 있는 연결에서도 이력을 다른 스키마에 만들거나
// 읽지 않게, 이력 표를 만들고·읽고·쓰는 모든 문장을 public 으로 한정한다(마이그레이션 파일도 대상 표를 public 으로 한정한다).
async function readApplied(client) {
  const [{ exists }] = (await client.query("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS exists")).rows;
  if (!exists) return new Map();
  const { rows: cols } = await client.query(
    "SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'schema_migrations' AND column_name = 'down_checksum'"
  );
  const { rows } = await client.query(
    `SELECT version, name, checksum, ${cols.length ? "down_checksum" : "NULL::text AS down_checksum"}, applied_at::text AS applied_at
     FROM public.schema_migrations ORDER BY version`
  );
  return new Map(rows.map((row) => [row.version, row]));
}

const ENSURE_HISTORY_TABLE = `
  CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version TEXT PRIMARY KEY CHECK (version ~ '^[0-9]{4}$'),
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    down_checksum TEXT,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  ALTER TABLE public.schema_migrations ADD COLUMN IF NOT EXISTS down_checksum TEXT;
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

function checksumProblems(migrations, applied) {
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

export class Stop extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** 트랜잭션을 열고 lock_timeout 을 건 뒤 advisory lock 을 기다리지 않고 잡는다. */
async function beginLocked(client, args) {
  await client.query("BEGIN");
  await client.query(`SET LOCAL lock_timeout = '${args.lockTimeout}'`);
  const { rows } = await client.query("SELECT pg_try_advisory_xact_lock($1) AS locked", [LOCK_KEY]);
  if (!rows[0].locked) throw new Stop("다른 마이그레이션 실행이 잠금을 쥐고 있습니다. 끝난 뒤 다시 실행하세요.", EXIT_LOCK_TIMEOUT);
}

function explain(error, args) {
  if (error instanceof Stop) return error;
  if (error?.code === "55P03") {
    // LOCK … NOWAIT(0007): 다른 연결이 대상 표를 쓰고 있어 기다리지 않고 바로 멈춘 경우
    if (/could not obtain lock/i.test(error.message ?? "")) {
      return new Stop(
        `다른 연결이 대상 표를 쓰고 있어 잠금을 기다리지 않고 바로 전부 되돌렸습니다(아무것도 바뀌지 않음). ` +
          `잠시 뒤 다시 실행하세요. (${error.message})`,
        EXIT_LOCK_TIMEOUT
      );
    }
    return new Stop(
      `잠금을 ${args.lockTimeout} 안에 얻지 못해 전부 되돌렸습니다(아무것도 바뀌지 않음). ` +
        `사용량이 적을 때 다시 실행하거나 --lock-timeout 을 조금 늘리세요. (${error.message})`,
      EXIT_LOCK_TIMEOUT
    );
  }
  return new Stop(error?.message ?? String(error));
}

async function runUp(client, args, migrations, log = console.log) {
  const preview = await readApplied(client);
  const pendingPreview = migrations.filter((m) => !preview.has(m.version) && (args.to === null || m.version <= args.to));
  for (const m of migrations.filter((x) => preview.has(x.version))) log(`건너뜀(이미 적용): ${m.version} ${m.name}`);
  const previewProblems = checksumProblems(migrations, preview);
  if (previewProblems.length) throw new Stop(previewProblems.map((p) => `중단: ${p}`).join("\n"));
  if (pendingPreview.length === 0) {
    log("적용할 마이그레이션이 없습니다.");
    return;
  }
  log(`적용할 목록${args.dryRun ? " (dry-run — 실행하지 않음)" : ""}:`);
  for (const m of pendingPreview) log(`  ${m.version} ${m.name}  (${m.up.file}, sha256 ${m.up.checksum.slice(0, 12)})`);
  if (args.dryRun) return;

  for (const m of pendingPreview) {
    const started = Date.now();
    try {
      await beginLocked(client, args);
      await client.query(ENSURE_HISTORY_TABLE);
      // 잠금을 잡은 뒤의 이력으로 다시 판단한다.
      const applied = await readApplied(client);
      const problems = checksumProblems(migrations, applied);
      if (problems.length) throw new Stop(problems.map((p) => `중단: ${p}`).join("\n"));
      if (applied.has(m.version)) {
        await client.query("ROLLBACK");
        log(`건너뜀(다른 실행이 먼저 적용): ${m.version}`);
        continue;
      }
      const newer = [...applied.keys()].filter((v) => v > m.version);
      if (newer.length) throw new Stop(`중단: 더 나중 버전(${newer.join(", ")})이 이미 적용되어 ${m.version} 을 끼워 넣을 수 없습니다.`);
      await client.query(m.up.sql);
      await client.query("INSERT INTO public.schema_migrations (version, name, checksum, down_checksum) VALUES ($1, $2, $3, $4)", [
        m.version,
        m.name,
        m.up.checksum,
        m.down.checksum,
      ]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      const stop = explain(error, args);
      stop.message = `실패(되돌림): ${m.version} ${m.name}: ${stop.message}`;
      throw stop;
    }
    log(`적용함: ${m.version} ${m.name} (${Date.now() - started}ms)`);
  }
}

/**
 * 이미 운영에 적용된 버전의 down 파일을 일부러 고친 기록. 적용 당시 기록된 down 체크섬이 from 중 하나이고 지금 파일이
 * 정확히 to 일 때만 down 을 허용한다(그 뒤 또 고치면 to 가 달라 다시 거절된다 — 고친 사람이 이 표를 함께 고친다).
 *   0001: 안전 검사 전에 대상 표 쓰기 잠금(LOCK TABLE … SHARE ROW EXCLUSIVE)을 더함 — 검사와 DROP 사이 동시 쓰기로
 *         정보가 사라지는 것을 막는다. from 은 git 이력의 0001 down 파일 체크섬(c539989, 8794a9a = 운영 적용본).
 */
export const SUPERSEDED_DOWN_CHECKSUMS = Object.freeze({
  "0001": Object.freeze({
    from: Object.freeze([
      "4bea069c655e7c7e7716db0c4e89a7d9160cc4276f1d20e2431951d1330c9666",
      "53e28a5337a4d9994576e8229df7cdf87a05c21167547adc219e5902397cc200",
    ]),
    to: "e649235800f59b909e06df1677bbcdb2812732f6e59a7655ace540ec6b0e62c6",
  }),
});

export function downProblems(m, applied) {
  if (!applied.has(m.version)) return { skip: true };
  const latest = [...applied.keys()].sort().at(-1);
  if (latest !== m.version) return { error: `가장 마지막에 적용된 버전(${latest})부터 되돌려야 합니다.` };
  const row = applied.get(m.version);
  if (row.checksum !== m.up.checksum) return { error: `${m.version} 의 up 파일이 적용 당시와 다릅니다.` };
  if (!row.down_checksum) return { error: `${m.version} 적용 기록에 down 체크섬이 없습니다(이 도구의 옛 버전으로 적용). down 파일을 직접 검토하세요.` };
  if (row.down_checksum !== m.down.checksum) {
    const superseded = SUPERSEDED_DOWN_CHECKSUMS[m.version];
    if (superseded && superseded.from.includes(row.down_checksum) && superseded.to === m.down.checksum) {
      return { notice: `${m.version} 의 down 파일은 적용 뒤 일부러 고친 판입니다(기록 ${row.down_checksum.slice(0, 12)} → 지금 ${m.down.checksum.slice(0, 12)}, SUPERSEDED_DOWN_CHECKSUMS).` };
    }
    return { error: `${m.version} 의 down 파일이 적용 당시와 다릅니다(기록 ${row.down_checksum.slice(0, 12)}, 지금 ${m.down.checksum.slice(0, 12)}).` };
  }
  return {};
}

async function runDown(client, args, migrations, log = console.log) {
  const m = migrations.find((item) => item.version === args.version);
  if (!m) throw new Stop(`버전 ${args.version} 파일이 없습니다.`, 2);
  const preview = downProblems(m, await readApplied(client));
  if (preview.skip) {
    log(`${m.version} 은 적용되어 있지 않습니다. 할 일이 없습니다.`);
    return;
  }
  if (preview.error) throw new Stop(`중단: ${preview.error}`);
  if (preview.notice) log(`알림: ${preview.notice}`);
  log(
    `되돌릴 버전${args.dryRun ? " (dry-run — 실행하지 않음)" : ""}: ${m.version} ${m.name} (${m.down.file}, sha256 ${m.down.checksum.slice(0, 12)})` +
      (args.forceDiscard ? " — 새 컬럼·새 표에만 있는 정보를 버림(--force-discard-new-data)" : "")
  );
  if (args.dryRun) return;
  try {
    await beginLocked(client, args);
    const now = downProblems(m, await readApplied(client));
    if (now.skip) {
      await client.query("ROLLBACK");
      log(`${m.version} 은 다른 실행이 이미 되돌렸습니다.`);
      return;
    }
    if (now.error) throw new Stop(`중단: ${now.error}`);
    if (args.forceDiscard) await client.query("SET LOCAL mc.allow_data_loss = 'on'");
    await client.query(m.down.sql);
    await client.query("DELETE FROM public.schema_migrations WHERE version = $1", [m.version]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    const stop = explain(error, args);
    stop.message = `실패(되돌림): ${m.version} down: ${stop.message}`;
    throw stop;
  }
  log(`되돌림: ${m.version} ${m.name}`);
}

/**
 * 프로그램에서 부르는 up — CLI 의 `up` 과 같은 동작이다(이력 기록·체크섬 검사·advisory lock·lock_timeout).
 * client 는 연결 하나(pg.Client 또는 pool.connect() 로 받은 것)여야 한다 — 파일마다 BEGIN/COMMIT 을 같은 연결에서 연다.
 * localhost 확인(--yes)은 CLI 에만 있다. 실패하면 Stop(exitCode 포함)을 던진다.
 */
export async function migrateUp(
  client,
  { to = null, dryRun = false, lockTimeout = DEFAULT_LOCK_TIMEOUT, migrations = loadMigrations(), log = console.log } = {}
) {
  if (to !== null && !/^\d{4}$/.test(to)) throw new Stop("to 는 NNNN 형식입니다.", 2);
  if (!validLockTimeout(lockTimeout)) throw new Stop("lockTimeout 은 1ms~600s 사이, 예: 500ms, 3s", 2);
  await runUp(client, { to, dryRun, lockTimeout }, migrations, log);
}

/** 프로그램에서 부르는 down — CLI 의 `down NNNN` 과 같은 동작이다. 조건은 migrateUp 과 같다. */
export async function migrateDown(
  client,
  version,
  { dryRun = false, lockTimeout = DEFAULT_LOCK_TIMEOUT, forceDiscard = false, migrations = loadMigrations(), log = console.log } = {}
) {
  if (!/^\d{4}$/.test(version ?? "")) throw new Stop("down 에는 되돌릴 버전(NNNN)이 필요합니다.", 2);
  if (!validLockTimeout(lockTimeout)) throw new Stop("lockTimeout 은 1ms~600s 사이, 예: 500ms, 3s", 2);
  await runDown(client, { version, dryRun, lockTimeout, forceDiscard }, migrations, log);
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
    if (args.command === "status") printStatus(migrations, await readApplied(client));
    else if (args.command === "up") await runUp(client, args, migrations);
    else await runDown(client, args, migrations);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    console.error(error.message);
    process.exitCode = error.exitCode;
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
