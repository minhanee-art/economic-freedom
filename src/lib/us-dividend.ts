// 미국 종목(주식·ETF) 배당 '제안값' 조회 (서버 전용).
//
// 출처 순서: Nasdaq(api.nasdaq.com, 비공식·키 없음) → 행이 없거나 실패하면 Yahoo chart(events=div).
//   - Nasdaq 은 나스닥 상장 종목만 이력을 준다. NYSE 등은 HTTP 200 + rows:null 로 온다(→ Yahoo 로 넘어간다).
//   - Yahoo 는 배당락일·금액·통화만 주고 지급일이 없다 → payDate 는 null 로 둔다. 배당락일을 지급일로 쓰지 않는다.
//   - 둘 다 실패하면 빈 목록. 오류로 돌려주지 않고 서버 로그만 남긴다.
// 이 값은 입력 칸을 미리 채우는 '제안'일 뿐 저장하지 않는다. 세전·세후 구분은 어느 출처에도 없어 세전으로 본다.
// 외부로 보내는 것은 심볼뿐이다(사용자·계좌·수량 정보는 보내지 않는다).
import { multiply, parseDecimal, roundToMinorUnit, toDecimalString, MAX_MINOR_UNIT } from "@/lib/money";

export type UsDividendSource = "nasdaq" | "yahoo";

export type UsDividendSuggestion = {
  source: UsDividendSource;
  /** 원본 통화(ISO 4217) */
  currency: string;
  /** 주당 금액(Decimal 문자열, 원본 통화) */
  perShareAmount: string;
  /** 배당락일 YYYY-MM-DD */
  exDate: string;
  /** 지급일 YYYY-MM-DD. 출처에 없으면 null(Yahoo) */
  payDate: string | null;
  /** 출처 금액의 세전·세후 구분: 출처에 없어 세전으로 본다 */
  basis: "gross";
};

/** 표시 티커(holdings.code). 영문 대문자로 시작, 영문·숫자·점·하이픈, 최대 10자(BRK.B, BF-B). URL 에 들어가므로 이 형식만 받는다. */
const US_SYMBOL = /^[A-Z][A-Z0-9]{0,5}([.-][A-Z0-9]{1,3})?$/;

/** 앞뒤 공백을 지우고 대문자로 바꾼 뒤 형식을 검사한다. 틀리면 null. */
export function normalizeUsSymbol(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const symbol = value.trim().toUpperCase();
  return US_SYMBOL.test(symbol) ? symbol : null;
}

/** 한 응답에 담는 최근 배당 수 — 월 배당 종목 1년치 */
export const MAX_SUGGESTIONS = 12;
/** 출처당 제한 시간 */
export const SOURCE_TIMEOUT_MS = 3000;
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const CURRENCY_CODE = /^[A-Z]{3}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(iso: string): boolean {
  if (!ISO_DATE.test(iso)) return false;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

/** Nasdaq 날짜 "MM/DD/YYYY" → "YYYY-MM-DD". "N/A"·빈 값·없는 날짜는 null. */
export function parseNasdaqDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[1]}-${m[2]}`;
  return isRealDate(iso) ? iso : null;
}

/** Nasdaq 금액 "$0.27" → "0.27". 쉼표·음수·0·다른 기호·빈 값은 null(고쳐 읽지 않는다). */
export function parseNasdaqAmount(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^\$?(\d+(\.\d+)?)$/.exec(value.trim());
  if (!m) return null;
  const dec = parseDecimal(m[1]);
  return dec.greaterThan(0) ? toDecimalString(dec) : null;
}

type NasdaqRow = Record<string, unknown>;

/** Nasdaq 배당 응답 → 제안 목록. 형식이 다르거나 행이 없으면 빈 목록. 깨진 행은 그 행만 버린다. */
export function parseNasdaqDividends(body: unknown): UsDividendSuggestion[] {
  const rows = (body as { data?: { dividends?: { rows?: unknown } } } | null)?.data?.dividends?.rows;
  if (!Array.isArray(rows)) return [];
  const out: UsDividendSuggestion[] = [];
  for (const raw of rows as NasdaqRow[]) {
    if (!raw || typeof raw !== "object") continue;
    // 현금 배당만(주식 배당·분할 등은 금액 뜻이 다르다). type 이 없으면 현금으로 본다.
    if (typeof raw.type === "string" && raw.type.trim() && !/cash/i.test(raw.type)) continue;
    const exDate = parseNasdaqDate(raw.exOrEffDate);
    const perShareAmount = parseNasdaqAmount(raw.amount);
    if (!exDate || !perShareAmount) continue;
    const currency = typeof raw.currency === "string" ? raw.currency.trim().toUpperCase() : "";
    if (!CURRENCY_CODE.test(currency)) continue;
    out.push({ source: "nasdaq", currency, perShareAmount, exDate, payDate: parseNasdaqDate(raw.paymentDate), basis: "gross" });
  }
  return out;
}

/** Yahoo chart(events=div) 응답 → 제안 목록. 통화가 없으면 금액 뜻을 몰라 빈 목록. */
export function parseYahooDividends(body: unknown): UsDividendSuggestion[] {
  const result = (body as { chart?: { result?: unknown } } | null)?.chart?.result;
  const first = Array.isArray(result) ? (result[0] as Record<string, unknown> | undefined) : undefined;
  if (!first || typeof first !== "object") return [];
  const currencyRaw = (first.meta as { currency?: unknown } | undefined)?.currency;
  const currency = typeof currencyRaw === "string" ? currencyRaw.trim().toUpperCase() : "";
  if (!CURRENCY_CODE.test(currency)) return [];
  const dividends = (first.events as { dividends?: unknown } | undefined)?.dividends;
  if (!dividends || typeof dividends !== "object") return [];
  const out: UsDividendSuggestion[] = [];
  for (const item of Object.values(dividends as Record<string, unknown>)) {
    const { amount, date } = (item ?? {}) as { amount?: unknown; date?: unknown };
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) continue;
    if (typeof date !== "number" || !Number.isFinite(date)) continue;
    // 시각(미국 장 시작, UTC 13~14시)의 UTC 날짜가 배당락일이다
    const exDate = new Date(date * 1000).toISOString().slice(0, 10);
    if (!isRealDate(exDate)) continue;
    let perShareAmount: string;
    try {
      perShareAmount = toDecimalString(parseDecimal(amount));
    } catch {
      continue;
    }
    out.push({ source: "yahoo", currency, perShareAmount, exDate, payDate: null, basis: "gross" });
  }
  return out;
}

const US_EASTERN_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

/** 미국 동부(America/New_York) 기준 오늘 YYYY-MM-DD. 지급일·배당락일은 미국 날짜라 이 날짜와 비교한다. */
export function usEasternToday(now = new Date()): string {
  return US_EASTERN_DATE.format(now);
}

/**
 * 이미 받은 배당만 남기고 최근 순으로 자른다. today 는 미국 동부 날짜(usEasternToday).
 * 지급일이 있으면 지급일, 없으면(Yahoo) 배당락일이 오늘 이후인 것은 아직 받은 배당이 아니라 뺀다.
 * (Yahoo 행은 배당락일이 지났어도 아직 지급 전일 수 있다 — 화면이 그 점을 알린다.)
 * 출처·배당락일·지급일·금액이 모두 같은 행만 중복으로 본다 — 같은 배당락일의 정규·추가 배당(금액이 다름)은 둘 다 둔다.
 */
export function selectRecent(rows: UsDividendSuggestion[], today: string, limit = MAX_SUGGESTIONS): UsDividendSuggestion[] {
  const seen = new Set<string>();
  return rows
    .filter((r) => (r.payDate ?? r.exDate) <= today)
    .sort((a, b) => (a.exDate < b.exDate ? 1 : a.exDate > b.exDate ? -1 : 0))
    .filter((r) => {
      const key = [r.source, r.exDate, r.payDate ?? "", r.perShareAmount, r.currency].join("|");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}

async function getJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS), cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchNasdaq(symbol: string): Promise<UsDividendSuggestion[]> {
  const body = await getJson(`https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/dividends?assetclass=stocks`, {
    "User-Agent": BROWSER_UA,
    Accept: "application/json, text/plain, */*",
  });
  return parseNasdaqDividends(body);
}

export async function fetchYahoo(symbol: string): Promise<UsDividendSuggestion[]> {
  // Yahoo 는 클래스 구분을 하이픈으로 쓴다(BRK.B → BRK-B)
  const ySymbol = symbol.replace(".", "-");
  const body = await getJson(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ySymbol)}?interval=1d&range=2y&events=div`,
    { "User-Agent": BROWSER_UA }
  );
  return parseYahooDividends(body);
}

export type UsDividendLookup = { source: UsDividendSource | null; suggestions: UsDividendSuggestion[] };

/** Nasdaq → Yahoo 순서로 조회한다. 어떤 실패도 던지지 않는다(로그만 남기고 다음 출처·빈 목록). */
export async function lookupUsDividends(symbol: string, today: string): Promise<UsDividendLookup> {
  const sources: [UsDividendSource, (s: string) => Promise<UsDividendSuggestion[]>][] = [
    ["nasdaq", fetchNasdaq],
    ["yahoo", fetchYahoo],
  ];
  for (const [name, fetcher] of sources) {
    try {
      const rows = selectRecent(await fetcher(symbol), today);
      if (rows.length > 0) return { source: name, suggestions: rows };
    } catch (err) {
      console.error(`[market/us-dividend] ${name} 조회 실패 (${symbol})`, err);
    }
  }
  return { source: null, suggestions: [] };
}

// ── 짧은 캐시: 같은 심볼을 여러 사용자가·여러 번 눌러도 외부 호출은 한 번 ──
const HIT_TTL_MS = 10 * 60 * 1000;
/** 빈 결과(두 출처 모두 실패·없음)는 짧게 둔다 — 장애가 풀리면 곧 다시 시도한다 */
const MISS_TTL_MS = 2 * 60 * 1000;
const CACHE_MAX = 200;
/** expiresAt: 결과가 나오면 정해진다(진행 중이면 undefined — 그동안의 요청은 이 Promise 를 함께 기다린다) */
type Entry = { at: number; value: Promise<UsDividendLookup>; expiresAt?: number };
const cache = new Map<string, Entry>();

export function clearUsDividendCache(): void {
  cache.clear();
}

/**
 * 캐시를 거쳐 조회한다. 진행 중인 같은 심볼 요청은 하나를 함께 기다린다.
 * 만료 판단과 새 항목 등록은 await 없이 한 번에 한다 — 만료 뒤 동시에 온 요청도 새 조회 하나를 함께 기다린다.
 */
export function getUsDividends(symbol: string, today: string, now = Date.now()): Promise<UsDividendLookup> {
  const key = `${symbol}|${today}`;
  const hit = cache.get(key);
  if (hit && (hit.expiresAt === undefined || now < hit.expiresAt)) return hit.value;
  const entry: Entry = { at: now, value: lookupUsDividends(symbol, today) };
  entry.value.then((v) => {
    entry.expiresAt = entry.at + (v.suggestions.length > 0 ? HIT_TTL_MS : MISS_TTL_MS);
  });
  cache.delete(key);
  cache.set(key, entry);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return entry.value;
}

/** 수량 문자열: 양수, 소수 8자리까지(외화 보유 수량 NUMERIC(24,8)) */
const QUANTITY_TEXT = /^\d{1,16}(\.\d{1,8})?$/;

export function parseQuantity(value: string | null): string | null | "invalid" {
  if (value === null || value.trim() === "") return null;
  const text = value.trim();
  if (!QUANTITY_TEXT.test(text)) return "invalid";
  return parseDecimal(text).greaterThan(0) ? text : "invalid";
}

export function parseMinorUnitParam(value: string | null): number | "invalid" {
  if (value === null || value === "") return 2;
  if (!/^\d$/.test(value)) return "invalid";
  const n = Number(value);
  return n <= MAX_MINOR_UNIT ? n : "invalid";
}

/** 주당 금액 × 보유 수량 → 통화 자릿수로 한 번만 반올림(decimal 계산, 부동소수 곱 없음) */
export function grossTotal(perShareAmount: string, quantity: string, minorUnit: number): string {
  return toDecimalString(roundToMinorUnit(multiply(perShareAmount, quantity), minorUnit), minorUnit);
}
