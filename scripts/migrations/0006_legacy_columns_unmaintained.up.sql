-- 0006 옛 INTEGER 컬럼을 "관리하지 않는 컬럼"으로 바꾼다 — 제약·DEFAULT·스냅샷 NOT NULL 해제
--
-- !! 적용 조건(게이트 G1) — 이 파일 안에서는 확인할 수 없으므로 사람이 먼저 확인한다 !!
--   PR-0a(migration0003Ready() 가 "holdings.shares 가 NULL 허용이거나 없으면 true" 로 판단, #115, 6171bc8)가 운영 Vercel 배포
--   커밋에 들어 있고, 복제본에 0006 을 적용한 뒤 GET /api/config 가 foreign_writes_enabled: true(플래그 ON)를 돌려주는
--   것을 확인한 뒤에만 운영에 적용한다. 적용 직후에도 GET /api/config 를 확인하고, false 면 0006 down 으로 되돌린다
--   (데이터 변화 없음). (계획 §3-2 게이트 G1, §6-3 5번)
--
-- 왜
--   지금 앱(PR-1)은 새 *_dec 컬럼만 읽고, 원화 행은 새 값을 기준으로 옛 컬럼에도 L(새) = int4 범위 안이면 ROUND(새)
--   (아니면 NULL)를 함께 쓴다. 0005 로 동기화 트리거도 없어졌다. 다음 단계(PR-3b)에서 앱이 옛 컬럼 쓰기를 멈추면
--   원화 행 INSERT 의 옛 컬럼이 NULL 이 되는데, 0003 의 "원화 행 옛 값 있음" CHECK 와 스냅샷 NOT NULL 이 그것을 막는다.
--   DEFAULT 0 은 옛 컬럼을 빼고 INSERT 할 때 "0 원·0 주" 라는 지어낸 값을 남긴다. 그래서 셋 다 먼저 푼다.
--   (계획: ~/.mc-migrate/reports/REPORT-legacy-cols-v2.1-2026-12-06.md §3-1 PR-3a, §5-1)
--
-- 하는 일
--   1) 사전 검사: 동기화 트리거 trg_mc_sync_* · 함수 mc_sync_*_legacy 가 0개(0005 적용됨), 옛 컬럼 16개가 있다(0007 미적용).
--   2) 0003 의 CHECK *_legacy_values_present 7개를 지운다.
--   3) 옛 컬럼의 DEFAULT 0 을 지운다: holdings(shares, current_price), cost_basis(total_cost, total_shares),
--      purchase_records(total_spent), child_holdings(shares, avg_price, current_price),
--      portfolio_value_snapshots(total_value, total_cost). 나머지 6개(purchase_items 3, sell_items 2, dividends 1)는
--      원래 DEFAULT 가 없다.
--   4) portfolio_value_snapshots(total_value, total_cost) 의 NOT NULL 을 푼다.
--
-- 하지 않는 일
--   - 행 값을 바꾸지 않는다. 옛 컬럼 16개는 그대로 남는다(0007 에서 지운다).
--   - 이 뒤로 원화 행의 L(새) 가 NULL 이면(int4 범위 밖) 옛 컬럼에 NULL 이 그대로 들어간다(0006 전에는 CHECK 에 걸려 실패).
--
-- 적용 뒤 롤백 하한(계획 §3-4): PR-1 이전 배포로 되돌리지 않는다(옛 컬럼 기준 누적식이라 NULL 이 퍼진다).
-- 적용 뒤 손으로 고치는 SQL(D8): 새 값을 고치고 옛 값을 ROUND(새)로 함께 고친다.
--
-- 실행: scripts/migrate.mjs 가 이 파일 전체를 한 트랜잭션으로 실행한다(lock_timeout 기본 3s). 모든 문장은 여러 번 실행해도 안전하다.
-- 되돌리기: 0006_legacy_columns_unmaintained.down.sql (원화 *_dec 에 소수·int4 범위 밖 값이 있으면 멈춘다)

-- ── 0. 출발 스키마 사전 검사 ───────────────────────────────────────────
-- >>> precheck
DO $$
DECLARE
  r RECORD;
  problems TEXT[] := ARRAY[]::TEXT[];
  n INT;
BEGIN
  -- 0005 가 지우는 트리거는 public 의 대상 8개 표에만 있다(함수·컬럼 검사와 같이 public 으로 한정 — 다른 스키마의 같은 이름은 보지 않는다)
  SELECT COUNT(*) INTO n FROM pg_trigger t
    WHERE NOT t.tgisinternal AND t.tgname LIKE 'trg\_mc\_sync\_%'
      AND t.tgrelid IN (
        SELECT to_regclass(format('public.%I', x)) FROM unnest(ARRAY['holdings', 'cost_basis', 'purchase_records', 'purchase_items',
          'sell_items', 'dividends', 'child_holdings', 'portfolio_value_snapshots']) AS x
      );
  IF n > 0 THEN
    problems := problems || format('동기화 트리거 trg_mc_sync_* %s개 남음(0005 필요)', n);
  END IF;
  SELECT COUNT(*) INTO n FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public' AND p.proname LIKE 'mc\_sync\_%\_legacy';
  IF n > 0 THEN
    problems := problems || format('동기화 함수 mc_sync_*_legacy %s개 남음(0005 필요)', n);
  END IF;
  FOR r IN
    SELECT * FROM (VALUES
      ('holdings', 'shares'), ('holdings', 'current_price'),
      ('cost_basis', 'total_cost'), ('cost_basis', 'total_shares'),
      ('purchase_records', 'total_spent'),
      ('purchase_items', 'quantity'), ('purchase_items', 'price_at_purchase'), ('purchase_items', 'cost'),
      ('sell_items', 'quantity'), ('sell_items', 'price'),
      ('dividends', 'amount'),
      ('child_holdings', 'shares'), ('child_holdings', 'avg_price'), ('child_holdings', 'current_price'),
      ('portfolio_value_snapshots', 'total_value'), ('portfolio_value_snapshots', 'total_cost')
    ) AS v(tbl, col)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_attribute a
      WHERE a.attrelid = to_regclass(format('public.%I', r.tbl)) AND a.attname = r.col AND a.attnum > 0 AND NOT a.attisdropped
    ) THEN
      problems := problems || format('옛 컬럼 %s.%s 없음', r.tbl, r.col);
    END IF;
  END LOOP;
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION '0006 사전 검사 실패: %', array_to_string(problems, '; ')
      USING HINT = '0005(동기화 트리거 삭제)가 적용되고 0007(옛 컬럼 삭제)이 적용되지 않은 DB 에만 적용합니다.';
  END IF;
END $$;
-- <<< precheck

-- ── 1. 0003 의 "원화 행 옛 값 있음" CHECK 7개 ───────────────────────────
ALTER TABLE holdings DROP CONSTRAINT IF EXISTS holdings_legacy_values_present;
ALTER TABLE cost_basis DROP CONSTRAINT IF EXISTS cost_basis_legacy_values_present;
ALTER TABLE purchase_records DROP CONSTRAINT IF EXISTS purchase_records_legacy_values_present;
ALTER TABLE purchase_items DROP CONSTRAINT IF EXISTS purchase_items_legacy_values_present;
ALTER TABLE sell_items DROP CONSTRAINT IF EXISTS sell_items_legacy_values_present;
ALTER TABLE dividends DROP CONSTRAINT IF EXISTS dividends_legacy_values_present;
ALTER TABLE child_holdings DROP CONSTRAINT IF EXISTS child_holdings_legacy_values_present;

-- ── 2. 옛 컬럼 DEFAULT 0 (없으면 아무 일도 하지 않는다) ─────────────────
ALTER TABLE holdings ALTER COLUMN shares DROP DEFAULT, ALTER COLUMN current_price DROP DEFAULT;
ALTER TABLE cost_basis ALTER COLUMN total_cost DROP DEFAULT, ALTER COLUMN total_shares DROP DEFAULT;
ALTER TABLE purchase_records ALTER COLUMN total_spent DROP DEFAULT;
ALTER TABLE child_holdings
  ALTER COLUMN shares DROP DEFAULT, ALTER COLUMN avg_price DROP DEFAULT, ALTER COLUMN current_price DROP DEFAULT;

-- ── 3. 스냅샷 옛 컬럼 DEFAULT 0 · NOT NULL (이미 풀려 있으면 아무 일도 하지 않는다) ─────
ALTER TABLE portfolio_value_snapshots
  ALTER COLUMN total_value DROP DEFAULT, ALTER COLUMN total_value DROP NOT NULL,
  ALTER COLUMN total_cost DROP DEFAULT, ALTER COLUMN total_cost DROP NOT NULL;
