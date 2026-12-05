#!/usr/bin/env bash
# 동등성 검증용 테스트 데이터 덤프 만들기 — 운영 DB·운영 백업을 쓰지 않는다.
#   일회용 postgres:17 에 neon-schema.sql 의 기본 스키마(18절 전)를 만들고 scripts/migrate.mjs 로 0001~ 을 적용한 뒤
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

# 18절(다중 통화 기반) 앞까지 = 마이그레이션 전 스키마
LINE="$(grep -n '^-- 18\. 다중 통화 기반' "$ROOT/neon-schema.sql" | cut -d: -f1)"
head -n "$((LINE - 1))" "$ROOT/neon-schema.sql" | docker exec -i -e PGOPTIONS="-c client_min_messages=warning" "$CONTAINER" psql -q -v ON_ERROR_STOP=1 -U postgres -d seed >/dev/null
export SEED_DB_URL="postgres://postgres:${PASS}@127.0.0.1:${PORT}/seed"
node "$ROOT/scripts/migrate.mjs" up --database-url-env SEED_DB_URL | tail -2
docker exec -i "$CONTAINER" psql -q -v ON_ERROR_STOP=1 -U postgres -d seed <"$DIR/test-data.sql" >/dev/null
docker exec "$CONTAINER" psql -U postgres -d seed -Atc \
  "SELECT 'users=' || (SELECT count(*) FROM users) || ' holdings=' || (SELECT count(*) FROM holdings)
          || ' foreign=' || (SELECT count(*) FROM holdings WHERE currency_code <> mc_legacy_currency_code())"
docker exec "$CONTAINER" pg_dump -Fc -U postgres -d seed -f /tmp/seed.dump
docker cp "$CONTAINER:/tmp/seed.dump" "$OUT"
echo "덤프: $OUT"
