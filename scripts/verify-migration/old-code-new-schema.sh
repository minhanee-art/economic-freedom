#!/usr/bin/env bash
# "지금 배포된 옛 코드 × 새 스키마" 조합 검사.
#
#   ./scripts/verify-migration/old-code-new-schema.sh
#
# BASE_REF(기본 efda4c4 — 아래 참고)를 임시 git worktree 로 꺼내고, 그 안의 neon-schema.sql 만 SCHEMA_REF 의 것(0001~0004 포함)으로
# 바꾼 뒤, 옛 코드의 DB 통합 테스트(src/test/*.db.test.ts)를 일회용 Docker Postgres 에서 하나씩 모두 돌린다.
#
# ※ 0001~0004 전용으로 고정한 도구다. 옛 코드의 테스트는 neon-schema.sql 을 "두 번 실행해도 안전한 이어 붙인 본문"으로
#   여러 번 적용한다. 지금 neon-schema.sql 은 빈 DB 전용 생성물(scripts/schema/snapshot.mjs)이라 그렇게 쓸 수 없으므로,
#   마지막으로 손으로 이어 붙여 관리하던 판(SCHEMA_REF, 기본 efda4c4 = 0001~0004 본문)을 꺼내 쓴다.
#   옛 코드(BASE_REF)도 같은 efda4c4 로 고정한다. 그 뒤 코드(origin/main 등)의 테스트는 applyTestSchema(base.sql + 실행기)와
#   생성물 neon-schema.sql 을 기대하므로, 이어 붙인 판으로 바꿔 끼우면 schema-snapshot.db.test.ts 가
#   'relation "schema_migrations" does not exist' 로 실패한다(이 도구의 전제가 깨진다). efda4c4 는 0001~0004 가 운영에 적용될
#   때의 코드이고 테스트가 neon-schema.sql 을 직접 적용하는 마지막 판이다.
#   참고: 0001 이 main 에 들어가기 직전 코드(8a18098)로 돌리면 12개 파일 중 account-delete(표 목록 — 0001 이 새 표를 더함)와
#   import-holdings-concurrency(가져오기 2건)가 실패한다. 그 코드는 0001 전 스키마를 전제로 한 테스트라 이 도구의 비교 대상이 아니다.
# 한 파일이 실패해도 멈추지 않고 끝까지 돌린 뒤 파일별 결과를 요약한다. 임시 worktree·컨테이너는 끝나면 지운다.
# node_modules 는 이 작업 트리의 것을 심볼릭 링크로 쓴다(의존성은 decimal.js 추가 외에 같다).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BASE_REF="${BASE_REF:-efda4c40351481cb9d09efece110bd8e53759d48}"
# neon-schema.sql 이 생성물로 바뀌기 직전 커밋 — 0001~0004 본문을 이어 붙인 마지막 판
SCHEMA_REF="${SCHEMA_REF:-efda4c40351481cb9d09efece110bd8e53759d48}"
CONTAINER="${CONTAINER:-pension-old-code-new-schema}"
PORT="${PORT:-55443}"
DB_NAME="pension_test"
DB_PASS="$(openssl rand -hex 12)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/old-code-new-schema.XXXXXX")"
WT="$TMP/old"

cleanup() {
  docker rm -fv "$CONTAINER" >/dev/null 2>&1 || true
  git -C "$ROOT" worktree remove --force "$WT" >/dev/null 2>&1 || true
  git -C "$ROOT" worktree prune >/dev/null 2>&1 || true
  rm -rf "$TMP"
}
trap cleanup EXIT

git -C "$ROOT" worktree add --detach --quiet "$WT" "$BASE_REF"
git -C "$ROOT" show "$SCHEMA_REF:neon-schema.sql" > "$WT/neon-schema.sql"
ln -s "$ROOT/node_modules" "$WT/node_modules"
echo "옛 코드: $BASE_REF ($(git -C "$WT" rev-parse --short HEAD)), 스키마: $SCHEMA_REF:neon-schema.sql (0001~0004 이어 붙인 판)"

docker rm -fv "$CONTAINER" >/dev/null 2>&1 || true
docker run -d --rm --name "$CONTAINER" -e POSTGRES_PASSWORD="$DB_PASS" -e POSTGRES_DB="$DB_NAME" \
  -p "127.0.0.1:${PORT}:5432" "${PG_IMAGE:-postgres:17}" >/dev/null
for _ in $(seq 1 60); do
  docker exec "$CONTAINER" pg_isready -U postgres -d "$DB_NAME" >/dev/null 2>&1 && break
  sleep 1
done
sleep 2

passed=()
failed=()
for test_file in $(cd "$WT" && ls src/test/*.db.test.ts); do
  docker exec "$CONTAINER" psql -U postgres -d "$DB_NAME" -q -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" >/dev/null 2>&1
  log="$TMP/$(basename "$test_file").log"
  if (cd "$WT" && TEST_DATABASE_URL="postgres://postgres:${DB_PASS}@127.0.0.1:${PORT}/${DB_NAME}" \
      node --import tsx --test --experimental-test-module-mocks "$test_file" >"$log" 2>&1); then
    passed+=("$test_file $(grep -E '^# pass' "$log" | awk '{print $3}')개")
  else
    failed+=("$test_file (pass $(grep -E '^# pass' "$log" | awk '{print $3}'), fail $(grep -E '^# fail' "$log" | awk '{print $3}'))")
    echo "✗ $test_file"
    grep -E '^not ok|^\s+(error|expected|actual):' "$log" | head -12 | sed 's/^/    /'
  fi
done

echo
echo "통과 ${#passed[@]}개 파일:"
for item in "${passed[@]}"; do echo "  ✓ $item"; done
echo "실패 ${#failed[@]}개 파일:"
for item in "${failed[@]}"; do echo "  ✗ $item"; done
[ "${#failed[@]}" -eq 0 ]
