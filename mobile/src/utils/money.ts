import type { CurrencyInfo, Holding, PortfolioSummary } from "@/types";
import { formatKRWFull } from "./format";

// ── 다중 통화 표시(docs/multi-currency-api.md) ──
// - 금액·수량·환율은 서버가 준 Decimal 문자열 그대로 받는다. number 로 바꿔 더하거나 곱하지 않는다(표시용 반올림만, 문자열로).
// - 통화 코드·기호·소수 자릿수는 서버(portfolio-summary 의 currencies[])에서 받는다. 앱에 통화 목록을 두지 않는다.
// - 기준 통화(baseCurrency) 금액은 지금까지처럼 "원" 표기 규칙(format.ts)을 그대로 쓴다 — 원화만 가진 사용자의 화면이 바뀌지 않게.
// - 외화 금액은 Intl.NumberFormat(style currency)을 쓰되, 엔진(Hermes)이 통화 형식을 지원하지 않으면
//   서버가 준 자릿수·기호로 직접 그린다(대체 경로). 두 경로 모두 "$1,234.56" 모양이 되도록 맞춘다.

/** 서버가 baseCurrency 를 보내지 않는 구버전 응답은 기존 숫자 필드가 원화였다 — 그 값을 읽는 데만 쓴다. */
const LEGACY_BASE = "KRW";

export function baseCurrencyOf(summary: PortfolioSummary | null | undefined): string {
  return summary?.baseCurrency ?? LEGACY_BASE;
}

/** 보유 통화. 구버전 서버(필드 없음)는 기준 통화로 본다. */
export function holdingCurrency(holding: Pick<Holding, "currencyCode">, base: string): string {
  return holding.currencyCode ?? base;
}

export function isForeignHolding(holding: Pick<Holding, "currencyCode">, base: string): boolean {
  return holdingCurrency(holding, base) !== base;
}

export function hasForeignHoldings(summary: PortfolioSummary | null | undefined): boolean {
  if (!summary) return false;
  const base = baseCurrencyOf(summary);
  return summary.holdings.some((h) => isForeignHolding(h, base));
}

/** 통화 정보(자릿수·기호). 서버 목록에 없으면 null — 그때는 코드와 서버 문자열 자릿수 그대로 보인다. */
export function findCurrency(currencies: CurrencyInfo[] | undefined, code: string): CurrencyInfo | null {
  return currencies?.find((c) => c.code === code) ?? null;
}

// ── Decimal 문자열 다루기(문자열만, 부동소수점 없음) ──
const DECIMAL_RE = /^(-)?(\d+)(?:\.(\d+))?$/;

type Parts = { negative: boolean; int: string; frac: string };

function splitDecimal(value: string): Parts | null {
  const match = DECIMAL_RE.exec(value.trim());
  if (!match) return null;
  return { negative: match[1] === "-", int: match[2].replace(/^0+(?=\d)/, ""), frac: match[3] ?? "" };
}

/** 자리 올림: "999" → "1000" */
function incrementDigits(digits: string): string {
  const chars = digits.split("");
  for (let i = chars.length - 1; i >= 0; i--) {
    if (chars[i] === "9") chars[i] = "0";
    else {
      chars[i] = String(Number(chars[i]) + 1);
      return chars.join("");
    }
  }
  return `1${chars.join("")}`;
}

/** 소수 places 자리로 반올림(0.5 는 0 에서 먼 쪽 — 서버 money.ts 와 같은 방식). 결과는 정확히 places 자리. */
function roundParts(parts: Parts, places: number): Parts {
  if (parts.frac.length <= places) return { ...parts, frac: parts.frac.padEnd(places, "0") };
  const keep = parts.frac.slice(0, places);
  const roundUp = Number(parts.frac[places]) >= 5;
  if (!roundUp) return { ...parts, frac: keep };
  const joined = incrementDigits(`${parts.int}${keep}`);
  const intLen = joined.length - places;
  return { ...parts, int: joined.slice(0, intLen) || "0", frac: joined.slice(intLen) };
}

function groupInt(int: string): string {
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function isZeroParts(parts: Parts): boolean {
  return /^0*$/.test(parts.int) && /^0*$/.test(parts.frac);
}

/** "1234.5" → "1,234.5" (자릿수 그대로, 뒤 0 없음). 형식이 아니면 원문 그대로. */
export function formatDecimal(value: string): string {
  const parts = splitDecimal(value);
  if (!parts) return value;
  const sign = parts.negative && !isZeroParts(parts) ? "-" : "";
  const frac = parts.frac.replace(/0+$/, "");
  return `${sign}${groupInt(parts.int)}${frac ? `.${frac}` : ""}`;
}

/** Decimal 문자열이 0 인지(수량 0 판정용 — 계산 없이 문자열로). */
export function isZeroDecimal(value: string | null | undefined): boolean {
  if (value == null) return false;
  const parts = splitDecimal(value);
  return parts !== null && isZeroParts(parts);
}

// ── Intl 지원 확인(한 번만) ──
type IntlState = { supported: boolean };
let intlState: IntlState | null = null;
const formatterCache = new Map<string, Intl.NumberFormat>();

/** 테스트(E2E)에서 대체 경로를 강제로 쓰게 할 때만 켠다: globalThis.__MC_FORCE_MONEY_FALLBACK = true */
function fallbackForced(): boolean {
  return (globalThis as { __MC_FORCE_MONEY_FALLBACK?: boolean }).__MC_FORCE_MONEY_FALLBACK === true;
}

/**
 * Intl.NumberFormat 의 통화 형식이 실제로 동작하는지 확인한다. Hermes 는 빌드·플랫폼에 따라 Intl 이 없거나
 * 일부 옵션(narrowSymbol)을 모를 수 있다 — 예외가 나거나, 결과에 숫자·소수점이 없거나, resolvedOptions 가
 * 요청과 다르면 지원하지 않는 것으로 본다. 확인용 통화 코드는 서버 목록의 것을 쓴다(앱에 통화를 두지 않는다).
 */
export function intlCurrencySupported(probeCurrency: CurrencyInfo): boolean {
  if (fallbackForced()) return false;
  if (intlState) return intlState.supported;
  let supported = false;
  try {
    if (typeof Intl !== "undefined" && typeof Intl.NumberFormat === "function") {
      const digits = Math.max(probeCurrency.minorUnit, 1);
      const nf = new Intl.NumberFormat("ko-KR", {
        style: "currency",
        currency: probeCurrency.code,
        currencyDisplay: "narrowSymbol",
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });
      const out = nf.format(1234.5);
      const resolved = nf.resolvedOptions();
      supported =
        resolved.style === "currency" &&
        resolved.currency === probeCurrency.code &&
        resolved.maximumFractionDigits === digits &&
        out.includes("1,234.5");
    }
  } catch {
    supported = false;
  }
  intlState = { supported };
  // 화면 확인·E2E 용 표시(어느 경로로 그렸는지). 동작에는 영향이 없다.
  (globalThis as { __MC_MONEY_FORMAT_PATH?: string }).__MC_MONEY_FORMAT_PATH = supported ? "intl" : "fallback";
  return supported;
}

/** 현재 쓰는 경로(화면 확인·테스트용): "intl" | "fallback" | "unknown"(아직 외화 금액을 그리지 않음) */
export function moneyFormatPath(): "intl" | "fallback" | "unknown" {
  if (fallbackForced()) return "fallback";
  if (!intlState) return "unknown";
  return intlState.supported ? "intl" : "fallback";
}

function intlFormatter(currency: CurrencyInfo): Intl.NumberFormat {
  const key = `${currency.code}:${currency.minorUnit}`;
  let nf = formatterCache.get(key);
  if (!nf) {
    nf = new Intl.NumberFormat("ko-KR", {
      style: "currency",
      currency: currency.code,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: currency.minorUnit,
      maximumFractionDigits: currency.minorUnit,
    });
    formatterCache.set(key, nf);
  }
  return nf;
}

/**
 * 원본 통화 금액 표시. value 는 Decimal 문자열(서버 값). 통화 정보가 없으면 "1,234.5 USD" 처럼 코드와 함께 그린다.
 * 기준 통화(원화)는 기존 표기("1,234원")를 쓴다.
 */
export function formatMoney(value: string, code: string, currencies: CurrencyInfo[] | undefined, base: string, options: { signed?: boolean } = {}): string {
  const currency = findCurrency(currencies, code);
  const parts = splitDecimal(value);
  if (!parts) return `${value} ${code}`;
  if (code === base && (currency?.minorUnit ?? 0) === 0) {
    // 원화: 기존 규칙(정수 원). 서버 값이 정수 문자열이라 반올림만 문자열로 한 뒤 number 로 바꿔 기존 함수에 넘긴다(표시 전용).
    const rounded = roundParts(parts, 0);
    const n = Number(`${rounded.negative ? "-" : ""}${rounded.int}`);
    const body = formatKRWFull(n);
    return options.signed && n > 0 ? `+${body}` : body;
  }
  if (!currency) {
    const sign = options.signed && !parts.negative && !isZeroParts(parts) ? "+" : "";
    return `${sign}${formatDecimal(value)} ${code}`;
  }
  const rounded = roundParts(parts, currency.minorUnit);
  const zero = isZeroParts(rounded);
  const plain = `${groupInt(rounded.int)}${currency.minorUnit > 0 ? `.${rounded.frac}` : ""}`;
  const sign = rounded.negative && !zero ? "-" : options.signed && !zero ? "+" : "";
  if (intlCurrencySupported(currency)) {
    // 반올림을 마친 짧은 문자열을 넘긴다(엔진이 number 로 바꿔도 자릿수 안이라 표시가 같다). 부호는 직접 붙인다.
    const abs = `${rounded.int}${currency.minorUnit > 0 ? `.${rounded.frac}` : ""}`;
    try {
      return `${sign}${intlFormatter(currency).format(abs as unknown as number)}`;
    } catch {
      // 아래 대체 경로
    }
  }
  const symbol = currency.symbol?.trim();
  return symbol ? `${sign}${symbol}${plain}` : `${sign}${plain} ${currency.code}`;
}

/** 기준 통화(원) 손익: null 이면 "알 수 없음"(0 으로 그리지 않는다). */
export const UNKNOWN_LABEL = "알 수 없음";

export function formatKrwOrUnknown(value: number | null | undefined, signed = true): string {
  if (value == null || !Number.isFinite(value)) return UNKNOWN_LABEL;
  const body = formatKRWFull(value);
  return signed && value > 0 ? `+${body}` : body;
}

/** 환율 표시: "1 USD = 1,385.2원" (rate 는 Decimal 문자열, 기준 통화 단위) */
export function formatFxRate(rate: string, code: string): string {
  return `1 ${code} = ${formatDecimal(rate)}원`;
}

/** 환율 기준일 "12월 4일" — 날짜 문자열(YYYY-MM-DD 또는 ISO)에서 그대로 읽는다(기기 시간대에 따라 하루 밀리지 않게 KST). */
export function formatFxDate(asOf: string | null | undefined): string | null {
  if (!asOf) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asOf);
  if (dateOnly) return `${Number(dateOnly[2])}월 ${Number(dateOnly[3])}일`;
  const t = Date.parse(asOf);
  if (!Number.isFinite(t)) return null;
  const kst = new Date(t + 9 * 60 * 60 * 1000);
  return `${kst.getUTCMonth() + 1}월 ${kst.getUTCDate()}일`;
}

/**
 * 보유 한 줄의 환율 상태 문구. 원화 보유는 null.
 * - unavailable: "환율 없음"
 * - 오래됨(fxIsStale): "12월 4일 환율 기준"
 * - 그 밖: "1 USD = 1,385.2원"
 */
export function holdingFxNote(holding: Holding, base: string): string | null {
  if (!isForeignHolding(holding, base)) return null;
  const code = holdingCurrency(holding, base);
  if (holding.fxStatus === "unavailable" || !holding.fxRate) return "환율 없음";
  const rate = formatFxRate(holding.fxRate, code);
  const date = formatFxDate(holding.fxAsOf);
  if (holding.fxIsStale) return date ? `${rate} · ${date} 환율 기준` : `${rate} · 오래된 환율`;
  return rate;
}
