#!/usr/bin/env bash
# 옛 INTEGER 컬럼 정리 PR-3b 교차 검증 — 운영 DB·운영 백업을 쓰지 않는다(일회용 postgres:17, 테스트 사용자만).
#   기준 코드(BASE_REF, 기본 origin/main = PR-1: 옛 컬럼에 L(새)를 함께 쓴다)와 새 코드(HEAD = PR-3b: 옛 컬럼을 쓰지 않는다)를
#   git archive 로 따로 풀어, 같은 DB 에서 실제 라우트 코드로 같은 원화 쓰기 순서(writes.mts)를 실행한다.
#
#   1) 새 값 동등성: 빈 DB(base.sql + 실행기 up = 0006)에 기준 코드로 쓰기 → *_dec 상태·응답 저장. 다시 빈 DB 에 새 코드로 같은 쓰기 →
#      *_dec 상태·응답이 기준과 같아야 한다(diff 0). 새 코드가 만든 원화 행의 옛 컬럼은 NULL 이어야 한다.
#   2) 롤백(계획 §3-4·§5-2 의 순서 — PR-1 재배포 → A-3·A-4 → 0006 down):
#      ⓐ 1) 의 새 코드가 쓴 DB(0006 적용, 옛 NULL 원화 행 있음)를 복제한다. A-3·A-4 = 0 을 확인한다(재배포 전).
#      ⓑ 0006 이 적용된 채로 기준 코드(PR-1)를 그 기존 보유·기록·배당 위에서 실행한다(EXISTING=1 — 매수 누적·즉시 매수·
#         매도 차감·매수 삭제·배당 PATCH/덮어쓰기/세전세후/batch 갱신·평단/수량/현재가·가져오기·자녀 수정·같은 날 스냅샷 갱신·
#         전체 초기화). 복제본에는 같은 순서를 새 코드로 실행한다. 두 쪽의 상태 코드·응답·*_dec 가 같아야 한다(diff 0).
#      ⓒ 다시 A-3·A-4 = 0 → 0006 down → 원화 옛 = ROUND(새)(불일치 0)·CHECK 7개.
#      ⓓ 0006 down 상태에서 기준 코드로 새 보유·기록 쓰기(ROUND=2) → 원화 옛 = ROUND(새) 유지.
#   3) 다시 앞으로: 0006 up → 새 코드로 쓰기(ROUND=3) → 모두 기대한 상태 코드.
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

# writes <side> <round> <out> [EXISTING=1 등 추가 환경변수]
writes() {
  if ! (cd "$WORK/$1" && env "${@:4}" TREE="$PWD" ROUND="$2" OUT="$3" \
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

echo "▶ 2) 롤백(PR-1 재배포 → A-3·A-4 → 0006 down): 새 코드가 만든 행(옛 NULL)이 있는 0006 DB 에서 기준 코드(PR-1)가 기존 행을 고친다"
docker exec "$CONTAINER" createdb -U postgres -T vlc vlc_head
HEAD_DB_URL="postgres://postgres:${PASS}@127.0.0.1:${PORT}/vlc_head"
state a34 "$WORK/a34-before.json"
node -e "const s = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); if (s.total.a3 || s.total.a4) { console.error('실패: 재배포 전 A-3·A-4', JSON.stringify(s)); process.exit(1); } console.log('통과: 재배포 전 A-3·A-4 = 0 —', JSON.stringify(s.total));" "$WORK/a34-before.json"
writes base 2 "$WORK/base-existing.json" EXISTING=1
state dec "$WORK/base-existing-dec.json"
state legacy "$WORK/base-existing-legacy.json"
expect "$WORK/base-existing-legacy.json" "s.version === '0006' && s.total.krw_null > 0" "0006 적용 상태에서 기준 코드가 기존 행을 고친 뒤(고치지 않은 행은 옛 NULL 그대로)"
VLC_DB_URL="$HEAD_DB_URL" writes head 2 "$WORK/head-existing.json" EXISTING=1
VLC_DB_URL="$HEAD_DB_URL" state dec "$WORK/head-existing-dec.json"
node "$DIR/compare.mjs" "$WORK/base-existing-dec.json" "$WORK/head-existing-dec.json" "기존 행 쓰기 뒤 *_dec 상태(PR-1 vs PR-3b)"
node "$DIR/compare.mjs" "$WORK/base-existing.json" "$WORK/head-existing.json" "기존 행 쓰기 응답(PR-1 vs PR-3b)"
docker exec "$CONTAINER" dropdb -U postgres vlc_head
state a34 "$WORK/a34-after.json"
node -e "const s = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); if (s.total.a3 || s.total.a4) { console.error('실패: 0006 down 전 A-3·A-4', JSON.stringify(s)); process.exit(1); } console.log('통과: 0006 down 전 A-3·A-4 = 0 —', JSON.stringify(s.total));" "$WORK/a34-after.json"
node "$ROOT/scripts/migrate.mjs" down 0006 --database-url-env VLC_DB_URL | tail -2
state legacy "$WORK/down-legacy.json"
expect "$WORK/down-legacy.json" "s.version === '0005' && s.checks === 7 && s.total.krw_mismatch === 0 && s.total.krw_null === 0" "0006 down 되채우기: 원화 옛 = ROUND(새), CHECK 7"
writes base 3 "$WORK/base-writes-2.json"
state legacy "$WORK/base2-legacy.json"
expect "$WORK/base2-legacy.json" "s.version === '0005' && s.total.krw_mismatch === 0 && s.total.krw_null === 0" "0006 down 뒤 기준 코드 쓰기: 원화 옛 = ROUND(새) 유지"

echo "▶ 3) 다시 앞으로: 0006 up → 새 코드 쓰기"
node "$ROOT/scripts/migrate.mjs" up --database-url-env VLC_DB_URL | tail -1
writes head 4 "$WORK/head-writes-3.json"
state legacy "$WORK/head3-legacy.json"
expect "$WORK/head3-legacy.json" "s.version === '0006' && s.checks === 0 && s.total.foreign_not_null === 0" "0006 up 뒤 새 코드 쓰기"
echo "모두 통과"
