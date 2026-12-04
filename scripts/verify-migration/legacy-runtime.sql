-- 마이그레이션 전(origin/main) 운영 DB 에 런타임 코드가 만들어 둔 것 — neon-schema.sql 에는 없었다.
-- 출처: origin/main src/lib/portfolio-returns.ts ensurePortfolioReturnSchema (같은 문장)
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
