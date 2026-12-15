// 계좌의 과거 평가 기록 읽기 (서버 전용) — 손익 추이 차트가 과거 구간의 평가금액을 그릴 때 쓴다.
// 스냅샷 쓰기·기간 수익률은 src/lib/portfolio-returns.ts 가 맡는다. 여기서는 읽기만 한다.
// fx_missing(환율이 없어 외화 일부가 합계에서 빠진 날)은 그대로 돌려주고, 쓸지는 차트 계산(pnl-range.ts)이 정한다.
import { sql } from "@/lib/db";
import { BASE_CURRENCY } from "@/lib/valuation";

export interface ValueSnapshot {
  /** "YYYY-MM-DD" */
  date: string;
  /** 그날의 평가금액(기준 통화) */
  value: number;
  /** 그날의 원가 합계(기준 통화) */
  cost: number;
  fxMissing: boolean;
}

/** 사용자·계좌의 평가 스냅샷을 날짜순으로. 기준 통화로 저장된 행만 읽는다. */
export async function loadValueSnapshots(userId: string, accountId: string): Promise<ValueSnapshot[]> {
  const rows = await sql`
    SELECT snapshot_date::text AS date,
           total_value_dec::text AS value,
           total_cost_dec::text AS cost,
           fx_missing
    FROM portfolio_value_snapshots
    WHERE user_id = ${userId}
      AND account_id = ${accountId}
      AND currency_code = ${BASE_CURRENCY.code}
    ORDER BY snapshot_date ASC
  `;
  return rows.map((row) => ({
    date: String(row.date),
    value: Number(row.value),
    cost: Number(row.cost),
    fxMissing: row.fx_missing === true,
  }));
}
