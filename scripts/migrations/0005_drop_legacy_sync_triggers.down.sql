-- 0005 되돌리기: 0001 의 동기화 트리거 8개와 함수 8개를 0001 과 글자 그대로 같은 정의로 다시 만든다.
--
-- 사전 검사(하나라도 걸리면 아무것도 바꾸지 않고 멈춘다)
--   1) 옛 컬럼 16개와 "원화 행 옛 값 있음" CHECK 7개(0003)가 있어야 한다. 0006(제약 해제)·0007(컬럼 삭제)이
--      적용된 DB 라면 그것부터 되돌린다. 트리거 함수가 옛 컬럼을 참조하므로 컬럼이 없으면 첫 쓰기부터 실패한다.
--   2) 원화 행에 옛 ≠ 새 가 하나라도 있으면 멈춘다(정의는 계획 부록 A-2, 0005 up 의 NOTICE 와 같다).
--      트리거는 "옛 컬럼이 바뀌면 새 컬럼을 옛 값으로 맞추는" 방향이라, 어긋난 옛 값이 있는 채로 되살리면 다음 옛 방식
--      쓰기 때 틀린 옛 값이 새 값을 덮을 수 있다. D8 절차(새 값 기준, 옛 값 = ROUND(새))로 맞춘 뒤 다시 실행한다.
-- 검사와 트리거 생성 사이에 쓰기가 끼어들지 않도록 8개 표에 쓰기 잠금(SHARE ROW EXCLUSIVE — CREATE TRIGGER 와 같은
-- 수준)을 먼저 잡는다. 잠금은 트랜잭션이 끝날 때까지 유지되므로 이 파일은 반드시 한 트랜잭션으로 실행한다
-- (scripts/migrate.mjs, 또는 psql -1).
-- 시간 제한(계획 §6-2): statement_timeout 30s 를 SET LOCAL 로 건다(트랜잭션이 끝나면 풀린다). lock_timeout 이 없으면
-- (직접 실행) 3s 를 건다 — 도구는 --lock-timeout 값(기본 3s)을 이미 걸어 둔다. 시간 안에 잠금을 못 잡거나 문장이 끝나지
-- 않으면 아무것도 바꾸지 않고 실패한다(도구는 잠금 시간 초과 때 종료 코드 3).
-- 여러 번 실행해도 안전하다(CREATE OR REPLACE).

SET LOCAL statement_timeout = '30s';
DO $$
BEGIN
  IF current_setting('lock_timeout') = '0' THEN
    PERFORM set_config('lock_timeout', '3s', true);
  END IF;
END $$;

LOCK TABLE holdings, cost_basis, purchase_records, purchase_items, sell_items, dividends, child_holdings,
  portfolio_value_snapshots IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  r RECORD;
  problems TEXT[] := ARRAY[]::TEXT[];
BEGIN
  IF to_regprocedure('public.mc_legacy_currency_code()') IS NULL THEN
    problems := problems || 'function mc_legacy_currency_code() 없음(0001 필요)'::text;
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
  FOR r IN
    SELECT * FROM (VALUES
      ('holdings', 'holdings_legacy_values_present'), ('cost_basis', 'cost_basis_legacy_values_present'),
      ('purchase_records', 'purchase_records_legacy_values_present'), ('purchase_items', 'purchase_items_legacy_values_present'),
      ('sell_items', 'sell_items_legacy_values_present'), ('dividends', 'dividends_legacy_values_present'),
      ('child_holdings', 'child_holdings_legacy_values_present')
    ) AS v(tbl, name)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass(format('public.%I', r.tbl)) AND conname = r.name) THEN
      problems := problems || format('CHECK %s 없음', r.name);
    END IF;
  END LOOP;
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION '0005 down 을 멈춤: %', array_to_string(problems, '; ')
      USING HINT = '0007·0006 을 먼저 되돌려 옛 컬럼과 CHECK 를 복원한 뒤 다시 실행하세요.';
  END IF;
END $$;

DO $$
DECLARE
  counts TEXT;
  total BIGINT;
BEGIN
  SELECT string_agg(format('%s %s행', t, n), ', ' ORDER BY ord) FILTER (WHERE n > 0), SUM(n) INTO counts, total FROM (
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
  IF total > 0 THEN
    RAISE EXCEPTION '0005 down 을 멈춤: 원화 행 옛 ≠ 새 불일치 %행 — %', total, counts
      USING HINT = 'D8 절차로 옛 값을 ROUND(새)로 맞춘 뒤 다시 실행하세요(새 값이 기준). 끝나면 부록 A-2 가 모두 0 이어야 합니다.';
  END IF;
END $$;

-- ── 0001_multi_currency_foundation.up.sql 10절의 함수·트리거 정의(글자 그대로 복사 — 바꾸지 말 것) ──────
CREATE OR REPLACE FUNCTION mc_sync_holdings_legacy() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency_code IS DISTINCT FROM mc_legacy_currency_code() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.shares_dec IS NULL THEN NEW.shares_dec := NEW.shares; END IF;
    IF NEW.current_price_dec IS NULL THEN NEW.current_price_dec := NEW.current_price; END IF;
  ELSE
    IF NEW.shares IS DISTINCT FROM OLD.shares AND NEW.shares_dec IS NOT DISTINCT FROM OLD.shares_dec THEN
      NEW.shares_dec := NEW.shares;
    END IF;
    IF NEW.current_price IS DISTINCT FROM OLD.current_price AND NEW.current_price_dec IS NOT DISTINCT FROM OLD.current_price_dec THEN
      NEW.current_price_dec := NEW.current_price;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION mc_sync_cost_basis_legacy() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency_code IS DISTINCT FROM mc_legacy_currency_code() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.total_cost_dec IS NULL THEN NEW.total_cost_dec := NEW.total_cost; END IF;
    IF NEW.total_shares_dec IS NULL THEN NEW.total_shares_dec := NEW.total_shares; END IF;
  ELSE
    IF NEW.total_cost IS DISTINCT FROM OLD.total_cost AND NEW.total_cost_dec IS NOT DISTINCT FROM OLD.total_cost_dec THEN
      NEW.total_cost_dec := NEW.total_cost;
    END IF;
    IF NEW.total_shares IS DISTINCT FROM OLD.total_shares AND NEW.total_shares_dec IS NOT DISTINCT FROM OLD.total_shares_dec THEN
      NEW.total_shares_dec := NEW.total_shares;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION mc_sync_purchase_records_legacy() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency_code IS DISTINCT FROM mc_legacy_currency_code() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.total_spent_dec IS NULL THEN NEW.total_spent_dec := NEW.total_spent; END IF;
  ELSE
    IF NEW.total_spent IS DISTINCT FROM OLD.total_spent AND NEW.total_spent_dec IS NOT DISTINCT FROM OLD.total_spent_dec THEN
      NEW.total_spent_dec := NEW.total_spent;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION mc_sync_purchase_items_legacy() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency_code IS DISTINCT FROM mc_legacy_currency_code() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.quantity_dec IS NULL THEN NEW.quantity_dec := NEW.quantity; END IF;
    IF NEW.price_dec IS NULL THEN NEW.price_dec := NEW.price_at_purchase; END IF;
    IF NEW.amount_dec IS NULL THEN NEW.amount_dec := NEW.cost; END IF;
  ELSE
    IF NEW.quantity IS DISTINCT FROM OLD.quantity AND NEW.quantity_dec IS NOT DISTINCT FROM OLD.quantity_dec THEN
      NEW.quantity_dec := NEW.quantity;
    END IF;
    IF NEW.price_at_purchase IS DISTINCT FROM OLD.price_at_purchase AND NEW.price_dec IS NOT DISTINCT FROM OLD.price_dec THEN
      NEW.price_dec := NEW.price_at_purchase;
    END IF;
    IF NEW.cost IS DISTINCT FROM OLD.cost AND NEW.amount_dec IS NOT DISTINCT FROM OLD.amount_dec THEN
      NEW.amount_dec := NEW.cost;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION mc_sync_sell_items_legacy() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency_code IS DISTINCT FROM mc_legacy_currency_code() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.quantity_dec IS NULL THEN NEW.quantity_dec := NEW.quantity; END IF;
    IF NEW.price_dec IS NULL THEN NEW.price_dec := NEW.price; END IF;
  ELSE
    IF NEW.quantity IS DISTINCT FROM OLD.quantity AND NEW.quantity_dec IS NOT DISTINCT FROM OLD.quantity_dec THEN
      NEW.quantity_dec := NEW.quantity;
    END IF;
    IF NEW.price IS DISTINCT FROM OLD.price AND NEW.price_dec IS NOT DISTINCT FROM OLD.price_dec THEN
      NEW.price_dec := NEW.price;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION mc_sync_dividends_legacy() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency_code IS DISTINCT FROM mc_legacy_currency_code() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.amount_dec IS NULL THEN NEW.amount_dec := NEW.amount; END IF;
  ELSE
    IF NEW.amount IS DISTINCT FROM OLD.amount AND NEW.amount_dec IS NOT DISTINCT FROM OLD.amount_dec THEN
      NEW.amount_dec := NEW.amount;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION mc_sync_child_holdings_legacy() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency_code IS DISTINCT FROM mc_legacy_currency_code() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.shares_dec IS NULL THEN NEW.shares_dec := NEW.shares; END IF;
    IF NEW.avg_price_dec IS NULL THEN NEW.avg_price_dec := NEW.avg_price; END IF;
    IF NEW.current_price_dec IS NULL THEN NEW.current_price_dec := NEW.current_price; END IF;
  ELSE
    IF NEW.shares IS DISTINCT FROM OLD.shares AND NEW.shares_dec IS NOT DISTINCT FROM OLD.shares_dec THEN
      NEW.shares_dec := NEW.shares;
    END IF;
    IF NEW.avg_price IS DISTINCT FROM OLD.avg_price AND NEW.avg_price_dec IS NOT DISTINCT FROM OLD.avg_price_dec THEN
      NEW.avg_price_dec := NEW.avg_price;
    END IF;
    IF NEW.current_price IS DISTINCT FROM OLD.current_price AND NEW.current_price_dec IS NOT DISTINCT FROM OLD.current_price_dec THEN
      NEW.current_price_dec := NEW.current_price;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION mc_sync_portfolio_value_snapshots_legacy() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency_code IS DISTINCT FROM mc_legacy_currency_code() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.total_value_dec IS NULL THEN NEW.total_value_dec := NEW.total_value; END IF;
    IF NEW.total_cost_dec IS NULL THEN NEW.total_cost_dec := NEW.total_cost; END IF;
  ELSE
    IF NEW.total_value IS DISTINCT FROM OLD.total_value AND NEW.total_value_dec IS NOT DISTINCT FROM OLD.total_value_dec THEN
      NEW.total_value_dec := NEW.total_value;
    END IF;
    IF NEW.total_cost IS DISTINCT FROM OLD.total_cost AND NEW.total_cost_dec IS NOT DISTINCT FROM OLD.total_cost_dec THEN
      NEW.total_cost_dec := NEW.total_cost;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE TRIGGER trg_mc_sync_holdings
  BEFORE INSERT OR UPDATE ON holdings
  FOR EACH ROW EXECUTE FUNCTION mc_sync_holdings_legacy();
CREATE OR REPLACE TRIGGER trg_mc_sync_cost_basis
  BEFORE INSERT OR UPDATE ON cost_basis
  FOR EACH ROW EXECUTE FUNCTION mc_sync_cost_basis_legacy();
CREATE OR REPLACE TRIGGER trg_mc_sync_purchase_records
  BEFORE INSERT OR UPDATE ON purchase_records
  FOR EACH ROW EXECUTE FUNCTION mc_sync_purchase_records_legacy();
CREATE OR REPLACE TRIGGER trg_mc_sync_purchase_items
  BEFORE INSERT OR UPDATE ON purchase_items
  FOR EACH ROW EXECUTE FUNCTION mc_sync_purchase_items_legacy();
CREATE OR REPLACE TRIGGER trg_mc_sync_sell_items
  BEFORE INSERT OR UPDATE ON sell_items
  FOR EACH ROW EXECUTE FUNCTION mc_sync_sell_items_legacy();
CREATE OR REPLACE TRIGGER trg_mc_sync_dividends
  BEFORE INSERT OR UPDATE ON dividends
  FOR EACH ROW EXECUTE FUNCTION mc_sync_dividends_legacy();
CREATE OR REPLACE TRIGGER trg_mc_sync_child_holdings
  BEFORE INSERT OR UPDATE ON child_holdings
  FOR EACH ROW EXECUTE FUNCTION mc_sync_child_holdings_legacy();
CREATE OR REPLACE TRIGGER trg_mc_sync_portfolio_value_snapshots
  BEFORE INSERT OR UPDATE ON portfolio_value_snapshots
  FOR EACH ROW EXECUTE FUNCTION mc_sync_portfolio_value_snapshots_legacy();
