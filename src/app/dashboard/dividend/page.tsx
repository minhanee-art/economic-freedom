// 배당 관리 서버 컴포넌트
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { sql } from "@/lib/db";
import { NoHoldingsState } from "@/components/portfolio/no-holdings-state";
import { DividendClient, type DividendHoldingOption, type DividendListRow } from "./dividend-client";
import { loadClientConfig, withDividendFields, type ClientConfig } from "@/lib/read-contract";
import { withLegacyNumbers } from "@/lib/legacy-contract";
import { getActivePortfolioAccountId } from "@/lib/portfolio-accounts";

export const metadata: Metadata = { title: "배당 기록 · 가족연금계획" };

export default async function DividendPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const userId = session.userId;
  const accountId = await getActivePortfolioAccountId(userId);

  let holdingsWithShares: DividendHoldingOption[] = [];
  let dividends: DividendListRow[] = [];
  let config: ClientConfig = { foreign_writes_enabled: false, base_currency: "KRW", currencies: [] };

  try {
    // 수량은 새 컬럼(shares_dec)으로 거른다 — 외화 보유는 옛 shares 가 NULL 이라 예전 조건(shares > 0)에서 빠졌다.
    // 원화 보유는 두 값이 같아 목록이 바뀌지 않는다. 옛 숫자 필드(shares, 배당 amount)는 *_dec 에서 legacyNumber 로 만들고
    // (src/lib/legacy-contract.ts), 배당 행은 GET /api/dividends 와 같은 추가 필드를 붙인다.
    const [h, d, c] = await Promise.all([
      sql`
        SELECT id, code, name, category, shares_dec::text AS shares, currency_code AS currency,
               trim_scale(shares_dec)::text AS shares_dec
        FROM holdings
        WHERE user_id = ${userId} AND account_id = ${accountId}
          AND shares_dec > 0
        ORDER BY name
      `.then((rows) => rows.map((row) => withLegacyNumbers(row, ["shares"], "currency"))),
      sql`
        SELECT d.id, d.holding_id, d.amount_dec::text AS amount, d.memo, d.date::text, d.created_at::text, h.name AS holding_name, h.code AS holding_code,
               d.currency_code,
               trim_scale(d.amount_dec)::text AS amount_dec,
               d.amount_basis,
               trim_scale(d.gross_amount)::text AS gross_amount, trim_scale(d.withholding_tax)::text AS withholding_tax,
               trim_scale(d.net_amount)::text AS net_amount, trim_scale(d.pay_fx_rate)::text AS pay_fx_rate,
               trim_scale(d.received_krw)::text AS received_krw, to_jsonb(d) ->> 'source' AS source
        FROM dividends d LEFT JOIN holdings h ON h.id = d.holding_id
        WHERE d.user_id = ${userId} AND d.account_id = ${accountId} ORDER BY d.date DESC
      `,
      loadClientConfig(),
    ]);
    holdingsWithShares = h as unknown as typeof holdingsWithShares;
    dividends = (await withDividendFields(d as Record<string, unknown>[])) as unknown as typeof dividends;
    config = c;
  } catch (err) {
    console.error("[dividend/page] DB error:", err);
  }

  // 배당은 수량이 있는 종목에만 기록한다. 기록도 종목도 없으면 0원 요약 대신 빈 상태를 보인다
  if (holdingsWithShares.length === 0 && dividends.length === 0) {
    return (
      <NoHoldingsState
        pageTitle="배당 기록"
        title="배당을 기록할 종목이 없습니다"
        description="배당은 수량이 있는 종목에 기록합니다. 종목을 추가하고 이미 산 수량을 기록하면 이 화면에서 받은 배당을 입력할 수 있습니다."
      />
    );
  }

  return (
    <DividendClient
      holdings={holdingsWithShares}
      initialDividends={dividends}
      userId={userId}
      foreignWritesEnabled={config.foreign_writes_enabled}
      currencies={config.currencies}
    />
  );
}
