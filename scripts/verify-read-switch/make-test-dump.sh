#!/usr/bin/env bash
# 동등성 검증용 테스트 데이터 덤프 만들기 — 운영 DB·운영 백업을 쓰지 않는다.
#   일회용 postgres:17 에 scripts/schema/base.sql(마이그레이션 전 기본 스키마)을 만들고 scripts/migrate.mjs 로 0001~ 을 적용한 뒤
#   test-data.sql(원화만 있는 사용자 + 원화·USD 보유 사용자 + 자녀 보유)을 넣어 pg_dump custom 형식으로 OUT 에 쓴다.
#
#   ./scripts/verify-read-switch/make-test-dump.sh /tmp/test-data.dump
#   BASE_REF=<기준 커밋> ./scripts/verify-read-switch/run.sh /tmp/test-data.dump
set -euo pipefail

OUT="${1:?덤프를 쓸 경로가 필요합니다}"
PORT="${SEED_PORT:-55532}"
CONTAINER="${SEED_CONTAINER:-mc-equiv-seed}"
ROOT="$(git rev-parse --show-toplevel)"
PASS="$(openssl rand -hex 12)"
DIR="$(cd "$(dirname "$0")" && pwd)"

cleanup() { docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup
docker run -d --rm --name "$CONTAINER" -e POSTGRES_PASSWORD="$PASS" -e POSTGRES_DB=seed \
  -p "127.0.0.1:${PORT}:5432" postgres:17 >/dev/null
for _ in $(seq 1 60); do
  docker exec "$CONTAINER" psql -U postgres -d seed -Atc "select 1" >/dev/null 2>&1 && break
  sleep 2
done
sleep 2

# base.sql = 마이그레이션 전 스키마(예전 neon-schema.sql 18절 앞까지를 고정한 것)
docker exec -i -e PGOPTIONS="-c client_min_messages=warning" "$CONTAINER" psql -q -v ON_ERROR_STOP=1 -U postgres -d seed <"$ROOT/scripts/schema/base.sql" >/dev/null
export SEED_DB_URL="postgres://postgres:${PASS}@127.0.0.1:${PORT}/seed"
# 기준 코드(BASE_REF, PR-1 시절)는 옛 INTEGER 컬럼을 읽고 쓴다 — 0007(옛 컬럼 삭제) 전 0006 까지만 올린다(MIGRATE_TO 로 바꿀 수 있다).
node "$ROOT/scripts/migrate.mjs" up --to "${MIGRATE_TO:-0006}" --database-url-env SEED_DB_URL | tail -2
docker exec -i "$CONTAINER" psql -q -v ON_ERROR_STOP=1 -U postgres -d seed <"$DIR/test-data.sql" >/dev/null
docker exec "$CONTAINER" psql -U postgres -d seed -Atc \
  "SELECT 'users=' || (SELECT count(*) FROM users) || ' holdings=' || (SELECT count(*) FROM holdings)
          || ' foreign=' || (SELECT count(*) FROM holdings WHERE currency_code <> mc_legacy_currency_code())"
docker exec "$CONTAINER" pg_dump -Fc -U postgres -d seed -f /tmp/seed.dump
docker cp "$CONTAINER:/tmp/seed.dump" "$OUT"
echo "덤프: $OUT"
