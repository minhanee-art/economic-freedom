"use client";

import { josa } from "@/lib/josa";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { ChildRow, ChildGiftRow, ChildHoldingRow } from "@/lib/queries";
import { GiftProgressCard } from "@/components/gift/gift-progress-card";
import { GiftTaxGuide } from "@/components/gift/gift-tax-guide";
import { EmojiLine, EmojiList, InfoTip } from "@/components/ui/info-tip";
import { presentValueOfInstallments } from "@/lib/gift-tax";
import { useConfirmDialog } from "@/components/dashboard/confirm-dialog";
import { failureMessage } from "@/components/dashboard/inline-error";
import { formatKRW, formatKRWFull, formatPnlKRW, pnlTextClass, cn, missingFields } from "@/lib/utils";
import { FxStatusNote, isForeignValuation, MoneyProvider, PnlSplit, useMoney } from "@/components/portfolio/money";
import { ForeignHoldingForm } from "@/components/portfolio/foreign-holding-form";
import { formatMoney, formatQuantity, formatUnitPrice, UNKNOWN_LABEL, type CurrencyField } from "@/lib/currency-format";
import type { HoldingValuationFields } from "@/lib/valuation";
import { formatIntegerInput, integerFieldError, IntegerFieldError, parseIntegerInput, requiredIntegerError } from "@/components/portfolio/integer-input";

interface Props {
  child: ChildRow;
  initialGifts: ChildGiftRow[];
  initialHoldings: ChildHoldingRow[];
  /** GET /api/config 와 같은 값 — 통화 자릿수, 외화 입력 열림 여부(false 면 해외 종목 추가를 숨긴다) */
  currencies?: CurrencyField[];
  foreignWritesEnabled?: boolean;
}

type Tab = "gifts" | "holdings" | "guide";
type ChildMoneyType = "lump" | "installment" | "government_support";

const GIFT_TYPE_LABEL: Record<string, string> = {
  lump: "일괄 증여",
  installment: "분할(정기금) 증여",
  government_support: "정부지원금",
};

const NON_GIFT_TYPES = new Set(["government_support"]);

/** 정수 칸 값(쉼표 등 표시 문자 제외). 비었거나 정수가 아니면 0 — 미리보기 계산용(저장 전 검사는 integerFieldError) */
function parseMoney(value: string): number {
  return parseIntegerInput(value) ?? 0;
}

function toDateInputValue(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function addMonths(date: Date, months: number): Date {
  const next = new Date(date);
  next.setMonth(next.getMonth() + months);
  return next;
}

function buildInstallmentRows(startDate: string, monthlyAmount: number, months: number) {
  if (!startDate || monthlyAmount <= 0 || months <= 0) return [];
  const start = new Date(`${startDate}T00:00:00`);
  const rows = new Map<number, { year: number; installmentYear: number; count: number; principal: number; pv: number }>();

  for (let i = 0; i < months; i++) {
    const paymentDate = addMonths(start, i);
    const year = paymentDate.getFullYear();
    const existing = rows.get(year) ?? {
      year,
      installmentYear: year - start.getFullYear() + 1,
      count: 0,
      principal: 0,
      pv: 0,
    };

    existing.count += 1;
    existing.principal += monthlyAmount;
    existing.pv += monthlyAmount / Math.pow(1 + 0.03 / 12, i + 1);
    rows.set(year, existing);
  }

  return Array.from(rows.values()).map((row) => ({ ...row, pv: Math.round(row.pv) }));
}

export function ChildDetailClient({ child, initialGifts, initialHoldings, currencies = [], foreignWritesEnabled = false }: Props) {
  const [tab, setTab] = useState<Tab>("gifts");
  const [gifts, setGifts] = useState(initialGifts);
  const [holdings, setHoldings] = useState(initialHoldings);

  return (
    <div className="space-y-5">
      <div>
        <Link href="/dashboard/children" className="text-xs text-zinc-500 dark:text-zinc-400 hover:text-indigo-500">
          ← 자녀 목록
        </Link>
        <h1 className="text-xl font-bold tracking-tight text-ink">{child.name}</h1>
      </div>

      <GiftProgressCard birthDate={child.birth_date} gifts={gifts} />

      {/* 탭 */}
      <div className="flex gap-1 bg-zinc-100 dark:bg-zinc-800 p-1">
        {([
          ["gifts", "입금/증여 기록"],
          ["holdings", "보유 종목"],
          ["guide", "신고 가이드"],
        ] as [Tab, string][]).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={cn(
              "flex-1 h-9 text-sm font-medium transition-colors",
              tab === key
                ? "bg-white dark:bg-zinc-900 text-indigo-500 shadow-sm dark:text-indigo-300"
                : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-300"
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "gifts" && <GiftsTab childId={child.id} childName={child.name} gifts={gifts} setGifts={setGifts} />}
      {tab === "holdings" && (
        <MoneyProvider currencies={currencies} foreignWritesEnabled={foreignWritesEnabled}>
          <HoldingsTab childId={child.id} holdings={holdings} setHoldings={setHoldings} />
        </MoneyProvider>
      )}
      {tab === "guide" && <GiftTaxGuide />}
    </div>
  );
}

function GiftsTab({
  childId,
  childName,
  gifts,
  setGifts,
}: {
  childId: string;
  childName: string;
  gifts: ChildGiftRow[];
  setGifts: (g: ChildGiftRow[]) => void;
}) {
  const [date, setDate] = useState(new Date().toISOString().split("T")[0]);
  const [amount, setAmount] = useState("");
  const [giftType, setGiftType] = useState<ChildMoneyType>("lump");
  const [memo, setMemo] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [error, setError] = useState("");
  const { confirm, dialog } = useConfirmDialog();

  // 분할(정기금) 계산 보조 — 월 납입액 × 개월수를 3% 할인율로 현재가치 환산 (참고용)
  const [installMonthly, setInstallMonthly] = useState("");
  const [installMonths, setInstallMonths] = useState("");
  const amountError = integerFieldError("금액", amount);
  const installMonthlyError = integerFieldError("월 납입액", installMonthly);
  const installMonthsError = integerFieldError("개월 수", installMonths);
  // 정수가 아닌 값이 있으면 미리보기를 그리지 않는다(칸 아래 오류만)
  const installmentValid = !installMonthlyError && !installMonthsError;
  const pv =
    installmentValid && installMonthly && installMonths
      ? presentValueOfInstallments(parseMoney(installMonthly), parseMoney(installMonths))
      : 0;
  const monthlyInstallmentAmount = installmentValid ? parseMoney(installMonthly) : 0;
  const installmentMonthCount = installmentValid ? parseMoney(installMonths) : 0;
  const installmentRows = buildInstallmentRows(date, monthlyInstallmentAmount, installmentMonthCount);
  const installmentPrincipal = monthlyInstallmentAmount * installmentMonthCount;
  const installmentLastDate = date && installmentMonthCount > 0
    ? toDateInputValue(addMonths(new Date(`${date}T00:00:00`), installmentMonthCount - 1))
    : "";
  const paymentDay = date ? new Date(`${date}T00:00:00`).getDate() : 1;

  const handleAdd = async () => {
    if (amountError) { setError(amountError); return; }
    const amt = parseIntegerInput(amount) ?? 0;
    const lack = missingFields([[Boolean(date), "날짜"], [Boolean(amt), "금액"]]);
    if (lack.length) { setError(`${lack.join("·")}${josa(lack.join("·"), "을/를")} 입력해 주세요.`); return; }
    setIsAdding(true);
    setError("");
    try {
      const res = await fetch(`/api/children/${childId}/gifts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, amount: amt, giftType, memo: memo || null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "추가 실패");
      setGifts([data, ...gifts]);
      setAmount("");
      setMemo("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setIsAdding(false);
    }
  };

  const toggleReported = async (g: ChildGiftRow) => {
    const res = await fetch(`/api/children/${childId}/gifts/${g.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reported: !g.reported,
        reportDate: !g.reported ? new Date().toISOString().split("T")[0] : null,
      }),
    });
    if (!res.ok) {
      setError(failureMessage("신고 여부를 변경", new Error(`서버 응답 ${res.status}`)));
      return;
    }
    setError("");
    const data = await res.json();
    setGifts(gifts.map((x) => (x.id === g.id ? data : x)));
  };

  const handleDelete = async (id: string) => {
    const target = gifts.find((g) => g.id === id);
    const ok = await confirm({
      title: "이 증여 기록을 삭제하시겠습니까?",
      body: target ? `${target.date} · ${formatKRWFull(Number(target.amount))}` : undefined,
      confirmLabel: "기록 삭제",
    });
    if (!ok) return;
    const res = await fetch(`/api/children/${childId}/gifts/${id}`, { method: "DELETE" });
    if (res.ok) {
      setError("");
      setGifts(gifts.filter((g) => g.id !== id));
    } else setError(failureMessage("증여 기록을 삭제", new Error(`서버 응답 ${res.status}`)));
  };

  return (
    <div className="space-y-4">
      {dialog}
      <div className="border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 space-y-3">
        <h2 className="text-base font-bold tracking-tight">
          입금/증여 기록 추가
          <InfoTip label="입금 유형 설명" align="start">
            정부·지자체에서 자녀 계좌로 직접 지급되는 돈은 “정부지원금”으로 기록하면 증여 한도 계산과 신고 관리에서 제외됩니다.
          </InfoTip>
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <button
            onClick={() => setGiftType("lump")}
            className={cn(
              "flex-1 h-9 text-xs font-medium border transition-colors",
              giftType === "lump"
                ? "border-indigo-500 bg-indigo-50 text-indigo-600 dark:bg-indigo-900/30 dark:text-indigo-300"
                : "border-zinc-200 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400"
            )}
          >
            일괄 증여
          </button>
          <button
            onClick={() => setGiftType("installment")}
            className={cn(
              "flex-1 h-9 text-xs font-medium border transition-colors",
              giftType === "installment"
                ? "border-indigo-500 bg-indigo-50 text-indigo-600 dark:bg-indigo-900/30 dark:text-indigo-300"
                : "border-zinc-200 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400"
            )}
          >
            분할(정기금) 증여
          </button>
          <button
            onClick={() => setGiftType("government_support")}
            className={cn(
              "flex-1 h-9 text-xs font-medium border transition-colors",
              giftType === "government_support"
                ? "border-brand bg-canvas-soft text-success"
                : "border-zinc-200 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400"
            )}
          >
            정부지원금
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="child-detail-1" className="block text-xs text-zinc-500 dark:text-zinc-400 mb-1">날짜</label>
            <input id="child-detail-1"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full h-10 border border-zinc-200 bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:border-zinc-700 dark:bg-zinc-800"
            />
          </div>
          <div>
            <label htmlFor="child-detail-2" className="block text-xs text-zinc-500 dark:text-zinc-400 mb-1">금액 (원)</label>
            <input id="child-detail-2"
              type="text"
              inputMode="numeric"
              value={amount}
              onChange={(e) => setAmount(formatIntegerInput(e.target.value))}
              placeholder="0"
              aria-invalid={amountError ? true : undefined}
              aria-describedby={amountError ? "child-detail-2-error" : undefined}
              className="w-full h-10 border border-zinc-200 bg-white px-3 text-sm text-right focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:border-zinc-700 dark:bg-zinc-800"
            />
            <IntegerFieldError id="child-detail-2-error" error={amountError} />
          </div>
        </div>
        <div>
          <label htmlFor="child-detail-3" className="block text-xs text-zinc-500 dark:text-zinc-400 mb-1">메모 (선택)</label>
          <input id="child-detail-3"
            type="text"
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
            placeholder={
              giftType === "installment"
                ? "예: 월 20만원 × 10년 정기금 계약"
                : giftType === "government_support"
                  ? "예: 아동수당, 부모급여, 지자체 지원금"
                  : "예: 세뱃돈, 입학축하금"
            }
            className="w-full h-10 border border-zinc-200 bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:border-zinc-700 dark:bg-zinc-800"
          />
        </div>

        {giftType === "government_support" && (
          <EmojiList className="bg-canvas-soft p-3 text-xs text-success">
            <EmojiLine emoji="🏛️">국가·지자체 지원금, 아동수당, 부모급여처럼 지급 주체가 부모가 아니고 자녀 계좌로 직접 들어온 돈은 증여가 아닌 별도 입금으로 관리합니다.</EmojiLine>
            <EmojiLine emoji="⚠️">부모가 받은 돈을 다시 자녀에게 넘기는 구조라면 사실관계에 따라 증여 이슈가 생길 수 있으니 증빙을 함께 보관하세요.</EmojiLine>
          </EmojiList>
        )}

        {giftType === "installment" && (
          <div className="bg-zinc-50 dark:bg-zinc-800/50 p-3 space-y-3">
            <p className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
              유기정기금 계약서·평가명세서 미리보기 (참고용 — 실제 신고는 홈택스 자동계산으로 확인)
            </p>
            <div className="grid grid-cols-2 gap-2">
              <input aria-label="월 납입액(원)"
                type="text"
                inputMode="numeric"
                value={installMonthly}
                onChange={(e) => setInstallMonthly(formatIntegerInput(e.target.value))}
                placeholder="월 납입액(원)"
                aria-invalid={installMonthlyError ? true : undefined}
                aria-describedby={installMonthlyError ? "child-install-monthly-error" : undefined}
                className="h-9 border border-zinc-200 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-900"
              />
              <input aria-label="개월 수"
                type="text"
                inputMode="numeric"
                value={installMonths}
                onChange={(e) => setInstallMonths(formatIntegerInput(e.target.value, { grouping: false }))}
                placeholder="개월 수"
                aria-invalid={installMonthsError ? true : undefined}
                aria-describedby={installMonthsError ? "child-install-months-error" : undefined}
                className="h-9 border border-zinc-200 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-900"
              />
            </div>
            <IntegerFieldError id="child-install-monthly-error" error={installMonthlyError} />
            <IntegerFieldError id="child-install-months-error" error={installMonthsError} />

            {pv > 0 && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 p-2">
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">정기금 시작일</p>
                    <p className="text-xs font-semibold">{date}</p>
                  </div>
                  <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 p-2">
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">정기금 마지막일</p>
                    <p className="text-xs font-semibold">{installmentLastDate}</p>
                  </div>
                  <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 p-2">
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">지급 시기</p>
                    <p className="text-xs font-semibold">매월 {paymentDay}일</p>
                  </div>
                  <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 p-2">
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">할인율</p>
                    <p className="text-xs font-semibold">연 3%</p>
                  </div>
                </div>

                <div className="border border-indigo-100 dark:border-indigo-900 bg-indigo-50 dark:bg-indigo-950/30 p-3 text-xs text-indigo-700 dark:text-indigo-300 leading-relaxed">
                  <b>{childName}</b>에게 매월 <b>{formatKRWFull(monthlyInstallmentAmount)}</b>씩 {installmentMonthCount}개월 지급하는 계약입니다.
                  원금 합계는 <b>{formatKRWFull(installmentPrincipal)}</b>, 연 3% 할인율 추정 평가액은 <b>{formatKRWFull(pv)}</b>입니다.
                </div>

                <p className="mb-1 text-xs text-zinc-500 dark:text-zinc-400 sm:hidden" aria-hidden="true">표가 넓으면 좌우로 밀어 보세요</p>

                <div tabIndex={0} role="region" aria-label="정기금 연도별 표" className="overflow-x-auto border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900">
                  <table className="w-full text-xs">

                  <caption className="sr-only">유기정기금 연도별 원금과 추정 평가액</caption>
                    <thead className="text-zinc-500 dark:text-zinc-400 border-b border-zinc-200 dark:border-zinc-700">
                      <tr>
                        <th scope="col" className="text-left font-medium px-2 py-1.5">년도</th>
                        <th scope="col" className="text-right font-medium px-2 py-1.5">불입년도</th>
                        <th scope="col" className="text-right font-medium px-2 py-1.5">횟수</th>
                        <th scope="col" className="text-right font-medium px-2 py-1.5">불입원금</th>
                        <th scope="col" className="text-right font-medium px-2 py-1.5">할인평가액</th>
                      </tr>
                    </thead>
                    <tbody>
                      {installmentRows.map((row) => (
                        <tr key={row.year} className="border-b border-zinc-100 dark:border-zinc-800 last:border-0">
                          <td className="px-2 py-1.5">{row.year}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{row.installmentYear}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{row.count}개월</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{formatKRWFull(row.principal)}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{formatKRWFull(row.pv)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  <span aria-hidden="true">📝 </span>증여계약서·평가명세서에 옮겨 적을 값입니다. 할인평가액은 참고용 추정치이니 신고 전 홈택스 자동계산과 맞는지 확인하세요.
                </p>
              </div>
            )}
          </div>
        )}

        {error && <p role="alert" className="text-xs leading-relaxed text-danger">{error}</p>}
        <button
          onClick={handleAdd}
          disabled={isAdding}
          className="w-full h-10 bg-indigo-500 text-white text-sm font-medium transition-colors hover:bg-indigo-600 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isAdding ? "추가 중..." : "입금 기록 추가"}
        </button>
      </div>

      {gifts.length === 0 ? (
        <EmojiLine emoji="🎁" as="p" size="sm" tone="mute" align="center" className="my-8">아직 입금/증여 기록이 없습니다.</EmojiLine>
      ) : (
        <div className="space-y-2">
          {gifts.map((g) => (
            <div
              key={g.id}
              className="flex items-center border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-4 py-3"
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5">
                  <span
                    className={cn(
                      "inline-flex items-center px-2 py-0.5 text-xs font-medium",
                      g.gift_type === "government_support"
                        ? "bg-canvas-soft text-success"
                        : g.gift_type === "installment"
                        ? "bg-caution-soft text-caution"
                        : "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400"
                    )}
                  >
                    {GIFT_TYPE_LABEL[g.gift_type] ?? g.gift_type}
                  </span>
                  {NON_GIFT_TYPES.has(g.gift_type) && (
                    <span className="inline-flex items-center px-2 py-0.5 text-xs font-medium bg-canvas-soft text-ink">
                      비증여
                    </span>
                  )}
                  {g.reported && (
                    <span className="inline-flex items-center px-2 py-0.5 text-xs font-medium bg-canvas-soft text-success">
                      신고완료
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  {g.date}
                  {g.memo && ` · ${g.memo}`}
                </p>
              </div>
              <p className="text-sm font-bold text-indigo-600 dark:text-indigo-300 mx-3">
                {formatKRWFull(g.amount)}
              </p>
              <div className="flex items-center gap-2 shrink-0">
                {NON_GIFT_TYPES.has(g.gift_type) ? (
                  <span className="text-xs px-2 py-1 border border-hairline text-success">
                    신고제외
                  </span>
                ) : (
                  <button
                    onClick={() => toggleReported(g)}
                    className={cn(
                      "text-xs px-2 py-1 border transition-colors",
                      g.reported
                        ? "border-zinc-200 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400"
                        : "border-indigo-200 dark:border-indigo-800 text-indigo-500 dark:text-indigo-300"
                    )}
                  >
                    {g.reported ? "신고취소" : "신고완료"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleDelete(g.id)}
                  aria-label={`${g.date} 입금·증여 기록 삭제`}
                  className="-my-2 -mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center text-zinc-600 transition-colors hover:text-danger dark:text-zinc-400"
                >
                  <svg aria-hidden="true" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function HoldingsTab({
  childId,
  holdings,
  setHoldings,
}: {
  childId: string;
  holdings: ChildHoldingRow[];
  setHoldings: (h: ChildHoldingRow[]) => void;
}) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [shares, setShares] = useState("");
  const [avgPrice, setAvgPrice] = useState("");
  const [currentPrice, setCurrentPrice] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [error, setError] = useState("");
  const { confirm, dialog } = useConfirmDialog();
  // 목록 세대: 화면에서 목록을 바꿀 때마다(국내 추가·삭제) 올린다. 재조회는 시작 때 세대를 적어 두고,
  // 응답이 왔을 때 세대가 바뀌었으면 옛 목록이므로 버리고 다시 받는다.
  const listVersionRef = useRef(0);
  // 재조회 번호: 더 나중에 시작한 재조회가 있으면 앞선 재조회 응답은 버린다(나중 것이 적용한다).
  const reloadSeqRef = useRef(0);

  // 보유 수량·현재가는 필수, 평균 매수가는 선택(비우면 '알 수 없음' — 서버는 빠진 값을 0 으로 두고 화면은 0 을 모름으로 그린다)
  const [tried, setTried] = useState(false);
  const sharesError = tried ? requiredIntegerError("보유 수량", shares) : integerFieldError("보유 수량", shares);
  const avgPriceError = integerFieldError("평균 매수가", avgPrice);
  const currentPriceError = tried ? requiredIntegerError("현재가", currentPrice) : integerFieldError("현재가", currentPrice);

  const handleAdd = async () => {
    const lack = missingFields([[Boolean(code.trim()), "종목코드"], [Boolean(name.trim()), "종목명"]]);
    if (lack.length) { setError(`${lack.join("·")}${josa(lack.join("·"), "을/를")} 입력해 주세요.`); return; }
    setTried(true);
    const sharesValue = parseIntegerInput(shares);
    const avgPriceValue = parseIntegerInput(avgPrice);
    const currentPriceValue = parseIntegerInput(currentPrice);
    const numberError = requiredIntegerError("보유 수량", shares) ?? integerFieldError("평균 매수가", avgPrice) ?? requiredIntegerError("현재가", currentPrice);
    if (numberError || sharesValue === null || currentPriceValue === null) { setError(numberError ?? "숫자 칸을 확인해 주세요."); return; }
    setIsAdding(true);
    setError("");
    try {
      const res = await fetch(`/api/children/${childId}/holdings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: code.trim(),
          name: name.trim(),
          shares: sharesValue,
          ...(avgPriceValue === null ? {} : { avgPrice: avgPriceValue }),
          currentPrice: currentPriceValue,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "추가 실패");
      listVersionRef.current += 1;
      setHoldings([...holdings.filter((h) => h.code !== data.code), data]);
      setCode("");
      setName("");
      setShares("");
      setAvgPrice("");
      setCurrentPrice("");
      setTried(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setIsAdding(false);
    }
  };

  // 해외 종목은 POST 응답에 평가(valuation)가 없으므로 목록을 다시 받아 원본 통화·원화 평가를 그린다
  // 늦게 온 응답이 그 사이의 삭제·추가를 옛 목록으로 덮어쓰지 않게, 세대가 바뀌었으면 다시 받는다(최대 3번).
  const reloadHoldings = async () => {
    const seq = ++reloadSeqRef.current;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const startVersion = listVersionRef.current;
        const res = await fetch(`/api/children/${childId}/holdings`);
        if (!res.ok) throw new Error(`서버 응답 ${res.status}`);
        const rows = (await res.json()) as ChildHoldingRow[];
        if (seq !== reloadSeqRef.current) return;
        if (listVersionRef.current !== startVersion) continue;
        setHoldings(rows);
        setError("");
        return;
      }
    } catch (err) {
      if (seq === reloadSeqRef.current) setError(failureMessage("보유 종목 목록을 새로고침", err as Error));
    }
  };

  const handleDelete = async (id: string) => {
    const target = holdings.find((h) => h.id === id);
    const ok = await confirm({
      title: `${target ? `"${target.name}" 종목` : "이 종목"}을 삭제하시겠습니까?`,
      body: "이 자녀 계좌의 보유 종목에서 빠집니다.",
      confirmLabel: "종목 삭제",
    });
    if (!ok) return;
    const res = await fetch(`/api/children/${childId}/holdings/${id}`, { method: "DELETE" });
    if (res.ok) {
      setError("");
      listVersionRef.current += 1;
      setHoldings(holdings.filter((h) => h.id !== id));
    } else setError(failureMessage(target ? `"${target.name}" 종목 삭제` : "종목 삭제", new Error(`서버 응답 ${res.status}`)));
  };

  return (
    <div className="space-y-4">
      {dialog}
      <div className="border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 space-y-3">
        <h2 className="text-base font-bold tracking-tight">보유 종목 추가</h2>
        <div className="grid grid-cols-2 gap-3">
          <input aria-label="종목코드"
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="종목코드"
            className="h-10 border border-zinc-200 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-800"
          />
          <input aria-label="종목명"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="종목명"
            className="h-10 border border-zinc-200 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-800"
          />
          <div className="min-w-0">
            <input aria-label="보유 수량"
              type="text"
              inputMode="numeric"
              value={shares}
              onChange={(e) => setShares(formatIntegerInput(e.target.value))}
              placeholder="보유 수량"
              aria-invalid={sharesError ? true : undefined}
              aria-describedby={sharesError ? "child-holding-shares-error" : undefined}
              className="h-10 w-full border border-zinc-200 bg-white px-3 text-sm text-right dark:border-zinc-700 dark:bg-zinc-800"
            />
            <IntegerFieldError id="child-holding-shares-error" error={sharesError} />
          </div>
          <div className="min-w-0">
            <input aria-label="평균 매수가"
              type="text"
              inputMode="numeric"
              value={avgPrice}
              onChange={(e) => setAvgPrice(formatIntegerInput(e.target.value))}
              placeholder="평균 매수가"
              aria-invalid={avgPriceError ? true : undefined}
              aria-describedby={avgPriceError ? "child-holding-avg-error" : undefined}
              className="h-10 w-full border border-zinc-200 bg-white px-3 text-sm text-right dark:border-zinc-700 dark:bg-zinc-800"
            />
            <IntegerFieldError id="child-holding-avg-error" error={avgPriceError} />
          </div>
          <div className="col-span-2">
            <input aria-label="현재가"
              type="text"
              inputMode="numeric"
              value={currentPrice}
              onChange={(e) => setCurrentPrice(formatIntegerInput(e.target.value))}
              placeholder="현재가"
              aria-invalid={currentPriceError ? true : undefined}
              aria-describedby={currentPriceError ? "child-holding-current-error" : undefined}
              className="h-10 w-full border border-zinc-200 bg-white px-3 text-sm text-right dark:border-zinc-700 dark:bg-zinc-800"
            />
            <IntegerFieldError id="child-holding-current-error" error={currentPriceError} />
          </div>
        </div>
        {error && <p role="alert" className="text-xs leading-relaxed text-danger">{error}</p>}
        <button
          onClick={handleAdd}
          disabled={isAdding}
          className="w-full h-10 bg-indigo-500 text-white text-sm font-medium transition-colors hover:bg-indigo-600 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isAdding ? "추가 중..." : "종목 추가"}
        </button>
      </div>

      <ChildForeignAdd childId={childId} onAdded={reloadHoldings} />

      {holdings.length === 0 ? (
        <EmojiLine emoji="💰" as="p" size="sm" tone="mute" align="center" className="my-8">등록된 보유 종목이 없습니다.</EmojiLine>
      ) : (
        <div className="space-y-2">
          {holdings.map((h) => {
            const fv = isForeignValuation(h.valuation) ? h.valuation : null;
            if (fv) return <ForeignChildHoldingRow key={h.id} h={h} v={fv} onDelete={() => handleDelete(h.id)} />;
            // 평가가 없는 행도 옛 컬럼이 null 일 수 있다(외화 행) — 메서드·산술 전에 0 으로 본다
            const sharesNum = Number(h.shares ?? 0);
            const currentValue = sharesNum * Number(h.current_price ?? 0);
            const costValue = sharesNum * Number(h.avg_price ?? 0);
            const pnl = currentValue - costValue;
            return (
              <div
                key={h.id}
                className="flex items-center border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-4 py-3"
              >
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold">{h.name}</p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">{h.code} · {sharesNum.toLocaleString()}주</p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">평균단가 {domesticAvgPriceLabel(h)}</p>
                </div>
                <div className="text-right mx-3">
                  <p className="text-sm font-semibold">{formatKRW(currentValue)}</p>
                  {costValue > 0 && (
                    <p className={cn("text-xs tabular-nums", pnlTextClass(pnl))}>
                      {formatPnlKRW(pnl)}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => handleDelete(h.id)}
                  aria-label={`${h.name} 종목 삭제`}
                  className="-my-2 -mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center text-zinc-600 transition-colors hover:text-danger dark:text-zinc-400"
                >
                  <svg aria-hidden="true" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * 국내(원화) 보유 평균단가: 서버 평가의 평단(원본 통화 = 원화)을 먼저 쓰고, 없으면 옛 정수 컬럼.
 * 평단을 모르면(원가 수량 0, 값 없음·0) "알 수 없음" — 0원으로 그리지 않는다.
 */
export function domesticAvgPriceLabel(h: Pick<ChildHoldingRow, "avg_price" | "valuation">): string {
  const fromValuation = h.valuation ? h.valuation.avg_price_original : undefined;
  if (fromValuation !== undefined) return fromValuation === null ? UNKNOWN_LABEL : formatKRWFull(Number(fromValuation));
  const legacy = Number(h.avg_price);
  return Number.isFinite(legacy) && legacy > 0 ? formatKRWFull(legacy) : UNKNOWN_LABEL;
}

/**
 * 자녀 외화 보유 한 줄 — 원본 통화 평가액·수량×현재가와 원화 평가(환율 기준). 자녀 보유는 결제액 기록이 없어
 * 환율 손익·수수료·기타는 "알 수 없음"으로 보인다(서버 값 그대로).
 */
function ForeignChildHoldingRow({ h, v, onDelete }: { h: ChildHoldingRow; v: HoldingValuationFields; onDelete: () => void }) {
  return (
    <>
      <div className="flex items-center border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-4 py-3" data-testid="child-foreign-holding">
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold">{h.name}</p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
            {h.code} · {formatQuantity(v.shares_dec)}주 × {formatUnitPrice(v.current_price_original, v.currency_code)}
          </p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
            평균단가 {v.avg_price_original === null ? UNKNOWN_LABEL : formatUnitPrice(v.avg_price_original, v.currency_code)}
          </p>
          {v.valuation_included && <PnlSplit compact parts={{ price: v.price_pnl_krw, fx: v.fx_pnl_krw, feeOther: v.fee_other_krw }} />}
        </div>
        <div className="text-right mx-3">
          <p className="text-sm font-semibold tabular-nums">{formatMoney(v.market_value_original, v.currency_code)}</p>
          <p className="text-xs tabular-nums text-ink-mute">
            {v.valuation_included && v.market_value_krw !== null ? formatKRW(Number(v.market_value_krw)) : "환율 없음"}
          </p>
          <FxStatusNote status={v.fx_status} asOf={v.fx_as_of} isStale={v.fx_is_stale} />
        </div>
        <button
          type="button"
          onClick={onDelete}
          aria-label={`${h.name} 종목 삭제`}
          className="-my-2 -mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center text-zinc-600 transition-colors hover:text-danger dark:text-zinc-400"
        >
          <svg aria-hidden="true" className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
    </>
  );
}

type ForeignSearchItem = { code: string; name: string; market: string; quoteCode: string };

/** GET /api/market/search-stocks?include=foreign 응답에서 해외 종목(quoteCode 있음)만 고른다 */
export function toForeignSearchItems(data: unknown): ForeignSearchItem[] {
  const rows = (data as { items?: unknown } | null)?.items;
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row): row is Record<string, unknown> => Boolean(row) && typeof (row as Record<string, unknown>).quoteCode === "string")
    .map((row) => ({
      code: String(row.code ?? ""),
      name: String(row.name ?? ""),
      market: String(row.market ?? ""),
      quoteCode: String(row.quoteCode),
    }))
    .filter((row) => row.code && row.name && row.quoteCode);
}

/**
 * 자녀 계좌 해외 종목 추가 — 외화 입력이 열렸을 때만 보인다. 검색에서 고른 해외 종목을 대시보드와 같은
 * ForeignHoldingForm 으로 확인·등록하고, 원본 통화 수량·평단을 자녀 보유로 저장한다.
 */
function ChildForeignAdd({ childId, onAdded }: { childId: string; onAdded: () => void | Promise<void> }) {
  const { foreignWritesEnabled } = useMoney();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ForeignSearchItem[]>([]);
  const [selected, setSelected] = useState<ForeignSearchItem | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [notice, setNotice] = useState("");
  // 지금 열린 폼의 종목(같은 검색 결과를 다시 골라도 새 객체 — 폼 세대). 저장 응답이 늦게 와도
  // 그 사이 다른 종목을 골랐거나 검색어를 바꿨으면 현재 선택·검색어를 지우지 않는다.
  const selectedRef = useRef<ForeignSearchItem | null>(null);
  const choose = (item: ForeignSearchItem | null) => {
    selectedRef.current = item;
    setSelected(item);
  };

  useEffect(() => {
    const q = query.trim();
    // 결과·오류는 입력이 바뀔 때(onChange) 지운다 — 여기서는 조회만
    if (!foreignWritesEnabled || q.length < 1 || selected) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      fetch(`/api/market/search-stocks?${new URLSearchParams({ q, include: "foreign" })}`, { signal: controller.signal })
        .then(async (res) => {
          const data = await res.json().catch(() => null);
          setResults(toForeignSearchItems(data).slice(0, 8));
          setSearchError(res.ok ? "" : String(data?.error ?? "종목을 검색하지 못했습니다."));
        })
        .catch((err) => {
          if ((err as Error).name !== "AbortError") {
            setResults([]);
            setSearchError("종목을 검색하지 못했습니다.");
          }
        })
        .finally(() => setSearching(false));
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, selected, foreignWritesEnabled]);

  if (!foreignWritesEnabled) return null;

  return (
    <div className="border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 space-y-3" data-testid="child-foreign-add">
      <h2 className="text-base font-bold tracking-tight">해외 종목 추가</h2>
      <p className="text-xs text-zinc-500 dark:text-zinc-400">
        해외 종목을 검색해 고르면 원본 통화로 수량·평균단가를 넣습니다. 통화·현재가는 서버가 시세 출처에서 확인합니다.
      </p>
      <input
        aria-label="해외 종목 검색"
        type="text"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          choose(null);
          setResults([]);
          setSearchError("");
          setNotice("");
        }}
        placeholder="예: AAPL, 애플"
        className="h-10 w-full border border-zinc-200 bg-white px-3 text-sm dark:border-zinc-700 dark:bg-zinc-800"
      />
      {query.trim() && !selected && (
        <div className="max-h-56 overflow-y-auto border border-zinc-200 dark:border-zinc-800">
          {searching ? (
            <p className="p-3 text-xs text-zinc-500 dark:text-zinc-400">검색 중...</p>
          ) : searchError ? (
            <p role="alert" className="p-3 text-xs text-danger">{searchError}</p>
          ) : results.length === 0 ? (
            <p className="p-3 text-xs text-zinc-500 dark:text-zinc-400">해외 종목 검색 결과가 없습니다.</p>
          ) : (
            results.map((item) => (
              <button
                key={item.quoteCode}
                type="button"
                onClick={() => {
                  choose(item);
                  setQuery(`${item.code} ${item.name}`);
                  setResults([]);
                }}
                className="flex w-full items-start justify-between gap-3 border-b border-zinc-100 px-3 py-2 text-left hover:bg-indigo-50 dark:border-zinc-800 dark:hover:bg-indigo-500/10"
              >
                <span className="min-w-0">
                  <span className="block text-xs font-semibold tabular-nums text-indigo-600 dark:text-indigo-300">{item.code}</span>
                  <span className="mt-0.5 block text-sm font-bold">{item.name}</span>
                </span>
                <span className="shrink-0 text-xs text-zinc-500 dark:text-zinc-400">해외 · {item.market}</span>
              </button>
            ))
          )}
        </div>
      )}
      {selected && (
        <ForeignHoldingForm
          key={selected.quoteCode}
          quoteCode={selected.quoteCode}
          displayName={selected.name}
          childId={childId}
          onAdded={async (name) => {
            if (selectedRef.current === selected) {
              choose(null);
              setQuery("");
            }
            setNotice(`"${name}" 종목을 추가했습니다.`);
            await onAdded();
          }}
        />
      )}
      {notice && <p role="status" className="text-xs text-success">{notice}</p>}
    </div>
  );
}
