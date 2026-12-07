// neon-schema.sql(생성물: scripts/schema/snapshot.mjs)과 scripts/migrations(운영 DB 에 적용하는 변경)이
// 어긋나지 않는지 검사한다.
//   - 생성물의 schema_migrations 이력 행 = 마이그레이션 파일 목록, 체크섬 = 파일 sha256
//     (마이그레이션을 더하거나 고치고 생성물을 다시 만들지 않으면 여기서 걸린다)
//   - 마이그레이션 파일 이름·up/down 짝·트랜잭션 문장 규칙
// 생성물의 스키마가 "base.sql + 실행기 up"과 같은지는 실제 DB 가 필요해 src/test/schema-snapshot.db.test.ts 가 본다.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const MIGRATIONS_DIR = "scripts/migrations";
const schema = readFileSync("neon-schema.sql", "utf8");
const files = readdirSync(MIGRATIONS_DIR).sort();
const ups = files.filter((file) => /^\d{4}_[a-z0-9_]+\.up\.sql$/.test(file));
const sha256 = (path: string) => createHash("sha256").update(readFileSync(path, "utf8")).digest("hex");

test("마이그레이션 파일 이름 규칙과 up/down 짝", () => {
  assert.ok(ups.length > 0, "up 마이그레이션이 하나 이상 있어야 한다");
  for (const file of files) {
    assert.match(file, /^\d{4}_[a-z0-9_]+\.(up|down)\.sql$/, `이름 규칙: ${file}`);
  }
  for (const up of ups) {
    assert.ok(files.includes(up.replace(/\.up\.sql$/, ".down.sql")), `${up} 의 down 파일이 없다`);
  }
  const versions = ups.map((file) => file.slice(0, 4));
  assert.equal(new Set(versions).size, versions.length, "버전 번호가 겹친다");
});

test("neon-schema.sql 은 생성물 머리 주석(빈 DB 전용·손으로 고치지 말 것)을 단다", () => {
  const head = schema.split("\n").slice(0, 5).join("\n");
  assert.match(head, /생성물이다\. 손으로 고치지 말 것/);
  assert.match(head, /빈 DB 전용/);
});

test("neon-schema.sql 의 이력 행 = 마이그레이션 파일(버전·이름·up/down sha256)", () => {
  const pattern =
    /^INSERT INTO public\.schema_migrations \(version, name, checksum, down_checksum\) VALUES \('(\d{4})', '([a-z0-9_]+)', '([0-9a-f]{64})', '([0-9a-f]{64})'\) ON CONFLICT DO NOTHING;$/gm;
  const rows = [...schema.matchAll(pattern)].map(([, version, name, checksum, downChecksum]) => ({
    version,
    name,
    checksum,
    downChecksum,
  }));
  const expected = ups.map((up) => {
    const [, version, name] = /^(\d{4})_([a-z0-9_]+)\.up\.sql$/.exec(up)!;
    return {
      version,
      name,
      checksum: sha256(`${MIGRATIONS_DIR}/${up}`),
      downChecksum: sha256(`${MIGRATIONS_DIR}/${up.replace(/\.up\.sql$/, ".down.sql")}`),
    };
  });
  assert.deepEqual(rows, expected, "마이그레이션을 더하거나 고쳤다면 npm run schema:snapshot 으로 생성물을 다시 만든다");
});

test("neon-schema.sql 에 기준 데이터(currencies KRW·USD)가 들어 있다", () => {
  for (const code of ["KRW", "USD"]) {
    assert.match(schema, new RegExp(`^INSERT INTO public\\.currencies \\(.*\\) VALUES \\('${code}', .* ON CONFLICT DO NOTHING;$`, "m"));
  }
});

// down 도 실행기가 한 트랜잭션으로 돌린다(SET LOCAL·LOCK TABLE 이 트랜잭션 끝까지 유지돼야 한다).
for (const file of files.filter((f) => /\.(up|down)\.sql$/.test(f))) {
  test(`${file} 는 트랜잭션 문장을 직접 쓰지 않는다(실행기가 파일마다 트랜잭션을 연다)`, () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8").replace(/--.*$/gm, "");
    assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im);
  });
}
