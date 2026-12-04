// 환율 모듈 (서버 전용) — 네이버(하나은행 고시) 현재 환율·일별 고시 조회, fx_rates 저장, 실패 처리 정책.
//
// 출처: https://api.stock.naver.com/marketindex/exchange/FX_<CCY>KRW (비공식, 키 없음)
//   - closePrice 는 쉼표가 든 문자열("1,318.30"). money.ts 로 파싱한다.
//   - 일부 통화는 100 단위로 고시한다(JPY: fullName "일본 JPY 100", closePrice "821.09").
//     응답의 unit 필드는 "KRW"(대상 통화)일 뿐 고시 단위가 아니다.
//   - 고시 단위는 통화 코드 분기로 정하지 않는다. 응답 이름(fullName/name 끝의 "<CCY> <N>")에서 읽고,
//     응답에 단위 표기가 없으면 실제 응답으로 확인해 둔 설정(VERIFIED_QUOTE_UNITS)만 쓴다.
//     둘 다 없거나 서로 다르면 '단위 미확인'으로 거절한다 — 단위를 짐작해 저장하지 않는다.
// 통화 목록은 currencies 표(enabled)에서 읽는다. 이 파일은 통화 코드를 분기문에 쓰지 않는다.
import { sql } from "@/lib/db";
import { MoneyParseError, normalizeQuotedRate, parseDecimal, parseMinorUnit, toDecimalString, type CurrencyInfo, type Dec } from "@/lib/money";

/** fx_rates.source — 네이버가 보여 주는 하나은행 고시. */
export const NAVER_FX_SOURCE = "naver_hana";
/**
 * fx_rates.rate_kind — 하나은행 고시의 closePrice. 같은 응답에 현찰 살 때/팔 때·송금 값이 따로 있어
 * 매매기준율로 본다(응답에 "매매기준율" 문구는 없다 — 조사 보고서 §3-1 [추정]).
 */
export const NAVER_FX_RATE_KIND = "base_rate";
/** 네이버 환율 경로 FX_<CCY>KRW 의 대상 통화. 출처가 정한 값이라 상수로 둔다. */
export const NAVER_FX_QUOTE_CURRENCY = "KRW";
/** 네이버가 이 출처에 밝히는 거래소 코드(stockExchangeType.code). 다르면 출처가 바뀐 것으로 보고 거절한다. */
export const NAVER_FX_EXCHANGE_CODE = "HANA";

/** 현재 환율 서버 캐시 시간. 하나은행 고시 회차 단위로 바뀌므로 수 분. 실패는 캐시하지 않는다. */
export const FX_CACHE_TTL_MS = 5 * 60 * 1000;
/**
 * 고시 시각에서 이만큼 지나면 오래된 값(isStale)으로 본다. 하나은행은 주말에 고시하지 않아
 * 금요일 마지막 고시가 월요일 아침까지 최신이므로 주말을 넘기는 72시간으로 둔다.
 */
export const FX_STALE_AFTER_HOURS = 72;
/** 일별 고시 한 페이지 크기 — 네이버 상한(61 이상이면 400 "must be less than or equal to 60"). */
export const FX_HISTORY_PAGE_SIZE = 60;
/** 특정 날짜 고시를 찾을 때 요청할 최대 페이지 수. 넘으면 오류로 멈춘다. */
export const FX_HISTORY_MAX_PAGES = 8;
const FETCH_TIMEOUT_MS = 5000;

/**
 * 응답에 고시 단위 표기가 없을 때 쓰는 단위 설정 — 실제 응답으로 확인한 통화만 둔다.
 * USD: 2026-12-05 응답 fullName null, name "미국 USD", closePrice "1,318.30"(1달러 값) → 1.
 * 여기에 없는 통화는 응답에 단위가 적혀 있어야 받는다.
 */
export const VERIFIED_QUOTE_UNITS: Readonly<Record<string, number>> = Object.freeze({ USD: 1 });

const CURRENCY_CODE = /^[A-Z]{3}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** 쉼표 묶음 숫자("1,318.30") 또는 쉼표 없는 숫자("821.09"). 음수·지수·공백은 받지 않는다. */
const GROUPED_NUMBER = /^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

export type FxErrorCode =
  | "unsupported_currency" // currencies 표에 없거나 꺼진 통화, 또는 형식이 틀린 코드
  | "unit_unverified" // 고시 단위를 확인할 수 없음
  | "not_found" // 출처에 그 통화가 없음(409 StockConflict)
  | "http_error"
  | "timeout"
  | "network"
  | "bad_format" // 응답 형식이 예상과 다름
  | "invalid_date"
  | "page_limit"; // 일별 고시를 상한 페이지 안에서 찾지 못함

export class FxError extends Error {
  readonly code: FxErrorCode;
  constructor(code: FxErrorCode, message: string) {
    super(message);
    this.name = "FxError";
    this.code = code;
  }
}

/** 한 번의 고시(현재 환율). rate 는 1 단위 기준으로 정규화한 값이다(fx_rates.rate). */
export type FxQuote = {
  baseCurrency: string;
  quoteCurrency: string;
  /** 정규화 환율(소수 8자리 문자열) = quotedRate / quotedUnit */
  rate: string;
  /** 출처 원문 값(쉼표 뺀 문자열) */
  quotedRate: string;
  quotedUnit: number;
  rateKind: typeof NAVER_FX_RATE_KIND;
  source: typeof NAVER_FX_SOURCE;
  /** 고시 기준일(한국 날짜) */
  rateDate: string;
  /** 출처가 밝힌 고시 시각(ISO, 원문). 일별 고시처럼 날짜만 있으면 null — 시각을 지어내지 않는다. */
  quotedAt: string | null;
};

// ── 공통 ────────────────────────────────────────────────────────────────

/** 쉼표가 든 출처 숫자 문자열을 Decimal 로 바꾼다. 형식이 다르면 MoneyParseError. */
export function parseGroupedNumber(value: unknown): Dec {
  if (typeof value !== "string" || !GROUPED_NUMBER.test(value.trim())) {
    throw new MoneyParseError(`쉼표 숫자 형식이 아닙니다: ${JSON.stringify(value) ?? typeof value}`);
  }
  return parseDecimal(value.trim().replace(/,/g, ""));
}

/** 시각(ms)의 한국 날짜 YYYY-MM-DD. 한국은 일광절약시간이 없어 +9시간으로 계산한다. */
export function kstDate(epochMs: number): string {
  return new Date(epochMs + KST_OFFSET_MS).toISOString().slice(0, 10);
}

function isValidIsoDate(text: string): boolean {
  if (!ISO_DATE.test(text)) return false;
  const parsed = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text;
}

function assertCurrencyCode(currency: string) {
  if (!CURRENCY_CODE.test(currency) || currency === NAVER_FX_QUOTE_CURRENCY) {
    throw new FxError("unsupported_currency", `환율을 조회할 수 없는 통화 코드입니다: ${currency}`);
  }
}

async function fetchNaverJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      cache: "no-store",
    });
  } catch (error) {
    const name = (error as { name?: string })?.name;
    if (name === "TimeoutError" || timeout.aborted) throw new FxError("timeout", "환율 조회 시간이 초과되었습니다.");
    throw new FxError("network", "환율 조회 중 네트워크 오류가 났습니다.");
  }
  if (res.status === 409) throw new FxError("not_found", "출처에 이 통화의 환율이 없습니다.");
  if (!res.ok) throw new FxError("http_error", `환율 조회 실패 (HTTP ${res.status})`);
  try {
    return await res.json();
  } catch {
    throw new FxError("bad_format", "환율 응답이 JSON 이 아닙니다.");
  }
}

// ── 통화 목록 (currencies 표) ─────────────────────────────────────────

/** 환율을 조회할 통화 목록: currencies 표의 켜진 통화 중 대상 통화(KRW)를 뺀 것. */
export async function listFxCurrencies(): Promise<CurrencyInfo[]> {
  const rows = (await sql`
    SELECT code, minor_unit FROM currencies
    WHERE enabled = true AND code <> ${NAVER_FX_QUOTE_CURRENCY}
    ORDER BY code
  `) as { code: string; minor_unit: unknown }[];
  return rows.map((row) => ({ code: row.code, minorUnit: parseMinorUnit(row.minor_unit) }));
}

async function assertSupportedCurrency(currency: string) {
  assertCurrencyCode(currency);
  const rows = (await sql`
    SELECT 1 AS ok FROM currencies WHERE code = ${currency} AND enabled = true
  `) as unknown[];
  if (rows.length === 0) throw new FxError("unsupported_currency", `currencies 표에 없는(또는 꺼진) 통화입니다: ${currency}`);
}

// ── 고시 단위 ─────────────────────────────────────────────────────────

/**
 * 응답 이름에서 고시 단위를 읽는다. "일본 JPY 100" → 100. 표기가 없으면 null.
 * 이름이 "<통화> <숫자>" 로 끝날 때만 단위로 본다.
 */
export function quoteUnitFromNames(currency: string, names: unknown[]): number | null {
  const pattern = new RegExp(`(?:^|\\s)${currency}\\s+(\\d{1,7})\\s*$`);
  for (const name of names) {
    if (typeof name !== "string") continue;
    const match = name.trim().match(pattern);
    if (match) {
      const unit = Number(match[1]);
      if (Number.isSafeInteger(unit) && unit > 0) return unit;
    }
  }
  return null;
}

/**
 * 고시 단위를 정한다: 응답 표기 → 확인된 설정. 둘 다 없거나 서로 다르면 unit_unverified.
 */
export function resolveQuoteUnit(
  currency: string,
  names: unknown[],
  verifiedUnits: Readonly<Record<string, number>> = VERIFIED_QUOTE_UNITS
): number {
  const fromResponse = quoteUnitFromNames(currency, names);
  const configured = Object.prototype.hasOwnProperty.call(verifiedUnits, currency) ? verifiedUnits[currency] : null;
  if (fromResponse !== null && configured !== null && fromResponse !== configured) {
    throw new FxError("unit_unverified", `${currency} 고시 단위가 응답(${fromResponse})과 설정(${configured})에서 다릅니다.`);
  }
  const unit = fromResponse ?? configured;
  if (unit === null) {
    throw new FxError("unit_unverified", `${currency} 고시 단위를 응답에서 확인할 수 없습니다(단위 미확인).`);
  }
  return unit;
}

// ── 현재 환율 ─────────────────────────────────────────────────────────

/**
 * FX_<CCY>KRW 응답을 FxQuote 로 바꾼다(네트워크 없음). 형식이 다르면 FxError.
 */
export function parseNaverCurrentFx(
  data: unknown,
  currency: string,
  verifiedUnits: Readonly<Record<string, number>> = VERIFIED_QUOTE_UNITS
): FxQuote {
  const info = (data as { exchangeInfo?: Record<string, unknown> } | null)?.exchangeInfo;
  if (!info || typeof info !== "object") throw new FxError("bad_format", "exchangeInfo 가 없습니다.");

  const exchange = (info.stockExchangeType as { code?: unknown } | undefined)?.code;
  if (exchange !== NAVER_FX_EXCHANGE_CODE) {
    throw new FxError("bad_format", `고시 출처가 다릅니다: ${JSON.stringify(exchange)}`);
  }
  if (info.reutersCode !== `FX_${currency}${NAVER_FX_QUOTE_CURRENCY}`) {
    throw new FxError("bad_format", `요청과 다른 환율이 왔습니다: ${JSON.stringify(info.reutersCode)}`);
  }
  if (info.unit !== NAVER_FX_QUOTE_CURRENCY) {
    throw new FxError("bad_format", `대상 통화 표기가 다릅니다: ${JSON.stringify(info.unit)}`);
  }

  const localTradedAt = info.localTradedAt;
  const tradedMs = typeof localTradedAt === "string" ? Date.parse(localTradedAt) : NaN;
  // 시간대가 붙은 ISO 시각만 받는다(시간대 없는 값은 서버 시간대로 잘못 읽힐 수 있다).
  if (typeof localTradedAt !== "string" || !/(Z|[+-]\d{2}:\d{2})$/.test(localTradedAt) || Number.isNaN(tradedMs)) {
    throw new FxError("bad_format", `고시 시각 형식이 다릅니다: ${JSON.stringify(localTradedAt)}`);
  }

  let quoted: Dec;
  try {
    quoted = parseGroupedNumber(info.closePrice);
  } catch {
    throw new FxError("bad_format", `환율 값 형식이 다릅니다: ${JSON.stringify(info.closePrice)}`);
  }
  if (!quoted.greaterThan(0)) throw new FxError("bad_format", "환율 값이 0 이하입니다.");

  const unit = resolveQuoteUnit(currency, [info.fullName, info.name], verifiedUnits);
  return {
    baseCurrency: currency,
    quoteCurrency: NAVER_FX_QUOTE_CURRENCY,
    rate: toDecimalString(normalizeQuotedRate(quoted, unit), 8),
    quotedRate: toDecimalString(quoted),
    quotedUnit: unit,
    rateKind: NAVER_FX_RATE_KIND,
    source: NAVER_FX_SOURCE,
    rateDate: kstDate(tradedMs),
    quotedAt: localTradedAt,
  };
}

/** 네이버에서 현재 환율을 한 번 받는다(캐시·DB 없음). */
export async function fetchNaverCurrentFx(currency: string, signal?: AbortSignal): Promise<FxQuote> {
  assertCurrencyCode(currency);
  const data = await fetchNaverJson(
    `https://api.stock.naver.com/marketindex/exchange/FX_${currency}${NAVER_FX_QUOTE_CURRENCY}`,
    signal
  );
  return parseNaverCurrentFx(data, currency);
}

type CacheEntry = { quote: FxQuote; fxRateId: string; expiresAt: number };
const currentCache = new Map<string, CacheEntry>();

/** 테스트용: 서버 캐시를 비운다. */
export function clearFxCache() {
  currentCache.clear();
}

export type CurrentFxRate = FxQuote & {
  /** 저장된 fx_rates 행 id */
  fxRateId: string;
  /** 이번 호출이 캐시에서 왔는지 */
  cached: boolean;
};

type Clock = { now?: () => number };

/**
 * 현재 환율(캐시 FX_CACHE_TTL_MS). 캐시에 없으면 네이버에서 받아 fx_rates 에 저장하고 캐시한다.
 * 실패(조회·파싱·저장)는 캐시하지 않고 FxError(또는 DB 오류)를 던진다.
 */
export async function getCurrentFxRate(currency: string, options: Clock & { signal?: AbortSignal } = {}): Promise<CurrentFxRate> {
  const now = options.now ?? Date.now;
  const hit = currentCache.get(currency);
  if (hit && hit.expiresAt > now()) return { ...hit.quote, fxRateId: hit.fxRateId, cached: true };

  await assertSupportedCurrency(currency);
  const quote = await fetchNaverCurrentFx(currency, options.signal);
  const fxRateId = await saveFxQuote(quote);
  currentCache.set(currency, { quote, fxRateId, expiresAt: now() + FX_CACHE_TTL_MS });
  return { ...quote, fxRateId, cached: false };
}

// ── fx_rates 저장·조회 ────────────────────────────────────────────────

/**
 * 고시 하나를 fx_rates 에 저장하고 id 를 돌려준다. 같은 출처·기준·날짜·고시 시각이 이미 있으면 그 행 id.
 * rate 는 quoted_rate / quoted_unit 을 8자리로 반올림한 값이라 fx_rates_normalized CHECK 를 통과한다.
 */
export async function saveFxQuote(quote: FxQuote): Promise<string> {
  const inserted = (await sql`
    INSERT INTO fx_rates (base_currency, quote_currency, rate, quoted_rate, quoted_unit, rate_kind, source, rate_date, quoted_at)
    VALUES (${quote.baseCurrency}, ${quote.quoteCurrency}, ${quote.rate}, ${quote.quotedRate}, ${quote.quotedUnit},
            ${quote.rateKind}, ${quote.source}, ${quote.rateDate}, ${quote.quotedAt})
    ON CONFLICT (base_currency, quote_currency, source, rate_kind, rate_date, COALESCE(quoted_at, '-infinity'::timestamptz))
    DO NOTHING
    RETURNING id
  `) as { id: string }[];
  if (inserted[0]) return String(inserted[0].id);

  const existing = (await sql`
    SELECT id FROM fx_rates
    WHERE base_currency = ${quote.baseCurrency} AND quote_currency = ${quote.quoteCurrency}
      AND source = ${quote.source} AND rate_kind = ${quote.rateKind} AND rate_date = ${quote.rateDate}
      AND COALESCE(quoted_at, '-infinity'::timestamptz) = COALESCE(${quote.quotedAt}::timestamptz, '-infinity'::timestamptz)
    LIMIT 1
  `) as { id: string }[];
  if (!existing[0]) throw new Error("fx_rates 저장 후 행을 찾지 못했습니다.");
  return String(existing[0].id);
}

type StoredRow = {
  id: string;
  rate: string;
  quoted_rate: string | null;
  quoted_unit: number | string;
  rate_date: string;
  quoted_at: string | null;
};

/** 이 출처·기준으로 저장된 가장 최근 환율. 없으면 null. */
export async function getLatestStoredFxRate(currency: string): Promise<(FxQuote & { fxRateId: string }) | null> {
  const rows = (await sql`
    SELECT id, rate::text AS rate, quoted_rate::text AS quoted_rate, quoted_unit,
           to_char(rate_date, 'YYYY-MM-DD') AS rate_date,
           to_char(quoted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS quoted_at
    FROM fx_rates
    WHERE base_currency = ${currency} AND quote_currency = ${NAVER_FX_QUOTE_CURRENCY}
      AND source = ${NAVER_FX_SOURCE} AND rate_kind = ${NAVER_FX_RATE_KIND}
    ORDER BY rate_date DESC, quoted_at DESC NULLS LAST, fetched_at DESC
    LIMIT 1
  `) as StoredRow[];
  const row = rows[0];
  if (!row) return null;
  return {
    fxRateId: String(row.id),
    baseCurrency: currency,
    quoteCurrency: NAVER_FX_QUOTE_CURRENCY,
    rate: toDecimalString(row.rate, 8),
    quotedRate: row.quoted_rate === null ? toDecimalString(row.rate) : toDecimalString(row.quoted_rate),
    quotedUnit: Number(row.quoted_unit),
    rateKind: NAVER_FX_RATE_KIND,
    source: NAVER_FX_SOURCE,
    rateDate: row.rate_date,
    quotedAt: row.quoted_at,
  };
}

// ── 실패 처리 정책 ────────────────────────────────────────────────────

export type FxRateResult =
  | {
      status: "fresh";
      quote: FxQuote & { fxRateId: string };
      /** 기준 시각: 고시 시각(없으면 고시일) */
      asOf: string;
      isStale: boolean;
    }
  | {
      /** 최신 조회 실패 — fx_rates 에 저장된 마지막 값 */
      status: "stored";
      quote: FxQuote & { fxRateId: string };
      asOf: string;
      isStale: boolean;
      error: FxErrorCode | "unknown";
    }
  | {
      /** 환율 없음 — 최신 조회 실패, 저장된 값도 없음 */
      status: "unavailable";
      error: FxErrorCode | "unknown";
    };

/** 기준 시각에서 FX_STALE_AFTER_HOURS 가 지났는지. 날짜만 있으면 그날 0시(KST)를 기준으로 본다. */
export function isFxStale(quote: Pick<FxQuote, "quotedAt" | "rateDate">, nowMs: number): boolean {
  const basisMs = quote.quotedAt ? Date.parse(quote.quotedAt) : Date.parse(`${quote.rateDate}T00:00:00+09:00`);
  if (Number.isNaN(basisMs)) return true;
  return nowMs - basisMs > FX_STALE_AFTER_HOURS * 60 * 60 * 1000;
}

function errorCode(error: unknown): FxErrorCode | "unknown" {
  return error instanceof FxError ? error.code : "unknown";
}

/**
 * 평가용 현재 환율. 최신 조회가 실패하면 fx_rates 의 마지막 값을 기준 시각과 함께(오래됨 표시) 돌려주고,
 * 저장된 값도 없으면 '환율 없음'. currencies 표에 없는 통화는 저장된 값을 보지 않고 '환율 없음'.
 */
export async function getFxRateWithFallback(currency: string, options: Clock & { signal?: AbortSignal } = {}): Promise<FxRateResult> {
  const now = options.now ?? Date.now;
  try {
    const current = await getCurrentFxRate(currency, options);
    const quote: FxQuote & { fxRateId: string } = {
      baseCurrency: current.baseCurrency,
      quoteCurrency: current.quoteCurrency,
      rate: current.rate,
      quotedRate: current.quotedRate,
      quotedUnit: current.quotedUnit,
      rateKind: current.rateKind,
      source: current.source,
      rateDate: current.rateDate,
      quotedAt: current.quotedAt,
      fxRateId: current.fxRateId,
    };
    return { status: "fresh", quote, asOf: quote.quotedAt ?? quote.rateDate, isStale: isFxStale(quote, now()) };
  } catch (error) {
    const code = errorCode(error);
    if (code === "unsupported_currency") return { status: "unavailable", error: code };
    let stored: (FxQuote & { fxRateId: string }) | null = null;
    try {
      stored = await getLatestStoredFxRate(currency);
    } catch {
      stored = null;
    }
    if (!stored) return { status: "unavailable", error: code };
    return { status: "stored", quote: stored, asOf: stored.quotedAt ?? stored.rateDate, isStale: isFxStale(stored, now()), error: code };
  }
}

// ── 과거 일자 고시 (불러오기용, 자동 저장하지 않음) ─────────────────────

export type FxHistoryRow = { date: string; closePrice: Dec };

/** /prices 응답 한 페이지를 날짜 내림차순 행으로 바꾼다. 형식이 다르면 FxError. */
export function parseNaverFxHistoryPage(data: unknown): FxHistoryRow[] {
  if (!Array.isArray(data)) throw new FxError("bad_format", "일별 고시 응답이 배열이 아닙니다.");
  const rows = data.map((item) => {
    const date = (item as { localTradedAt?: unknown } | null)?.localTradedAt;
    if (typeof date !== "string" || !isValidIsoDate(date)) {
      throw new FxError("bad_format", `일별 고시 날짜 형식이 다릅니다: ${JSON.stringify(date)}`);
    }
    let closePrice: Dec;
    try {
      closePrice = parseGroupedNumber((item as { closePrice?: unknown }).closePrice);
    } catch {
      throw new FxError("bad_format", `일별 고시 값 형식이 다릅니다: ${date}`);
    }
    if (!closePrice.greaterThan(0)) throw new FxError("bad_format", `일별 고시 값이 0 이하입니다: ${date}`);
    return { date, closePrice };
  });
  for (let i = 1; i < rows.length; i++) {
    if (!(rows[i - 1].date > rows[i].date)) throw new FxError("bad_format", "일별 고시가 날짜 내림차순이 아닙니다.");
  }
  return rows;
}

/** from(제외) 다음날부터 to(포함)까지 평일 수. 일별 고시 목록에서 대략적인 위치를 셀 때 쓴다. */
export function countWeekdaysAfter(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  let count = 0;
  for (let t = start + 86400000; t <= end; t += 86400000) {
    const day = new Date(t).getUTCDay();
    if (day !== 0 && day !== 6) count++;
  }
  return count;
}

export type FxOnDateResult =
  | {
      status: "found";
      quote: FxQuote & {
        /**
         * 목록의 가장 최신 행은 다음 고시일 행이 생길 때까지 값이 바뀐다 — 확정값이 아니다.
         * (2026-12-05 00:46 KST 고시가 12-04 행의 값으로 들어가는 것을 확인 — 한국 날짜와 행 날짜가 다를 수 있다)
         */
        provisional: boolean;
      };
    }
  | {
      /** 그날 고시 없음(주말·휴일, 또는 출처 이력 범위 밖). 가까운 날로 채우지 않는다. */
      status: "no_quote";
      date: string;
    };

/**
 * 특정 날짜의 하나은행 고시를 네이버 일별 목록에서 찾는다(입력 화면 '불러오기'용 — fx_rates 에 저장하지 않는다).
 * 네이버는 날짜 지정이 안 되고 최신부터 페이지로만 준다. 평일 수로 페이지를 어림해 들어가고
 * 앞뒤로 옮기며(빈 페이지를 만나면 반으로 나눠) 찾되, 요청은 FX_HISTORY_MAX_PAGES 번까지만 한다.
 * 그날 행이 없으면 no_quote. 조회 실패·형식 오류·상한 초과는 FxError.
 */
export async function findNaverFxRateOnDate(
  currency: string,
  date: string,
  options: Clock & { signal?: AbortSignal } = {}
): Promise<FxOnDateResult> {
  const now = options.now ?? Date.now;
  if (!isValidIsoDate(date)) throw new FxError("invalid_date", `날짜 형식이 아닙니다: ${date}`);
  const today = kstDate(now());
  if (date > today) throw new FxError("invalid_date", `미래 날짜입니다: ${date}`);

  await assertSupportedCurrency(currency);
  // 일별 목록에는 단위가 없으므로 현재 환율 응답에서 확인한 단위를 쓴다(캐시되어 있으면 재사용).
  const current = await getCurrentFxRate(currency, options);
  const unit = current.quotedUnit;

  // 찾는 날짜가 있을 수 있는 페이지 범위 [lo, hi). 빈 페이지·더 최신 페이지를 만나면 hi 를, 더 과거면 lo 를 좁힌다.
  let lo = 1;
  let hi = Number.POSITIVE_INFINITY;
  let page = Math.floor(countWeekdaysAfter(date, today) / FX_HISTORY_PAGE_SIZE) + 1;
  for (let requests = 0; requests < FX_HISTORY_MAX_PAGES; requests++) {
    const rows = parseNaverFxHistoryPage(
      await fetchNaverJson(
        `https://api.stock.naver.com/marketindex/exchange/FX_${currency}${NAVER_FX_QUOTE_CURRENCY}/prices?page=${page}&pageSize=${FX_HISTORY_PAGE_SIZE}`,
        options.signal
      )
    );

    let next: number;
    if (rows.length === 0) {
      // 이력 끝을 지났다 — 그 사이를 반으로 나눠 앞쪽을 본다. 1쪽이 비면 고시 자체가 없다.
      hi = Math.min(hi, page);
      next = Math.floor((lo + hi) / 2);
    } else if (date > rows[0].date) {
      // 이 쪽보다 최신 — 휴일만큼 어림이 빗나간 경우가 보통이라 바로 앞 쪽을 본다.
      hi = Math.min(hi, page);
      next = page - 1;
    } else if (date < rows[rows.length - 1].date) {
      if (rows.length < FX_HISTORY_PAGE_SIZE) return { status: "no_quote", date }; // 이력 시작보다 앞
      lo = Math.max(lo, page + 1);
      next = page + 1;
    } else {
      const row = rows.find((r) => r.date === date);
      if (!row) return { status: "no_quote", date };
      return {
        status: "found",
        quote: {
          baseCurrency: currency,
          quoteCurrency: NAVER_FX_QUOTE_CURRENCY,
          rate: toDecimalString(normalizeQuotedRate(row.closePrice, unit), 8),
          quotedRate: toDecimalString(row.closePrice),
          quotedUnit: unit,
          rateKind: NAVER_FX_RATE_KIND,
          source: NAVER_FX_SOURCE,
          rateDate: row.date,
          quotedAt: null,
          provisional: page === 1 && row === rows[0],
        },
      };
    }
    // 남은 범위가 없으면(두 페이지 사이의 빈 날, 최신 고시보다 뒤, 1쪽부터 빈 이력) 그날 고시 없음.
    if (lo >= hi) return { status: "no_quote", date };
    page = next;
  }
  throw new FxError("page_limit", `${FX_HISTORY_MAX_PAGES}쪽 안에서 ${date} 고시 위치를 찾지 못했습니다.`);
}
