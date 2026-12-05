import { NextResponse } from "next/server";
import { getRequestSession } from "@/lib/session";
import { getDividendCalendar, getProfile } from "@/lib/queries";
import { selectRequestAccount } from "@/lib/account-selection";
import { computeCategoryBalances, computeHoldingsWithPnL } from "@/lib/portfolio";
import { getRetirementGoal } from "@/lib/pension-data";
import { sumDecimals } from "@/lib/money";
import { loadAccountValuation } from "@/lib/valuation-data";
import { BASE_CURRENCY, toBaseAmount, toFxSnapshotFields } from "@/lib/valuation";
import { loadClientConfig } from "@/lib/read-contract";

/** 은퇴 목표를 아직 저장하지 않은 사용자에게 보여줄 기본 목표 월 현금흐름 (기존 앱 화면 유지용) */
const DEFAULT_TARGET_MONTHLY_CASHFLOW = 3_000_000;

export async function GET(request: Request) {
  const session = await getRequestSession(request);
  if (!session) {
    return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
  }

  // ?accountId= 또는 X-Portfolio-Account-Id — 소유하지 않은 계좌면 첫 계좌로 바꾸지 않고 404
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const { account, accounts } = selected;

  const [valuation, profile, dividendCalendar, retirementGoal, config] = await Promise.all([
    // 새 컬럼·환율로 평가. 기존 숫자 필드는 원화(원화 보유는 원래 값), 환율이 없는 외화 보유는 합계에서 뺀다.
    loadAccountValuation(session.userId, account.id, { dividends: true }),
    getProfile(session.userId),
    getDividendCalendar(session.userId, account.id).catch(() => []),
    getRetirementGoal(session.userId).catch(() => null),
    loadClientConfig(),
  ]);
  const dividends = valuation.dividends.map((d) => d.dividend);

  const holdingsWithPnL = computeHoldingsWithPnL(
    valuation.holdings.map((h) => h.holding),
    valuation.costBases
  );
  // 합계는 평가 모듈의 Decimal 합(환율 없는 외화 보유·배당은 빠져 있다)을 응답 경계에서만 number 로 바꾼다
  const totalValueDec = valuation.totals.marketValueBase;
  const totalCostDec = valuation.totals.costBase;
  const totalValue = totalValueDec.toNumber();
  const totalCost = totalCostDec.toNumber();
  const totalDividend = valuation.dividendTotal.total.toNumber();
  const totalPnL = totalValueDec.minus(totalCostDec).toNumber();
  const totalPnLPct = totalCost > 0 ? (totalPnL / totalCost) * 100 : 0;
  const expectedAnnualDividend = estimateAnnualDividend(dividends);
  const savedTarget = retirementGoal?.targetMonthly ?? null;
  const targetMonthlyCashflow = savedTarget ?? DEFAULT_TARGET_MONTHLY_CASHFLOW;

  return NextResponse.json({
    account: {
      id: account.id,
      name: account.name,
      ownerType: account.owner_type,
    },
    accounts: accounts.map((item) => ({ id: item.id, name: item.name, ownerType: item.owner_type })),
    asOf: new Date().toISOString(),
    totalValue,
    totalCost,
    totalPnL,
    totalPnLPct,
    totalDividend,
    monthlyBudget: profile?.monthly_budget ?? 0,
    targetMonthlyCashflow,
    /** true면 사용자가 저장한 목표가 없어 기본값을 보낸 것 */
    targetMonthlyCashflowIsDefault: savedTarget === null,
    expectedAnnualDividend,
    /** true = 환율 없는 외화 보유가 있어 비중 기반 조정 권고를 보류함(categories 는 합계에 넣은 보유의 비중) */
    allocationAdviceWithheld: valuation.totals.incomplete,
    categories: computeCategoryBalances(holdingsWithPnL).map((item) => ({
      name: item.name,
      currentPct: item.current,
      targetPct: item.target,
      diffPct: item.diff,
    })),
    holdings: holdingsWithPnL.map((item) => ({
      id: item.id,
      code: item.code,
      name: item.name,
      category: item.category,
      subCategory: item.sub_category,
      shares: item.shares,
      currentPrice: item.current_price,
      avgPrice: item.avg_price,
      currentValue: item.current_value,
      totalCost: item.total_cost,
      profitLoss: item.profit_loss,
      profitLossPct: item.profit_loss_pct,
      allocationPct: item.actual_pct,
      targetPct: item.target_pct,
      // ── 다중 통화 추가 필드 ──
      currencyCode: item.valuation?.currency_code ?? BASE_CURRENCY.code,
      /** 원본 통화 수량·단가·금액(Decimal 문자열) */
      sharesDec: item.valuation?.shares_dec ?? null,
      currentPriceOriginal: item.valuation?.current_price_original ?? null,
      avgPriceOriginal: item.valuation?.avg_price_original ?? null,
      currentValueOriginal: item.valuation?.market_value_original ?? null,
      totalCostOriginal: item.valuation?.total_cost_original ?? null,
      /** 주가 손익(원) */
      pricePnL: item.price_pnl_krw ?? null,
      /** 환율 손익(원). null = 알 수 없음 */
      fxPnL: item.fx_pnl_krw ?? null,
      /** 수수료·기타(원, +면 비용). null = 알 수 없음 */
      feeOtherPnL: item.fee_other_krw ?? null,
      /** 원화 원가를 정한 방법: original | settled(실제 결제액 합) | trade_fx(거래 당시 환율 원가) | current_fx(원본 원가 × 현재 환율) | null */
      costKrwBasis: item.valuation?.cost_krw_basis ?? null,
      fxRate: item.valuation?.fx_rate ?? null,
      fxStatus: item.valuation?.fx_status ?? "base",
      fxAsOf: item.valuation?.fx_as_of ?? null,
      fxIsStale: item.valuation?.fx_is_stale ?? false,
      /** false = 환율이 없어 원화 합계에서 뺀 보유(기존 숫자 필드는 0) */
      valuationIncluded: item.valuation?.valuation_included ?? true,
    })),
    dividends: buildMonthlyDividends(dividends),
    // ── 다중 통화 추가 필드(구버전 앱은 읽지 않는다) ──
    /** 기존 금액 필드의 통화 */
    baseCurrency: BASE_CURRENCY.code,
    /** 주가 손익 합(원) */
    totalPricePnL: toBaseAmount(valuation.totals.pricePnlBase),
    /** 환율 손익 합(원). null = 결제액을 모르는 외화 보유가 있어 알 수 없음 */
    totalFxPnL: toBaseAmount(valuation.totals.fxPnlBase),
    /** 수수료·기타 합(원, +면 비용). null = 하나라도 알 수 없음 */
    totalFeeOtherPnL: toBaseAmount(valuation.totals.feeOtherBase),
    /** true = 환율이 없어 원화 합계에서 뺀 외화 보유가 있음 */
    valuationIncomplete: valuation.totals.incomplete,
    excludedHoldingCount: valuation.totals.excludedCount,
    /** true = 원화로 환산하지 못한 외화 배당이 있어 배당 합계에서 뺐음 */
    dividendIncomplete: valuation.dividendTotal.incomplete,
    /** 평가에 쓴 외화 환율(기준 시각·상태 fresh/stored/unavailable) */
    fxRates: valuation.fx.map(toFxSnapshotFields).map((fx) => ({
      currency: fx.currency,
      rate: fx.rate,
      status: fx.status,
      asOf: fx.as_of,
      isStale: fx.is_stale,
    })),
    /** 외화 입력이 열렸는지(서버 플래그) */
    foreignWritesEnabled: config.foreign_writes_enabled,
    /** 켜진 통화와 소수 자릿수(minorUnit) */
    currencies: config.currencies.map((c) => ({ code: c.code, minorUnit: c.minor_unit, name: c.name, symbol: c.symbol })),
    dividendCalendar: dividendCalendar.slice(0, 10).map((item) => ({
      id: item.id,
      date: item.date,
      stock: item.stock,
      type: item.type,
      note: item.note,
    })),
  });
}

function estimateAnnualDividend(dividends: { amount: number; date: string }[]): number {
  const now = new Date();
  const oneYearAgo = new Date(now);
  oneYearAgo.setFullYear(now.getFullYear() - 1);
  const trailingYear = dividends.filter((item) => new Date(item.date) >= oneYearAgo);
  return sumDecimals(trailingYear.map((item) => item.amount)).toNumber();
}

function buildMonthlyDividends(dividends: { amount: number; date: string }[]) {
  const year = new Date().getFullYear();
  return Array.from({ length: 12 }, (_, index) => {
    const month = index + 1;
    const amount = sumDecimals(
      dividends
        .filter((item) => {
          const date = new Date(item.date);
          return date.getFullYear() === year && date.getMonth() + 1 === month;
        })
        .map((item) => item.amount)
    ).toNumber();
    return { month: `${month}월`, amount };
  });
}
