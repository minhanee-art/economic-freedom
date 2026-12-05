"use client";
// 다중 통화 화면 공용 — 원본 통화 보기 전환, 손익 3분할(주가/환율/수수료·기타), 환율 기준·누락 표시.
//
// 원칙(docs/multi-currency-api.md)
// - 기본은 원화. "원본 통화 보기"는 종목별 원본 통화(원화 종목은 원화, 외화 종목은 그 통화)로 보인다 — 전체 환산이 아니다.
// - 숫자는 서버 값만 표시한다. null 은 "알 수 없음"(0 으로 그리지 않는다).
// - 외화 보유가 없으면 토글·분리 줄·환율 안내는 아무것도 그리지 않는다(기존 원화 화면 그대로).
import { createContext, useContext, useState, type ReactNode } from "react";
import {
  formatFxAsOf,
  formatMoney,
  formatMoneyOrUnknown,
  UNKNOWN_LABEL,
  type CurrencyField,
} from "@/lib/currency-format";
import { pnlTextClass } from "@/lib/utils";
import type { HoldingValuationFields } from "@/lib/valuation";

export type CurrencyMode = "base" | "original";

type MoneyContextValue = {
  baseCurrency: string;
  currencies: CurrencyField[];
  mode: CurrencyMode;
  setMode: (mode: CurrencyMode) => void;
  foreignWritesEnabled: boolean;
};

const MoneyContext = createContext<MoneyContextValue>({
  baseCurrency: "KRW",
  currencies: [],
  mode: "base",
  setMode: () => {},
  foreignWritesEnabled: false,
});

export function MoneyProvider({
  children,
  currencies = [],
  baseCurrency = "KRW",
  foreignWritesEnabled = false,
}: {
  children?: ReactNode;
  currencies?: CurrencyField[];
  baseCurrency?: string;
  foreignWritesEnabled?: boolean;
}) {
  const [mode, setMode] = useState<CurrencyMode>("base");
  return (
    <MoneyContext.Provider value={{ baseCurrency, currencies, mode, setMode, foreignWritesEnabled }}>{children}</MoneyContext.Provider>
  );
}

export function useMoney() {
  return useContext(MoneyContext);
}

/** 외화 보유인지(서버 평가가 있고 통화가 기준 통화가 아님) */
export function isForeignValuation(v: HoldingValuationFields | null | undefined, baseCurrency = "KRW"): v is HoldingValuationFields {
  return Boolean(v && v.currency_code && v.currency_code !== baseCurrency);
}

/** 원화 보기 / 원본 통화 보기 전환. show 가 false(외화 보유 없음)면 그리지 않는다. */
export function CurrencyModeToggle({ show }: { show: boolean }) {
  const { mode, setMode } = useMoney();
  if (!show) return null;
  const option = (value: CurrencyMode, label: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={mode === value}
      onClick={() => setMode(value)}
      className={`min-h-9 px-3 text-xs font-semibold transition-colors ${
        mode === value ? "bg-ink text-white dark:bg-zinc-100 dark:text-zinc-900" : "bg-surface text-ink-mute hover:bg-canvas-soft"
      }`}
    >
      {label}
    </button>
  );
  return (
    <div role="radiogroup" aria-label="금액 표시 통화" className="inline-flex border border-hairline dark:border-zinc-700" data-testid="currency-mode">
      {option("base", "원화로 보기")}
      {option("original", "원본 통화로 보기")}
    </div>
  );
}

/** 금액 하나: 서버가 준 통화·자릿수로. null 이면 "알 수 없음" */
export function Money({
  value,
  currency,
  signed = false,
  className = "",
}: {
  value: string | number | null | undefined;
  currency: string;
  signed?: boolean;
  className?: string;
}) {
  const { currencies } = useMoney();
  const unknown = value === null || value === undefined || value === "";
  return (
    <span className={`${className} ${unknown ? "text-ink-mute" : ""}`.trim()}>
      {formatMoneyOrUnknown(value, currency, currencies, { signed })}
    </span>
  );
}

type SplitParts = { price: number | null | undefined; fx: number | null | undefined; feeOther: number | null | undefined };

/**
 * 손익 3분할 줄: 주가 / 환율 / 수수료·기타(+면 비용이라 손익에서는 빼는 쪽 — "−" 로 보인다).
 * 값은 서버 기준 통화(원) 정수. null 은 "알 수 없음".
 */
export function PnlSplit({ parts, compact = false, testId }: { parts: SplitParts; compact?: boolean; testId?: string }) {
  const { baseCurrency, currencies } = useMoney();
  const fmt = (v: number | null | undefined) =>
    v === null || v === undefined ? UNKNOWN_LABEL : formatMoney(v, baseCurrency, currencies, { signed: true });
  // 수수료·기타는 비용(+)이므로 손익 방향으로 부호를 뒤집어 보인다
  const fee = parts.feeOther === null || parts.feeOther === undefined ? parts.feeOther : -parts.feeOther;
  const item = (label: string, value: number | null | undefined) => (
    <span className="whitespace-nowrap">
      <span className="text-ink-mute">{label} </span>
      <span className={`font-semibold tabular-nums ${value === null || value === undefined ? "text-ink-mute" : pnlTextClass(value)}`}>
        {fmt(value)}
      </span>
    </span>
  );
  return (
    <p className={`flex flex-wrap gap-x-3 gap-y-0.5 text-xs ${compact ? "leading-4" : ""}`} data-testid={testId ?? "pnl-split"}>
      {item("주가", parts.price)}
      {item("환율", parts.fx)}
      {item("수수료·기타", fee)}
    </p>
  );
}

/**
 * 환율 상태 한 줄: unavailable → "환율 없음", 오래됨(stale)·저장값(stored) → "○월 ○일 환율 기준". fresh·base 는 그리지 않는다.
 */
export function FxStatusNote({
  status,
  asOf,
  isStale,
  className = "",
}: {
  status: string | null | undefined;
  asOf: string | null | undefined;
  isStale: boolean | null | undefined;
  className?: string;
}) {
  if (!status || status === "base") return null;
  if (status === "unavailable") {
    return (
      <span className={`text-xs font-semibold text-caution ${className}`} data-testid="fx-note">
        환율 없음
      </span>
    );
  }
  if (!isStale && status === "fresh") return null;
  const label = formatFxAsOf(asOf);
  if (!label) return null;
  return (
    <span className={`text-xs text-ink-mute ${className}`} data-testid="fx-note">
      {label}
    </span>
  );
}
