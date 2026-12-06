// 새 DB 를 최종 스키마로 만드는 절차(B) — base.sql 을 적용하고 scripts/migrate.mjs 실행기로 0001~ 을 적용한다.
// 이력(schema_migrations)이 남으므로 운영 DB 와 같은 방식으로 다음 마이그레이션을 받을 수 있다.
//
// - 테스트: src/test/pg-sql.ts 의 applyTestSchema(pool) 가 이 함수를 부른다.
// - 생성물: scripts/schema/snapshot.mjs 가 빈 DB 에 이 함수를 돌린 결과를 neon-schema.sql 로 덤프한다.
// - 셸(모바일 e2e·검증 덤프): node scripts/schema/bootstrap.mjs --database-url-env <환경변수> [--to NNNN]
//   localhost DB 만 받는다(운영 DB 에 실수로 쓰지 않게).
//
// 두 번 불러도 안전하다: 이력 표가 이미 있으면 base.sql 은 건너뛰고(뒤 마이그레이션이 지운 컬럼을 base.sql 이
// 되살리지 않게), 실행기는 이미 적용된 버전을 이력으로 건너뛴다.
// 운영 DB 에는 쓰지 않는다 — 운영은 scripts/migrate.mjs CLI 로 사람이 직접 적용한다.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { migrateUp } from "../migrate.mjs";

export const BASE_SQL_PATH = join(dirname(fileURLToPath(import.meta.url)), "base.sql");

/**
 * @param {{ query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }} client
 *   연결 하나(pg.Client 또는 pool.connect() 로 받은 것). 실행기가 파일마다 같은 연결에서 BEGIN/COMMIT 을 연다.
 * @param {{ to?: string | null, log?: (message: string) => void }} [options]
 * @returns {Promise<{ baseApplied: boolean }>}
 */
export async function bootstrapSchema(client, { to = null, log = () => {} } = {}) {
  const { rows } = await client.query("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS has_history");
  const baseApplied = !rows[0].has_history;
  if (baseApplied) {
    // 값 없는 query 는 단순 쿼리 프로토콜이라 여러 문장을 한 번에 보낼 수 있다.
    await client.query(readFileSync(BASE_SQL_PATH, "utf8"));
  }
  await migrateUp(client, { to, log });
  return { baseApplied };
}

async function main() {
  const argv = process.argv.slice(2);
  const value = (flag) => {
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const envName = value("--database-url-env");
  const url = envName ? process.env[envName] : undefined;
  if (!url) throw new Error("사용법: node scripts/schema/bootstrap.mjs --database-url-env <환경변수 이름> [--to NNNN]");
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) throw new Error(`localhost DB 만 받는다: ${host}`);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("SET client_min_messages = warning");
    const { baseApplied } = await bootstrapSchema(client, { to: value("--to") ?? null, log: console.log });
    console.log(baseApplied ? "base.sql 적용함" : "base.sql 건너뜀(이력 표가 이미 있음)");
  } finally {
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error?.message ?? error);
    process.exit(1);
  });
}
