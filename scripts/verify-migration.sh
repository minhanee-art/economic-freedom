#!/usr/bin/env bash
# 마이그레이션 0001(다중 통화 기반) 전후 비교 검증.
#
#   ./scripts/verify-migration.sh                  # 일회용 Docker Postgres 로 전 과정 (기본)
#   ./scripts/verify-migration.sh --readonly-capture <URL> <before.json>
#   ./scripts/verify-migration.sh --readonly-check   <URL> <before.json> [applied|reverted]
#
# 기본 모드 (모두 로컬 컨테이너, 운영 DB 에 접속하지 않는다 — verify-snapshot-db.sh 와 같은 Docker 방식):
#   (가) BASE_REF(기본 origin/main)의 neon-schema.sql + 당시 런타임이 만들던 표로 옛 스키마 DB 를 만들고
#        기존 형태 데이터(scripts/verify-migration/seed-legacy.sql)를 넣는다.
#   (나) 테이블별 행 수·옛 컬럼 전체 체크섬·계좌별 집계를 기록한다(읽기 전용).
#   (다) scripts/migrate.mjs 로 dry-run 후 적용한다.
#   (라) 행 수·체크섬·집계가 같은지, 새 컬럼 = 옛 값인지, 지어낸 값이 없는지 확인한다(읽기 전용).
#   (마) 옛 방식 INSERT/UPDATE 뒤 트리거가 새 컬럼을 맞추는지 확인한다(트랜잭션 안, ROLLBACK).
#   (바) 다시 적용해도 안전한지: 도구는 건너뛰고, SQL 을 직접 한 번 더 돌려도 (라)가 그대로 통과한다.
#        새 neon-schema.sql 로 만든 빈 DB 와 스키마(pg_dump)가 같은지도 본다.
#   (사) down 적용 후 옛 컬럼 값·스키마가 마이그레이션 전과 같은지 확인하고, 다시 up 이 되는지 본다.
#   + 드라이버(pg, Neon)가 NUMERIC/BIGINT 를 문자열로 돌려주는지 확인한다.
#
# 읽기 전용 모드 (운영 복제본 — Neon 브랜치·pg_dump 복원본 — 에 사용자가 직접 실행):
#   마이그레이션 전에 --readonly-capture 로 기준값을 저장하고, 복제본에 마이그레이션을 적용한 뒤
#   --readonly-check 로 비교한다. 두 명령 모두 READ ONLY 트랜잭션에서만 실행되어 아무것도 쓰지 않는다.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHECK="$ROOT/scripts/verify-migration/check.mjs"
MIGRATE="$ROOT/scripts/migrate.mjs"
UP_SQL="$ROOT/scripts/migrations/0001_multi_currency_foundation.up.sql"

case "${1:-}" in
  --readonly-capture)
    [ $# -eq 3 ] || { echo "사용법: $0 --readonly-capture <URL> <before.json>" >&2; exit 2; }
    exec node "$CHECK" capture --database-url "$2" --out "$3"
    ;;
  --readonly-check)
    [ $# -ge 3 ] || { echo "사용법: $0 --readonly-check <URL> <before.json> [applied|reverted]" >&2; exit 2; }
    exec node "$CHECK" check --database-url "$2" --before "$3" --expect "${4:-applied}"
    ;;
  "") ;;
  *) echo "알 수 없는 인자: $1" >&2; exit 2 ;;
esac

CONTAINER="${CONTAINER:-pension-verify-migration}"
PORT="${PORT:-55441}"
BASE_REF="${BASE_REF:-origin/main}"
DB_USER="postgres"
DB_PASS="$(openssl rand -hex 12)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/verify-migration.XXXXXX")"

cleanup() {
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

url() { echo "postgres://${DB_USER}:${DB_PASS}@127.0.0.1:${PORT}/$1"; }
psql_db() { docker exec -i "$CONTAINER" psql -U "$DB_USER" -d "$1" -v ON_ERROR_STOP=1 -q "${@:2}"; }
dump_schema() {
  # 비교에서 이력 표와 pg_dump 의 무작위 \restrict 키 줄은 뺀다.
  docker exec "$CONTAINER" pg_dump -U "$DB_USER" -d "$1" --schema-only --no-owner --no-privileges -T schema_migrations \
    | grep -Ev '^\\(un)?restrict ' | grep -Ev '^-- (Dumped|Started|Completed)'
}
step() { echo; echo "■ $*"; }

git -C "$ROOT" rev-parse --verify --quiet "$BASE_REF^{commit}" >/dev/null || {
  echo "BASE_REF($BASE_REF)를 찾을 수 없습니다. git fetch origin 후 다시 실행하세요." >&2
  exit 1
}

cleanup
mkdir -p "$WORK"
docker run -d --rm --name "$CONTAINER" -e POSTGRES_PASSWORD="$DB_PASS" -e POSTGRES_DB=legacy \
  -p "127.0.0.1:${PORT}:5432" postgres:16 >/dev/null
echo "Postgres 기동 대기 (127.0.0.1:${PORT})"
for _ in $(seq 1 60); do
  docker exec "$CONTAINER" pg_isready -U "$DB_USER" -d legacy >/dev/null 2>&1 && break
  sleep 1
done
sleep 2
docker exec "$CONTAINER" pg_isready -U "$DB_USER" -d legacy >/dev/null || { echo "Postgres가 뜨지 않았습니다." >&2; exit 1; }
LEGACY_URL="$(url legacy)"

step "(가) 옛 스키마($BASE_REF:neon-schema.sql $(git -C "$ROOT" rev-parse --short "$BASE_REF")) + 런타임 표 + 기존 형태 데이터"
git -C "$ROOT" show "$BASE_REF:neon-schema.sql" | psql_db legacy 2>&1 | { grep -v NOTICE || true; }
psql_db legacy < "$ROOT/scripts/verify-migration/legacy-runtime.sql"
psql_db legacy < "$ROOT/scripts/verify-migration/seed-legacy.sql"
dump_schema legacy > "$WORK/schema-before.sql"
echo "옛 스키마 DB 준비 완료"

step "(나) 기준값 기록(읽기 전용)"
node "$CHECK" capture --database-url "$LEGACY_URL" --out "$WORK/before.json"

step "(다) 마이그레이션 적용"
node "$MIGRATE" status --database-url "$LEGACY_URL"
node "$MIGRATE" up --database-url "$LEGACY_URL" --dry-run
node "$MIGRATE" up --database-url "$LEGACY_URL"
node "$MIGRATE" status --database-url "$LEGACY_URL"

step "(라) 적용 후 비교(읽기 전용)"
node "$CHECK" check --database-url "$LEGACY_URL" --before "$WORK/before.json" --expect applied

step "(마) 옛 방식 INSERT/UPDATE 뒤 트리거 (ROLLBACK)"
node "$CHECK" trigger-test --database-url "$LEGACY_URL"
node "$CHECK" check --database-url "$LEGACY_URL" --before "$WORK/before.json" --expect applied | tail -1

step "(바) 두 번 적용"
node "$MIGRATE" up --database-url "$LEGACY_URL"
echo "-- up SQL 을 도구 없이 한 트랜잭션으로 한 번 더 실행(neon-schema.sql 재적용과 같은 상황)"
{ echo "SET client_min_messages = warning;"; echo "BEGIN;"; cat "$UP_SQL"; echo "COMMIT;"; } | psql_db legacy
node "$CHECK" check --database-url "$LEGACY_URL" --before "$WORK/before.json" --expect applied | tail -1
echo "-- 새 neon-schema.sql 로 만든 빈 DB 와 스키마 비교(pg_dump)"
docker exec "$CONTAINER" createdb -U "$DB_USER" fresh
psql_db fresh < "$ROOT/neon-schema.sql" 2>&1 | { grep -v NOTICE || true; }
psql_db fresh < "$ROOT/neon-schema.sql" 2>&1 | { grep -v NOTICE || true; }
dump_schema legacy > "$WORK/schema-migrated.sql"
dump_schema fresh > "$WORK/schema-fresh.sql"
if diff -u "$WORK/schema-migrated.sql" "$WORK/schema-fresh.sql"; then
  echo "  OK   옛 스키마+마이그레이션 = 새 neon-schema.sql (pg_dump $(wc -l < "$WORK/schema-fresh.sql")줄 동일)"
else
  echo "  FAIL 옛 스키마+마이그레이션과 새 neon-schema.sql 의 스키마가 다르다" >&2
  exit 1
fi

step "드라이버 반환 타입 (NUMERIC/BIGINT)"
(cd "$ROOT" && node scripts/verify-migration/driver-types.mjs --database-url "$LEGACY_URL")

step "(사) down"
node "$MIGRATE" down 0001 --database-url "$LEGACY_URL" --dry-run
node "$MIGRATE" down 0001 --database-url "$LEGACY_URL"
node "$CHECK" check --database-url "$LEGACY_URL" --before "$WORK/before.json" --expect reverted
dump_schema legacy > "$WORK/schema-after-down.sql"
if diff -u "$WORK/schema-before.sql" "$WORK/schema-after-down.sql"; then
  echo "  OK   down 뒤 스키마 = 마이그레이션 전 스키마 (pg_dump 동일)"
else
  echo "  FAIL down 뒤 스키마가 마이그레이션 전과 다르다" >&2
  exit 1
fi
echo "-- down 뒤 다시 up"
node "$MIGRATE" up --database-url "$LEGACY_URL"
node "$CHECK" check --database-url "$LEGACY_URL" --before "$WORK/before.json" --expect applied | tail -1

echo
echo "모든 검증 통과"
