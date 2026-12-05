-- 0002 되돌리기: dividends UNIQUE (holding_id, date) 를 되살리고 출처·중복 방지 키를 지운다.
--
-- 안전 검사: 같은 종목·같은 날 배당이 2건 이상 있으면 유니크 제약을 되살릴 수 없다. 어느 행을 지울지는 사람이 정할
-- 일이므로 아무것도 바꾸지 않고 멈춘다(강제로 진행하는 옵션은 두지 않는다). 해당 행을 직접 합치거나 지운 뒤 다시 실행한다.
--   찾기: SELECT holding_id, date, COUNT(*) FROM dividends GROUP BY 1, 2 HAVING COUNT(*) > 1;
-- source·source_key 는 중복 방지용 표시라 지워도 금액·날짜 정보는 남는다(옛 코드는 이 컬럼을 쓰지 않는다).
--
-- 순서: 옛 코드(ON CONFLICT (holding_id, date))로 되돌릴 때는 이 down 을 먼저 적용하고 옛 코드를 배포한다.
-- 여러 번 실행해도 안전하다.

DO $$
DECLARE
  n BIGINT;
  sample TEXT;
BEGIN
  SELECT COUNT(*), string_agg(format('%s %s (%s건)', holding_id, date, cnt), ', ')
    INTO n, sample
  FROM (
    SELECT holding_id, date, COUNT(*) AS cnt FROM dividends GROUP BY holding_id, date HAVING COUNT(*) > 1
    ORDER BY holding_id, date LIMIT 20
  ) dup;
  IF n > 0 THEN
    RAISE EXCEPTION '0002 down 을 멈춤: 같은 종목·같은 날 배당이 여러 건인 곳이 있습니다 — %', sample
      USING HINT = '해당 행을 합치거나 지운 뒤 다시 실행하세요: SELECT holding_id, date, COUNT(*) FROM dividends GROUP BY 1, 2 HAVING COUNT(*) > 1';
  END IF;
END $$;

DROP INDEX IF EXISTS idx_dividends_source_key;
ALTER TABLE dividends
  DROP CONSTRAINT IF EXISTS dividends_source_key_needs_source,
  DROP COLUMN IF EXISTS source_key,
  DROP COLUMN IF EXISTS source;
DROP INDEX IF EXISTS idx_dividends_holding_date;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint con
    WHERE con.conrelid = 'public.dividends'::regclass AND con.contype = 'u'
      AND (SELECT array_agg(att.attname::text ORDER BY att.attname)
           FROM unnest(con.conkey) AS k(attnum)
           JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum) = ARRAY['date', 'holding_id']
  ) THEN
    ALTER TABLE dividends ADD CONSTRAINT dividends_holding_id_date_key UNIQUE (holding_id, date);
  END IF;
END $$;
