"use client";

import { ValuationNotice, type ValuationNoticeData } from "@/components/portfolio/valuation-notice";
import { LazyPnLAreaChart } from "@/components/charts/lazy";
import type { Holding, CostBasis, PurchaseRecord } from "@/types";
import type { CSSProperties } from "react";
import { formatKRW, formatKRWFull, formatPercent, formatPnlKRW, pnlTextClass, cn } from "@/lib/utils";
import { getCategoryColor } from "@/lib/colors";
import { EmojiLine, InfoTip } from "@/components/ui/info-tip";
import { CurrencyModeToggle, FxStatusNote, isForeignValuation, MoneyProvider, PnlSplit, useMoney } from "@/components/portfolio/money";
import { formatMoney, formatQuantity, formatUnitPrice } from "@/lib/currency-format";
import type { HoldingValuationFields } from "@/lib/valuation";

interface HoldingPnL {
  id: string;
  code: string;
  name: string;
  category: string;
  shares: number;
  currentPrice: number;
  avgPrice: number;
  totalCost: number;
  currentValue: number;
  profitLoss: number;
  /** null = 알 수 없음(환율이 없어 원화로 평가하지 못한 외화 보유) */
  profitLossPct: number | null;
  /** 환율이 없어 원화 합계에서 뺀 외화 보유 */
  fxMissing: boolean;
  /** 외화 보유만: 서버 평가값(원본 통화·손익 3분할·환율 상태) */
  foreign: HoldingValuationFields | null;
}

interface Props {
  /** 환율이 없어 합계에서 뺀 외화 보유·배당(있을 때만 안내) */
  valuationNotice?: ValuationNoticeData;
  holdings: Holding[];
  costBases: CostBasis[];
  purchaseRecords: PurchaseRecord[];
  totalDividend: number;
  /** 외화 입력이 열렸는지(서버 플래그) */
  foreignWritesEnabled?: boolean;
}

function computePnL(holdings: Holding[], costBases: CostBasis[]): HoldingPnL[] {
  const cbMap = new Map(costBases.map((cb) => [cb.holding_id, cb]));

  return holdings
    .filter((h) => h.shares > 0)
    .map((h) => {
      const cb = cbMap.get(h.id);
      // 외화 보유: 서버가 원화로 환산한 평가액·원가(환율이 없으면 0 — 합계에서 빠진다)를 쓴다
      const foreign = isForeignValuation(h.valuation) ? h.valuation : null;
      const totalCost = foreign ? (foreign.valuation_included ? Number(foreign.cost_krw ?? 0) : 0) : cb?.total_cost ?? 0;
      const totalShares = cb?.total_shares ?? 0;
      const avgPrice = totalShares > 0 ? Math.round(totalCost / totalShares) : 0;
      const currentValue = foreign
        ? foreign.valuation_included ? Number(foreign.market_value_krw ?? 0) : 0
        : h.current_price * h.shares;
      const profitLoss = currentValue - totalCost;
      const fxMissing = foreign !== null && !foreign.valuation_included;
      // 환율이 없는 외화 보유는 원화 원가·평가가 모두 0 이라 0.00% 로 보이면 안 된다 — 알 수 없음(null)
      const profitLossPct = fxMissing ? null : totalCost > 0 ? (profitLoss / totalCost) * 100 : 0;

      return {
        id: h.id,
        code: h.code,
        name: h.name,
        category: h.category,
        shares: h.shares,
        currentPrice: h.current_price,
        avgPrice,
        totalCost,
        currentValue,
        profitLoss,
        profitLossPct,
        fxMissing,
        foreign,
      };
    })
    .sort((a, b) => b.profitLoss - a.profitLoss);
}

export function PnLClient(props: Props) {
  return (
    <MoneyProvider currencies={props.valuationNotice?.currencies} foreignWritesEnabled={props.foreignWritesEnabled}>
      <PnLView {...props} />
    </MoneyProvider>
  );
}

function PnLView({
  holdings,
  costBases,
  purchaseRecords,
  totalDividend,
  valuationNotice,
}: Props) {
  const { mode, currencies } = useMoney();
  const pnlList = computePnL(holdings, costBases);

  const totalCost = pnlList.reduce((s, h) => s + h.totalCost, 0);
  const totalValue = pnlList.reduce((s, h) => s + h.currentValue, 0);
  const totalPnL = totalValue - totalCost;
  const totalPnLPct = totalCost > 0 ? (totalPnL / totalCost) * 100 : 0;

  // 자산군별 손익 요약
  const categoryMap = new Map<
    string,
    { cost: number; value: number; pnl: number; fxMissing: boolean }
  >();
  pnlList.forEach((h) => {
    const prev = categoryMap.get(h.category) ?? {
      cost: 0,
      value: 0,
      pnl: 0,
      fxMissing: false,
    };
    categoryMap.set(h.category, {
      cost: prev.cost + h.totalCost,
      value: prev.value + h.currentValue,
      pnl: prev.pnl + h.profitLoss,
      fxMissing: prev.fxMissing || h.fxMissing,
    });
  });

  // 추이 차트 데이터
  const chartData = buildChartData(purchaseRecords, holdings, costBases);

  const isEmpty = pnlList.length === 0;
  // 외화 보유가 있을 때만 원본 통화 보기·손익 3분할을 보인다
  const hasForeign = pnlList.some((h) => h.foreign !== null);
  // 환율이 없어 합계에서 뺀 외화 보유가 있으면 합계·수익률은 부분 값이다
  const anyFxMissing = pnlList.some((h) => h.fxMissing) || (valuationNotice?.excludedHoldingCount ?? 0) > 0;
  const totals = valuationNotice?.totals;
  const staleFx = hasForeign ? valuationNotice?.fxRates?.find((fx) => fx.status !== "unavailable" && (fx.is_stale || fx.status === "stored")) : undefined;

  return (
    <div className="space-y-5">
      <h1 className="text-xl font-bold tracking-tight text-ink">자산·손익</h1>
      <ValuationNotice notice={valuationNotice} />
      {hasForeign && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CurrencyModeToggle show />
          {staleFx && <FxStatusNote status={staleFx.status} asOf={staleFx.as_of} isStale />}
        </div>
      )}
      {/* 총 수익 현황 */}
      <div className="border border-hairline bg-surface px-6 py-6 shadow-card dark:border-zinc-800">
        <div className="grid grid-cols-2 gap-5">
          <div>
            <p className="text-xs font-medium text-ink-mute mb-1">총 투입금액</p>
            <p className="text-lg font-semibold tabular-nums tracking-tight">{formatKRW(totalCost)}</p>
          </div>
          <div>
            <p className="text-xs font-medium text-ink-mute mb-1">현재 평가금액</p>
            <p className="text-lg font-semibold tabular-nums tracking-tight">{formatKRW(totalValue)}</p>
          </div>
          <div>
            <p className="text-xs font-medium text-ink-mute mb-1">
              평가손익
              <InfoTip label="평가손익 설명" align="start" side="top">
                매수 기록으로 계산한 원가와 저장된 현재가를 비교한 참고용 값입니다. 세금·수수료는 반영하지 않습니다.
              </InfoTip>
            </p>
            <p
              className={cn(
                "text-lg font-semibold tabular-nums tracking-tight",
                pnlTextClass(totalPnL)
              )}
            >
              {formatPnlKRW(totalPnL)}
            </p>
            <p
              className={cn(
                "text-xs tabular-nums",
                pnlTextClass(totalPnL)
              )}
            >
              {formatPercent(totalPnLPct)}
            </p>
            {anyFxMissing && (
              <p className="text-xs font-semibold text-caution" data-testid="pnl-partial">
                일부 자산 환율 없음 · 환율 없는 종목을 뺀 부분 합계입니다
              </p>
            )}
            {hasForeign && totals && (
              <div className="mt-1">
                <PnlSplit
                  parts={{ price: totals.total_price_pnl_krw, fx: totals.total_fx_pnl_krw, feeOther: totals.total_fee_other_krw }}
                  testId="total-pnl-split"
                />
              </div>
            )}
          </div>
          <div>
            <p className="text-xs font-medium text-ink-mute mb-1">누적 배당</p>
            <p className="text-lg font-semibold tabular-nums tracking-tight">{formatKRW(totalDividend)}</p>
          </div>
        </div>
      </div>

      {isEmpty ? (
        <div className="border border-hairline dark:border-zinc-800 bg-white dark:bg-zinc-900 px-6 py-12 text-center shadow-card">
          <ul className="mx-auto inline-block space-y-2 text-left text-sm text-ink-mute dark:text-zinc-400">
            <EmojiLine emoji="🏦">보유 종목이 없습니다</EmojiLine>
            <EmojiLine emoji="💰">매수를 기록하면 손익이 표시됩니다</EmojiLine>
          </ul>
        </div>
      ) : (
        <>
          {/* 추이 차트 */}
          {chartData.length >= 2 && (
            <div className="border border-hairline dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 shadow-card transition-shadow hover:shadow-float">
              <h2 className="mb-3 text-base font-bold tracking-tight text-ink">
                투입 vs 평가 추이
                <InfoTip label="추이 차트 설명" align="start">
                  과거 구간은 당시 시세가 없어 투입원금 기준선으로 그리고, 평가금액은 현재 시점 한 점만 보여 줍니다.
                  {hasForeign && " 외화 매수 기록은 원화 투입액이 없어 과거 구간에서 빠지고, 현재 시점에만 원화로 환산해 들어갑니다."}
                </InfoTip>
              </h2>
              <LazyPnLAreaChart data={chartData} />
            </div>
          )}

          {/* 자산군별 손익 요약 */}
          <div className="border border-hairline dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 shadow-card transition-shadow hover:shadow-float">
            <h2 className="mb-3 text-base font-bold tracking-tight text-ink">자산군별 손익</h2>
            <div className="grid grid-cols-2 gap-3">
              {Array.from(categoryMap.entries()).map(([cat, data]) => {
                const pct =
                  data.cost > 0 ? (data.pnl / data.cost) * 100 : 0;
                return (
                  <div
                    key={cat}
                    className="flex items-start gap-2 border border-hairline dark:border-zinc-700 bg-canvas-soft dark:bg-zinc-800 px-3 py-2.5"
                  >
                    <span
                      className="dot-bg w-2.5 h-2.5 mt-1 shrink-0"
                      style={{ "--dot-bg": getCategoryColor(cat) } as CSSProperties}
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-ink-mute">{cat}</p>
                      <p
                        className={cn(
                          "text-sm font-semibold tabular-nums",
                          pnlTextClass(data.pnl)
                        )}
                      >
                        {formatPnlKRW(data.pnl)}{" "}
                        <span className="text-xs font-normal tabular-nums">
                          ({formatPercent(pct)}{data.fxMissing ? " · 일부 환율 없음" : ""})
                        </span>
                      </p>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                        {formatKRW(data.cost)} → {formatKRW(data.value)}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 종목별 손익 리스트 */}
          <div>
            <h2 className="mb-3 text-base font-bold tracking-tight text-ink">
              종목별 손익 ({pnlList.length})
            </h2>
            <div className="space-y-2">
              {pnlList.map((h) => (
                <div
                  key={h.id}
                  className="flex border border-hairline dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden shadow-card transition-shadow hover:shadow-float"
                >
                  <div className="flex-1 px-4 py-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-semibold text-ink">{h.name}</p>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                          {h.code} · {h.foreign ? formatQuantity(h.foreign.shares_dec) : Number(h.shares).toLocaleString()}주
                          {h.foreign && <> · {h.foreign.currency_code}</>}
                        </p>
                        {h.foreign && <FxStatusNote status={h.foreign.fx_status} asOf={h.foreign.fx_as_of} isStale={h.foreign.fx_is_stale} />}
                      </div>
                      <div className="text-right">
                        <p
                          className={cn(
                            "text-sm font-semibold tabular-nums",
                            pnlTextClass(h.profitLoss)
                          )}
                        >
                          {h.foreign && !h.foreign.valuation_included ? "환율 없음" : formatPnlKRW(h.profitLoss, true)}
                        </p>
                        <p
                          className={cn(
                            "text-xs tabular-nums",
                            pnlTextClass(h.profitLoss)
                          )}
                        >
                          {h.profitLossPct === null ? "알 수 없음" : formatPercent(h.profitLossPct)}
                        </p>
                      </div>
                    </div>
                    {h.foreign && (mode === "original" || !h.foreign.valuation_included) ? (
                      <div className="mt-1.5 flex flex-wrap gap-3 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums" data-testid="pnl-original">
                        <span>
                          평균단가 {h.foreign.avg_price_original === null ? "-" : formatUnitPrice(h.foreign.avg_price_original, h.foreign.currency_code, currencies)}
                        </span>
                        <span>→</span>
                        <span>현재가 {formatUnitPrice(h.foreign.current_price_original, h.foreign.currency_code, currencies)}</span>
                        <span>· 평가 {formatMoney(h.foreign.market_value_original, h.foreign.currency_code, currencies)}</span>
                      </div>
                    ) : (
                    <div className="mt-1.5 flex gap-3 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                      <span>
                        평균단가 {formatKRWFull(h.avgPrice)}
                      </span>
                      <span>→</span>
                      <span>
                        현재가 {formatKRWFull(h.currentPrice)}
                      </span>
                    </div>
                    )}
                    {h.foreign && h.foreign.valuation_included && (
                      <div className="mt-1">
                        <PnlSplit compact parts={{ price: h.foreign.price_pnl_krw, fx: h.foreign.fx_pnl_krw, feeOther: h.foreign.fee_other_krw }} />
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** 매수 기록 기반 추이 데이터 생성 */
function buildChartData(
  records: PurchaseRecord[],
  holdings: Holding[],
  costBases: CostBasis[]
) {
  if (records.length === 0) return [];

  // 과거 시점의 실제 시장 평가금액은 당시 시세가 없어 복원할 수 없다.
  // 따라서 과거 구간은 투입원금(원가) 기준선으로 표시하고, 실제 평가금액은
  // 아래에서 현재 시점 한 점으로만 추가한다(여기서 손익 괴리가 드러난다).
  let cumulativeCost = 0;
  const data = [...records]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((r) => {
      cumulativeCost += r.total_spent;
      return {
        date: r.date,
        invested: cumulativeCost,
        value: cumulativeCost,
      };
    });

  // 현재 시점 추가
  const currentValue = holdings.reduce(
    (s, h) => s + h.current_price * h.shares,
    0
  );
  const totalInvested = costBases.reduce((s, cb) => s + cb.total_cost, 0);

  if (totalInvested > 0) {
    const today = new Date().toISOString().split("T")[0];
    const lastDate = data[data.length - 1]?.date;
    if (lastDate !== today) {
      data.push({
        date: today,
        invested: totalInvested,
        value: currentValue,
      });
    }
  }

  return data;
}
