-- 0007 되돌리기: 옛 컬럼 16개를 빈 컬럼(NULL 허용, DEFAULT 없음)으로 다시 만든다 — 0006 이 적용된 상태의 정의와 같다.
--
-- 값은 채우지 않는다. 원화 행의 옛 값 = ROUND(새)는 0006 down 이 *_dec 에서 다시 채운다(계획 §5-1). 외화 행의 옛 값은
-- 0007 up 사전 검사가 "남은 값 0" 일 때만 지웠으므로 잃은 값이 없다(사람이 승인해 NULL 로 정리한 값은 의도한 손실, D15).
-- 컬럼의 물리적 순서는 0007 전과 다르다(맨 뒤에 붙는다). 앱은 컬럼을 이름으로만 쓴다(SELECT * 는 CTE 안에서만).
--
-- 완전히 되돌리는 순서(계획 §5-2, §3-4): 이 파일 → 부록 A-3·A-4 = 0 확인 → PR-1 재배포 → 0006 down → (필요하면) 0005 down.
--   PR-3b·PR-4 코드는 옛 컬럼이 비어 있어도 돈다(읽지도 쓰지도 않는다). 이 파일만 돌리고 0006 상태에 머물러도 된다.
--
-- 사전 검사: 같은 이름의 컬럼이 이미 있으면 타입이 맞아야 한다(INTEGER 14개, 스냅샷 NUMERIC 2개). 다르면 아무것도 바꾸지
-- 않고 멈춘다 — ADD COLUMN IF NOT EXISTS 가 다른 타입의 컬럼을 그대로 두고 지나가지 않게 한다.
-- 여러 번 실행해도 안전하다(있는 컬럼은 다시 만들지 않는다).
-- 대상 표는 모두 public 으로 한정한다(search_path 에 같은 이름의 표가 먼저 있어도 public 표만 보고 바꾼다).
-- 사전 검사부터 ADD COLUMN 까지 다른 연결이 같은 이름의 컬럼을 끼워 넣지 못하게 대상 8개 표를 0007 up 과 같은 순서로
-- ACCESS EXCLUSIVE 로 먼저 잠그되 기다리지 않는다(NOWAIT — 여러 표를 차례로 잡는 앱 트랜잭션과 교착하지 않게, 이유는 0007 up 0)).
-- 한 표라도 바로 못 잡으면 아무것도 바꾸지 않고 실행기가 종료 코드 3 으로 끝난다 — 다시 실행한다. ADD COLUMN 이 어차피 같은 잠금을
-- 잡는다. 직접 실행하면 lock_timeout 이 없을 때 3s·statement_timeout 30s 를 건다(SET LOCAL — 반드시 한 트랜잭션으로, psql -1).

SET LOCAL statement_timeout = '30s';
DO $$
BEGIN
  IF current_setting('lock_timeout') = '0' THEN
    PERFORM set_config('lock_timeout', '3s', true);
  END IF;
END $$;
LOCK TABLE public.holdings, public.cost_basis, public.purchase_records, public.purchase_items, public.sell_items, public.dividends,
  public.child_holdings, public.portfolio_value_snapshots IN ACCESS EXCLUSIVE MODE NOWAIT;

DO $$
DECLARE
  r RECORD;
  problems TEXT[] := ARRAY[]::TEXT[];
BEGIN
  FOR r IN
    SELECT v.tbl, v.col, v.typ, format_type(a.atttypid, a.atttypmod) AS actual
    FROM (VALUES
      ('holdings', 'shares', 'integer'), ('holdings', 'current_price', 'integer'),
      ('cost_basis', 'total_cost', 'integer'), ('cost_basis', 'total_shares', 'integer'),
      ('purchase_records', 'total_spent', 'integer'),
      ('purchase_items', 'quantity', 'integer'), ('purchase_items', 'price_at_purchase', 'integer'), ('purchase_items', 'cost', 'integer'),
      ('sell_items', 'quantity', 'integer'), ('sell_items', 'price', 'integer'),
      ('dividends', 'amount', 'integer'),
      ('child_holdings', 'shares', 'integer'), ('child_holdings', 'avg_price', 'integer'), ('child_holdings', 'current_price', 'integer'),
      ('portfolio_value_snapshots', 'total_value', 'numeric'), ('portfolio_value_snapshots', 'total_cost', 'numeric')
    ) AS v(tbl, col, typ)
    JOIN pg_attribute a ON a.attrelid = to_regclass(format('public.%I', v.tbl)) AND a.attname = v.col AND a.attnum > 0 AND NOT a.attisdropped
  LOOP
    IF r.actual <> r.typ THEN
      problems := problems || format('%s.%s 가 %s 로 이미 있음(%s 여야 함)', r.tbl, r.col, r.actual, r.typ);
    END IF;
  END LOOP;
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION '0007 down 을 멈춤: %', array_to_string(problems, '; ')
      USING HINT = '같은 이름의 다른 컬럼을 누가 만들었는지 확인한 뒤 정리하고 다시 실행하세요.';
  END IF;
END $$;

-- 0001 전 정의의 타입(INTEGER, 스냅샷 NUMERIC). 0006 뒤 상태와 같이 NULL 허용·DEFAULT 없음.
ALTER TABLE public.holdings ADD COLUMN IF NOT EXISTS shares INTEGER, ADD COLUMN IF NOT EXISTS current_price INTEGER;
ALTER TABLE public.cost_basis ADD COLUMN IF NOT EXISTS total_cost INTEGER, ADD COLUMN IF NOT EXISTS total_shares INTEGER;
ALTER TABLE public.purchase_records ADD COLUMN IF NOT EXISTS total_spent INTEGER;
ALTER TABLE public.purchase_items
  ADD COLUMN IF NOT EXISTS quantity INTEGER, ADD COLUMN IF NOT EXISTS price_at_purchase INTEGER, ADD COLUMN IF NOT EXISTS cost INTEGER;
ALTER TABLE public.sell_items ADD COLUMN IF NOT EXISTS quantity INTEGER, ADD COLUMN IF NOT EXISTS price INTEGER;
ALTER TABLE public.dividends ADD COLUMN IF NOT EXISTS amount INTEGER;
ALTER TABLE public.child_holdings
  ADD COLUMN IF NOT EXISTS shares INTEGER, ADD COLUMN IF NOT EXISTS avg_price INTEGER, ADD COLUMN IF NOT EXISTS current_price INTEGER;
ALTER TABLE public.portfolio_value_snapshots ADD COLUMN IF NOT EXISTS total_value NUMERIC, ADD COLUMN IF NOT EXISTS total_cost NUMERIC;
