// 외화 보유에 원화 크기 단가가 들어오는 것을 서버에서 막는다(서버 전용).
//
// 왜: 외화 보유의 단가(매수 단가·현재가로 쓰이는 체결가·평균단가)는 원본 통화 값이다. 원화로 환산한 단가
// (예: $210.5 × 1,400원 = 294,700)를 그대로 보내면 원본 통화 원가·평가액이 수백~수천 배로 부풀어 저장된다.
// 구버전 앱·계산기 실수·사람의 착각 모두 이런 값을 만들 수 있다.
//
// 판단: 입력 단가 p 가 "최신 원본 통화 시세 Q × 현재 환율 R" 의 [MIN, MAX] 배 안에 들면 원화로 환산한 값으로 보고 거절한다.
//   - 실제 원본 통화 단가는 Q 근처라서, Q·R 근처(환율 R ≈ 1,400 이면 Q 의 수백~수천 배)와 겹치지 않는다.
//   - 시세 Q 또는 환율 R 을 모르면 판단할 수 없으므로 막지 않고 서버 로그에만 남긴다(지어낸 기준으로 막지 않는다).
//   - 시세 통화가 보유 통화와 다르면 그 시세는 쓰지 않는다(모르는 것과 같다).
// 임계값은 아래 상수 한 곳에만 둔다.
import { sql } from "@/lib/db";
import { getFxRateWithFallback } from "@/lib/fx";
import { parseDecimal, roundTo, type DecimalInput } from "@/lib/money";
import { fetchNaverWorldQuotes } from "@/lib/naver-world-price";

/** 원화 환산 단가로 보는 범위: 최신 시세 × 현재 환율의 MIN 배 이상 MAX 배 이하 */
export const BASE_SCALE_PRICE_MIN_RATIO = "0.5";
export const BASE_SCALE_PRICE_MAX_RATIO = "2";

export type PriceCheck = {
  /** 오류 문구에 쓸 이름(예: "AAPL 단가") */
  label: string;
  /** 검사할 원본 통화 단가 */
  price: DecimalInput;
  /** 보유 통화 */
  currency: string;
  /** 시세 조회 코드(instruments.quote_code). 모르면 null → 시세 모름 */
  quoteCode: string | null;
};

export type GuardVerdict =
  | { status: "ok" }
  | { status: "rejected"; reference: string }
  | { status: "unknown"; reason: "no_quote" | "no_fx" };

/** 순수 판단: p 가 Q·R 의 [MIN, MAX] 배 안이면 rejected. Q·R 을 모르면 unknown. reference = Q·R */
export function judgeBaseScalePrice(price: DecimalInput, quote: DecimalInput | null, fxRate: DecimalInput | null): GuardVerdict {
  if (quote === null) return { status: "unknown", reason: "no_quote" };
  if (fxRate === null) return { status: "unknown", reason: "no_fx" };
  const q = parseDecimal(quote);
  const r = parseDecimal(fxRate);
  if (!q.greaterThan(0)) return { status: "unknown", reason: "no_quote" };
  if (!r.greaterThan(0)) return { status: "unknown", reason: "no_fx" };
  const reference = q.times(r);
  const p = parseDecimal(price);
  const inBand = p.greaterThanOrEqualTo(reference.times(BASE_SCALE_PRICE_MIN_RATIO)) && p.lessThanOrEqualTo(reference.times(BASE_SCALE_PRICE_MAX_RATIO));
  return inBand ? { status: "rejected", reference: roundTo(reference, 0).toFixed() } : { status: "ok" };
}

export type GuardResult = { ok: true } | { ok: false; error: string; code: "base_scale_price" };

export type GuardDeps = {
  /** 시세 조회(코드 → { price, currency }). 실패한 코드는 빠진다 */
  quotes?: (codes: string[]) => Promise<Record<string, { price: string; currency: string }>>;
  /** 현재 환율(통화 1 단위 = ? 원). 모르면 null */
  fxRate?: (currency: string) => Promise<string | null>;
  /** 판단할 수 없을 때 남길 기록 */
  log?: (message: string) => void;
};

async function defaultQuotes(codes: string[]) {
  const { quotes } = await fetchNaverWorldQuotes(codes);
  return quotes;
}

async function defaultFxRate(currency: string): Promise<string | null> {
  const result = await getFxRateWithFallback(currency);
  return result.status === "unavailable" ? null : result.quote.rate;
}

/**
 * 외화 단가 여러 개를 검사한다. 하나라도 원화 크기면 거절(첫 항목의 이유). path 는 기록용(예: "POST /api/trades").
 * 시세·환율 조회가 실패해도 쓰기를 막지 않는다(기록만).
 */
export async function guardBaseScalePrices(path: string, checks: PriceCheck[], deps: GuardDeps = {}): Promise<GuardResult> {
  if (checks.length === 0) return { ok: true };
  const getQuotes = deps.quotes ?? defaultQuotes;
  const getFx = deps.fxRate ?? defaultFxRate;
  const log = deps.log ?? ((message: string) => console.warn(message));

  const codes = [...new Set(checks.map((c) => c.quoteCode).filter((c): c is string => !!c))];
  const quotes = codes.length > 0 ? await getQuotes(codes).catch(() => ({}) as Record<string, { price: string; currency: string }>) : {};
  const fxByCurrency = new Map<string, string | null>();
  for (const currency of new Set(checks.map((c) => c.currency))) {
    fxByCurrency.set(currency, await getFx(currency).catch(() => null));
  }

  for (const check of checks) {
    const quote = check.quoteCode ? quotes[check.quoteCode] : undefined;
    const quotePrice = quote && quote.currency === check.currency ? quote.price : null;
    const verdict = judgeBaseScalePrice(check.price, quotePrice, fxByCurrency.get(check.currency) ?? null);
    if (verdict.status === "rejected") {
      return {
        ok: false,
        code: "base_scale_price",
        error:
          `${check.label}이(가) 원화로 환산한 값으로 보입니다(최신 시세 × 현재 환율 ≈ ${verdict.reference}원). ` +
          `${check.currency} 단가로 입력해 주세요.`,
      };
    }
    if (verdict.status === "unknown") {
      log(`[foreign-price-guard] ${path}: ${check.label} 검사 못함(${verdict.reason}) — 통과시킴`);
    }
  }
  return { ok: true };
}

/** 보유 id → 표시 코드·시세 조회 코드(종목 마스터, 보유 통화와 같은 통화일 때만). 없는 보유는 빠진다. */
export async function readHoldingQuoteCodes(
  userId: string,
  accountId: string,
  holdingIds: string[]
): Promise<Map<string, { code: string; currency: string; quoteCode: string | null }>> {
  if (holdingIds.length === 0) return new Map();
  const rows = (await sql`
    SELECT h.id, h.code, h.currency_code, i.quote_code
    FROM holdings h
    LEFT JOIN instruments i ON i.id = h.instrument_id AND i.currency_code = h.currency_code
    WHERE h.user_id = ${userId} AND h.account_id = ${accountId} AND h.id = ANY(${holdingIds}::uuid[])
  `) as { id: string; code: string; currency_code: string; quote_code: string | null }[];
  return new Map(rows.map((r) => [String(r.id), { code: r.code, currency: r.currency_code, quoteCode: r.quote_code ?? null }]));
}
