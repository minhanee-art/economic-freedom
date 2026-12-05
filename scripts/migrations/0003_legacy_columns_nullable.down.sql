-- 0003 되돌리기: 옛 INTEGER 금액·수량 컬럼을 다시 NOT NULL 로 만들고 "원화 행 옛 값 있음" CHECK 를 지운다.
--
-- 안전 검사: 외화(통화가 mc_legacy_currency_code() 가 아닌) 행이 하나라도 있으면 아무것도 바꾸지 않고 멈춘다.
-- 외화 행은 옛 컬럼이 비어 있거나(NULL) 원화 정수로 표현할 수 없는 값(소수 수량·센트 단가)이라, 되돌리면 옛 코드가
-- 그 행을 원화로 잘못 읽는다. 어떤 행을 지울지는 사람이 정할 일이라 강제로 진행하는 옵션은 두지 않는다.
--   찾기: SELECT 'holdings', id FROM holdings WHERE currency_code <> mc_legacy_currency_code()  (아래 7개 표 모두)
-- 순서: 외화 입력 기능 플래그(FOREIGN_WRITES_ENABLED)를 먼저 끄고, 외화 행을 정리한 뒤 실행한다.
-- 여러 번 실행해도 안전하다.

DO $$
DECLARE
  t RECORD;
  n BIGINT;
  found TEXT[] := ARRAY[]::TEXT[];
BEGIN
  FOR t IN
    SELECT unnest(ARRAY['holdings', 'cost_basis', 'purchase_records', 'purchase_items', 'sell_items', 'dividends', 'child_holdings']) AS tbl
  LOOP
    EXECUTE format('SELECT COUNT(*) FROM %I WHERE currency_code IS DISTINCT FROM mc_legacy_currency_code()', t.tbl) INTO n;
    IF n > 0 THEN found := found || format('%s %s행', t.tbl, n); END IF;
  END LOOP;
  IF cardinality(found) > 0 THEN
    RAISE EXCEPTION '0003 down 을 멈춤: 외화 행이 있습니다 — %', array_to_string(found, ', ')
      USING HINT = '기능 플래그를 끄고 외화 행을 정리한 뒤 다시 실행하세요.';
  END IF;
END $$;

ALTER TABLE holdings
  DROP CONSTRAINT IF EXISTS holdings_legacy_values_present,
  ALTER COLUMN shares SET NOT NULL, ALTER COLUMN current_price SET NOT NULL;
ALTER TABLE cost_basis
  DROP CONSTRAINT IF EXISTS cost_basis_legacy_values_present,
  ALTER COLUMN total_cost SET NOT NULL, ALTER COLUMN total_shares SET NOT NULL;
ALTER TABLE purchase_records
  DROP CONSTRAINT IF EXISTS purchase_records_legacy_values_present,
  ALTER COLUMN total_spent SET NOT NULL;
ALTER TABLE purchase_items
  DROP CONSTRAINT IF EXISTS purchase_items_legacy_values_present,
  ALTER COLUMN quantity SET NOT NULL, ALTER COLUMN price_at_purchase SET NOT NULL, ALTER COLUMN cost SET NOT NULL;
ALTER TABLE sell_items
  DROP CONSTRAINT IF EXISTS sell_items_legacy_values_present,
  ALTER COLUMN quantity SET NOT NULL, ALTER COLUMN price SET NOT NULL;
ALTER TABLE dividends
  DROP CONSTRAINT IF EXISTS dividends_legacy_values_present,
  ALTER COLUMN amount SET NOT NULL;
ALTER TABLE child_holdings
  DROP CONSTRAINT IF EXISTS child_holdings_legacy_values_present,
  ALTER COLUMN shares SET NOT NULL, ALTER COLUMN avg_price SET NOT NULL, ALTER COLUMN current_price SET NOT NULL;
