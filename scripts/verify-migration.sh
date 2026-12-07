#!/usr/bin/env bash
# 마이그레이션 0001(다중 통화 기반)·0002(배당 같은 날 여러 건)·0003(외화 행 옛 컬럼 NULL 허용)·0004(거래 당시 환율 원가·
# 매수 후 평가액 환율 누락 표시) 전후 비교 검증.
#
# ※ 0001~0004 전용으로 고정한 도구다. 실행기 up 은 모두 --to 0004 까지만 적용하고, 빈 DB 비교 대상도
#   "base.sql + 실행기 up --to 0004"(scripts/schema/bootstrap.mjs)다. 0005 이후(옛 컬럼 정리)는 이 도구가 다루지 않는다
#   — 옛 INTEGER 컬럼·동기화 트리거가 있다고 가정하는 검사(check.mjs, routes.db.test.ts)가 많다.
#   그 이후 검증은 별도 도구(scripts/verify-legacy-cleanup/)에 둔다.
#   실행 코드도 고정한다: 실제 API 라우트를 부르는 (마)·(차)의 routes.db.test.ts 는 이 작업 트리가 아니라 ROUTES_REF
#   (기본 aa70e4a — 옛 컬럼에도 L(새)를 함께 쓰는 PR-1 코드가 든 마지막 main 커밋, 0004 스키마의 0003 CHECK 를 지킨다)를
#   git archive 로 푼 트리에서, 그 트리의 테스트 파일로 돌린다. 옛 컬럼 쓰기를 뺀 PR-3b 뒤 코드는 0003 CHECK 에 걸리기 때문이다.
#
#   ./scripts/verify-migration.sh                  # 일회용 Docker Postgres 로 전 과정 (기본)
#   ./scripts/verify-migration.sh --readonly-capture <URL> <before.json>
#   ./scripts/verify-migration.sh --readonly-check   <URL> <before.json> [applied|reverted]
#
# 기본 모드 (모두 로컬 컨테이너, 운영 DB 에 접속하지 않는다 — verify-snapshot-db.sh 와 같은 Docker 방식):
#   (가) BASE_REF(기본 8a18098 — 0001 병합 직전 main, 아래 고정값)의 neon-schema.sql + 당시 런타임이 만들던 표로 옛 스키마 DB 를 만들고
#        기존 형태 데이터(scripts/verify-migration/seed-legacy.sql)를 넣는다.
#   (나) 테이블별 행 수·옛 컬럼 전체 체크섬·계좌별 집계를 기록한다(읽기 전용).
#   (다) scripts/migrate.mjs 로 dry-run 후 적용한다.
#   (라) 행 수·체크섬·집계가 같은지, 새 컬럼 = 옛 값인지, 지어낸 값이 없는지 확인한다(읽기 전용).
#   (마) 옛 방식 INSERT/UPDATE 뒤 트리거가 새 컬럼을 맞추는지 확인한다(트랜잭션 안, ROLLBACK). 그리고 적용된 DB 의
#        사본에서 실제 API 라우트(보유 중복 409·배당 같은 날 덮어쓰기·매수·평균원가 매도·매수 기록 삭제·가져오기·
#        danger 초기화·자녀 보유·계좌 삭제 CASCADE·회원 탈퇴)를 호출한 뒤 새 컬럼 = 옛 컬럼인지 본다.
#   (바) 다시 적용해도 안전한지: 도구는 건너뛰고, SQL 을 직접 한 번 더 돌려도 (라)가 그대로 통과한다.
#        빈 DB 비교(base.sql + 실행기 up --to 0004)는 0004 까지 적용한 뒤 (차)에서 한다.
#   (사) down 안전 검사(새 표에 행·새 컬럼에만 있는 값이 있으면 멈춤, --force-discard-new-data 로만 진행)를 확인하고,
#        down 적용 후 옛 컬럼 값·스키마가 마이그레이션 전과 같은지, 다시 up 이 되는지 본다.
#   + 출발 스키마 사전 검사: 필요한 표가 없는 DB·새 컬럼 타입이 다른 DB 는 아무것도 바꾸지 않고 멈추고,
#     런타임 표(스냅샷)가 없는 옛 neon-schema.sql DB 는 적용된다.
#   + 잠금: 운영 요청이 표 잠금을 쥐고 있으면 lock_timeout 뒤 아무것도 바꾸지 않고 종료 코드 3, 다른 실행이
#     advisory lock 을 쥐고 있으면 기다리지 않고 종료 코드 3.
#   + 드라이버(pg, Neon)가 NUMERIC/BIGINT 를 문자열로 돌려주는지 확인한다.
#   (아) 0002: 0001 까지 적용된 DB 의 기준값을 기록하고 0002 를 적용한 뒤 행 수·기존 컬럼 체크섬·집계가 같은지,
#        UNIQUE (holding_id, date) 가 없어지고 새 컬럼·인덱스가 생겼는지, 기존 배당의 source 가 NULL(지어낸 값 없음)인지,
#        같은 날 배당이 2건이면 down 이 멈추고(아무것도
#        안 바뀜), 정리하면 down 뒤 스키마가 0002 전과 같고 다시 up 이 되는지 본다.
#   (자) 0003: 7개 표의 옛·새 컬럼 체크섬이 그대로인지, 옛 컬럼 14개가 NULL 허용이 되고 원화 행 CHECK 7개가 생겼는지,
#        원화 행의 옛 컬럼 NULL 은 거절되는지, 재실행 안전을 본다. 외화 행이 있으면 down 이 멈추고, 정리하면 down 뒤
#        스키마가 0003 전과 같고 다시 up 이 된다.
#   (차) 0004: 행 값이 그대로인지(체크섬), 새 컬럼 3개가 NULL 허용·DEFAULT 없음·기존 행 NULL 인지, 재실행 안전·
#        빈 DB 에 base.sql + 실행기 up --to 0004 를 돌린 것과 스키마 동일·0004 뒤 실제 라우트(ROUTES_REF 코드)를 본다. 새 컬럼에 값이 있으면 down 이
#        멈추고(fx_missing = false 는 통과), --force-discard-new-data 로만 지우며, 정리하면 down 뒤 스키마가 0004 전과 같다.
#
# BASE_REF 는 0001 이전 스키마가 있는 커밋이다(0001 이 main 에 병합되었으므로 기본값을 그 직전 커밋으로 고정한다).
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
# 0001 병합(#97) 직전 main — neon-schema.sql 에 다중 통화 절이 없는 마지막 커밋
BASE_REF="${BASE_REF:-8a1809867d7bfb9c6af073ac5b8e69e4d9df51ea}"
# 실제 API 라우트를 부르는 코드의 커밋 — PR-1(#118, 옛 컬럼에 L(새) 함께 쓰기)이 든 마지막 main 커밋(#120 병합, 0006 파일까지 있음).
# 0004 스키마에서 이 코드의 쓰기는 0003 CHECK 를 지킨다. PR-3b(옛 컬럼 쓰기 제거) 뒤 코드는 0006 이 필요하다.
ROUTES_REF="${ROUTES_REF:-aa70e4ab6c4d0815a51f5354d4c205f6c256cd08}"
NODE_MODULES="${NODE_MODULES:-$ROOT/node_modules}"
[ -d "$NODE_MODULES" ] || NODE_MODULES="$(cd "$ROOT/../.." && pwd)/node_modules" # worktree 는 상위 저장소의 node_modules
DB_USER="postgres"
DB_PASS="$(openssl rand -hex 12)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/verify-migration.XXXXXX")"

cleanup() {
  docker rm -fv "$CONTAINER" >/dev/null 2>&1 || true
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
git -C "$ROOT" rev-parse --verify --quiet "$ROUTES_REF^{commit}" >/dev/null || {
  echo "ROUTES_REF($ROUTES_REF)를 찾을 수 없습니다. git fetch origin 후 다시 실행하세요." >&2
  exit 1
}

# routes_test <DB 이름> — ROUTES_REF 트리(처음 한 번 푼다)에서 그 트리의 routes.db.test.ts 를 돌린다. 실패하면 멈춘다.
ROUTES_TREE=""
routes_test() {
  if [ -z "$ROUTES_TREE" ]; then
    ROUTES_TREE="$WORK/routes-tree"
    mkdir -p "$ROUTES_TREE"
    git -C "$ROOT" archive "$ROUTES_REF" | tar -x -C "$ROUTES_TREE"
    cp -al "$NODE_MODULES" "$ROUTES_TREE/node_modules"
  fi
  echo "   (실행 코드: ROUTES_REF $(git -C "$ROOT" rev-parse --short "$ROUTES_REF"))"
  local log="$WORK/routes-$1.log"
  if ! (cd "$ROUTES_TREE" && TEST_DATABASE_URL="$(url "$1")" node --import tsx --test --experimental-test-module-mocks \
    --test-reporter=spec scripts/verify-migration/routes.db.test.ts >"$log" 2>&1); then
    grep -Ev '^\s*$' "$log" | tail -30 >&2
    echo "  FAIL 실제 API 라우트($1)" >&2
    exit 1
  fi
  grep -Ev '^\s*$' "$log" | tail -8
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
node "$MIGRATE" up --database-url "$LEGACY_URL" --dry-run --to 0001
node "$MIGRATE" up --database-url "$LEGACY_URL" --to 0001
node "$MIGRATE" status --database-url "$LEGACY_URL"

step "(라) 적용 후 비교(읽기 전용)"
node "$CHECK" check --database-url "$LEGACY_URL" --before "$WORK/before.json" --expect applied

step "(마) 옛 방식 INSERT/UPDATE 뒤 트리거 (ROLLBACK)"
node "$CHECK" trigger-test --database-url "$LEGACY_URL"
node "$CHECK" check --database-url "$LEGACY_URL" --before "$WORK/before.json" --expect applied | tail -1
echo "-- 적용된 DB 의 사본(routes) — 아래 (사)의 down 거부 검사에 쓴다"
echo "   (ROUTES_REF 코드는 0004 의 새 컬럼을 읽고 쓰므로 실제 API 라우트 호출은 0004 까지 적용한 뒤 (차)에서 한다)"
docker exec "$CONTAINER" createdb -U "$DB_USER" -T legacy routes

step "(바) 두 번 적용"
node "$MIGRATE" up --database-url "$LEGACY_URL" --to 0001
echo "-- up SQL 을 도구 없이 한 트랜잭션으로 한 번 더 실행(재실행 안전)"
{ echo "SET client_min_messages = warning;"; echo "BEGIN;"; cat "$UP_SQL"; echo "COMMIT;"; } | psql_db legacy
node "$CHECK" check --database-url "$LEGACY_URL" --before "$WORK/before.json" --expect applied | tail -1
echo "-- (빈 DB 와의 스키마 비교는 0004 까지 적용한 뒤 (차)에서 한다)"

step "드라이버 반환 타입 (NUMERIC/BIGINT)"
(cd "$ROOT" && node scripts/verify-migration/driver-types.mjs --database-url "$LEGACY_URL")

step "(사) down"
expect_exit() { # 기대 종료 코드, 설명, 명령...
  local want="$1" label="$2"; shift 2
  local out code=0
  out="$("$@" 2>&1)" || code=$?
  if [ "$code" = "$want" ]; then
    echo "  OK   $label (종료 코드 $code): $(echo "$out" | grep -E '실패|중단|잠금|멈춤' | head -1 | awk '{print substr($0, 1, 200)}')"
  else
    echo "  FAIL $label: 종료 코드 $code (기대 $want)" >&2; echo "$out" >&2; exit 1
  fi
}
echo "-- 새 표에 행이 있으면 down 이 멈춘다"
psql_db legacy -c "INSERT INTO fx_rates (base_currency, quote_currency, rate, rate_kind, source, rate_date) VALUES ('USD', 'KRW', 1324.4, 'base_rate', 'verify', '2026-12-04')"
expect_exit 1 "fx_rates 행이 있을 때 down 거부" node "$MIGRATE" down 0001 --database-url "$LEGACY_URL"
psql_db legacy -c "DELETE FROM fx_rates"
echo "-- 새 컬럼에만 있는 값(실제 결제액·소수 수량)이 있으면 down 이 멈춘다"
psql_db legacy -c "UPDATE purchase_items SET settled_krw = cost + 15 WHERE id = 'f0000000-0000-4000-8000-000000000001'"
expect_exit 1 "settled_krw 가 있을 때 down 거부" node "$MIGRATE" down 0001 --database-url "$LEGACY_URL"
psql_db legacy -c "UPDATE purchase_items SET settled_krw = NULL WHERE id = 'f0000000-0000-4000-8000-000000000001'"
echo "-- psql 로 down 파일을 직접 돌려도 같은 검사가 멈춘다"
psql_db legacy -c "INSERT INTO cash_balance_checks (user_id, account_id, currency_code, as_of, balance, source) VALUES ('a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000011', 'USD', '2026-12-04T00:00:00Z', 0, 'user')"
expect_exit 3 "확인된 0 잔액이 있을 때 psql 직접 down 거부" \
  docker exec -i "$CONTAINER" psql -U "$DB_USER" -d legacy -v ON_ERROR_STOP=1 -q -1 -f - < "$ROOT/scripts/migrations/0001_multi_currency_foundation.down.sql"
psql_db legacy -c "DELETE FROM cash_balance_checks"
echo "-- 사본(routes)에서: 소수 수량·USD 보유가 있으면 거부, --force-discard-new-data 로만 지운다"
echo "   (holdings UPDATE 는 기존 updated_at 트리거를 움직이므로 기준값을 지키려고 사본에서 한다)"
psql_db routes -c "UPDATE holdings SET shares_dec = shares + 0.5 WHERE id = 'c0000000-0000-4000-8000-000000000101'"
expect_exit 1 "소수 수량이 있을 때 down 거부" node "$MIGRATE" down 0001 --database-url "$(url routes)"
psql_db routes -c "INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, currency_code, shares_dec, current_price_dec) VALUES ('a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000011', 'MSFT', 'Microsoft', '해외주식', '해외주식', 'USD', 0.25, 420.5)"
expect_exit 1 "USD 보유가 있을 때 down 거부" node "$MIGRATE" down 0001 --database-url "$(url routes)"
node "$MIGRATE" down 0001 --database-url "$(url routes)" --force-discard-new-data | tail -1
docker exec "$CONTAINER" dropdb -U "$DB_USER" routes
echo "-- 운영에 기록된 옛 down 체크섬(잠금을 더하기 전 파일)이면 알림과 함께 허용, 모르는 체크섬이면 거절(SUPERSEDED_DOWN_CHECKSUMS)"
DOWN1_NOW="$(psql_db legacy -tAc "SELECT down_checksum FROM schema_migrations WHERE version = '0001'")"
psql_db legacy -c "UPDATE schema_migrations SET down_checksum = repeat('0', 64) WHERE version = '0001'"
expect_exit 1 "모르는 down 체크섬이면 down 0001 거부" node "$MIGRATE" down 0001 --database-url "$LEGACY_URL" --dry-run
psql_db legacy -c "UPDATE schema_migrations SET down_checksum = '4bea069c655e7c7e7716db0c4e89a7d9160cc4276f1d20e2431951d1330c9666' WHERE version = '0001'"
node "$MIGRATE" down 0001 --database-url "$LEGACY_URL" --dry-run | grep -q "알림: 0001 의 down 파일은 적용 뒤 일부러 고친 판" \
  && echo "  OK   운영 기록(4bea069c…)이면 고친 down 파일을 알림과 함께 받는다" || { echo "  FAIL 옛 down 체크섬 허용" >&2; exit 1; }
psql_db legacy -c "UPDATE schema_migrations SET down_checksum = '$DOWN1_NOW' WHERE version = '0001'"
echo "-- 정상 down"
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
node "$MIGRATE" up --database-url "$LEGACY_URL" --to 0001
node "$CHECK" check --database-url "$LEGACY_URL" --before "$WORK/before.json" --expect applied | tail -1

step "출발 스키마 사전 검사와 잠금"
echo "-- 런타임 표(portfolio_value_snapshots)가 없는 옛 neon-schema.sql DB: 적용되고 표를 만든다"
docker exec "$CONTAINER" createdb -U "$DB_USER" noruntime
git -C "$ROOT" show "$BASE_REF:neon-schema.sql" | psql_db noruntime 2>&1 | { grep -v NOTICE || true; }
echo "-- 운영 요청이 holdings 를 잠그고 있으면: lock_timeout 뒤 종료 코드 3, 아무것도 안 바뀜"
docker exec "$CONTAINER" psql -U "$DB_USER" -d noruntime -qc "BEGIN; LOCK TABLE holdings IN ACCESS SHARE MODE; SELECT pg_sleep(30);" >/dev/null 2>&1 &
HOLDER=$!
sleep 2
expect_exit 3 "표 잠금 대기 시간 초과" node "$MIGRATE" up --database-url "$(url noruntime)" --lock-timeout 500ms --to 0004
psql_db noruntime -c "SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE query LIKE '%pg_sleep(30)%' AND pid <> pg_backend_pid()" >/dev/null
wait "$HOLDER" 2>/dev/null || true
[ "$(psql_db noruntime -tAc "SELECT to_regclass('public.schema_migrations') IS NULL AND to_regclass('public.currencies') IS NULL")" = "t" ] \
  && echo "  OK   잠금 실패 뒤 이력 표·새 표 없음(아무것도 안 바뀜)" || { echo "  FAIL 잠금 실패 뒤 바뀐 것이 있다" >&2; exit 1; }
echo "-- 다른 실행이 advisory lock 을 쥐고 있으면: 기다리지 않고 종료 코드 3"
docker exec "$CONTAINER" psql -U "$DB_USER" -d noruntime -qc "SELECT pg_advisory_lock(728391001); SELECT pg_sleep(30);" >/dev/null 2>&1 &
HOLDER=$!
sleep 2
expect_exit 3 "advisory lock 사용 중" node "$MIGRATE" up --database-url "$(url noruntime)" --to 0004
psql_db noruntime -c "SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE query LIKE '%pg_sleep(30)%' AND pid <> pg_backend_pid()" >/dev/null
wait "$HOLDER" 2>/dev/null || true
node "$MIGRATE" up --database-url "$(url noruntime)" --to 0004 | tail -1
[ "$(psql_db noruntime -tAc "SELECT COUNT(*) FROM information_schema.columns WHERE table_name = 'portfolio_value_snapshots' AND column_name = 'total_value_dec'")" = "1" ] \
  && echo "  OK   스냅샷 표가 없던 DB 에 표와 새 컬럼이 생김" || { echo "  FAIL 스냅샷 표 생성" >&2; exit 1; }
echo "-- 필요한 표가 없는 DB(users·holdings 만): 사전 검사에서 멈추고 아무것도 안 바뀜"
docker exec "$CONTAINER" createdb -U "$DB_USER" bare
psql_db bare -c "CREATE TABLE users (id UUID PRIMARY KEY DEFAULT gen_random_uuid()); CREATE TABLE holdings (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), shares INTEGER, current_price INTEGER)"
node "$CHECK" capture --database-url "$(url bare)" 2>&1 | grep -E "사전 검사" | sed "s/^/   capture 출력(기대: 사전 검사 실패) /" | awk '{print substr($0, 1, 200)}' || true
expect_exit 1 "필요한 표가 없는 DB" node "$MIGRATE" up --database-url "$(url bare)" --to 0004
[ "$(psql_db bare -tAc "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public'")" = "2" ] \
  && echo "  OK   사전 검사 실패 뒤 표 2개 그대로(이력 표도 없음)" || { echo "  FAIL 사전 검사 실패 뒤 바뀐 것이 있다" >&2; exit 1; }
echo "-- 새 컬럼 이름이 다른 타입으로 이미 있는 DB: 사전 검사에서 멈춤"
docker exec "$CONTAINER" createdb -U "$DB_USER" wrongtype
git -C "$ROOT" show "$BASE_REF:neon-schema.sql" | psql_db wrongtype 2>&1 | { grep -v NOTICE || true; }
psql_db wrongtype -c "ALTER TABLE holdings ADD COLUMN shares_dec INTEGER"
expect_exit 1 "새 컬럼 타입이 다른 DB" node "$MIGRATE" up --database-url "$(url wrongtype)" --to 0004

step "(아) 0002 — 배당 같은 종목·같은 날 여러 건"
UP2_SQL="$ROOT/scripts/migrations/0002_dividends_multiple_per_day.up.sql"
q() { psql_db legacy -tAc "$1"; }
check_eq() { # 설명, 실제, 기대
  if [ "$2" = "$3" ]; then echo "  OK   $1"; else echo "  FAIL $1: $2 (기대 $3)" >&2; exit 1; fi
}
dump_schema legacy > "$WORK/schema-before-0002.sql"
echo "-- 0002 기준값 기록(읽기 전용) — 0001 이 적용된 DB 라 0001 사전 점검은 건너뛰고 0002 사전 점검만 보인다"
node "$CHECK" capture --database-url "$LEGACY_URL" --out "$WORK/before-0002.json" | sed -n '/^사전 점검/,$p'
node "$CHECK" capture --database-url "$LEGACY_URL" | grep -qE "^ +(WARN|FAIL) " && { echo "  FAIL 0002 기준값 기록에 경고가 있다" >&2; exit 1; } || echo "  OK   0002 기준값 기록에 경고 없음"
DIV_SUM_BEFORE="$(q "SELECT COUNT(*) || ':' || COALESCE(md5(string_agg(id::text || amount || date || COALESCE(memo, '') || amount_dec, ',' ORDER BY id)), '-') FROM dividends")"
node "$MIGRATE" up --database-url "$LEGACY_URL" --dry-run --to 0002
node "$MIGRATE" up --database-url "$LEGACY_URL" --to 0002
node "$MIGRATE" status --database-url "$LEGACY_URL"
node "$CHECK" check --database-url "$LEGACY_URL" --before "$WORK/before-0002.json" --expect applied | grep -E "FAIL|행 수와|집계\(옛" || true
node "$CHECK" check --database-url "$LEGACY_URL" --before "$WORK/before-0002.json" --expect applied >/dev/null \
  && echo "  OK   0002 뒤에도 모든 표의 행 수·0002 전 컬럼 전체 체크섬·집계·새 컬럼 = 옛 값이 같다" \
  || { echo "  FAIL 0002 전후 비교" >&2; exit 1; }
check_eq "배당 행·금액·날짜·메모 체크섬이 0002 전과 같다" "$(q "SELECT COUNT(*) || ':' || COALESCE(md5(string_agg(id::text || amount || date || COALESCE(memo, '') || amount_dec, ',' ORDER BY id)), '-') FROM dividends")" "$DIV_SUM_BEFORE"
check_eq "기존 배당의 source·source_key 는 모두 NULL(지어낸 출처 없음)" "$(q "SELECT COUNT(*) FROM dividends WHERE source IS NOT NULL OR source_key IS NOT NULL")" "0"
check_eq "UNIQUE (holding_id, date) 제약이 없다" "$(q "SELECT COUNT(*) FROM pg_constraint WHERE conrelid = 'dividends'::regclass AND contype = 'u'")" "0"
check_eq "중복 방지 유니크 인덱스·조회 인덱스가 있다" "$(q "SELECT COUNT(*) FROM pg_indexes WHERE tablename = 'dividends' AND indexname IN ('idx_dividends_source_key', 'idx_dividends_holding_date')")" "2"
echo "-- 0002 up SQL 을 도구 없이 한 번 더 실행(재실행 안전)"
{ echo "SET client_min_messages = warning;"; echo "BEGIN;"; cat "$UP2_SQL"; echo "COMMIT;"; } | psql_db legacy
check_eq "재실행 뒤에도 배당 체크섬 같음" "$(q "SELECT COUNT(*) || ':' || COALESCE(md5(string_agg(id::text || amount || date || COALESCE(memo, '') || amount_dec, ',' ORDER BY id)), '-') FROM dividends")" "$DIV_SUM_BEFORE"
echo "-- (빈 DB 와의 스키마 비교는 0004 까지 적용한 뒤 (차)에서 한다)"
echo "-- 0002 를 적용한 DB 의 사본(routes2)에서 실제 API 라우트 호출(ROUTES_REF 코드의 0002 뒤 경로)"
echo "   (ROUTES_REF 코드는 0004 의 새 컬럼을 읽고 쓰므로 사본에만 남은 마이그레이션(0003·0004)을 먼저 적용한다 — 배포 순서와 같다)"
docker exec "$CONTAINER" createdb -U "$DB_USER" -T legacy routes2
node "$MIGRATE" up --database-url "$(url routes2)" --to 0004 | tail -1
routes_test routes2
docker exec "$CONTAINER" dropdb -U "$DB_USER" routes2
echo "-- 같은 종목·같은 날 배당이 2건이면 down 이 멈춘다(도구·psql 직접 모두, 아무것도 안 바뀜)"
DUP_ID="$(q "INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date, memo, source)
  SELECT user_id, account_id, holding_id, 1, 1, date, '같은 날 두 번째', 'manual' FROM dividends ORDER BY id LIMIT 1 RETURNING id" | head -1)"
[ -n "$DUP_ID" ] || { echo "  FAIL 시드에 배당이 없다" >&2; exit 1; }
expect_exit 1 "같은 날 배당 2건일 때 down 0002 거부" node "$MIGRATE" down 0002 --database-url "$LEGACY_URL"
expect_exit 3 "같은 날 배당 2건일 때 psql 직접 down 거부" \
  docker exec -i "$CONTAINER" psql -U "$DB_USER" -d legacy -v ON_ERROR_STOP=1 -q -1 -f - < "$ROOT/scripts/migrations/0002_dividends_multiple_per_day.down.sql"
check_eq "거부 뒤 컬럼·이력 그대로" "$(q "SELECT (SELECT COUNT(*) FROM information_schema.columns WHERE table_name = 'dividends' AND column_name IN ('source', 'source_key')) || '/' || (SELECT COUNT(*) FROM schema_migrations WHERE version = '0002')")" "2/1"
q "DELETE FROM dividends WHERE id = '$DUP_ID'" >/dev/null
echo "-- 정상 down 0002"
node "$MIGRATE" down 0002 --database-url "$LEGACY_URL" --dry-run
node "$MIGRATE" down 0002 --database-url "$LEGACY_URL"
dump_schema legacy > "$WORK/schema-after-down-0002.sql"
if diff -u "$WORK/schema-before-0002.sql" "$WORK/schema-after-down-0002.sql"; then
  echo "  OK   down 0002 뒤 스키마 = 0002 전 스키마 (pg_dump 동일)"
else
  echo "  FAIL down 0002 뒤 스키마가 0002 전과 다르다" >&2
  exit 1
fi
check_eq "down 0002 뒤 배당 체크섬 같음" "$(q "SELECT COUNT(*) || ':' || COALESCE(md5(string_agg(id::text || amount || date || COALESCE(memo, '') || amount_dec, ',' ORDER BY id)), '-') FROM dividends")" "$DIV_SUM_BEFORE"
node "$CHECK" check --database-url "$LEGACY_URL" --before "$WORK/before-0002.json" --expect applied | tail -1
echo "-- down 뒤 다시 up"
node "$MIGRATE" up --database-url "$LEGACY_URL" --to 0002 | tail -1
check_eq "다시 up 뒤 UNIQUE 없음·새 컬럼 있음" "$(q "SELECT (SELECT COUNT(*) FROM pg_constraint WHERE conrelid = 'dividends'::regclass AND contype = 'u') || '/' || (SELECT COUNT(*) FROM information_schema.columns WHERE table_name = 'dividends' AND column_name = 'source_key')")" "0/1"

step "(자) 0003 — 외화 행의 옛 INTEGER 컬럼 NULL 허용(원화 행은 CHECK 로 값 유지)"
UP3_SQL="$ROOT/scripts/migrations/0003_legacy_columns_nullable.up.sql"
DOWN3_SQL="$ROOT/scripts/migrations/0003_legacy_columns_nullable.down.sql"
# 7개 표의 옛 컬럼·새 컬럼·통화 전체 체크섬 — 0003 은 행 값을 바꾸지 않아야 한다
legacy_sum() {
  q "SELECT string_agg(t, '|') FROM (
       SELECT 'h' || COUNT(*) || ':' || COALESCE(md5(string_agg(id::text || shares || '/' || current_price || '/' || shares_dec || '/' || current_price_dec || currency_code, ',' ORDER BY id)), '-') AS t FROM holdings
       UNION ALL SELECT 'cb' || COUNT(*) || ':' || COALESCE(md5(string_agg(id::text || total_cost || '/' || total_shares || '/' || total_cost_dec || '/' || COALESCE(total_settled_krw::text, '-'), ',' ORDER BY id)), '-') FROM cost_basis
       UNION ALL SELECT 'pr' || COUNT(*) || ':' || COALESCE(md5(string_agg(id::text || total_spent || '/' || total_spent_dec, ',' ORDER BY id)), '-') FROM purchase_records
       UNION ALL SELECT 'pi' || COUNT(*) || ':' || COALESCE(md5(string_agg(id::text || quantity || '/' || price_at_purchase || '/' || cost || '/' || amount_dec, ',' ORDER BY id)), '-') FROM purchase_items
       UNION ALL SELECT 'si' || COUNT(*) || ':' || COALESCE(md5(string_agg(id::text || quantity || '/' || price || '/' || quantity_dec, ',' ORDER BY id)), '-') FROM sell_items
       UNION ALL SELECT 'd' || COUNT(*) || ':' || COALESCE(md5(string_agg(id::text || amount || '/' || amount_dec || amount_basis, ',' ORDER BY id)), '-') FROM dividends
       UNION ALL SELECT 'ch' || COUNT(*) || ':' || COALESCE(md5(string_agg(id::text || shares || '/' || avg_price || '/' || current_price || '/' || shares_dec, ',' ORDER BY id)), '-') FROM child_holdings
     ) s"
}
NULLABLE_SQL="SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = 'public' AND is_nullable = 'YES' AND (table_name, column_name) IN (('holdings','shares'),('holdings','current_price'),('cost_basis','total_cost'),('cost_basis','total_shares'),('purchase_records','total_spent'),('purchase_items','quantity'),('purchase_items','price_at_purchase'),('purchase_items','cost'),('sell_items','quantity'),('sell_items','price'),('dividends','amount'),('child_holdings','shares'),('child_holdings','avg_price'),('child_holdings','current_price'))"
CHECKS_SQL="SELECT COUNT(*) FROM pg_constraint WHERE conname LIKE '%_legacy_values_present' AND contype = 'c'"
dump_schema legacy > "$WORK/schema-before-0003.sql"
LEGACY_SUM_BEFORE="$(legacy_sum)"
check_eq "0003 전: 옛 컬럼 NULL 허용 0개·CHECK 0개" "$(q "$NULLABLE_SQL")/$(q "$CHECKS_SQL")" "0/0"
node "$MIGRATE" up --database-url "$LEGACY_URL" --dry-run --to 0003
node "$MIGRATE" up --database-url "$LEGACY_URL" --to 0003
node "$MIGRATE" status --database-url "$LEGACY_URL"
check_eq "0003 뒤 7개 표 옛·새 컬럼·통화 체크섬이 0003 전과 같다(행 값 그대로)" "$(legacy_sum)" "$LEGACY_SUM_BEFORE"
check_eq "옛 컬럼 14개 NULL 허용·원화 행 CHECK 7개" "$(q "$NULLABLE_SQL")/$(q "$CHECKS_SQL")" "14/7"
check_eq "기존 행은 모두 원화·옛 값 있음" "$(q "SELECT COUNT(*) FROM holdings WHERE currency_code <> mc_legacy_currency_code() OR shares IS NULL")" "0"
node "$CHECK" check --database-url "$LEGACY_URL" --before "$WORK/before-0002.json" --expect applied >/dev/null \
  && echo "  OK   0003 뒤에도 0002 기준값(행 수·컬럼 체크섬·집계·새 컬럼 = 옛 값)과 같다" \
  || { echo "  FAIL 0003 뒤 0002 기준값 비교" >&2; exit 1; }
expect_exit 1 "원화 행의 옛 컬럼을 NULL 로 바꾸면 CHECK 로 거절" \
  psql_db legacy -c "UPDATE holdings SET shares = NULL WHERE id = (SELECT id FROM holdings ORDER BY id LIMIT 1)"
expect_exit 1 "원화 배당의 옛 amount NULL INSERT 거절" \
  psql_db legacy -c "INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date) SELECT user_id, account_id, id, NULL, 1, '2026-12-01' FROM holdings ORDER BY id LIMIT 1"
echo "-- 0003 up SQL 을 도구 없이 한 번 더 실행(재실행 안전)"
{ echo "SET client_min_messages = warning;"; echo "BEGIN;"; cat "$UP3_SQL"; echo "COMMIT;"; } | psql_db legacy
check_eq "재실행 뒤에도 체크섬·NULL 허용·CHECK 그대로" "$(legacy_sum)|$(q "$NULLABLE_SQL")/$(q "$CHECKS_SQL")" "$LEGACY_SUM_BEFORE|14/7"
echo "-- 외화 행(옛 컬럼 NULL)이 있으면 down 이 멈춘다(도구·psql 직접 모두, 아무것도 안 바뀜)"
USD_ID="$(q "INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares, current_price, shares_dec, current_price_dec, currency_code)
  SELECT user_id, account_id, 'VERIFY0003', '검증용 외화', '해외주식', '해외주식', NULL, NULL, 0.5, 210.5, 'USD' FROM holdings ORDER BY id LIMIT 1 RETURNING id" | head -1)"
[ -n "$USD_ID" ] || { echo "  FAIL 검증용 외화 행을 넣지 못했다" >&2; exit 1; }
expect_exit 1 "외화 행이 있을 때 down 0003 거부" node "$MIGRATE" down 0003 --database-url "$LEGACY_URL"
expect_exit 3 "외화 행이 있을 때 psql 직접 down 거부" \
  docker exec -i "$CONTAINER" psql -U "$DB_USER" -d legacy -v ON_ERROR_STOP=1 -q -1 -f - < "$DOWN3_SQL"
check_eq "거부 뒤 NULL 허용·CHECK·이력 그대로" "$(q "$NULLABLE_SQL")/$(q "$CHECKS_SQL")/$(q "SELECT COUNT(*) FROM schema_migrations WHERE version = '0003'")" "14/7/1"
q "DELETE FROM holdings WHERE id = '$USD_ID'" >/dev/null
echo "-- 정상 down 0003"
node "$MIGRATE" down 0003 --database-url "$LEGACY_URL" --dry-run
node "$MIGRATE" down 0003 --database-url "$LEGACY_URL"
dump_schema legacy > "$WORK/schema-after-down-0003.sql"
if diff -u "$WORK/schema-before-0003.sql" "$WORK/schema-after-down-0003.sql"; then
  echo "  OK   down 0003 뒤 스키마 = 0003 전 스키마 (pg_dump 동일)"
else
  echo "  FAIL down 0003 뒤 스키마가 0003 전과 다르다" >&2
  exit 1
fi
check_eq "down 0003 뒤 체크섬 같음·NULL 허용 0개·CHECK 0개" "$(legacy_sum)|$(q "$NULLABLE_SQL")/$(q "$CHECKS_SQL")" "$LEGACY_SUM_BEFORE|0/0"
echo "-- down 뒤 다시 up"
node "$MIGRATE" up --database-url "$LEGACY_URL" --to 0003 | tail -1
check_eq "다시 up 뒤 NULL 허용 14개·CHECK 7개·체크섬 같음" "$(q "$NULLABLE_SQL")/$(q "$CHECKS_SQL")|$(legacy_sum)" "14/7|$LEGACY_SUM_BEFORE"

step "(차) 0004 — 거래 당시 환율 원가·매수 후 평가액 환율 누락 표시(추가 전용, 기존 행 NULL)"
UP4_SQL="$ROOT/scripts/migrations/0004_trade_fx_cost_and_value_fx_missing.up.sql"
DOWN4_SQL="$ROOT/scripts/migrations/0004_trade_fx_cost_and_value_fx_missing.down.sql"
NEW4_SQL="SELECT COUNT(*) || '/' || COUNT(*) FILTER (WHERE is_nullable = 'YES' AND column_default IS NULL) FROM information_schema.columns WHERE table_schema = 'public' AND (table_name, column_name) IN (('cost_basis','total_cost_at_trade_fx_krw'),('sell_items','removed_cost_at_trade_fx_krw'),('purchase_records','fx_missing'))"
dump_schema legacy > "$WORK/schema-before-0004.sql"
LEGACY_SUM_BEFORE4="$(legacy_sum)"
VALUE_AFTER_SUM="$(q "SELECT COUNT(*) || ':' || COALESCE(md5(string_agg(id::text || total_value_after, ',' ORDER BY id)), '-') FROM purchase_records")"
check_eq "0004 전: 새 컬럼 없음" "$(q "$NEW4_SQL")" "0/0"
node "$MIGRATE" up --database-url "$LEGACY_URL" --dry-run --to 0004
node "$MIGRATE" up --database-url "$LEGACY_URL" --to 0004
node "$MIGRATE" status --database-url "$LEGACY_URL"
check_eq "0004 뒤 새 컬럼 3개 · 모두 NULL 허용·DEFAULT 없음" "$(q "$NEW4_SQL")" "3/3"
check_eq "0004 뒤 7개 표 체크섬·매수 후 평가액 그대로" "$(legacy_sum)|$(q "SELECT COUNT(*) || ':' || COALESCE(md5(string_agg(id::text || total_value_after, ',' ORDER BY id)), '-') FROM purchase_records")" "$LEGACY_SUM_BEFORE4|$VALUE_AFTER_SUM"
check_eq "기존 행의 새 컬럼은 모두 NULL" "$(q "SELECT (SELECT COUNT(*) FROM cost_basis WHERE total_cost_at_trade_fx_krw IS NOT NULL) + (SELECT COUNT(*) FROM sell_items WHERE removed_cost_at_trade_fx_krw IS NOT NULL) + (SELECT COUNT(*) FROM purchase_records WHERE fx_missing IS NOT NULL)")" "0"
echo "-- 0004 up SQL 을 도구 없이 한 번 더 실행(재실행 안전)"
{ echo "SET client_min_messages = warning;"; echo "BEGIN;"; cat "$UP4_SQL"; echo "COMMIT;"; } | psql_db legacy
check_eq "재실행 뒤에도 체크섬·새 컬럼 그대로" "$(legacy_sum)|$(q "$NEW4_SQL")" "$LEGACY_SUM_BEFORE4|3/3"
echo "-- 빈 DB 에 base.sql + 실행기 up --to 0004 를 두 번 돌린 것과 스키마 비교(pg_dump, 0001+0002+0003+0004)"
docker exec "$CONTAINER" createdb -U "$DB_USER" fresh
FRESH_URL="$(url fresh)" node "$ROOT/scripts/schema/bootstrap.mjs" --database-url-env FRESH_URL --to 0004 | tail -1
FRESH_URL="$(url fresh)" node "$ROOT/scripts/schema/bootstrap.mjs" --database-url-env FRESH_URL --to 0004 | tail -1
dump_schema legacy > "$WORK/schema-migrated.sql"
dump_schema fresh > "$WORK/schema-fresh.sql"
if diff -u "$WORK/schema-migrated.sql" "$WORK/schema-fresh.sql"; then
  echo "  OK   옛 스키마+마이그레이션(0001·0002·0003·0004) = 빈 DB base.sql+up --to 0004 (pg_dump $(wc -l < "$WORK/schema-fresh.sql")줄 동일)"
else
  echo "  FAIL 옛 스키마+마이그레이션과 빈 DB base.sql+up --to 0004 의 스키마가 다르다" >&2
  exit 1
fi
echo "-- 0004 를 적용한 DB 의 사본(routes4)에서 실제 API 라우트 호출(ROUTES_REF 코드, 기능 플래그 꺼짐)"
docker exec "$CONTAINER" createdb -U "$DB_USER" -T legacy routes4
routes_test routes4
echo "-- 사본(routes4)에서: 검사 전에 쓰기 잠금을 잡는다 — 커밋 전 동시 쓰기(fx_missing = true)가 있으면 기다리다 lock_timeout(종료 3),"
echo "   그 쓰기가 커밋된 뒤에는 검사가 보고 거부(종료 1). 잠금이 없으면 검사가 0행을 보고 통과한 뒤 DROP 이 커밋을 기다렸다 지웠다."
docker exec "$CONTAINER" psql -U "$DB_USER" -d routes4 -q -c "BEGIN; UPDATE purchase_records SET fx_missing = true WHERE id = (SELECT id FROM purchase_records ORDER BY id LIMIT 1); SELECT pg_sleep(4); COMMIT;" >/dev/null &
WRITER=$!
sleep 1
expect_exit 3 "커밋 전 동시 쓰기가 있으면 down 0004 가 잠금을 기다리다 멈춘다" node "$MIGRATE" down 0004 --database-url "$(url routes4)" --lock-timeout 1s
wait "$WRITER"
expect_exit 1 "그 쓰기가 커밋된 뒤 down 0004 거부" node "$MIGRATE" down 0004 --database-url "$(url routes4)"
check_eq "동시 쓰기 뒤 새 컬럼·이력 그대로" "$(psql_db routes4 -tAc "$NEW4_SQL")/$(psql_db routes4 -tAc "SELECT COUNT(*) FROM schema_migrations WHERE version = '0004'")" "3/3/1"
psql_db routes4 -c "UPDATE purchase_records SET fx_missing = NULL"
echo "-- 사본(routes4)에서: 새 컬럼에 값이 있으면 down 이 멈춘다(도구·psql 직접), fx_missing = false 는 통과, --force-discard-new-data 로만 지운다"
psql_db routes4 -c "UPDATE purchase_records SET fx_missing = true WHERE id = (SELECT id FROM purchase_records ORDER BY id LIMIT 1)"
expect_exit 1 "fx_missing = true 가 있을 때 down 0004 거부" node "$MIGRATE" down 0004 --database-url "$(url routes4)"
expect_exit 3 "fx_missing = true 가 있을 때 psql 직접 down 거부" \
  docker exec -i "$CONTAINER" psql -U "$DB_USER" -d routes4 -v ON_ERROR_STOP=1 -q -1 -f - < "$DOWN4_SQL"
psql_db routes4 -c "UPDATE purchase_records SET fx_missing = false"
psql_db routes4 -c "UPDATE cost_basis SET total_cost_at_trade_fx_krw = 1000 WHERE id = (SELECT id FROM cost_basis ORDER BY id LIMIT 1)"
expect_exit 1 "거래 당시 환율 원가가 있을 때 down 0004 거부" node "$MIGRATE" down 0004 --database-url "$(url routes4)"
check_eq "거부 뒤 새 컬럼·이력 그대로" "$(psql_db routes4 -tAc "$NEW4_SQL")/$(psql_db routes4 -tAc "SELECT COUNT(*) FROM schema_migrations WHERE version = '0004'")" "3/3/1"
node "$MIGRATE" down 0004 --database-url "$(url routes4)" --force-discard-new-data | tail -1
check_eq "--force-discard-new-data 뒤 새 컬럼 없음" "$(psql_db routes4 -tAc "$NEW4_SQL")" "0/0"
docker exec "$CONTAINER" dropdb -U "$DB_USER" routes4
echo "-- 정상 down 0004 (fx_missing = false 뿐이면 잃는 정보가 없어 통과)"
psql_db legacy -c "UPDATE purchase_records SET fx_missing = false WHERE id = (SELECT id FROM purchase_records ORDER BY id LIMIT 1)"
node "$MIGRATE" down 0004 --database-url "$LEGACY_URL" --dry-run
node "$MIGRATE" down 0004 --database-url "$LEGACY_URL"
dump_schema legacy > "$WORK/schema-after-down-0004.sql"
if diff -u "$WORK/schema-before-0004.sql" "$WORK/schema-after-down-0004.sql"; then
  echo "  OK   down 0004 뒤 스키마 = 0004 전 스키마 (pg_dump 동일)"
else
  echo "  FAIL down 0004 뒤 스키마가 0004 전과 다르다" >&2
  exit 1
fi
check_eq "down 0004 뒤 체크섬 같음·새 컬럼 없음" "$(legacy_sum)|$(q "$NEW4_SQL")" "$LEGACY_SUM_BEFORE4|0/0"
echo "-- down 뒤 다시 up"
node "$MIGRATE" up --database-url "$LEGACY_URL" --to 0004 | tail -1
check_eq "다시 up 뒤 새 컬럼 3개·체크섬 같음" "$(q "$NEW4_SQL")|$(legacy_sum)" "3/3|$LEGACY_SUM_BEFORE4"

echo
echo "모든 검증 통과"
