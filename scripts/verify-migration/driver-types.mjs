#!/usr/bin/env node
// 드라이버가 INTEGER / BIGINT / NUMERIC 을 JS 의 어떤 타입으로 돌려주는지 실제 DB 로 확인한다(읽기만 한다).
//   node scripts/verify-migration/driver-types.mjs --database-url <로컬 테스트 DB URL>
//
// - pg: 테스트·마이그레이션 도구가 쓰는 드라이버. 로컬 Postgres 에 직접 붙는다.
// - @neondatabase/serverless(neon()): 앱(src/lib/db.ts)이 쓰는 드라이버. 로컬 Postgres 에는 HTTP 로 붙을 수 없어
//   scripts/mobile-e2e/neon-pg-shim.mjs 로 드라이버의 fetch 를 가로채 pg 로 실행한다. 셰임은 값을 Postgres
//   텍스트 그대로 넘기고, 텍스트 → JS 변환은 Neon 드라이버 자신의 타입 파서가 dataTypeID 로 한다.
//   (Neon 실서버의 HTTP 응답 자체는 확인하지 못한다 — 실서버도 텍스트 + 타입 OID 를 보낸다는 전제)
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";

const args = process.argv.slice(2);
const urlIndex = args.indexOf("--database-url");
const url = urlIndex >= 0 ? args[urlIndex + 1] : null;
if (!url) {
  console.error("--database-url 이 필요합니다.");
  process.exit(2);
}
const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
  console.error("로컬 테스트 DB 에서만 실행한다.");
  process.exit(2);
}

const QUERY = `
  SELECT 2147483647::int AS int4,
         9007199254740993::bigint AS int8,
         SUM(x)::bigint AS sum_bigint,
         1.5::numeric AS numeric_plain,
         12.34::numeric(20,4) AS numeric_20_4,
         0.12345678::numeric(24,8) AS numeric_24_8,
         1380.12345678::numeric(18,8) AS numeric_18_8,
         (SELECT shares_dec FROM holdings ORDER BY id LIMIT 1) AS holdings_shares_dec,
         (SELECT shares FROM holdings ORDER BY id LIMIT 1) AS holdings_shares
  FROM (VALUES (1), (2)) AS t(x)
`;

const describe = (row) =>
  Object.fromEntries(Object.entries(row).map(([k, v]) => [k, `${typeof v} ${JSON.stringify(v)}`]));

const pool = new pg.Pool({ connectionString: url, max: 1 });
const pgRow = (await pool.query(QUERY)).rows[0];
await pool.end();

process.env.NEON_SHIM_PG_URL = url;
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
await import(pathToFileURL(join(root, "scripts/mobile-e2e/neon-pg-shim.mjs")).href);
const { neon } = await import("@neondatabase/serverless");
const sql = neon("postgres://shim:shim@db.neon-shim.localhost/verify");
const neonRow = (await sql.query(QUERY))[0];

const pgDesc = describe(pgRow);
const neonDesc = describe(neonRow);
console.log("컬럼".padEnd(22), "pg".padEnd(36), "@neondatabase/serverless(neon-pg-shim 경유)");
for (const key of Object.keys(pgDesc)) console.log(key.padEnd(22), pgDesc[key].padEnd(36), neonDesc[key]);

const expectations = [
  ["int4", "number"],
  ["int8", "string"],
  ["sum_bigint", "string"],
  ["numeric_plain", "string"],
  ["numeric_20_4", "string"],
  ["numeric_24_8", "string"],
  ["numeric_18_8", "string"],
  ["holdings_shares_dec", "string"],
  ["holdings_shares", "number"],
];
let failed = 0;
for (const [key, type] of expectations) {
  for (const [name, row] of [["pg", pgRow], ["neon", neonRow]]) {
    if (typeof row[key] !== type) {
      failed++;
      console.log(`  FAIL ${name}.${key}: ${typeof row[key]} (기대 ${type})`);
    }
  }
}
console.log(failed ? `결과: FAIL ${failed}` : "결과: INTEGER→number, BIGINT·NUMERIC→string (두 드라이버 모두)");
process.exit(failed ? 1 : 0);
