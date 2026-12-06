-- pension-manager 스키마 스냅샷 — 생성물이다. 손으로 고치지 말 것.
--
-- 빈 DB 전용. 이미 테이블이 있는 DB 에 다시 돌리지 않는다(두 번 실행 안전을 보장하지 않는다).
-- 운영 DB 는 scripts/migrate.mjs 로 마이그레이션을 적용한다(이력이 schema_migrations 에 남는다).
--
-- 만드는 법: npm run schema:snapshot  (scripts/schema/snapshot.mjs)
--   빈 DB 에 scripts/schema/base.sql + scripts/migrations/*.up.sql(실행기) 를 적용한 결과를
--   ⓐ pg_dump --schema-only --no-owner ⓑ 기준 데이터(INSERT … ON CONFLICT DO NOTHING) ⓒ schema_migrations 이력 행
--   순서로 이어 붙였다. 스키마를 바꾸려면 scripts/migrations/ 에 마이그레이션을 더하고 이 파일을 다시 만든다.
--   최신인지는 src/lib/schema-sync.test.ts(체크섬)와 schema-snapshot.db.test.ts(스키마 비교)가 검사한다.

--
-- PostgreSQL database dump
--

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: mc_legacy_currency_code(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mc_legacy_currency_code() RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$ SELECT 'KRW'::text $$;

--
-- Name: mc_sync_child_holdings_legacy(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mc_sync_child_holdings_legacy() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

--
-- Name: mc_sync_cost_basis_legacy(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mc_sync_cost_basis_legacy() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

--
-- Name: mc_sync_dividends_legacy(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mc_sync_dividends_legacy() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

--
-- Name: mc_sync_holdings_legacy(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mc_sync_holdings_legacy() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

--
-- Name: mc_sync_portfolio_value_snapshots_legacy(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mc_sync_portfolio_value_snapshots_legacy() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

--
-- Name: mc_sync_purchase_items_legacy(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mc_sync_purchase_items_legacy() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

--
-- Name: mc_sync_purchase_records_legacy(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mc_sync_purchase_records_legacy() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

--
-- Name: mc_sync_sell_items_legacy(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mc_sync_sell_items_legacy() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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

--
-- Name: update_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: cash_balance_checks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cash_balance_checks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    currency_code text NOT NULL,
    as_of timestamp with time zone NOT NULL,
    balance numeric(20,4) NOT NULL,
    source text NOT NULL,
    memo text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT cash_balance_checks_memo_check CHECK (((memo IS NULL) OR (length(memo) <= 500))),
    CONSTRAINT cash_balance_checks_source_check CHECK ((source ~ '^[a-z][a-z0-9_]{0,31}$'::text))
);

--
-- Name: cash_ledger_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cash_ledger_entries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    currency_code text NOT NULL,
    entry_date date NOT NULL,
    kind text NOT NULL,
    amount numeric(20,4) NOT NULL,
    fx_group_id uuid,
    fx_rate numeric(18,8),
    fx_rate_id uuid,
    dividend_id uuid,
    purchase_item_id uuid,
    sell_item_id uuid,
    memo text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT cash_ledger_entries_amount_check CHECK ((amount <> (0)::numeric)),
    CONSTRAINT cash_ledger_entries_fx_group CHECK (((kind = ANY (ARRAY['fx_in'::text, 'fx_out'::text])) = (fx_group_id IS NOT NULL))),
    CONSTRAINT cash_ledger_entries_fx_rate_check CHECK (((fx_rate IS NULL) OR (fx_rate > (0)::numeric))),
    CONSTRAINT cash_ledger_entries_kind_check CHECK ((kind = ANY (ARRAY['deposit'::text, 'withdrawal'::text, 'fx_in'::text, 'fx_out'::text, 'dividend'::text, 'buy'::text, 'sell'::text, 'fee'::text, 'tax'::text, 'interest'::text, 'adjustment'::text]))),
    CONSTRAINT cash_ledger_entries_memo_check CHECK (((memo IS NULL) OR (length(memo) <= 500))),
    CONSTRAINT cash_ledger_entries_sign CHECK (
CASE
    WHEN (kind = ANY (ARRAY['deposit'::text, 'fx_in'::text, 'dividend'::text, 'sell'::text, 'interest'::text])) THEN (amount > (0)::numeric)
    WHEN (kind = ANY (ARRAY['withdrawal'::text, 'fx_out'::text, 'buy'::text, 'fee'::text, 'tax'::text])) THEN (amount < (0)::numeric)
    ELSE true
END),
    CONSTRAINT cash_ledger_entries_single_source CHECK ((num_nonnulls(dividend_id, purchase_item_id, sell_item_id) <= 1))
);

--
-- Name: child_gifts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.child_gifts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    child_id uuid NOT NULL,
    user_id uuid NOT NULL,
    date date NOT NULL,
    amount integer NOT NULL,
    gift_type text DEFAULT 'lump'::text NOT NULL,
    reported boolean DEFAULT false NOT NULL,
    report_date date,
    memo text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: child_holdings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.child_holdings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    child_id uuid NOT NULL,
    user_id uuid NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    shares integer DEFAULT 0,
    avg_price integer DEFAULT 0,
    current_price integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    instrument_id uuid,
    currency_code text DEFAULT public.mc_legacy_currency_code() NOT NULL,
    shares_dec numeric(24,8) NOT NULL,
    avg_price_dec numeric(20,6) NOT NULL,
    current_price_dec numeric(20,6) NOT NULL,
    CONSTRAINT child_holdings_legacy_values_present CHECK (((currency_code IS DISTINCT FROM public.mc_legacy_currency_code()) OR ((shares IS NOT NULL) AND (avg_price IS NOT NULL) AND (current_price IS NOT NULL))))
);

--
-- Name: children; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.children (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    birth_date date NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: cost_basis; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cost_basis (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    holding_id uuid NOT NULL,
    total_cost integer DEFAULT 0,
    total_shares integer DEFAULT 0,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    account_id uuid,
    currency_code text DEFAULT public.mc_legacy_currency_code() NOT NULL,
    total_cost_dec numeric(20,4) NOT NULL,
    total_shares_dec numeric(24,8) NOT NULL,
    total_settled_krw numeric(20,0),
    total_cost_at_trade_fx_krw numeric(20,0),
    CONSTRAINT cost_basis_legacy_values_present CHECK (((currency_code IS DISTINCT FROM public.mc_legacy_currency_code()) OR ((total_cost IS NOT NULL) AND (total_shares IS NOT NULL)))),
    CONSTRAINT cost_basis_total_settled_krw_check CHECK (((total_settled_krw IS NULL) OR (total_settled_krw >= (0)::numeric)))
);

--
-- Name: currencies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.currencies (
    code text NOT NULL,
    minor_unit smallint NOT NULL,
    name text NOT NULL,
    symbol text,
    enabled boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT currencies_code_check CHECK ((code ~ '^[A-Z]{3}$'::text)),
    CONSTRAINT currencies_minor_unit_check CHECK (((minor_unit >= 0) AND (minor_unit <= 4))),
    CONSTRAINT currencies_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 100))),
    CONSTRAINT currencies_symbol_check CHECK (((symbol IS NULL) OR ((length(symbol) >= 1) AND (length(symbol) <= 8))))
);

--
-- Name: dividend_calendar; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dividend_calendar (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    date date NOT NULL,
    stock text NOT NULL,
    type text NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    account_id uuid
);

--
-- Name: dividends; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dividends (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    holding_id uuid NOT NULL,
    amount integer,
    date date DEFAULT CURRENT_DATE NOT NULL,
    memo text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    account_id uuid,
    currency_code text DEFAULT public.mc_legacy_currency_code() NOT NULL,
    amount_dec numeric(20,4) NOT NULL,
    amount_basis text DEFAULT 'unknown'::text NOT NULL,
    gross_amount numeric(20,4),
    withholding_tax numeric(20,4),
    net_amount numeric(20,4),
    pay_fx_rate numeric(18,8),
    pay_fx_rate_id uuid,
    received_krw numeric(20,0),
    source text,
    source_key text,
    CONSTRAINT dividends_amount_basis_check CHECK ((amount_basis = ANY (ARRAY['gross'::text, 'net'::text, 'unknown'::text]))),
    CONSTRAINT dividends_gross_amount_check CHECK (((gross_amount IS NULL) OR (gross_amount >= (0)::numeric))),
    CONSTRAINT dividends_legacy_values_present CHECK (((currency_code IS DISTINCT FROM public.mc_legacy_currency_code()) OR (amount IS NOT NULL))),
    CONSTRAINT dividends_net_amount_check CHECK (((net_amount IS NULL) OR (net_amount >= (0)::numeric))),
    CONSTRAINT dividends_net_amount_consistency CHECK (((gross_amount IS NULL) OR (withholding_tax IS NULL) OR (net_amount IS NULL) OR ((gross_amount - withholding_tax) = net_amount))),
    CONSTRAINT dividends_pay_fx_rate_check CHECK (((pay_fx_rate IS NULL) OR (pay_fx_rate > (0)::numeric))),
    CONSTRAINT dividends_received_krw_check CHECK (((received_krw IS NULL) OR (received_krw >= (0)::numeric))),
    CONSTRAINT dividends_source_check CHECK (((source IS NULL) OR (source ~ '^[a-z][a-z0-9_]{0,31}$'::text))),
    CONSTRAINT dividends_source_key_check CHECK (((source_key IS NULL) OR ((length(source_key) >= 1) AND (length(source_key) <= 200)))),
    CONSTRAINT dividends_source_key_needs_source CHECK (((source_key IS NULL) OR (source IS NOT NULL))),
    CONSTRAINT dividends_withholding_tax_check CHECK (((withholding_tax IS NULL) OR (withholding_tax >= (0)::numeric)))
);

--
-- Name: fx_rates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fx_rates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    base_currency text NOT NULL,
    quote_currency text NOT NULL,
    rate numeric(18,8) NOT NULL,
    quoted_rate numeric(20,8),
    quoted_unit integer DEFAULT 1 NOT NULL,
    rate_kind text NOT NULL,
    source text NOT NULL,
    rate_date date NOT NULL,
    quoted_at timestamp with time zone,
    fetched_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT fx_rates_distinct_currencies CHECK ((base_currency <> quote_currency)),
    CONSTRAINT fx_rates_normalized CHECK (((quoted_rate IS NULL) OR (rate = round((quoted_rate / (quoted_unit)::numeric), 8)))),
    CONSTRAINT fx_rates_quoted_rate_check CHECK (((quoted_rate IS NULL) OR (quoted_rate > (0)::numeric))),
    CONSTRAINT fx_rates_quoted_unit_check CHECK ((quoted_unit > 0)),
    CONSTRAINT fx_rates_rate_check CHECK ((rate > (0)::numeric)),
    CONSTRAINT fx_rates_rate_kind_check CHECK ((rate_kind = ANY (ARRAY['base_rate'::text, 'close'::text, 'intraday'::text, 'reference'::text]))),
    CONSTRAINT fx_rates_source_check CHECK ((source ~ '^[a-z][a-z0-9_.:-]{0,63}$'::text))
);

--
-- Name: holdings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.holdings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    category text NOT NULL,
    sub_category text NOT NULL,
    current_price integer DEFAULT 0,
    shares integer DEFAULT 0,
    target_pct numeric(5,2) DEFAULT 0 NOT NULL,
    expense_ratio numeric(5,3) DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    account_id uuid,
    instrument_id uuid,
    currency_code text DEFAULT public.mc_legacy_currency_code() NOT NULL,
    shares_dec numeric(24,8) NOT NULL,
    current_price_dec numeric(20,6) NOT NULL,
    CONSTRAINT holdings_legacy_values_present CHECK (((currency_code IS DISTINCT FROM public.mc_legacy_currency_code()) OR ((shares IS NOT NULL) AND (current_price IS NOT NULL))))
);

--
-- Name: instruments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instruments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ticker text NOT NULL,
    quote_source text NOT NULL,
    quote_code text NOT NULL,
    market text NOT NULL,
    nation_code text,
    currency_code text NOT NULL,
    name text NOT NULL,
    asset_type text,
    verified_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT instruments_asset_type_check CHECK (((asset_type IS NULL) OR (((length(asset_type) >= 1) AND (length(asset_type) <= 32)) AND (asset_type = btrim(asset_type))))),
    CONSTRAINT instruments_market_check CHECK ((((length(market) >= 1) AND (length(market) <= 32)) AND (market = btrim(market)))),
    CONSTRAINT instruments_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 200))),
    CONSTRAINT instruments_nation_code_check CHECK (((nation_code IS NULL) OR (nation_code ~ '^[A-Z]{2,3}$'::text))),
    CONSTRAINT instruments_quote_code_check CHECK ((quote_code ~ '^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$'::text)),
    CONSTRAINT instruments_quote_source_check CHECK ((quote_source ~ '^[a-z][a-z0-9_]{0,31}$'::text)),
    CONSTRAINT instruments_ticker_check CHECK ((ticker ~ '^[0-9A-Za-z][0-9A-Za-z.-]{0,15}$'::text))
);

--
-- Name: mobile_auth_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mobile_auth_codes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    code_hash text NOT NULL,
    challenge text NOT NULL,
    session_version integer,
    password_cleared boolean DEFAULT false NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: pension_contributions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pension_contributions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    year integer NOT NULL,
    amount bigint DEFAULT 0 NOT NULL,
    memo text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT pension_contributions_amount_check CHECK ((amount >= 0))
);

--
-- Name: pension_income_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.pension_income_sources (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    member text DEFAULT 'self'::text NOT NULL,
    source_type text NOT NULL,
    label text,
    monthly_amount bigint DEFAULT 0 NOT NULL,
    start_age integer NOT NULL,
    end_age integer,
    memo text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT pension_income_sources_member_check CHECK ((member = ANY (ARRAY['self'::text, 'spouse'::text]))),
    CONSTRAINT pension_income_sources_monthly_amount_check CHECK ((monthly_amount >= 0)),
    CONSTRAINT pension_income_sources_source_type_check CHECK ((source_type = ANY (ARRAY['national_pension'::text, 'retirement_pension'::text, 'pension_insurance'::text])))
);

--
-- Name: portfolio_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.portfolio_accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    owner_type text DEFAULT 'self'::text NOT NULL,
    display_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    telegram_chat_id text,
    account_type text DEFAULT 'general'::text NOT NULL,
    telegram_chat_verified_at timestamp with time zone
);

--
-- Name: portfolio_value_snapshot_fx_rates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.portfolio_value_snapshot_fx_rates (
    snapshot_id uuid NOT NULL,
    fx_rate_id uuid NOT NULL
);

--
-- Name: portfolio_value_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.portfolio_value_snapshots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    snapshot_date date NOT NULL,
    total_value numeric DEFAULT 0 NOT NULL,
    total_cost numeric DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    currency_code text DEFAULT public.mc_legacy_currency_code() NOT NULL,
    total_value_dec numeric(20,4) NOT NULL,
    total_cost_dec numeric(20,4) NOT NULL,
    fx_missing boolean DEFAULT false NOT NULL
);

--
-- Name: profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    email text NOT NULL,
    display_name text,
    monthly_budget integer DEFAULT 300000 NOT NULL,
    last_price_update timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    retirement_target_monthly bigint,
    retirement_age integer,
    birth_year integer,
    spouse_birth_year integer,
    expected_return_pct numeric(5,2),
    salary_bracket text,
    spouse_salary_bracket text
);

--
-- Name: purchase_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.purchase_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    record_id uuid NOT NULL,
    holding_id uuid NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    quantity integer,
    price_at_purchase integer,
    cost integer,
    currency_code text DEFAULT public.mc_legacy_currency_code() NOT NULL,
    quantity_dec numeric(24,8) NOT NULL,
    price_dec numeric(20,6) NOT NULL,
    amount_dec numeric(20,4) NOT NULL,
    fx_rate numeric(18,8),
    fx_rate_id uuid,
    settled_krw numeric(20,0),
    fee numeric(20,4),
    fx_source text,
    CONSTRAINT purchase_items_fee_check CHECK (((fee IS NULL) OR (fee >= (0)::numeric))),
    CONSTRAINT purchase_items_fx_rate_check CHECK (((fx_rate IS NULL) OR (fx_rate > (0)::numeric))),
    CONSTRAINT purchase_items_fx_source_check CHECK (((fx_source IS NULL) OR (fx_source ~ '^[a-z][a-z0-9_.:-]{0,63}$'::text))),
    CONSTRAINT purchase_items_legacy_values_present CHECK (((currency_code IS DISTINCT FROM public.mc_legacy_currency_code()) OR ((quantity IS NOT NULL) AND (price_at_purchase IS NOT NULL) AND (cost IS NOT NULL)))),
    CONSTRAINT purchase_items_settled_krw_check CHECK (((settled_krw IS NULL) OR (settled_krw >= (0)::numeric)))
);

--
-- Name: purchase_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.purchase_records (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    date date DEFAULT CURRENT_DATE NOT NULL,
    total_spent integer DEFAULT 0,
    total_value_after bigint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    account_id uuid,
    currency_code text DEFAULT public.mc_legacy_currency_code() NOT NULL,
    total_spent_dec numeric(20,4) NOT NULL,
    fx_missing boolean,
    CONSTRAINT purchase_records_legacy_values_present CHECK (((currency_code IS DISTINCT FROM public.mc_legacy_currency_code()) OR (total_spent IS NOT NULL)))
);

--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migrations (
    version text NOT NULL,
    name text NOT NULL,
    checksum text NOT NULL,
    down_checksum text,
    applied_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT schema_migrations_version_check CHECK ((version ~ '^[0-9]{4}$'::text))
);

--
-- Name: sell_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sell_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    holding_id uuid NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    quantity integer,
    price integer,
    date date NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    account_id uuid,
    currency_code text DEFAULT public.mc_legacy_currency_code() NOT NULL,
    quantity_dec numeric(24,8) NOT NULL,
    price_dec numeric(20,6) NOT NULL,
    amount_dec numeric(20,4),
    fx_rate numeric(18,8),
    fx_rate_id uuid,
    settled_krw numeric(20,0),
    fee numeric(20,4),
    fx_source text,
    removed_cost_dec numeric(20,4),
    removed_cost_krw numeric(20,0),
    tax numeric(20,4),
    removed_cost_at_trade_fx_krw numeric(20,0),
    CONSTRAINT sell_items_fee_check CHECK (((fee IS NULL) OR (fee >= (0)::numeric))),
    CONSTRAINT sell_items_fx_rate_check CHECK (((fx_rate IS NULL) OR (fx_rate > (0)::numeric))),
    CONSTRAINT sell_items_fx_source_check CHECK (((fx_source IS NULL) OR (fx_source ~ '^[a-z][a-z0-9_.:-]{0,63}$'::text))),
    CONSTRAINT sell_items_legacy_values_present CHECK (((currency_code IS DISTINCT FROM public.mc_legacy_currency_code()) OR ((quantity IS NOT NULL) AND (price IS NOT NULL)))),
    CONSTRAINT sell_items_settled_krw_check CHECK (((settled_krw IS NULL) OR (settled_krw >= (0)::numeric))),
    CONSTRAINT sell_items_tax_check CHECK (((tax IS NULL) OR (tax >= (0)::numeric)))
);

--
-- Name: telegram_link_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.telegram_link_codes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    code_hash text NOT NULL,
    session_version integer NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    password_hash text,
    google_id text,
    session_version integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: watchlist; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.watchlist (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    code text,
    market text DEFAULT 'KR'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    account_id uuid
);

--
-- Name: cash_balance_checks cash_balance_checks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_balance_checks
    ADD CONSTRAINT cash_balance_checks_pkey PRIMARY KEY (id);

--
-- Name: cash_ledger_entries cash_ledger_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_ledger_entries
    ADD CONSTRAINT cash_ledger_entries_pkey PRIMARY KEY (id);

--
-- Name: child_gifts child_gifts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_gifts
    ADD CONSTRAINT child_gifts_pkey PRIMARY KEY (id);

--
-- Name: child_holdings child_holdings_child_id_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_holdings
    ADD CONSTRAINT child_holdings_child_id_code_key UNIQUE (child_id, code);

--
-- Name: child_holdings child_holdings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_holdings
    ADD CONSTRAINT child_holdings_pkey PRIMARY KEY (id);

--
-- Name: children children_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.children
    ADD CONSTRAINT children_pkey PRIMARY KEY (id);

--
-- Name: cost_basis cost_basis_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cost_basis
    ADD CONSTRAINT cost_basis_pkey PRIMARY KEY (id);

--
-- Name: currencies currencies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.currencies
    ADD CONSTRAINT currencies_pkey PRIMARY KEY (code);

--
-- Name: dividend_calendar dividend_calendar_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dividend_calendar
    ADD CONSTRAINT dividend_calendar_pkey PRIMARY KEY (id);

--
-- Name: dividends dividends_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dividends
    ADD CONSTRAINT dividends_pkey PRIMARY KEY (id);

--
-- Name: fx_rates fx_rates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fx_rates
    ADD CONSTRAINT fx_rates_pkey PRIMARY KEY (id);

--
-- Name: holdings holdings_id_currency_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.holdings
    ADD CONSTRAINT holdings_id_currency_key UNIQUE (id, currency_code);

--
-- Name: holdings holdings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.holdings
    ADD CONSTRAINT holdings_pkey PRIMARY KEY (id);

--
-- Name: instruments instruments_id_currency_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instruments
    ADD CONSTRAINT instruments_id_currency_key UNIQUE (id, currency_code);

--
-- Name: instruments instruments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instruments
    ADD CONSTRAINT instruments_pkey PRIMARY KEY (id);

--
-- Name: instruments instruments_quote_source_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instruments
    ADD CONSTRAINT instruments_quote_source_code_key UNIQUE (quote_source, quote_code);

--
-- Name: mobile_auth_codes mobile_auth_codes_code_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mobile_auth_codes
    ADD CONSTRAINT mobile_auth_codes_code_hash_key UNIQUE (code_hash);

--
-- Name: mobile_auth_codes mobile_auth_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mobile_auth_codes
    ADD CONSTRAINT mobile_auth_codes_pkey PRIMARY KEY (id);

--
-- Name: pension_contributions pension_contributions_account_id_year_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pension_contributions
    ADD CONSTRAINT pension_contributions_account_id_year_key UNIQUE (account_id, year);

--
-- Name: pension_contributions pension_contributions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pension_contributions
    ADD CONSTRAINT pension_contributions_pkey PRIMARY KEY (id);

--
-- Name: pension_income_sources pension_income_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pension_income_sources
    ADD CONSTRAINT pension_income_sources_pkey PRIMARY KEY (id);

--
-- Name: portfolio_accounts portfolio_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_accounts
    ADD CONSTRAINT portfolio_accounts_pkey PRIMARY KEY (id);

--
-- Name: portfolio_accounts portfolio_accounts_user_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_accounts
    ADD CONSTRAINT portfolio_accounts_user_id_name_key UNIQUE (user_id, name);

--
-- Name: portfolio_value_snapshot_fx_rates portfolio_value_snapshot_fx_rates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_value_snapshot_fx_rates
    ADD CONSTRAINT portfolio_value_snapshot_fx_rates_pkey PRIMARY KEY (snapshot_id, fx_rate_id);

--
-- Name: portfolio_value_snapshots portfolio_value_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_value_snapshots
    ADD CONSTRAINT portfolio_value_snapshots_pkey PRIMARY KEY (id);

--
-- Name: portfolio_value_snapshots portfolio_value_snapshots_user_id_account_id_snapshot_date_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_value_snapshots
    ADD CONSTRAINT portfolio_value_snapshots_user_id_account_id_snapshot_date_key UNIQUE (user_id, account_id, snapshot_date);

--
-- Name: profiles profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);

--
-- Name: purchase_items purchase_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_items
    ADD CONSTRAINT purchase_items_pkey PRIMARY KEY (id);

--
-- Name: purchase_records purchase_records_id_currency_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_records
    ADD CONSTRAINT purchase_records_id_currency_key UNIQUE (id, currency_code);

--
-- Name: purchase_records purchase_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_records
    ADD CONSTRAINT purchase_records_pkey PRIMARY KEY (id);

--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);

--
-- Name: sell_items sell_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sell_items
    ADD CONSTRAINT sell_items_pkey PRIMARY KEY (id);

--
-- Name: telegram_link_codes telegram_link_codes_code_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_link_codes
    ADD CONSTRAINT telegram_link_codes_code_hash_key UNIQUE (code_hash);

--
-- Name: telegram_link_codes telegram_link_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_link_codes
    ADD CONSTRAINT telegram_link_codes_pkey PRIMARY KEY (id);

--
-- Name: users users_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_key UNIQUE (email);

--
-- Name: users users_google_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_google_id_key UNIQUE (google_id);

--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

--
-- Name: watchlist watchlist_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.watchlist
    ADD CONSTRAINT watchlist_pkey PRIMARY KEY (id);

--
-- Name: idx_cash_balance_checks_account; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cash_balance_checks_account ON public.cash_balance_checks USING btree (account_id, currency_code, as_of DESC);

--
-- Name: idx_cash_ledger_entries_account; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cash_ledger_entries_account ON public.cash_ledger_entries USING btree (account_id, currency_code, entry_date);

--
-- Name: idx_cash_ledger_entries_fx_group; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cash_ledger_entries_fx_group ON public.cash_ledger_entries USING btree (fx_group_id) WHERE (fx_group_id IS NOT NULL);

--
-- Name: idx_child_gifts_child_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_child_gifts_child_date ON public.child_gifts USING btree (child_id, date);

--
-- Name: idx_child_gifts_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_child_gifts_user ON public.child_gifts USING btree (user_id);

--
-- Name: idx_child_holdings_child; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_child_holdings_child ON public.child_holdings USING btree (child_id);

--
-- Name: idx_child_holdings_instrument; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_child_holdings_instrument ON public.child_holdings USING btree (instrument_id) WHERE (instrument_id IS NOT NULL);

--
-- Name: idx_children_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_children_user ON public.children USING btree (user_id);

--
-- Name: idx_cost_basis_user_holding; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_cost_basis_user_holding ON public.cost_basis USING btree (user_id, holding_id);

--
-- Name: idx_dividend_calendar_user_account_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dividend_calendar_user_account_date ON public.dividend_calendar USING btree (user_id, account_id, date);

--
-- Name: idx_dividend_calendar_user_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dividend_calendar_user_date ON public.dividend_calendar USING btree (user_id, date);

--
-- Name: idx_dividends_holding_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dividends_holding_date ON public.dividends USING btree (holding_id, date);

--
-- Name: idx_dividends_source_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_dividends_source_key ON public.dividends USING btree (holding_id, source, source_key) WHERE (source_key IS NOT NULL);

--
-- Name: idx_dividends_user_account_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dividends_user_account_date ON public.dividends USING btree (user_id, account_id, date);

--
-- Name: idx_dividends_user_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dividends_user_date ON public.dividends USING btree (user_id, date);

--
-- Name: idx_fx_rates_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fx_rates_lookup ON public.fx_rates USING btree (base_currency, quote_currency, rate_date DESC);

--
-- Name: idx_fx_rates_unique_quote; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_fx_rates_unique_quote ON public.fx_rates USING btree (base_currency, quote_currency, source, rate_kind, rate_date, COALESCE(quoted_at, '-infinity'::timestamp with time zone));

--
-- Name: idx_holdings_instrument; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_holdings_instrument ON public.holdings USING btree (instrument_id) WHERE (instrument_id IS NOT NULL);

--
-- Name: idx_holdings_user_account; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_holdings_user_account ON public.holdings USING btree (user_id, account_id);

--
-- Name: idx_holdings_user_account_code; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_holdings_user_account_code ON public.holdings USING btree (user_id, account_id, code);

--
-- Name: idx_instruments_ticker; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_instruments_ticker ON public.instruments USING btree (ticker);

--
-- Name: idx_mobile_auth_codes_expires; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mobile_auth_codes_expires ON public.mobile_auth_codes USING btree (expires_at);

--
-- Name: idx_pension_contributions_user_year; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_pension_contributions_user_year ON public.pension_contributions USING btree (user_id, year);

--
-- Name: idx_pension_income_sources_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_pension_income_sources_user ON public.pension_income_sources USING btree (user_id);

--
-- Name: idx_portfolio_value_snapshots_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_value_snapshots_lookup ON public.portfolio_value_snapshots USING btree (user_id, account_id, snapshot_date DESC);

--
-- Name: idx_purchase_records_user_account_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_purchase_records_user_account_date ON public.purchase_records USING btree (user_id, account_id, date);

--
-- Name: idx_purchase_records_user_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_purchase_records_user_date ON public.purchase_records USING btree (user_id, date);

--
-- Name: idx_sell_items_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sell_items_user ON public.sell_items USING btree (user_id);

--
-- Name: idx_telegram_link_codes_account; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_link_codes_account ON public.telegram_link_codes USING btree (account_id);

--
-- Name: idx_watchlist_user_account; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_watchlist_user_account ON public.watchlist USING btree (user_id, account_id);

--
-- Name: idx_watchlist_user_account_name; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_watchlist_user_account_name ON public.watchlist USING btree (user_id, account_id, name);

--
-- Name: child_holdings trg_child_holdings_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_child_holdings_updated_at BEFORE UPDATE ON public.child_holdings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

--
-- Name: cost_basis trg_cost_basis_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_cost_basis_updated_at BEFORE UPDATE ON public.cost_basis FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

--
-- Name: holdings trg_holdings_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_holdings_updated_at BEFORE UPDATE ON public.holdings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

--
-- Name: instruments trg_instruments_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_instruments_updated_at BEFORE UPDATE ON public.instruments FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

--
-- Name: child_holdings trg_mc_sync_child_holdings; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_mc_sync_child_holdings BEFORE INSERT OR UPDATE ON public.child_holdings FOR EACH ROW EXECUTE FUNCTION public.mc_sync_child_holdings_legacy();

--
-- Name: cost_basis trg_mc_sync_cost_basis; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_mc_sync_cost_basis BEFORE INSERT OR UPDATE ON public.cost_basis FOR EACH ROW EXECUTE FUNCTION public.mc_sync_cost_basis_legacy();

--
-- Name: dividends trg_mc_sync_dividends; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_mc_sync_dividends BEFORE INSERT OR UPDATE ON public.dividends FOR EACH ROW EXECUTE FUNCTION public.mc_sync_dividends_legacy();

--
-- Name: holdings trg_mc_sync_holdings; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_mc_sync_holdings BEFORE INSERT OR UPDATE ON public.holdings FOR EACH ROW EXECUTE FUNCTION public.mc_sync_holdings_legacy();

--
-- Name: portfolio_value_snapshots trg_mc_sync_portfolio_value_snapshots; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_mc_sync_portfolio_value_snapshots BEFORE INSERT OR UPDATE ON public.portfolio_value_snapshots FOR EACH ROW EXECUTE FUNCTION public.mc_sync_portfolio_value_snapshots_legacy();

--
-- Name: purchase_items trg_mc_sync_purchase_items; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_mc_sync_purchase_items BEFORE INSERT OR UPDATE ON public.purchase_items FOR EACH ROW EXECUTE FUNCTION public.mc_sync_purchase_items_legacy();

--
-- Name: purchase_records trg_mc_sync_purchase_records; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_mc_sync_purchase_records BEFORE INSERT OR UPDATE ON public.purchase_records FOR EACH ROW EXECUTE FUNCTION public.mc_sync_purchase_records_legacy();

--
-- Name: sell_items trg_mc_sync_sell_items; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_mc_sync_sell_items BEFORE INSERT OR UPDATE ON public.sell_items FOR EACH ROW EXECUTE FUNCTION public.mc_sync_sell_items_legacy();

--
-- Name: cash_balance_checks cash_balance_checks_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_balance_checks
    ADD CONSTRAINT cash_balance_checks_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.portfolio_accounts(id) ON DELETE CASCADE;

--
-- Name: cash_balance_checks cash_balance_checks_currency_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_balance_checks
    ADD CONSTRAINT cash_balance_checks_currency_code_fkey FOREIGN KEY (currency_code) REFERENCES public.currencies(code);

--
-- Name: cash_balance_checks cash_balance_checks_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_balance_checks
    ADD CONSTRAINT cash_balance_checks_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: cash_ledger_entries cash_ledger_entries_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_ledger_entries
    ADD CONSTRAINT cash_ledger_entries_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.portfolio_accounts(id) ON DELETE CASCADE;

--
-- Name: cash_ledger_entries cash_ledger_entries_currency_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_ledger_entries
    ADD CONSTRAINT cash_ledger_entries_currency_code_fkey FOREIGN KEY (currency_code) REFERENCES public.currencies(code);

--
-- Name: cash_ledger_entries cash_ledger_entries_dividend_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_ledger_entries
    ADD CONSTRAINT cash_ledger_entries_dividend_id_fkey FOREIGN KEY (dividend_id) REFERENCES public.dividends(id) ON DELETE CASCADE;

--
-- Name: cash_ledger_entries cash_ledger_entries_fx_rate_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_ledger_entries
    ADD CONSTRAINT cash_ledger_entries_fx_rate_id_fkey FOREIGN KEY (fx_rate_id) REFERENCES public.fx_rates(id);

--
-- Name: cash_ledger_entries cash_ledger_entries_purchase_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_ledger_entries
    ADD CONSTRAINT cash_ledger_entries_purchase_item_id_fkey FOREIGN KEY (purchase_item_id) REFERENCES public.purchase_items(id) ON DELETE CASCADE;

--
-- Name: cash_ledger_entries cash_ledger_entries_sell_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_ledger_entries
    ADD CONSTRAINT cash_ledger_entries_sell_item_id_fkey FOREIGN KEY (sell_item_id) REFERENCES public.sell_items(id) ON DELETE CASCADE;

--
-- Name: cash_ledger_entries cash_ledger_entries_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_ledger_entries
    ADD CONSTRAINT cash_ledger_entries_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: child_gifts child_gifts_child_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_gifts
    ADD CONSTRAINT child_gifts_child_id_fkey FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE CASCADE;

--
-- Name: child_gifts child_gifts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_gifts
    ADD CONSTRAINT child_gifts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: child_holdings child_holdings_child_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_holdings
    ADD CONSTRAINT child_holdings_child_id_fkey FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE CASCADE;

--
-- Name: child_holdings child_holdings_currency_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_holdings
    ADD CONSTRAINT child_holdings_currency_code_fkey FOREIGN KEY (currency_code) REFERENCES public.currencies(code);

--
-- Name: child_holdings child_holdings_instrument_currency_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_holdings
    ADD CONSTRAINT child_holdings_instrument_currency_fkey FOREIGN KEY (instrument_id, currency_code) REFERENCES public.instruments(id, currency_code);

--
-- Name: child_holdings child_holdings_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.child_holdings
    ADD CONSTRAINT child_holdings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: children children_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.children
    ADD CONSTRAINT children_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: cost_basis cost_basis_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cost_basis
    ADD CONSTRAINT cost_basis_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.portfolio_accounts(id) ON DELETE CASCADE;

--
-- Name: cost_basis cost_basis_holding_currency_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cost_basis
    ADD CONSTRAINT cost_basis_holding_currency_fkey FOREIGN KEY (holding_id, currency_code) REFERENCES public.holdings(id, currency_code) ON DELETE CASCADE;

--
-- Name: cost_basis cost_basis_holding_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cost_basis
    ADD CONSTRAINT cost_basis_holding_id_fkey FOREIGN KEY (holding_id) REFERENCES public.holdings(id) ON DELETE CASCADE;

--
-- Name: cost_basis cost_basis_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cost_basis
    ADD CONSTRAINT cost_basis_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: dividend_calendar dividend_calendar_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dividend_calendar
    ADD CONSTRAINT dividend_calendar_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.portfolio_accounts(id) ON DELETE CASCADE;

--
-- Name: dividend_calendar dividend_calendar_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dividend_calendar
    ADD CONSTRAINT dividend_calendar_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: dividends dividends_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dividends
    ADD CONSTRAINT dividends_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.portfolio_accounts(id) ON DELETE CASCADE;

--
-- Name: dividends dividends_holding_currency_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dividends
    ADD CONSTRAINT dividends_holding_currency_fkey FOREIGN KEY (holding_id, currency_code) REFERENCES public.holdings(id, currency_code) ON DELETE CASCADE;

--
-- Name: dividends dividends_holding_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dividends
    ADD CONSTRAINT dividends_holding_id_fkey FOREIGN KEY (holding_id) REFERENCES public.holdings(id) ON DELETE CASCADE;

--
-- Name: dividends dividends_pay_fx_rate_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dividends
    ADD CONSTRAINT dividends_pay_fx_rate_id_fkey FOREIGN KEY (pay_fx_rate_id) REFERENCES public.fx_rates(id);

--
-- Name: dividends dividends_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dividends
    ADD CONSTRAINT dividends_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: fx_rates fx_rates_base_currency_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fx_rates
    ADD CONSTRAINT fx_rates_base_currency_fkey FOREIGN KEY (base_currency) REFERENCES public.currencies(code);

--
-- Name: fx_rates fx_rates_quote_currency_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fx_rates
    ADD CONSTRAINT fx_rates_quote_currency_fkey FOREIGN KEY (quote_currency) REFERENCES public.currencies(code);

--
-- Name: holdings holdings_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.holdings
    ADD CONSTRAINT holdings_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.portfolio_accounts(id) ON DELETE CASCADE;

--
-- Name: holdings holdings_currency_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.holdings
    ADD CONSTRAINT holdings_currency_code_fkey FOREIGN KEY (currency_code) REFERENCES public.currencies(code);

--
-- Name: holdings holdings_instrument_currency_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.holdings
    ADD CONSTRAINT holdings_instrument_currency_fkey FOREIGN KEY (instrument_id, currency_code) REFERENCES public.instruments(id, currency_code);

--
-- Name: holdings holdings_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.holdings
    ADD CONSTRAINT holdings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: instruments instruments_currency_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instruments
    ADD CONSTRAINT instruments_currency_code_fkey FOREIGN KEY (currency_code) REFERENCES public.currencies(code);

--
-- Name: mobile_auth_codes mobile_auth_codes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mobile_auth_codes
    ADD CONSTRAINT mobile_auth_codes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: pension_contributions pension_contributions_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pension_contributions
    ADD CONSTRAINT pension_contributions_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.portfolio_accounts(id) ON DELETE CASCADE;

--
-- Name: pension_contributions pension_contributions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pension_contributions
    ADD CONSTRAINT pension_contributions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: pension_income_sources pension_income_sources_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.pension_income_sources
    ADD CONSTRAINT pension_income_sources_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: portfolio_accounts portfolio_accounts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_accounts
    ADD CONSTRAINT portfolio_accounts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: portfolio_value_snapshot_fx_rates portfolio_value_snapshot_fx_rates_fx_rate_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_value_snapshot_fx_rates
    ADD CONSTRAINT portfolio_value_snapshot_fx_rates_fx_rate_id_fkey FOREIGN KEY (fx_rate_id) REFERENCES public.fx_rates(id);

--
-- Name: portfolio_value_snapshot_fx_rates portfolio_value_snapshot_fx_rates_snapshot_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_value_snapshot_fx_rates
    ADD CONSTRAINT portfolio_value_snapshot_fx_rates_snapshot_id_fkey FOREIGN KEY (snapshot_id) REFERENCES public.portfolio_value_snapshots(id) ON DELETE CASCADE;

--
-- Name: portfolio_value_snapshots portfolio_value_snapshots_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_value_snapshots
    ADD CONSTRAINT portfolio_value_snapshots_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.portfolio_accounts(id) ON DELETE CASCADE;

--
-- Name: portfolio_value_snapshots portfolio_value_snapshots_currency_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_value_snapshots
    ADD CONSTRAINT portfolio_value_snapshots_currency_code_fkey FOREIGN KEY (currency_code) REFERENCES public.currencies(code);

--
-- Name: portfolio_value_snapshots portfolio_value_snapshots_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_value_snapshots
    ADD CONSTRAINT portfolio_value_snapshots_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: profiles profiles_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: purchase_items purchase_items_fx_rate_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_items
    ADD CONSTRAINT purchase_items_fx_rate_id_fkey FOREIGN KEY (fx_rate_id) REFERENCES public.fx_rates(id);

--
-- Name: purchase_items purchase_items_holding_currency_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_items
    ADD CONSTRAINT purchase_items_holding_currency_fkey FOREIGN KEY (holding_id, currency_code) REFERENCES public.holdings(id, currency_code) ON DELETE CASCADE;

--
-- Name: purchase_items purchase_items_holding_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_items
    ADD CONSTRAINT purchase_items_holding_id_fkey FOREIGN KEY (holding_id) REFERENCES public.holdings(id) ON DELETE CASCADE;

--
-- Name: purchase_items purchase_items_record_currency_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_items
    ADD CONSTRAINT purchase_items_record_currency_fkey FOREIGN KEY (record_id, currency_code) REFERENCES public.purchase_records(id, currency_code) ON DELETE CASCADE;

--
-- Name: purchase_items purchase_items_record_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_items
    ADD CONSTRAINT purchase_items_record_id_fkey FOREIGN KEY (record_id) REFERENCES public.purchase_records(id) ON DELETE CASCADE;

--
-- Name: purchase_records purchase_records_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_records
    ADD CONSTRAINT purchase_records_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.portfolio_accounts(id) ON DELETE CASCADE;

--
-- Name: purchase_records purchase_records_currency_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_records
    ADD CONSTRAINT purchase_records_currency_code_fkey FOREIGN KEY (currency_code) REFERENCES public.currencies(code);

--
-- Name: purchase_records purchase_records_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_records
    ADD CONSTRAINT purchase_records_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: sell_items sell_items_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sell_items
    ADD CONSTRAINT sell_items_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.portfolio_accounts(id) ON DELETE CASCADE;

--
-- Name: sell_items sell_items_fx_rate_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sell_items
    ADD CONSTRAINT sell_items_fx_rate_id_fkey FOREIGN KEY (fx_rate_id) REFERENCES public.fx_rates(id);

--
-- Name: sell_items sell_items_holding_currency_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sell_items
    ADD CONSTRAINT sell_items_holding_currency_fkey FOREIGN KEY (holding_id, currency_code) REFERENCES public.holdings(id, currency_code) ON DELETE CASCADE;

--
-- Name: sell_items sell_items_holding_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sell_items
    ADD CONSTRAINT sell_items_holding_id_fkey FOREIGN KEY (holding_id) REFERENCES public.holdings(id) ON DELETE CASCADE;

--
-- Name: sell_items sell_items_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sell_items
    ADD CONSTRAINT sell_items_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: telegram_link_codes telegram_link_codes_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_link_codes
    ADD CONSTRAINT telegram_link_codes_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.portfolio_accounts(id) ON DELETE CASCADE;

--
-- Name: telegram_link_codes telegram_link_codes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_link_codes
    ADD CONSTRAINT telegram_link_codes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: watchlist watchlist_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.watchlist
    ADD CONSTRAINT watchlist_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.portfolio_accounts(id) ON DELETE CASCADE;

--
-- Name: watchlist watchlist_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.watchlist
    ADD CONSTRAINT watchlist_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- PostgreSQL database dump complete
--

--
-- 기준 데이터(scripts/schema/snapshot.mjs REFERENCE_TABLES)
--

INSERT INTO public.currencies (code, minor_unit, name, symbol, enabled) VALUES ('KRW', '0', '대한민국 원', '₩', 'true') ON CONFLICT DO NOTHING;
INSERT INTO public.currencies (code, minor_unit, name, symbol, enabled) VALUES ('USD', '2', '미국 달러', '$', 'true') ON CONFLICT DO NOTHING;

--
-- 마이그레이션 이력(scripts/migrations — 체크섬은 파일 sha256)
--

INSERT INTO public.schema_migrations (version, name, checksum, down_checksum) VALUES ('0001', 'multi_currency_foundation', 'd4f898a67e9e34d3fcf8a7f71445f763ee65d10b612fd8bc1b40c051ec114b9b', 'e649235800f59b909e06df1677bbcdb2812732f6e59a7655ace540ec6b0e62c6') ON CONFLICT DO NOTHING;
INSERT INTO public.schema_migrations (version, name, checksum, down_checksum) VALUES ('0002', 'dividends_multiple_per_day', '1be5d5b21c79f15c63f347b1d063ae5c137d3cc0899fd8d2843f2c00a4c758be', '6ac37249a4f83c564819cc9de07fda475befe60af25f4af7e73ada16c2b38cd2') ON CONFLICT DO NOTHING;
INSERT INTO public.schema_migrations (version, name, checksum, down_checksum) VALUES ('0003', 'legacy_columns_nullable', '3d2ac9f0d3b344b2cadc91f7aee27fa4975458f142c5f56b519266b353b36f5a', '597d61fe5369d8f124b43082a009e141b4b38c07fcbb68e409e64c52cc13a026') ON CONFLICT DO NOTHING;
INSERT INTO public.schema_migrations (version, name, checksum, down_checksum) VALUES ('0004', 'trade_fx_cost_and_value_fx_missing', 'd7b30142d98a4744ffaa8f2f457a65138d2ae5a5bd7431a5ba627ba838d7a82b', '0a7f10f1846d8e89c5b8568a3252c4e625c6607d271ae006d25e9cdde7122c94') ON CONFLICT DO NOTHING;

-- pg_dump 머리의 세션 설정(search_path 등)을 되돌린다 — 같은 연결로 이어서 쿼리하는 경우를 위해.
RESET ALL;
