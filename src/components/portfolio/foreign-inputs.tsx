"use client";
// 외화 입력 공용 조각 — 소수 입력 정리, 거래 당시(지급일) 환율 입력 + "그날 고시 환율 불러오기".
// 외화 입력 화면은 서버 플래그(foreign_writes_enabled)가 켜졌을 때만 보인다(부르는 쪽이 확인한다).
// 값은 문자열 그대로 서버에 보낸다(Decimal 문자열) — 화면에서 반올림·환산 계산을 하지 않는다.
import { useState } from "react";
import { formatFxAsOf } from "@/lib/currency-format";

/** 숫자와 소수점 하나만 남기고, 소수 자릿수를 maxDecimals 로 자른다(0 이면 정수만). */
export function sanitizeDecimal(raw: string, maxDecimals: number): string {
  const cleaned = raw.replace(/,/g, "").replace(/[^0-9.]/g, "");
  if (maxDecimals <= 0) return cleaned.replace(/\./g, "");
  const dot = cleaned.indexOf(".");
  if (dot < 0) return cleaned;
  const int = cleaned.slice(0, dot);
  const frac = cleaned.slice(dot + 1).replace(/\./g, "").slice(0, maxDecimals);
  return `${int}.${frac}`;
}

/** 입력 문자열이 0보다 큰 수인지 */
export function isPositiveDecimal(value: string): boolean {
  if (!/^\d+(\.\d+)?$/.test(value.trim())) return false;
  return Number(value) > 0;
}

export type FxSource = "user" | "naver_daily";

type FxRateFieldProps = {
  /** 원본 통화(환율 기준 통화) */
  currency: string;
  /** 거래일·지급일(YYYY-MM-DD) */
  date: string;
  value: string;
  onChange: (value: string, source: FxSource) => void;
  label?: string;
  idPrefix: string;
};

/**
 * 거래 당시 환율 입력. "그날 고시 환율 불러오기"는 GET /api/fx/rate?base=&date= 로 그날 고시를 채운다.
 * 그날 고시가 없으면(404) 가장 가까운 이전 고시일을 참고로만 보이고 값은 채우지 않는다.
 */
export function FxRateField({ currency, date, value, onChange, label = "거래 당시 환율", idPrefix }: FxRateFieldProps) {
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState("");
  const inputId = `${idPrefix}-fx-rate`;

  async function load() {
    if (!date) {
      setNote("날짜를 먼저 정해 주세요.");
      return;
    }
    setLoading(true);
    setNote("");
    try {
      const params = new URLSearchParams({ base: currency, date });
      const res = await fetch(`/api/fx/rate?${params}`);
      const data = await res.json().catch(() => null);
      if (res.ok && typeof data?.rate === "string") {
        onChange(data.rate, "naver_daily");
        setNote(
          `${formatFxAsOf(data.rate_date) ?? data.rate_date} 고시값을 넣었습니다${data.provisional ? " (아직 확정 전 값 — 바뀔 수 있습니다)" : ""}.`
        );
      } else if (res.status === 404) {
        const prev = typeof data?.nearest_previous_date === "string" ? data.nearest_previous_date : null;
        setNote(
          prev
            ? `${date} 에는 고시 환율이 없습니다. 가장 가까운 이전 고시일은 ${prev} 입니다(참고 — 자동으로 넣지 않습니다).`
            : `${date} 에는 고시 환율이 없습니다. 직접 입력해 주세요.`
        );
      } else {
        setNote(String(data?.error ?? "환율을 불러오지 못했습니다. 직접 입력해 주세요."));
      }
    } catch {
      setNote("환율을 불러오지 못했습니다. 직접 입력해 주세요.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <label htmlFor={inputId} className="mb-1 block text-xs font-semibold text-ink-mute">
        {label} <span className="font-normal">(1 {currency} = ? 원, 선택)</span>
      </label>
      <div className="flex gap-2">
        <input
          id={inputId}
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(sanitizeDecimal(e.target.value, 8), "user")}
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
      {note && (
        <p className="mt-1 text-xs text-ink-mute" role="status" data-testid={`${idPrefix}-fx-note`}>
          {note}
        </p>
      )}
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
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-ink-mute">
        {label} {hint && <span className="font-normal">({hint})</span>}
      </label>
      <input
        id={id}
        inputMode={maxDecimals > 0 ? "decimal" : "numeric"}
        value={value}
        onChange={(e) => onChange(sanitizeDecimal(e.target.value, maxDecimals))}
        placeholder={placeholder}
        className="h-11 w-full border border-hairline bg-surface px-3 text-sm tabular-nums text-ink outline-none focus:border-brand dark:border-zinc-700"
      />
    </div>
  );
}

/** 오늘(한국 날짜) YYYY-MM-DD */
export function todayKstDate(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
}
