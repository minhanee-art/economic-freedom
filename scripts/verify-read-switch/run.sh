#!/usr/bin/env bash
# 서버 읽기 전환(다중 통화 PR4) 동등성 검증.
#   운영 백업(pg_dump custom)을 로컬 Docker postgres:17 에만 복원하고 아직 없는 마이그레이션을 적용한 뒤,
#   기준 코드(BASE_REF, 기본 origin/main)와 새 코드(HEAD)로 같은 사용자·계좌의 주요 응답을 모아
#   기존 필드가 같은지 비교한다(시각 필드 asOf 제외, 새 필드는 '추가'로만 센다). 값은 출력하지 않고 경로·건수만 낸다.
#   스냅샷 upsert 는 복원본에만 쓴다. 끝나면 컨테이너·임시 트리·출력을 지운다.
#
#   ./scripts/verify-read-switch/run.sh ~/.mc-migrate/prod-before-0002.dump
#
# 비교 대상: GET /api/holdings, /api/dividends, /api/purchases, /api/children/:id/holdings, /api/mobile/portfolio-summary, /api/portfolio-returns (계좌마다),
#   /api/pension/summary, 대시보드·손익·적립 계산 서버 페이지가 클라이언트에 넘기는 props, 리포트 메시지(월간·주간·투자알림).
set -euo pipefail

DUMP="${1:?pg_dump custom 형식 백업 경로가 필요합니다}"
BASE_REF="${BASE_REF:-origin/main}"
PORT="${EQUIV_PORT:-55497}"
CONTAINER="${EQUIV_CONTAINER:-mc-equiv-pg}"
ROOT="$(git rev-parse --show-toplevel)"
WORK="$(mktemp -d)"
PASS="$(openssl rand -hex 12)"
NODE_MODULES="${NODE_MODULES:-$ROOT/node_modules}"
[ -d "$NODE_MODULES" ] || NODE_MODULES="$(cd "$ROOT/../.." && pwd)/node_modules" # worktree 는 상위 저장소의 node_modules

cleanup() {
  docker rm -fv "$CONTAINER" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

docker rm -fv "$CONTAINER" >/dev/null 2>&1 || true
docker run -d --rm --name "$CONTAINER" -e POSTGRES_PASSWORD="$PASS" -e POSTGRES_DB=equiv \
  -p "127.0.0.1:${PORT}:5432" postgres:17 >/dev/null
# 초기화용 임시 서버가 아니라 본 서버가 뜰 때까지 기다린다
for _ in $(seq 1 60); do
  docker exec "$CONTAINER" psql -U postgres -d equiv -Atc "select 1" >/dev/null 2>&1 && break
  sleep 2
done
sleep 2
docker exec "$CONTAINER" psql -U postgres -d equiv -Atc "select 1" >/dev/null

docker cp "$DUMP" "$CONTAINER:/tmp/restore.dump"
# Neon 전용 확장(pg_session_jwt 등) 오류는 무시한다
docker exec "$CONTAINER" pg_restore --no-owner --no-acl -U postgres -d equiv /tmp/restore.dump >/dev/null 2>&1 || true
docker exec "$CONTAINER" rm -f /tmp/restore.dump

export EQUIV_DB_URL="postgres://postgres:${PASS}@127.0.0.1:${PORT}/equiv"
# 기준 코드(BASE_REF, PR-1 시절)는 옛 INTEGER 컬럼을 읽고 쓴다 — 0007(옛 컬럼 삭제) 전 0006 까지만 올린다(MIGRATE_TO 로 바꿀 수 있다).
node "$ROOT/scripts/migrate.mjs" up --to "${MIGRATE_TO:-0006}" --database-url-env EQUIV_DB_URL | tail -3
docker exec "$CONTAINER" psql -U postgres -d equiv -Atc \
  "SELECT 'users=' || (SELECT count(*) FROM users) || ' accounts=' || (SELECT count(*) FROM portfolio_accounts)
          || ' holdings=' || (SELECT count(*) FROM holdings) || ' dividends=' || (SELECT count(*) FROM dividends)
          || ' foreign_holdings=' || (SELECT count(*) FROM holdings WHERE currency_code <> mc_legacy_currency_code())"

for side in base head; do
  ref="$BASE_REF"; [ "$side" = head ] && ref=HEAD
  mkdir -p "$WORK/$side"
  git -C "$ROOT" archive "$ref" | tar -x -C "$WORK/$side"
  cp -al "$NODE_MODULES" "$WORK/$side/node_modules"
  cp "$ROOT/scripts/verify-read-switch/collect.mts" "$WORK/$side/equiv-collect.mts"
  echo "▶ 수집: $side ($(git -C "$ROOT" rev-parse --short "$ref"))"
  # 수집이 실패하면 멈춘다(경고 줄만 걸러 보여 준다)
  if ! (cd "$WORK/$side" && TREE="$PWD" OUT="$WORK/$side.json" \
    node --import tsx --experimental-test-module-mocks equiv-collect.mts >"$WORK/$side.log" 2>&1); then
    grep -v "ExperimentalWarning\|trace-warnings" "$WORK/$side.log" | tail -20 >&2
    echo "수집 실패: $side" >&2
    exit 1
  fi
  grep -v "ExperimentalWarning\|trace-warnings" "$WORK/$side.log" || true
done

# diff 가 있으면 compare.mjs 가 종료 코드 1 → set -e 로 이 스크립트도 실패한다
node "$ROOT/scripts/verify-read-switch/compare.mjs" "$WORK/base.json" "$WORK/head.json"
