-- 동등성 검증용 테스트 데이터(가짜). 0001~0006 적용 뒤의 스키마에 넣는다(make-test-dump.sh — 옛 컬럼이 있는 0007 전 스키마).
-- 0005 뒤에는 동기화 트리거가 없으므로 원화 행은 앱의 이중 기록처럼 옛 컬럼과 새 *_dec 컬럼을 같은 값으로 모두 쓴다.
--   u1: 원화만 — 계좌 2개, 보유·원가·매수·배당(출처 모름/수동), 자녀 원화 보유
--   u2: 원화 + USD — 해외 종목 마스터·저장된 환율, USD 보유(결제액·거래 당시 환율 원가), USD 매수 항목, USD 배당(세전/세후), 자녀 USD 보유
BEGIN;
INSERT INTO users (id, email) VALUES
  ('11111111-0000-4000-8000-000000000001', 'krw-only@test.local'),
  ('11111111-0000-4000-8000-000000000002', 'with-usd@test.local');
INSERT INTO profiles (id, email, monthly_budget) VALUES
  ('11111111-0000-4000-8000-000000000001', 'krw-only@test.local', 500000),
  ('11111111-0000-4000-8000-000000000002', 'with-usd@test.local', 1000000);
INSERT INTO portfolio_accounts (id, user_id, name, display_order) VALUES
  ('22222222-0000-4000-8000-0000000000a1', '11111111-0000-4000-8000-000000000001', '연금저축', 0),
  ('22222222-0000-4000-8000-0000000000a2', '11111111-0000-4000-8000-000000000001', 'ISA', 1),
  ('22222222-0000-4000-8000-0000000000b1', '11111111-0000-4000-8000-000000000002', '해외 계좌', 0);

-- 원화 보유
INSERT INTO holdings (id, user_id, account_id, code, name, category, sub_category, current_price, shares, target_pct,
                      current_price_dec, shares_dec) VALUES
  ('33333333-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000001', '22222222-0000-4000-8000-0000000000a1', '069500', 'KODEX 200', '주식', '국장', 35000, 10, 40, 35000, 10),
  ('33333333-0000-4000-8000-000000000002', '11111111-0000-4000-8000-000000000001', '22222222-0000-4000-8000-0000000000a1', '305080', 'TIGER 미국채10년', '채권', '미국채', 11000, 30, 60, 11000, 30),
  ('33333333-0000-4000-8000-000000000003', '11111111-0000-4000-8000-000000000001', '22222222-0000-4000-8000-0000000000a2', '005930', '삼성전자', '주식', '국장', 70000, 5, 100, 70000, 5),
  ('33333333-0000-4000-8000-000000000004', '11111111-0000-4000-8000-000000000002', '22222222-0000-4000-8000-0000000000b1', '360750', 'TIGER 미국S&P500', '주식', '미장', 20000, 20, 50, 20000, 20);
INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares, total_cost_dec, total_shares_dec) VALUES
  ('11111111-0000-4000-8000-000000000001', '22222222-0000-4000-8000-0000000000a1', '33333333-0000-4000-8000-000000000001', 320000, 10, 320000, 10),
  ('11111111-0000-4000-8000-000000000001', '22222222-0000-4000-8000-0000000000a1', '33333333-0000-4000-8000-000000000002', 345000, 30, 345000, 30),
  ('11111111-0000-4000-8000-000000000001', '22222222-0000-4000-8000-0000000000a2', '33333333-0000-4000-8000-000000000003', 360000, 5, 360000, 5),
  ('11111111-0000-4000-8000-000000000002', '22222222-0000-4000-8000-0000000000b1', '33333333-0000-4000-8000-000000000004', 380000, 20, 380000, 20);
INSERT INTO purchase_records (id, user_id, account_id, date, total_spent, total_value_after, total_spent_dec, fx_missing) VALUES
  ('44444444-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000001', '22222222-0000-4000-8000-0000000000a1', '2026-10-01', 665000, 680000, 665000, false),
  ('44444444-0000-4000-8000-000000000002', '11111111-0000-4000-8000-000000000001', '22222222-0000-4000-8000-0000000000a2', '2026-10-02', 360000, 350000, 360000, NULL);
INSERT INTO purchase_items (record_id, holding_id, code, name, quantity, price_at_purchase, cost, quantity_dec, price_dec, amount_dec) VALUES
  ('44444444-0000-4000-8000-000000000001', '33333333-0000-4000-8000-000000000001', '069500', 'KODEX 200', 10, 32000, 320000, 10, 32000, 320000),
  ('44444444-0000-4000-8000-000000000001', '33333333-0000-4000-8000-000000000002', '305080', 'TIGER 미국채10년', 30, 11500, 345000, 30, 11500, 345000),
  ('44444444-0000-4000-8000-000000000002', '33333333-0000-4000-8000-000000000003', '005930', '삼성전자', 5, 72000, 360000, 5, 72000, 360000);
INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date, memo, source) VALUES
  ('11111111-0000-4000-8000-000000000001', '22222222-0000-4000-8000-0000000000a1', '33333333-0000-4000-8000-000000000001', 3200, 3200, '2026-10-31', NULL, NULL),
  ('11111111-0000-4000-8000-000000000001', '22222222-0000-4000-8000-0000000000a1', '33333333-0000-4000-8000-000000000002', 1500, 1500, '2026-11-30', '분기 분배', 'manual'),
  ('11111111-0000-4000-8000-000000000002', '22222222-0000-4000-8000-0000000000b1', '33333333-0000-4000-8000-000000000004', 2000, 2000, '2026-11-15', NULL, 'manual');

-- USD: 종목 마스터·저장된 환율(조회는 막혀 있어 이 값이 stored 로 쓰인다)
INSERT INTO instruments (id, ticker, quote_source, quote_code, market, nation_code, currency_code, name, asset_type) VALUES
  ('55555555-0000-4000-8000-000000000001', 'AAPL', 'naver', 'AAPL.O', 'NASDAQ', 'USA', 'USD', '애플', 'stock'),
  ('55555555-0000-4000-8000-000000000002', 'SCHD', 'naver', 'SCHD.K', 'AMEX', 'USA', 'USD', 'Schwab US Dividend Equity ETF', 'etf');
INSERT INTO fx_rates (base_currency, quote_currency, rate, quoted_rate, quoted_unit, rate_kind, source, rate_date, quoted_at) VALUES
  ('USD', 'KRW', 1400, 1400, 1, 'base_rate', 'naver_hana', '2026-12-04', '2026-12-04T07:28:33Z');
INSERT INTO holdings (id, user_id, account_id, code, name, category, sub_category, current_price, shares, target_pct,
                      current_price_dec, shares_dec, instrument_id, currency_code) VALUES
  ('33333333-0000-4000-8000-000000000005', '11111111-0000-4000-8000-000000000002', '22222222-0000-4000-8000-0000000000b1', 'AAPL', '애플', '주식', '미장', NULL, NULL, 50,
   210.5, 2.5, '55555555-0000-4000-8000-000000000001', 'USD');
INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares, total_cost_dec, total_shares_dec,
                        total_settled_krw, total_cost_at_trade_fx_krw, currency_code) VALUES
  ('11111111-0000-4000-8000-000000000002', '22222222-0000-4000-8000-0000000000b1', '33333333-0000-4000-8000-000000000005', NULL, NULL, 500, 2.5, 651000, 650000, 'USD');
INSERT INTO purchase_records (id, user_id, account_id, date, total_spent, total_value_after, total_spent_dec, currency_code, fx_missing) VALUES
  ('44444444-0000-4000-8000-000000000003', '11111111-0000-4000-8000-000000000002', '22222222-0000-4000-8000-0000000000b1', '2026-11-01', NULL, 1136750, 500, 'USD', false);
INSERT INTO purchase_items (record_id, holding_id, code, name, quantity, price_at_purchase, cost, quantity_dec, price_dec, amount_dec,
                            currency_code, fx_rate, settled_krw, fee, fx_source) VALUES
  ('44444444-0000-4000-8000-000000000003', '33333333-0000-4000-8000-000000000005', 'AAPL', '애플', NULL, NULL, NULL, 2.5, 200, 500,
   'USD', 1300, 651000, 0.77, 'naver_daily');
INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, amount_basis, gross_amount, withholding_tax, net_amount,
                       pay_fx_rate, received_krw, currency_code, date, source) VALUES
  ('11111111-0000-4000-8000-000000000002', '22222222-0000-4000-8000-0000000000b1', '33333333-0000-4000-8000-000000000005', NULL, 0.5525, 'net', 0.65, 0.0975, 0.5525,
   1380, 762, 'USD', '2026-11-14', 'manual'),
  ('11111111-0000-4000-8000-000000000002', '22222222-0000-4000-8000-0000000000b1', '33333333-0000-4000-8000-000000000005', NULL, 0.65, 'gross', 0.65, NULL, NULL,
   NULL, NULL, 'USD', '2026-08-14', 'manual');

-- 자녀
INSERT INTO children (id, user_id, name, birth_date) VALUES
  ('66666666-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000001', '첫째', '2015-03-01'),
  ('66666666-0000-4000-8000-000000000002', '11111111-0000-4000-8000-000000000002', '둘째', '2018-07-01');
INSERT INTO child_holdings (child_id, user_id, code, name, shares, avg_price, current_price, shares_dec, avg_price_dec, current_price_dec) VALUES
  ('66666666-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000001', '069500', 'KODEX 200', 3, 31000, 35000, 3, 31000, 35000);
INSERT INTO child_holdings (child_id, user_id, code, name, shares, avg_price, current_price, shares_dec, avg_price_dec, current_price_dec,
                            instrument_id, currency_code) VALUES
  ('66666666-0000-4000-8000-000000000002', '11111111-0000-4000-8000-000000000002', 'SCHD', 'Schwab US Dividend Equity ETF', NULL, NULL, NULL, 1.5, 25, 27.81,
   '55555555-0000-4000-8000-000000000002', 'USD');
COMMIT;
