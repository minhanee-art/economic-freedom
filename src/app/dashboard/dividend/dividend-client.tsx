"use client";

import { josa } from "@/lib/josa";
import { LazyDividendBarChart } from "@/components/charts/lazy";
import { useEffect, useRef, useState, useMemo } from "react";
import { formatKRWFull, formatKRW, missingFields } from "@/lib/utils";
import { useConfirmDialog } from "@/components/dashboard/confirm-dialog";
import { InlineError, failureMessage } from "@/components/dashboard/inline-error";
import { EmojiLine, InfoTip } from "@/components/ui/info-tip";
import { formatIntegerInput, integerFieldError, IntegerFieldError, parseIntegerInput } from "@/components/portfolio/integer-input";
import { formatMoney, formatMoneyOrUnknown, formatQuantity, UNKNOWN_LABEL, type CurrencyField } from "@/lib/currency-format";
import {
  DecimalField,
  EMPTY_FX,
  firstDecimalError,
  FX_RATE_DECIMALS,
  fxAfterContextChange,
  FxRateField,
  isPositiveDecimal,
  useRequestKeyTracker,
  resolveFxForSubmit,
  STALE_FX_MESSAGE,
  type FxInput,
} from "@/components/portfolio/foreign-inputs";
import { UsDividendSuggest, type UsDividendSuggestionRow } from "./us-dividend-suggest";

export interface DividendHoldingOption {
  id: string;
  code: string;
  name: string;
  category: string;
  /** 옛 정수 수량(외화 보유는 null) */
  shares: number | null;
  /** 보유 통화(없으면 원화로 본다) */
  currency?: string;
  /** 원본 통화 수량(Decimal 문자열) */
  shares_dec?: string | null;
}
type HoldingOption = DividendHoldingOption;

export interface DividendListRow {
  id: string;
  holding_id: string;
  /** 옛 원화 금액(외화 배당은 null) */
  amount: number | null;
  date: string;
  memo: string | null;
  created_at: string;
  holding_name: string | null;
  holding_code: string | null;
  // ── 다중 통화 추가 필드(docs/multi-currency-api.md). 옛 POST 응답에는 없다 ──
  currency?: string;
  amount_dec?: string | null;
  basis?: string;
  gross_amount?: string | null;
  withholding_tax?: string | null;
  net_amount?: string | null;
  pay_fx_rate?: string | null;
  received_krw?: string | null;
  source?: string | null;
  amount_krw?: number | null;
  amount_krw_basis?: string | null;
}
type DividendRow = DividendListRow;

interface Props {
  holdings: HoldingOption[];
  initialDividends: DividendRow[];
  userId: string;
  /** 외화 배당 입력(세전·세후·지급일 환율)이 열렸는지 — 서버 플래그 */
  foreignWritesEnabled?: boolean;
  currencies?: CurrencyField[];
}

const BASE = "KRW";
/** 배당 한 건의 원화 금액: 새 필드(amount_krw)가 있으면 그 값(null = 알 수 없음), 없으면 옛 금액 */
function krwOf(d: DividendRow): number | null {
  return d.amount_krw !== undefined ? d.amount_krw : d.amount;
}
function isForeignRow(d: DividendRow): boolean {
  return Boolean(d.currency && d.currency !== BASE);
}
function isForeignHolding(h: HoldingOption | undefined): boolean {
  return Boolean(h?.currency && h.currency !== BASE);
}

const defaultDate = () => new Date().toISOString().split("T")[0];
const DATE_REQUIRED_MESSAGE = "날짜(지급일)를 입력해 주세요.";

/**
 * 미국 종목 배당 제안으로 채운 칸(어느 보유의 것인지와 함께). owned: 칸별로 '제안이 채운 뒤 사용자가 아직 손대지 않았는가'.
 * 값(문자열)으로 비교하지 않는다 — 사용자가 지우고 같은 값을 다시 쳐도 그 칸은 사용자 값이다.
 */
type SuggestField = "gross" | "date" | "memo";
type SuggestFill = { holdingId: string; owned: Record<SuggestField, boolean> };

export function DividendClient({ holdings, initialDividends, foreignWritesEnabled = false, currencies = [] }: Props) {
  const [dividends, setDividends] = useState(initialDividends);
  const [holdingId, setHoldingId] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(defaultDate);
  const [memo, setMemo] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [error, setError] = useState<{ message: string; retry?: () => void } | null>(null);
  const { confirm, dialog } = useConfirmDialog();
  // 외화 배당 입력값(문자열 그대로 서버에 보낸다)
  const [gross, setGross] = useState("");
  const [net, setNet] = useState("");
  const [payFx, setPayFx] = useState<FxInput>(EMPTY_FX);
  // 같은 날 추가(mode "add")의 요청 키 — 마지막으로 보낸 입력과 같으면 같은 키(응답 유실 뒤 재시도), 입력이 바뀌면
  // 새 무작위 키, 저장에 성공하면 잊는다(RequestKeyTracker).
  const requestKeys = useRequestKeyTracker();
  const [receivedKrw, setReceivedKrw] = useState("");
  const [addAsNew, setAddAsNew] = useState(false);
  const [fill, setFill] = useState<SuggestFill | null>(null);
  // 날짜(지급일) 없이 외화 배당을 저장하려 했을 때: 위 요약 오류와 함께 날짜 칸 아래에도 보이고 날짜 칸으로 포커스를 옮긴다
  // (소수 칸 오류와 같은 방식 — 칸 아래 안내 + 위 요약). 날짜를 넣으면 지운다.
  const [dateMissing, setDateMissing] = useState(false);
  const dateInputRef = useRef<HTMLInputElement>(null);
  // 날짜가 들어오면(직접 입력·제안·종목 변경으로 기본값 복원) 칸 아래 안내는 사라진다
  const showDateMissing = dateMissing && !date;
  // 제안으로 채운 값은 그 보유의 값이다 — 종목이 바뀌거나 계좌가 바뀌면(목록이 새로 와 종목 선택이 풀린다) 지운다.
  // 단, 채운 뒤 사용자가 한 번이라도 편집한 칸은 사용자 값이라 남긴다: 기존 화면도 종목을 바꿀 때 사용자가 친 금액·날짜·메모는 두고
  // 다른 통화 기준인 환율만 지운다(아래 select onChange). 렌더 중 조정(이전 값과 비교) 방식이라 effect 를 쓰지 않는다.
  if (fill && fill.holdingId !== holdingId) {
    setFill(null);
    if (fill.owned.gross) setGross("");
    if (fill.owned.date) {
      const nextDate = defaultDate();
      setDate(nextDate);
      setPayFx((prev) => fxAfterContextChange(prev, { currency: holdings.find((h) => h.id === holdingId)?.currency ?? "", date: nextDate }, false));
    }
    if (fill.owned.memo) setMemo("");
  }
  /** 사용자가 칸을 편집하면 그 칸은 더 이상 제안 값이 아니다 */
  const userEdited = (field: SuggestField) => setFill((f) => (f && f.owned[field] ? { ...f, owned: { ...f.owned, [field]: false } } : f));
  const selectedHolding = holdings.find((h) => h.id === holdingId);
  const foreignSelected = isForeignHolding(selectedHolding);
  // 같은 종목·같은 날 기록이 이미 있을 때만 "새 기록으로 추가"를 고를 수 있다(없으면 기존 화면 그대로)
  const sameDayExists = Boolean(holdingId) && dividends.some((d) => d.holding_id === holdingId && d.date === date);

  useEffect(() => {
    setDividends(initialDividends);
    setHoldingId("");
  }, [initialDividends]);

  // 요약 계산
  // 합계는 원화 금액을 아는 배당만 더한다. 모르는 외화 배당이 있으면 "일부 배당 환율 없음"을 함께 보인다.
  const totalAmount = dividends.reduce((s, d) => s + (krwOf(d) ?? 0), 0);
  const thisYear = new Date().getFullYear();
  const yearAmount = dividends
    .filter((d) => d.date.startsWith(String(thisYear)))
    .reduce((s, d) => s + (krwOf(d) ?? 0), 0);
  const unknownKrwCount = dividends.filter((d) => krwOf(d) === null).length;

  // 월별 차트 데이터
  const monthlyData = useMemo(() => {
    const map = new Map<string, number>();
    dividends.forEach((d) => {
      const month = d.date.slice(0, 7); // YYYY-MM
      map.set(month, (map.get(month) ?? 0) + (krwOf(d) ?? 0));
    });
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, amount]) => ({
        month: month.slice(2), // YY-MM
        amount,
      }));
  }, [dividends]);

  const reloadDividends = async () => {
    const res = await fetch("/api/dividends");
    if (res.ok) setDividends(await res.json());
  };

  // 외화 보유 배당: 원본 통화 세전·세후(한쪽만 알면 다른 쪽은 비운다 — 계산해 채우지 않는다), 지급일 환율, 실제 원화 입금액
  const handleAddForeign = async () => {
    if (!selectedHolding) return;
    // 소수 자릿수 초과·꼴이 틀린 값은 고쳐 보내지 않고 막는다(칸 아래에도 같은 오류가 보인다)
    const minor = currencies.find((c) => c.code === selectedHolding.currency)?.minor_unit ?? 2;
    const decimalError = firstDecimalError([
      ["세전 배당금", gross, minor],
      ["세후 배당금", net, minor],
      ["지급일 환율", payFx.rate, FX_RATE_DECIMALS],
      ["실제 원화 입금액", receivedKrw, 0],
    ]);
    if (decimalError) {
      setError({ message: decimalError });
      return;
    }
    // 제안값(지급일 미상)으로 채우면 날짜 칸이 비어 있다 — 배당락일로 대신 채우지 않고 지급일을 받는다
    if (!date) {
      setError({ message: DATE_REQUIRED_MESSAGE });
      setDateMissing(true);
      // 버튼보다 한참 위(요약 오류)만으로는 누른 사람이 못 볼 수 있다 — 날짜 칸으로 포커스(브라우저가 그 칸으로 스크롤한다)
      dateInputRef.current?.focus();
      return;
    }
    if (!isPositiveDecimal(gross) && !isPositiveDecimal(net)) {
      setError({ message: "세전 또는 세후 배당금 중 하나는 입력해 주세요." });
      return;
    }
    const payRate = resolveFxForSubmit(payFx, selectedHolding.currency ?? "", date);
    if (payRate === "stale") {
      setError({ message: STALE_FX_MESSAGE });
      return;
    }
    setIsAdding(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {
        holdingId,
        date,
        memo: memo || null,
        currency: selectedHolding.currency,
        mode: "add",
        requestKey: requestKeys.keyFor(["foreign", holdingId, date, gross, net, payFx.rate, receivedKrw, memo]),
      };
      if (gross) body.grossAmount = gross;
      if (net) body.netAmount = net;
      if (payRate) body.payFxRate = payRate.rate;
      if (receivedKrw) body.receivedKrw = receivedKrw;
      const res = await fetch("/api/dividends", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? `서버 응답 ${res.status}`);
      }
      await reloadDividends();
      requestKeys.reset();
      // 제안이 채운 뒤 손대지 않은 날짜는 그 보유의 지급일이다 — 다음 기록(다른 종목)에 남지 않게 기본값(오늘)으로 돌린다.
      // 사용자가 직접 넣거나 고친 날짜는 지금처럼 남긴다(같은 날 여러 종목을 이어 적는 흐름).
      if (fill?.owned.date) setDate(defaultDate());
      setFill(null);
      setHoldingId("");
      setGross("");
      setNet("");
      setPayFx(EMPTY_FX);
      setReceivedKrw("");
      setMemo("");
    } catch (err) {
      setError({ message: failureMessage("배당 기록을 추가", err), retry: handleAddForeign });
    } finally {
      setIsAdding(false);
    }
  };

  // 미국 종목 배당 제안: 세전 배당금과 날짜(지급일)만 채운다. 세후·환율·입금액은 건드리지 않고, 저장하지 않는다.
  // 지급일을 모르면(Yahoo) 날짜를 비운다 — 배당락일을 지급일로 쓰지 않는다.
  const applySuggestion = (row: UsDividendSuggestionRow & { grossTotal: string }) => {
    setGross(row.grossTotal);
    const nextDate = row.payDate ?? "";
    setDate(nextDate);
    setPayFx((prev) => fxAfterContextChange(prev, { currency: selectedHolding?.currency ?? "", date: nextDate }, false));
    // 메모가 비었거나 이전 제안이 채운 뒤 손대지 않은 자동 메모면 새 제안으로 바꾼다. 사용자가 편집한 메모는 그대로 둔다.
    const autoMemo = `배당 제안(${row.source === "nasdaq" ? "Nasdaq" : "Yahoo"}, 배당락일 ${row.exDate})`;
    const memoIsAuto = memo === "" || fill?.owned.memo === true;
    if (memoIsAuto) setMemo(autoMemo);
    if (selectedHolding) setFill({ holdingId: selectedHolding.id, owned: { gross: true, date: true, memo: memoIsAuto } });
    // 채운 칸은 긴 제안 목록 아래(화면 밖)에 있다. 채움 안내(제안 영역 맨 아래) → 세전 칸 → … → 날짜 칸 순서라, 안내를 고정 헤더
    // 바로 아래(scroll-mt)에 두면 안내·세전 칸 라벨과 그 아래 날짜 칸까지 함께 보인다.
    // - 안내가 그려진 뒤(다음 프레임)에 잰다: 채우기 전에는 안내가 숨김 상태라 위치가 다르다.
    // - 포커스를 먼저, 스크롤을 나중에: Chromium 은 date 입력에 focus({ preventScroll: true }) 를 줘도 칸을 화면 가운데로
    //   옮긴다. 스크롤을 먼저 하면 그 이동이 덮어써 안내가 헤더 밑으로 간다.
    // - 포커스는 다음에 할 일로: 지급일이 있으면 채운 세전 칸, 지급일 미상이면 넣어야 할 날짜 칸. 모션 줄이기면 즉시 이동.
    // 채움 안내 문장은 상태 영역(role=status)이 읽는다.
    const reduceMotion = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    requestAnimationFrame(() => {
      (row.payDate ? document.getElementById("dividend-gross") : dateInputRef.current)?.focus({ preventScroll: true });
      document.getElementById("us-dividend-applied")?.scrollIntoView?.({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
    });
  };

  const amountError = integerFieldError("배당금액", amount);

  const handleAdd = async () => {
    if (foreignSelected) return handleAddForeign();
    const lack = missingFields([[Boolean(holdingId), "종목"], [Boolean(amount), "금액"]]);
    if (lack.length) { setError({ message: `${lack.join("·")}${josa(lack.join("·"), "을/를")} 입력해 주세요.` }); return; }
    if (amountError) { setError({ message: amountError }); return; }
    setIsAdding(true);
    setError(null);

    try {
      const res = await fetch("/api/dividends", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          holdingId,
          amount: parseIntegerInput(amount),
          date,
          memo: memo || null,
          // 같은 날 다른 배당으로 추가(고른 경우만): 덮어쓰지 않고 새 행, 재전송은 같은 행
          ...(addAsNew && sameDayExists
            ? { mode: "add", requestKey: requestKeys.keyFor(["krw", holdingId, date, amount, memo]) }
            : {}),
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? `서버 응답 ${res.status}`);
      }
      const data = await res.json();

      // 덮어쓴 경우 같은 id 의 옛 행은 지운다
      setDividends([data, ...dividends.filter((d) => d.id !== data.id)]);
      requestKeys.reset();
      setHoldingId("");
      setAmount("");
      setMemo("");
      setAddAsNew(false);
    } catch (err) {
      setError({ message: failureMessage("배당 기록을 추가", err), retry: handleAdd });
    } finally {
      setIsAdding(false);
    }
  };

  const handleDelete = async (id: string) => {
    const target = dividends.find((d) => d.id === id);
    const ok = await confirm({
      title: "이 배당 기록을 삭제하시겠습니까?",
      body: target ? `${target.date} · ${target.holding_name ?? "알 수 없음"} · ${rowAmountLabel(target, currencies)}` : undefined,
      confirmLabel: "기록 삭제",
    });
    if (!ok) return;
    setError(null);

    try {
      const res = await fetch("/api/dividends", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? `서버 응답 ${res.status}`);
      }
      setDividends(dividends.filter((d) => d.id !== id));
    } catch (err) {
      setError({ message: failureMessage("배당 기록을 삭제", err), retry: () => handleDelete(id) });
    }
  };

  return (
    <div className="space-y-5">
      <h1 className="text-xl font-bold tracking-tight text-ink">배당 기록</h1>
      {dialog}
      {error && <InlineError message={error.message} onRetry={error.retry} onDismiss={() => setError(null)} />}
      {/* 요약 카드 */}
      <div
        className="border border-hairline bg-surface px-6 py-6 shadow-card dark:border-zinc-800"
      >
        <div className="grid grid-cols-3 gap-4">
          <div>
            <p className="text-xs font-medium text-ink-mute mb-1.5">총 누적 배당</p>
            <p className="text-lg font-semibold tabular-nums tracking-tight text-ink sm:text-2xl">{formatKRW(totalAmount)}</p>
          </div>
          <div>
            <p className="text-xs font-medium text-ink-mute mb-1.5">{thisYear}년 배당</p>
            <p className="text-lg font-semibold tabular-nums tracking-tight text-ink sm:text-2xl">{formatKRW(yearAmount)}</p>
          </div>
          <div>
            <p className="text-xs font-medium text-ink-mute mb-1.5">배당 횟수</p>
            <p className="text-lg font-semibold tabular-nums tracking-tight text-ink sm:text-2xl">{dividends.length}회</p>
          </div>
        </div>
        {unknownKrwCount > 0 && (
          <p className="mt-3 text-xs font-semibold text-caution" data-testid="dividend-fx-missing">
            일부 배당 환율 없음 — 원화 금액을 알 수 없는 외화 배당 {unknownKrwCount}건은 합계에서 뺐습니다.
          </p>
        )}
      </div>

      {/* 입력 폼 */}
      <div className="border border-hairline dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-3 shadow-card transition-shadow hover:shadow-float">
        <h2 className="text-base font-bold tracking-tight text-ink">배당금 추가</h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="dividend-form-1" className="block text-xs text-ink-mute mb-1">종목</label>
            <select id="dividend-form-1"
              value={holdingId}
              onChange={(e) => {
                setHoldingId(e.target.value);
                // 종목(통화)이 바뀌면 지급일 환율은 다른 통화 기준이라 지운다
                setPayFx(EMPTY_FX);
              }}
              className="w-full h-10 border border-hairline bg-white px-3 text-sm transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-800"
            >
              <option value="">종목 선택</option>
              {holdings
                // 외화 입력이 꺼져 있으면 외화 보유는 고를 수 없다(서버도 거절한다)
                .filter((h) => foreignWritesEnabled || !isForeignHolding(h))
                .map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name} ({h.code}){isForeignHolding(h) ? ` · ${h.currency}` : ""}
                </option>
              ))}
            </select>
          </div>

          {foreignSelected && selectedHolding?.currency ? (
            <div className="sm:col-span-2 grid grid-cols-1 gap-3 sm:grid-cols-2" data-testid="foreign-dividend-fields">
              {/* 미국 종목(USD)만 — 국내 개별 주식은 직접 입력 */}
              {selectedHolding.currency === "USD" && (
                <UsDividendSuggest
                  holding={{ id: selectedHolding.id, code: selectedHolding.code, currency: selectedHolding.currency, shares_dec: selectedHolding.shares_dec }}
                  minorUnit={currencies.find((c) => c.code === selectedHolding.currency)?.minor_unit ?? 2}
                  currencies={currencies}
                  onApply={applySuggestion}
                />
              )}
              <DecimalField id="dividend-gross" label={`세전 배당금 (${selectedHolding.currency})`} hint="아는 경우만" value={gross} onChange={(v) => { setGross(v); userEdited("gross"); }}
                maxDecimals={currencies.find((c) => c.code === selectedHolding.currency)?.minor_unit ?? 2} />
              <DecimalField id="dividend-net" label={`세후 배당금 (${selectedHolding.currency})`} hint="아는 경우만" value={net} onChange={setNet}
                maxDecimals={currencies.find((c) => c.code === selectedHolding.currency)?.minor_unit ?? 2} />
              <p className="sm:col-span-2 -mt-1 text-xs text-ink-mute">
                한쪽만 알면 다른 칸은 비워 두세요. 비운 값은 계산해 채우지 않고 &quot;알 수 없음&quot;으로 남깁니다.
              </p>
              <div className="sm:col-span-2">
                <FxRateField idPrefix="dividend" label="지급일 환율" currency={selectedHolding.currency} date={date} value={payFx}
                  onChange={setPayFx} />
              </div>
              <DecimalField id="dividend-received" label="실제 원화 입금액 (원)" hint="선택" value={receivedKrw} onChange={setReceivedKrw} maxDecimals={0} />
            </div>
          ) : (
          <div>
            <label htmlFor="dividend-form-2" className="block text-xs text-ink-mute mb-1">배당금액 (원)</label>
            <input id="dividend-form-2"
              type="text"
              inputMode="numeric"
              value={amount}
              onChange={(e) => setAmount(formatIntegerInput(e.target.value))}
              placeholder="0"
              aria-invalid={amountError ? true : undefined}
              aria-describedby={amountError ? "dividend-form-2-error" : undefined}
              className="w-full h-10 border border-hairline bg-white px-3 text-sm text-right tabular-nums transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-800"
            />
            <IntegerFieldError id="dividend-form-2-error" error={amountError} />
          </div>
          )}

          <div>
            <label htmlFor="dividend-form-3" className="block text-xs text-ink-mute mb-1">날짜</label>
            <input id="dividend-form-3"
              ref={dateInputRef}
              type="date"
              value={date}
              aria-invalid={showDateMissing ? true : undefined}
              aria-describedby={showDateMissing ? "dividend-form-3-error" : undefined}
              onChange={(e) => {
                setDate(e.target.value);
                userEdited("date");
                // 지급일이 바뀌면 그 전에 불러온 고시 환율은 지운다(직접 입력값은 남긴다)
                setPayFx((prev) => fxAfterContextChange(prev, { currency: selectedHolding?.currency ?? "", date: e.target.value }, false));
              }}
              className="w-full h-10 border border-hairline bg-white px-3 text-sm tabular-nums transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-800"
            />
            <IntegerFieldError id="dividend-form-3-error" error={showDateMissing ? DATE_REQUIRED_MESSAGE : null} />
          </div>

          <div>
            <label htmlFor="dividend-form-4" className="block text-xs text-ink-mute mb-1">메모 (선택)</label>
            <input id="dividend-form-4"
              type="text"
              value={memo}
              onChange={(e) => { setMemo(e.target.value); userEdited("memo"); }}
              placeholder="예: 분기배당"
              className="w-full h-10 border border-hairline bg-white px-3 text-sm transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-800"
            />
          </div>
        </div>

        {sameDayExists && !foreignSelected && (
          <label className="flex items-center gap-2 text-xs text-ink-mute" data-testid="dividend-add-as-new">
            <input type="checkbox" checked={addAsNew} onChange={(e) => setAddAsNew(e.target.checked)} className="h-4 w-4 accent-brand" />
            같은 날 이 종목 배당이 이미 있습니다. 덮어쓰지 않고 새 기록으로 추가
          </label>
        )}
        {foreignSelected && sameDayExists && (
          <p className="text-xs text-ink-mute">같은 날 기록이 있어도 덮어쓰지 않고 새 기록으로 추가합니다.</p>
        )}
        <button
          onClick={handleAdd}
          disabled={isAdding}
          className="bg-brand hover:bg-brand-deep w-full h-11 text-white text-sm font-semibold shadow-card transition-shadow hover:shadow-float disabled:opacity-50 disabled:cursor-not-allowed disabled:shadow-none"
        >
          {isAdding ? "추가 중..." : "배당금 추가"}
        </button>
      </div>

      <DividendAutoFetch
        // 분배금 자동조회는 국내 ETF(원화) 출처라 외화 보유는 넣지 않는다
        holdings={holdings.filter((h) => !isForeignHolding(h))}
        onDone={(newRows) => setDividends(newRows)}
      />

      {/* 월별 차트 */}
      {monthlyData.length > 0 && (
        <div className="border border-hairline dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 shadow-card transition-shadow hover:shadow-float">
          <h2 className="mb-3 text-base font-bold tracking-tight text-ink">월별 배당금</h2>
          <LazyDividendBarChart data={monthlyData} />
        </div>
      )}

      {/* 배당 내역 리스트 */}
      <div>
        <h2 className="mb-3 text-base font-bold tracking-tight text-ink">
          배당 내역 ({dividends.length})
        </h2>
        {dividends.length === 0 ? (
          <ul className="mx-auto w-fit space-y-2 py-8 text-sm text-zinc-500 dark:text-zinc-400">
            <EmojiLine emoji="💸">아직 배당 기록이 없습니다</EmojiLine>
            <EmojiLine emoji="📅">위에서 직접 추가하거나 분배금을 자동조회하세요</EmojiLine>
          </ul>
        ) : (
          <div className="space-y-2">
            {dividends.map((d) => (
              <div
                key={d.id}
                className="flex items-center border border-hairline dark:border-zinc-800 bg-white dark:bg-zinc-900 px-4 py-3 shadow-card transition-shadow hover:shadow-float"
              >
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold truncate" title={d.holding_name ?? undefined}>
                    {d.holding_name ?? "알 수 없음"}
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                    {d.date}
                    {d.memo && ` · ${d.memo}`}
                  </p>
                  {isForeignRow(d) && <ForeignDividendDetail d={d} currencies={currencies} />}
                </div>
                <p className={`text-sm font-semibold tabular-nums mx-3 ${krwOf(d) === null ? "text-ink-mute" : "text-ink"}`}>
                  {isForeignRow(d) ? rowAmountLabel(d, currencies) : formatKRWFull(d.amount ?? 0)}
                </p>
                <button
                  type="button"
                  onClick={() => handleDelete(d.id)}
                  aria-label={`${d.date} ${d.holding_name ?? ""} 배당 기록 삭제`}
                  className="-my-2 -mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center text-zinc-600 transition-colors hover:text-danger dark:text-zinc-400"
                >
                  <svg
                    aria-hidden="true"
                    className="w-4 h-4"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={1.5}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"
                    />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

type FetchStatus = "idle" | "loading" | "done" | "empty" | "error";

interface AutoFetchProps {
  holdings: HoldingOption[];
  onDone: (newRows: DividendRow[]) => void;
}

function DividendAutoFetch({ holdings, onDone }: AutoFetchProps) {
  const [statusMap, setStatusMap] = useState<Map<string, FetchStatus>>(new Map());
  const [messageMap, setMessageMap] = useState<Map<string, string>>(new Map());

  const setStatus = (id: string, status: FetchStatus, msg = "") => {
    setStatusMap((prev) => new Map(prev).set(id, status));
    setMessageMap((prev) => new Map(prev).set(id, msg));
  };

  const handleFetch = async (holding: HoldingOption) => {
    setStatus(holding.id, "loading");

    try {
      // 1. Naver API에서 분배금 이력 조회
      const res = await fetch(`/api/market/etf-dividend?code=${holding.code}`);
      if (!res.ok) throw new Error("분배금 조회 실패");
      const { distributions } = await res.json() as { distributions: Array<{ date: string; perShareAmount: number }> };

      if (!distributions || distributions.length === 0) {
        setStatus(holding.id, "empty", "데이터 없음");
        return;
      }

      // 2. 금액 계산: perShareAmount × 보유수량 (amount는 정수 컬럼이므로 반올림)
      const items = distributions.map((d) => ({
        holdingId: holding.id,
        amount: Math.round(d.perShareAmount * (holding.shares ?? 0)),
        date: d.date,
        memo: "자동조회",
      }));

      // 3. 배치 upsert
      const batchRes = await fetch("/api/dividends/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      });
      if (!batchRes.ok) throw new Error("저장 실패");
      const { inserted, updated, skipped = 0 } = await batchRes.json() as { inserted: number; updated: number; skipped?: number };

      // skipped: 같은 날 직접 입력·가져오기 등 다른 출처 기록이 있어 덮어쓰지 않고 건너뛴 건수
      setStatus(
        holding.id,
        "done",
        `${inserted + updated}건 저장 (신규 ${inserted}, 갱신 ${updated})` +
          (skipped > 0 ? ` · 같은 날 다른 기록이 있어 ${skipped}건 건너뜀` : "")
      );

      // 4. 배당 목록 갱신 (새로 fetch)
      const newDivRes = await fetch("/api/dividends");
      if (newDivRes.ok) onDone(await newDivRes.json());
    } catch (err) {
      setStatus(holding.id, "error", (err as Error).message || "오류 발생");
    }
  };

  const statusColor: Record<FetchStatus, string> = {
    idle: "",
    loading: "text-zinc-500 dark:text-zinc-400",
    done: "text-success",
    empty: "text-zinc-500 dark:text-zinc-400",
    error: "text-danger",
  };

  return (
    <section className="border border-hairline dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-3 shadow-card transition-shadow hover:shadow-float">
      <h2 className="text-base font-bold tracking-tight text-ink">
        분배금 자동조회
        <InfoTip label="분배금 자동조회 설명" align="start">
          종목별 주당분배금 이력에 기록한 보유 수량을 곱해 배당으로 저장합니다. 같은 날짜는 갱신되며, 실제 입금액과 다를 수 있는 참고용 값입니다.
        </InfoTip>
      </h2>

      {holdings.length === 0 ? (
        <p className="text-xs text-zinc-500 dark:text-zinc-400 text-center py-2">보유 종목이 없습니다.</p>
      ) : (
        <ul className="space-y-2">
          {holdings.map((h) => {
            const status = statusMap.get(h.id) ?? "idle";
            const msg = messageMap.get(h.id) ?? "";
            return (
              <li
                key={h.id}
                className="flex items-center gap-3 border border-hairline dark:border-zinc-800 bg-canvas-soft dark:bg-zinc-800/50 px-3 py-2"
              >
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{h.name}</p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums tabular-nums">{h.code} · {(h.shares ?? 0).toLocaleString()}주</p>
                </div>
                {msg && (
                  <span className={`text-xs tabular-nums ${statusColor[status]}`}>{msg}</span>
                )}
                <button
                  onClick={() => handleFetch(h)}
                  disabled={status === "loading"}
                  className="shrink-0 min-h-11 px-3.5 text-xs font-semibold border border-hairline bg-surface text-ink hover:bg-canvas-soft disabled:opacity-50 transition-colors dark:border-zinc-700"
                >
                  {status === "loading" ? "조회 중..." : "가져오기"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** 목록 금액: 외화는 원화 금액(모르면 "알 수 없음"), 원화는 원화 */
function rowAmountLabel(d: DividendRow, currencies: CurrencyField[]): string {
  if (!isForeignRow(d)) return formatKRWFull(d.amount ?? 0);
  const krw = krwOf(d);
  return krw === null ? `원화 ${UNKNOWN_LABEL}` : formatMoney(krw, BASE, currencies);
}

const BASIS_LABEL: Record<string, string> = { gross: "세전", net: "세후", unknown: "세전·세후 모름" };
const KRW_BASIS_LABEL: Record<string, string> = { received: "실제 입금액", pay_fx: "지급일 환율", current_fx: "현재 환율 환산" };

/** 외화 배당 상세: 원본 금액(세전/세후), 지급일 환율, 원화 금액의 근거 */
function ForeignDividendDetail({ d, currencies }: { d: DividendRow; currencies: CurrencyField[] }) {
  const cur = d.currency ?? BASE;
  return (
    <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-ink-mute tabular-nums" data-testid="foreign-dividend-detail">
      <span>세전 {formatMoneyOrUnknown(d.gross_amount, cur, currencies)}</span>
      <span>세후 {formatMoneyOrUnknown(d.net_amount, cur, currencies)}</span>
      {d.basis && <span>({BASIS_LABEL[d.basis] ?? d.basis} 기준 금액 {formatMoneyOrUnknown(d.amount_dec, cur, currencies)})</span>}
      {d.pay_fx_rate && <span>지급일 환율 {formatQuantity(d.pay_fx_rate)}</span>}
      {d.amount_krw_basis && KRW_BASIS_LABEL[d.amount_krw_basis] && <span>원화: {KRW_BASIS_LABEL[d.amount_krw_basis]}</span>}
    </p>
  );
}
