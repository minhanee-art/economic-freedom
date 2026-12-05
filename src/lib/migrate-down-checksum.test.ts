// scripts/migrate.mjs — 이미 적용된 버전의 down 파일을 고친 경우의 체크섬 규칙.
import assert from "node:assert/strict";
import test from "node:test";

import { downProblems, loadMigrations, SUPERSEDED_DOWN_CHECKSUMS } from "../../scripts/migrate.mjs";

type Side = { checksum: string };
type Migration = { version: string; up: Side; down: Side };
const migrations = loadMigrations() as Migration[];
const byVersion = (v: string) => migrations.find((m) => m.version === v)!;
const applied = (rows: Record<string, { checksum: string; down_checksum: string | null }>) => new Map(Object.entries(rows));

test("고친 down 파일의 고정 체크섬(to)은 지금 파일과 같아야 한다 — 다시 고치면 표도 함께 고친다", () => {
  for (const [version, entry] of Object.entries(SUPERSEDED_DOWN_CHECKSUMS as Record<string, { to: string }>)) {
    assert.equal(byVersion(version).down.checksum, entry.to, `${version} down 파일 체크섬`);
  }
});

test("0001: 운영에 기록된 옛 down 체크섬이면 알림과 함께 허용, 모르는 체크섬이면 거절", () => {
  const m = byVersion("0001");
  const ok = downProblems(m, applied({ "0001": { checksum: m.up.checksum, down_checksum: "4bea069c655e7c7e7716db0c4e89a7d9160cc4276f1d20e2431951d1330c9666" } }));
  assert.equal(ok.error, undefined);
  assert.match(String(ok.notice), /일부러 고친 판/);
  const bad = downProblems(m, applied({ "0001": { checksum: m.up.checksum, down_checksum: "0".repeat(64) } }));
  assert.match(String(bad.error), /down 파일이 적용 당시와 다릅니다/);
  const same = downProblems(m, applied({ "0001": { checksum: m.up.checksum, down_checksum: m.down.checksum } }));
  assert.deepEqual(same, {});
});

test("목록에 없는 버전(0004)은 예전처럼 정확히 같아야 한다", () => {
  const m = byVersion("0004");
  const bad = downProblems(m, applied({ "0004": { checksum: m.up.checksum, down_checksum: "4bea069c655e7c7e7716db0c4e89a7d9160cc4276f1d20e2431951d1330c9666" } }));
  assert.match(String(bad.error), /적용 당시와 다릅니다/);
});
