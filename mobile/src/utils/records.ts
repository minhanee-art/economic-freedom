import * as Crypto from "expo-crypto";
/** 서버(src/lib/record-validation.ts)와 같은 상한 — INTEGER 컬럼 최댓값. */
export const INT_MAX = 2_147_483_647;
/** 이보다 이른 날짜는 오입력으로 본다(서버 MIN_RECORD_DATE와 동일). */
export const MIN_RECORD_DATE = "1970-01-01";

/**
 * 오늘 날짜(KST, YYYY-MM-DD). 서버가 KST 기준으로 "미래 날짜"를 판정하므로
 * 기기 시간대와 무관하게 KST로 계산한다(KST는 DST 없는 UTC+9 고정).
 */
export function todayString(now = new Date()): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** 존재하는 날짜이고 1970-01-01 이상, 오늘(KST) 이하이면 null, 아니면 오류 문구. */
export function validateDate(value: string, today = todayString()): string | null {
  const text = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return "날짜를 YYYY-MM-DD 형식으로 입력해주세요.";
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return "존재하지 않는 날짜입니다.";
  if (text < MIN_RECORD_DATE) return `날짜는 ${MIN_RECORD_DATE} 이후여야 합니다.`;
  if (text > today) return "오늘 이후 날짜는 기록할 수 없습니다.";
  return null;
}

/** 쉼표·공백을 허용하는 1 이상 INT_MAX 이하의 정수 입력. 잘못되면 null. */
export function parsePositiveInt(value: string): number | null {
  const text = value.replace(/[,\s]/g, "");
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) && n > 0 && n <= INT_MAX ? n : null;
}

/** 날짜 입력칸 표시: 숫자만 남겨 최대 8자리로 자르고 "YYYY-MM-DD" 모양으로 하이픈을 넣는다("2026013" → "2026-01-3"). */
export function formatDateInput(text: string): string {
  const d = text.replace(/\D/g, "").slice(0, 8);
  if (d.length <= 4) return d;
  if (d.length <= 6) return `${d.slice(0, 4)}-${d.slice(4)}`;
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;
}

/** '오늘'·'어제' 칩 값(KST). */
export function quickDates(now = new Date()): { today: string; yesterday: string } {
  return { today: todayString(now), yesterday: todayString(new Date(now.getTime() - 86_400_000)) };
}

/**
 * 소수 입력(외화 수량·단가·금액·환율). 쉼표·공백을 지우고 "123", "0.5", "12.3456" 꼴만 받는다.
 * - maxDecimals: 소수 자릿수 상한(수량 8, 금액은 서버가 준 통화 자릿수)
 * - allowZero: 0 허용 여부(기본: 0보다 커야 함)
 * 돌려주는 값은 다듬은 문자열이다 — number 로 바꾸지 않는다(서버가 Decimal 로 검증·계산한다).
 */
export type DecimalCheck = { ok: true; value: string } | { ok: false; reason: "empty" | "format" | "decimals" | "zero" };

export function parseDecimalInput(value: string, maxDecimals: number, options: { allowZero?: boolean } = {}): DecimalCheck {
  const text = value.replace(/[,\s]/g, "");
  if (!text) return { ok: false, reason: "empty" };
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text);
  if (!match) return { ok: false, reason: "format" };
  const frac = (match[2] ?? "").replace(/0+$/, "");
  if (frac.length > maxDecimals) return { ok: false, reason: "decimals" };
  const int = match[1].replace(/^0+(?=\d)/, "");
  const normalized = frac ? `${int}.${frac}` : int;
  if (!options.allowZero && /^0+$/.test(int) && !frac) return { ok: false, reason: "zero" };
  return { ok: true, value: normalized };
}

/** parseDecimalInput 실패 사유를 사용자 문구로. */
export function decimalInputError(label: string, check: DecimalCheck, maxDecimals: number): string | null {
  if (check.ok) return null;
  if (check.reason === "empty") return `${label}을(를) 입력해주세요.`;
  if (check.reason === "decimals") return maxDecimals === 0 ? `${label}은(는) 정수로 입력해주세요.` : `${label}은(는) 소수 ${maxDecimals}자리까지 입력할 수 있습니다.`;
  if (check.reason === "zero") return `${label}은(는) 0보다 커야 합니다.`;
  return `${label}은(는) 숫자로 입력해주세요.`;
}

/** 외화 수량 소수 자릿수(사용자 결정: 8자리, 서버 NUMERIC(24,8)과 같다). */
export const FOREIGN_QUANTITY_DECIMALS = 8;
/** 환율 소수 자릿수(서버 NUMERIC(18,8)) */
export const FX_RATE_DECIMALS = 8;

/**
 * 같은 날 배당 추가(mode "add")의 요청 키 — 영문·숫자·._:- 1~100자(서버 규칙). 무작위 UUID(expo-crypto, 없으면 시각+난수 대체).
 * 입력값 해시를 키로 쓰지 않는다(충돌하면 다른 입력이 같은 키를 받는다 — docs/multi-currency-api.md 클라이언트 입력 규칙).
 */
export function newRequestKey(): string {
  try {
    const uuid = Crypto.randomUUID();
    if (/^[0-9A-Za-z-]{1,100}$/.test(uuid)) return uuid;
  } catch {
    // 아래 대체 경로
  }
  return `app-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * 웹 RequestKeyTracker(src/components/portfolio/foreign-inputs.tsx)와 같은 규칙:
 * 마지막으로 보낸 입력의 직렬화 문자열 전체를 기억해, 같으면 같은 키(응답을 못 받고 다시 보내도 두 번 들어가지 않음),
 * 다르면 새 키(고친 입력이 이전 요청의 재전송으로 처리돼 저장되지 않는 일이 없게). 저장에 성공하면 reset.
 */
export class RequestKeyTracker {
  private last: { serialized: string; key: string } | null = null;
  constructor(private readonly make: () => string = newRequestKey) {}
  keyFor(inputs: unknown): string {
    const serialized = JSON.stringify(inputs);
    if (!this.last || this.last.serialized !== serialized) this.last = { serialized, key: this.make() };
    return this.last.key;
  }
  reset() {
    this.last = null;
  }
}
