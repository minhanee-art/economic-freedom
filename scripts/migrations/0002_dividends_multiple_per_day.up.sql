-- 0002 배당: 같은 종목·같은 날 여러 건 허용 + 출처별 중복 방지 키
--
-- 하는 일
--   1) dividends 의 UNIQUE (holding_id, date) 제약을 없앤다. 특별배당·미국 종목처럼 같은 날 두 번 이상
--      받는 배당을 따로 기록할 수 있게 한다. 같은 컬럼의 조회용 일반 인덱스를 대신 둔다.
--   2) 중복 방지 키 컬럼을 더한다.
--        source      행을 만든 경로. 'manual'(단건 입력) | 'auto_etf'(분배금 자동 조회) | 'import'(거래내역 가져오기) …
--                    값 목록은 코드가 정한다. NULL = 이 마이그레이션 이전에 생긴 행(출처를 모름 — 지어내지 않는다).
--        source_key  같은 출처 안에서 "같은 내역"을 가리키는 키. 키가 있는 행은 (holding_id, source, source_key) 가
--                    유일하다 → 가져오기·자동 조회를 다시 실행해도 같은 내역이 두 번 들어가지 않는다.
--                    단건 입력은 키가 없다(NULL) — 매번 새 행이다.
--
-- 하지 않는 일
--   - 기존 행의 값을 바꾸지 않는다(source·source_key 는 NULL 로 둔다).
--
-- 배포 순서(중요)
--   옛 코드는 INSERT … ON CONFLICT (holding_id, date) 를 쓴다. 이 제약이 없어지면 옛 코드의 배당 저장이 오류가 난다.
--   그래서 이 마이그레이션은 "새 코드가 배포된 뒤"에 적용한다. 새 코드는 이 마이그레이션 전(컬럼 없음)에도 옛 방식으로
--   동작한다(src/lib/dividend-write.ts 참고).
--
-- 실행: scripts/migrate.mjs 가 이 파일 전체를 한 트랜잭션으로 실행한다. 본문은 neon-schema.sql 끝에도 그대로 들어 있다.
--       모든 문장은 여러 번 실행해도 안전하다.
-- 되돌리기: 0002_dividends_multiple_per_day.down.sql (같은 종목·같은 날 배당이 2건 이상이면 멈춘다)

-- ── 0. 출발 스키마 사전 검사 ───────────────────────────────────────────
-- scripts/verify-migration/check.mjs capture 가 아래 표시 줄 사이 블록을 READ ONLY 로 그대로 실행해 미리 보여 준다.
-- >>> precheck
DO $$
DECLARE
  problems TEXT[] := ARRAY[]::TEXT[];
  actual TEXT;
  r RECORD;
BEGIN
  IF to_regclass('public.dividends') IS NULL THEN
    RAISE EXCEPTION '0002 사전 검사 실패 — dividends 표가 없습니다.';
  END IF;
  FOR r IN SELECT * FROM (VALUES ('holding_id', 'uuid'), ('date', 'date')) AS v(col, expected) LOOP
    SELECT format_type(a.atttypid, a.atttypmod) INTO actual FROM pg_attribute a
      WHERE a.attrelid = 'public.dividends'::regclass AND a.attname = r.col AND a.attnum > 0 AND NOT a.attisdropped;
    IF actual IS DISTINCT FROM r.expected THEN
      problems := problems || format('dividends.%s 타입 %s (%s 필요)', r.col, COALESCE(actual, '없음'), r.expected);
    END IF;
  END LOOP;
  -- 이미 있는 새 컬럼(재실행)은 같은 타입이어야 한다
  FOR r IN SELECT * FROM (VALUES ('source', 'text'), ('source_key', 'text')) AS v(col, expected) LOOP
    SELECT format_type(a.atttypid, a.atttypmod) INTO actual FROM pg_attribute a
      WHERE a.attrelid = 'public.dividends'::regclass AND a.attname = r.col AND a.attnum > 0 AND NOT a.attisdropped;
    IF actual IS NOT NULL AND actual <> r.expected THEN
      problems := problems || format('이미 있는 컬럼 dividends.%s 타입 %s (%s 필요)', r.col, actual, r.expected);
    END IF;
  END LOOP;
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION '0002 사전 검사 실패: %', array_to_string(problems, '; ');
  END IF;
END $$;
-- <<< precheck

-- ── 1. UNIQUE (holding_id, date) 제거 ─────────────────────────────────
-- 이름에 기대지 않고 "dividends 의 (holding_id, date) 두 컬럼 유니크 제약"을 찾아 지운다
-- (neon-schema.sql 의 인라인 UNIQUE 는 dividends_holding_id_date_key 라는 이름이 된다).
DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT con.conname
    FROM pg_constraint con
    WHERE con.conrelid = 'public.dividends'::regclass
      AND con.contype = 'u'
      AND (SELECT array_agg(att.attname::text ORDER BY att.attname)
           FROM unnest(con.conkey) AS k(attnum)
           JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum) = ARRAY['date', 'holding_id']
  LOOP
    EXECUTE format('ALTER TABLE dividends DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
-- 종목·날짜로 찾는 조회(가져오기·자동 조회의 기존 행 확인)를 위한 일반 인덱스
CREATE INDEX IF NOT EXISTS idx_dividends_holding_date ON dividends(holding_id, date);

-- ── 2. 출처·중복 방지 키 ──────────────────────────────────────────────
ALTER TABLE dividends
  ADD COLUMN IF NOT EXISTS source TEXT CHECK (source IS NULL OR source ~ '^[a-z][a-z0-9_]{0,31}$'),
  ADD COLUMN IF NOT EXISTS source_key TEXT CHECK (source_key IS NULL OR length(source_key) BETWEEN 1 AND 200);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.dividends'::regclass AND conname = 'dividends_source_key_needs_source') THEN
    ALTER TABLE dividends ADD CONSTRAINT dividends_source_key_needs_source CHECK (source_key IS NULL OR source IS NOT NULL);
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS idx_dividends_source_key
  ON dividends(holding_id, source, source_key) WHERE source_key IS NOT NULL;
