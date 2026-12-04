-- 0001 다중 통화 기반 되돌리기
--
-- up 이 더한 것만 지운다. 옛 컬럼·제약·값은 up 이 건드리지 않았으므로 그대로 남는다.
-- portfolio_value_snapshots 표 자체는 지우지 않는다(up 이전에도 런타임 코드가 만들어 쓰던 표다).
--
-- 주의: 새 컬럼·새 표에만 있는 값은 사라진다. 이 PR 시점에는 새 컬럼에 옛 값의 복사본과 NULL 만 있으므로
-- 잃는 정보가 없다. 뒤 PR 이 새 컬럼에만 있는 값(외화·소수 수량·환율·실제 결제액)을 쓰기 시작한 뒤에는
-- 이 파일을 돌리면 그 값을 잃는다 — 그 단계의 되돌리기는 백업(Neon 브랜치) 복원으로 한다.
--
-- 여러 번 실행해도 안전하다(IF EXISTS).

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
