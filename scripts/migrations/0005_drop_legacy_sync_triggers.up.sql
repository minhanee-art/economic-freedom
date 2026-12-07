-- 0005 옛 INTEGER → 새 NUMERIC 동기화 트리거 8개와 그 함수 8개를 지운다
--
-- 왜
--   0001 은 옛 코드가 옛 INTEGER 컬럼만 써도 새 *_dec 컬럼이 따라가도록 동기화 트리거(trg_mc_sync_*)를 두었다.
--   지금 앱(PR-1, #117·#118 이후)은 새 *_dec 컬럼만 읽고, 쓸 때는 새 값을 기준으로 옛 컬럼까지 직접 함께 채운다
--   (src/lib/dual-write.ts, src/lib/legacy-contract.ts). 그래서 트리거가 할 일이 없다. 남겨 두면 다음 정리 단계
--   (0006 제약 해제 → 옛 컬럼 쓰기 제거 → 0007 컬럼 삭제)에서 "옛 값 변경을 새 값에 덮어쓰는" 위험만 남는다.
--   (계획: ~/.mc-migrate/reports/REPORT-legacy-cols-v2.1-2026-12-06.md §3-0, §5-1)
--
-- 하는 일
--   1) 원화 행에서 옛 값 ≠ 새 값인 행 수를 NOTICE 로 남긴다(계획 부록 A-2 와 같은 정의). 멈추지는 않는다.
--   2) DROP TRIGGER IF EXISTS trg_mc_sync_* 8개 → DROP FUNCTION IF EXISTS mc_sync_*_legacy() 8개
--
-- 하지 않는 일
--   - 옛 컬럼 16개, "원화 행 옛 값 있음" CHECK 7개(0003), DEFAULT 는 그대로 둔다(0006·0007 에서 다룬다).
--   - 행 값을 바꾸지 않는다.
--
-- 배포 순서: PR-1(읽기 제거 + 새 값 기준 이중 기록)이 운영에 배포된 뒤에 적용한다. 앱이 두 컬럼을 직접 쓰므로
--   적용 뒤에도 원화 행의 옛 값 = 새 값이 유지된다.
-- 적용 뒤 손으로 고치는 SQL(D8): 새 값을 고치고 옛 값을 ROUND(새)로 함께 고친다. 끝나면 A-2 를 다시 실행한다.
--
-- 실행: scripts/migrate.mjs 가 이 파일 전체를 한 트랜잭션으로 실행한다. 모든 문장은 여러 번 실행해도 안전하다.
-- 되돌리기: 0005_drop_legacy_sync_triggers.down.sql (원화 행 옛 ≠ 새 가 있으면 멈춘다)

-- ── 0. 출발 스키마 사전 검사 ───────────────────────────────────────────
-- >>> precheck
DO $$
DECLARE
  r RECORD;
  problems TEXT[] := ARRAY[]::TEXT[];
BEGIN
  IF to_regprocedure('public.mc_legacy_currency_code()') IS NULL THEN
    problems := problems || 'function mc_legacy_currency_code() 없음(0001 필요)'::text;
  END IF;
  -- 아래 1절 불일치 집계가 읽는 컬럼(옛 컬럼 16개와 짝이 되는 새 컬럼, 통화 코드)
  FOR r IN
    SELECT * FROM (VALUES
      ('holdings', 'currency_code'), ('holdings', 'shares'), ('holdings', 'shares_dec'),
      ('holdings', 'current_price'), ('holdings', 'current_price_dec'),
      ('cost_basis', 'currency_code'), ('cost_basis', 'total_cost'), ('cost_basis', 'total_cost_dec'),
      ('cost_basis', 'total_shares'), ('cost_basis', 'total_shares_dec'),
      ('purchase_records', 'currency_code'), ('purchase_records', 'total_spent'), ('purchase_records', 'total_spent_dec'),
      ('purchase_items', 'currency_code'), ('purchase_items', 'quantity'), ('purchase_items', 'quantity_dec'),
      ('purchase_items', 'price_at_purchase'), ('purchase_items', 'price_dec'), ('purchase_items', 'cost'), ('purchase_items', 'amount_dec'),
      ('sell_items', 'currency_code'), ('sell_items', 'quantity'), ('sell_items', 'quantity_dec'),
      ('sell_items', 'price'), ('sell_items', 'price_dec'),
      ('dividends', 'currency_code'), ('dividends', 'amount'), ('dividends', 'amount_dec'),
      ('child_holdings', 'currency_code'), ('child_holdings', 'shares'), ('child_holdings', 'shares_dec'),
      ('child_holdings', 'avg_price'), ('child_holdings', 'avg_price_dec'),
      ('child_holdings', 'current_price'), ('child_holdings', 'current_price_dec'),
      ('portfolio_value_snapshots', 'total_value'), ('portfolio_value_snapshots', 'total_value_dec'),
      ('portfolio_value_snapshots', 'total_cost'), ('portfolio_value_snapshots', 'total_cost_dec')
    ) AS v(tbl, col)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_attribute a
      WHERE a.attrelid = to_regclass(format('public.%I', r.tbl)) AND a.attname = r.col AND a.attnum > 0 AND NOT a.attisdropped
    ) THEN
      problems := problems || format('컬럼 %s.%s 없음', r.tbl, r.col);
    END IF;
  END LOOP;
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION '0005 사전 검사 실패: %', array_to_string(problems, '; ')
      USING HINT = '0001~0004 가 적용되고 0007(옛 컬럼 삭제)이 적용되지 않은 DB 에만 적용합니다.';
  END IF;
END $$;
-- <<< precheck

-- ── 1. 원화 행 옛 ≠ 새 불일치 수를 남긴다(멈추지 않는다) ─────────────────
-- 정의는 계획 부록 A-2 와 같다(스냅샷은 평가 통화 합계라 통화로 거르지 않는다).
DO $$
DECLARE
  counts TEXT;
  total BIGINT;
BEGIN
  SELECT string_agg(format('%s %s', t, n), ', ' ORDER BY ord), SUM(n) INTO counts, total FROM (
    SELECT 1 AS ord, 'holdings' AS t, COUNT(*) AS n FROM holdings WHERE currency_code = mc_legacy_currency_code()
      AND (shares IS DISTINCT FROM shares_dec OR current_price IS DISTINCT FROM current_price_dec)
    UNION ALL SELECT 2, 'cost_basis', COUNT(*) FROM cost_basis WHERE currency_code = mc_legacy_currency_code()
      AND (total_cost IS DISTINCT FROM total_cost_dec OR total_shares IS DISTINCT FROM total_shares_dec)
    UNION ALL SELECT 3, 'purchase_records', COUNT(*) FROM purchase_records WHERE currency_code = mc_legacy_currency_code()
      AND total_spent IS DISTINCT FROM total_spent_dec
    UNION ALL SELECT 4, 'purchase_items', COUNT(*) FROM purchase_items WHERE currency_code = mc_legacy_currency_code()
      AND (quantity IS DISTINCT FROM quantity_dec OR price_at_purchase IS DISTINCT FROM price_dec OR cost IS DISTINCT FROM amount_dec)
    UNION ALL SELECT 5, 'sell_items', COUNT(*) FROM sell_items WHERE currency_code = mc_legacy_currency_code()
      AND (quantity IS DISTINCT FROM quantity_dec OR price IS DISTINCT FROM price_dec)
    UNION ALL SELECT 6, 'dividends', COUNT(*) FROM dividends WHERE currency_code = mc_legacy_currency_code()
      AND amount IS DISTINCT FROM amount_dec
    UNION ALL SELECT 7, 'child_holdings', COUNT(*) FROM child_holdings WHERE currency_code = mc_legacy_currency_code()
      AND (shares IS DISTINCT FROM shares_dec OR avg_price IS DISTINCT FROM avg_price_dec OR current_price IS DISTINCT FROM current_price_dec)
    UNION ALL SELECT 8, 'snapshots', COUNT(*) FROM portfolio_value_snapshots
      WHERE total_value IS DISTINCT FROM total_value_dec OR total_cost IS DISTINCT FROM total_cost_dec
  ) AS mismatch;
  RAISE NOTICE '0005: 원화 행 옛 ≠ 새 불일치 % 행 (%)', total, counts;
END $$;

-- ── 2. 트리거 8개 → 함수 8개 ─────────────────────────────────────────────
DROP TRIGGER IF EXISTS trg_mc_sync_holdings ON holdings;
DROP TRIGGER IF EXISTS trg_mc_sync_cost_basis ON cost_basis;
DROP TRIGGER IF EXISTS trg_mc_sync_purchase_records ON purchase_records;
DROP TRIGGER IF EXISTS trg_mc_sync_purchase_items ON purchase_items;
DROP TRIGGER IF EXISTS trg_mc_sync_sell_items ON sell_items;
DROP TRIGGER IF EXISTS trg_mc_sync_dividends ON dividends;
DROP TRIGGER IF EXISTS trg_mc_sync_child_holdings ON child_holdings;
DROP TRIGGER IF EXISTS trg_mc_sync_portfolio_value_snapshots ON portfolio_value_snapshots;
DROP FUNCTION IF EXISTS mc_sync_holdings_legacy();
DROP FUNCTION IF EXISTS mc_sync_cost_basis_legacy();
DROP FUNCTION IF EXISTS mc_sync_purchase_records_legacy();
DROP FUNCTION IF EXISTS mc_sync_purchase_items_legacy();
DROP FUNCTION IF EXISTS mc_sync_sell_items_legacy();
DROP FUNCTION IF EXISTS mc_sync_dividends_legacy();
DROP FUNCTION IF EXISTS mc_sync_child_holdings_legacy();
DROP FUNCTION IF EXISTS mc_sync_portfolio_value_snapshots_legacy();
