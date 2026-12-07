-- 0007 옛 INTEGER(스냅샷은 NUMERIC) 금액·수량 컬럼 16개를 지운다
--
-- !! 적용 조건 — 이 파일 안에서는 확인할 수 없으므로 사람이 먼저 확인한다 !!
--   - PR-3b(옛 컬럼 쓰기 제거, #121)가 운영에 배포된 뒤 7일 이상 관찰했다(계획 §5-5, D10).
--   - PR-4(이 파일과 같은 PR — 런타임 DDL 정리)의 병합과 같은 날 적용한다(순서는 무관 — PR-3b·PR-4 코드는 컬럼이 있어도
--     없어도 돈다).
--   - 적용 전 운영 절차(계획 §6-3): 부록 A 재실행(특히 A-6 legacy_not_null), pg_dump, Neon 백업 브랜치 pre-mc-0007(30일 이상),
--     복제본에서 계획 §5-3 롤백 연습 전체.
--
-- 왜
--   0005 로 동기화 트리거가, 0006 으로 "원화 행 옛 값 있음" CHECK·DEFAULT·스냅샷 NOT NULL 이 없어졌고, 앱(PR-3b)은 옛 컬럼을
--   읽지도 쓰지도 않는다. 옛 컬럼은 PR-3b 이전 행의 낡은 값과 그 뒤 행의 NULL 만 들고 있다. 구버전 앱(v7~v9)이 읽는 응답
--   필드(quantity·amount 등)는 이미 *_dec 에서 만든다(src/lib/legacy-contract.ts) — 응답 계약은 바뀌지 않는다.
--   (계획: ~/.mc-migrate/reports/REPORT-legacy-cols-v2.1-2026-12-06.md §3-1 PR-4, §5-1 0007)
--
-- 하는 일
--   1) 사전 검사(하나라도 걸리면 아무것도 바꾸지 않고 멈춘다)
--      a. 동기화 트리거 trg_mc_sync_* · 함수 mc_sync_*_legacy 가 0개(0005 적용됨). 트리거가 남아 있으면 컬럼을 지운 뒤
--         모든 UPDATE 가 'record "new" has no field' 로 실패한다(계획 §6-1 2번).
--      b. CHECK *_legacy_values_present 가 0개(0006 적용됨).
--      c. 옛 컬럼에 기대는 다른 객체(인덱스·뷰·CHECK·통계·정책·트리거 열 목록 등)가 없다. DROP COLUMN 은 인덱스·제약을
--         조용히 함께 지우므로, 저장소 스키마에 없는 것이 운영에 있으면 사람이 먼저 보고 정한다.
--      d. 옛 값이 NULL 이 아닌 외화 행이 0건(계획 D15). 외화 행의 옛 값은 *_dec 에서 다시 만들 수 없어(0006 down 은 원화 행만
--         채운다) 지우면 되살릴 수 없다. 걸리면 사람이 확인·승인한 뒤 NULL 로 정리하고 다시 실행한다:
--           UPDATE public.<표> SET <옛 컬럼들> = NULL WHERE currency_code <> public.mc_legacy_currency_code();
--         스냅샷은 통화로 거르지 않는다 — 0006 down 이 모든 스냅샷 행을 ROUND(total_*_dec)로 다시 채우므로 잃는 값이 없다.
--      e. 대상 8개 표에 저장소가 아는 트리거(trg_{holdings,cost_basis,child_holdings}_updated_at → public.update_updated_at())
--         밖의 사용자 트리거가 없다. 트리거 함수 본문(PL/pgSQL 문자열)이 NEW.shares 처럼 옛 컬럼을 참조해도 pg_depend 에는
--         남지 않아 c 가 잡지 못하고, 컬럼을 지운 뒤 그 표의 쓰기가 모두 실패한다. 걸리면 그 트리거를 사람이 보고 정한다.
--   0) 사전 검사 전에 대상 8개 표를 ACCESS EXCLUSIVE 로 잠그되 기다리지 않는다(NOWAIT). 검사 뒤 DROP 전에 다른 연결이
--      인덱스·트리거를 만들거나 외화 행 옛 값을 쓰지 못하게 한다. DROP COLUMN 이 어차피 같은 잠금을 잡으므로 더 막는 것은 없고,
--      약한 잠금을 잡았다가 올리면 생길 수 있는 교착(읽은 뒤 쓰려는 앱 트랜잭션과)을 피한다.
--      기다리지 않는 이유: 앱 쓰기는 여러 문장 트랜잭션(sql.transaction)으로 표를 차례로 잡는다(매수: purchase_records →
--      purchase_items → holdings → cost_basis, 전체 삭제: purchase_records → holdings → cost_basis). 0007 이 일부 표를 잡은 채
--      나머지를 기다리면 그런 트랜잭션과 교착하고(희생자가 앱 요청일 수도 있다), 기다리는 동안 그 표의 읽기도 모두 줄을 선다.
--      한 표라도 바로 못 잡으면 즉시 전부 되돌리고(아무것도 바뀌지 않음) 실행기가 종료 코드 3 으로 끝난다 — 다시 실행하면 된다.
--   2) 원화 행에서 옛 값 ≠ ROUND(새) 인 행 수(부록 A-2 정의 — PR-3b 이후 행은 옛 값이 NULL 이라 늘어난다)를 NOTICE 로 남긴다.
--      멈추지 않는다 — 원화 옛 값은 0006 down 이 *_dec 에서 다시 만든다.
--   3) DROP COLUMN IF EXISTS 16개.
--
-- 하지 않는 일
--   - *_dec 컬럼·행 값은 그대로다. 보관 표는 두지 않는다(계획 D5 — pg_dump·Neon 브랜치만).
--
-- 적용 뒤 롤백 하한(계획 §3-4): PR-3b. PR-1 로 돌아가려면 0007 down → 부록 A-3·A-4 = 0 확인 → PR-1 재배포 → 0006 down 순서.
-- 대상: 표·함수는 모두 public 으로 한정한다(search_path 에 같은 이름의 표가 먼저 있어도 public 표만 보고 바꾼다).
-- 실행: scripts/migrate.mjs 가 이 파일 전체를 한 트랜잭션으로 실행한다(대상 표 잠금을 바로 못 잡거나 다른 잠금을 lock_timeout
--   기본 3s 안에 못 잡으면 아무것도 바꾸지 않고 종료 코드 3 — 다시 실행한다). 직접 실행하면 lock_timeout 이 없을 때 3s 를 걸고, statement_timeout 30s 를 건다(SET LOCAL —
--   반드시 한 트랜잭션으로, psql -1). 모든 문장은 여러 번 실행해도 안전하다(이미 지운 컬럼은 사전 검사 c·d 와 2)에서 건너뛴다).
-- 되돌리기: 0007_drop_legacy_amount_columns.down.sql (빈 컬럼만 만든다 — 값은 0006 down 이 채운다)

-- ── 0. 잠금(사전 검사부터 DROP 까지 대상 표를 바꾸지 못하게 — 기다리지 않는다) ──────────────────
SET LOCAL statement_timeout = '30s';
DO $$
BEGIN
  IF current_setting('lock_timeout') = '0' THEN
    PERFORM set_config('lock_timeout', '3s', true);
  END IF;
END $$;
LOCK TABLE public.holdings, public.cost_basis, public.purchase_records, public.purchase_items, public.sell_items, public.dividends,
  public.child_holdings, public.portfolio_value_snapshots IN ACCESS EXCLUSIVE MODE NOWAIT;

-- ── 1. 출발 스키마 사전 검사 ───────────────────────────────────────────
-- >>> precheck
DO $$
DECLARE
  r RECORD;
  problems TEXT[] := ARRAY[]::TEXT[];
  deps TEXT;
  foreign_rows TEXT;
  n BIGINT;
BEGIN
  IF to_regprocedure('public.mc_legacy_currency_code()') IS NULL THEN
    problems := problems || 'function mc_legacy_currency_code() 없음(0001 필요)'::text;
  END IF;
  -- a. 0005: public 의 대상 8개 표에 걸린 동기화 트리거, public 의 동기화 함수(0006 up 과 같은 범위 — 다른 스키마의 같은 이름은 보지 않는다)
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
  -- b. 0006: public 표의 0003 CHECK
  SELECT COUNT(*) INTO n FROM pg_constraint c JOIN pg_namespace ns ON ns.oid = c.connamespace
    WHERE ns.nspname = 'public' AND c.contype = 'c' AND c.conname LIKE '%\_legacy\_values\_present';
  IF n > 0 THEN
    problems := problems || format('CHECK *_legacy_values_present %s개 남음(0006 필요)', n);
  END IF;
  -- c. 옛 컬럼에 기대는 객체(아직 남은 컬럼만 본다 — 다시 실행할 때는 지운 컬럼을 건너뛴다)
  SELECT string_agg(DISTINCT format('%s(%s.%s)', pg_describe_object(d.classid, d.objid, d.objsubid), v.tbl, v.col), ', ') INTO deps
    FROM (VALUES
      ('holdings', 'shares'), ('holdings', 'current_price'),
      ('cost_basis', 'total_cost'), ('cost_basis', 'total_shares'),
      ('purchase_records', 'total_spent'),
      ('purchase_items', 'quantity'), ('purchase_items', 'price_at_purchase'), ('purchase_items', 'cost'),
      ('sell_items', 'quantity'), ('sell_items', 'price'),
      ('dividends', 'amount'),
      ('child_holdings', 'shares'), ('child_holdings', 'avg_price'), ('child_holdings', 'current_price'),
      ('portfolio_value_snapshots', 'total_value'), ('portfolio_value_snapshots', 'total_cost')
    ) AS v(tbl, col)
    JOIN pg_attribute a ON a.attrelid = to_regclass(format('public.%I', v.tbl)) AND a.attname = v.col AND a.attnum > 0 AND NOT a.attisdropped
    JOIN pg_depend d ON d.refclassid = 'pg_class'::regclass AND d.refobjid = a.attrelid AND d.refobjsubid = a.attnum
    WHERE d.deptype IN ('n', 'a')
      -- b 가 따로 보고하는 0003 CHECK 는 빼고 센다(원인마다 한 번만 보고한다)
      AND NOT (d.classid = 'pg_constraint'::regclass AND EXISTS (
        SELECT 1 FROM pg_constraint c WHERE c.oid = d.objid AND c.contype = 'c' AND c.conname LIKE '%\_legacy\_values\_present'
      ));
  IF deps IS NOT NULL THEN
    problems := problems || format('옛 컬럼에 기대는 객체가 있음: %s', deps);
  END IF;
  -- e. 대상 8개 표의 사용자 트리거 가운데 저장소가 아는 것(updated_at)·a 가 따로 세는 trg_mc_sync_* 밖의 것
  SELECT string_agg(format('%s.%s(%s)', c.relname, t.tgname, t.tgfoid::regprocedure), ', ' ORDER BY c.relname, t.tgname) INTO deps
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE NOT t.tgisinternal
      AND t.tgrelid IN (
        SELECT to_regclass(format('public.%I', x)) FROM unnest(ARRAY['holdings', 'cost_basis', 'purchase_records', 'purchase_items',
          'sell_items', 'dividends', 'child_holdings', 'portfolio_value_snapshots']) AS x
      )
      AND t.tgname NOT LIKE 'trg\_mc\_sync\_%'
      AND NOT ((c.relname, t.tgname) IN (('holdings', 'trg_holdings_updated_at'), ('cost_basis', 'trg_cost_basis_updated_at'),
                                         ('child_holdings', 'trg_child_holdings_updated_at'))
               -- 기준 함수가 없으면 to_regprocedure 가 NULL — 비교가 NULL 이 되어 트리거가 조용히 빠지지 않게 false 로 본다
               AND COALESCE(t.tgfoid = to_regprocedure('public.update_updated_at()'), false));
  IF deps IS NOT NULL THEN
    problems := problems || format('저장소가 모르는 트리거가 있음: %s — 함수 본문이 옛 컬럼을 참조하면 지운 뒤 쓰기가 실패한다', deps);
  END IF;
  -- d. 옛 값이 남은 외화 행(D15). 표마다 남은 옛 컬럼만 본다.
  foreign_rows := NULL;
  FOR r IN
    SELECT v.tbl, string_agg(format('%I IS NOT NULL', v.col), ' OR ' ORDER BY v.ord) AS cond
    FROM (VALUES
      (1, 'holdings', 'shares'), (2, 'holdings', 'current_price'),
      (3, 'cost_basis', 'total_cost'), (4, 'cost_basis', 'total_shares'),
      (5, 'purchase_records', 'total_spent'),
      (6, 'purchase_items', 'quantity'), (7, 'purchase_items', 'price_at_purchase'), (8, 'purchase_items', 'cost'),
      (9, 'sell_items', 'quantity'), (10, 'sell_items', 'price'),
      (11, 'dividends', 'amount'),
      (12, 'child_holdings', 'shares'), (13, 'child_holdings', 'avg_price'), (14, 'child_holdings', 'current_price')
    ) AS v(ord, tbl, col)
    JOIN pg_attribute a ON a.attrelid = to_regclass(format('public.%I', v.tbl)) AND a.attname = v.col AND a.attnum > 0 AND NOT a.attisdropped
    GROUP BY v.tbl
    ORDER BY min(v.ord)
  LOOP
    EXECUTE format('SELECT COUNT(*) FROM public.%I WHERE currency_code IS DISTINCT FROM public.mc_legacy_currency_code() AND (%s)', r.tbl, r.cond) INTO n;
    IF n > 0 THEN
      foreign_rows := concat_ws(', ', foreign_rows, format('%s %s행', r.tbl, n));
    END IF;
  END LOOP;
  IF foreign_rows IS NOT NULL THEN
    problems := problems || format('옛 값이 남은 외화 행: %s — 지우면 되살릴 수 없다(D15). 사람이 확인·승인한 뒤 '
      'UPDATE public.<표> SET <옛 컬럼들> = NULL WHERE currency_code <> public.mc_legacy_currency_code() 로 정리하고 다시 실행한다', foreign_rows);
  END IF;
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION '0007 사전 검사 실패: %', array_to_string(problems, '; ')
      USING HINT = '0005(동기화 트리거 삭제)·0006(옛 컬럼 제약 해제)이 적용되고, 옛 값이 남은 외화 행이 없는 DB 에만 적용합니다.';
  END IF;
END $$;
-- <<< precheck

-- ── 2. 원화 행 옛 ≠ ROUND(새) 행 수 — 기록만 남긴다(멈추지 않는다) ───────────────────
DO $$
DECLARE
  r RECORD;
  n BIGINT;
  summary TEXT;
BEGIN
  FOR r IN
    SELECT v.tbl, v.ord_t, string_agg(format('%I IS DISTINCT FROM ROUND(%I)', v.col, v.dec_col), ' OR ' ORDER BY v.ord) AS cond,
           v.tbl <> 'portfolio_value_snapshots' AS by_currency
    FROM (VALUES
      (1, 1, 'holdings', 'shares', 'shares_dec'), (1, 2, 'holdings', 'current_price', 'current_price_dec'),
      (2, 3, 'cost_basis', 'total_cost', 'total_cost_dec'), (2, 4, 'cost_basis', 'total_shares', 'total_shares_dec'),
      (3, 5, 'purchase_records', 'total_spent', 'total_spent_dec'),
      (4, 6, 'purchase_items', 'quantity', 'quantity_dec'), (4, 7, 'purchase_items', 'price_at_purchase', 'price_dec'),
      (4, 8, 'purchase_items', 'cost', 'amount_dec'),
      (5, 9, 'sell_items', 'quantity', 'quantity_dec'), (5, 10, 'sell_items', 'price', 'price_dec'),
      (6, 11, 'dividends', 'amount', 'amount_dec'),
      (7, 12, 'child_holdings', 'shares', 'shares_dec'), (7, 13, 'child_holdings', 'avg_price', 'avg_price_dec'),
      (7, 14, 'child_holdings', 'current_price', 'current_price_dec'),
      (8, 15, 'portfolio_value_snapshots', 'total_value', 'total_value_dec'),
      (8, 16, 'portfolio_value_snapshots', 'total_cost', 'total_cost_dec')
    ) AS v(ord_t, ord, tbl, col, dec_col)
    JOIN pg_attribute a ON a.attrelid = to_regclass(format('public.%I', v.tbl)) AND a.attname = v.col AND a.attnum > 0 AND NOT a.attisdropped
    GROUP BY v.tbl, v.ord_t
    ORDER BY v.ord_t
  LOOP
    EXECUTE format('SELECT COUNT(*) FROM public.%I WHERE %s(%s)', r.tbl,
      CASE WHEN r.by_currency THEN 'currency_code = public.mc_legacy_currency_code() AND ' ELSE '' END, r.cond) INTO n;
    summary := concat_ws(', ', summary, format('%s %s행', r.tbl, n));
  END LOOP;
  IF summary IS NOT NULL THEN
    RAISE NOTICE '0007: 지우기 전 원화 행 옛 ≠ ROUND(새) (부록 A-2, 되돌리면 0006 down 이 *_dec 에서 다시 채운다): %', summary;
  END IF;
END $$;

-- ── 3. 옛 컬럼 16개 ─────────────────────────────────────────────────────
ALTER TABLE public.holdings DROP COLUMN IF EXISTS shares, DROP COLUMN IF EXISTS current_price;
ALTER TABLE public.cost_basis DROP COLUMN IF EXISTS total_cost, DROP COLUMN IF EXISTS total_shares;
ALTER TABLE public.purchase_records DROP COLUMN IF EXISTS total_spent;
ALTER TABLE public.purchase_items
  DROP COLUMN IF EXISTS quantity, DROP COLUMN IF EXISTS price_at_purchase, DROP COLUMN IF EXISTS cost;
ALTER TABLE public.sell_items DROP COLUMN IF EXISTS quantity, DROP COLUMN IF EXISTS price;
ALTER TABLE public.dividends DROP COLUMN IF EXISTS amount;
ALTER TABLE public.child_holdings
  DROP COLUMN IF EXISTS shares, DROP COLUMN IF EXISTS avg_price, DROP COLUMN IF EXISTS current_price;
ALTER TABLE public.portfolio_value_snapshots DROP COLUMN IF EXISTS total_value, DROP COLUMN IF EXISTS total_cost;
