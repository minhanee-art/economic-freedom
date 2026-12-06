#!/usr/bin/env node
// neon-schema.sql 생성기 — `npm run schema:snapshot` (확인만: `npm run schema:snapshot -- --check`)
//
// 일회용 Docker postgres:17 에 새 DB 절차(B: scripts/schema/base.sql + scripts/migrate.mjs 실행기 up,
// scripts/schema/bootstrap.mjs)를 돌린 뒤 다음 세 블록을 이어 neon-schema.sql 을 만든다.
//   ⓐ pg_dump --schema-only --no-owner
//   ⓑ 기준 데이터: REFERENCE_TABLES 의 전체 행을 INSERT … ON CONFLICT DO NOTHING 으로
//      (pg_dump --schema-only 에는 행이 없고, 이력상 0001 이 "적용됨"이라 실행기도 다시 넣지 않는다)
//   ⓒ schema_migrations 이력 행(버전·이름·up/down 체크섬) — 이 파일로 만든 DB 도 다음 마이그레이션을 실행기로 받는다
//
// 결과는 결정적이다(같은 입력 → 같은 바이트): pg_dump 의 버전 주석·\restrict 키(실행마다 무작위)를 지우고,
// 기준 데이터는 기본 키 순서로, 실행 시각이 들어가는 컬럼(created_at)은 빼고 쓴다.
// 이 머신에는 psql·pg_dump 가 없어 둘 다 컨테이너 안에서 실행한다. 컨테이너는 끝나면 지운다.
//
//   --check        파일을 쓰지 않고 지금 파일과 같은지만 본다(다르면 종료 코드 1)
//   --out <경로>    다른 경로에 쓴다(기본: 저장소의 neon-schema.sql)
//   환경변수 SNAPSHOT_PG_IMAGE(기본 postgres:17)
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { bootstrapSchema } from "./bootstrap.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_OUT = join(ROOT, "neon-schema.sql");
const IMAGE = process.env.SNAPSHOT_PG_IMAGE || "postgres:17";
const DB_NAME = "snapshot";

/**
 * 기준 데이터 표(고정 목록). 앞으로 마이그레이션이 기준 데이터를 더하면 그 표를 여기에 더한다.
 *   orderBy  행 순서(결정성)
 *   omit     실행 시각처럼 만들 때마다 바뀌는 컬럼 — 빼고 쓰면 적용할 때 DEFAULT 가 채운다
 */
export const REFERENCE_TABLES = Object.freeze([
  Object.freeze({ table: "currencies", orderBy: "code", omit: Object.freeze(["created_at"]) }),
]);

const HEADER = `-- pension-manager 스키마 스냅샷 — 생성물이다. 손으로 고치지 말 것.
--
-- 빈 DB 전용. 이미 테이블이 있는 DB 에 다시 돌리지 않는다(두 번 실행 안전을 보장하지 않는다).
-- 운영 DB 는 scripts/migrate.mjs 로 마이그레이션을 적용한다(이력이 schema_migrations 에 남는다).
--
-- 만드는 법: npm run schema:snapshot  (scripts/schema/snapshot.mjs)
--   빈 DB 에 scripts/schema/base.sql + scripts/migrations/*.up.sql(실행기) 를 적용한 결과를
--   ⓐ pg_dump --schema-only --no-owner ⓑ 기준 데이터(INSERT … ON CONFLICT DO NOTHING) ⓒ schema_migrations 이력 행
--   순서로 이어 붙였다. 스키마를 바꾸려면 scripts/migrations/ 에 마이그레이션을 더하고 이 파일을 다시 만든다.
--   최신인지는 src/lib/schema-sync.test.ts(체크섬)와 schema-snapshot.db.test.ts(스키마 비교)가 검사한다.
`;

function sh(command, args, { input, allowFail = false } = {}) {
  const result = spawnSync(command, args, { input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFail) {
    throw new Error(`${command} ${args.join(" ")} 실패(${result.status}): ${result.stderr}`);
  }
  return result;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** pg_dump 출력에서 실행마다 바뀌는 줄과 옛 서버(16)가 모르는 설정을 지운다. */
export function normalizeDump(dump) {
  return dump
    .split("\n")
    .filter(
      (line) =>
        !/^\\(un)?restrict /.test(line) && // 실행마다 무작위 키(pg_dump 17.6+), psql 메타 명령이라 드라이버로는 못 돌린다
        !/^-- Dumped (from database|by pg_dump) version /.test(line) && // 이미지 소수 버전에 따라 바뀐다
        !/^SET transaction_timeout = /.test(line) // PostgreSQL 17 설정 — 16 서버(테스트·모바일 e2e)에서 실패한다
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

function quoteIdent(name) {
  return /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`;
}

async function referenceDataBlock(client) {
  const lines = ["", "--", "-- 기준 데이터(scripts/schema/snapshot.mjs REFERENCE_TABLES)", "--", ""];
  for (const spec of REFERENCE_TABLES) {
    const { rows: cols } = await client.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`,
      [spec.table]
    );
    const names = cols.map((c) => c.column_name).filter((name) => !spec.omit.includes(name));
    if (names.length === 0) throw new Error(`기준 데이터 표 ${spec.table} 를 찾지 못했다`);
    const select = names.map((name) => `quote_nullable(${quoteIdent(name)}::text)`).join(" || ', ' || ");
    const { rows } = await client.query(
      `SELECT ${select} AS v FROM public.${quoteIdent(spec.table)} ORDER BY ${quoteIdent(spec.orderBy)}`
    );
    for (const row of rows) {
      lines.push(
        `INSERT INTO public.${quoteIdent(spec.table)} (${names.map(quoteIdent).join(", ")}) VALUES (${row.v}) ON CONFLICT DO NOTHING;`
      );
    }
  }
  return lines.join("\n");
}

async function historyBlock(client) {
  const { rows } = await client.query(
    "SELECT version, name, checksum, down_checksum FROM public.schema_migrations ORDER BY version"
  );
  const q = (v) => (v === null ? "NULL" : `'${String(v).replace(/'/g, "''")}'`);
  const lines = ["", "--", "-- 마이그레이션 이력(scripts/migrations — 체크섬은 파일 sha256)", "--", ""];
  for (const row of rows) {
    lines.push(
      `INSERT INTO public.schema_migrations (version, name, checksum, down_checksum) VALUES (${q(row.version)}, ${q(row.name)}, ${q(row.checksum)}, ${q(row.down_checksum)}) ON CONFLICT DO NOTHING;`
    );
  }
  return lines.join("\n");
}

/** 일회용 컨테이너에서 생성물 전체 텍스트를 만든다. */
export async function buildSnapshot({ log = console.error } = {}) {
  const container = `pension-schema-snapshot-${process.pid}-${randomBytes(3).toString("hex")}`;
  const password = randomBytes(12).toString("hex");
  log(`일회용 ${IMAGE} 컨테이너 ${container} 시작`);
  sh("docker", [
    "run", "-d", "--rm", "--name", container,
    "-e", `POSTGRES_PASSWORD=${password}`, "-e", `POSTGRES_DB=${DB_NAME}`,
    "-p", "127.0.0.1::5432", IMAGE,
  ]);
  try {
    // 초기화 중의 임시 서버는 TCP 를 받지 않는다 — -h 127.0.0.1 로 최종 서버가 뜬 것을 기다린다.
    let ready = false;
    for (let i = 0; i < 90 && !ready; i++) {
      ready = sh("docker", ["exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres", "-d", DB_NAME], { allowFail: true }).status === 0;
      if (!ready) await sleep(1000);
    }
    if (!ready) throw new Error("Postgres 가 뜨지 않았다");
    const port = sh("docker", ["port", container, "5432/tcp"]).stdout.trim().split("\n")[0].split(":").at(-1);

    const client = new pg.Client({ connectionString: `postgres://postgres:${password}@127.0.0.1:${port}/${DB_NAME}` });
    await client.connect();
    try {
      await client.query("SET client_min_messages = warning");
      await bootstrapSchema(client, { log });
      const dump = sh("docker", ["exec", container, "pg_dump", "-U", "postgres", "--schema-only", "--no-owner", DB_NAME]).stdout;
      const data = await referenceDataBlock(client);
      const history = await historyBlock(client);
      return [
        HEADER,
        normalizeDump(dump).trimEnd(),
        data,
        history,
        "",
        "-- pg_dump 머리의 세션 설정(search_path 등)을 되돌린다 — 같은 연결로 이어서 쿼리하는 경우를 위해.",
        "RESET ALL;",
        "",
      ].join("\n");
    } finally {
      await client.end();
    }
  } finally {
    sh("docker", ["rm", "-fv", container], { allowFail: true });
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const check = argv.includes("--check");
  const outIndex = argv.indexOf("--out");
  const out = outIndex >= 0 ? argv[outIndex + 1] : DEFAULT_OUT;
  if (!out) throw new Error("--out 값이 없다");

  const text = await buildSnapshot();
  if (check) {
    let current = "";
    try {
      current = readFileSync(out, "utf8");
    } catch {
      // 파일이 없으면 다르다고 본다
    }
    if (current === text) {
      console.log(`최신: ${out}`);
      return;
    }
    console.error(`최신이 아니다: ${out} — npm run schema:snapshot 으로 다시 만들고 커밋하세요.`);
    process.exitCode = 1;
    return;
  }
  writeFileSync(out, text);
  console.log(`썼다: ${out} (${text.split("\n").length}줄)`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
