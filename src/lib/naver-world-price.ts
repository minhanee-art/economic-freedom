// 네이버 해외 종목 시세 묶음 조회 (서버 전용) — 국내용 naver-price.ts 와 따로 둔다(국내 함수 동작은 그대로).
//
// 출처: https://polling.finance.naver.com/api/realtime/worldstock/stock/<reutersCode,...> (비공식, 키 없음)
//   - 키는 reutersCode(AAPL.O, SCHD.K). 쉼표로 여러 종목을 한 번에 받는다.
//   - 없는 코드는 오류 상태가 아니라 200 + 해당 종목이 datas 에서 빠지는 형태로 온다 → 빈 datas·빠진 종목은 실패.
//   - 가격은 closePriceRaw(쉼표 없는 Decimal 문자열)를 그대로 돌려준다. number 로 바꾸지 않는다.
//   - 통화는 응답의 currencyType.code 를 그대로 쓴다(코드에 USD 를 박지 않는다).
// 이 값을 기존 /api/prices 의 prices(숫자, 원화로 저장됨)에 넣지 않는다.
import { isOffsetIsoDateTime } from "@/lib/iso-datetime";
import { parseDecimal } from "@/lib/money";

/** instruments.quote_code CHECK 와 같은 형식만 요청한다(URL 에 그대로 들어가므로). */
const QUOTE_CODE = /^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$/;
const CURRENCY_CODE = /^[A-Z]{3}$/;
/** 한 요청에 묶는 종목 수. 출처의 최대 묶음 수는 확인하지 못해(조사 보고서 §2) 보수적으로 둔다. */
export const WORLD_QUOTE_BATCH_SIZE = 20;
const FETCH_TIMEOUT_MS = 5000;

export type WorldQuote = {
  reutersCode: string;
  /** closePriceRaw 원문(Decimal 문자열) */
  price: string;
  /** currencyType.code 원문 */
  currency: string;
  /** marketStatus 원문(OPEN, CLOSE 등). 장중 판단에 이것만 쓰지 말 것(국내는 시간외에도 OPEN) */
  marketStatus: string;
  /** localTradedAt 원문(현지 시간대 ISO) */
  localTradedAt: string;
};

export type WorldQuoteErrorCode = "invalid_code" | "not_found" | "bad_format" | "http_error" | "timeout" | "network";

export type WorldQuoteResult = {
  quotes: Record<string, WorldQuote>;
  errors: Record<string, WorldQuoteErrorCode>;
};

/** polling 응답의 종목 하나를 WorldQuote 로 바꾼다. 형식이 다르면 null. */
export function parseWorldQuoteItem(item: unknown): WorldQuote | null {
  if (!item || typeof item !== "object") return null;
  const data = item as Record<string, unknown>;
  const reutersCode = data.reutersCode;
  const raw = data.closePriceRaw;
  const currency = (data.currencyType as { code?: unknown } | undefined)?.code;
  const marketStatus = data.marketStatus;
  const localTradedAt = data.localTradedAt;
  if (typeof reutersCode !== "string" || typeof raw !== "string") return null;
  if (typeof currency !== "string" || !CURRENCY_CODE.test(currency)) return null;
  if (typeof marketStatus !== "string" || !marketStatus) return null;
  // 명시적 시간대 오프셋이 붙은 실제 날짜·시각만 받는다(오프셋 없는 값은 서버 시간대로 잘못 읽힌다).
  if (!isOffsetIsoDateTime(localTradedAt)) return null;
  try {
    const price = parseDecimal(raw);
    if (!price.greaterThan(0)) return null;
  } catch {
    // 쉼표·지수 표기 등 NUMERIC 형식이 아니면 형식 변경으로 본다
    return null;
  }
  // 원문 그대로(공백만 제거) 돌려준다.
  return { reutersCode, price: raw.trim(), currency, marketStatus, localTradedAt };
}

async function fetchBatch(codes: string[], signal?: AbortSignal): Promise<WorldQuoteResult> {
  const quotes: Record<string, WorldQuote> = {};
  const errors: Record<string, WorldQuoteErrorCode> = {};
  const failAll = (code: WorldQuoteErrorCode) => {
    for (const c of codes) errors[c] = code;
    return { quotes, errors };
  };

  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`https://polling.finance.naver.com/api/realtime/worldstock/stock/${codes.join(",")}`, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      cache: "no-store",
    });
  } catch (error) {
    const name = (error as { name?: string })?.name;
    return failAll(name === "TimeoutError" || timeout.aborted ? "timeout" : "network");
  }
  if (!res.ok) return failAll("http_error");
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return failAll("bad_format");
  }
  const datas = (data as { datas?: unknown } | null)?.datas;
  if (!Array.isArray(datas)) return failAll("bad_format");

  const byCode = new Map<string, unknown>();
  for (const item of datas) {
    const code = (item as { reutersCode?: unknown } | null)?.reutersCode;
    if (typeof code === "string") byCode.set(code, item);
  }
  for (const code of codes) {
    if (!byCode.has(code)) {
      errors[code] = "not_found"; // 빈 datas 포함 — 응답에서 빠진 종목은 실패
      continue;
    }
    const quote = parseWorldQuoteItem(byCode.get(code));
    if (quote) quotes[code] = quote;
    else errors[code] = "bad_format";
  }
  return { quotes, errors };
}

/**
 * 해외 종목 시세를 묶어서 조회한다. codes 는 네이버 reutersCode(예: AAPL.O, SCHD.K).
 * 종목마다 성공(quotes) 또는 실패 이유(errors) 중 하나에 들어간다. 던지지 않는다.
 */
export async function fetchNaverWorldQuotes(codes: string[], signal?: AbortSignal): Promise<WorldQuoteResult> {
  const quotes: Record<string, WorldQuote> = {};
  const errors: Record<string, WorldQuoteErrorCode> = {};
  const valid: string[] = [];
  for (const code of new Set(codes)) {
    if (typeof code === "string" && QUOTE_CODE.test(code)) valid.push(code);
    else errors[String(code)] = "invalid_code";
  }

  const batches: string[][] = [];
  for (let i = 0; i < valid.length; i += WORLD_QUOTE_BATCH_SIZE) batches.push(valid.slice(i, i + WORLD_QUOTE_BATCH_SIZE));
  const results = await Promise.all(batches.map((batch) => fetchBatch(batch, signal)));
  for (const result of results) {
    Object.assign(quotes, result.quotes);
    Object.assign(errors, result.errors);
  }
  return { quotes, errors };
}
