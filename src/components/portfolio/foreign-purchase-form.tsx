"use client";
// 외화 매수 기록(외화 입력이 열렸을 때만) — POST /api/purchases { date, currency, items[] }.
// 한 기록 안에는 같은 통화의 종목만 넣는다(통화를 먼저 고르고 그 통화 종목만 보인다 — 서버도 섞이면 400).
// 항목마다 수량(소수 8자리)·원본 통화 단가(소수 6자리)·수수료(원본 통화)·실제 원화 결제액(선택).
// 거래 당시 환율은 기록(같은 날) 하나로 받아 각 항목에 같이 보낸다. "그날 고시 환율 불러오기"는 404 면 채우지 않는다.
import { useMemo, useState } from "react";
import {
  DecimalField,
  EMPTY_FX,
  fxAfterContextChange,
  FIELD_ERROR_STATUS,
  firstDecimalFieldError,
  focusField,
  FX_RATE_DECIMALS,
  FxRateField,
  isPositiveDecimal,
  resolveFxForSubmit,
  STALE_FX_MESSAGE,
  todayKstDate,
  type FxInput,
} from "@/components/portfolio/foreign-inputs";
import { StatusLine } from "@/components/dashboard/status-line";
import type { CurrencyField } from "@/lib/currency-format";

export type ForeignHoldingOption = { id: string; code: string; name: string; currency: string };

type Row = { key: number; holdingId: string; quantity: string; price: string; fee: string; settledKrw: string };

let rowSeq = 0;
const emptyRow = (): Row => ({ key: ++rowSeq, holdingId: "", quantity: "", price: "", fee: "", settledKrw: "" });

export function ForeignPurchaseForm({
  holdings,
  currencies,
  onSaved,
}: {
  holdings: ForeignHoldingOption[];
  currencies: CurrencyField[];
  onSaved: () => void;
}) {
  const currencyCodes = useMemo(() => [...new Set(holdings.map((h) => h.currency))].sort(), [holdings]);
  const [currency, setCurrency] = useState(currencyCodes[0] ?? "");
  const [date, setDate] = useState(todayKstDate());
  // 불러온 환율은 (통화, 날짜)를 함께 기록한다 — 날짜·통화가 바뀌면 지우고, 저장 직전에 다시 대조한다
  const [fx, setFx] = useState<FxInput>(EMPTY_FX);
  const [rows, setRows] = useState<Row[]>([emptyRow()]);
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const options = holdings.filter((h) => h.currency === currency);
  const minor = currencies.find((c) => c.code === currency)?.minor_unit ?? 2;

  const update = (key: number, patch: Partial<Row>) => setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  async function submit() {
    if (saving) return;
    const filled = rows.filter((r) => r.holdingId);
    if (filled.length === 0) {
      setStatus({ ok: false, message: "종목을 골라 주세요." });
      return;
    }
    // 소수 자릿수 초과·꼴이 틀린 값은 고쳐 보내지 않고 막는다(칸 아래에도 같은 오류가 보인다)
    const decimalError = firstDecimalFieldError([
      ["fp-fx-rate", "거래 당시 환율", fx.rate, FX_RATE_DECIMALS],
      ...filled.flatMap((r) => [
        [`fp-qty-${r.key}`, "수량", r.quantity, 8] as const,
        [`fp-price-${r.key}`, "단가", r.price, 6] as const,
        [`fp-fee-${r.key}`, "수수료", r.fee, minor] as const,
        [`fp-settled-${r.key}`, "실제 원화 결제액", r.settledKrw, 0] as const,
      ]),
    ]);
    if (decimalError) {
      // 같은 오류가 칸 아래에 보이므로 상태 줄은 짧은 안내만, 포커스는 첫 오류 칸으로
      setStatus({ ok: false, message: FIELD_ERROR_STATUS });
      focusField(decimalError.id);
      return;
    }
    if (filled.some((r) => !isPositiveDecimal(r.quantity) || !isPositiveDecimal(r.price))) {
      setStatus({ ok: false, message: `수량과 단가(${currency})는 0보다 커야 합니다.` });
      return;
    }
    const tradeFx = resolveFxForSubmit(fx, currency, date);
    if (tradeFx === "stale") {
      setStatus({ ok: false, message: STALE_FX_MESSAGE });
      return;
    }
    setSaving(true);
    setStatus(null);
    try {
      const items = filled.map((r) => ({
        holdingId: r.holdingId,
        quantity: r.quantity,
        price: r.price,
        ...(r.fee ? { fee: r.fee } : {}),
        ...(r.settledKrw ? { settledKrw: r.settledKrw } : {}),
        ...(tradeFx ? { fxRate: tradeFx.rate, fxSource: tradeFx.source } : {}),
      }));
      const res = await fetch("/api/purchases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, currency, items }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setStatus({ ok: false, message: String(data?.error ?? "매수 기록을 저장하지 못했습니다.") });
        return;
      }
      setRows([emptyRow()]);
      setFx(EMPTY_FX);
      setStatus({ ok: true, message: "외화 매수를 기록했습니다." });
      onSaved();
    } catch {
      setStatus({ ok: false, message: "매수 기록을 저장하지 못했습니다." });
    } finally {
      setSaving(false);
    }
  }

  if (currencyCodes.length === 0) return null;

  return (
    <section className="space-y-3 border border-hairline bg-surface p-5 shadow-card dark:border-zinc-800" data-testid="foreign-purchase-form">
      <h2 className="text-base font-bold tracking-tight text-ink">해외 종목 매수 기록</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="fp-currency" className="mb-1 block text-xs font-semibold text-ink-mute">통화 (한 기록에 한 통화)</label>
          <select
            id="fp-currency"
            value={currency}
            onChange={(e) => {
              setCurrency(e.target.value);
              setRows([emptyRow()]);
              setFx(EMPTY_FX);
            }}
            className="h-11 w-full border border-hairline bg-surface px-3 text-sm text-ink dark:border-zinc-700"
          >
            {currencyCodes.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="fp-date" className="mb-1 block text-xs font-semibold text-ink-mute">매수일</label>
          <input id="fp-date" type="date" value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setFx((prev) => fxAfterContextChange(prev, { currency, date: e.target.value }, false));
            }}
            className="h-11 w-full border border-hairline bg-surface px-3 text-sm tabular-nums text-ink dark:border-zinc-700" />
        </div>
      </div>
      <FxRateField idPrefix="fp" currency={currency} date={date} value={fx} onChange={setFx} />

      {rows.map((r, index) => (
        <div key={r.key} className="space-y-2 border-t border-hairline pt-3 dark:border-zinc-800">
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <label htmlFor={`fp-holding-${r.key}`} className="mb-1 block text-xs font-semibold text-ink-mute">종목 {index + 1}</label>
              <select id={`fp-holding-${r.key}`} value={r.holdingId} onChange={(e) => update(r.key, { holdingId: e.target.value })}
                className="h-11 w-full border border-hairline bg-surface px-3 text-sm text-ink dark:border-zinc-700">
                <option value="">종목 선택</option>
                {options.map((h) => (
                  <option key={h.id} value={h.id}>{h.name} ({h.code})</option>
                ))}
              </select>
            </div>
            {rows.length > 1 && (
              <button type="button" onClick={() => setRows((prev) => prev.filter((x) => x.key !== r.key))}
                className="h-11 shrink-0 border border-hairline px-3 text-xs font-semibold text-ink-mute dark:border-zinc-700">
                빼기
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <DecimalField id={`fp-qty-${r.key}`} label="수량" hint="소수 8자리" value={r.quantity} onChange={(v) => update(r.key, { quantity: v })} maxDecimals={8} />
            <DecimalField id={`fp-price-${r.key}`} label={`단가 (${currency})`} value={r.price} onChange={(v) => update(r.key, { price: v })} maxDecimals={6} />
            <DecimalField id={`fp-fee-${r.key}`} label={`수수료 (${currency})`} hint="선택" value={r.fee} onChange={(v) => update(r.key, { fee: v })} maxDecimals={minor} />
            <DecimalField id={`fp-settled-${r.key}`} label="실제 원화 결제액" hint="선택" value={r.settledKrw} onChange={(v) => update(r.key, { settledKrw: v })} maxDecimals={0} />
          </div>
        </div>
      ))}
      <button type="button" onClick={() => setRows((prev) => [...prev, emptyRow()])}
        className="h-10 w-full border border-dashed border-hairline text-xs font-semibold text-ink-mute dark:border-zinc-700">
        같은 통화 종목 더하기
      </button>
      <p className="text-xs text-ink-mute">환율·결제액·수수료를 모르면 비워 두세요. 비운 값은 &quot;알 수 없음&quot;으로 남고 지어내 채우지 않습니다.</p>
      <button type="button" onClick={submit} disabled={saving}
        className="h-11 w-full bg-brand text-sm font-semibold text-white hover:bg-brand-deep disabled:opacity-50">
        {saving ? "저장 중…" : "매수 기록 저장"}
      </button>
      {status && <StatusLine ok={status.ok} message={status.message} />}
    </section>
  );
}
