// 외화 쓰기(다중 통화 PR5) 공통 — 기능 플래그, 외화·소수 입력 검증, 옛 정수 컬럼에 쓸 값.
//
// 기능 플래그
// - 서버 환경변수 FOREIGN_WRITES_ENABLED 가 "1" 또는 "true" 이고, 옛 INTEGER 컬럼이 NOT NULL 이 아닌 DB(마이그레이션 0003
//   적용 뒤, 또는 컬럼이 이미 없는 0007 뒤)일 때만 켜진다. 제약 이름이 아니라 구조(holdings.shares)로 판단한다. 환경변수가 꺼져 있으면 DB 를 보지 않는다(지금 동작과 같은 쿼리만 나간다).
// - 0003 은 "읽기 경로가 모두 새 컬럼으로 옮겨진 뒤(PR4 병합 후)"에만 운영에 적용한다. 0003 없이 환경변수만 켜면
//   외화 행의 옛 컬럼을 NULL 로 둘 수 없어 저장이 실패하므로, 그때는 꺼진 것으로 본다.
// - 플래그는 "외화·소수 데이터를 새로 만드는 입력"만 연다. 이미 있는 외화 행을 지키는 검사(구버전 앱의 원화 숫자
//   PATCH 거절 등)는 플래그와 상관없이 늘 한다.
//
// 값 규칙
// - 옛 INTEGER 컬럼은 원화(mc_legacy_currency_code()) 정수만 담는다. 외화 행은 옛 컬럼을 NULL 로 둔다 — 반올림한
//   근사값이나 0 을 넣으면 지어낸 값이 된다. 새 NUMERIC 컬럼(*_dec)이 유일한 값이다.
// - 원화 행은 지금과 같다(정수만, dual-write.ts 의 dual()).
// - 외화 입력은 저장 자릿수를 넘으면 반올림하지 않고 거절한다(수량 8자리, 단가 6자리, 금액은 통화 minor_unit, 환율 8자리).
//   수량 × 단가 같은 계산값만 통화 자릿수로 한 번 반올림한다.
// - 통화 코드는 코드에 쓰지 않는다. 종목·보유의 currency_code 와 DB 함수 mc_legacy_currency_code() 를 비교한다.
// - 구버전 앱 보호: 외화 보유에 쓰는 요청은 보유 통화를 currency(또는 currency_code)로 함께 보내야 한다. 구버전 앱은
//   이 값을 보내지 않으므로, 원화로 생각하고 보낸 숫자가 외화 값으로 저장되지 않는다.
import { sql } from "@/lib/db";
import { Dec, MoneyParseError, multiply, parseDecimal, roundToMinorUnit, toDecimalString, type DecimalInput } from "@/lib/money";
import { josa } from "@/lib/josa";
import { BASE_CURRENCY } from "@/lib/valuation";

/** 기능 플래그 환경변수 이름 */
export const FOREIGN_WRITES_FLAG = "FOREIGN_WRITES_ENABLED";

function flagOn(): boolean {
  const value = (process.env[FOREIGN_WRITES_FLAG] ?? "").trim().toLowerCase();
  return value === "1" || value === "true";
}

/**
 * 외화 행의 옛 컬럼을 NULL 로 둘 수 있는지(요청마다 확인 — 캐시하지 않음). 구조로 판단한다.
 * - holdings.shares 가 NULL 허용이면 true (0003 적용 뒤. 0006 이 제약을 지운 뒤에도 같다)
 * - 컬럼이 아예 없으면(0007 이 지운 뒤, attisdropped 포함) true
 * - NOT NULL 이면 false (0003 전, 또는 0003 down 뒤). holdings 표가 없어도 false.
 */
export async function migration0003Ready(): Promise<boolean> {
  const rows = await sql`
    SELECT to_regclass('public.holdings') IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM pg_attribute
         WHERE attrelid = to_regclass('public.holdings') AND attname = 'shares'
           AND attnum > 0 AND NOT attisdropped AND attnotnull
       ) AS ready
  `;
  return rows[0]?.ready === true;
}

/** 외화·소수 입력이 켜져 있는지. 환경변수가 꺼져 있으면 DB 를 보지 않고 false. */
export async function foreignWritesEnabled(): Promise<boolean> {
  if (!flagOn()) return false;
  return migration0003Ready();
}

export const FOREIGN_WRITES_DISABLED_MESSAGE = "해외 종목 입력이 아직 열리지 않았습니다.";

// ── 저장 자릿수 (0001 컬럼 정의와 같다) ─────────────────────────────────
/** 수량 NUMERIC(24,8) */
export const QUANTITY_SCALE = 8;
const QUANTITY_INT_DIGITS = 16;
/** 단가 NUMERIC(20,6) */
export const PRICE_SCALE = 6;
const PRICE_INT_DIGITS = 14;
/** 원본 통화 금액 NUMERIC(20,4) — 실제 자릿수는 통화 minor_unit */
const AMOUNT_INT_DIGITS = 16;
/** 환율 NUMERIC(18,8) */
export const FX_RATE_SCALE = 8;
const FX_RATE_INT_DIGITS = 10;
/** 원화 결제액 NUMERIC(20,0) */
const SETTLED_INT_DIGITS = 20;

export class InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputError";
  }
}

/** 문자열(Decimal 텍스트) 또는 유한한 number 만 받는다. 그 밖(빈 문자열·boolean·객체)은 InputError. */
function readDecimal(value: unknown, label: string): Dec {
  if (typeof value !== "string" && typeof value !== "number") throw new InputError(`${label} 값이 올바르지 않습니다.`);
  try {
    return parseDecimal(value);
  } catch (error) {
    if (error instanceof MoneyParseError) throw new InputError(`${label} 값이 올바르지 않습니다.`);
    throw error;
  }
}

/** 0 쪽 안내: 0 허용 칸은 "0 이상으로 입력해주세요.", 0 불가 칸은 "0보다 커야 합니다." (화면 문구와 같다) */
function zeroBoundMessage(label: string, allowZero: boolean): string {
  return allowZero
    ? `${label}${josa(label, "은/는")} 0 이상으로 입력해주세요.`
    : `${label}${josa(label, "은/는")} 0보다 커야 합니다.`;
}

function checkDigits(value: Dec, label: string, scale: number, intDigits: number) {
  if (value.decimalPlaces() > scale) throw new InputError(`${label}${josa(label, "은/는")} 소수 ${scale}자리까지 입력할 수 있습니다.`);
  if (value.abs().greaterThanOrEqualTo(new Dec(10).pow(intDigits))) {
    throw new InputError(`${label} 값이 너무 큽니다.`);
  }
}

/** 수량: 0보다 크고 소수 8자리 이하 */
export function parseForeignQuantity(value: unknown, label = "수량"): Dec {
  const q = readDecimal(value, label);
  if (!q.greaterThan(0)) throw new InputError(zeroBoundMessage(label, false));
  checkDigits(q, label, QUANTITY_SCALE, QUANTITY_INT_DIGITS);
  return q;
}

/** 수량(0 허용): 보유 수량을 직접 맞출 때 */
export function parseForeignQuantityOrZero(value: unknown, label = "보유수량"): Dec {
  const q = readDecimal(value, label);
  if (q.isNegative()) throw new InputError(zeroBoundMessage(label, true));
  checkDigits(q, label, QUANTITY_SCALE, QUANTITY_INT_DIGITS);
  return q;
}

/** 단가: 0보다 크고 소수 6자리 이하 (allowZero 면 0 허용) */
export function parseForeignPrice(value: unknown, label = "단가", allowZero = false): Dec {
  const p = readDecimal(value, label);
  if (allowZero ? p.isNegative() : !p.greaterThan(0)) throw new InputError(zeroBoundMessage(label, allowZero));
  checkDigits(p, label, PRICE_SCALE, PRICE_INT_DIGITS);
  return p;
}

/** 원본 통화 금액: 0 이상(positive 면 0보다 큼), 통화 minor_unit 자리 이하 */
export function parseForeignAmount(value: unknown, minorUnit: number, label = "금액", positive = false): Dec {
  const a = readDecimal(value, label);
  if (positive ? !a.greaterThan(0) : a.isNegative()) throw new InputError(zeroBoundMessage(label, !positive));
  checkDigits(a, label, minorUnit, AMOUNT_INT_DIGITS);
  return a;
}

/** 환율(원본 통화 1 단위 = ? 원): 0보다 크고 소수 8자리 이하 */
export function parseFxRate(value: unknown, label = "환율"): Dec {
  const r = readDecimal(value, label);
  if (!r.greaterThan(0)) throw new InputError(zeroBoundMessage(label, false));
  checkDigits(r, label, FX_RATE_SCALE, FX_RATE_INT_DIGITS);
  return r;
}

/** 실제 원화 결제·입금액: 0 이상 정수(원) */
export function parseSettledKrw(value: unknown, label = "원화 결제액"): Dec {
  const k = readDecimal(value, label);
  if (k.isNegative()) throw new InputError(zeroBoundMessage(label, true));
  if (!k.isInteger()) throw new InputError(`${label}${josa(label, "은/는")} 정수로 입력해주세요.`);
  checkDigits(k, label, 0, SETTLED_INT_DIGITS);
  return k;
}

/** 값이 없으면(undefined·null·"") null */
function isAbsent(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

export function optional<T>(value: unknown, parse: (v: unknown) => T): T | null {
  return isAbsent(value) ? null : parse(value);
}

// ── 거래 당시 환율·결제액·수수료 ─────────────────────────────────────────
/**
 * 환율 출처(fx_source) 값. 입력 화면이 고른 방법이다.
 *   user         사용자가 직접 적음
 *   broker       증권사 거래내역의 값을 옮겨 적음
 *   naver_daily  네이버 일별 고시를 '불러오기'로 채움(src/lib/fx.ts findNaverFxRateOnDate — 저장하지 않는 조회)
 */
export const FX_SOURCES = ["user", "broker", "naver_daily"] as const;
export type FxSource = (typeof FX_SOURCES)[number];

export type TradeFx = {
  /** 거래 당시 환율(원본 1 단위 = ? 원), 모르면 null */
  fxRate: string | null;
  /** 실제 원화 결제액(원), 모르면 null */
  settledKrw: string | null;
  /** 수수료(원본 통화), 모르면 null */
  fee: string | null;
  /** 환율 출처, 환율이 없으면 null */
  fxSource: FxSource | null;
};

/** 요청의 fxRate·settledKrw·fee·fxSource 를 검증한다. 출처만 있고 환율이 없으면 거절, 환율만 있으면 출처 user. */
export function parseTradeFx(
  input: { fxRate?: unknown; settledKrw?: unknown; fee?: unknown; fxSource?: unknown },
  minorUnit: number
): TradeFx {
  const fxRate = optional(input.fxRate, (v) => parseFxRate(v));
  const settledKrw = optional(input.settledKrw, (v) => parseSettledKrw(v));
  const fee = optional(input.fee, (v) => parseForeignAmount(v, minorUnit, "수수료"));
  let fxSource: FxSource | null = null;
  if (!isAbsent(input.fxSource)) {
    if (typeof input.fxSource !== "string" || !(FX_SOURCES as readonly string[]).includes(input.fxSource)) {
      throw new InputError(`환율 출처는 ${FX_SOURCES.join(", ")} 중 하나여야 합니다.`);
    }
    if (fxRate === null) throw new InputError("환율 출처를 보내려면 환율도 함께 보내야 합니다.");
    fxSource = input.fxSource as FxSource;
  } else if (fxRate !== null) {
    fxSource = "user";
  }
  return {
    fxRate: fxRate === null ? null : toDecimalString(fxRate),
    settledKrw: settledKrw === null ? null : toDecimalString(settledKrw),
    fee: fee === null ? null : toDecimalString(fee),
    fxSource,
  };
}

export const NO_TRADE_FX: TradeFx = { fxRate: null, settledKrw: null, fee: null, fxSource: null };

/**
 * 체결금액(원본 통화, 수수료 제외)을 거래 당시 환율로 환산한 기준 통화 원가 — cost_basis.total_cost_at_trade_fx_krw 에
 * 더하는 몫. 기준 통화 자릿수로 한 번 반올림한다. 거래 환율을 모르면 null(모름 — 지어내지 않는다).
 * 손익 분리: 환율 손익 = C·R − Σ이 값, 수수료·기타 = 결제액 K − Σ이 값 (src/lib/valuation.ts).
 */
export function costAtTradeFx(amount: DecimalInput, fx: Pick<TradeFx, "fxRate">): string | null {
  if (fx.fxRate === null) return null;
  return toDecimalString(roundToMinorUnit(multiply(amount, fx.fxRate), BASE_CURRENCY.minorUnit));
}

// ── 옛 컬럼·새 컬럼에 쓸 값 ─────────────────────────────────────────────
/** 옛 INTEGER 컬럼(외화 행은 null)과 새 NUMERIC 컬럼(Decimal 문자열)에 쓸 값 */
export type WriteValue = { legacy: number | null; dec: string };

/** 외화 행의 값: 옛 컬럼은 NULL, 새 컬럼만 */
export function foreignValue(value: DecimalInput): WriteValue {
  return { legacy: null, dec: toDecimalString(value) };
}

/** 수량 × 단가를 통화 자릿수로 한 번 반올림한 외화 금액 */
export function foreignProduct(quantity: DecimalInput, price: DecimalInput, minorUnit: number): WriteValue {
  return foreignValue(roundToMinorUnit(parseDecimal(quantity).times(parseDecimal(price)), minorUnit));
}

// ── 보유 통화 정보 ─────────────────────────────────────────────────────
/**
 * 보유(또는 배당 행) 통화 정보. 조회 SQL 에서
 *   h.currency_code, (h.currency_code = mc_legacy_currency_code()) AS legacy, cur.minor_unit
 * 을 함께 읽는다. legacy 가 명시적으로 false 인 행만 외화로 본다(값이 없으면 지금처럼 원화로 본다).
 */
export type HoldingCurrency = { code: string | null; foreign: boolean; minorUnit: number };

export function readHoldingCurrency(row: Record<string, unknown> | undefined | null): HoldingCurrency {
  const foreign = row?.legacy === false;
  const minor = Number(row?.minor_unit ?? 0);
  return {
    code: typeof row?.currency_code === "string" ? row.currency_code : null,
    foreign,
    minorUnit: Number.isInteger(minor) && minor >= 0 ? minor : 0,
  };
}

/** 구버전 앱 보호: 외화 보유에 쓰는 요청은 보유 통화를 함께 보내야 한다. */
export function currencyEchoMatches(echo: unknown, currency: HoldingCurrency): boolean {
  return typeof echo === "string" && currency.code !== null && echo === currency.code;
}

export const LEGACY_CLIENT_FOREIGN_MESSAGE =
  "해외 종목은 이 앱 버전에서 수정할 수 없습니다. 앱을 최신 버전으로 업데이트해 주세요.";
