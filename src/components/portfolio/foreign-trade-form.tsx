"use client";
// 외화 보유 카드의 즉시 매수·매도 기록 — POST /api/trades 의 외화 경로(foreignTrade).
// 요청: { holdingId, action, quantity, price, date, currency, fxRate?, fxSource?, settledKrw?, fee? }
//   - currency: 보유 통화(서버가 보유 통화와 같은지 확인한다 — 다르거나 없으면 409).
//   - quantity 소수 8자리, price(원본 통화 단가) 소수 6자리, 둘 다 0보다 큼.
//   - fxRate(거래 당시 환율, 소수 8자리)·fxSource(user/naver_daily), settledKrw(매수: 실제 원화 결제액, 매도: 실제 원화 수령액,
//     원 단위 정수), fee(원본 통화, 통화 minor_unit 자리)는 선택 — 모르면 보내지 않는다(서버는 NULL 로 둔다).
// 값은 입력한 문자열 그대로 보낸다(Decimal 문자열). 화면에서 금액 계산·반올림을 하지 않는다.
// 매도 수량은 보유 수량(valuation.shares_dec, Decimal 문자열)과 Decimal 로 비교해 넘으면 보내지 않는다(서버도 409).
// 외화 입력 플래그(foreign_writes_enabled)가 꺼져 있으면 부르는 쪽(holding-card)이 이 폼을 그리지 않는다.
import { useEffect, useRef, useState } from "react";
import {
  DecimalField,
  decimalFieldError,
  EMPTY_FX,
  FX_RATE_DECIMALS,
  fxAfterContextChange,
  FxRateField,
  isPositiveDecimal,
  resolveFxForSubmit,
  STALE_FX_MESSAGE,
  todayKstDate,
  type FxInput,
} from "@/components/portfolio/foreign-inputs";
import { Dec } from "@/lib/money";

export type ForeignTradeAction = "buy" | "sell";

/** 서버 계약(src/lib/foreign-write.ts)의 자릿수 */
export const FOREIGN_QUANTITY_DECIMALS = 8;
export const FOREIGN_PRICE_DECIMALS = 6;

export type ForeignTradeDraft = {
  holdingId: string;
  action: ForeignTradeAction;
  /** 보유 통화(/api/config currencies 의 코드) */
  currency: string;
  /** 보유 통화 소수 자릿수(currencies[].minor_unit) — 수수료 자릿수 검사 */
  minorUnit: number;
  /** 보유 수량(Decimal 문자열) — 매도 초과 검사 */
  sharesDec: string;
  date: string;
  quantity: string;
  price: string;
  fee: string;
  settledKrw: string;
  fx: FxInput;
};

export type ForeignTradeBody = {
  holdingId: string;
  action: ForeignTradeAction;
  quantity: string;
  price: string;
  date: string;
  currency: string;
  fxRate?: string;
  fxSource?: "user" | "naver_daily";
  settledKrw?: string;
  fee?: string;
};

/** 제출 오류가 가리키는 칸(입력 id 끝부분: `${idPrefix}-${field}`) */
export type ForeignTradeField = "date" | "quantity" | "price" | "fx-rate" | "fee" | "settled";

type ForeignTradeCheck =
  | { ok: true; body: ForeignTradeBody }
  // field: 첫 오류 칸(포커스 대상). belowField: 같은 문구가 그 칸 아래에도 이미 보이는지(그러면 상태 줄에 되풀이하지 않는다)
  | { ok: false; message: string; field: ForeignTradeField | null; belowField: boolean };

/** 입력을 검사한다. 실패하면 문구와 함께 첫 오류 칸·칸 아래 표시 여부를 알려 준다. */
export function checkForeignTrade(d: ForeignTradeDraft): ForeignTradeCheck {
  const label = d.action === "buy" ? "매수" : "매도";
  const quantity = d.quantity.trim();
  const price = d.price.trim();
  const fee = d.fee.trim();
  const settledKrw = d.settledKrw.trim();
  const fail = (message: string, field: ForeignTradeField | null): ForeignTradeCheck => ({ ok: false, message, field, belowField: false });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return fail(`${label}일을 입력해 주세요.`, "date");
  // 소수 꼴·자릿수는 공통 검사(decimalFieldError)로 — 끝의 0 은 자릿수로 세지 않고, 점 둘·숫자 아닌 글자는 막는다.
  // 값을 고쳐 보내지 않는다. 이 오류는 칸 아래에도 같은 문구로 보이므로 belowField 로 표시한다. 비어 있는 선택 칸은 여기서 통과한다.
  const decimalChecks: ReadonlyArray<readonly [ForeignTradeField, string, string, number]> = [
    ["quantity", "수량", quantity, FOREIGN_QUANTITY_DECIMALS],
    ["price", "단가", price, FOREIGN_PRICE_DECIMALS],
    ["fx-rate", "거래 당시 환율", d.fx.rate.trim(), FX_RATE_DECIMALS],
    ["fee", "수수료·세금", fee, d.minorUnit],
    ["settled", `실제 원화 ${d.action === "buy" ? "결제액" : "수령액"}`, settledKrw, 0],
  ];
  for (const [field, fieldLabel, value, decimals] of decimalChecks) {
    const message = decimalFieldError(fieldLabel, value, decimals);
    if (message) return { ok: false, message, field, belowField: true };
  }
  if (!isPositiveDecimal(quantity)) return fail("수량은 0보다 커야 합니다.", "quantity");
  if (!isPositiveDecimal(price)) return fail(`단가(${d.currency})는 0보다 커야 합니다.`, "price");
  if (d.action === "sell") {
    let over = true;
    try {
      over = new Dec(quantity).greaterThan(new Dec(d.sharesDec));
    } catch {
      over = true; // 보유 수량을 읽지 못하면 매도를 막는다
    }
    if (over) return fail("보유 수량보다 많이 매도할 수 없습니다.", "quantity");
  }
  const tradeFx = resolveFxForSubmit(d.fx, d.currency, d.date);
  if (tradeFx === "stale") return fail(STALE_FX_MESSAGE, "fx-rate");
  const body: ForeignTradeBody = { holdingId: d.holdingId, action: d.action, quantity, price, date: d.date, currency: d.currency };
  if (tradeFx) {
    body.fxRate = tradeFx.rate;
    body.fxSource = tradeFx.source;
  }
  if (settledKrw) body.settledKrw = settledKrw;
  if (fee) body.fee = fee;
  return { ok: true, body };
}

/**
 * 입력을 검사해 POST /api/trades 본문을 만든다. 비어 있는 선택 값(환율·결제액·수수료)은 넣지 않는다(지어내지 않는다).
 */
export function buildForeignTradeBody(d: ForeignTradeDraft): { ok: true; body: ForeignTradeBody } | { ok: false; message: string } {
  const checked = checkForeignTrade(d);
  return checked.ok ? checked : { ok: false, message: checked.message };
}

/** 칸 아래 오류가 이미 같은 문구를 보이고 있을 때 상태 줄에 남기는 짧은 안내 */
export const FIELD_ERROR_STATUS = "빨간 안내가 있는 칸을 고쳐 주세요.";

export type ForeignTradeResult = { ok: true; action: ForeignTradeAction; holding: unknown; costBasis: unknown; foreign: unknown };

export function ForeignTradeForm({
  holdingId,
  holdingName,
  action,
  currency,
  minorUnit,
  sharesDec,
  onSaved,
  onCancel,
  onSavingChange,
}: {
  holdingId: string;
  holdingName: string;
  action: ForeignTradeAction;
  currency: string;
  minorUnit: number;
  sharesDec: string;
  onSaved: (result: ForeignTradeResult) => void;
  onCancel: () => void;
  /** 저장 요청이 진행 중인지 부르는 쪽(카드)에 알린다 — 카드는 그동안 매수·매도 전환을 막는다(중복 제출 방지) */
  onSavingChange?: (saving: boolean) => void;
}) {
  const label = action === "buy" ? "매수" : "매도";
  const idPrefix = `ft-${action}-${holdingId}`;
  const [date, setDate] = useState(todayKstDate());
  const [quantity, setQuantity] = useState("");
  const [price, setPrice] = useState("");
  const [fee, setFee] = useState("");
  const [settledKrw, setSettledKrw] = useState("");
  const [fx, setFx] = useState<FxInput>(EMPTY_FX);
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  // 같은 렌더 안의 연속 클릭도 막도록 상태와 별도로 ref 로 즉시 잠근다
  const savingRef = useRef(false);
  // 폼이 사라진 뒤 도착한 응답은 다른 폼(새로 연 폼)에 영향을 주지 않게 버린다
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  async function submit() {
    if (savingRef.current) return;
    const built = checkForeignTrade({
      holdingId, action, currency, minorUnit, sharesDec, date, quantity, price, fee, settledKrw, fx,
    });
    if (!built.ok) {
      // 칸 아래에 같은 오류가 보이면 상태 줄에는 짧은 안내만 두고(같은 문구를 두 번 읽히지 않는다), 첫 오류 칸으로 포커스를 옮긴다
      setStatus(built.belowField ? FIELD_ERROR_STATUS : built.message);
      if (built.field) document.getElementById(`${idPrefix}-${built.field}`)?.focus();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    onSavingChange?.(true);
    setStatus("");
    try {
      const res = await fetch("/api/trades", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(built.body),
      });
      const data = await res.json().catch(() => null);
      if (!aliveRef.current) return;
      if (!res.ok) {
        setStatus(String(data?.error ?? `${label} 기록을 저장하지 못했습니다.`));
        return;
      }
      onSaved(data as ForeignTradeResult);
    } catch {
      if (aliveRef.current) setStatus(`${label} 기록을 저장하지 못했습니다.`);
    } finally {
      savingRef.current = false;
      onSavingChange?.(false);
      if (aliveRef.current) setSaving(false);
    }
  }

  return (
    <div className="mt-3 space-y-3 border border-hairline bg-canvas-soft p-3 dark:border-zinc-800" data-testid={`foreign-${action}-form`}>
      <p className="text-xs font-semibold text-ink">
        {holdingName} {label} 기록 <span className="font-normal text-ink-mute">({currency} 원본 통화)</span>
      </p>
      {action === "sell" && (
        <p className="text-xs text-ink-mute tabular-nums">보유 수량 {sharesDec}주</p>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor={`${idPrefix}-date`} className="mb-1 block text-xs font-semibold text-ink-mute">{label}일</label>
          <input
            id={`${idPrefix}-date`}
            type="date"
            value={date}
            max={todayKstDate()}
            onChange={(e) => {
              setDate(e.target.value);
              // 날짜가 바뀌면 불러온 환율은 다른 날 고시라 지운다(직접 입력값은 둔다)
              setFx((prev) => fxAfterContextChange(prev, { currency, date: e.target.value }, false));
            }}
            className="h-11 w-full border border-hairline bg-surface px-3 text-sm tabular-nums text-ink dark:border-zinc-700"
          />
        </div>
        <DecimalField
          id={`${idPrefix}-quantity`}
          label="수량"
          hint={`소수 ${FOREIGN_QUANTITY_DECIMALS}자리까지`}
          value={quantity}
          onChange={setQuantity}
          maxDecimals={FOREIGN_QUANTITY_DECIMALS}
        />
        <DecimalField
          id={`${idPrefix}-price`}
          label="단가"
          hint={currency}
          value={price}
          onChange={setPrice}
          maxDecimals={FOREIGN_PRICE_DECIMALS}
        />
      </div>
      <FxRateField idPrefix={idPrefix} currency={currency} date={date} value={fx} onChange={setFx} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <DecimalField
          id={`${idPrefix}-fee`}
          label="수수료·세금"
          hint={`${currency}, 선택`}
          value={fee}
          onChange={setFee}
          maxDecimals={minorUnit}
          placeholder="모르면 비워 두세요"
        />
        <DecimalField
          id={`${idPrefix}-settled`}
          label={action === "buy" ? "실제 원화 결제액" : "실제 원화 수령액"}
          hint="원, 선택"
          value={settledKrw}
          onChange={setSettledKrw}
          maxDecimals={0}
          placeholder="모르면 비워 두세요"
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={submit}
          disabled={saving}
          className="h-9 border border-indigo-200 bg-indigo-50 px-3 text-xs font-bold text-indigo-700 hover:bg-indigo-100 disabled:opacity-60 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-200"
        >
          {saving ? "저장 중" : `${label} 기록 저장`}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="h-9 border border-hairline bg-surface px-3 text-xs font-bold text-ink-mute dark:border-zinc-700"
        >
          취소
        </button>
      </div>
      {status && (
        <p className="text-xs font-semibold text-danger" role="alert" data-testid={`foreign-${action}-status`}>
          {status}
        </p>
      )}
    </div>
  );
}
