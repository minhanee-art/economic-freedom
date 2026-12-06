"use client";
// 외화 입력 공용 조각 — 소수 입력 검사(값을 고치지 않고 오류로 막는다), 거래 당시(지급일) 환율 입력 + "그날 고시 환율 불러오기".
// 외화 입력 화면은 서버 플래그(foreign_writes_enabled)가 켜졌을 때만 보인다(부르는 쪽이 확인한다).
// 값은 문자열 그대로 서버에 보낸다(Decimal 문자열) — 화면에서 반올림·환산 계산을 하지 않는다.
import { useEffect, useRef, useState } from "react";
import { formatFxAsOf } from "@/lib/currency-format";
import { josa } from "@/lib/josa";

/**
 * 소수 입력 검사 — 앱 mobile/src/utils/records.ts 의 parseDecimalInput 과 같은 규칙.
 * 쉼표·공백을 지우고 "123", "0.5", "12.3456" 꼴만 받는다. 끝의 0 은 자릿수에 세지 않는다("1000.00" 은 정수).
 * 입력값을 고쳐 받지 않는다 — 자릿수를 넘거나 꼴이 틀리면 오류로 돌려준다(조용히 자르지 않는다).
 */
export type DecimalCheck = { ok: true; value: string } | { ok: false; reason: "empty" | "format" | "decimals" | "zero" | "negative" };

export function parseDecimalInput(value: string, maxDecimals: number, options: { allowZero?: boolean } = {}): DecimalCheck {
  const text = value.replace(/[,\s]/g, "");
  if (!text) return { ok: false, reason: "empty" };
  // 음수("-5")는 꼴이 틀린 것과 따로 본다 — "숫자로 입력해주세요"가 아니라 0 이상(또는 0보다 큼) 안내가 맞다.
  if (/^-\d/.test(text)) return { ok: false, reason: "negative" };
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text);
  if (!match) return { ok: false, reason: "format" };
  const frac = (match[2] ?? "").replace(/0+$/, "");
  if (frac.length > maxDecimals) return { ok: false, reason: "decimals" };
  const int = match[1].replace(/^0+(?=\d)/, "");
  const normalized = frac ? `${int}.${frac}` : int;
  if (!options.allowZero && /^0+$/.test(int) && !frac) return { ok: false, reason: "zero" };
  return { ok: true, value: normalized };
}

/**
 * parseDecimalInput 실패 사유를 사용자 문구로(서버 문구와 같은 말투). 조사는 josa 로 고른다.
 * allowZero: 0 을 허용하는 칸이면 음수는 "0 이상으로", 0 불가 칸이면 "0보다 커야 합니다."
 */
export function decimalInputError(label: string, check: DecimalCheck, maxDecimals: number, allowZero = true): string | null {
  if (check.ok) return null;
  if (check.reason === "empty") return `${label}${josa(label, "을/를")} 입력해주세요.`;
  if (check.reason === "decimals") {
    return maxDecimals === 0
      ? `${label}${josa(label, "은/는")} 정수로 입력해주세요.`
      : `${label}${josa(label, "은/는")} 소수 ${maxDecimals}자리까지 입력할 수 있습니다.`;
  }
  if (check.reason === "zero") return `${label}${josa(label, "은/는")} 0보다 커야 합니다.`;
  if (check.reason === "negative") {
    return allowZero ? `${label}${josa(label, "은/는")} 0 이상으로 입력해주세요.` : `${label}${josa(label, "은/는")} 0보다 커야 합니다.`;
  }
  return `${label}${josa(label, "은/는")} 숫자로 입력해주세요.`;
}

/** 환율 소수 자릿수(서버 NUMERIC(18,8)) */
export const FX_RATE_DECIMALS = 8;

/**
 * 입력 칸에서 표시용 문자(쉼표·공백)만 지운다. 숫자·점·그 밖의 글자는 그대로 둔다 — 값을 바꾸지 않고,
 * 틀린 입력은 decimalFieldError 가 칸 아래 오류로 보인다. (maxDecimals 는 예전 호출 모양을 위해 받기만 한다.)
 */
export function sanitizeDecimal(raw: string, maxDecimals?: number): string {
  void maxDecimals;
  return raw.replace(/[,\s]/g, "");
}

/** "단가 (USD)" → "단가": 오류 문구에 쓸 칸 이름 */
function fieldName(label: string): string {
  return label.replace(/\s*\([^)]*\)\s*$/, "").trim() || label;
}

/**
 * 칸 아래 오류. 비어 있으면 없음(필수 여부는 폼이 따로 본다), 0 도 여기서는 허용(0보다 큰지도 폼이 본다).
 * 꼴이 틀리거나(점 둘 이상 등) 소수 자릿수를 넘으면(0 이면 정수만), 음수면 문구를 돌려준다.
 * allowZero=false 인 칸(수량·단가·환율)은 음수 문구를 "0보다 커야 합니다."로 맞춘다.
 */
export function decimalFieldError(label: string, value: string, maxDecimals: number, allowZero = true): string | null {
  if (!value.trim()) return null;
  return decimalInputError(fieldName(label), parseDecimalInput(value, maxDecimals, { allowZero: true }), maxDecimals, allowZero);
}

/** 제출 직전 검사: [라벨, 값, 소수 자릿수] 중 첫 오류 문구(없으면 null). 오류가 있으면 저장하지 않는다. */
export function firstDecimalError(fields: ReadonlyArray<readonly [label: string, value: string, maxDecimals: number]>): string | null {
  for (const [label, value, maxDecimals] of fields) {
    const error = decimalFieldError(label, value, maxDecimals);
    if (error) return error;
  }
  return null;
}

/**
 * 칸 id 와 함께 첫 오류를 찾는다: [칸 id, 라벨, 값, 소수 자릿수]. 칸 아래에도 같은 문구가 보이므로,
 * 폼은 상태 줄에 FIELD_ERROR_STATUS 만 두고 그 칸으로 포커스를 옮긴다(같은 문구를 두 번 읽히지 않는다).
 */
export function firstDecimalFieldError(
  fields: ReadonlyArray<readonly [id: string, label: string, value: string, maxDecimals: number]>,
): { id: string; message: string } | null {
  for (const [id, label, value, maxDecimals] of fields) {
    const message = decimalFieldError(label, value, maxDecimals);
    if (message) return { id, message };
  }
  return null;
}

/** 칸 아래 오류가 이미 보이는 제출 실패에서 상태 줄에 남기는 짧은 안내 */
export const FIELD_ERROR_STATUS = "빨간 안내가 있는 칸을 고쳐 주세요.";

/** id 로 입력 칸에 포커스를 옮긴다(없으면 아무 일도 하지 않는다) */
export function focusField(id: string): void {
  document.getElementById(id)?.focus();
}

/** 입력 문자열이 0보다 큰 수인지 */
export function isPositiveDecimal(value: string): boolean {
  if (!/^\d+(\.\d+)?$/.test(value.trim())) return false;
  return Number(value) > 0;
}

/** 서버 fx_source 값: user = 직접 입력, naver_daily = "그날 고시 환율 불러오기"로 채움 */
export type FxSource = "user" | "naver_daily";

/**
 * 환율 입력값. 불러온 값(naver_daily)은 어느 (통화, 날짜)의 고시인지 함께 들고 다닌다 — 날짜·통화가 바뀐 뒤
 * 다른 날·다른 통화의 고시가 그 출처로 저장되지 않게 저장 직전에 다시 대조한다(resolveFxForSubmit).
 */
export type FxInput = { rate: string; source: FxSource; currency: string | null; date: string | null };
export const EMPTY_FX: FxInput = { rate: "", source: "user", currency: null, date: null };

/** 직접 입력한 값(출처 user) */
export function manualFx(rate: string): FxInput {
  return { rate, source: "user", currency: null, date: null };
}

/**
 * 날짜·통화가 바뀌었을 때의 환율 입력값: 불러온 값은 지운다. 통화가 바뀌면 직접 입력값도 다른 통화 기준이라 지운다.
 * 같은 날짜·통화면 그대로.
 */
export function fxAfterContextChange(fx: FxInput, next: { currency: string; date: string }, currencyChanged: boolean): FxInput {
  if (currencyChanged) return EMPTY_FX;
  if (fx.source === "naver_daily" && (fx.currency !== next.currency || fx.date !== next.date)) return EMPTY_FX;
  return fx;
}

/**
 * 저장 직전 대조: 비어 있으면 null(보내지 않음), 불러온 값의 (통화, 날짜)가 지금 값과 다르면 "stale"(저장 막음),
 * 아니면 서버로 보낼 { rate, source }.
 */
export function resolveFxForSubmit(fx: FxInput, currency: string, date: string): { rate: string; source: FxSource } | null | "stale" {
  if (!fx.rate) return null;
  if (fx.source === "naver_daily" && (fx.currency !== currency || fx.date !== date)) return "stale";
  return { rate: fx.rate, source: fx.source };
}

export const STALE_FX_MESSAGE = "환율을 불러온 뒤 날짜나 통화가 바뀌었습니다. 환율을 다시 불러오거나 직접 입력해 주세요.";

type FxRateFieldProps = {
  /** 원본 통화(환율 기준 통화) */
  currency: string;
  /** 거래일·지급일(YYYY-MM-DD) */
  date: string;
  value: FxInput;
  onChange: (value: FxInput) => void;
  label?: string;
  idPrefix: string;
};

/**
 * 거래 당시 환율 입력. "그날 고시 환율 불러오기"는 GET /api/fx/rate?base=&date= 로 그날 고시를 채운다(출처 naver_daily,
 * 그 통화·날짜를 함께 기록). 그날 고시가 없으면(404)·실패하면 이전에 불러온 값을 지우고, 가장 가까운 이전 고시일은
 * 참고로만 보인다(채우지 않는다). 직접 고친 값은 출처 user.
 */
export function FxRateField({ currency, date, value, onChange, label = "거래 당시 환율", idPrefix }: FxRateFieldProps) {
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState("");
  const inputId = `${idPrefix}-fx-rate`;
  // 늦게 도착한 이전 조회 응답을 버리기 위한 장치: 요청 번호(직접 입력·새 조회·날짜/통화 변경 때 올린다),
  // 지금 날짜·통화, 진행 중 요청의 AbortController.
  const requestSeq = useRef(0);
  const latest = useRef({ currency, date });
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => {
    latest.current = { currency, date };
    // 날짜·통화가 바뀌면 진행 중 조회는 더 이상 쓸모가 없다
    requestSeq.current += 1;
    inFlight.current?.abort();
    inFlight.current = null; // 그 요청의 finally 가 로딩 표시를 끈다
  }, [currency, date]);
  useEffect(() => () => inFlight.current?.abort(), []);
  const clearLoaded = () => {
    if (value.source === "naver_daily") onChange(EMPTY_FX);
  };

  async function load() {
    if (!date) {
      setNote("날짜를 먼저 정해 주세요.");
      return;
    }
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const seq = ++requestSeq.current;
    const asked = { currency, date };
    // 응답이 왔을 때 이 요청이 아직 유효한지: 더 새 요청·직접 입력·날짜/통화 변경이 없었어야 한다
    const stillCurrent = () =>
      seq === requestSeq.current && latest.current.currency === asked.currency && latest.current.date === asked.date;
    setLoading(true);
    setNote("");
    try {
      const params = new URLSearchParams({ base: asked.currency, date: asked.date });
      const res = await fetch(`/api/fx/rate?${params}`, { signal: controller.signal });
      const data = await res.json().catch(() => null);
      if (!stillCurrent()) return;
      if (res.ok && typeof data?.rate === "string") {
        onChange({ rate: data.rate, source: "naver_daily", currency: asked.currency, date: asked.date });
        setNote(
          `${formatFxAsOf(data.rate_date) ?? data.rate_date} 고시값을 넣었습니다${data.provisional ? " (아직 확정 전 값 — 바뀔 수 있습니다)" : ""}.`
        );
      } else if (res.status === 404) {
        clearLoaded();
        const prev = typeof data?.nearest_previous_date === "string" ? data.nearest_previous_date : null;
        setNote(
          prev
            ? `${date} 에는 고시 환율이 없습니다. 가장 가까운 이전 고시일은 ${prev} 입니다(참고 — 자동으로 넣지 않습니다).`
            : `${date} 에는 고시 환율이 없습니다. 직접 입력해 주세요.`
        );
      } else {
        clearLoaded();
        setNote(String(data?.error ?? "환율을 불러오지 못했습니다. 직접 입력해 주세요."));
      }
    } catch {
      if (!stillCurrent()) return;
      clearLoaded();
      setNote("환율을 불러오지 못했습니다. 직접 입력해 주세요.");
    } finally {
      // 이 요청이 마지막 요청이거나(끝남) 날짜·통화 변경·직접 입력으로 취소됐으면 로딩 표시를 끈다.
      // 더 새 조회가 진행 중이면 그대로 둔다.
      if (inFlight.current === controller || inFlight.current === null) {
        setLoading(false);
        if (inFlight.current === controller) inFlight.current = null;
      }
    }
  }

  const stale = value.source === "naver_daily" && (value.currency !== currency || value.date !== date);
  const rateError = decimalFieldError(label, value.rate, FX_RATE_DECIMALS);
  return (
    <div>
      <label htmlFor={inputId} className="mb-1 block text-xs font-semibold text-ink-mute">
        {label} <span className="font-normal">(1 {currency} = ? 원, 선택)</span>
      </label>
      <div className="flex gap-2">
        <input
          id={inputId}
          inputMode="decimal"
          value={value.rate}
          aria-invalid={rateError ? true : undefined}
          aria-describedby={rateError ? `${inputId}-error` : undefined}
          onChange={(e) => {
            // 직접 고친 값은 진행 중 조회가 덮어쓰지 않는다
            requestSeq.current += 1;
            inFlight.current?.abort();
            inFlight.current = null;
            setLoading(false);
            onChange(manualFx(sanitizeDecimal(e.target.value)));
          }}
          placeholder="모르면 비워 두세요"
          className="h-11 min-w-0 flex-1 border border-hairline bg-surface px-3 text-sm tabular-nums text-ink outline-none focus:border-brand dark:border-zinc-700"
        />
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="h-11 shrink-0 border border-hairline bg-surface px-3 text-xs font-semibold text-ink hover:bg-canvas-soft disabled:opacity-50 dark:border-zinc-700"
        >
          {loading ? "불러오는 중" : "그날 고시 환율 불러오기"}
        </button>
      </div>
      {rateError && (
        <p id={`${inputId}-error`} className="mt-1 text-xs font-semibold text-caution" role="alert">
          {rateError}
        </p>
      )}
      {stale ? (
        <p className="mt-1 text-xs font-semibold text-caution" role="status" data-testid={`${idPrefix}-fx-stale`}>
          {STALE_FX_MESSAGE}
        </p>
      ) : note ? (
        <p className="mt-1 text-xs text-ink-mute" role="status" data-testid={`${idPrefix}-fx-note`}>
          {note}
        </p>
      ) : null}
    </div>
  );
}

/** 라벨 + 소수 입력 한 칸 */
export function DecimalField({
  id,
  label,
  hint,
  value,
  onChange,
  maxDecimals,
  placeholder,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  maxDecimals: number;
  placeholder?: string;
}) {
  const error = decimalFieldError(label, value, maxDecimals);
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-ink-mute">
        {label} {hint && <span className="font-normal">({hint})</span>}
      </label>
      <input
        id={id}
        inputMode={maxDecimals > 0 ? "decimal" : "numeric"}
        value={value}
        onChange={(e) => onChange(sanitizeDecimal(e.target.value))}
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className="h-11 w-full border border-hairline bg-surface px-3 text-sm tabular-nums text-ink outline-none focus:border-brand dark:border-zinc-700"
      />
      {error && (
        <p id={`${id}-error`} className="mt-1 text-xs font-semibold text-caution" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** 오늘(한국 날짜) YYYY-MM-DD */
export function todayKstDate(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
}

export function newRequestKey(): string {
  return `web-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
}

/**
 * 같은 날 추가(mode "add")의 requestKey. 한 번의 입력 작업 동안 유지해야 응답을 못 받고 다시 보내도 중복 저장되지 않는다.
 * 마지막으로 보낸 입력의 직렬화 문자열 전체를 기억해, 같으면 같은 키(재시도), 다르면 새 무작위 키를 만든다
 * (해시를 쓰지 않는다 — 해시 충돌이면 다른 입력이 같은 키를 받는다). 저장에 성공하면 reset() 으로 잊는다.
 * 서버 형식: 영문·숫자·._:- 1~100자.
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

/** 컴포넌트에서 쓰는 RequestKeyTracker(렌더 사이 유지) */
export function useRequestKeyTracker(): RequestKeyTracker {
  const [tracker] = useState(() => new RequestKeyTracker());
  return tracker;
}
