-- 0004 되돌리기: 거래 당시 환율 원가·매수 후 평가액 환율 누락 표시 컬럼을 지운다.
--
-- 안전 검사: 새 컬럼에만 있는 정보(값이 NULL 이 아닌 거래 환율 원가, fx_missing = true 인 매수 기록)가 하나라도 있으면
-- 아무것도 지우지 않고 멈춘다. fx_missing = false 는 "빠진 보유 없음"이라 버려도 잃는 정보가 없다.
-- 그 정보를 버리고 되돌리려면 같은 트랜잭션에서 SET LOCAL mc.allow_data_loss = 'on' 을 먼저 실행한다
-- (scripts/migrate.mjs down 0004 --force-discard-new-data). 그 전에 Neon 브랜치 백업을 남긴다.
-- 여러 번 실행해도 안전하다(IF EXISTS). 검사는 이미 지워진 컬럼을 건너뛴다.

DO $$
DECLARE
  c RECORD;
  n BIGINT;
  problems TEXT[] := ARRAY[]::TEXT[];
BEGIN
  IF current_setting('mc.allow_data_loss', true) = 'on' THEN
    RAISE NOTICE '0004 down: mc.allow_data_loss = on — 새 컬럼에만 있는 정보를 버리고 되돌립니다.';
    RETURN;
  END IF;
  FOR c IN
    SELECT * FROM (VALUES
      (1, 'cost_basis', 'total_cost_at_trade_fx_krw', 'total_cost_at_trade_fx_krw IS NOT NULL', '원가: 거래 당시 환율 원가'),
      (2, 'sell_items', 'removed_cost_at_trade_fx_krw', 'removed_cost_at_trade_fx_krw IS NOT NULL', '매도: 뺀 거래 당시 환율 원가'),
      (3, 'purchase_records', 'fx_missing', 'fx_missing IS TRUE', '매수 기록: 환율 누락 표시')
    ) AS v(ord, tbl, col, cond, label)
    ORDER BY ord
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = c.tbl AND column_name = c.col
    ) THEN
      CONTINUE;
    END IF;
    EXECUTE format('SELECT COUNT(*) FROM %I WHERE %s', c.tbl, c.cond) INTO n;
    IF n > 0 THEN
      problems := problems || format('%s %s행 (%s)', c.label, n, c.tbl);
    END IF;
  END LOOP;
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION '0004 down 을 멈춤: 되돌리면 잃는 정보가 있습니다 — %', array_to_string(problems, '; ')
      USING HINT = '버려도 되면 백업 후 scripts/migrate.mjs down 0004 --force-discard-new-data (SET LOCAL mc.allow_data_loss = on)';
  END IF;
END $$;

ALTER TABLE purchase_records DROP COLUMN IF EXISTS fx_missing;
ALTER TABLE sell_items DROP COLUMN IF EXISTS removed_cost_at_trade_fx_krw;
ALTER TABLE cost_basis DROP COLUMN IF EXISTS total_cost_at_trade_fx_krw;
