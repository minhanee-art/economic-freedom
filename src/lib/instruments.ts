// 해외 종목 확인·등록(서버 전용) — instruments(공유 종목 마스터)에는 서버가 출처에서 확인한 종목만 넣는다.
//
// 흐름: 검색(ac.stock.naver.com, nationCode 로 거른 결과)에서 사용자가 고른 reutersCode 를 받아,
//   1) https://api.stock.naver.com/stock/<reutersCode>/basic 로 다시 조회해 존재·나라·종목 구분(stockEndType)·통화
//      (currencyType.code)·표시 티커(symbolCode)·거래소(stockExchangeName)를 확인하고,
//   2) 시세 응답(src/lib/naver-world-price.ts — polling)의 통화와 basic 의 통화가 같은지 한 번 더 본 뒤,
//   3) currencies 표에 있고 켜진 통화일 때만 instruments 에 넣는다(같은 출처·조회 코드면 이름 등만 갱신).
// 사용자는 quote_code·통화를 정하지 못한다. 저장하는 quote_code 는 basic 응답의 reutersCode, 통화는 응답의 통화다.
//
// 표시 티커: basic.symbolCode 를 쓴다. 네이버는 클래스 주식을 "BRK B" 처럼 공백으로 적으므로 공백을 점으로 바꾼다
// ("BRK B" → "BRK.B" — 미국 시장의 일반 표기). 그 밖의 글자는 바꾸지 않고, instruments.ticker CHECK 를 벗어나면 거절한다.
import { sql } from "@/lib/db";
import { fetchNaverWorldQuotes, type WorldQuote } from "@/lib/naver-world-price";

/** instruments.quote_source 값 */
export const NAVER_QUOTE_SOURCE = "naver";

/**
 * 해외 종목으로 받는 나라(네이버 nationCode / nationType). 검색과 등록이 같은 목록을 쓴다.
 * 나라를 늘릴 때는 이 목록과 currencies 표(통화 행)만 바꾸면 된다.
 */
export const FOREIGN_NATION_CODES: readonly string[] = Object.freeze(["USA"]);

/** 받는 종목 구분(basic.stockEndType) */
export const FOREIGN_ASSET_TYPES: readonly string[] = Object.freeze(["stock", "etf"]);

/** instruments.quote_code CHECK 와 같다 */
export const QUOTE_CODE_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$/;
/** instruments.ticker CHECK 와 같다 — 표시 티커(holdings.code 에도 이 값이 들어간다) */
export const TICKER_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.-]{0,15}$/;
const CURRENCY_CODE = /^[A-Z]{3}$/;
const FETCH_TIMEOUT_MS = 5000;

/** 네이버 표기(공백 구분 클래스)를 표시 티커로. CHECK 를 벗어나면 null. */
export function toDisplayTicker(symbol: unknown): string | null {
  if (typeof symbol !== "string") return null;
  const ticker = symbol.trim().replace(/\s+/g, ".");
  return TICKER_PATTERN.test(ticker) ? ticker : null;
}

export type VerifiedInstrument = {
  ticker: string;
  quoteSource: string;
  quoteCode: string;
  market: string;
  nationCode: string;
  currency: string;
  name: string;
  assetType: string;
};

export type InstrumentErrorCode =
  | "invalid_code"
  | "not_found"
  | "unsupported_nation"
  | "unsupported_type"
  | "unsupported_currency"
  | "currency_mismatch"
  | "bad_format"
  | "upstream";

export class InstrumentError extends Error {
  constructor(public code: InstrumentErrorCode, message: string) {
    super(message);
    this.name = "InstrumentError";
  }
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * basic 응답을 확인한다. 형식이 다르거나 받지 않는 나라·구분이면 InstrumentError.
 * requested: 요청한 reutersCode — 응답의 reutersCode 가 다르면(다른 종목으로 바뀜) 거절한다.
 */
export function parseNaverInstrumentBasic(data: unknown, requested: string): VerifiedInstrument {
  if (!data || typeof data !== "object") throw new InstrumentError("bad_format", "종목 정보 응답 형식이 바뀌었습니다.");
  const d = data as Record<string, unknown>;
  const quoteCode = text(d.reutersCode);
  if (!quoteCode || !QUOTE_CODE_PATTERN.test(quoteCode)) throw new InstrumentError("bad_format", "종목 조회 코드가 응답에 없습니다.");
  if (quoteCode !== requested) throw new InstrumentError("not_found", "요청한 종목과 다른 종목이 응답되었습니다.");

  const exchange = d.stockExchangeType as Record<string, unknown> | undefined;
  const nation = text(d.nationType) ?? text(exchange?.nationCode);
  if (!nation || !FOREIGN_NATION_CODES.includes(nation)) {
    throw new InstrumentError("unsupported_nation", "아직 지원하지 않는 나라의 종목입니다.");
  }
  const assetType = text(d.stockEndType);
  if (!assetType || !FOREIGN_ASSET_TYPES.includes(assetType)) {
    throw new InstrumentError("unsupported_type", "주식·ETF 가 아닌 종목은 등록할 수 없습니다.");
  }
  const currency = text((d.currencyType as Record<string, unknown> | undefined)?.code);
  if (!currency || !CURRENCY_CODE.test(currency)) throw new InstrumentError("bad_format", "종목 통화가 응답에 없습니다.");
  const ticker = toDisplayTicker(d.symbolCode);
  if (!ticker) throw new InstrumentError("bad_format", "종목 티커가 응답에 없습니다.");
  const name = text(d.stockName) ?? text(d.stockNameEng);
  if (!name || name.length > 200) throw new InstrumentError("bad_format", "종목 이름이 응답에 없습니다.");
  const market = text(d.stockExchangeName) ?? text(exchange?.name);
  if (!market || market.length > 32) throw new InstrumentError("bad_format", "거래소 정보가 응답에 없습니다.");

  return { ticker, quoteSource: NAVER_QUOTE_SOURCE, quoteCode, market, nationCode: nation, currency, name, assetType };
}

async function fetchBasic(quoteCode: string, signal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`https://api.stock.naver.com/stock/${encodeURIComponent(quoteCode)}/basic`, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      cache: "no-store",
    });
  } catch {
    throw new InstrumentError("upstream", "종목 정보를 받지 못했습니다.");
  }
  // 없는 코드는 409(StockConflict "Not Exist Master")로 온다 — 조사 보고서 §2
  if (res.status === 409 || res.status === 404) throw new InstrumentError("not_found", "네이버에 없는 종목입니다.");
  if (!res.ok) throw new InstrumentError("upstream", `종목 정보 조회 실패 (HTTP ${res.status})`);
  try {
    return await res.json();
  } catch {
    throw new InstrumentError("bad_format", "종목 정보 응답이 JSON 이 아닙니다.");
  }
}

/**
 * reutersCode 하나를 출처에서 확인한다(DB 는 보지 않는다). 시세(polling) 응답의 통화가 basic 과 다르면 거절한다.
 * 시세를 받지 못하면(일시 오류) 등록을 멈춘다 — 통화를 두 곳에서 확인하지 못한 종목은 넣지 않는다.
 */
export async function verifyNaverInstrument(
  quoteCode: string,
  signal?: AbortSignal
): Promise<{ instrument: VerifiedInstrument; quote: WorldQuote }> {
  if (!QUOTE_CODE_PATTERN.test(quoteCode)) throw new InstrumentError("invalid_code", "종목 조회 코드 형식이 아닙니다.");
  const instrument = parseNaverInstrumentBasic(await fetchBasic(quoteCode, signal), quoteCode);
  const { quotes, errors } = await fetchNaverWorldQuotes([instrument.quoteCode], signal);
  const quote = quotes[instrument.quoteCode];
  if (!quote) {
    const reason = errors[instrument.quoteCode];
    if (reason === "not_found") throw new InstrumentError("not_found", "시세가 없는 종목입니다.");
    throw new InstrumentError("upstream", "종목 시세를 받지 못해 통화를 확인하지 못했습니다.");
  }
  if (quote.currency !== instrument.currency) {
    throw new InstrumentError("currency_mismatch", "종목 정보와 시세의 통화가 달라 등록하지 않았습니다.");
  }
  return { instrument, quote };
}

export type InstrumentRow = {
  id: string;
  ticker: string;
  quote_source: string;
  quote_code: string;
  market: string;
  nation_code: string | null;
  currency_code: string;
  name: string;
  asset_type: string | null;
};

/**
 * 확인한 종목을 instruments 에 넣는다. 같은 (출처, 조회 코드)가 있으면 이름·거래소·구분·티커와 확인 시각을 갱신한다.
 * 통화가 이미 있는 행과 다르면(보유 행이 그 통화로 묶여 있다) 바꾸지 않고 currency_mismatch.
 * 통화가 currencies 표에 없거나 꺼져 있으면 unsupported_currency.
 */
export async function upsertVerifiedInstrument(instrument: VerifiedInstrument): Promise<InstrumentRow> {
  const [row] = (await sql`
    WITH cur AS (
      SELECT code FROM currencies WHERE code = ${instrument.currency} AND enabled = true
    ),
    ins AS (
      INSERT INTO instruments (ticker, quote_source, quote_code, market, nation_code, currency_code, name, asset_type, verified_at)
      SELECT ${instrument.ticker}, ${instrument.quoteSource}, ${instrument.quoteCode}, ${instrument.market},
             ${instrument.nationCode}, cur.code, ${instrument.name}, ${instrument.assetType}, NOW()
      FROM cur
      ON CONFLICT (quote_source, quote_code) DO UPDATE
        SET ticker = EXCLUDED.ticker, market = EXCLUDED.market, nation_code = EXCLUDED.nation_code,
            name = EXCLUDED.name, asset_type = EXCLUDED.asset_type, verified_at = NOW()
        WHERE instruments.currency_code = EXCLUDED.currency_code
      RETURNING id, ticker, quote_source, quote_code, market, nation_code, currency_code, name, asset_type
    )
    SELECT (SELECT COUNT(*) FROM cur)::int AS currency_ok,
           ins.id, ins.ticker, ins.quote_source, ins.quote_code, ins.market, ins.nation_code, ins.currency_code, ins.name, ins.asset_type
    FROM (SELECT 1) one LEFT JOIN ins ON true
  `) as Record<string, unknown>[];
  if (!row || Number(row.currency_ok) === 0) {
    throw new InstrumentError("unsupported_currency", "아직 지원하지 않는 통화의 종목입니다.");
  }
  if (!row.id) throw new InstrumentError("currency_mismatch", "이미 등록된 종목의 통화와 달라 갱신하지 않았습니다.");
  const { currency_ok: _ignored, ...rest } = row;
  void _ignored;
  return rest as unknown as InstrumentRow;
}

/** id 로 종목을 읽는다(외화 여부·통화 자릿수 포함). 없으면 null. */
export async function findInstrument(id: string): Promise<
  (InstrumentRow & { legacy: boolean; minor_unit: number }) | null
> {
  const [row] = (await sql`
    SELECT i.id, i.ticker, i.quote_source, i.quote_code, i.market, i.nation_code, i.currency_code, i.name, i.asset_type,
           (i.currency_code = mc_legacy_currency_code()) AS legacy, cur.minor_unit
    FROM instruments i JOIN currencies cur ON cur.code = i.currency_code
    WHERE i.id = ${id}
  `) as Record<string, unknown>[];
  return (row as unknown as (InstrumentRow & { legacy: boolean; minor_unit: number })) ?? null;
}
