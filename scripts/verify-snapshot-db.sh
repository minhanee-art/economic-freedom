#!/usr/bin/env bash
# DB 통합 테스트 실행 — 일회용 Postgres를 띄우고 실제 SQL로 검증한다.
#   - src/test/portfolio-returns.db.test.ts (getPortfolioReturnSummary)
#   - src/test/portfolio-history.db.test.ts (loadValueSnapshots — 손익 추이 차트의 과거 평가 기록, 계좌·사용자 격리)
#   - src/test/cron-portfolio-snapshot.db.test.ts (크론 평일 스냅샷 — 저장 확인된 현재가로만 씀·플래그 OFF/UPDATE 실패/조회 중 추가 보유는 건너뜀·전량 매도 0원·한 번도 없던 계좌 never_held 건너뜀·전량 매도 외화는 fx_missing 아님·계좌 목록 실패 격리·시세 조회 중 종목이 바뀐 보유는 저장 안 함·실패 시 500·알려진 경합 한계)
#   - src/test/account-delete.db.test.ts   (DELETE /api/me 계정 삭제)
#   - src/test/auth-hardening.db.test.ts   (세션 버전 토큰 폐기, Google 첫 연결 선점 차단, 계좌 지정 소유권)
#   - src/test/pension.db.test.ts          (연금 설계 테이블·쿼리, 배우자 총급여 구간 컬럼 보장)
#   - src/test/purchase-delete.db.test.ts  (매수 기록 개별 삭제 — 보유 수량·원가 되돌림)
#   - src/test/telegram-link.db.test.ts    (텔레그램 연결 코드 — 만료·1회용·세션 폐기·소유 확인된 chat_id만 발송 대상)
#   - src/test/purchases-date.db.test.ts   (GET /api/purchases 의 date가 TZ와 무관한 YYYY-MM-DD 문자열)
#   - src/test/trade-goal-concurrency.db.test.ts (동시 매도 원자성, 은퇴 목표 부분 수정)
#   - src/test/import-holdings-concurrency.db.test.ts (동시 가져오기 중복 방지, 평단가 편집 vs 동시 매도)
#   - src/test/profile-missing.db.test.ts  (profiles 행이 없는 계정의 설정 조회·저장·/api/me)
#   - src/test/signup-atomic.db.test.ts    (이메일 가입이 users·profiles 를 한 문장으로 만든다)
#   - src/test/mobile-google-login.db.test.ts (모바일 Google 로그인 — 딥링크 1회용 코드·PKCE verifier 교환·재사용/만료 거부)
#   - src/test/multi-currency-schema.db.test.ts (다중 통화 기반 스키마 — 이중 기록·동기화 트리거 없음(0005)·응답 형식 유지·통화 혼합 금지·환율·예수금 제약)
#   - src/test/write-paths.db.test.ts     (쓰기 경로 — 동기화 트리거·함수 없음(0005), 쓰기 경로마다 옛 컬럼 NULL·새 값 기대값, 매도·삭제 원가, 같은 날 배당 여러 건·중복 방지, 0002 전 동작)
#   - src/test/fx-rates.db.test.ts        (환율 모듈 저장 — 정규화 CHECK·중복 저장·조회 실패 시 저장값 대체)
#   - src/test/valuation.db.test.ts       (서버 읽기 전환 — 새 컬럼·환율 평가, 불완전 전파, 스냅샷 fx_missing·환율 연결)
#   - src/test/preflag.db.test.ts         (매수 후 평가액 환율 환산·fx_missing, 거래 당시 환율 원가·수수료 분리, 원화 크기 단가 거절, /api/fx/rate)
#   - src/test/schema-snapshot.db.test.ts (생성물 neon-schema.sql = base.sql + 마이그레이션 실행기, 생성물만으로 원화·외화 쓰기)
#   - src/test/legacy-contamination.db.test.ts (옛 INTEGER 컬럼 기준 L(새)·ⓐ L(새)*7+13·ⓑ NULL(모두 실제 0006), 쓰기 경로마다 직전 재오염 — 조회·쓰기 결과 불변, 옛 컬럼은 다시 맞추지 않음, v9 기대값)
#   - src/test/migration-0005.db.test.ts  (0005 동기화 트리거·함수 삭제 — up 뒤 0개, up→down→up→down 뒤 정의가 0001 과 같음, down 사전 검사 실패 경로)
#   - src/test/migration-0006.db.test.ts  (0006 옛 컬럼 제약·DEFAULT·스냅샷 NOT NULL 해제 — up→down→up→down 뒤 정의가 0005 와 같음, 게이트 G1, down 되채우기·사전 검사 실패 경로, 0006 전에는 PR-3b 원화 쓰기 실패)
#   - src/test/migration-0007.db.test.ts  (0007 옛 컬럼 16개 삭제 — up 뒤 컬럼 없음, down 뒤 정의가 0006 과 같음, 사전 검사 실패 경로(원인별), 0007 → 쓰기 → 0007·0006·0005 down 뒤 정의가 0004 와 같고 원화 옛 = ROUND(새)·updated_at 불변)
# 테스트마다 스키마를 비운 뒤 테스트가 applyTestSchema(scripts/schema/base.sql + scripts/migrate.mjs up)로 스키마를 만든다.
# 먼저 `npm run schema:snapshot -- --check`(일회용 postgres:17 컨테이너를 따로 띄운다)로 생성물이 최신인지 본다.
#   CONTAINER=… PORT=… PG_IMAGE=… ./scripts/verify-snapshot-db.sh   (기본 pension-verify-snapshot, 55439, postgres:17 — 생성물과 같은 판)
#   ./scripts/verify-snapshot-db.sh
set -euo pipefail

CONTAINER="${CONTAINER:-pension-verify-snapshot}"
PORT="${PORT:-55439}"
DB_NAME="pension_test"
DB_USER="postgres"
DB_PASS="$(openssl rand -hex 12)"

cleanup() {
  docker rm -fv "$CONTAINER" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "생성물 neon-schema.sql 최신 여부(npm run schema:snapshot -- --check)"
node scripts/schema/snapshot.mjs --check

cleanup
docker run -d --rm --name "$CONTAINER" \
  -e POSTGRES_PASSWORD="$DB_PASS" \
  -e POSTGRES_DB="$DB_NAME" \
  -p "127.0.0.1:${PORT}:5432" \
  "${PG_IMAGE:-postgres:17}" >/dev/null

# 초기화 중의 임시 서버는 소켓만 받는다 — -h 127.0.0.1 로 최종 서버가 뜬 것을 기다린다.
echo "Postgres 기동 대기 (127.0.0.1:${PORT})"
for _ in $(seq 1 60); do
  if docker exec "$CONTAINER" pg_isready -h 127.0.0.1 -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

if ! docker exec "$CONTAINER" pg_isready -h 127.0.0.1 -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1; then
  echo "Postgres가 뜨지 않았습니다." >&2
  exit 1
fi

DB_URL="postgres://${DB_USER}:${DB_PASS}@127.0.0.1:${PORT}/${DB_NAME}"

# run_db_test <파일> [ENV=값 ...] — 테스트마다 스키마를 비워 서로의 테이블 정의가 섞이지 않게 한다.
run_db_test() {
  local test_file="$1"
  shift
  docker exec "$CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -q \
    -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" >/dev/null
  echo "▶ ${test_file}${1:+ ($*)}"
  env "$@" TEST_DATABASE_URL="$DB_URL" \
    node --import tsx --test --experimental-test-module-mocks "$test_file"
}

for test_file in src/test/portfolio-returns.db.test.ts src/test/portfolio-history.db.test.ts src/test/cron-portfolio-snapshot.db.test.ts src/test/account-delete.db.test.ts src/test/auth-hardening.db.test.ts src/test/pension.db.test.ts src/test/purchase-delete.db.test.ts src/test/trade-goal-concurrency.db.test.ts src/test/import-holdings-concurrency.db.test.ts src/test/telegram-link.db.test.ts src/test/purchases-date.db.test.ts src/test/profile-missing.db.test.ts src/test/signup-atomic.db.test.ts src/test/mobile-google-login.db.test.ts src/test/multi-currency-schema.db.test.ts src/test/write-paths.db.test.ts src/test/fx-rates.db.test.ts src/test/foreign-write.db.test.ts src/test/valuation.db.test.ts src/test/preflag.db.test.ts src/test/schema-snapshot.db.test.ts src/test/legacy-contamination.db.test.ts src/test/migration-0005.db.test.ts src/test/migration-0006.db.test.ts src/test/migration-0007.db.test.ts; do
  run_db_test "$test_file"
done

# 앱 코드는 0007(옛 컬럼 삭제) 적용 전·후 어느 쪽에서도 돌아야 한다(PR-4 — 병합과 0007 운영 적용은 같은 날, 순서는 무관).
# 위는 0007 뒤(기본) 스키마다. 쓰기 경로·외화 쓰기·응답 형식 테스트를 0006 뒤(옛 컬럼 있음, NULL 허용) 스키마에서 한 번 더 돈다.
for test_file in src/test/write-paths.db.test.ts src/test/foreign-write.db.test.ts src/test/multi-currency-schema.db.test.ts; do
  run_db_test "$test_file" TEST_SCHEMA_TO=0006
done

