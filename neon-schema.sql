-- pension-manager Neon 스키마 (Supabase auth 제거, 커스텀 users 테이블 사용)

-- 1. users (인증용 — Supabase auth.users 대체)
--    password_hash는 Google OAuth 전용 계정을 위해 NULL 허용.
--    session_version은 JWT 폐기용 — 토큰의 sv 클레임과 다르면 무효. 비밀번호 설정·변경, Google 첫 연결 시 +1.
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  google_id TEXT UNIQUE,
  session_version INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- 기존 DB용 (src/lib/session-version.ts의 ensureSessionVersionSchema와 같은 문장)
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;

-- 2. profiles (사용자 프로필)
CREATE TABLE IF NOT EXISTS profiles (
  id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  display_name TEXT,
  monthly_budget INTEGER NOT NULL DEFAULT 300000,
  last_price_update TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. holdings (보유 종목)
CREATE TABLE IF NOT EXISTS holdings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  sub_category TEXT NOT NULL,
  current_price INTEGER NOT NULL DEFAULT 0,
  shares INTEGER NOT NULL DEFAULT 0,
  target_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
  expense_ratio NUMERIC(5,3) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. purchase_records (매수 기록)
CREATE TABLE IF NOT EXISTS purchase_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date DATE NOT NULL DEFAULT CURRENT_DATE,
  total_spent INTEGER NOT NULL DEFAULT 0,
  -- 포트폴리오 평가금액(원)은 INT 범위(~21억)를 넘을 수 있어 BIGINT 사용
  total_value_after BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. purchase_items (매수 상세)
CREATE TABLE IF NOT EXISTS purchase_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  record_id UUID NOT NULL REFERENCES purchase_records(id) ON DELETE CASCADE,
  holding_id UUID NOT NULL REFERENCES holdings(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  price_at_purchase INTEGER NOT NULL,
  cost INTEGER NOT NULL
);

-- 6. dividends (배당금 기록)
CREATE TABLE IF NOT EXISTS dividends (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  holding_id UUID NOT NULL REFERENCES holdings(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  date DATE NOT NULL DEFAULT CURRENT_DATE,
  memo TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (holding_id, date)
);

-- 7. cost_basis (원가 기록)
CREATE TABLE IF NOT EXISTS cost_basis (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  holding_id UUID NOT NULL REFERENCES holdings(id) ON DELETE CASCADE,
  total_cost INTEGER NOT NULL DEFAULT 0,
  total_shares INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. watchlist (감정분석 대상 종목)
CREATE TABLE IF NOT EXISTS watchlist (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  market TEXT NOT NULL DEFAULT 'KR',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, name)
);

-- 9. dividend_calendar (배당 캘린더)
CREATE TABLE IF NOT EXISTS dividend_calendar (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  stock TEXT NOT NULL,
  type TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. sell_items (매도 거래 영속화 — 재임포트 시 중복 차감 방지)
CREATE TABLE IF NOT EXISTS sell_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  holding_id UUID NOT NULL REFERENCES holdings(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  price INTEGER NOT NULL,
  date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. children (자녀 프로필 — 증여세 계산을 위해 생년월일 보관)
CREATE TABLE IF NOT EXISTS children (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  birth_date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. child_gifts (자녀 계좌 입금/증여 기록 — 증여와 정부지원금 등 비증여 입금 구분)
CREATE TABLE IF NOT EXISTS child_gifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  child_id UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  amount INTEGER NOT NULL,
  gift_type TEXT NOT NULL DEFAULT 'lump', -- 'lump'(일괄 증여) | 'installment'(분할/정기금 증여) | 'government_support'(정부지원금/비증여 입금)
  reported BOOLEAN NOT NULL DEFAULT false,
  report_date DATE,
  memo TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11. child_holdings (자녀 명의 계좌 보유 종목 — 간이 관리, 성인 holdings와 별도)
CREATE TABLE IF NOT EXISTS child_holdings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  child_id UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  shares INTEGER NOT NULL DEFAULT 0,
  avg_price INTEGER NOT NULL DEFAULT 0,
  current_price INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (child_id, code)
);

-- 인덱스
-- (idx_holdings_user_code 는 계좌별 유니크 idx_holdings_user_account_code 로 대체됨 — 12절 참고)
CREATE INDEX IF NOT EXISTS idx_purchase_records_user_date ON purchase_records(user_id, date);
CREATE INDEX IF NOT EXISTS idx_dividends_user_date ON dividends(user_id, date);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cost_basis_user_holding ON cost_basis(user_id, holding_id);
CREATE INDEX IF NOT EXISTS idx_dividend_calendar_user_date ON dividend_calendar(user_id, date);
CREATE INDEX IF NOT EXISTS idx_sell_items_user ON sell_items(user_id);
CREATE INDEX IF NOT EXISTS idx_children_user ON children(user_id);
CREATE INDEX IF NOT EXISTS idx_child_gifts_child_date ON child_gifts(child_id, date);
CREATE INDEX IF NOT EXISTS idx_child_gifts_user ON child_gifts(user_id);
CREATE INDEX IF NOT EXISTS idx_child_holdings_child ON child_holdings(child_id);

-- updated_at 자동 갱신 트리거
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE TRIGGER trg_holdings_updated_at
  BEFORE UPDATE ON holdings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE OR REPLACE TRIGGER trg_cost_basis_updated_at
  BEFORE UPDATE ON cost_basis
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE OR REPLACE TRIGGER trg_child_holdings_updated_at
  BEFORE UPDATE ON child_holdings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ── 연금 설계 (가족 단위) ──────────────────────────────────────────────
-- 코드(src/lib/pension-data.ts ensurePensionSchema, src/lib/portfolio-accounts.ts)에서도
-- 같은 정의를 CREATE/ALTER IF NOT EXISTS로 보장한다. 여기서는 새 테이블의 FK 대상인
-- portfolio_accounts도 함께 정의한다(기존에는 코드에서만 생성).

-- 12. portfolio_accounts (가족/명의별 계좌) + 세제 유형
CREATE TABLE IF NOT EXISTS portfolio_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  owner_type TEXT NOT NULL DEFAULT 'self',
  display_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, name)
);
ALTER TABLE portfolio_accounts ADD COLUMN IF NOT EXISTS telegram_chat_id TEXT;
-- 'pension_savings'(연금저축) | 'irp' | 'dc' | 'isa' | 'general'(일반, 기존 계좌 기본값) | 'child'(자녀)
ALTER TABLE portfolio_accounts ADD COLUMN IF NOT EXISTS account_type TEXT NOT NULL DEFAULT 'general';

-- 계좌별 데이터 분리: 각 테이블의 account_id (src/lib/portfolio-accounts.ts ensurePortfolioAccountSchema 와 같은 문장).
-- NOT NULL 은 강제하지 않음 — 기존 행은 코드가 기본 계좌('내 계좌')로 채운다.
ALTER TABLE holdings ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES portfolio_accounts(id) ON DELETE CASCADE;
ALTER TABLE cost_basis ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES portfolio_accounts(id) ON DELETE CASCADE;
ALTER TABLE purchase_records ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES portfolio_accounts(id) ON DELETE CASCADE;
ALTER TABLE dividends ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES portfolio_accounts(id) ON DELETE CASCADE;
ALTER TABLE sell_items ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES portfolio_accounts(id) ON DELETE CASCADE;
ALTER TABLE watchlist ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES portfolio_accounts(id) ON DELETE CASCADE;
ALTER TABLE dividend_calendar ADD COLUMN IF NOT EXISTS account_id UUID REFERENCES portfolio_accounts(id) ON DELETE CASCADE;
DROP INDEX IF EXISTS idx_holdings_user_code;
CREATE UNIQUE INDEX IF NOT EXISTS idx_holdings_user_account_code ON holdings(user_id, account_id, code);
CREATE INDEX IF NOT EXISTS idx_holdings_user_account ON holdings(user_id, account_id);
CREATE INDEX IF NOT EXISTS idx_purchase_records_user_account_date ON purchase_records(user_id, account_id, date);
CREATE INDEX IF NOT EXISTS idx_dividends_user_account_date ON dividends(user_id, account_id, date);
CREATE INDEX IF NOT EXISTS idx_watchlist_user_account ON watchlist(user_id, account_id);
CREATE INDEX IF NOT EXISTS idx_dividend_calendar_user_account_date ON dividend_calendar(user_id, account_id, date);
ALTER TABLE watchlist DROP CONSTRAINT IF EXISTS watchlist_user_id_name_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_watchlist_user_account_name ON watchlist(user_id, account_id, name);

-- 13. pension_contributions (계좌별 연간 납입액 — 세액공제 진행률 계산용)
CREATE TABLE IF NOT EXISTS pension_contributions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES portfolio_accounts(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  amount BIGINT NOT NULL DEFAULT 0 CHECK (amount >= 0),
  memo TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, year)
);
CREATE INDEX IF NOT EXISTS idx_pension_contributions_user_year ON pension_contributions(user_id, year);

-- 14. pension_income_sources (국민연금·퇴직연금·연금보험 수동 입력, 본인/배우자 구분)
CREATE TABLE IF NOT EXISTS pension_income_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member TEXT NOT NULL DEFAULT 'self' CHECK (member IN ('self', 'spouse')),
  source_type TEXT NOT NULL CHECK (source_type IN ('national_pension', 'retirement_pension', 'pension_insurance')),
  label TEXT,
  monthly_amount BIGINT NOT NULL DEFAULT 0 CHECK (monthly_amount >= 0),
  start_age INTEGER NOT NULL,
  end_age INTEGER, -- NULL = 종신
  memo TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pension_income_sources_user ON pension_income_sources(user_id);

-- profiles: 은퇴 목표·총급여 구간
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS retirement_target_monthly BIGINT;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS retirement_age INTEGER;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS birth_year INTEGER;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS spouse_birth_year INTEGER;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS expected_return_pct NUMERIC(5,2);
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS salary_bracket TEXT; -- 'low'(총급여 5,500만원 이하) | 'high'
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS spouse_salary_bracket TEXT; -- 배우자 총급여 구간, 값은 salary_bracket 과 같음. NULL = 미입력

-- 15. 텔레그램 채팅 소유 확인(연결 코드) — 코드(src/lib/telegram-link.ts ensureTelegramLinkSchema)에서도
--     같은 정의를 IF NOT EXISTS로 보장한다.
-- telegram_chat_verified_at: 연결 코드로 소유를 확인한 시각. NULL이면 telegram_chat_id가 있어도 리포트를 보내지 않는다.
ALTER TABLE portfolio_accounts ADD COLUMN IF NOT EXISTS telegram_chat_verified_at TIMESTAMPTZ;
-- 일회용 연결 코드 — 평문은 저장하지 않고 SHA-256 해시만. 10분 만료·1회용.
-- session_version: 발급 당시 users.session_version. 사용 시 값이 다르면(비밀번호 변경·Google 첫 연결 등) 무효.
CREATE TABLE IF NOT EXISTS telegram_link_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES portfolio_accounts(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  session_version INTEGER NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_telegram_link_codes_account ON telegram_link_codes(account_id);

-- 16. 모바일 Google 로그인 1회용 코드 — 코드(src/lib/mobile-google-auth.ts ensureMobileGoogleAuthSchema)에서도
--     같은 정의를 IF NOT EXISTS로 보장한다.
-- 평문 코드는 저장하지 않고 SHA-256 해시만. 2분 만료, 교환 시 DELETE ... RETURNING 으로 원자적 소비(1회용).
-- challenge: 앱 PKCE verifier 의 base64url(sha256) — 교환 때 verifier 로 다시 계산해 일치해야 통과.
-- session_version: 발급 당시 users.session_version. 교환 때 값이 다르면(발급 후 세션 폐기) 무효. NULL(컬럼 추가 전 발급)도 무효.
-- password_cleared: 첫 연결로 기존 계정 비밀번호가 무효화됐는지 — 교환 응답 passwordCleared.
CREATE TABLE IF NOT EXISTS mobile_auth_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  challenge TEXT NOT NULL,
  session_version INTEGER,
  password_cleared BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE mobile_auth_codes ADD COLUMN IF NOT EXISTS session_version INTEGER;
ALTER TABLE mobile_auth_codes ADD COLUMN IF NOT EXISTS password_cleared BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_mobile_auth_codes_expires ON mobile_auth_codes(expires_at);

-- 17. portfolio_value_snapshots (계좌별 평가 스냅샷) — 코드(src/lib/portfolio-returns.ts ensurePortfolioReturnSchema)에서도
--     같은 정의를 IF NOT EXISTS로 보장한다. 예전에는 코드에서만 만들었다. 18절에도 같은 문장이 있다.
CREATE TABLE IF NOT EXISTS portfolio_value_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES portfolio_accounts(id) ON DELETE CASCADE,
  snapshot_date DATE NOT NULL,
  total_value NUMERIC NOT NULL DEFAULT 0,
  total_cost NUMERIC NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, account_id, snapshot_date)
);
CREATE INDEX IF NOT EXISTS idx_portfolio_value_snapshots_lookup
  ON portfolio_value_snapshots(user_id, account_id, snapshot_date DESC);

-- 18. 다중 통화 기반 — 마이그레이션 파일 본문을 그대로 옮긴 것이다.
--     운영 DB 에는 이 절을 직접 돌리지 말고 scripts/migrate.mjs 로 적용한다(이력이 schema_migrations 에 남는다).
--     새 DB(테스트·모바일 e2e)는 이 파일만 적용해도 최종 스키마가 된다. 여러 번 실행해도 안전하다.
--     아래 두 표시 줄 사이는 scripts/migrations/0001_multi_currency_foundation.up.sql 과 글자까지 같아야 한다
--     (src/lib/schema-sync.test.ts 가 검사한다). 고칠 때는 마이그레이션 파일과 함께 고친다.
-- >>> BEGIN migration 0001_multi_currency_foundation.up.sql
-- 0001 다중 통화 기반 (추가만)
--
-- 하는 일
--   1) 통화 표 currencies, 공유 종목 마스터 instruments, 환율 fx_rates, 예수금 원장(구조만)을 만든다.
--   2) 금액 테이블 8개(holdings, cost_basis, purchase_records, purchase_items, sell_items, dividends,
--      child_holdings, portfolio_value_snapshots)에 통화 코드와 NUMERIC 컬럼을 추가한다.
--   3) 옛 INTEGER 값을 새 NUMERIC 컬럼에 그대로 복사한다. 실제 원화 결제액·환율·수수료·세전/세후처럼
--      기존 데이터에 없던 값은 채우지 않고 NULL 로 둔다.
--   4) 옛 코드가 옛 컬럼만 써도 새 컬럼이 따라가도록 동기화 트리거를 둔다(아래 "동기화 트리거" 참고).
--
-- 하지 않는 일
--   - 기존 컬럼의 타입·값·제약을 바꾸지 않는다. dividends UNIQUE(holding_id, date) 도 그대로 둔다
--     (지금 코드가 ON CONFLICT (holding_id, date) 에 의존한다 — 뒤 PR 에서 코드와 함께 바꾼다).
--   - 예수금 잔액 행을 자동으로 만들지 않는다.
--
-- 실행
--   scripts/migrate.mjs 가 이 파일 전체를 한 트랜잭션으로 실행하고 schema_migrations 에 기록한다.
--   런타임(ensure*Schema)에서는 실행하지 않는다.
--   이 파일 본문은 neon-schema.sql 끝에도 그대로 들어 있다(src/lib/schema-sync.test.ts 가 같은지 검사).
--   그래서 모든 문장은 여러 번 실행해도 안전하게 쓴다(IF NOT EXISTS, CREATE OR REPLACE, 없을 때만 제약 추가,
--   NULL 인 행만 복사).
--
-- 되돌리기: 0001_multi_currency_foundation.down.sql

-- ── 0. 출발 스키마 사전 검사 (아무것도 바꾸기 전에) ─────────────────────
-- 지원하는 출발 스키마: 이 마이그레이션이 읽고·참조하고·컬럼을 더하는 표와 컬럼, update_updated_at() 함수가 있는 DB
-- (origin/main 의 neon-schema.sql + 런타임 ensurePortfolioAccountSchema 결과와 같다). 연금·텔레그램 표처럼
-- 이 마이그레이션이 건드리지 않는 표는 요구하지 않는다. portfolio_value_snapshots 는 없으면 만들고, 있으면 필요한 컬럼을 확인한다.
-- 이미 있는 새 컬럼(이전 실행·neon-schema.sql 재적용)은 타입이 같아야 한다 — ADD COLUMN IF NOT EXISTS 가 다른 타입을
-- 조용히 건너뛰지 않게 한다. 하나라도 어긋나면 무엇이 없는지 모두 적고 예외로 멈춘다(트랜잭션이라 바뀌는 것 없음).
-- scripts/verify-migration/check.mjs capture 가 아래 표시 줄 사이 블록을 READ ONLY 로 그대로 실행해 미리 보여 준다.
-- >>> precheck
DO $$
DECLARE
  r RECORD;
  problems TEXT[] := ARRAY[]::TEXT[];
  actual TEXT;
BEGIN
  IF to_regprocedure('public.update_updated_at()') IS NULL THEN
    problems := problems || 'function update_updated_at() 없음'::text;
  END IF;
  -- 필요한 표·컬럼과 허용 타입(옛 금액 컬럼은 정수/숫자 계열이면 된다)
  FOR r IN
    SELECT * FROM (VALUES
      ('users', 'id', 'uuid'), ('portfolio_accounts', 'id', 'uuid'),
      ('holdings', 'id', 'uuid'), ('holdings', 'shares', 'number'), ('holdings', 'current_price', 'number'),
      ('cost_basis', 'id', 'uuid'), ('cost_basis', 'holding_id', 'uuid'), ('cost_basis', 'total_cost', 'number'), ('cost_basis', 'total_shares', 'number'),
      ('purchase_records', 'id', 'uuid'), ('purchase_records', 'total_spent', 'number'),
      ('purchase_items', 'id', 'uuid'), ('purchase_items', 'record_id', 'uuid'), ('purchase_items', 'holding_id', 'uuid'),
      ('purchase_items', 'quantity', 'number'), ('purchase_items', 'price_at_purchase', 'number'), ('purchase_items', 'cost', 'number'),
      ('sell_items', 'id', 'uuid'), ('sell_items', 'holding_id', 'uuid'), ('sell_items', 'quantity', 'number'), ('sell_items', 'price', 'number'),
      ('dividends', 'id', 'uuid'), ('dividends', 'holding_id', 'uuid'), ('dividends', 'amount', 'number'),
      ('child_holdings', 'id', 'uuid'), ('child_holdings', 'shares', 'number'), ('child_holdings', 'avg_price', 'number'), ('child_holdings', 'current_price', 'number')
    ) AS v(tbl, col, kind)
  LOOP
    IF to_regclass(format('public.%I', r.tbl)) IS NULL THEN
      IF NOT (format('표 %s 없음', r.tbl) = ANY (problems)) THEN problems := problems || format('표 %s 없음', r.tbl); END IF;
      CONTINUE;
    END IF;
    SELECT data_type INTO actual FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = r.tbl AND column_name = r.col;
    IF actual IS NULL THEN
      problems := problems || format('컬럼 %s.%s 없음', r.tbl, r.col);
    ELSIF r.kind = 'uuid' AND actual <> 'uuid' THEN
      problems := problems || format('컬럼 %s.%s 타입 %s (uuid 필요)', r.tbl, r.col, actual);
    ELSIF r.kind = 'number' AND actual NOT IN ('smallint', 'integer', 'bigint', 'numeric') THEN
      problems := problems || format('컬럼 %s.%s 타입 %s (정수·numeric 필요)', r.tbl, r.col, actual);
    END IF;
  END LOOP;
  -- portfolio_value_snapshots 는 있으면 런타임 정의의 컬럼이 있어야 한다
  IF to_regclass('public.portfolio_value_snapshots') IS NOT NULL THEN
    FOR r IN SELECT unnest(ARRAY['id', 'user_id', 'account_id', 'snapshot_date', 'total_value', 'total_cost']) AS col LOOP
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                     AND table_name = 'portfolio_value_snapshots' AND column_name = r.col) THEN
        problems := problems || format('컬럼 portfolio_value_snapshots.%s 없음', r.col);
      END IF;
    END LOOP;
  END IF;
  -- 이미 있는 새 컬럼은 이 마이그레이션이 만드는 타입과 같아야 한다
  FOR r IN
    SELECT * FROM (VALUES
      ('holdings', 'instrument_id', 'uuid'), ('holdings', 'currency_code', 'text'),
      ('holdings', 'shares_dec', 'numeric(24,8)'), ('holdings', 'current_price_dec', 'numeric(20,6)'),
      ('cost_basis', 'currency_code', 'text'), ('cost_basis', 'total_cost_dec', 'numeric(20,4)'),
      ('cost_basis', 'total_shares_dec', 'numeric(24,8)'), ('cost_basis', 'total_settled_krw', 'numeric(20,0)'),
      ('purchase_records', 'currency_code', 'text'), ('purchase_records', 'total_spent_dec', 'numeric(20,4)'),
      ('purchase_items', 'currency_code', 'text'), ('purchase_items', 'quantity_dec', 'numeric(24,8)'),
      ('purchase_items', 'price_dec', 'numeric(20,6)'), ('purchase_items', 'amount_dec', 'numeric(20,4)'),
      ('purchase_items', 'fx_rate', 'numeric(18,8)'), ('purchase_items', 'fx_rate_id', 'uuid'),
      ('purchase_items', 'settled_krw', 'numeric(20,0)'), ('purchase_items', 'fee', 'numeric(20,4)'), ('purchase_items', 'fx_source', 'text'),
      ('sell_items', 'currency_code', 'text'), ('sell_items', 'quantity_dec', 'numeric(24,8)'),
      ('sell_items', 'price_dec', 'numeric(20,6)'), ('sell_items', 'amount_dec', 'numeric(20,4)'),
      ('sell_items', 'fx_rate', 'numeric(18,8)'), ('sell_items', 'fx_rate_id', 'uuid'),
      ('sell_items', 'settled_krw', 'numeric(20,0)'), ('sell_items', 'fee', 'numeric(20,4)'), ('sell_items', 'fx_source', 'text'),
      ('sell_items', 'removed_cost_dec', 'numeric(20,4)'), ('sell_items', 'removed_cost_krw', 'numeric(20,0)'), ('sell_items', 'tax', 'numeric(20,4)'),
      ('dividends', 'currency_code', 'text'), ('dividends', 'amount_dec', 'numeric(20,4)'), ('dividends', 'amount_basis', 'text'),
      ('dividends', 'gross_amount', 'numeric(20,4)'), ('dividends', 'withholding_tax', 'numeric(20,4)'),
      ('dividends', 'net_amount', 'numeric(20,4)'), ('dividends', 'pay_fx_rate', 'numeric(18,8)'),
      ('dividends', 'pay_fx_rate_id', 'uuid'), ('dividends', 'received_krw', 'numeric(20,0)'),
      ('child_holdings', 'instrument_id', 'uuid'), ('child_holdings', 'currency_code', 'text'),
      ('child_holdings', 'shares_dec', 'numeric(24,8)'), ('child_holdings', 'avg_price_dec', 'numeric(20,6)'),
      ('child_holdings', 'current_price_dec', 'numeric(20,6)'),
      ('portfolio_value_snapshots', 'currency_code', 'text'), ('portfolio_value_snapshots', 'total_value_dec', 'numeric(20,4)'),
      ('portfolio_value_snapshots', 'total_cost_dec', 'numeric(20,4)'), ('portfolio_value_snapshots', 'fx_missing', 'boolean')
    ) AS v(tbl, col, expected)
  LOOP
    SELECT format_type(a.atttypid, a.atttypmod) INTO actual
      FROM pg_attribute a
      WHERE a.attrelid = to_regclass(format('public.%I', r.tbl)) AND a.attname = r.col AND a.attnum > 0 AND NOT a.attisdropped;
    IF actual IS NOT NULL AND actual <> r.expected THEN
      problems := problems || format('이미 있는 컬럼 %s.%s 타입 %s (%s 필요)', r.tbl, r.col, actual, r.expected);
    END IF;
  END LOOP;

  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION '0001 사전 검사 실패 — 지원하는 출발 스키마가 아닙니다: %', array_to_string(problems, '; ')
      USING HINT = 'origin/main 의 neon-schema.sql 과 런타임 ensure*Schema 가 만든 표가 있는 DB 에만 적용합니다.';
  END IF;
END $$;
-- <<< precheck

-- ── 1. 옛 정수 컬럼의 통화 ─────────────────────────────────────────────
-- 옛 INTEGER 금액 컬럼은 모두 이 통화(원화) 금액이다. 새 컬럼의 기본 통화와 동기화 트리거가
-- 이 함수 하나만 본다 — 통화 코드를 트리거마다 따로 적지 않는다.
CREATE OR REPLACE FUNCTION mc_legacy_currency_code() RETURNS TEXT
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT 'KRW'::text $$;

-- ── 2. currencies (통화 목록) ──────────────────────────────────────────
-- 새 외화는 이 표에 행 하나를 넣어 추가한다. minor_unit 은 금액 반올림 자릿수(KRW 0, USD 2).
-- NUMERIC(20,4) 원본통화 금액 컬럼이 담을 수 있도록 0~4 로 제한한다.
CREATE TABLE IF NOT EXISTS currencies (
  code TEXT PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
  minor_unit SMALLINT NOT NULL CHECK (minor_unit BETWEEN 0 AND 4),
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  symbol TEXT CHECK (symbol IS NULL OR length(symbol) BETWEEN 1 AND 8),
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO currencies (code, minor_unit, name, symbol)
VALUES ('KRW', 0, '대한민국 원', '₩'),
       ('USD', 2, '미국 달러', '$')
ON CONFLICT (code) DO NOTHING;

-- ── 3. instruments (공유 종목 마스터) ──────────────────────────────────
-- 사용자 입력 표가 아니다. 서버가 시세 출처(quote_source)에 조회해 확인한 종목만 등록한다는 전제다.
-- user_id 가 없고 사용자 사이에 공유한다. 사용자 요청 값을 그대로 넣는 API 를 만들지 않는다.
--   ticker      화면 표시·입력용 코드(005930, AAPL, BRK.B)
--   quote_code  출처 조회 키(예: 네이버 reutersCode AAPL.O). (quote_source, quote_code) 가 유일하다.
--   market / nation_code / asset_type  출처 응답 원문(값 목록을 코드에 박지 않는다)
--   verified_at 서버가 출처에서 마지막으로 확인한 시각
CREATE TABLE IF NOT EXISTS instruments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticker TEXT NOT NULL CHECK (ticker ~ '^[0-9A-Za-z][0-9A-Za-z.-]{0,15}$'),
  quote_source TEXT NOT NULL CHECK (quote_source ~ '^[a-z][a-z0-9_]{0,31}$'),
  quote_code TEXT NOT NULL CHECK (quote_code ~ '^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$'),
  market TEXT NOT NULL CHECK (length(market) BETWEEN 1 AND 32 AND market = btrim(market)),
  nation_code TEXT CHECK (nation_code IS NULL OR nation_code ~ '^[A-Z]{2,3}$'),
  currency_code TEXT NOT NULL REFERENCES currencies(code),
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  asset_type TEXT CHECK (asset_type IS NULL OR (length(asset_type) BETWEEN 1 AND 32 AND asset_type = btrim(asset_type))),
  verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT instruments_quote_source_code_key UNIQUE (quote_source, quote_code),
  -- holdings/child_holdings 가 (instrument_id, currency_code) 로 참조해 보유 통화 = 종목 통화를 보장한다.
  CONSTRAINT instruments_id_currency_key UNIQUE (id, currency_code)
);
CREATE INDEX IF NOT EXISTS idx_instruments_ticker ON instruments(ticker);
CREATE OR REPLACE TRIGGER trg_instruments_updated_at
  BEFORE UPDATE ON instruments
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ── 4. fx_rates (환율) ────────────────────────────────────────────────
-- rate 는 "base_currency 1 단위 = rate quote_currency" 로 정규화한 값이다.
-- 출처가 100 단위로 고시하면(예: 100엔) quoted_rate 에 원문, quoted_unit 에 100 을 두고
-- rate = ROUND(quoted_rate / quoted_unit, 8) 이어야 한다(CHECK).
--   rate_kind  기준 종류: base_rate(매매기준율) | close(종가) | intraday(장중) | reference(ECB 등 참고 환율)
--   source     출처 식별자(예: naver_hana, bok_ecos, frankfurter). 값은 코드가 정한다.
--   rate_date  고시 기준일(한국 날짜). 출처가 날짜만 주면 quoted_at 은 NULL — 시각을 지어내지 않는다.
--   quoted_at  출처가 밝힌 실제 고시 시각
-- 거래·배당·스냅샷이 id 로 참조한다. 없는 날짜를 근처 날짜 값으로 채워 넣지 않는다.
CREATE TABLE IF NOT EXISTS fx_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  base_currency TEXT NOT NULL REFERENCES currencies(code),
  quote_currency TEXT NOT NULL REFERENCES currencies(code),
  rate NUMERIC(18,8) NOT NULL CHECK (rate > 0),
  quoted_rate NUMERIC(20,8) CHECK (quoted_rate IS NULL OR quoted_rate > 0),
  quoted_unit INTEGER NOT NULL DEFAULT 1 CHECK (quoted_unit > 0),
  rate_kind TEXT NOT NULL CHECK (rate_kind IN ('base_rate', 'close', 'intraday', 'reference')),
  source TEXT NOT NULL CHECK (source ~ '^[a-z][a-z0-9_.:-]{0,63}$'),
  rate_date DATE NOT NULL,
  quoted_at TIMESTAMPTZ,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fx_rates_distinct_currencies CHECK (base_currency <> quote_currency),
  CONSTRAINT fx_rates_normalized CHECK (quoted_rate IS NULL OR rate = ROUND(quoted_rate / quoted_unit, 8))
);
-- 같은 출처·기준·고시 시각의 환율은 한 번만 저장한다(quoted_at 이 NULL 이면 날짜당 한 번).
CREATE UNIQUE INDEX IF NOT EXISTS idx_fx_rates_unique_quote
  ON fx_rates (base_currency, quote_currency, source, rate_kind, rate_date, COALESCE(quoted_at, '-infinity'::timestamptz));
CREATE INDEX IF NOT EXISTS idx_fx_rates_lookup ON fx_rates (base_currency, quote_currency, rate_date DESC);

-- ── 5. 예수금 (구조만 — 화면·API 없음, 행을 자동으로 만들지 않음) ──────────
-- 잔액을 한 칸에 덮어쓰지 않고 원장으로 둔다.
--   cash_balance_checks  사용자가(또는 증권사 내역으로) 확인한 특정 시점 잔액. 0 이면 "확인된 0".
--   cash_ledger_entries  입출금·환전·배당·매수·매도·수수료·세금 같은 움직임(부호 있는 금액).
-- 계좌·통화에 두 표 모두 행이 없으면 "미입력"이다 — 0 으로 보지 않는다.
-- 잔액 = 가장 최근 확인 잔액 + 그 뒤의 원장 합. 원장만 있고 확인 잔액이 없으면 "시작 잔액 모름".
CREATE TABLE IF NOT EXISTS cash_balance_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES portfolio_accounts(id) ON DELETE CASCADE,
  currency_code TEXT NOT NULL REFERENCES currencies(code),
  as_of TIMESTAMPTZ NOT NULL,
  balance NUMERIC(20,4) NOT NULL,
  source TEXT NOT NULL CHECK (source ~ '^[a-z][a-z0-9_]{0,31}$'),
  memo TEXT CHECK (memo IS NULL OR length(memo) <= 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cash_balance_checks_account
  ON cash_balance_checks (account_id, currency_code, as_of DESC);

CREATE TABLE IF NOT EXISTS cash_ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES portfolio_accounts(id) ON DELETE CASCADE,
  currency_code TEXT NOT NULL REFERENCES currencies(code),
  entry_date DATE NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'deposit', 'withdrawal', 'fx_in', 'fx_out', 'dividend', 'buy', 'sell', 'fee', 'tax', 'interest', 'adjustment'
  )),
  -- 들어오면 +, 나가면 −. 0 원짜리 움직임은 두지 않는다.
  amount NUMERIC(20,4) NOT NULL CHECK (amount <> 0),
  -- 환전 한 건의 두 줄(fx_out 원화 −, fx_in 달러 +)을 같은 값으로 묶는다.
  fx_group_id UUID,
  fx_rate NUMERIC(18,8) CHECK (fx_rate IS NULL OR fx_rate > 0),
  fx_rate_id UUID REFERENCES fx_rates(id),
  -- 원장 줄을 만든 기록. 기록을 지우면 그 기록이 만든 현금 움직임도 함께 지운다.
  dividend_id UUID REFERENCES dividends(id) ON DELETE CASCADE,
  purchase_item_id UUID REFERENCES purchase_items(id) ON DELETE CASCADE,
  sell_item_id UUID REFERENCES sell_items(id) ON DELETE CASCADE,
  memo TEXT CHECK (memo IS NULL OR length(memo) <= 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT cash_ledger_entries_sign CHECK (
    CASE
      WHEN kind IN ('deposit', 'fx_in', 'dividend', 'sell', 'interest') THEN amount > 0
      WHEN kind IN ('withdrawal', 'fx_out', 'buy', 'fee', 'tax') THEN amount < 0
      ELSE true
    END
  ),
  CONSTRAINT cash_ledger_entries_fx_group CHECK ((kind IN ('fx_in', 'fx_out')) = (fx_group_id IS NOT NULL)),
  CONSTRAINT cash_ledger_entries_single_source CHECK (num_nonnulls(dividend_id, purchase_item_id, sell_item_id) <= 1)
);
CREATE INDEX IF NOT EXISTS idx_cash_ledger_entries_account
  ON cash_ledger_entries (account_id, currency_code, entry_date);
CREATE INDEX IF NOT EXISTS idx_cash_ledger_entries_fx_group
  ON cash_ledger_entries (fx_group_id) WHERE fx_group_id IS NOT NULL;

-- ── 6. portfolio_value_snapshots ──────────────────────────────────────
-- 지금까지는 런타임(src/lib/portfolio-returns.ts ensurePortfolioReturnSchema)에서만 만들었다.
-- 같은 정의로, 없을 때만 만든다(운영 DB 에는 이미 있다).
CREATE TABLE IF NOT EXISTS portfolio_value_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES portfolio_accounts(id) ON DELETE CASCADE,
  snapshot_date DATE NOT NULL,
  total_value NUMERIC NOT NULL DEFAULT 0,
  total_cost NUMERIC NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, account_id, snapshot_date)
);
CREATE INDEX IF NOT EXISTS idx_portfolio_value_snapshots_lookup
  ON portfolio_value_snapshots(user_id, account_id, snapshot_date DESC);

-- ── 7. 기존 금액 테이블에 컬럼 추가 ───────────────────────────────────
-- 자릿수: 수량 NUMERIC(24,8) / 단가 NUMERIC(20,6) / 원본통화 금액 NUMERIC(20,4) / 원화 NUMERIC(20,0) / 환율 NUMERIC(18,8)
-- *_dec 는 옛 INTEGER 컬럼을 옮겨 담는 새 컬럼이다. 아래 8절에서 값을 복사한 뒤 NOT NULL 로 바꾼다.
-- currency_code 의 상수 기본값 추가는 테이블을 다시 쓰지 않는다(PG11+).

-- holdings: 보유
ALTER TABLE holdings
  ADD COLUMN IF NOT EXISTS instrument_id UUID,
  ADD COLUMN IF NOT EXISTS currency_code TEXT NOT NULL DEFAULT mc_legacy_currency_code(),
  ADD COLUMN IF NOT EXISTS shares_dec NUMERIC(24,8),
  ADD COLUMN IF NOT EXISTS current_price_dec NUMERIC(20,6);

-- cost_basis: 원가. total_cost_dec = 원본통화 취득원가, total_settled_krw = 실제 원화 결제액 합
-- (하나라도 모르면 NULL — 기존 행은 NULL).
ALTER TABLE cost_basis
  ADD COLUMN IF NOT EXISTS currency_code TEXT NOT NULL DEFAULT mc_legacy_currency_code(),
  ADD COLUMN IF NOT EXISTS total_cost_dec NUMERIC(20,4),
  ADD COLUMN IF NOT EXISTS total_shares_dec NUMERIC(24,8),
  ADD COLUMN IF NOT EXISTS total_settled_krw NUMERIC(20,0) CHECK (total_settled_krw IS NULL OR total_settled_krw >= 0);

-- purchase_records: 매수 기록. 한 기록 안의 항목은 모두 이 통화여야 한다(9절 FK).
ALTER TABLE purchase_records
  ADD COLUMN IF NOT EXISTS currency_code TEXT NOT NULL DEFAULT mc_legacy_currency_code(),
  ADD COLUMN IF NOT EXISTS total_spent_dec NUMERIC(20,4);

-- purchase_items: 매수 항목. amount_dec = 체결금액(옛 cost, 수수료 제외).
-- fx_rate(당시 환율)·settled_krw(실제 원화 결제액)·fee(수수료, 원본 통화)·fx_source 는 기존 행에 없던 값이라 NULL.
ALTER TABLE purchase_items
  ADD COLUMN IF NOT EXISTS currency_code TEXT NOT NULL DEFAULT mc_legacy_currency_code(),
  ADD COLUMN IF NOT EXISTS quantity_dec NUMERIC(24,8),
  ADD COLUMN IF NOT EXISTS price_dec NUMERIC(20,6),
  ADD COLUMN IF NOT EXISTS amount_dec NUMERIC(20,4),
  ADD COLUMN IF NOT EXISTS fx_rate NUMERIC(18,8) CHECK (fx_rate IS NULL OR fx_rate > 0),
  ADD COLUMN IF NOT EXISTS fx_rate_id UUID REFERENCES fx_rates(id),
  ADD COLUMN IF NOT EXISTS settled_krw NUMERIC(20,0) CHECK (settled_krw IS NULL OR settled_krw >= 0),
  ADD COLUMN IF NOT EXISTS fee NUMERIC(20,4) CHECK (fee IS NULL OR fee >= 0),
  ADD COLUMN IF NOT EXISTS fx_source TEXT CHECK (fx_source IS NULL OR fx_source ~ '^[a-z][a-z0-9_.:-]{0,63}$');

-- sell_items: 매도 항목. 옛 행에는 체결금액·제거된 원가·세금 기록이 없어 NULL.
--   amount_dec        체결금액(원본 통화) — 옛 행은 quantity×price 로 계산할 수 있지만 실제 체결금액이 아니라서 채우지 않는다
--   removed_cost_dec  이 매도로 cost_basis 에서 뺀 원본통화 원가
--   removed_cost_krw  이 매도로 뺀 원화 결제액(원가)
--   tax               제세금(원본 통화)
ALTER TABLE sell_items
  ADD COLUMN IF NOT EXISTS currency_code TEXT NOT NULL DEFAULT mc_legacy_currency_code(),
  ADD COLUMN IF NOT EXISTS quantity_dec NUMERIC(24,8),
  ADD COLUMN IF NOT EXISTS price_dec NUMERIC(20,6),
  ADD COLUMN IF NOT EXISTS amount_dec NUMERIC(20,4),
  ADD COLUMN IF NOT EXISTS fx_rate NUMERIC(18,8) CHECK (fx_rate IS NULL OR fx_rate > 0),
  ADD COLUMN IF NOT EXISTS fx_rate_id UUID REFERENCES fx_rates(id),
  ADD COLUMN IF NOT EXISTS settled_krw NUMERIC(20,0) CHECK (settled_krw IS NULL OR settled_krw >= 0),
  ADD COLUMN IF NOT EXISTS fee NUMERIC(20,4) CHECK (fee IS NULL OR fee >= 0),
  ADD COLUMN IF NOT EXISTS fx_source TEXT CHECK (fx_source IS NULL OR fx_source ~ '^[a-z][a-z0-9_.:-]{0,63}$'),
  ADD COLUMN IF NOT EXISTS removed_cost_dec NUMERIC(20,4),
  ADD COLUMN IF NOT EXISTS removed_cost_krw NUMERIC(20,0),
  ADD COLUMN IF NOT EXISTS tax NUMERIC(20,4) CHECK (tax IS NULL OR tax >= 0);

-- dividends: 배당. amount_dec = 옛 amount(세전·세후 모름 → amount_basis 'unknown').
-- 세전(gross_amount)·원천징수(withholding_tax)·세후(net_amount)는 원본 통화, 모르면 NULL.
-- pay_fx_rate = 지급일 환율, received_krw = 실제 원화 입금액(환전했을 때).
ALTER TABLE dividends
  ADD COLUMN IF NOT EXISTS currency_code TEXT NOT NULL DEFAULT mc_legacy_currency_code(),
  ADD COLUMN IF NOT EXISTS amount_dec NUMERIC(20,4),
  ADD COLUMN IF NOT EXISTS amount_basis TEXT NOT NULL DEFAULT 'unknown' CHECK (amount_basis IN ('gross', 'net', 'unknown')),
  ADD COLUMN IF NOT EXISTS gross_amount NUMERIC(20,4) CHECK (gross_amount IS NULL OR gross_amount >= 0),
  ADD COLUMN IF NOT EXISTS withholding_tax NUMERIC(20,4) CHECK (withholding_tax IS NULL OR withholding_tax >= 0),
  ADD COLUMN IF NOT EXISTS net_amount NUMERIC(20,4) CHECK (net_amount IS NULL OR net_amount >= 0),
  ADD COLUMN IF NOT EXISTS pay_fx_rate NUMERIC(18,8) CHECK (pay_fx_rate IS NULL OR pay_fx_rate > 0),
  ADD COLUMN IF NOT EXISTS pay_fx_rate_id UUID REFERENCES fx_rates(id),
  ADD COLUMN IF NOT EXISTS received_krw NUMERIC(20,0) CHECK (received_krw IS NULL OR received_krw >= 0);

-- child_holdings: 자녀 계좌 보유
ALTER TABLE child_holdings
  ADD COLUMN IF NOT EXISTS instrument_id UUID,
  ADD COLUMN IF NOT EXISTS currency_code TEXT NOT NULL DEFAULT mc_legacy_currency_code(),
  ADD COLUMN IF NOT EXISTS shares_dec NUMERIC(24,8),
  ADD COLUMN IF NOT EXISTS avg_price_dec NUMERIC(20,6),
  ADD COLUMN IF NOT EXISTS current_price_dec NUMERIC(20,6);

-- portfolio_value_snapshots: 계좌 평가 스냅샷(currency_code = 평가 통화).
-- fx_missing = 환율이 없어 일부 종목을 평가에 넣지 못한 날(기간 수익률 비교에서 빼야 한다).
-- 기존 행은 모두 원화 종목만 있던 날이라 환율이 필요 없었다 → false.
ALTER TABLE portfolio_value_snapshots
  ADD COLUMN IF NOT EXISTS currency_code TEXT NOT NULL DEFAULT mc_legacy_currency_code(),
  ADD COLUMN IF NOT EXISTS total_value_dec NUMERIC(20,4),
  ADD COLUMN IF NOT EXISTS total_cost_dec NUMERIC(20,4),
  ADD COLUMN IF NOT EXISTS fx_missing BOOLEAN NOT NULL DEFAULT false;

-- 스냅샷 평가에 쓴 환율(통화가 여럿이면 여러 줄). 같은 날 스냅샷을 다시 쓰면 코드가 줄을 바꾼다.
CREATE TABLE IF NOT EXISTS portfolio_value_snapshot_fx_rates (
  snapshot_id UUID NOT NULL REFERENCES portfolio_value_snapshots(id) ON DELETE CASCADE,
  fx_rate_id UUID NOT NULL REFERENCES fx_rates(id),
  PRIMARY KEY (snapshot_id, fx_rate_id)
);

-- ── 8. 기존 값 복사 (옛 INTEGER → 새 NUMERIC) ─────────────────────────
-- 옛 스냅샷 컬럼은 자릿수 제한 없는 NUMERIC 이다. 새 컬럼 NUMERIC(20,4)에 담기지 않는 값(소수 5자리 이상,
-- 10^16 이상)이 있으면 조용히 반올림하지 않고 멈춘다. (코드는 원 단위로 반올림해 저장해 왔으므로 없어야 한다)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM portfolio_value_snapshots
    WHERE total_value_dec IS NULL
      AND (total_value <> ROUND(total_value, 4) OR total_cost <> ROUND(total_cost, 4)
           OR ABS(total_value) >= 1e16 OR ABS(total_cost) >= 1e16)
  ) THEN
    RAISE EXCEPTION 'portfolio_value_snapshots 에 NUMERIC(20,4)로 옮길 수 없는 값이 있습니다. 값을 확인한 뒤 다시 실행하세요.';
  END IF;
END $$;

-- 값이 비어 있는 행만 채운다. 같은 값을 정밀한 타입으로 옮길 뿐 새 값을 만들지 않는다.
-- updated_at 트리거가 있는 표는 복사하는 동안 그 트리거를 끈다(복사 때문에 updated_at 이 바뀌지 않게).
-- 이 파일은 한 트랜잭션 안에서 실행되므로 중간에 실패하면 트리거 상태도 함께 되돌아간다.
DO $$
DECLARE
  t RECORD;
BEGIN
  FOR t IN
    SELECT * FROM (VALUES
      (1, 'holdings', 'trg_holdings_updated_at',
          'shares_dec = shares, current_price_dec = current_price',
          'shares_dec IS NULL OR current_price_dec IS NULL'),
      (2, 'cost_basis', 'trg_cost_basis_updated_at',
          'total_cost_dec = total_cost, total_shares_dec = total_shares',
          'total_cost_dec IS NULL OR total_shares_dec IS NULL'),
      (3, 'purchase_records', NULL,
          'total_spent_dec = total_spent',
          'total_spent_dec IS NULL'),
      (4, 'purchase_items', NULL,
          'quantity_dec = quantity, price_dec = price_at_purchase, amount_dec = cost',
          'quantity_dec IS NULL OR price_dec IS NULL OR amount_dec IS NULL'),
      (5, 'sell_items', NULL,
          'quantity_dec = quantity, price_dec = price',
          'quantity_dec IS NULL OR price_dec IS NULL'),
      (6, 'dividends', NULL,
          'amount_dec = amount',
          'amount_dec IS NULL'),
      (7, 'child_holdings', 'trg_child_holdings_updated_at',
          'shares_dec = shares, avg_price_dec = avg_price, current_price_dec = current_price',
          'shares_dec IS NULL OR avg_price_dec IS NULL OR current_price_dec IS NULL'),
      (8, 'portfolio_value_snapshots', NULL,
          'total_value_dec = total_value, total_cost_dec = total_cost',
          'total_value_dec IS NULL OR total_cost_dec IS NULL')
    ) AS v(ord, tbl, updated_at_trigger, assignments, pending)
    ORDER BY ord
  LOOP
    IF t.updated_at_trigger IS NOT NULL AND EXISTS (
      SELECT 1 FROM pg_trigger WHERE tgrelid = t.tbl::regclass AND tgname = t.updated_at_trigger AND tgenabled <> 'D'
    ) THEN
      EXECUTE format('ALTER TABLE %I DISABLE TRIGGER %I', t.tbl, t.updated_at_trigger);
      EXECUTE format('UPDATE %I SET %s WHERE %s', t.tbl, t.assignments, t.pending);
      EXECUTE format('ALTER TABLE %I ENABLE TRIGGER %I', t.tbl, t.updated_at_trigger);
    ELSE
      EXECUTE format('UPDATE %I SET %s WHERE %s', t.tbl, t.assignments, t.pending);
    END IF;
  END LOOP;
END $$;

-- 복사가 끝났으니 새 값 컬럼은 비어 있을 수 없다. (이미 NOT NULL 이면 아무 일도 하지 않는다)
ALTER TABLE holdings ALTER COLUMN shares_dec SET NOT NULL, ALTER COLUMN current_price_dec SET NOT NULL;
ALTER TABLE cost_basis ALTER COLUMN total_cost_dec SET NOT NULL, ALTER COLUMN total_shares_dec SET NOT NULL;
ALTER TABLE purchase_records ALTER COLUMN total_spent_dec SET NOT NULL;
ALTER TABLE purchase_items
  ALTER COLUMN quantity_dec SET NOT NULL, ALTER COLUMN price_dec SET NOT NULL, ALTER COLUMN amount_dec SET NOT NULL;
ALTER TABLE sell_items ALTER COLUMN quantity_dec SET NOT NULL, ALTER COLUMN price_dec SET NOT NULL;
ALTER TABLE dividends ALTER COLUMN amount_dec SET NOT NULL;
ALTER TABLE child_holdings
  ALTER COLUMN shares_dec SET NOT NULL, ALTER COLUMN avg_price_dec SET NOT NULL, ALTER COLUMN current_price_dec SET NOT NULL;
ALTER TABLE portfolio_value_snapshots
  ALTER COLUMN total_value_dec SET NOT NULL, ALTER COLUMN total_cost_dec SET NOT NULL;

-- ── 9. 통화 FK 와 "한 기록 안 통화 혼합 금지" ──────────────────────────
-- (id, currency_code) 유니크를 두고 하위 행이 (부모 id, 자기 currency_code) 로 참조한다.
-- → 매수 항목·매도·배당·원가의 통화 = 보유 종목 통화, 매수 항목 통화 = 매수 기록 통화,
--   보유 통화 = 종목 마스터 통화(instrument_id 가 있을 때). 기존 행은 모두 같은 통화라 그대로 통과한다.
-- 기존 FK(…_holding_id_fkey ON DELETE CASCADE 등)는 그대로 두고 새 FK 만 더한다.
-- 이미 있는 제약은 건너뛴다(여러 번 실행해도 안전).
DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT * FROM (VALUES
      (1,  'holdings', 'holdings_currency_code_fkey',
           'FOREIGN KEY (currency_code) REFERENCES currencies(code)'),
      (2,  'holdings', 'holdings_id_currency_key', 'UNIQUE (id, currency_code)'),
      (3,  'holdings', 'holdings_instrument_currency_fkey',
           'FOREIGN KEY (instrument_id, currency_code) REFERENCES instruments(id, currency_code)'),
      (4,  'purchase_records', 'purchase_records_currency_code_fkey',
           'FOREIGN KEY (currency_code) REFERENCES currencies(code)'),
      (5,  'purchase_records', 'purchase_records_id_currency_key', 'UNIQUE (id, currency_code)'),
      (6,  'purchase_items', 'purchase_items_record_currency_fkey',
           'FOREIGN KEY (record_id, currency_code) REFERENCES purchase_records(id, currency_code) ON DELETE CASCADE'),
      (7,  'purchase_items', 'purchase_items_holding_currency_fkey',
           'FOREIGN KEY (holding_id, currency_code) REFERENCES holdings(id, currency_code) ON DELETE CASCADE'),
      (8,  'sell_items', 'sell_items_holding_currency_fkey',
           'FOREIGN KEY (holding_id, currency_code) REFERENCES holdings(id, currency_code) ON DELETE CASCADE'),
      (9,  'dividends', 'dividends_holding_currency_fkey',
           'FOREIGN KEY (holding_id, currency_code) REFERENCES holdings(id, currency_code) ON DELETE CASCADE'),
      (10, 'cost_basis', 'cost_basis_holding_currency_fkey',
           'FOREIGN KEY (holding_id, currency_code) REFERENCES holdings(id, currency_code) ON DELETE CASCADE'),
      (11, 'child_holdings', 'child_holdings_currency_code_fkey',
           'FOREIGN KEY (currency_code) REFERENCES currencies(code)'),
      (12, 'child_holdings', 'child_holdings_instrument_currency_fkey',
           'FOREIGN KEY (instrument_id, currency_code) REFERENCES instruments(id, currency_code)'),
      (13, 'portfolio_value_snapshots', 'portfolio_value_snapshots_currency_code_fkey',
           'FOREIGN KEY (currency_code) REFERENCES currencies(code)'),
      -- 세전·원천징수·세후를 모두 적었다면 세전 − 원천징수 = 세후여야 한다.
      (14, 'dividends', 'dividends_net_amount_consistency',
           'CHECK (gross_amount IS NULL OR withholding_tax IS NULL OR net_amount IS NULL OR gross_amount - withholding_tax = net_amount)')
    ) AS v(ord, tbl, name, definition)
    ORDER BY ord
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = c.tbl::regclass AND conname = c.name) THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I %s', c.tbl, c.name, c.definition);
    END IF;
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS idx_holdings_instrument ON holdings(instrument_id) WHERE instrument_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_child_holdings_instrument ON child_holdings(instrument_id) WHERE instrument_id IS NOT NULL;

-- ── 10. 동기화 트리거 (옛 INTEGER 컬럼 → 새 NUMERIC 컬럼) ──────────────
-- 왜: 이 마이그레이션 뒤에도 배포된 코드는 옛 INTEGER 컬럼만 읽고 쓴다. 트리거가 없으면 새 컬럼이
--     첫 쓰기부터 옛 컬럼과 어긋난다.
-- 규칙(행 단위 BEFORE INSERT OR UPDATE):
--   - 통화가 mc_legacy_currency_code() 가 아닌 행은 손대지 않는다. 옛 컬럼은 원화 정수라서 다른 통화 값을
--     담을 수 없고, 그런 행은 새 코드가 새 컬럼을 직접 쓴다.
--   - INSERT: 새 컬럼이 NULL(지정 안 함)이면 옛 값으로 채운다. 새 컬럼을 지정했으면 그대로 둔다.
--   - UPDATE: 옛 컬럼 값이 바뀌었고 새 컬럼 값은 그대로이면(지정 안 했다고 보고) 옛 값으로 맞춘다.
--             새 컬럼도 함께 바뀌었으면 새 코드가 쓴 값으로 보고 그대로 둔다.
-- 한계(뒤 PR 이 지켜야 할 것):
--   - 트리거는 "SET 절에 새 컬럼이 있었는지"를 알 수 없다. 새 컬럼을 이전과 같은 값으로 SET 하면서 옛 컬럼을
--     바꾸면 "지정 안 함"으로 보고 옛 값으로 덮어쓴다.
--   - 새 컬럼만 바꾸면 옛 컬럼은 따라가지 않는다(반대 방향 동기화 없음). 이중 기록은 새 코드가 직접 한다.
--   - 소수 수량·센트 단가를 넣기 시작한 뒤(원화 행이라도) 옛 코드가 옛 컬럼을 바꾸면 새 컬럼이 정수로 덮인다.
--     그래서 소수·외화 입력을 열기 전에 모든 쓰기 경로를 새 컬럼으로 옮기고 이 트리거를 지워야 한다.
--   - 옛 값이 새 컬럼 자릿수를 넘으면(예: 스냅샷 NUMERIC 이 10^16 이상) 쓰기가 오류로 실패한다.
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
-- <<< END migration 0001_multi_currency_foundation.up.sql

-- 19. 배당 같은 날 여러 건·중복 방지 키 — 마이그레이션 0002 본문을 그대로 옮긴 것이다(18절과 같은 규칙).
--     운영 DB 에는 scripts/migrate.mjs 로 적용한다. 아래 두 표시 줄 사이는 0002 up 파일과 글자까지 같아야 한다.
-- >>> BEGIN migration 0002_dividends_multiple_per_day.up.sql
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
-- <<< END migration 0002_dividends_multiple_per_day.up.sql

-- 20. 옛 INTEGER 컬럼 NOT NULL 해제(외화 행은 NULL) — 마이그레이션 0003 본문을 그대로 옮긴 것이다(18절과 같은 규칙).
--     운영 DB 에는 읽기 경로 전환(PR4) 배포 뒤에 scripts/migrate.mjs 로 적용한다. 아래 두 표시 줄 사이는 0003 up 파일과 글자까지 같아야 한다.
-- >>> BEGIN migration 0003_legacy_columns_nullable.up.sql
-- 0003 옛 INTEGER 금액·수량 컬럼을 외화 행에서 비워 둘 수 있게 한다
--
-- 왜
--   옛 INTEGER 컬럼(holdings.shares 등)은 원화 정수만 담을 수 있다. 외화(USD 등)·소수 수량 행은 이 컬럼으로 표현할 수
--   없고, 반올림한 근사값이나 0 을 넣으면 지어낸 값이 된다. 그래서 외화 행은 옛 컬럼을 NULL 로 두고 새 NUMERIC 컬럼
--   (*_dec)에만 값을 쓴다. 지금은 옛 컬럼이 NOT NULL 이라 그렇게 할 수 없다.
--
-- 하는 일
--   1) 아래 7개 표의 옛 금액·수량 컬럼에서 NOT NULL 을 없앤다(DEFAULT 는 그대로 둔다 — 옛 방식 INSERT 가 계속 된다).
--   2) 대신 "원화(mc_legacy_currency_code()) 행은 옛 컬럼이 비어 있으면 안 된다" CHECK 를 둔다. 옛 코드·옛 읽기
--      경로가 보는 원화 행은 지금과 똑같이 값이 있다.
--        holdings(shares, current_price) / cost_basis(total_cost, total_shares) / purchase_records(total_spent)
--        purchase_items(quantity, price_at_purchase, cost) / sell_items(quantity, price) / dividends(amount)
--        child_holdings(shares, avg_price, current_price)
--      portfolio_value_snapshots 는 평가 통화(원화) 합계라 바꾸지 않는다.
--
-- 하지 않는 일
--   - 행 값을 바꾸지 않는다(이미 있는 행은 모두 옛 컬럼에 값이 있다).
--   - 0001 동기화 트리거(trg_mc_sync_*)는 지우지 않는다. 트리거는 원화 행만 손대고(외화 행은 첫 줄에서 그대로 돌려준다)
--     원화 행에는 지금도 옛·새 컬럼이 같은 값으로 함께 쓰이므로, 외화 행을 여는 데 걸림이 되지 않는다.
--     원화 행의 안전망으로 남겨 두고, 옛 컬럼을 지우는 정리 단계에서 함께 지운다.
--   - 외화 행에 "옛 컬럼은 반드시 NULL" 을 강제하지 않는다(쓰기 코드가 NULL 로 쓰고 DB 테스트가 확인한다).
--     0001 시절 손으로 넣은 외화 행(옛 컬럼 0)이 있으면 그대로 통과시키기 위해서다.
--
-- 배포 순서(중요)
--   읽기 경로(요약·평가·스냅샷·리포트)가 모두 새 컬럼으로 옮겨진 뒤(PR4 병합·배포 후)에만 운영에 적용한다.
--   옛 읽기 코드는 외화 행의 NULL 을 다루지 못한다. 외화 입력 기능 플래그(FOREIGN_WRITES_ENABLED)는 이 마이그레이션이
--   적용된 DB 에서만 켜진다(src/lib/foreign-write.ts 가 아래 holdings_legacy_values_present 제약으로 확인한다).
--
-- 실행: scripts/migrate.mjs 가 이 파일 전체를 한 트랜잭션으로 실행한다. 본문은 neon-schema.sql 끝에도 그대로 들어 있다.
--       모든 문장은 여러 번 실행해도 안전하다.
-- 되돌리기: 0003_legacy_columns_nullable.down.sql (외화 행이 하나라도 있으면 멈춘다)

-- ── 0. 출발 스키마 사전 검사 ───────────────────────────────────────────
-- scripts/verify-migration/check.mjs capture 가 아래 표시 줄 사이 블록을 READ ONLY 로 그대로 실행해 미리 보여 준다.
-- >>> precheck
DO $$
DECLARE
  r RECORD;
  problems TEXT[] := ARRAY[]::TEXT[];
  actual TEXT;
BEGIN
  IF to_regprocedure('public.mc_legacy_currency_code()') IS NULL THEN
    problems := problems || 'function mc_legacy_currency_code() 없음(0001 필요)'::text;
  END IF;
  FOR r IN
    SELECT * FROM (VALUES
      ('holdings', 'shares'), ('holdings', 'current_price'), ('holdings', 'currency_code'),
      ('cost_basis', 'total_cost'), ('cost_basis', 'total_shares'), ('cost_basis', 'currency_code'),
      ('purchase_records', 'total_spent'), ('purchase_records', 'currency_code'),
      ('purchase_items', 'quantity'), ('purchase_items', 'price_at_purchase'), ('purchase_items', 'cost'), ('purchase_items', 'currency_code'),
      ('sell_items', 'quantity'), ('sell_items', 'price'), ('sell_items', 'currency_code'),
      ('dividends', 'amount'), ('dividends', 'currency_code'),
      ('child_holdings', 'shares'), ('child_holdings', 'avg_price'), ('child_holdings', 'current_price'), ('child_holdings', 'currency_code')
    ) AS v(tbl, col)
  LOOP
    SELECT format_type(a.atttypid, a.atttypmod) INTO actual
      FROM pg_attribute a
      WHERE a.attrelid = to_regclass(format('public.%I', r.tbl)) AND a.attname = r.col AND a.attnum > 0 AND NOT a.attisdropped;
    IF actual IS NULL THEN
      problems := problems || format('컬럼 %s.%s 없음', r.tbl, r.col);
    ELSIF r.col = 'currency_code' AND actual <> 'text' THEN
      problems := problems || format('컬럼 %s.%s 타입 %s (text 필요)', r.tbl, r.col, actual);
    ELSIF r.col <> 'currency_code' AND actual NOT IN ('integer', 'bigint') THEN
      problems := problems || format('컬럼 %s.%s 타입 %s (integer 필요)', r.tbl, r.col, actual);
    END IF;
  END LOOP;
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION '0003 사전 검사 실패: %', array_to_string(problems, '; ')
      USING HINT = '0001·0002 가 적용된 DB 에만 적용합니다.';
  END IF;
END $$;
-- <<< precheck

-- ── 1. 원화 행은 옛 컬럼이 비어 있으면 안 된다 (CHECK 먼저 — 아래 NOT NULL 해제와 같은 트랜잭션) ─────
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

-- ── 2. 옛 컬럼 NOT NULL 해제 (이미 NULL 허용이면 아무 일도 하지 않는다) ─────────────────────
ALTER TABLE holdings ALTER COLUMN shares DROP NOT NULL, ALTER COLUMN current_price DROP NOT NULL;
ALTER TABLE cost_basis ALTER COLUMN total_cost DROP NOT NULL, ALTER COLUMN total_shares DROP NOT NULL;
ALTER TABLE purchase_records ALTER COLUMN total_spent DROP NOT NULL;
ALTER TABLE purchase_items
  ALTER COLUMN quantity DROP NOT NULL, ALTER COLUMN price_at_purchase DROP NOT NULL, ALTER COLUMN cost DROP NOT NULL;
ALTER TABLE sell_items ALTER COLUMN quantity DROP NOT NULL, ALTER COLUMN price DROP NOT NULL;
ALTER TABLE dividends ALTER COLUMN amount DROP NOT NULL;
ALTER TABLE child_holdings
  ALTER COLUMN shares DROP NOT NULL, ALTER COLUMN avg_price DROP NOT NULL, ALTER COLUMN current_price DROP NOT NULL;
-- <<< END migration 0003_legacy_columns_nullable.up.sql

-- 21. 거래 당시 환율 원가(수수료 분리)·매수 후 평가액 환율 누락 표시 — 마이그레이션 0004 본문을 그대로 옮긴 것이다(18절과 같은 규칙).
--     운영 DB 에는 scripts/migrate.mjs 로 적용한다. 아래 두 표시 줄 사이는 0004 up 파일과 글자까지 같아야 한다.
-- >>> BEGIN migration 0004_trade_fx_cost_and_value_fx_missing.up.sql
-- 0004 거래 당시 환율 원가(수수료 분리)와 매수 후 평가액의 환율 누락 표시
--
-- 왜
--   1) 외화 보유의 환율 손익을 C·R − K(K = 실제 원화 결제액 합, cost_basis.total_settled_krw)로 계산하면 K 에 섞인
--      수수료·환전 비용이 환율 손익으로 보인다. 체결금액(수수료 제외)을 거래 당시 환율로 환산한 원가 합 Cb 를 따로 두면
--      손익을 주가 (q·P − C)·R / 환율 C·R − Cb / 수수료·기타 K − Cb 로 나눌 수 있다.
--   2) 매수 기록의 total_value_after(매수 후 평가액)를 현재 환율로 환산해 외화 보유까지 더할 때, 환율이 없어 뺀 외화
--      보유가 있으면 그 값은 불완전하다. 스냅샷(portfolio_value_snapshots.fx_missing)과 같은 방식으로 표시한다.
--
-- 하는 일 (추가 전용 — 기존 행의 값은 바꾸지 않는다)
--   cost_basis.total_cost_at_trade_fx_krw    NUMERIC(20,0)  Σ ROUND(체결금액 amount_dec × 거래 환율 fx_rate, 기준 통화 자릿수)
--                                                           하나라도 환율을 모르는 매수가 섞이면 NULL(모름). 매도는
--                                                           total_settled_krw 와 같은 평균원가 비율로 줄인다.
--   sell_items.removed_cost_at_trade_fx_krw  NUMERIC(20,0)  그 매도로 위 값에서 뺀 몫(removed_cost_krw 와 같은 규칙)
--   purchase_records.fx_missing              BOOLEAN        true = 환율이 없어 total_value_after 에서 뺀 외화 보유가 있음
--   기존 행은 모두 NULL 이다(NULL = 기록하지 않음/모름). 지어낸 값으로 채우지 않는다. DEFAULT 를 두지 않는다.
--   자릿수 0 은 기준 통화(KRW, currencies.minor_unit = 0)·total_settled_krw NUMERIC(20,0) 과 같다.
--
-- 배포 순서: 이 마이그레이션은 컬럼만 더한다. 새 코드는 이 컬럼을 읽고 쓰므로 새 코드 배포 전에 적용한다.
--   (옛 코드는 이 컬럼을 모르므로 적용 뒤에도 그대로 동작한다.)
--
-- 실행: scripts/migrate.mjs 가 이 파일 전체를 한 트랜잭션으로 실행한다. 본문은 neon-schema.sql 끝에도 그대로 들어 있다.
--       모든 문장은 여러 번 실행해도 안전하다.
-- 되돌리기: 0004_trade_fx_cost_and_value_fx_missing.down.sql (새 컬럼에 값이 있으면 멈춘다)

-- ── 0. 출발 스키마 사전 검사 ───────────────────────────────────────────
-- >>> precheck
DO $$
DECLARE
  r RECORD;
  problems TEXT[] := ARRAY[]::TEXT[];
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('cost_basis', 'total_settled_krw'), ('cost_basis', 'total_cost_dec'),
      ('sell_items', 'removed_cost_krw'), ('purchase_items', 'fx_rate'), ('purchase_items', 'amount_dec'),
      ('purchase_records', 'total_value_after')
    ) AS v(tbl, col)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = r.tbl AND column_name = r.col
    ) THEN
      problems := problems || format('컬럼 %s.%s 없음', r.tbl, r.col);
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.holdings') AND conname = 'holdings_legacy_values_present') THEN
    problems := problems || '제약 holdings_legacy_values_present 없음(0003 필요)'::text;
  END IF;
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION '0004 사전 검사 실패: %', array_to_string(problems, '; ')
      USING HINT = '0001·0002·0003 이 적용된 DB 에만 적용합니다.';
  END IF;
END $$;
-- <<< precheck

-- ── 1. 컬럼 추가 ───────────────────────────────────────────────────────
ALTER TABLE cost_basis ADD COLUMN IF NOT EXISTS total_cost_at_trade_fx_krw NUMERIC(20,0);
ALTER TABLE sell_items ADD COLUMN IF NOT EXISTS removed_cost_at_trade_fx_krw NUMERIC(20,0);
ALTER TABLE purchase_records ADD COLUMN IF NOT EXISTS fx_missing BOOLEAN;
-- <<< END migration 0004_trade_fx_cost_and_value_fx_missing.up.sql
