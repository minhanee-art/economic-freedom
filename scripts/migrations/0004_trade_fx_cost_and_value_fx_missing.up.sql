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
