// 공통 DB 쿼리 함수
import { sql } from "@/lib/db";
import type { Holding, CostBasis, Profile, Dividend, PurchaseRecord, PurchaseItem } from "@/types";
import { ensureProfile } from "@/lib/profile";
import { getActivePortfolioAccountId } from "@/lib/portfolio-accounts";

export type PurchaseRecordRow = PurchaseRecord & { purchase_items: PurchaseItem[] | null };
export type WatchlistRow = { id: string; name: string; code: string | null; market: "KR" | "US" };
export type DividendCalendarRow = { id: string; date: string; stock: string; type: string; note: string };

export async function getHoldings(userId: string, accountId?: string): Promise<Holding[]> {
  const activeAccountId = accountId ?? await getActivePortfolioAccountId(userId);
  const rows = await sql`
    SELECT id, user_id, account_id, code, name, category, sub_category,
           current_price, shares,
           target_pct::float, expense_ratio::float,
           created_at::text, updated_at::text,
           currency_code,
           COALESCE(shares_dec, CASE WHEN currency_code = mc_legacy_currency_code() THEN shares END)::text AS shares_dec,
           COALESCE(current_price_dec, CASE WHEN currency_code = mc_legacy_currency_code() THEN current_price END)::text
             AS current_price_dec
    FROM holdings WHERE user_id = ${userId} AND account_id = ${activeAccountId} ORDER BY target_pct DESC
  `;
  // 외화 보유는 옛 컬럼(current_price·shares)이 null 이다(0003 계약) — 화면이 null 에 메서드를 부르지 않도록 0 으로 채우고,
  // 원본 통화 값은 currency_code·shares_dec·current_price_dec 로 준다. 0 은 "값 없음"일 뿐 원화 값이 아니다.
  return (rows as unknown as (Omit<Holding, "current_price" | "shares"> & { current_price: number | null; shares: number | null })[]).map((r) => ({
    ...r,
    current_price: r.current_price ?? 0,
    shares: r.shares ?? 0,
  }));
}

export async function getCostBases(userId: string, accountId?: string): Promise<CostBasis[]> {
  const activeAccountId = accountId ?? await getActivePortfolioAccountId(userId);
  const rows = await sql`
    SELECT id, user_id, account_id, holding_id, total_cost, total_shares,
           updated_at::text
    FROM cost_basis WHERE user_id = ${userId} AND account_id = ${activeAccountId}
  `;
  return rows as unknown as CostBasis[];
}

export async function getProfile(userId: string): Promise<Profile | null> {
  // 이메일의 기준은 users.email — profiles 행이 없으면 읽을 때 만든다(ensureProfile)
  const read = async () => {
    const [row] = await sql`
      SELECT p.id, u.email, p.display_name, p.monthly_budget,
             p.last_price_update::text, p.created_at::text
      FROM profiles p JOIN users u ON u.id = p.id
      WHERE p.id = ${userId}
    `;
    return (row ?? null) as unknown as Profile | null;
  };
  const found = await read();
  if (found) return found;
  await ensureProfile(userId);
  return read();
}

export async function getDividends(userId: string, accountId?: string): Promise<Dividend[]> {
  const activeAccountId = accountId ?? await getActivePortfolioAccountId(userId);
  const rows = await sql`
    SELECT id, user_id, account_id, holding_id, amount, memo,
           date::text, created_at::text
    FROM dividends WHERE user_id = ${userId} AND account_id = ${activeAccountId} ORDER BY date DESC
  `;
  return rows as unknown as Dividend[];
}

export async function getPurchaseRecords(userId: string, limit = 20, offset = 0, accountId?: string): Promise<PurchaseRecordRow[]> {
  const activeAccountId = accountId ?? await getActivePortfolioAccountId(userId);
  const rows = await sql`
    SELECT pr.id, pr.user_id, pr.account_id, pr.total_spent, pr.total_value_after,
           pr.fx_missing, pr.currency_code AS currency,
           trim_scale(COALESCE(pr.total_spent_dec, CASE WHEN pr.currency_code = mc_legacy_currency_code() THEN pr.total_spent END))::text AS total_spent_dec,
           pr.date::text, pr.created_at::text,
           json_agg(json_build_object(
             'id', pi.id, 'record_id', pi.record_id, 'holding_id', pi.holding_id, 'code', pi.code, 'name', pi.name,
             'quantity', pi.quantity, 'price_at_purchase', pi.price_at_purchase, 'cost', pi.cost,
             'currency', pi.currency_code,
             'quantity_dec', trim_scale(COALESCE(pi.quantity_dec, CASE WHEN pi.currency_code = mc_legacy_currency_code() THEN pi.quantity END))::text,
             'price_dec', trim_scale(COALESCE(pi.price_dec, CASE WHEN pi.currency_code = mc_legacy_currency_code() THEN pi.price_at_purchase END))::text,
             'amount_dec', trim_scale(COALESCE(pi.amount_dec, CASE WHEN pi.currency_code = mc_legacy_currency_code() THEN pi.cost END))::text,
             'fx_rate', trim_scale(pi.fx_rate)::text, 'settled_krw', trim_scale(pi.settled_krw)::text, 'fee', trim_scale(pi.fee)::text, 'fx_source', pi.fx_source
           ) ORDER BY pi.id) FILTER (WHERE pi.id IS NOT NULL) AS purchase_items
    FROM purchase_records pr
    LEFT JOIN purchase_items pi ON pi.record_id = pr.id
    WHERE pr.user_id = ${userId} AND pr.account_id = ${activeAccountId}
    GROUP BY pr.id
    ORDER BY pr.date DESC
    LIMIT ${limit} OFFSET ${offset}
  `;
  return rows as unknown as PurchaseRecordRow[];
}

export async function getPurchaseRecordsCount(userId: string, accountId?: string): Promise<number> {
  const activeAccountId = accountId ?? await getActivePortfolioAccountId(userId);
  const [{ count }] = await sql`SELECT COUNT(*)::int AS count FROM purchase_records WHERE user_id = ${userId} AND account_id = ${activeAccountId}`;
  return count;
}

/** 종목별 마지막 매수일 (적립 주기 판정용) */
export async function getLastPurchaseDates(
  userId: string,
  accountId?: string
): Promise<Record<string, string>> {
  const activeAccountId = accountId ?? await getActivePortfolioAccountId(userId);
  const rows = await sql`
    SELECT pi.holding_id, MAX(pr.date)::text AS last_date
    FROM purchase_items pi
    JOIN purchase_records pr ON pr.id = pi.record_id
    WHERE pr.user_id = ${userId} AND pr.account_id = ${activeAccountId}
    GROUP BY pi.holding_id
  `;
  const map: Record<string, string> = {};
  for (const row of rows) {
    map[String(row.holding_id)] = String(row.last_date);
  }
  return map;
}

export async function getWatchlist(userId: string, accountId?: string): Promise<WatchlistRow[]> {
  const activeAccountId = accountId ?? await getActivePortfolioAccountId(userId);
  const rows = await sql`
    SELECT id, name, code, market, created_at::text
    FROM watchlist WHERE user_id = ${userId} AND account_id = ${activeAccountId} ORDER BY created_at ASC
  `;
  return rows as unknown as WatchlistRow[];
}

export async function getDividendCalendar(userId: string, accountId?: string): Promise<DividendCalendarRow[]> {
  const activeAccountId = accountId ?? await getActivePortfolioAccountId(userId);
  const rows = await sql`
    SELECT id, date::text, stock, type, note
    FROM dividend_calendar WHERE user_id = ${userId} AND account_id = ${activeAccountId} ORDER BY date ASC
  `;
  return rows as unknown as DividendCalendarRow[];
}

// ── 자녀 계좌 / 증여 관리 ──────────────────────────────

export type ChildRow = { id: string; name: string; birth_date: string; created_at: string };
export type ChildGiftRow = {
  id: string; child_id: string; date: string; amount: number; gift_type: "lump" | "installment" | "government_support" | string;
  reported: boolean; report_date: string | null; memo: string | null; created_at: string;
};
export type ChildHoldingRow = {
  id: string; child_id: string; code: string; name: string;
  /** 옛 정수 컬럼 — 외화 보유는 null */
  shares: number; avg_price: number; current_price: number; created_at: string; updated_at: string;
  // ── 다중 통화 추가 필드(자녀 상세 화면, GET /api/children/:id/holdings 와 같다) ──
  currency?: string;
  shares_dec?: string | null;
  avg_price_dec?: string | null;
  current_price_dec?: string | null;
  valuation?: import("@/lib/valuation").HoldingValuationFields;
};

export async function getChildren(userId: string): Promise<ChildRow[]> {
  const rows = await sql`
    SELECT id, name, birth_date::text, created_at::text
    FROM children WHERE user_id = ${userId} ORDER BY created_at ASC
  `;
  return rows as unknown as ChildRow[];
}

export async function getChild(userId: string, childId: string): Promise<ChildRow | null> {
  const [row] = await sql`
    SELECT id, name, birth_date::text, created_at::text
    FROM children WHERE id = ${childId} AND user_id = ${userId}
  `;
  return (row ?? null) as unknown as ChildRow | null;
}

/** childId 생략 시 사용자의 전체 자녀 증여 기록(요약용) */
export async function getChildGifts(userId: string, childId?: string): Promise<ChildGiftRow[]> {
  const rows = childId
    ? await sql`
        SELECT id, child_id, date::text, amount, gift_type, reported, report_date::text, memo, created_at::text
        FROM child_gifts WHERE user_id = ${userId} AND child_id = ${childId} ORDER BY date DESC
      `
    : await sql`
        SELECT id, child_id, date::text, amount, gift_type, reported, report_date::text, memo, created_at::text
        FROM child_gifts WHERE user_id = ${userId} ORDER BY date DESC
      `;
  return rows as unknown as ChildGiftRow[];
}

export async function getChildHoldings(userId: string, childId: string): Promise<ChildHoldingRow[]> {
  const rows = await sql`
    SELECT id, child_id, code, name, shares, avg_price, current_price, created_at::text, updated_at::text
    FROM child_holdings WHERE user_id = ${userId} AND child_id = ${childId} ORDER BY created_at ASC
  `;
  return rows as unknown as ChildHoldingRow[];
}
