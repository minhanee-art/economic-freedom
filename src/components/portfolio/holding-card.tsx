"use client";

import { useState } from "react";
import type { CSSProperties } from "react";
import type { CostBasis, Holding, HoldingWithPnL } from "@/types";
import { formatKRW, formatKRWFull, formatPnlKRW, pnlTextClass, cn, formatTargetGap } from "@/lib/utils";
import { getCategoryColor } from "@/lib/colors";
import { CATEGORIES } from "@/lib/constants";
import { inferHoldingClassification } from "@/lib/holding-classification";
import { StatusLine } from "@/components/dashboard/status-line";
import { InfoTip } from "@/components/ui/info-tip";
import Link from "next/link";
import { FxStatusNote, isForeignValuation, PnlSplit, useMoney } from "@/components/portfolio/money";
import { formatMoney, formatMoneyOrUnknown, formatQuantity, formatUnitPrice } from "@/lib/currency-format";
import { ForeignTradeForm, type ForeignTradeAction } from "@/components/portfolio/foreign-trade-form";

interface HoldingCardProps {
  holding: HoldingWithPnL;
  portfolioTotalValue?: number;
  onTargetPctChange?: (holdingId: string, targetPct: number) => Promise<void>;
  /** 외화 보유 매매면 foreign 이 함께 온다(이 경우 holding 의 옛 숫자 필드는 null — 부르는 쪽은 서버 평가를 다시 받는다) */
  onTradeComplete?: (result: { holding: Holding; costBasis: CostBasis | null; foreign?: unknown }) => void;
  onHoldingDetailsChange?: (holdingId: string, patch: { code?: string; name?: string; shares?: number; avg_price?: number; category?: string; sub_category?: string }) => Promise<void>;
  isSavingTargetPct?: boolean;
}

type TradeAction = "buy" | "sell";

const MANAGER_PREFIX =
  /^\s*(미래에셋(?:증권|자산운용)?|삼성(?:증권|자산운용)?|한화(?:투자증권|자산운용)?|한국투자(?:증권|신탁운용)?|KB(?:증권|자산운용)?|신한(?:투자증권|자산운용)?|키움(?:증권|자산운용)?|NH(?:-Amundi)?(?:투자증권|자산운용)?|타임폴리오(?:자산운용)?|마이다스(?:에셋)?(?:자산운용)?)\s*/;
// 접두어 바로 뒤에 오는 ETF 브랜드 — 이 경우에만 접두어가 운용사 이름이다
const ETF_BRAND = /^(KODEX|TIGER|ACE|RISE|KBSTAR|SOL|PLUS|ARIRANG|HANARO|KOSEF|KIWOOM|TIMEFOLIO|KoAct|1Q|WON|BNK|TREX|FOCUS|UNICORN|VITA|마이다스|히어로즈|파워|에셋플러스)/i;
const FUND_SUFFIX = /증권상장지수투자신탁.*$/;

/**
 * 증권사 가져오기 등의 긴 ETF/펀드 원문 이름(예: '삼성 KODEX 200 증권상장지수투자신탁(주식)', '미래에셋TIGER…')에서만
 * 운용사 접두어와 '증권상장지수투자신탁…' 꼬리를 뗀다. 회사 이름(삼성전자, KB금융, 키움증권 등)은 그대로 둔다.
 */
export function formatHoldingName(name: string): string {
  const isFundName = /투자신탁|상장지수/.test(name);
  const match = name.match(MANAGER_PREFIX);
  const rest = match ? name.slice(match[0].length) : name;
  const strippedName = match && rest && (isFundName || ETF_BRAND.test(rest)) ? rest : name;
  return strippedName.replace(FUND_SUFFIX, "").trim() || strippedName.trim() || name;
}

function inferHoldingCode(name: string): string {
  const normalized = name.replace(/\s/g, "");
  if (
    normalized.includes("TIGER미국S&P500") ||
    normalized.includes("TIGER미국SP500") ||
    normalized.includes("TIGER미국에스앤피500")
  ) {
    return "360750";
  }
  return "";
}

export function HoldingCard({
  holding: h,
  portfolioTotalValue,
  onTargetPctChange,
  onTradeComplete,
  onHoldingDetailsChange,
  isSavingTargetPct = false,
}: HoldingCardProps) {
  const { mode, currencies, foreignWritesEnabled } = useMoney();
  // 외화 보유: 금액은 서버 평가값(valuation)으로 보인다. 원본 통화 보기면 그 통화로, 원화 보기면 원화 환산으로.
  const fv = isForeignValuation(h.valuation) ? h.valuation : null;
  const showOriginal = fv !== null && mode === "original";
  const fxMissing = fv !== null && !fv.valuation_included;
  // 외화 매매 입력: 통화 자릿수는 /api/config currencies 에서만 읽는다(없으면 폼을 열지 않는다)
  const fvMinorUnit = fv ? (currencies.find((c) => c.code === fv.currency_code)?.minor_unit ?? null) : null;
  const fvHasShares = fv !== null && /[1-9]/.test(fv.shares_dec);
  const [foreignTradeAction, setForeignTradeAction] = useState<ForeignTradeAction | null>(null);
  const [foreignTradeStatus, setForeignTradeStatus] = useState("");
  // 외화 매매 저장 중에는 매수·매도 전환(폼 닫기·다시 열기)을 막는다 — 새 폼으로 같은 거래를 다시 제출하지 못하게
  const [foreignTradeSaving, setForeignTradeSaving] = useState(false);
  const diff = h.actual_pct - h.target_pct;
  const showDiff = h.target_pct > 0 && Math.abs(diff) >= 3;
  const hasPnL = h.total_cost > 0;
  const avgPrice = Math.round(h.avg_price || 0);
  const profitLossPctLabel = hasPnL
    ? `${h.profit_loss_pct >= 0 ? "+" : ""}${h.profit_loss_pct.toFixed(1)}%`
    : "-";
  const targetPct = Math.max(0, Math.min(100, h.target_pct));
  const actualPct = Math.max(0, Math.min(100, h.actual_pct));
  const displayName = formatHoldingName(h.name);
  const inferredCode = inferHoldingCode(h.name);
  const displayCode = h.code || inferredCode;
  const isCodeInferred = !h.code && Boolean(inferredCode);
  const [targetDraft, setTargetDraft] = useState<{
    holdingId: string;
    targetPct: number;
    value: string;
  } | null>(null);
  const targetInput =
    targetDraft?.holdingId === h.id && targetDraft.targetPct === h.target_pct
      ? targetDraft.value
      : h.target_pct.toFixed(1);
  const parsedTargetInput = Number(targetInput);
  const hasTargetChange =
    Number.isFinite(parsedTargetInput) && parsedTargetInput !== h.target_pct;
  const [tradeAction, setTradeAction] = useState<TradeAction | null>(null);
  const [tradeQuantity, setTradeQuantity] = useState("1");
  const [tradePrice, setTradePrice] = useState(String(Math.round(h.current_price)));
  const [showDetailsEditor, setShowDetailsEditor] = useState(false);
  const [codeDraft, setCodeDraft] = useState(h.code || inferHoldingCode(h.name));
  const [nameDraft, setNameDraft] = useState(h.name);
  const [sharesDraft, setSharesDraft] = useState(String(h.shares));
  const [avgPriceDraft, setAvgPriceDraft] = useState(String(Math.round(h.avg_price || 0)));
  const [isSavingDetails, setIsSavingDetails] = useState(false);
  const [isSavingCategory, setIsSavingCategory] = useState(false);
  const [detailsStatus, setDetailsStatus] = useState("");
  const [isTrading, setIsTrading] = useState(false);
  const [tradeStatus, setTradeStatus] = useState("");
  const tradeUnitPrice = Number(tradePrice);
  const validTradePrice = Number.isFinite(tradeUnitPrice) && tradeUnitPrice > 0;
  const effectivePortfolioTotalValue = portfolioTotalValue ?? h.current_value;
  const targetRatio = h.target_pct / 100;
  const targetBuyQuantity =
    h.target_pct > 0 && h.target_pct < 100 && validTradePrice
      ? Math.max(
          0,
          Math.ceil(
            (targetRatio * effectivePortfolioTotalValue - h.current_value) /
              (tradeUnitPrice * (1 - targetRatio))
          )
        )
      : 0;
  const targetSellQuantity =
    h.target_pct <= 0 && validTradePrice
      ? h.shares
      : h.target_pct < 100 && validTradePrice
      ? Math.min(
          h.shares,
          Math.max(
            0,
            Math.ceil(
              (h.current_value - targetRatio * effectivePortfolioTotalValue) /
                (tradeUnitPrice * (1 - targetRatio))
            )
          )
        )
      : 0;
  const targetBuyCost = targetBuyQuantity * (validTradePrice ? tradeUnitPrice : 0);
  const targetSellAmount = targetSellQuantity * (validTradePrice ? tradeUnitPrice : 0);
  const projectedPctAfterTargetBuy =
    effectivePortfolioTotalValue + targetBuyCost > 0
      ? ((h.current_value + targetBuyCost) / (effectivePortfolioTotalValue + targetBuyCost)) * 100
      : 0;
  const projectedPctAfterTargetSell =
    effectivePortfolioTotalValue - targetSellAmount > 0
      ? Math.max(
          0,
          ((h.current_value - targetSellAmount) /
            (effectivePortfolioTotalValue - targetSellAmount)) *
            100
        )
      : 0;
  const enteredQuantity = Number(tradeQuantity) || 0;
  const enteredTradeAmount = enteredQuantity * (Number(tradePrice) || 0);

  async function saveTargetPct() {
    if (!onTargetPctChange) return;
    const nextTargetPct = Number(targetInput);
    if (!Number.isFinite(nextTargetPct)) return;
    const clampedTargetPct = Math.max(0, Math.min(100, nextTargetPct));
    setTargetDraft({
      holdingId: h.id,
      targetPct: h.target_pct,
      value: clampedTargetPct.toFixed(1),
    });
    if (clampedTargetPct === h.target_pct) return;
    await onTargetPctChange(h.id, clampedTargetPct);
  }

  async function saveDetails() {
    if (!onHoldingDetailsChange) return;
    const nextShares = Number(sharesDraft);
    const nextCode = codeDraft.trim() || inferHoldingCode(h.name);
    const nextName = nameDraft.trim();
    const nextAvgPrice = Number(avgPriceDraft);
    if (!nextName) {
      setDetailsStatus("상품명을 입력해주세요.");
      return;
    }
    if (!Number.isInteger(nextShares) || nextShares < 0) {
      setDetailsStatus("보유수량은 0 이상 정수로 입력해주세요.");
      return;
    }
    if (!Number.isFinite(nextAvgPrice) || nextAvgPrice < 0 || (nextShares > 0 && nextAvgPrice <= 0)) {
      setDetailsStatus("보유수량이 있으면 평균단가는 0보다 커야 합니다.");
      return;
    }
    if (nextCode && !/^[0-9A-Za-z]{1,12}$/.test(nextCode)) {
      setDetailsStatus("종목번호는 숫자/영문 12자 이하로 입력해주세요.");
      return;
    }
    if (nextCode === h.code && nextName === h.name && nextShares === h.shares && nextAvgPrice === Math.round(h.avg_price || 0)) {
      setShowDetailsEditor(false);
      return;
    }

    setIsSavingDetails(true);
    setDetailsStatus("");
    try {
      await onHoldingDetailsChange(h.id, { code: nextCode, name: nextName, shares: nextShares, avg_price: nextAvgPrice });
      setDetailsStatus("종목 정보 정정 완료");
      setShowDetailsEditor(false);
    } catch (err) {
      setDetailsStatus((err as Error).message);
    } finally {
      setIsSavingDetails(false);
    }
  }

  async function saveCategory(nextCategory: string) {
    if (!onHoldingDetailsChange || nextCategory === h.category) return;
    setIsSavingCategory(true);
    setDetailsStatus("");
    try {
      const inferred = inferHoldingClassification(h.name, nextCategory);
      await onHoldingDetailsChange(h.id, {
        category: nextCategory,
        sub_category: inferred.category === nextCategory ? inferred.subCategory : nextCategory,
      });
      setDetailsStatus("테마 변경 완료");
    } catch (err) {
      setDetailsStatus((err as Error).message);
    } finally {
      setIsSavingCategory(false);
    }
  }

  async function executeTrade() {
    if (!tradeAction) return;
    const quantity = Number(tradeQuantity);
    const price = Number(tradePrice);
    if (!Number.isInteger(quantity) || quantity <= 0) {
      setTradeStatus("수량은 1주 이상 정수로 입력해주세요.");
      return;
    }
    if (tradeAction === "sell" && quantity > h.shares) {
      setTradeStatus("보유 수량보다 많이 매도할 수 없습니다.");
      return;
    }
    if (!Number.isFinite(price) || price < 0) {
      setTradeStatus("가격을 올바르게 입력해주세요.");
      return;
    }

    setIsTrading(true);
    setTradeStatus("");
    try {
      const res = await fetch("/api/trades", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          holdingId: h.id,
          action: tradeAction,
          quantity,
          price,
          date: new Date().toISOString().split("T")[0],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "거래 저장 실패");
      onTradeComplete?.(data);
      setTradeStatus(`${tradeAction === "buy" ? "매수" : "매도"} 반영 완료`);
      setTradeAction(null);
      setTradeQuantity("1");
    } catch (err) {
      setTradeStatus((err as Error).message);
    } finally {
      setIsTrading(false);
    }
  }

  return (
    <div className="flex overflow-hidden border border-hairline bg-white shadow-card transition-shadow hover:shadow-float dark:border-zinc-800 dark:bg-zinc-900">

      <div className="flex-1 space-y-3 px-4 py-3">
        {/* 상단: 종목명 + 코드 */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={cn(
                  "inline-flex items-center border px-2.5 py-1 text-sm font-semibold tabular-nums shadow-card",
                  displayCode
                    ? "border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-200"
                    : "border-danger-line bg-danger-soft text-danger"
                )}
              >
                {displayCode ? `종목코드 ${displayCode}` : "종목코드 미등록"}
              </span>
              {isCodeInferred && (
                <span className="border border-caution/30 bg-caution-soft px-2 py-1 text-xs font-bold text-caution">
                  이름 기준 추정
                </span>
              )}
            </div>
            <p className="mt-2 break-keep text-base font-semibold leading-6 text-zinc-950 dark:text-white">
              {displayName}
            </p>
            <p className="mt-1 text-xs font-semibold leading-4 text-zinc-500 dark:text-zinc-400">
              원문: {h.name}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
              <span className="flex items-center gap-1.5 text-xs font-bold text-zinc-500 dark:text-zinc-400"><span aria-hidden="true" className="dot-bg inline-block h-2 w-2" style={{"--dot-bg": getCategoryColor(h.category) } as CSSProperties} />테마</span>
              <select
                value={h.category}
                onChange={(e) => saveCategory(e.target.value)}
                disabled={!onHoldingDetailsChange || isSavingCategory}
                className="h-8 border border-zinc-200 bg-white px-2 text-xs font-semibold text-zinc-700 outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                aria-label={`${h.name} 테마 변경`}
              >
                {CATEGORIES.map((category) => (
                  <option key={category} value={category}>{category}</option>
                ))}
              </select>
              <span className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                {isSavingCategory ? "저장 중" : h.sub_category}
              </span>
            </div>
          </div>
          <div className="sm:text-right">
            {fv ? (
              <>
                <p className="text-sm font-semibold tabular-nums" data-testid="holding-value">
                  {showOriginal
                    ? formatMoney(fv.market_value_original, fv.currency_code, currencies)
                    : fxMissing
                      ? "환율 없음"
                      : formatKRW(h.current_value)}
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                  {formatQuantity(fv.shares_dec)}주 × {formatUnitPrice(fv.current_price_original, fv.currency_code, currencies)}
                </p>
                <FxStatusNote status={fv.fx_status} asOf={fv.fx_as_of} isStale={fv.fx_is_stale} />
              </>
            ) : (
              <>
                <p className="text-sm font-semibold tabular-nums">{formatKRW(h.current_value)}</p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                  {Number(h.shares).toLocaleString()}주 × {formatKRWFull(h.current_price)}
                </p>
              </>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          <div className="border border-zinc-100 bg-zinc-50 px-2 py-1.5 dark:border-zinc-800 dark:bg-zinc-950/50">
            <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">평균단가</p>
            <p className="mt-0.5 text-xs font-semibold tabular-nums text-zinc-800 dark:text-zinc-100">
              {fv
                ? fv.avg_price_original === null
                  ? "-"
                  : formatUnitPrice(fv.avg_price_original, fv.currency_code, currencies)
                : avgPrice > 0 ? formatKRWFull(avgPrice) : "-"}
            </p>
          </div>
          <div className="border border-zinc-100 bg-zinc-50 px-2 py-1.5 dark:border-zinc-800 dark:bg-zinc-950/50">
            <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">수익률</p>
            <p className={`mt-0.5 text-xs font-semibold tabular-nums ${
              !hasPnL
                ? "text-zinc-500 dark:text-zinc-400"
                : pnlTextClass(h.profit_loss_pct)
            }`}>
              {profitLossPctLabel}
            </p>
          </div>
          <div className="border border-zinc-100 bg-zinc-50 px-2 py-1.5 dark:border-zinc-800 dark:bg-zinc-950/50">
            <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">평가손익</p>
            <p className={`mt-0.5 text-xs font-semibold tabular-nums ${
              !hasPnL
                ? "text-zinc-500 dark:text-zinc-400"
                : pnlTextClass(h.profit_loss)
            }`}>
              {fxMissing ? "환율 없음" : hasPnL ? formatPnlKRW(h.profit_loss) : "-"}
            </p>
          </div>
          <div className="border border-zinc-100 bg-zinc-50 px-2 py-1.5 dark:border-zinc-800 dark:bg-zinc-950/50">
            <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">현재가</p>
            <p className="mt-0.5 text-xs font-semibold tabular-nums text-zinc-800 dark:text-zinc-100">
              {fv
                ? showOriginal || fxMissing
                  ? formatUnitPrice(fv.current_price_original, fv.currency_code, currencies)
                  : formatKRWFull(h.current_price)
                : formatKRWFull(h.current_price)}
            </p>
          </div>
        </div>
        {fv && hasPnL && !fxMissing && (
          <div className="border border-zinc-100 bg-zinc-50 px-2 py-1.5 dark:border-zinc-800 dark:bg-zinc-950/50">
            <p className="mb-0.5 text-xs font-bold text-zinc-500 dark:text-zinc-400">손익 나누어 보기 (원)</p>
            <PnlSplit parts={{ price: fv.price_pnl_krw, fx: fv.fx_pnl_krw, feeOther: fv.fee_other_krw }} />
            {showOriginal && (
              <p className="mt-0.5 text-xs text-ink-mute tabular-nums">
                원가 {formatMoneyOrUnknown(fv.total_cost_original, fv.currency_code, currencies)}
              </p>
            )}
          </div>
        )}

        {/* 목표 비중 vs 현재 보유 비중 */}
        <div className="border border-zinc-100 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950/50">
          <div className="mb-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">내 목표 비중</span>
            <div className="flex items-center gap-2">
              <input
                type="number"
                inputMode="decimal"
                min="0"
                max="100"
                step="0.5"
                value={targetInput}
                onFocus={(e) => {
                  if (e.currentTarget.value === "0" || e.currentTarget.value === "0.0") {
                    setTargetDraft({
                      holdingId: h.id,
                      targetPct: h.target_pct,
                      value: "",
                    });
                  }
                }}
                onChange={(e) =>
                  setTargetDraft({
                    holdingId: h.id,
                    targetPct: h.target_pct,
                    value: e.target.value,
                  })
                }
                onBlur={saveTargetPct}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                disabled={!onTargetPctChange || isSavingTargetPct}
                aria-label={`${h.name} 목표 비중`}
                className="h-8 w-20 border border-zinc-200 bg-white px-2 text-right text-sm font-bold tabular-nums text-ink focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
              <span className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">%</span>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={saveTargetPct}
                disabled={!onTargetPctChange || !hasTargetChange || isSavingTargetPct}
                className="h-8 border border-indigo-100 bg-indigo-50 px-2.5 text-xs font-bold text-indigo-600 transition-colors hover:bg-indigo-100 disabled:border-zinc-200 disabled:bg-zinc-100 disabled:text-zinc-500 dark:border-indigo-500/20 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25 dark:disabled:border-zinc-700 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-400"
              >
                {isSavingTargetPct ? "저장중" : "저장"}
              </button>
            </div>
          </div>
          <div className="h-2 overflow-hidden bg-zinc-200 dark:bg-zinc-800">
            <div className="bar-w h-full bg-zinc-400 dark:bg-zinc-500" style={{"--bar-w": `${targetPct}%` } as CSSProperties} />
          </div>

          <div className="mb-2 mt-3 flex items-center justify-between gap-3 text-xs font-semibold">
            <span className="text-indigo-600 dark:text-indigo-300">현재 보유 비중</span>
            <span className="tabular-nums text-indigo-600 dark:text-indigo-300">{h.actual_pct.toFixed(1)}%</span>
          </div>
          <div className="h-2 overflow-hidden bg-indigo-100 dark:bg-indigo-950">
            <div className="bar-w h-full bg-indigo-500 dark:bg-indigo-400" style={{"--bar-w": `${actualPct}%` } as CSSProperties} />
          </div>
        </div>

        {/* 뱃지 행 */}
        <div className="flex flex-wrap gap-1.5">
          <Badge label={`설정 ${h.target_pct.toFixed(1)}%`} variant="default" />
          <Badge
            label={`현재 보유 ${h.actual_pct.toFixed(1)}%`}
            variant="indigo"
          />
          {hasPnL && (
            <Badge
              label={formatPnlKRW(h.profit_loss)}
              variant={h.profit_loss > 0 ? "gain" : h.profit_loss < 0 ? "loss" : "default"}
            />
          )}
          {showDiff && (
            <Badge
              label={`목표 ${formatTargetGap(diff)}`}
              variant="amber"
            />
          )}
          {h.expense_ratio > 0 && (
            <Badge label={`총보수 ${h.expense_ratio}%`} variant="default" />
          )}
        </div>

        {fv && foreignWritesEnabled && fvMinorUnit !== null ? (
          <div className="border-t border-zinc-100 pt-3 dark:border-zinc-800" data-testid="foreign-trade-actions">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  if (foreignTradeSaving) return;
                  setForeignTradeStatus("");
                  setForeignTradeAction(foreignTradeAction === "buy" ? null : "buy");
                }}
                disabled={foreignTradeSaving}
                className="h-9 border border-indigo-200 bg-indigo-50 px-3 text-xs font-bold text-indigo-700 transition-colors hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-200"
              >
                매수 기록
              </button>
              <button
                type="button"
                onClick={() => {
                  if (foreignTradeSaving) return;
                  setForeignTradeStatus("");
                  setForeignTradeAction(foreignTradeAction === "sell" ? null : "sell");
                }}
                disabled={!fvHasShares || foreignTradeSaving}
                className="h-9 border border-hairline bg-surface px-3 text-xs font-bold text-ink transition-colors hover:bg-canvas-soft disabled:border-zinc-200 disabled:bg-zinc-100 disabled:text-zinc-500 dark:disabled:border-zinc-700 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-400"
              >
                매도 기록
              </button>
            </div>
            {foreignTradeAction && (
              <ForeignTradeForm
                key={foreignTradeAction}
                holdingId={h.id}
                holdingName={displayName}
                action={foreignTradeAction}
                currency={fv.currency_code}
                minorUnit={fvMinorUnit}
                sharesDec={fv.shares_dec}
                onCancel={() => {
                  if (!foreignTradeSaving) setForeignTradeAction(null);
                }}
                onSavingChange={setForeignTradeSaving}
                onSaved={(result) => {
                  setForeignTradeStatus(`${result.action === "buy" ? "매수" : "매도"} 반영 완료`);
                  setForeignTradeAction(null);
                  // 외화 보유의 평가(원본 통화 수량·원가·환율 손익)는 서버가 다시 계산한다 — 부르는 쪽이 새로 받아 온다
                  onTradeComplete?.({
                    holding: result.holding as Holding,
                    costBasis: (result.costBasis ?? null) as CostBasis | null,
                    foreign: result.foreign ?? null,
                  });
                }}
              />
            )}
            {foreignTradeStatus && <StatusLine className="mt-2" ok message={foreignTradeStatus} />}
            <p className="mt-2 text-xs text-ink-mute">
              여러 종목을 한 번에 사는 기록은 <Link href="/dashboard/history" className="font-semibold text-brand underline">매수 기록</Link> 화면에서 할 수 있습니다.
            </p>
          </div>
        ) : fv ? (
          <p className="border-t border-zinc-100 pt-3 text-xs text-ink-mute dark:border-zinc-800" data-testid="foreign-trade-note">
            해외 종목의 매수는 <Link href="/dashboard/history" className="font-semibold text-brand underline">매수 기록</Link> 화면에서 원본 통화·환율과 함께 기록합니다.
          </p>
        ) : (
        <div className="border-t border-zinc-100 pt-3 dark:border-zinc-800">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setTradeAction(tradeAction === "buy" ? null : "buy")}
              className="h-9 border border-indigo-200 bg-indigo-50 px-3 text-xs font-bold text-indigo-700 transition-colors hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-200"
            >
              매수 기록
            </button>
            <button
              type="button"
              onClick={() => setTradeAction(tradeAction === "sell" ? null : "sell")}
              disabled={h.shares <= 0}
              className="h-9 border border-hairline bg-surface px-3 text-xs font-bold text-ink transition-colors hover:bg-canvas-soft disabled:border-zinc-200 disabled:bg-zinc-100 disabled:text-zinc-500 dark:disabled:border-zinc-700 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-400"
            >
              매도 기록
            </button>
            {onHoldingDetailsChange && (
              <button
                type="button"
                onClick={() => {
                  setCodeDraft(h.code || inferredCode);
                  setNameDraft(h.name);
                  setSharesDraft(String(h.shares));
                  setAvgPriceDraft(String(Math.round(h.avg_price || 0)));
                  setDetailsStatus("");
                  setShowDetailsEditor((value) => !value);
                }}
                className="h-9 border border-zinc-200 bg-zinc-50 px-3 text-xs font-bold text-zinc-600 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
              >
                종목 정보 정정
              </button>
            )}
          </div>

          {showDetailsEditor && (
            <div className="mt-3 border border-caution/30 bg-caution-soft p-3">
              <p className="mb-2 text-xs font-semibold text-caution">
                종목코드 / 종목명 / 수량 / 평균단가 정정
                <InfoTip label="정정 설명" align="start">
                  거래내역 전체를 다시 계산하지 않고, 현재 표시값과 평균단가 기준 원가만 고칩니다.
                </InfoTip>
              </p>
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-[120px_1fr_96px_120px_auto] lg:items-end">
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-caution">종목코드</span>
                  <input
                    type="text"
                    value={codeDraft}
                    onChange={(e) => setCodeDraft(e.target.value)}
                    placeholder="예: 360750"
                    disabled={isSavingDetails}
                    className="h-9 w-full border border-caution/30 bg-white px-2 text-sm font-bold tabular-nums focus:border-caution/30 focus:outline-none focus:ring-1 focus:ring-caution disabled:opacity-60 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                </label>
                <label className="col-span-2 block lg:col-span-1">
                  <span className="mb-1 block text-xs font-semibold text-caution">상품명</span>
                  <input
                    type="text"
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    placeholder="예: TIGER 미국나스닥100"
                    disabled={isSavingDetails}
                    className="h-9 w-full border border-caution/30 bg-white px-2 text-sm font-bold focus:border-caution/30 focus:outline-none focus:ring-1 focus:ring-caution disabled:opacity-60 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-caution">보유수량</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="1"
                    value={sharesDraft}
                    onFocus={(e) => {
                      if (e.currentTarget.value === "0") setSharesDraft("");
                    }}
                    onChange={(e) => setSharesDraft(e.target.value)}
                    disabled={isSavingDetails}
                    className="h-9 w-full border border-caution/30 bg-white px-2 text-right text-sm font-bold tabular-nums focus:border-caution/30 focus:outline-none focus:ring-1 focus:ring-caution disabled:opacity-60 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-caution">평균단가</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="1"
                    value={avgPriceDraft}
                    onFocus={(e) => {
                      if (e.currentTarget.value === "0") setAvgPriceDraft("");
                    }}
                    onChange={(e) => setAvgPriceDraft(e.target.value)}
                    disabled={isSavingDetails}
                    className="h-9 w-full border border-caution/30 bg-white px-2 text-right text-sm font-bold tabular-nums focus:border-caution/30 focus:outline-none focus:ring-1 focus:ring-caution disabled:opacity-60 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                </label>
                <button
                  type="button"
                  onClick={saveDetails}
                  disabled={isSavingDetails}
                  className="col-span-2 h-9 border border-caution/30 bg-caution px-3 text-xs font-semibold text-white transition-colors hover:bg-caution disabled:opacity-60 lg:col-span-1"
                >
                  {isSavingDetails ? "저장 중" : "정정 저장"}
                </button>
              </div>
              {detailsStatus && (
                <StatusLine className="mt-2" ok={detailsStatus.includes("완료")} message={detailsStatus} />
              )}
            </div>
          )}

          {tradeAction && (
            <div className="mt-3 border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950/50">
              <p className="mb-2 text-xs font-bold text-zinc-600 dark:text-zinc-300">
                {tradeAction === "buy" ? "매수" : "매도"} 수량과 단가 입력
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-[80px_1fr_auto] sm:items-center">
                <input
                  type="number"
                  inputMode="numeric"
                  min="1"
                  max={tradeAction === "sell" ? h.shares : undefined}
                  step="1"
                  value={tradeQuantity}
                  onChange={(e) => setTradeQuantity(e.target.value)}
                  disabled={isTrading}
                  aria-label={`${h.name} 거래 수량`}
                  className="h-9 border border-zinc-200 bg-white px-2 text-right text-sm font-bold tabular-nums focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                />
                <input
                  type="number"
                  inputMode="numeric"
                  min="0"
                  step="1"
                  value={tradePrice}
                  onChange={(e) => setTradePrice(e.target.value)}
                  disabled={isTrading}
                  aria-label={`${h.name} 거래 단가`}
                  className="h-9 border border-zinc-200 bg-white px-2 text-right text-sm font-bold tabular-nums focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                />
                <button
                  type="button"
                  onClick={executeTrade}
                  disabled={isTrading}
                  className={`col-span-2 h-9 border px-3 text-xs font-bold text-white transition-colors disabled:opacity-60 sm:col-span-1 border-brand bg-brand hover:bg-brand-deep`}
                >
                  {isTrading ? "저장 중" : `${tradeAction === "buy" ? "매수" : "매도"} 기록 저장`}
                </button>
              </div>
              <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                입력 합계: {enteredQuantity}주 × {formatKRWFull(Math.round(Number(tradePrice) || 0))} = {formatKRWFull(enteredTradeAmount)}
              </p>

              <div
                className="mt-3 border border-hairline bg-canvas-soft p-3 text-xs text-ink"
              >
                <p className="font-semibold">목표 비중 계산 (사용자 설정 기준)</p>
                {!validTradePrice ? (
                  <p className="mt-1">단가를 0보다 큰 숫자로 입력하면 계산 수량이 계산됩니다.</p>
                ) : tradeAction === "buy" ? (
                  h.target_pct <= 0 ? (
                    <p className="mt-1">목표 비중이 0%라 계산 매수 수량이 없습니다.</p>
                  ) : h.target_pct >= 100 ? (
                    <p className="mt-1">목표 비중 100%는 전체 포트폴리오 기준으로 자동 계산할 수 없습니다.</p>
                  ) : targetBuyQuantity > 0 ? (
                    <>
                      <p className="mt-1 leading-5">
                        현재 {h.actual_pct.toFixed(1)}% → 설정 {h.target_pct.toFixed(1)}%에 맞추려면 약 <b className="tabular-nums">{targetBuyQuantity.toLocaleString()}주</b>가 필요합니다(계산값).
                      </p>
                      <p className="mt-1 tabular-nums">
                        계산 금액: {targetBuyQuantity}주 × {formatKRWFull(Math.round(tradeUnitPrice || 0))} = <b>{formatKRWFull(targetBuyCost)}</b>
                      </p>
                      <p className="mt-1 tabular-nums">
                        반영 시 예상 비중 약 {projectedPctAfterTargetBuy.toFixed(1)}%
                      </p>
                      <button
                        type="button"
                        onClick={() => setTradeQuantity(String(targetBuyQuantity))}
                        className="mt-2 border border-hairline bg-surface px-2.5 py-1.5 font-bold text-ink transition-colors hover:bg-canvas-soft"
                      >
                        계산 {targetBuyQuantity.toLocaleString()}주 적용
                      </button>
                    </>
                  ) : (
                    <p className="mt-1">
                      현재 보유 비중이 목표 비중 이상이라 계산상 필요한 수량이 없습니다.
                    </p>
                  )
                ) : h.target_pct >= 100 ? (
                  <p className="mt-1">목표 비중이 100%라 계산 매도 수량이 없습니다.</p>
                ) : targetSellQuantity > 0 ? (
                  <>
                    <p className="mt-1 leading-5">
                      현재 {h.actual_pct.toFixed(1)}% → 설정 {h.target_pct.toFixed(1)}%에 맞추려면 약 <b className="tabular-nums">{targetSellQuantity.toLocaleString()}주</b>가 필요합니다(계산값).
                    </p>
                    <p className="mt-1 tabular-nums">
                      계산 금액: {targetSellQuantity}주 × {formatKRWFull(Math.round(tradeUnitPrice || 0))} = <b>{formatKRWFull(targetSellAmount)}</b>
                    </p>
                    <p className="mt-1 tabular-nums">
                      반영 시 예상 비중 약 {projectedPctAfterTargetSell.toFixed(1)}%
                    </p>
                    <button
                      type="button"
                      onClick={() => setTradeQuantity(String(targetSellQuantity))}
                      className="mt-2 border border-hairline bg-surface px-2.5 py-1.5 font-bold text-ink transition-colors hover:bg-canvas-soft"
                    >
                      계산 {targetSellQuantity.toLocaleString()}주 적용
                    </button>
                  </>
                ) : (
                  <p className="mt-1">
                    현재 보유 비중이 목표 비중 이하라 계산상 필요한 수량이 없습니다.
                  </p>
                )}
              </div>
            </div>
          )}
          {tradeStatus && (
            <StatusLine className="mt-2" ok={tradeStatus.includes("완료")} message={tradeStatus} />
          )}
        </div>
        )}
      </div>
    </div>
  );
}

function Badge({
  label,
  variant,
}: {
  label: string;
  variant: "default" | "indigo" | "gain" | "loss" | "amber";
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center border px-2 py-0.5 text-xs font-medium tabular-nums",
        variant === "default" && "border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400",
        variant === "indigo" && "border-indigo-100 bg-indigo-50 text-indigo-600 dark:border-indigo-500/20 dark:bg-indigo-900/30 dark:text-indigo-300",
        variant === "gain" && "border-hairline bg-gain-soft text-gain",
        variant === "loss" && "border-hairline bg-loss-soft text-loss",
        variant === "amber" && "border-caution/30 bg-caution-soft text-caution"
      )}
    >
      {label}
    </span>
  );
}
