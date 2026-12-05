// 매수 이력 서버 컴포넌트
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { getPurchaseRecords, getPurchaseRecordsCount, getHoldings, type PurchaseRecordRow } from "@/lib/queries";
import { HistoryClient } from "./history-client";
import type { Holding } from "@/types";
import { sql } from "@/lib/db";
import { getActivePortfolioAccountId } from "@/lib/portfolio-accounts";
import { loadClientConfig, type ClientConfig } from "@/lib/read-contract";
import type { ForeignHoldingOption } from "@/components/portfolio/foreign-purchase-form";

export const metadata: Metadata = { title: "매수 기록 · 가족연금계획" };

export default async function HistoryPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const userId = session.userId;

  let initialRecords: PurchaseRecordRow[] = [];
  let totalCount = 0;
  let holdings: Holding[] = [];
  let foreignHoldings: ForeignHoldingOption[] = [];
  let config: ClientConfig = { foreign_writes_enabled: false, base_currency: "KRW", currencies: [] };

  try {
    const [r, c, h] = await Promise.all([
      getPurchaseRecords(userId, 20, 0),
      getPurchaseRecordsCount(userId),
      getHoldings(userId),
    ]);
    initialRecords = r;
    totalCount = c;
    holdings = h;
    config = await loadClientConfig();
    // 외화 매수 입력이 열렸을 때만 외화 보유 목록을 읽는다
    if (config.foreign_writes_enabled) {
      const accountId = await getActivePortfolioAccountId(userId);
      foreignHoldings = (await sql`
        SELECT id, code, name, currency_code AS currency FROM holdings
        WHERE user_id = ${userId} AND account_id = ${accountId} AND currency_code <> mc_legacy_currency_code()
        ORDER BY name
      `) as unknown as ForeignHoldingOption[];
    }
  } catch (err) {
    console.error("[history/page] DB error:", err);
  }

  return (
    <HistoryClient
      initialRecords={initialRecords}
      totalCount={totalCount}
      userId={userId}
      holdings={holdings}
      foreignHoldings={foreignHoldings}
      currencies={config.currencies}
    />
  );
}
