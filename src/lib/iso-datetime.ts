// 외부 출처가 준 시각 문자열 검사 — 환율(fx.ts)·해외 시세(naver-world-price.ts)가 함께 쓴다.

const OFFSET_ISO_DATETIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;

/**
 * 명시적 시간대(Z 또는 ±hh:mm)가 붙은 ISO 시각이고 실제 달력 날짜·시각이면 true.
 * 시간대 없는 값은 서버 시간대로 잘못 읽히므로 받지 않는다. "2026-02-30T…"처럼 Date.parse 가
 * 넘겨 버리는 날짜도 거부한다.
 */
export function isOffsetIsoDateTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = OFFSET_ISO_DATETIME.exec(value);
  if (!m) return false;
  const [, y, mo, d, h, mi, s, , oh, om] = m;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return false;
  if (Number(h) > 23 || Number(mi) > 59 || (s !== undefined && Number(s) > 59)) return false;
  if (oh !== undefined && (Number(oh) > 18 || Number(om) > 59)) return false;
  return !Number.isNaN(Date.parse(value));
}
