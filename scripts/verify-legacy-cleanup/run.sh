#!/usr/bin/env bash
# 옛 INTEGER 컬럼 정리 PR-3b·PR-4 교차 검증 — 운영 DB·운영 백업을 쓰지 않는다(일회용 postgres:17, 테스트 사용자만).
#   기준 코드(BASE_REF, 기본 aa70e4a = PR-1: 옛 컬럼에 L(새)를 함께 쓴다)와 새 코드(HEAD = PR-3b·PR-4: 옛 컬럼을 쓰지 않는다)를
#   git archive 로 따로 풀어, 같은 DB 에서 실제 라우트 코드로 같은 원화 쓰기 순서(writes.mts)를 실행한다.
#
#   1) 새 값 동등성: 빈 DB(base.sql + 실행기 up --to 0006)에 기준 코드로 쓰기 → *_dec 상태·응답 저장. 다시 빈 DB 에 새 코드로 같은 쓰기 →
#      *_dec 상태·응답이 기준과 같아야 한다(diff 0). 새 코드가 만든 원화 행의 옛 컬럼은 NULL 이어야 한다.
#   2) 롤백(계획 §3-4·§5-2 의 순서 — PR-1 재배포 → A-3·A-4 → 0006 down):
#      ⓐ 1) 의 새 코드가 쓴 DB(0006 적용, 옛 NULL 원화 행 있음)를 복제한다. A-3·A-4 = 0 을 확인한다(재배포 전).
#      ⓑ 0006 이 적용된 채로 기준 코드(PR-1)를 그 기존 보유·기록·배당 위에서 실행한다(EXISTING=1 — 매수 누적·즉시 매수·
#         매도 차감·매수 삭제·배당 PATCH/덮어쓰기/세전세후/batch 갱신·평단/수량/현재가·가져오기·자녀 수정·같은 날 스냅샷 갱신·
#         전체 초기화). 복제본에는 같은 순서를 새 코드로 실행한다. 두 쪽의 상태 코드·응답·*_dec 가 같아야 한다(diff 0).
#      ⓒ 다시 A-3·A-4 = 0 → 0006 down → 원화 옛 = ROUND(새)(불일치 0)·CHECK 7개.
#      ⓓ 0006 down 상태에서 기준 코드로 새 보유·기록 쓰기(ROUND=2) → 원화 옛 = ROUND(새) 유지.
#   3) 다시 앞으로: 0006 up → 새 코드로 쓰기(ROUND=4) → 모두 기대한 상태 코드.
#   4) 계획 §5-3 롤백 연습(0007): 빈 DB 에 0007 까지 → 새 코드로 1) 과 같은 쓰기(*_dec·응답이 1) 의 기준 코드·0006 결과와 같아야
#      한다) → v9 기대값(v9.mts) → A-3·A-4 = 0 → 0007 down(옛 컬럼 16개가 빈 컬럼으로, NULL 허용·DEFAULT 없음) → 기준 코드(PR-1)로
#      기존 행 쓰기(EXISTING=1, 복제본에는 새 코드 — diff 0) → v9 → A-3·A-4 = 0 → 0006 down → 0005 down → 원화 옛 = ROUND(새)
#      불일치 0·CHECK 7·트리거 8·함수 8·DEFAULT 0 10개·스냅샷 NOT NULL 2개(= 0004), 되돌리는 동안 updated_at 불변 → v9 → 기준 코드
#      스모크 쓰기(ROUND=3, 0004 + 트리거) → 다시 0007 까지 up → 새 코드 쓰기(ROUND=4) → v9.
#   끝나면 컨테이너·임시 트리·출력을 지운다. 실패하면 종료 코드 1.
#
#   기준 코드는 불변 커밋으로 고정한다. 기본값 aa70e4a(#120 병합 — PR-1 이 든 마지막 main, 0006 파일까지 있음)는 옛 컬럼에
#   legacyInt(새)를 함께 쓴다. origin/main 같은 움직이는 참조는 #121(PR-3b — 옛 컬럼 쓰기 제거) 병합 뒤 PR-1 이 아니어서
#   1) 의 "기준 코드가 쓴 원화 옛 = ROUND(새)" 검사에서 실패하고 4) 의 0007 → PR-1 롤백 연습에 닿지 못한다.
#   시작할 때 기준 트리가 이중 기록 코드인지(legacy-contract.ts 의 legacyInt 와 매수 라우트의 사용) 확인하고, 아니면 바로 멈춘다.
#
#   ./scripts/verify-legacy-cleanup/run.sh
#   BASE_REF=<기준 커밋> VLC_PORT=… VLC_CONTAINER=… ./scripts/verify-legacy-cleanup/run.sh
set -euo pipefail

BASE_REF="${BASE_REF:-aa70e4ab6c4d0815a51f5354d4c205f6c256cd08}"
PORT="${VLC_PORT:-55541}"
CONTAINER="${VLC_CONTAINER:-mc-verify-legacy-cleanup}"
ROOT="$(git rev-parse --show-toplevel)"
DIR="$ROOT/scripts/verify-legacy-cleanup"

# 기준 트리가 PR-1 방식(옛 컬럼에 legacyInt(새) 함께 쓰기)인지 — 임시 폴더·컨테이너를 만들기 전에 확인한다(멈춰도 남는 것이 없다).
# 파이프(git show | grep -q)를 쓰지 않는다: pipefail 아래에서 grep 이 먼저 끝나면 git show 가 SIGPIPE 로 죽어 올바른 커밋도
# 거부할 수 있다. 내용을 변수로 다 받은 뒤(git show 실패는 그대로 실패) 셸 패턴으로 본다.
if ! git -C "$ROOT" rev-parse --verify --quiet "${BASE_REF}^{commit}" >/dev/null; then
  echo "멈춤: 기준 코드 BASE_REF=$BASE_REF 를 커밋으로 찾지 못했습니다(git fetch 가 필요할 수 있음)." >&2
  exit 1
fi
base_contract=""
base_purchases=""
if ! base_contract="$(git -C "$ROOT" show "${BASE_REF}:src/lib/legacy-contract.ts" 2>/dev/null)" ||
  ! base_purchases="$(git -C "$ROOT" show "${BASE_REF}:src/app/api/purchases/route.ts" 2>/dev/null)" ||
  [[ "$base_contract" != *"export function legacyInt"* ]] || [[ "$base_purchases" != *"legacyInt("* ]]; then
  echo "멈춤: 기준 코드 BASE_REF=$BASE_REF($(git -C "$ROOT" rev-parse --short "$BASE_REF"))는 PR-1 방식 이중 기록 코드가 아닙니다" >&2
  echo "  (src/lib/legacy-contract.ts 의 legacyInt 와 src/app/api/purchases/route.ts 의 legacyInt(...) 사용이 있어야 함)." >&2
  echo "  이 도구는 기준 코드가 옛 컬럼에 legacyInt(새)를 함께 쓴다고 가정한다 — BASE_REF 를 주지 않으면 aa70e4a 를 쓴다." >&2
  exit 1
fi
unset base_contract base_purchases

PASS="$(openssl rand -hex 12)"
NODE_MODULES="${NODE_MODULES:-$ROOT/node_modules}"
[ -d "$NODE_MODULES" ] || NODE_MODULES="$(cd "$ROOT/../.." && pwd)/node_modules" # worktree 는 상위 저장소의 node_modules

WORK=""
cleanup() {
  docker rm -fv "$CONTAINER" >/dev/null 2>&1 || true
  [ -n "$WORK" ] && rm -rf "$WORK"
}
trap cleanup EXIT
WORK="$(mktemp -d)"

docker rm -fv "$CONTAINER" >/dev/null 2>&1 || true
docker run -d --rm --name "$CONTAINER" -e POSTGRES_PASSWORD="$PASS" -e POSTGRES_DB=vlc \
  -p "127.0.0.1:${PORT}:5432" postgres:17 >/dev/null
for _ in $(seq 1 60); do
  docker exec "$CONTAINER" pg_isready -h 127.0.0.1 -U postgres -d vlc >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$CONTAINER" pg_isready -h 127.0.0.1 -U postgres -d vlc >/dev/null
export VLC_DB_URL="postgres://postgres:${PASS}@127.0.0.1:${PORT}/vlc"

# fresh_db [버전] — 빈 DB 에 base.sql + 실행기 up(버전을 주면 그 버전까지)
fresh_db() {
  docker exec "$CONTAINER" psql -q -U postgres -d vlc -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" >/dev/null 2>&1
  docker exec -i -e PGOPTIONS="-c client_min_messages=warning" "$CONTAINER" psql -q -v ON_ERROR_STOP=1 -U postgres -d vlc \
    <"$ROOT/scripts/schema/base.sql" >/dev/null
  node "$ROOT/scripts/migrate.mjs" up ${1:+--to "$1"} --database-url-env VLC_DB_URL >/dev/null
}

for side in base head; do
  ref="$BASE_REF"; [ "$side" = head ] && ref=HEAD
  mkdir -p "$WORK/$side"
  git -C "$ROOT" archive "$ref" | tar -x -C "$WORK/$side"
  cp -al "$NODE_MODULES" "$WORK/$side/node_modules"
  cp "$DIR/writes.mts" "$WORK/$side/vlc-writes.mts"
  cp "$DIR/v9.mts" "$WORK/$side/vlc-v9.mts"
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
# v9 <side> <설명> — 그 트리의 코드로 v9 목록 응답이 *_dec 기대값과 같은지(v9.mts)
v9() {
  if ! (cd "$WORK/$1" && TREE="$PWD" LABEL="$2" node --import tsx --experimental-test-module-mocks vlc-v9.mts 2>&1 | grep -v "ExperimentalWarning\|trace-warnings"); then
    echo "v9 검사 실패: $1 $2" >&2
    exit 1
  fi
}
# expect_json <json> <node 식(s = 상태)> <설명> — 상태 JSON 전체를 출력한다
expect_json() {
  node -e "const s = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); if (!(${2})) { console.error('실패: ' + process.argv[2] + ' — ' + JSON.stringify(s)); process.exit(1); } console.log('통과: ' + process.argv[2] + ' — ' + JSON.stringify(s));" "$1" "$3"
}
a34_zero() {
  state a34 "$WORK/a34-$1.json"
  expect_json "$WORK/a34-$1.json" "s.total.a3 === 0 && s.total.a4 === 0" "A-3·A-4 = 0 ($2)"
}
# expect <legacy.json> <node 식(s = 상태)> <설명>
expect() {
  node -e "const s = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); if (!(${2})) { console.error('실패: ' + process.argv[2] + ' — ' + JSON.stringify(s.total) + ' version=' + s.version + ' checks=' + s.checks); process.exit(1); } console.log('통과: ' + process.argv[2] + ' — ' + JSON.stringify(s.total) + ' version=' + s.version + ' checks=' + s.checks);" "$1" "$3"
}

echo "▶ 1) 새 값 동등성(같은 쓰기 순서, 빈 DB(0006)에서 기준 코드 vs 새 코드)"
fresh_db 0006
writes base 1 "$WORK/base-writes.json"
state dec "$WORK/base-dec.json"
state legacy "$WORK/base-legacy.json"
expect "$WORK/base-legacy.json" "s.total.krw_rows > 0 && s.total.krw_mismatch === 0" "기준 코드: 원화 옛 = ROUND(새)"
fresh_db 0006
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
node "$ROOT/scripts/migrate.mjs" up --to 0006 --database-url-env VLC_DB_URL | tail -1
writes head 4 "$WORK/head-writes-3.json"
state legacy "$WORK/head3-legacy.json"
expect "$WORK/head3-legacy.json" "s.version === '0006' && s.checks === 0 && s.total.foreign_not_null === 0" "0006 up 뒤 새 코드 쓰기"

echo "▶ 4) 롤백 연습(계획 §5-3): 0007 → 새 코드 쓰기 → 0007 down → PR-1 코드 → 0006 down → 0005 down → v9·PR-1 스모크 → 다시 0007"
fresh_db
state schema "$WORK/s7.json"
expect_json "$WORK/s7.json" "s.version === '0007' && s.legacy_columns === 0" "빈 DB 0007 까지: 옛 컬럼 없음"
writes head 1 "$WORK/head7-writes.json"
state dec "$WORK/head7-dec.json"
node "$DIR/compare.mjs" "$WORK/base-dec.json" "$WORK/head7-dec.json" "*_dec 상태(기준 코드·0006 vs 새 코드·0007)"
node "$DIR/compare.mjs" "$WORK/base-writes.json" "$WORK/head7-writes.json" "쓰기 응답(기준 코드·0006 vs 새 코드·0007)"
v9 head "0007 뒤 새 코드"
a34_zero 7a "0007 down 전"
node "$ROOT/scripts/migrate.mjs" down 0007 --database-url-env VLC_DB_URL | tail -1
state schema "$WORK/s6.json"
expect_json "$WORK/s6.json" "s.version === '0006' && s.legacy_columns === 16 && s.not_null === 0 && s.default_zero === 0 && s.checks === 0 && s.triggers === 0" "0007 down: 옛 컬럼 16개(NULL 허용·DEFAULT 없음), CHECK·트리거 없음"
state legacy "$WORK/l6.json"
expect "$WORK/l6.json" "s.total.krw_rows > 0 && s.total.krw_null === s.total.krw_rows && s.total.foreign_not_null === 0" "0007 down: 옛 컬럼은 모두 빈 값"
docker exec "$CONTAINER" createdb -U postgres -T vlc vlc_head
writes base 2 "$WORK/base7-existing.json" EXISTING=1
state dec "$WORK/base7-existing-dec.json"
VLC_DB_URL="$HEAD_DB_URL" writes head 2 "$WORK/head7-existing.json" EXISTING=1
VLC_DB_URL="$HEAD_DB_URL" state dec "$WORK/head7-existing-dec.json"
node "$DIR/compare.mjs" "$WORK/base7-existing-dec.json" "$WORK/head7-existing-dec.json" "0007 down 뒤 기존 행 쓰기 *_dec(PR-1 vs 새 코드)"
node "$DIR/compare.mjs" "$WORK/base7-existing.json" "$WORK/head7-existing.json" "0007 down 뒤 기존 행 쓰기 응답(PR-1 vs 새 코드)"
VLC_DB_URL="$HEAD_DB_URL" v9 head "0007 down 뒤 새 코드(복제본)"
docker exec "$CONTAINER" dropdb -U postgres vlc_head
v9 base "0007 down 뒤 PR-1 재배포"
a34_zero 7b "0006 down 전"
state stamps "$WORK/stamps-before.json"
node "$ROOT/scripts/migrate.mjs" down 0006 --database-url-env VLC_DB_URL | tail -1
state legacy "$WORK/l5.json"
expect "$WORK/l5.json" "s.version === '0005' && s.checks === 7 && s.total.krw_mismatch === 0 && s.total.krw_null === 0 && s.total.foreign_not_null === 0" "0006 down: 원화 옛 = ROUND(새), 외화 옛 NULL, CHECK 7"
node "$ROOT/scripts/migrate.mjs" down 0005 --database-url-env VLC_DB_URL | tail -1
state schema "$WORK/s4.json"
expect_json "$WORK/s4.json" "s.version === '0004' && s.legacy_columns === 16 && s.not_null === 2 && s.default_zero === 10 && s.checks === 7 && s.triggers === 8 && s.functions === 8" "0005 down: 0004 정의(DEFAULT 0 10개·스냅샷 NOT NULL 2개·CHECK 7·트리거 8·함수 8)"
state legacy "$WORK/l4.json"
expect "$WORK/l4.json" "s.version === '0004' && s.total.krw_mismatch === 0 && s.total.krw_null === 0" "0005 down: 원화 옛 = ROUND(새)"
state stamps "$WORK/stamps-after.json"
node "$DIR/compare.mjs" "$WORK/stamps-before.json" "$WORK/stamps-after.json" "되돌리는 동안(0006·0005 down) updated_at"
v9 base "0004 로 되돌린 뒤 PR-1"
writes base 3 "$WORK/base7-smoke.json"
state legacy "$WORK/l4b.json"
expect "$WORK/l4b.json" "s.version === '0004' && s.total.krw_mismatch === 0 && s.total.krw_null === 0" "0004 에서 PR-1 스모크 쓰기: 원화 옛 = ROUND(새)"
v9 base "0004 에서 PR-1 스모크 뒤"
node "$ROOT/scripts/migrate.mjs" up --database-url-env VLC_DB_URL | tail -1
state schema "$WORK/s7b.json"
expect_json "$WORK/s7b.json" "s.version === '0007' && s.legacy_columns === 0 && s.triggers === 0 && s.checks === 0" "다시 0007 까지 up"
writes head 4 "$WORK/head7-again.json"
v9 head "다시 0007 뒤 새 코드"
echo "모두 통과"
