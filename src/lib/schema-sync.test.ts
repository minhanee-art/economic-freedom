// neon-schema.sql(새 DB·테스트·모바일 e2e 가 적용하는 스키마)과 scripts/migrations(운영 DB 에 적용하는 변경)이
// 어긋나지 않는지 검사한다. 마이그레이션 up 파일 본문은 neon-schema.sql 의 표시 줄 사이에 글자까지 같게 들어 있어야 한다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const MIGRATIONS_DIR = "scripts/migrations";
const schema = readFileSync("neon-schema.sql", "utf8");
const files = readdirSync(MIGRATIONS_DIR).sort();
const ups = files.filter((file) => /^\d{4}_[a-z0-9_]+\.up\.sql$/.test(file));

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

for (const up of ups) {
  test(`neon-schema.sql 에 ${up} 본문이 그대로 들어 있다`, () => {
    const begin = `-- >>> BEGIN migration ${up}\n`;
    const end = `-- <<< END migration ${up}\n`;
    const start = schema.indexOf(begin);
    const stop = schema.indexOf(end);
    assert.ok(start >= 0 && stop > start, `neon-schema.sql 에 ${up} 표시 줄이 없다`);
    const block = schema.slice(start + begin.length, stop);
    assert.equal(block, readFileSync(`${MIGRATIONS_DIR}/${up}`, "utf8"));
  });

  test(`${up} 는 트랜잭션 문장을 직접 쓰지 않는다(실행기가 파일마다 트랜잭션을 연다)`, () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${up}`, "utf8").replace(/--.*$/gm, "");
    assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im);
  });
}
