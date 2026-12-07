-- 0006 되돌리기: 원화 행 옛 컬럼을 ROUND(새)로 다시 채우고, DEFAULT 0 · CHECK 7개(0003) · 스냅샷 NOT NULL 을
-- 0006 적용 전과 같은 정의로 되살린다.
--
-- 전제: PR-1(새 값 기준 이중 기록) 이후 코드가 돌고 있어야 한다. 그보다 오래된 코드는 옛 컬럼을 기준으로 읽고 누적한다.
--   0007(옛 컬럼 삭제)이 적용된 DB 라면 0007 down 을 먼저 한다(계획 §5-2: 0007 down → PR-1 재배포 → 0006 down).
--
-- 사전 검사(하나라도 걸리면 아무것도 바꾸지 않고 멈춘다)
--   1) 옛 컬럼 16개가 있어야 한다(0007 미적용).
--   2) 원화 *_dec 에 소수가 있거나 int4 범위 밖 값이 있으면 멈춘다(정의는 계획 부록 A-3·A-4 — 스냅샷은 통화로 거르지 않고
--      소수와 2^53 초과를 본다). 옛 INTEGER 컬럼으로 정확히 옮길 수 없는 값이라, 되살린 CHECK 아래에서 옛 코드가 지어낸
--      값을 읽게 된다. 이 경우 0006 상태(PR-1 코드)에 머문다(계획 D14).
--
-- 하는 일
--   3) 8개 표의 켜져 있는 사용자 트리거(지금은 trg_{holdings,cost_basis,child_holdings}_updated_at)를 잠시 끄고, 원화 행의
--      옛 값이 ROUND(새)와 다른 행만 옛 값 = ROUND(새)로 채운다. 스냅샷은 total_value = ROUND(total_value_dec),
--      total_cost = ROUND(total_cost_dec)(통화로 거르지 않는다 — 부록 A-2 와 같다). 스냅샷 옛 컬럼은 NUMERIC 이지만 0006 전
--      앱(portfolio-returns.ts, LEGACY_SCALE 0)은 소수 0자리로 썼으므로 같은 표기(1234567, 1234567.0000 이 아님)로 되돌린다
--      — 사전 검사 2)가 소수를 막으므로 값 손실은 없다. 수치가 이미 같은 행은 건드리지 않는다.
--      그 뒤 끈 트리거만 원래 실행 모드(O 일반·R REPLICA·A ALWAYS)로 다시 켠다. 원래 꺼져 있던(D) 트리거는 그대로다.
--      updated_at 은 바뀌지 않는다.
--   4) DEFAULT 0(10개), CHECK *_legacy_values_present 7개(0003 과 같은 식), 스냅샷 옛 컬럼 2개 NOT NULL 을 되살린다.
--
-- 검사와 되채우기·제약 복원 사이에 쓰기가 끼어들지 않도록 8개 표에 쓰기 잠금(SHARE ROW EXCLUSIVE — ALTER TABLE …
-- DISABLE TRIGGER 와 같은 수준)을 먼저 잡는다. 뒤의 DEFAULT·NOT NULL·CHECK 변경은 그 표의 잠금을 ACCESS EXCLUSIVE 로
-- 올리므로, 그때부터 트랜잭션이 끝날 때까지는 읽기도 기다린다(운영 규모에서는 1초 안, 계획 §6-2). 잠금은 트랜잭션이 끝날 때까지 유지되므로 이 파일은 반드시 한 트랜잭션으로
-- 실행한다(scripts/migrate.mjs, 또는 psql -1).
-- 시간 제한(계획 §6-2): statement_timeout 30s 를 SET LOCAL 로 건다(트랜잭션이 끝나면 풀린다). lock_timeout 이 없으면
-- (직접 실행) 3s 를 건다 — 도구는 --lock-timeout 값(기본 3s)을 이미 걸어 둔다. 시간 안에 잠금을 못 잡거나 문장이 끝나지
-- 않으면 아무것도 바꾸지 않고 실패한다(도구는 잠금 시간 초과 때 종료 코드 3).
-- 여러 번 실행해도 안전하다(값이 같은 행은 건드리지 않고, 있는 제약은 다시 만들지 않는다).

SET LOCAL statement_timeout = '30s';
DO $$
BEGIN
  IF current_setting('lock_timeout') = '0' THEN
    PERFORM set_config('lock_timeout', '3s', true);
  END IF;
END $$;

LOCK TABLE holdings, cost_basis, purchase_records, purchase_items, sell_items, dividends, child_holdings,
  portfolio_value_snapshots IN SHARE ROW EXCLUSIVE MODE;

-- ── 사전 검사 1: 옛 컬럼 16개 ───────────────────────────────────────────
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
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION '0006 down 을 멈춤: %', array_to_string(problems, '; ')
      USING HINT = '0007 을 먼저 되돌려 옛 컬럼을 복원한 뒤 다시 실행하세요.';
  END IF;
END $$;

-- ── 사전 검사 2: 옛 INTEGER 로 옮길 수 없는 원화 *_dec (부록 A-3 소수, A-4 int4 범위 밖) ─────────
DO $$
DECLARE
  frac TEXT;
  frac_total BIGINT;
  wide TEXT;
  wide_total BIGINT;
BEGIN
  SELECT string_agg(format('%s %s행', t, n), ', ' ORDER BY ord) FILTER (WHERE n > 0), SUM(n) INTO frac, frac_total FROM (
    SELECT 1 AS ord, 'holdings' AS t, COUNT(*) FILTER (WHERE shares_dec <> trunc(shares_dec) OR current_price_dec <> trunc(current_price_dec)) AS n
      FROM holdings WHERE currency_code = mc_legacy_currency_code()
    UNION ALL SELECT 2, 'cost_basis', COUNT(*) FILTER (WHERE total_cost_dec <> trunc(total_cost_dec) OR total_shares_dec <> trunc(total_shares_dec))
      FROM cost_basis WHERE currency_code = mc_legacy_currency_code()
    UNION ALL SELECT 3, 'purchase_records', COUNT(*) FILTER (WHERE total_spent_dec <> trunc(total_spent_dec))
      FROM purchase_records WHERE currency_code = mc_legacy_currency_code()
    UNION ALL SELECT 4, 'purchase_items', COUNT(*) FILTER (WHERE quantity_dec <> trunc(quantity_dec) OR price_dec <> trunc(price_dec) OR amount_dec <> trunc(amount_dec))
      FROM purchase_items WHERE currency_code = mc_legacy_currency_code()
    UNION ALL SELECT 5, 'sell_items', COUNT(*) FILTER (WHERE quantity_dec <> trunc(quantity_dec) OR price_dec <> trunc(price_dec))
      FROM sell_items WHERE currency_code = mc_legacy_currency_code()
    UNION ALL SELECT 6, 'dividends', COUNT(*) FILTER (WHERE amount_dec <> trunc(amount_dec))
      FROM dividends WHERE currency_code = mc_legacy_currency_code()
    UNION ALL SELECT 7, 'child_holdings', COUNT(*) FILTER (WHERE shares_dec <> trunc(shares_dec) OR avg_price_dec <> trunc(avg_price_dec) OR current_price_dec <> trunc(current_price_dec))
      FROM child_holdings WHERE currency_code = mc_legacy_currency_code()
    UNION ALL SELECT 8, 'snapshots', COUNT(*) FILTER (WHERE total_value_dec <> trunc(total_value_dec) OR total_cost_dec <> trunc(total_cost_dec))
      FROM portfolio_value_snapshots
  ) AS a3;
  SELECT string_agg(format('%s %s행', t, n), ', ' ORDER BY ord) FILTER (WHERE n > 0), SUM(n) INTO wide, wide_total FROM (
    SELECT 1 AS ord, 'holdings' AS t, COUNT(*) FILTER (WHERE abs(shares_dec) > 2147483647 OR abs(current_price_dec) > 2147483647) AS n
      FROM holdings WHERE currency_code = mc_legacy_currency_code()
    UNION ALL SELECT 2, 'cost_basis', COUNT(*) FILTER (WHERE abs(total_cost_dec) > 2147483647 OR abs(total_shares_dec) > 2147483647)
      FROM cost_basis WHERE currency_code = mc_legacy_currency_code()
    UNION ALL SELECT 3, 'purchase_records', COUNT(*) FILTER (WHERE abs(total_spent_dec) > 2147483647)
      FROM purchase_records WHERE currency_code = mc_legacy_currency_code()
    UNION ALL SELECT 4, 'purchase_items', COUNT(*) FILTER (WHERE abs(quantity_dec) > 2147483647 OR abs(price_dec) > 2147483647 OR abs(amount_dec) > 2147483647)
      FROM purchase_items WHERE currency_code = mc_legacy_currency_code()
    UNION ALL SELECT 5, 'sell_items', COUNT(*) FILTER (WHERE abs(quantity_dec) > 2147483647 OR abs(price_dec) > 2147483647)
      FROM sell_items WHERE currency_code = mc_legacy_currency_code()
    UNION ALL SELECT 6, 'dividends', COUNT(*) FILTER (WHERE abs(amount_dec) > 2147483647)
      FROM dividends WHERE currency_code = mc_legacy_currency_code()
    UNION ALL SELECT 7, 'child_holdings', COUNT(*) FILTER (WHERE abs(shares_dec) > 2147483647 OR abs(avg_price_dec) > 2147483647 OR abs(current_price_dec) > 2147483647)
      FROM child_holdings WHERE currency_code = mc_legacy_currency_code()
    UNION ALL SELECT 8, 'snapshots_over_2^53', COUNT(*) FILTER (WHERE abs(total_value_dec) > 9007199254740991 OR abs(total_cost_dec) > 9007199254740991)
      FROM portfolio_value_snapshots
  ) AS a4;
  IF frac_total > 0 OR wide_total > 0 THEN
    RAISE EXCEPTION '0006 down 을 멈춤: 옛 INTEGER 로 옮길 수 없는 원화 값 — 소수(A-3) %행%, 범위 밖(A-4) %행%',
      frac_total, COALESCE(' (' || frac || ')', ''), wide_total, COALESCE(' (' || wide || ')', '')
      USING HINT = '0006 상태(PR-1 이후 코드)에 머무릅니다(계획 D14). 값을 고칠지는 사람이 정합니다 — 고친 뒤 부록 A-3·A-4 가 모두 0 이면 다시 실행하세요.';
  END IF;
END $$;

-- ── 1. 원화 행 옛 값 = ROUND(새) 되채우기 (updated_at 을 바꾸지 않도록 사용자 트리거를 잠시 끈다) ─────
DO $$
DECLARE
  tg RECORD;
  rels TEXT[] := ARRAY[]::TEXT[];
  names TEXT[] := ARRAY[]::TEXT[];
  modes TEXT[] := ARRAY[]::TEXT[];
  i INT;
BEGIN
  FOR tg IN
    SELECT c.relname, t.tgname, t.tgenabled::text AS mode FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public' AND NOT t.tgisinternal AND t.tgenabled <> 'D'
      AND c.relname IN ('holdings', 'cost_basis', 'purchase_records', 'purchase_items', 'sell_items', 'dividends',
                        'child_holdings', 'portfolio_value_snapshots')
    ORDER BY 1, 2
  LOOP
    EXECUTE format('ALTER TABLE %I DISABLE TRIGGER %I', tg.relname, tg.tgname);
    rels := rels || tg.relname::text;
    names := names || tg.tgname::text;
    modes := modes || tg.mode;
  END LOOP;

  UPDATE holdings SET shares = ROUND(shares_dec)::int, current_price = ROUND(current_price_dec)::int
    WHERE currency_code = mc_legacy_currency_code()
      AND (shares IS DISTINCT FROM ROUND(shares_dec) OR current_price IS DISTINCT FROM ROUND(current_price_dec));
  UPDATE cost_basis SET total_cost = ROUND(total_cost_dec)::int, total_shares = ROUND(total_shares_dec)::int
    WHERE currency_code = mc_legacy_currency_code()
      AND (total_cost IS DISTINCT FROM ROUND(total_cost_dec) OR total_shares IS DISTINCT FROM ROUND(total_shares_dec));
  UPDATE purchase_records SET total_spent = ROUND(total_spent_dec)::int
    WHERE currency_code = mc_legacy_currency_code() AND total_spent IS DISTINCT FROM ROUND(total_spent_dec);
  UPDATE purchase_items
    SET quantity = ROUND(quantity_dec)::int, price_at_purchase = ROUND(price_dec)::int, cost = ROUND(amount_dec)::int
    WHERE currency_code = mc_legacy_currency_code()
      AND (quantity IS DISTINCT FROM ROUND(quantity_dec) OR price_at_purchase IS DISTINCT FROM ROUND(price_dec)
           OR cost IS DISTINCT FROM ROUND(amount_dec));
  UPDATE sell_items SET quantity = ROUND(quantity_dec)::int, price = ROUND(price_dec)::int
    WHERE currency_code = mc_legacy_currency_code()
      AND (quantity IS DISTINCT FROM ROUND(quantity_dec) OR price IS DISTINCT FROM ROUND(price_dec));
  UPDATE dividends SET amount = ROUND(amount_dec)::int
    WHERE currency_code = mc_legacy_currency_code() AND amount IS DISTINCT FROM ROUND(amount_dec);
  UPDATE child_holdings
    SET shares = ROUND(shares_dec)::int, avg_price = ROUND(avg_price_dec)::int, current_price = ROUND(current_price_dec)::int
    WHERE currency_code = mc_legacy_currency_code()
      AND (shares IS DISTINCT FROM ROUND(shares_dec) OR avg_price IS DISTINCT FROM ROUND(avg_price_dec)
           OR current_price IS DISTINCT FROM ROUND(current_price_dec));
  -- 0자리 표기(ROUND 결과 numeric 의 scale 0). 비교는 수치로 한다 — 410000 과 410000.0000 은 같아서 건드리지 않는다.
  UPDATE portfolio_value_snapshots SET total_value = ROUND(total_value_dec), total_cost = ROUND(total_cost_dec)
    WHERE total_value IS DISTINCT FROM ROUND(total_value_dec) OR total_cost IS DISTINCT FROM ROUND(total_cost_dec);

  -- 끈 트리거만 원래 실행 모드로 다시 켠다(원래 꺼져 있던 트리거는 그대로 둔다)
  FOR i IN 1 .. coalesce(array_length(rels, 1), 0) LOOP
    EXECUTE format('ALTER TABLE %I ENABLE %s TRIGGER %I', rels[i],
      CASE modes[i] WHEN 'R' THEN 'REPLICA' WHEN 'A' THEN 'ALWAYS' ELSE '' END, names[i]);
  END LOOP;
END $$;

-- ── 2. DEFAULT 0 (0006 up 이 지운 10개) ─────────────────────────────────
ALTER TABLE holdings ALTER COLUMN shares SET DEFAULT 0, ALTER COLUMN current_price SET DEFAULT 0;
ALTER TABLE cost_basis ALTER COLUMN total_cost SET DEFAULT 0, ALTER COLUMN total_shares SET DEFAULT 0;
ALTER TABLE purchase_records ALTER COLUMN total_spent SET DEFAULT 0;
ALTER TABLE child_holdings
  ALTER COLUMN shares SET DEFAULT 0, ALTER COLUMN avg_price SET DEFAULT 0, ALTER COLUMN current_price SET DEFAULT 0;
ALTER TABLE portfolio_value_snapshots
  ALTER COLUMN total_value SET DEFAULT 0, ALTER COLUMN total_cost SET DEFAULT 0;

-- ── 3. 스냅샷 NOT NULL (1절이 모든 행을 total_*_dec(NOT NULL)로 채웠다) ─────────────────
ALTER TABLE portfolio_value_snapshots ALTER COLUMN total_value SET NOT NULL, ALTER COLUMN total_cost SET NOT NULL;

-- ── 4. "원화 행 옛 값 있음" CHECK 7개 — 0003_legacy_columns_nullable.up.sql 1절과 같은 식(바꾸지 말 것) ─────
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
