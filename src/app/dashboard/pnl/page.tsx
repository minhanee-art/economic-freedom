// 손익 분석 서버 컴포넌트
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { loadAccountValuation } from "@/lib/valuation-data";
import { toFxSnapshotFields, toValuationTotalsFields } from "@/lib/valuation";
import { loadClientConfig } from "@/lib/read-contract";
import { sql } from "@/lib/db";
import { LEGACY_CURRENCY_KEY, withLegacyNumbers } from "@/lib/legacy-contract";
import { NoHoldingsState } from "@/components/portfolio/no-holdings-state";
import { PnLClient } from "./pnl-client";
import type { PurchaseRecord } from "@/types";
import { getActivePortfolioAccountId } from "@/lib/portfolio-accounts";
import { loadValueSnapshots } from "@/lib/portfolio-history";

export const metadata: Metadata = { title: "자산·손익 · 가족연금계획" };

export default async function PnLPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const userId = session.userId;
  const accountId = await getActivePortfolioAccountId(userId);

  const [valuation, purchaseRecords, clientConfig, valueSnapshots] = await Promise.all([
    // 새 컬럼·환율로 평가 — current_price/total_cost 는 원화 환산값(원화 보유는 원래 값), 배당 amount 도 원화
    loadAccountValuation(userId, accountId, { dividends: true }),
    // 옛 total_spent 는 total_spent_dec 에서 legacyNumber 로 만든다(src/lib/legacy-contract.ts — 외화 기록은 null)
    sql`SELECT id, user_id, account_id, total_spent_dec::text AS total_spent, total_value_after, fx_missing, date::text, created_at::text, currency_code AS legacy_currency FROM purchase_records WHERE user_id = ${userId} AND account_id = ${accountId} ORDER BY date ASC`
      .then((rows) => rows.map((row) => withLegacyNumbers(row, ["total_spent"], LEGACY_CURRENCY_KEY, true))),
    loadClientConfig(),
    // 추이 차트의 과거 평가금액(계좌별 하루 한 줄)
    loadValueSnapshots(userId, accountId),
  ]);
  const holdings = valuation.holdings.map((h) => h.holding);
  const costBases = valuation.costBases;

  const totalDividend = valuation.dividendTotal.total.toNumber();

  // 수량이 있는 종목이 없으면 손익이 전부 0원·0%가 되므로 계산 화면 대신 빈 상태를 보인다
  if (!holdings.some((h) => Number(h.shares) > 0)) {
    return holdings.length === 0 ? (
      <NoHoldingsState pageTitle="자산·손익" description="손익은 기록한 매수 원가와 현재가로 계산합니다. 종목을 추가하고 이미 산 수량과 단가를 기록하면 종목별 손익이 여기에 표시됩니다." />
    ) : (
      <NoHoldingsState
        pageTitle="자산·손익"
        title="손익을 계산할 보유 수량이 없습니다"
        actionLabel="매수 기록"
        description="추가한 종목이 모두 0주입니다. 이미 산 수량과 단가를 기록하면 종목별 손익이 여기에 표시됩니다."
      />
    );
  }

  return (
    <PnLClient
      holdings={holdings}
      costBases={costBases}
      purchaseRecords={purchaseRecords as unknown as PurchaseRecord[]}
      totalDividend={totalDividend}
      valueSnapshots={valueSnapshots}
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
