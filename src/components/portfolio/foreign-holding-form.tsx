"use client";
// 해외 종목 추가(외화 입력이 열렸을 때만) — 검색에서 고른 종목을 서버에 등록(POST /api/instruments)하고,
// 원본 통화 수량(소수 8자리)·평단(소수 6자리)·거래 당시 환율·실제 원화 결제액·수수료로 보유를 만든다(POST /api/holdings).
// 통화·현재가는 서버가 출처에서 확인한 값을 쓴다. 값은 문자열 그대로 보낸다.
// childId 를 주면 자녀 계좌 보유(POST /api/children/:id/holdings {instrumentId, shares, avgPrice, name?})로 저장한다 —
// 자녀 보유는 목표 비중·거래 당시 환율·결제액·수수료를 저장하지 않으므로 그 입력은 보이지 않는다(지어내 보내지 않는다).
import { useEffect, useState } from "react";
import { formatMoney } from "@/lib/currency-format";
import { useMoney } from "@/components/portfolio/money";
import {
  DecimalField,
  EMPTY_FX,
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

type Instrument = { id: string; ticker: string; name: string; currency: string; market: string; assetType: string | null };

/** 자녀 계좌 해외 보유 추가 요청 — 수량·평단은 입력 문자열 그대로(서버가 Decimal 로 검증). 수량이 없으면 0, 평단은 보내지 않는다. */
export function buildChildForeignHoldingRequest(
  childId: string,
  input: { instrumentId: string; displayName: string; shares: string; avgPrice: string },
): { url: string; body: Record<string, unknown> } {
  const body: Record<string, unknown> = { instrumentId: input.instrumentId };
  const name = input.displayName.trim();
  if (name) body.name = name;
  if (isPositiveDecimal(input.shares)) {
    body.shares = input.shares;
    body.avgPrice = input.avgPrice;
  } else {
    body.shares = "0";
  }
  return { url: `/api/children/${encodeURIComponent(childId)}/holdings`, body };
}

export function ForeignHoldingForm({
  quoteCode,
  displayName,
  onAdded,
  childId,
}: {
  quoteCode: string;
  displayName: string;
  /** 저장 뒤. added 는 서버가 돌려준 보유 id·종목코드(내 보유 추가일 때 — 화면이 방금 추가한 종목을 찾는 데 쓴다) */
  onAdded: (name: string, added?: { id?: string; code?: string }) => void;
  /** 주면 이 자녀 계좌의 보유로 저장한다(선택 — 없으면 기존대로 내 보유) */
  childId?: string;
}) {
  const { currencies } = useMoney();
  const [instrument, setInstrument] = useState<Instrument | null>(null);
  const [quote, setQuote] = useState<{ price: string; currency: string } | null>(null);
  const [loadError, setLoadError] = useState("");
  const [shares, setShares] = useState("");
  const [avgPrice, setAvgPrice] = useState("");
  const [fx, setFx] = useState<FxInput>(EMPTY_FX);
  const [settledKrw, setSettledKrw] = useState("");
  const [fee, setFee] = useState("");
  const [targetPct, setTargetPct] = useState("");
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const today = todayKstDate();

  // 고른 종목을 서버에서 확인·등록한다 — 통화·표시 티커는 출처 응답에서 온다
  useEffect(() => {
    let alive = true;
    fetch("/api/instruments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quoteCode }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (!alive) return;
        if (!res.ok || !data?.instrument) {
          setLoadError(String(data?.error ?? "종목을 확인하지 못했습니다."));
          return;
        }
        setInstrument(data.instrument as Instrument);
        setQuote(data.quote ?? null);
      })
      .catch(() => alive && setLoadError("종목을 확인하지 못했습니다."));
    return () => {
      alive = false;
    };
  }, [quoteCode]);

  if (loadError) return <StatusLine ok={false} message={loadError} />;
  if (!instrument) return <p className="text-xs text-ink-mute">종목 확인 중…</p>;

  const currency = instrument.currency;
  const minor = currencies.find((c) => c.code === currency)?.minor_unit ?? 2;
  const hasShares = isPositiveDecimal(shares);

  async function submit() {
    if (saving || !instrument) return;
    if (childId !== undefined) {
      // 자녀 계좌 저장도 소수 자릿수 초과·꼴이 틀린 값은 고쳐 보내지 않고 막는다(수량·평단만 보낸다)
      const childDecimalError = firstDecimalFieldError([
        ["fh-shares", "보유수량", shares, 8],
        ["fh-avg", "평균단가", avgPrice, 6],
      ]);
      if (childDecimalError) {
        setStatus(FIELD_ERROR_STATUS);
        focusField(childDecimalError.id);
        return;
      }
      return submitChild(childId, instrument);
    }
    // 소수 자릿수 초과·꼴이 틀린 값은 고쳐 보내지 않고 막는다(칸 아래에도 같은 오류가 보인다)
    const decimalError = firstDecimalFieldError([
      ["fh-shares", "보유수량", shares, 8],
      ["fh-avg", "평균단가", avgPrice, 6],
      ["fh-target", "목표 비중", targetPct, 1],
      ...(hasShares
        ? ([
            ["fh-fx-rate", "거래 당시 환율", fx.rate, FX_RATE_DECIMALS],
            ["fh-settled", "실제 원화 결제액", settledKrw, 0],
            ["fh-fee", "수수료", fee, minor],
          ] as const)
        : []),
    ]);
    if (decimalError) {
      setStatus(FIELD_ERROR_STATUS);
      focusField(decimalError.id);
      return;
    }
    const target = targetPct.trim() === "" ? 0 : Number(targetPct);
    if (!Number.isFinite(target) || target < 0 || target > 100) {
      setStatus("목표 비중은 0~100 사이로 입력해 주세요.");
      return;
    }
    if (hasShares && !isPositiveDecimal(avgPrice)) {
      setStatus(`보유수량이 있으면 평균단가(${currency})를 입력해 주세요.`);
      return;
    }
    // 보유 추가의 매수일은 오늘 — 불러온 뒤 날짜가 바뀌었으면(자정을 넘김) 저장하지 않는다
    const tradeFx = hasShares ? resolveFxForSubmit(fx, instrument.currency, todayKstDate()) : null;
    if (tradeFx === "stale") {
      setStatus(STALE_FX_MESSAGE);
      return;
    }
    setSaving(true);
    setStatus("");
    try {
      const body: Record<string, unknown> = { instrument_id: instrument.id, target_pct: target };
      if (hasShares) {
        body.shares = shares;
        body.avg_price = avgPrice;
        if (tradeFx) {
          body.fx_rate = tradeFx.rate;
          body.fx_source = tradeFx.source;
        }
        if (settledKrw) body.settled_krw = settledKrw;
        if (fee) body.fee = fee;
      }
      const res = await fetch("/api/holdings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setStatus(String(data?.error ?? "종목을 추가하지 못했습니다."));
        return;
      }
      const row = (data?.holding ?? data) as { id?: unknown; code?: unknown } | null;
      onAdded(instrument.name, {
        id: typeof row?.id === "string" ? row.id : undefined,
        code: typeof row?.code === "string" ? row.code : undefined,
      });
    } catch {
      setStatus("종목을 추가하지 못했습니다.");
    } finally {
      setSaving(false);
    }
  }

  async function submitChild(id: string, inst: Instrument) {
    if (hasShares && !isPositiveDecimal(avgPrice)) {
      setStatus(`보유수량이 있으면 평균단가(${currency})를 입력해 주세요.`);
      return;
    }
    setSaving(true);
    setStatus("");
    try {
      const { url, body } = buildChildForeignHoldingRequest(id, { instrumentId: inst.id, displayName, shares, avgPrice });
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setStatus(String(data?.error ?? "종목을 추가하지 못했습니다."));
        return;
      }
      onAdded(String(data?.name ?? inst.name));
    } catch {
      setStatus("종목을 추가하지 못했습니다.");
    } finally {
      setSaving(false);
    }
  }

  const forChild = childId !== undefined;

  return (
    <div className="space-y-3" data-testid="foreign-holding-form">
      <div className="grid gap-2 border border-hairline bg-surface p-3 text-xs sm:grid-cols-3 dark:border-zinc-800">
        <div>
          <p className="font-bold text-ink-mute">티커</p>
          <p className="mt-1 font-semibold tabular-nums text-ink">{instrument.ticker}</p>
        </div>
        <div>
          <p className="font-bold text-ink-mute">종목명</p>
          <p className="mt-1 font-semibold text-ink">{displayName || instrument.name}</p>
        </div>
        <div>
          <p className="font-bold text-ink-mute">현재가 ({currency})</p>
          <p className="mt-1 font-semibold tabular-nums text-ink">
            {quote && quote.currency === currency ? formatMoney(quote.price, currency, currencies) : "현재가 없음"}
          </p>
        </div>
      </div>
      <div className={forChild ? "grid grid-cols-1 gap-2 sm:grid-cols-2" : "grid grid-cols-1 gap-2 sm:grid-cols-3"}>
        <DecimalField id="fh-shares" label="보유수량" hint="소수 8자리까지" value={shares} onChange={setShares} maxDecimals={8} placeholder="0" />
        <DecimalField id="fh-avg" label={`평균단가 (${currency})`} hint="원본 통화" value={avgPrice} onChange={setAvgPrice} maxDecimals={6} placeholder="0" />
        {!forChild && (
          <DecimalField id="fh-target" label="목표 비중 (%)" value={targetPct} onChange={setTargetPct} maxDecimals={1} placeholder="0" />
        )}
      </div>
      {!forChild && hasShares && (
        <div className="space-y-2 border-t border-hairline pt-3 dark:border-zinc-800">
          <p className="text-xs text-ink-mute">
            아래는 선택 입력입니다. 모르면 비워 두세요 — 비우면 환율 손익·수수료가 &quot;알 수 없음&quot;으로 보입니다.
          </p>
          <FxRateField
            idPrefix="fh"
            currency={currency}
            date={today}
            value={fx}
            onChange={setFx}
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <DecimalField id="fh-settled" label="실제 원화 결제액 (원)" hint="선택" value={settledKrw} onChange={setSettledKrw} maxDecimals={0} />
            <DecimalField id="fh-fee" label={`수수료 (${currency})`} hint="선택" value={fee} onChange={setFee} maxDecimals={minor} />
          </div>
        </div>
      )}
      <button
        type="button"
        onClick={submit}
        disabled={saving}
        className="h-11 w-full border border-indigo-600 bg-indigo-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-indigo-700 disabled:cursor-wait disabled:opacity-70"
      >
        {saving ? "추가 중" : "해외 종목 추가"}
      </button>
      {status && <StatusLine ok={false} message={status} />}
    </div>
  );
}
