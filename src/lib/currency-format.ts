// 통화 표시(서버·클라이언트 공용, DB 를 읽지 않는다) — 다중 통화 화면.
//
// 규칙
// - 통화 코드·기호를 코드에 쓰지 않는다. 서버가 준 currency 와 currencies(minor_unit)로 Intl.NumberFormat 을 쓴다.
// - 값이 null 이면 "알 수 없음"으로 보이고 0 으로 그리지 않는다(formatMoneyOrUnknown).
// - 금액은 Decimal 문자열 또는 number 로 받는다. 표시용 변환만 하고 계산하지 않는다(계산은 서버).

/** 응답용 통화 정보(currencies 표). 화면은 이 minor_unit 으로 Intl.NumberFormat 자릿수를 정한다. */
export type CurrencyField = { code: string; minor_unit: number; name: string; symbol: string | null };

export const UNKNOWN_LABEL = "알 수 없음";

/** currencies 목록에서 소수 자릿수를 찾는다. 목록에 없으면 Intl 의 통화 기본 자릿수를 쓴다. */
export function minorUnitOf(code: string, currencies: readonly CurrencyField[] | undefined): number | undefined {
  return currencies?.find((c) => c.code === code)?.minor_unit;
}

const formatterCache = new Map<string, Intl.NumberFormat>();

function formatter(code: string, digits: number | undefined, signed: boolean): Intl.NumberFormat {
  const key = `${code}|${digits ?? ""}|${signed ? 1 : 0}`;
  let f = formatterCache.get(key);
  if (!f) {
    f = new Intl.NumberFormat("ko-KR", {
      style: "currency",
      currency: code,
      ...(digits === undefined ? {} : { minimumFractionDigits: digits, maximumFractionDigits: digits }),
      ...(signed ? { signDisplay: "exceptZero" as const } : {}),
    });
    formatterCache.set(key, f);
  }
  return f;
}

function toNumber(value: string | number): number {
  return typeof value === "number" ? value : Number(value);
}

/** 통화 금액 표시: 서버가 준 통화 코드와 소수 자릿수(minor_unit)로 Intl.NumberFormat. */
export function formatMoney(
  value: string | number,
  code: string,
  currencies?: readonly CurrencyField[],
  options: { signed?: boolean; digits?: number } = {}
): string {
  const n = toNumber(value);
  if (!Number.isFinite(n)) return UNKNOWN_LABEL;
  const digits = options.digits ?? minorUnitOf(code, currencies);
  try {
    return formatter(code, digits, options.signed ?? false).format(n);
  } catch {
    // 알 수 없는 통화 코드 — 숫자와 코드만 보인다(기호를 지어내지 않는다)
    return `${n.toLocaleString("ko-KR", digits === undefined ? {} : { maximumFractionDigits: digits })} ${code}`;
  }
}

/** null 이면 "알 수 없음" */
export function formatMoneyOrUnknown(
  value: string | number | null | undefined,
  code: string,
  currencies?: readonly CurrencyField[],
  options: { signed?: boolean; digits?: number } = {}
): string {
  if (value === null || value === undefined || value === "") return UNKNOWN_LABEL;
  return formatMoney(value, code, currencies, options);
}

/** 단가 표시: 통화 자릿수보다 소수가 더 있으면(외화 단가 소수 6자리) 그만큼 더 보인다(최대 6). */
export function formatUnitPrice(value: string | number, code: string, currencies?: readonly CurrencyField[]): string {
  const base = minorUnitOf(code, currencies);
  const text = String(value);
  const dot = text.indexOf(".");
  const frac = dot < 0 ? 0 : text.slice(dot + 1).replace(/0+$/, "").length;
  const digits = base === undefined ? undefined : Math.min(6, Math.max(base, frac));
  return formatMoney(value, code, currencies, { digits });
}

/** 수량 표시: 소수 8자리까지, 뒤 0 은 지운다. */
export function formatQuantity(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return UNKNOWN_LABEL;
  const n = toNumber(value);
  if (!Number.isFinite(n)) return UNKNOWN_LABEL;
  return n.toLocaleString("ko-KR", { maximumFractionDigits: 8 });
}

/** 환율 기준일 표시: "12월 5일 환율 기준". asOf 는 ISO 시각 또는 YYYY-MM-DD. 한국 날짜로 보인다. */
export function formatFxAsOf(asOf: string | null | undefined): string | null {
  if (!asOf) return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(asOf);
  const d = new Date(dateOnly ? `${asOf}T00:00:00+09:00` : asOf);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" }).formatToParts(d);
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  return month && day ? `${month}월 ${day}일 환율 기준` : null;
}
