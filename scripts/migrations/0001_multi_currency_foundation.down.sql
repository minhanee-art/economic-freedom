-- 0001 다중 통화 기반 되돌리기
--
-- up 이 더한 것만 지운다. 옛 컬럼·제약·값은 up 이 건드리지 않았으므로 그대로 남는다.
-- portfolio_value_snapshots 표 자체는 지우지 않는다(up 이전에도 런타임 코드가 만들어 쓰던 표다).
--
-- 0. 안전 검사 — 새 컬럼·새 표에만 있는 정보(옛 컬럼으로 복원할 수 없는 값)가 하나라도 있으면 아무것도 지우지 않고
--    예외로 멈춘다: 새 표의 행(종목 마스터·환율·예수금 원장/확인 잔액·스냅샷-환율 연결, 시드가 아닌 통화),
--    KRW 가 아닌 통화의 행, 옛 컬럼과 다른 새 컬럼 값(소수 수량·센트 단가 등), 결제액·환율·수수료·세전/세후·
--    제거 원가·종목 연결처럼 NULL 이 아닌 새 값, amount_basis 가 unknown 이 아닌 배당, fx_missing 인 스냅샷.
--    그 정보를 버리고 되돌리려면 같은 트랜잭션에서 SET LOCAL mc.allow_data_loss = 'on' 을 먼저 실행한다
--    (scripts/migrate.mjs down 0001 --force-discard-new-data). 그 전에 Neon 브랜치 백업을 남긴다.
--
-- 여러 번 실행해도 안전하다(IF EXISTS). 검사는 이미 지워진 표·컬럼을 건너뛴다.

-- 0. 잠금 — 안전 검사 전에 대상 표의 쓰기를 막는다(SHARE ROW EXCLUSIVE: 읽기는 되고 INSERT/UPDATE/DELETE 는 기다린다).
--    잠그지 않으면 검사(COUNT)가 아직 커밋되지 않은 동시 쓰기를 보지 못하고 통과한 뒤, 아래 DROP 이 그 커밋을 기다렸다가
--    컬럼을 지워 강제 옵션 없이 정보가 사라질 수 있다. 잠금은 트랜잭션이 끝날 때(DROP 뒤 COMMIT)까지 유지된다.
--    그래서 이 파일은 반드시 한 트랜잭션으로 실행한다(scripts/migrate.mjs, 또는 psql -1). 잠금 순서는 앱 쓰기(매수 기록 추가·삭제)와 같은
--    기록 → 보유 → 원가 순이다(다른 순서의 쓰기와 엇갈려도 교착 감지가 한쪽을 되돌릴 뿐, 데이터는 바뀌지 않는다). lock_timeout 이 없으면(직접 실행) 3s 를 건다 — 도구는 --lock-timeout 값을 이미 걸어 둔다.
--    시간 안에 잠금을 못 잡으면 아무것도 바꾸지 않고 실패한다(도구는 종료 코드 3).
DO $$
DECLARE
  t TEXT;
BEGIN
  IF current_setting('lock_timeout') = '0' THEN
    PERFORM set_config('lock_timeout', '3s', true);
  END IF;
  FOREACH t IN ARRAY ARRAY['purchase_records', 'purchase_items', 'holdings', 'cost_basis', 'sell_items', 'dividends', 'child_holdings', 'portfolio_value_snapshots', 'portfolio_value_snapshot_fx_rates', 'fx_rates', 'instruments', 'cash_balance_checks', 'cash_ledger_entries', 'currencies'] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('LOCK TABLE %I IN SHARE ROW EXCLUSIVE MODE', t);
    END IF;
  END LOOP;
END $$;

DO $$
DECLARE
  c RECORD;
  missing_column BOOLEAN;
  n BIGINT;
  problems TEXT[] := ARRAY[]::TEXT[];
  legacy TEXT;
BEGIN
  IF current_setting('mc.allow_data_loss', true) = 'on' THEN
    RAISE NOTICE '0001 down: mc.allow_data_loss = on — 새 컬럼·새 표에만 있는 정보를 버리고 되돌립니다.';
    RETURN;
  END IF;
  IF to_regprocedure('mc_legacy_currency_code()') IS NULL THEN
    RETURN; -- 이미 되돌렸거나 적용된 적이 없다
  END IF;
  EXECUTE 'SELECT mc_legacy_currency_code()' INTO legacy;

  FOR c IN
    SELECT * FROM (VALUES
      (1,  'instruments', ARRAY['id'], 'true', '종목 마스터 행'),
      (2,  'fx_rates', ARRAY['id'], 'true', '환율 행'),
      (3,  'cash_balance_checks', ARRAY['id'], 'true', '예수금 확인 잔액 행'),
      (4,  'cash_ledger_entries', ARRAY['id'], 'true', '예수금 원장 행'),
      (5,  'portfolio_value_snapshot_fx_rates', ARRAY['snapshot_id'], 'true', '스냅샷-환율 연결 행'),
      (6,  'currencies', ARRAY['code'], 'code NOT IN (''KRW'', ''USD'')', '시드가 아닌 통화'),
      (10, 'holdings', ARRAY['currency_code', 'shares_dec', 'current_price_dec', 'instrument_id'],
           'currency_code <> $1 OR shares_dec IS DISTINCT FROM shares::numeric OR current_price_dec IS DISTINCT FROM current_price::numeric OR instrument_id IS NOT NULL',
           '보유: 다른 통화·옛 값과 다른 수량/단가·종목 연결'),
      (11, 'cost_basis', ARRAY['currency_code', 'total_cost_dec', 'total_shares_dec', 'total_settled_krw'],
           'currency_code <> $1 OR total_cost_dec IS DISTINCT FROM total_cost::numeric OR total_shares_dec IS DISTINCT FROM total_shares::numeric OR total_settled_krw IS NOT NULL',
           '원가: 다른 통화·옛 값과 다른 원가/수량·원화 결제액'),
      (12, 'purchase_records', ARRAY['currency_code', 'total_spent_dec'],
           'currency_code <> $1 OR total_spent_dec IS DISTINCT FROM total_spent::numeric',
           '매수 기록: 다른 통화·옛 값과 다른 합계'),
      (13, 'purchase_items', ARRAY['currency_code', 'quantity_dec', 'price_dec', 'amount_dec', 'fx_rate', 'fx_rate_id', 'settled_krw', 'fee', 'fx_source'],
           'currency_code <> $1 OR quantity_dec IS DISTINCT FROM quantity::numeric OR price_dec IS DISTINCT FROM price_at_purchase::numeric OR amount_dec IS DISTINCT FROM cost::numeric OR num_nonnulls(fx_rate, fx_rate_id, settled_krw, fee, fx_source) > 0',
           '매수 항목: 다른 통화·옛 값과 다른 수량/단가/금액·환율·결제액·수수료'),
      (14, 'sell_items', ARRAY['currency_code', 'quantity_dec', 'price_dec', 'amount_dec', 'fx_rate', 'fx_rate_id', 'settled_krw', 'fee', 'fx_source', 'removed_cost_dec', 'removed_cost_krw', 'tax'],
           'currency_code <> $1 OR quantity_dec IS DISTINCT FROM quantity::numeric OR price_dec IS DISTINCT FROM price::numeric OR num_nonnulls(amount_dec, fx_rate, fx_rate_id, settled_krw, fee, fx_source, removed_cost_dec, removed_cost_krw, tax) > 0',
           '매도 항목: 다른 통화·옛 값과 다른 수량/단가·체결금액·환율·결제액·수수료·제거 원가·세금'),
      (15, 'dividends', ARRAY['currency_code', 'amount_dec', 'amount_basis', 'gross_amount', 'withholding_tax', 'net_amount', 'pay_fx_rate', 'pay_fx_rate_id', 'received_krw'],
           'currency_code <> $1 OR amount_dec IS DISTINCT FROM amount::numeric OR amount_basis <> ''unknown'' OR num_nonnulls(gross_amount, withholding_tax, net_amount, pay_fx_rate, pay_fx_rate_id, received_krw) > 0',
           '배당: 다른 통화·옛 값과 다른 금액·세전/세후·지급일 환율·원화 입금액'),
      (16, 'child_holdings', ARRAY['currency_code', 'shares_dec', 'avg_price_dec', 'current_price_dec', 'instrument_id'],
           'currency_code <> $1 OR shares_dec IS DISTINCT FROM shares::numeric OR avg_price_dec IS DISTINCT FROM avg_price::numeric OR current_price_dec IS DISTINCT FROM current_price::numeric OR instrument_id IS NOT NULL',
           '자녀 보유: 다른 통화·옛 값과 다른 수량/단가·종목 연결'),
      (17, 'portfolio_value_snapshots', ARRAY['currency_code', 'total_value_dec', 'total_cost_dec', 'fx_missing'],
           'currency_code <> $1 OR total_value_dec IS DISTINCT FROM total_value OR total_cost_dec IS DISTINCT FROM total_cost OR fx_missing',
           '스냅샷: 다른 통화·옛 값과 다른 평가/원가·환율 누락 표시')
    ) AS v(ord, tbl, cols, cond, label)
    ORDER BY ord
  LOOP
    IF to_regclass(format('public.%I', c.tbl)) IS NULL THEN CONTINUE; END IF;
    SELECT EXISTS (
      SELECT 1 FROM unnest(c.cols) AS col
      WHERE NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = c.tbl AND column_name = col
      )
    ) INTO missing_column;
    IF missing_column THEN CONTINUE; END IF;
    EXECUTE format('SELECT COUNT(*) FROM %I WHERE %s', c.tbl, c.cond) INTO n USING legacy;
    IF n > 0 THEN
      problems := problems || format('%s %s행 (%s)', c.label, n, c.tbl);
    END IF;
  END LOOP;

  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION '0001 down 을 멈춤: 되돌리면 잃는 정보가 있습니다 — %', array_to_string(problems, '; ')
      USING HINT = '버려도 되면 백업 후 scripts/migrate.mjs down 0001 --force-discard-new-data (SET LOCAL mc.allow_data_loss = on)';
  END IF;
END $$;

-- 1. 동기화 트리거와 함수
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

-- 2. 새 표 (다른 표를 참조하는 쪽부터)
DROP TABLE IF EXISTS portfolio_value_snapshot_fx_rates;
DROP TABLE IF EXISTS cash_ledger_entries;
DROP TABLE IF EXISTS cash_balance_checks;

-- 3. 하위 표의 통화 FK 와 새 컬럼 (부모의 (id, currency_code) 유니크를 지우기 전에)
ALTER TABLE purchase_items
  DROP CONSTRAINT IF EXISTS purchase_items_record_currency_fkey,
  DROP CONSTRAINT IF EXISTS purchase_items_holding_currency_fkey,
  DROP COLUMN IF EXISTS currency_code,
  DROP COLUMN IF EXISTS quantity_dec,
  DROP COLUMN IF EXISTS price_dec,
  DROP COLUMN IF EXISTS amount_dec,
  DROP COLUMN IF EXISTS fx_rate,
  DROP COLUMN IF EXISTS fx_rate_id,
  DROP COLUMN IF EXISTS settled_krw,
  DROP COLUMN IF EXISTS fee,
  DROP COLUMN IF EXISTS fx_source;

ALTER TABLE sell_items
  DROP CONSTRAINT IF EXISTS sell_items_holding_currency_fkey,
  DROP COLUMN IF EXISTS currency_code,
  DROP COLUMN IF EXISTS quantity_dec,
  DROP COLUMN IF EXISTS price_dec,
  DROP COLUMN IF EXISTS amount_dec,
  DROP COLUMN IF EXISTS fx_rate,
  DROP COLUMN IF EXISTS fx_rate_id,
  DROP COLUMN IF EXISTS settled_krw,
  DROP COLUMN IF EXISTS fee,
  DROP COLUMN IF EXISTS fx_source,
  DROP COLUMN IF EXISTS removed_cost_dec,
  DROP COLUMN IF EXISTS removed_cost_krw,
  DROP COLUMN IF EXISTS tax;

ALTER TABLE dividends
  DROP CONSTRAINT IF EXISTS dividends_holding_currency_fkey,
  DROP CONSTRAINT IF EXISTS dividends_net_amount_consistency,
  DROP COLUMN IF EXISTS currency_code,
  DROP COLUMN IF EXISTS amount_dec,
  DROP COLUMN IF EXISTS amount_basis,
  DROP COLUMN IF EXISTS gross_amount,
  DROP COLUMN IF EXISTS withholding_tax,
  DROP COLUMN IF EXISTS net_amount,
  DROP COLUMN IF EXISTS pay_fx_rate,
  DROP COLUMN IF EXISTS pay_fx_rate_id,
  DROP COLUMN IF EXISTS received_krw;

ALTER TABLE cost_basis
  DROP CONSTRAINT IF EXISTS cost_basis_holding_currency_fkey,
  DROP COLUMN IF EXISTS currency_code,
  DROP COLUMN IF EXISTS total_cost_dec,
  DROP COLUMN IF EXISTS total_shares_dec,
  DROP COLUMN IF EXISTS total_settled_krw;

-- 4. 부모 표
ALTER TABLE purchase_records
  DROP CONSTRAINT IF EXISTS purchase_records_id_currency_key,
  DROP CONSTRAINT IF EXISTS purchase_records_currency_code_fkey,
  DROP COLUMN IF EXISTS currency_code,
  DROP COLUMN IF EXISTS total_spent_dec;

DROP INDEX IF EXISTS idx_holdings_instrument;
ALTER TABLE holdings
  DROP CONSTRAINT IF EXISTS holdings_instrument_currency_fkey,
  DROP CONSTRAINT IF EXISTS holdings_id_currency_key,
  DROP CONSTRAINT IF EXISTS holdings_currency_code_fkey,
  DROP COLUMN IF EXISTS instrument_id,
  DROP COLUMN IF EXISTS currency_code,
  DROP COLUMN IF EXISTS shares_dec,
  DROP COLUMN IF EXISTS current_price_dec;

DROP INDEX IF EXISTS idx_child_holdings_instrument;
ALTER TABLE child_holdings
  DROP CONSTRAINT IF EXISTS child_holdings_instrument_currency_fkey,
  DROP CONSTRAINT IF EXISTS child_holdings_currency_code_fkey,
  DROP COLUMN IF EXISTS instrument_id,
  DROP COLUMN IF EXISTS currency_code,
  DROP COLUMN IF EXISTS shares_dec,
  DROP COLUMN IF EXISTS avg_price_dec,
  DROP COLUMN IF EXISTS current_price_dec;

ALTER TABLE IF EXISTS portfolio_value_snapshots
  DROP CONSTRAINT IF EXISTS portfolio_value_snapshots_currency_code_fkey,
  DROP COLUMN IF EXISTS currency_code,
  DROP COLUMN IF EXISTS total_value_dec,
  DROP COLUMN IF EXISTS total_cost_dec,
  DROP COLUMN IF EXISTS fx_missing;

-- 5. 마스터 표와 통화 함수
DROP TABLE IF EXISTS fx_rates;
DROP TABLE IF EXISTS instruments;
DROP TABLE IF EXISTS currencies;
DROP FUNCTION IF EXISTS mc_legacy_currency_code();
