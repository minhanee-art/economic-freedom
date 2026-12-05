// 자녀 상세 서버 컴포넌트 — 증여 기록 + 보유 종목 + 신고 가이드
import type { Metadata } from "next";
import { redirect, notFound } from "next/navigation";
import { getSession } from "@/lib/session";
import { getChild, getChildGifts, getChildHoldings } from "@/lib/queries";
import { ChildDetailClient } from "./child-detail-client";
import { sql } from "@/lib/db";
import { loadClientConfig, withChildValuation, type ChildHoldingRow as ContractRow } from "@/lib/read-contract";
import type { ChildHoldingRow } from "@/lib/queries";

/** 자녀 보유 행에 원본 통화 컬럼과 평가(valuation)를 붙인다 */
async function withChildDecimals(userId: string, childId: string, rows: ChildHoldingRow[]): Promise<ChildHoldingRow[]> {
  if (rows.length === 0) return rows;
  const extra = (await sql`
    SELECT id, currency_code AS currency,
           trim_scale(COALESCE(shares_dec, CASE WHEN currency_code = mc_legacy_currency_code() THEN shares END))::text AS shares_dec,
           trim_scale(COALESCE(avg_price_dec, CASE WHEN currency_code = mc_legacy_currency_code() THEN avg_price END))::text AS avg_price_dec,
           trim_scale(COALESCE(current_price_dec, CASE WHEN currency_code = mc_legacy_currency_code() THEN current_price END))::text AS current_price_dec
    FROM child_holdings WHERE user_id = ${userId} AND child_id = ${childId}
  `) as { id: string }[];
  const byId = new Map(extra.map((r) => [String(r.id), r]));
  const merged = rows.map((r) => ({ ...r, ...(byId.get(String(r.id)) ?? {}) })) as unknown as ContractRow[];
  return (await withChildValuation(merged)) as unknown as ChildHoldingRow[];
}

export const metadata: Metadata = { title: "자녀 상세 · 가족연금계획" };

export default async function ChildDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  const { id } = await params;
  const userId = session.userId;

  const child = await getChild(userId, id);
  if (!child) notFound();

  const [gifts, holdings, clientConfig] = await Promise.all([
    getChildGifts(userId, id),
    getChildHoldings(userId, id),
    loadClientConfig(),
  ]);

  // 외화 보유가 있으면 원본 통화 값과 원화 평가(환율 기준)를 함께 넘긴다 — 원화만 있으면 기존 값 그대로(추가 필드만)
  const valued = await withChildDecimals(userId, id, holdings);
  return (
    <ChildDetailClient
      child={child}
      initialGifts={gifts}
      initialHoldings={valued}
      currencies={clientConfig.currencies}
      foreignWritesEnabled={clientConfig.foreign_writes_enabled}
    />
  );
}
