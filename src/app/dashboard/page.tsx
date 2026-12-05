// 대시보드 서버 컴포넌트
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { getProfile, getDividendCalendar } from "@/lib/queries";
import { loadAccountValuation } from "@/lib/valuation-data";
import { toFxSnapshotFields, toValuationTotalsFields } from "@/lib/valuation";
import { loadClientConfig } from "@/lib/read-contract";
import { getOnboardingFacts } from "@/lib/onboarding";
import {
  buildOnboardingSteps,
  isOnboardingComplete,
  ONBOARDING_DONE_SEEN_COOKIE,
  ONBOARDING_HIDDEN_COOKIE,
  ONBOARDING_STARTED_COOKIE,
} from "@/lib/onboarding-steps";
import { FirstRunComplete, FirstRunGuide } from "@/components/onboarding/first-run-guide";
import { DashboardClient } from "./dashboard-client";

export const metadata: Metadata = { title: "홈 · 가족연금계획" };

export default async function DashboardPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const userId = session.userId;

  const [valuation, profile, dividendCalendar, onboardingFacts, cookieStore, clientConfig] = await Promise.all([
    // 새 컬럼·환율로 평가 — current_price/total_cost 는 원화 환산값(원화 보유는 원래 값), 배당 amount 도 원화
    loadAccountValuation(userId, undefined, { dividends: true }),
    getProfile(userId),
    getDividendCalendar(userId).catch(() => []),
    // 안내를 못 그려도 홈은 떠야 한다
    getOnboardingFacts(userId).catch(() => null),
    cookies(),
    loadClientConfig(),
  ]);
  const guideHidden = cookieStore.get(ONBOARDING_HIDDEN_COOKIE)?.value === "1";
  const complete = onboardingFacts !== null && isOnboardingComplete(onboardingFacts);
  const showFirstRunGuide = onboardingFacts !== null && !guideHidden && !complete;
  // 진행 중인 안내를 본 적이 있는 사람이 세 단계를 마쳤을 때만 한 번 보여 준다(기존 사용자에게는 나오지 않는다)
  const showFirstRunComplete =
    complete &&
    !guideHidden &&
    cookieStore.get(ONBOARDING_STARTED_COOKIE)?.value === "1" &&
    cookieStore.get(ONBOARDING_DONE_SEEN_COOKIE)?.value !== "1";

  const holdings = valuation.holdings.map((h) => h.holding);
  const costBases = valuation.costBases;
  const dividends = valuation.dividends.map((d) => d.dividend);
  const totalDividend = valuation.dividendTotal.total.toNumber();

  return (
    <DashboardClient
        firstRun={
          showFirstRunGuide && onboardingFacts ? (
            <FirstRunGuide steps={buildOnboardingSteps(onboardingFacts)} />
          ) : showFirstRunComplete ? (
            <FirstRunComplete />
          ) : null
        }
        initialHoldings={holdings}
        initialCostBases={costBases}
        monthlyBudget={profile?.monthly_budget ?? 0}
        totalDividend={totalDividend}
        dividendRecords={dividends.map((d) => ({ date: d.date, amount: Number(d.amount) }))}
        lastPriceUpdate={profile?.last_price_update ?? null}
        dividendCalendar={dividendCalendar}
        valuationNotice={{
        excludedHoldingCount: valuation.totals.excludedCount,
        dividendIncomplete: valuation.dividendTotal.incomplete,
        // 다중 통화: 손익 분리 합계·평가에 쓴 환율(기준 시각·상태)·통화 자릿수
        totals: toValuationTotalsFields(valuation.totals),
        fxRates: valuation.fx.map(toFxSnapshotFields),
        currencies: clientConfig.currencies,
      }}
      foreignWritesEnabled={clientConfig.foreign_writes_enabled}
      />
  );
}
