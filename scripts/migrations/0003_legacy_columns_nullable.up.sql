-- 0003 옛 INTEGER 금액·수량 컬럼을 외화 행에서 비워 둘 수 있게 한다
--
-- 왜
--   옛 INTEGER 컬럼(holdings.shares 등)은 원화 정수만 담을 수 있다. 외화(USD 등)·소수 수량 행은 이 컬럼으로 표현할 수
--   없고, 반올림한 근사값이나 0 을 넣으면 지어낸 값이 된다. 그래서 외화 행은 옛 컬럼을 NULL 로 두고 새 NUMERIC 컬럼
--   (*_dec)에만 값을 쓴다. 지금은 옛 컬럼이 NOT NULL 이라 그렇게 할 수 없다.
--
-- 하는 일
--   1) 아래 7개 표의 옛 금액·수량 컬럼에서 NOT NULL 을 없앤다(DEFAULT 는 그대로 둔다 — 옛 방식 INSERT 가 계속 된다).
--   2) 대신 "원화(mc_legacy_currency_code()) 행은 옛 컬럼이 비어 있으면 안 된다" CHECK 를 둔다. 옛 코드·옛 읽기
--      경로가 보는 원화 행은 지금과 똑같이 값이 있다.
--        holdings(shares, current_price) / cost_basis(total_cost, total_shares) / purchase_records(total_spent)
--        purchase_items(quantity, price_at_purchase, cost) / sell_items(quantity, price) / dividends(amount)
--        child_holdings(shares, avg_price, current_price)
--      portfolio_value_snapshots 는 평가 통화(원화) 합계라 바꾸지 않는다.
--
-- 하지 않는 일
--   - 행 값을 바꾸지 않는다(이미 있는 행은 모두 옛 컬럼에 값이 있다).
--   - 0001 동기화 트리거(trg_mc_sync_*)는 지우지 않는다. 트리거는 원화 행만 손대고(외화 행은 첫 줄에서 그대로 돌려준다)
--     원화 행에는 지금도 옛·새 컬럼이 같은 값으로 함께 쓰이므로, 외화 행을 여는 데 걸림이 되지 않는다.
--     원화 행의 안전망으로 남겨 두고, 옛 컬럼을 지우는 정리 단계에서 함께 지운다.
--   - 외화 행에 "옛 컬럼은 반드시 NULL" 을 강제하지 않는다(쓰기 코드가 NULL 로 쓰고 DB 테스트가 확인한다).
--     0001 시절 손으로 넣은 외화 행(옛 컬럼 0)이 있으면 그대로 통과시키기 위해서다.
--
-- 배포 순서(중요)
--   읽기 경로(요약·평가·스냅샷·리포트)가 모두 새 컬럼으로 옮겨진 뒤(PR4 병합·배포 후)에만 운영에 적용한다.
--   옛 읽기 코드는 외화 행의 NULL 을 다루지 못한다. 외화 입력 기능 플래그(FOREIGN_WRITES_ENABLED)는 이 마이그레이션이
--   적용된 DB 에서만 켜진다(src/lib/foreign-write.ts 가 아래 holdings_legacy_values_present 제약으로 확인한다).
--
-- 실행: scripts/migrate.mjs 가 이 파일 전체를 한 트랜잭션으로 실행한다. 본문은 neon-schema.sql 끝에도 그대로 들어 있다.
--       모든 문장은 여러 번 실행해도 안전하다.
-- 되돌리기: 0003_legacy_columns_nullable.down.sql (외화 행이 하나라도 있으면 멈춘다)

-- ── 0. 출발 스키마 사전 검사 ───────────────────────────────────────────
-- scripts/verify-migration/check.mjs capture 가 아래 표시 줄 사이 블록을 READ ONLY 로 그대로 실행해 미리 보여 준다.
-- >>> precheck
DO $$
DECLARE
  r RECORD;
  problems TEXT[] := ARRAY[]::TEXT[];
  actual TEXT;
BEGIN
  IF to_regprocedure('public.mc_legacy_currency_code()') IS NULL THEN
    problems := problems || 'function mc_legacy_currency_code() 없음(0001 필요)'::text;
  END IF;
  FOR r IN
    SELECT * FROM (VALUES
      ('holdings', 'shares'), ('holdings', 'current_price'), ('holdings', 'currency_code'),
      ('cost_basis', 'total_cost'), ('cost_basis', 'total_shares'), ('cost_basis', 'currency_code'),
      ('purchase_records', 'total_spent'), ('purchase_records', 'currency_code'),
      ('purchase_items', 'quantity'), ('purchase_items', 'price_at_purchase'), ('purchase_items', 'cost'), ('purchase_items', 'currency_code'),
      ('sell_items', 'quantity'), ('sell_items', 'price'), ('sell_items', 'currency_code'),
      ('dividends', 'amount'), ('dividends', 'currency_code'),
      ('child_holdings', 'shares'), ('child_holdings', 'avg_price'), ('child_holdings', 'current_price'), ('child_holdings', 'currency_code')
    ) AS v(tbl, col)
  LOOP
    SELECT format_type(a.atttypid, a.atttypmod) INTO actual
      FROM pg_attribute a
      WHERE a.attrelid = to_regclass(format('public.%I', r.tbl)) AND a.attname = r.col AND a.attnum > 0 AND NOT a.attisdropped;
    IF actual IS NULL THEN
      problems := problems || format('컬럼 %s.%s 없음', r.tbl, r.col);
    ELSIF r.col = 'currency_code' AND actual <> 'text' THEN
      problems := problems || format('컬럼 %s.%s 타입 %s (text 필요)', r.tbl, r.col, actual);
    ELSIF r.col <> 'currency_code' AND actual NOT IN ('integer', 'bigint') THEN
      problems := problems || format('컬럼 %s.%s 타입 %s (integer 필요)', r.tbl, r.col, actual);
    END IF;
  END LOOP;
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION '0003 사전 검사 실패: %', array_to_string(problems, '; ')
      USING HINT = '0001·0002 가 적용된 DB 에만 적용합니다.';
  END IF;
END $$;
-- <<< precheck

-- ── 1. 원화 행은 옛 컬럼이 비어 있으면 안 된다 (CHECK 먼저 — 아래 NOT NULL 해제와 같은 트랜잭션) ─────
DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT * FROM (VALUES
      (1, 'holdings', 'holdings_legacy_values_present', 'shares IS NOT NULL AND current_price IS NOT NULL'),
      (2, 'cost_basis', 'cost_basis_legacy_values_present', 'total_cost IS NOT NULL AND total_shares IS NOT NULL'),
      (3, 'purchase_records', 'purchase_records_legacy_values_present', 'total_spent IS NOT NULL'),
      (4, 'purchase_items', 'purchase_items_legacy_values_present',
          'quantity IS NOT NULL AND price_at_purchase IS NOT NULL AND cost IS NOT NULL'),
      (5, 'sell_items', 'sell_items_legacy_values_present', 'quantity IS NOT NULL AND price IS NOT NULL'),
      (6, 'dividends', 'dividends_legacy_values_present', 'amount IS NOT NULL'),
      (7, 'child_holdings', 'child_holdings_legacy_values_present',
          'shares IS NOT NULL AND avg_price IS NOT NULL AND current_price IS NOT NULL')
    ) AS v(ord, tbl, name, present)
    ORDER BY ord
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = c.tbl::regclass AND conname = c.name) THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I CHECK (currency_code IS DISTINCT FROM mc_legacy_currency_code() OR (%s))',
        c.tbl, c.name, c.present
      );
    END IF;
  END LOOP;
END $$;

-- ── 2. 옛 컬럼 NOT NULL 해제 (이미 NULL 허용이면 아무 일도 하지 않는다) ─────────────────────
ALTER TABLE holdings ALTER COLUMN shares DROP NOT NULL, ALTER COLUMN current_price DROP NOT NULL;
ALTER TABLE cost_basis ALTER COLUMN total_cost DROP NOT NULL, ALTER COLUMN total_shares DROP NOT NULL;
ALTER TABLE purchase_records ALTER COLUMN total_spent DROP NOT NULL;
ALTER TABLE purchase_items
  ALTER COLUMN quantity DROP NOT NULL, ALTER COLUMN price_at_purchase DROP NOT NULL, ALTER COLUMN cost DROP NOT NULL;
ALTER TABLE sell_items ALTER COLUMN quantity DROP NOT NULL, ALTER COLUMN price DROP NOT NULL;
ALTER TABLE dividends ALTER COLUMN amount DROP NOT NULL;
ALTER TABLE child_holdings
  ALTER COLUMN shares DROP NOT NULL, ALTER COLUMN avg_price DROP NOT NULL, ALTER COLUMN current_price DROP NOT NULL;
