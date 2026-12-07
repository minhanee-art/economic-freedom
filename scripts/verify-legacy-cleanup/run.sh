#!/usr/bin/env bash
# 옛 INTEGER 컬럼 정리 PR-3b 교차 검증 — 운영 DB·운영 백업을 쓰지 않는다(일회용 postgres:17, 테스트 사용자만).
#   기준 코드(BASE_REF, 기본 origin/main = PR-1: 옛 컬럼에 L(새)를 함께 쓴다)와 새 코드(HEAD = PR-3b: 옛 컬럼을 쓰지 않는다)를
#   git archive 로 따로 풀어, 같은 DB 에서 실제 라우트 코드로 같은 원화 쓰기 순서(writes.mts)를 실행한다.
#
#   1) 새 값 동등성: 빈 DB(base.sql + 실행기 up = 0006)에 기준 코드로 쓰기 → *_dec 상태·응답 저장. 다시 빈 DB 에 새 코드로 같은 쓰기 →
#      *_dec 상태·응답이 기준과 같아야 한다(diff 0). 새 코드가 만든 원화 행의 옛 컬럼은 NULL 이어야 한다.
#   2) 롤백(계획 §3-4·§5-2): 1) 의 새 코드가 쓴 DB(옛 NULL 원화 행 있음)에 0006 down → 성공하고 원화 옛 = ROUND(새)(불일치 0),
#      CHECK 7개. 그 상태에서 기준 코드(PR-1)로 기존 행 위에 다시 쓰기(ROUND=2) → 모두 기대한 상태 코드, 원화 옛 = ROUND(새) 유지.
#   3) 다시 앞으로: 0006 up → 새 코드로 다시 쓰기(ROUND=3) → 모두 기대한 상태 코드.
#   끝나면 컨테이너·임시 트리·출력을 지운다. 실패하면 종료 코드 1.
#
#   ./scripts/verify-legacy-cleanup/run.sh
#   BASE_REF=<기준 커밋> VLC_PORT=… VLC_CONTAINER=… ./scripts/verify-legacy-cleanup/run.sh
set -euo pipefail

BASE_REF="${BASE_REF:-origin/main}"
PORT="${VLC_PORT:-55541}"
CONTAINER="${VLC_CONTAINER:-mc-verify-legacy-cleanup}"
ROOT="$(git rev-parse --show-toplevel)"
DIR="$ROOT/scripts/verify-legacy-cleanup"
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
docker run -d --rm --name "$CONTAINER" -e POSTGRES_PASSWORD="$PASS" -e POSTGRES_DB=vlc \
  -p "127.0.0.1:${PORT}:5432" postgres:17 >/dev/null
for _ in $(seq 1 60); do
  docker exec "$CONTAINER" pg_isready -h 127.0.0.1 -U postgres -d vlc >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$CONTAINER" pg_isready -h 127.0.0.1 -U postgres -d vlc >/dev/null
export VLC_DB_URL="postgres://postgres:${PASS}@127.0.0.1:${PORT}/vlc"

fresh_db() {
  docker exec "$CONTAINER" psql -q -U postgres -d vlc -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" >/dev/null 2>&1
  docker exec -i -e PGOPTIONS="-c client_min_messages=warning" "$CONTAINER" psql -q -v ON_ERROR_STOP=1 -U postgres -d vlc \
    <"$ROOT/scripts/schema/base.sql" >/dev/null
  node "$ROOT/scripts/migrate.mjs" up --database-url-env VLC_DB_URL >/dev/null
}

for side in base head; do
  ref="$BASE_REF"; [ "$side" = head ] && ref=HEAD
  mkdir -p "$WORK/$side"
  git -C "$ROOT" archive "$ref" | tar -x -C "$WORK/$side"
  cp -al "$NODE_MODULES" "$WORK/$side/node_modules"
  cp "$DIR/writes.mts" "$WORK/$side/vlc-writes.mts"
  echo "트리 $side: $(git -C "$ROOT" rev-parse --short "$ref")"
done

# writes <side> <round> <out>
writes() {
  if ! (cd "$WORK/$1" && TREE="$PWD" ROUND="$2" OUT="$3" \
    node --import tsx --experimental-test-module-mocks vlc-writes.mts >"$3.log" 2>&1); then
    grep -v "ExperimentalWarning\|trace-warnings" "$3.log" | tail -20 >&2
    echo "쓰기 실패: $1 ROUND=$2" >&2
    exit 1
  fi
  grep -v "ExperimentalWarning\|trace-warnings" "$3.log" || true
}
state() { (cd "$ROOT" && node "$DIR/state.mjs" "$1" "$2"); }
# expect <legacy.json> <node 식(s = 상태)> <설명>
expect() {
  node -e "const s = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); if (!(${2})) { console.error('실패: ' + process.argv[2] + ' — ' + JSON.stringify(s.total) + ' version=' + s.version + ' checks=' + s.checks); process.exit(1); } console.log('통과: ' + process.argv[2] + ' — ' + JSON.stringify(s.total) + ' version=' + s.version + ' checks=' + s.checks);" "$1" "$3"
}

echo "▶ 1) 새 값 동등성(같은 쓰기 순서, 빈 DB 에서 기준 코드 vs 새 코드)"
fresh_db
writes base 1 "$WORK/base-writes.json"
state dec "$WORK/base-dec.json"
state legacy "$WORK/base-legacy.json"
expect "$WORK/base-legacy.json" "s.total.krw_rows > 0 && s.total.krw_mismatch === 0" "기준 코드: 원화 옛 = ROUND(새)"
fresh_db
writes head 1 "$WORK/head-writes.json"
state dec "$WORK/head-dec.json"
state legacy "$WORK/head-legacy.json"
expect "$WORK/head-legacy.json" "s.total.krw_rows > 0 && s.total.krw_null === s.total.krw_rows && s.total.foreign_not_null === 0" "새 코드: 원화 행 옛 컬럼 전부 NULL"
node "$DIR/compare.mjs" "$WORK/base-dec.json" "$WORK/head-dec.json" "새 컬럼(*_dec) 상태"
node "$DIR/compare.mjs" "$WORK/base-writes.json" "$WORK/head-writes.json" "쓰기 응답"

echo "▶ 2) 롤백: 새 코드가 만든 행(옛 NULL)이 있는 DB 에서 0006 down → 기준 코드(PR-1) 쓰기"
node "$ROOT/scripts/migrate.mjs" down 0006 --database-url-env VLC_DB_URL | tail -2
state legacy "$WORK/down-legacy.json"
expect "$WORK/down-legacy.json" "s.version === '0005' && s.checks === 7 && s.total.krw_mismatch === 0 && s.total.krw_null === 0" "0006 down 되채우기: 원화 옛 = ROUND(새), CHECK 7"
writes base 2 "$WORK/base-writes-2.json"
state legacy "$WORK/base2-legacy.json"
expect "$WORK/base2-legacy.json" "s.version === '0005' && s.total.krw_mismatch === 0 && s.total.krw_null === 0" "0006 down 뒤 기준 코드 쓰기: 원화 옛 = ROUND(새) 유지"

echo "▶ 3) 다시 앞으로: 0006 up → 새 코드 쓰기"
node "$ROOT/scripts/migrate.mjs" up --database-url-env VLC_DB_URL | tail -1
writes head 3 "$WORK/head-writes-3.json"
state legacy "$WORK/head3-legacy.json"
expect "$WORK/head3-legacy.json" "s.version === '0006' && s.checks === 0 && s.total.foreign_not_null === 0" "0006 up 뒤 새 코드 쓰기"
echo "모두 통과"
