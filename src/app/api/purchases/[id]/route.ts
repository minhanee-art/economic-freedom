// 매수 기록 한 건 삭제 API — DELETE /api/purchases/{recordId}
//
// 매수 POST(/api/purchases, /api/trades buy, /api/import, /api/holdings 초기 수량)는 기록마다
//   holdings.shares += quantity, cost_basis.total_cost += cost, cost_basis.total_shares += quantity
// 를 더한다. 삭제는 기록의 종목별 합계를 그대로 빼서 이 효과를 정확히 되돌린다.
//
// 원가는 평균단가(누적) 방식이라, 이 매수 이후에 같은 종목 매도가 있었다면 매도가 이 매수분 원가까지 섞어
// 차감했으므로 단순 차감으로는 정확히 복원되지 않는다. 남은 기록에서 재계산하는 방식도 검토했지만,
// 보유 종목 편집(PATCH /api/holdings)이 기록 없이 수량·원가를 덮어쓰기 때문에 기록이 원장(source of truth)이
// 아니어서 재계산하면 사용자가 직접 맞춘 값을 지워 버린다. 그래서 정확히 되돌릴 수 없는 경우는 409로 거절하고
// 아무것도 바꾸지 않는다 (0에서 멈추는 방식은 원가·수량을 조용히 틀리게 만든다).
//   - sold_after: 이 매수일 이후(또는 이 기록 입력 이후)의 같은 종목 매도 기록이 있음
//   - shares_short: 현재 보유 수량이 되돌릴 수량보다 적음 (직접 편집·매도로 줄어든 경우)
//   - cost_basis_mismatch: 원가 기록이 없거나 되돌릴 수량·금액보다 작음
//
// 옛 INTEGER 컬럼과 새 NUMERIC 컬럼(*_dec)을 같은 값으로 함께 되돌린다. 되돌릴 양은 이 기록 항목에 저장된 값의 합이다
// (매수 항목은 만든 뒤 바뀌지 않는다). 원가의 실제 원화 결제액 합(total_settled_krw)은 NULL(모름)이면 NULL 로 두고,
// 값이 있어도 이 기록 항목 중 결제액을 모르는 것이 있으면 정확히 뺄 수 없으므로 NULL(모름)로 바꾼다 — 값을 지어내지 않는다.
//
// 외화 기록(다중 통화 PR5): 외화 행은 옛 INTEGER 컬럼이 NULL 이다. 검사는 COALESCE(옛 컬럼, 새 컬럼)으로 한다 — 원화 행은
// 옛 컬럼에 늘 값이 있어(0003 CHECK) 예전과 같은 값을 비교하고, 외화 행은 새 컬럼을 비교한다. 옛 컬럼 갱신은 원래 NULL 이면
// NULL 로 둔다(외화 행에 근사값을 쓰지 않는다). 원본통화 원가·결제액 합 되돌림 규칙은 원화와 같다(위 설명).
//
// 기록 삭제·보유 수량·원가 갱신은 하나의 SQL 문(데이터 변경 CTE)으로 처리해 원자적이다.
// Neon HTTP 트랜잭션은 앞 쿼리 결과로 분기할 수 없으므로, 검사와 변경을 한 문장에 넣고 행을 FOR UPDATE로 잠근다.
import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { getRequestSession } from "@/lib/session";
import { selectRequestAccount } from "@/lib/account-selection";
import { isUuid } from "@/lib/record-validation";
import { deadlockResponse, isDeadlock, withDeadlockRetry } from "@/lib/db-retry";

type Conflict = {
  holdingId: string;
  code: string | null;
  name: string | null;
  reason: "sold_after" | "shares_short" | "cost_basis_mismatch";
};

const CONFLICT_MESSAGES: Record<Conflict["reason"], string> = {
  sold_after: "이 매수 이후 같은 종목의 매도 기록이 있어 원가를 정확히 되돌릴 수 없습니다.",
  shares_short: "현재 보유 수량이 이 매수 수량보다 적어 되돌릴 수 없습니다.",
  cost_basis_mismatch: "원가 기록이 이 매수 내역과 맞지 않아 되돌릴 수 없습니다.",
};

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  const userId = session.userId;

  const { id } = await params;
  // 다른 사용자·다른 계좌의 기록과 같은 응답(404) — 존재 여부를 드러내지 않는다
  if (!isUuid(id)) return NextResponse.json({ error: "매수 기록을 찾을 수 없습니다." }, { status: 404 });

  let result: Record<string, unknown> | undefined;
  try {
    [result] = await withDeadlockRetry(() => sql`
      WITH rec AS (
        SELECT id, date, created_at
        FROM purchase_records
        WHERE id = ${id} AND user_id = ${userId} AND account_id = ${accountId}
        FOR UPDATE
      ),
      items AS (
        SELECT pi.holding_id,
               MAX(pi.code) AS code,
               MAX(pi.name) AS name,
               SUM(pi.quantity)::bigint AS quantity,
               SUM(pi.cost)::bigint AS cost,
               SUM(pi.quantity_dec) AS quantity_dec,
               SUM(pi.amount_dec) AS cost_dec,
               CASE WHEN COUNT(*) = COUNT(pi.settled_krw) THEN SUM(pi.settled_krw) END AS settled_krw
        FROM purchase_items pi
        JOIN rec ON pi.record_id = rec.id
        GROUP BY pi.holding_id
      ),
      locked_h AS (
        SELECT h.id, h.shares, h.shares_dec
        FROM holdings h
        WHERE h.id IN (SELECT holding_id FROM items) AND h.user_id = ${userId} AND h.account_id = ${accountId}
        ORDER BY h.id
        FOR UPDATE
      ),
      locked_cb AS (
        SELECT cb.holding_id, cb.total_cost, cb.total_shares, cb.total_cost_dec, cb.total_shares_dec, cb.total_settled_krw
        FROM cost_basis cb
        -- locked_h 를 참조해 보유 → 원가 순서로 잠근다(다른 쓰기 경로와 같은 순서 — 교착 방지)
        WHERE cb.holding_id IN (SELECT id FROM locked_h) AND cb.user_id = ${userId}
        ORDER BY cb.holding_id
        FOR UPDATE
      ),
      plan AS (
        SELECT i.holding_id, i.code, i.name, i.quantity, i.cost, i.quantity_dec, i.cost_dec,
               cb.total_shares_dec - i.quantity_dec AS new_shares,
               CASE WHEN cb.total_shares_dec - i.quantity_dec = 0 THEN 0 ELSE cb.total_cost_dec - i.cost_dec END AS new_cost,
               CASE WHEN cb.total_settled_krw IS NULL OR i.settled_krw IS NULL THEN NULL
                    WHEN cb.total_shares_dec - i.quantity_dec = 0 THEN 0
                    WHEN cb.total_settled_krw - i.settled_krw < 0 THEN NULL
                    ELSE cb.total_settled_krw - i.settled_krw END AS new_krw,
               CASE
                 WHEN EXISTS (
                   SELECT 1 FROM sell_items s, rec
                   WHERE s.holding_id = i.holding_id AND s.user_id = ${userId}
                     AND (s.date >= rec.date OR s.created_at >= rec.created_at)
                 ) THEN 'sold_after'
                 WHEN h.id IS NULL
                   OR COALESCE(h.shares::numeric, h.shares_dec) < COALESCE(i.quantity::numeric, i.quantity_dec) THEN 'shares_short'
                 WHEN cb.holding_id IS NULL
                   OR COALESCE(cb.total_shares::numeric, cb.total_shares_dec) < COALESCE(i.quantity::numeric, i.quantity_dec)
                   OR COALESCE(cb.total_cost::numeric, cb.total_cost_dec) < COALESCE(i.cost::numeric, i.cost_dec)
                   -- 수량이 남는데 원가가 0 이하가 되면 평단이 깨진다
                   OR (COALESCE(cb.total_shares::numeric, cb.total_shares_dec) > COALESCE(i.quantity::numeric, i.quantity_dec)
                       AND COALESCE(cb.total_cost::numeric, cb.total_cost_dec) <= COALESCE(i.cost::numeric, i.cost_dec)) THEN 'cost_basis_mismatch'
               END AS conflict
        FROM items i
        LEFT JOIN locked_h h ON h.id = i.holding_id
        LEFT JOIN locked_cb cb ON cb.holding_id = i.holding_id
      ),
      ok AS (
        SELECT EXISTS (SELECT 1 FROM rec) AND NOT EXISTS (SELECT 1 FROM plan WHERE conflict IS NOT NULL) AS ok
      ),
      upd_h AS (
        UPDATE holdings h
        SET shares = h.shares - p.quantity, shares_dec = h.shares_dec - p.quantity_dec, updated_at = NOW()
        FROM plan p, ok
        WHERE ok.ok AND h.id = p.holding_id AND h.user_id = ${userId} AND h.account_id = ${accountId}
        RETURNING h.id, h.shares, h.shares_dec
      ),
      upd_cb AS (
        UPDATE cost_basis cb
        SET total_shares = CASE WHEN cb.total_shares IS NULL THEN NULL ELSE p.new_shares END, total_shares_dec = p.new_shares,
            total_cost = CASE WHEN cb.total_cost IS NULL THEN NULL ELSE p.new_cost END, total_cost_dec = p.new_cost,
            total_settled_krw = p.new_krw,
            updated_at = NOW()
        FROM plan p, ok
        WHERE ok.ok AND cb.holding_id = p.holding_id AND cb.user_id = ${userId}
        RETURNING cb.holding_id, cb.total_cost, cb.total_shares, cb.total_cost_dec, cb.total_shares_dec, cb.total_settled_krw
      ),
      del AS (
        DELETE FROM purchase_records pr
        USING ok
        WHERE ok.ok AND pr.id IN (SELECT id FROM rec)
        RETURNING pr.id
      )
      SELECT
        (SELECT COUNT(*) FROM rec)::int AS found,
        (SELECT COUNT(*) FROM del)::int AS deleted,
        COALESCE((
          SELECT json_agg(json_build_object('holdingId', p.holding_id, 'code', p.code, 'name', p.name, 'reason', p.conflict) ORDER BY p.code)
          FROM plan p WHERE p.conflict IS NOT NULL
        ), '[]'::json) AS conflicts,
        COALESCE((
          SELECT json_agg(json_build_object(
                   'holdingId', p.holding_id,
                   'code', p.code,
                   'name', p.name,
                   'removedQuantity', p.quantity,
                   'removedCost', p.cost,
                   'shares', h.shares,
                   'totalCost', cb.total_cost,
                   'totalShares', cb.total_shares
                 ) ORDER BY p.code)
          FROM plan p
          JOIN upd_h h ON h.id = p.holding_id
          LEFT JOIN upd_cb cb ON cb.holding_id = p.holding_id
        ), '[]'::json) AS holdings,
        -- 외화 항목(옛 컬럼 NULL)의 원본 통화 값 — 원화만 있는 기록이면 빈 배열이고 응답에 넣지 않는다
        COALESCE((
          SELECT json_agg(json_build_object(
                   'holdingId', p.holding_id,
                   'removedQuantity', p.quantity_dec::text,
                   'removedCost', p.cost_dec::text,
                   'shares', h.shares_dec::text,
                   'totalCost', cb.total_cost_dec::text,
                   'totalShares', cb.total_shares_dec::text,
                   'totalSettledKrw', cb.total_settled_krw::text
                 ) ORDER BY p.code)
          FROM plan p
          JOIN upd_h h ON h.id = p.holding_id
          LEFT JOIN upd_cb cb ON cb.holding_id = p.holding_id
          WHERE p.quantity IS NULL
        ), '[]'::json) AS foreign_holdings
    `);
  } catch (err) {
    // 교착은 문장 전체가 되돌려지므로 다시 실행했고, 그래도 안 되면 다시 시도하라고 알린다
    if (isDeadlock(err)) return deadlockResponse();
    throw err;
  }

  if (!result || Number(result.found) === 0) {
    return NextResponse.json({ error: "매수 기록을 찾을 수 없습니다." }, { status: 404 });
  }
  if (Number(result.deleted) === 0) {
    const conflicts = (result.conflicts ?? []) as Conflict[];
    const first = conflicts[0];
    return NextResponse.json(
      {
        error: first
          ? `${first.name ?? first.code ?? "종목"}: ${CONFLICT_MESSAGES[first.reason]} 보유 종목 편집에서 수량·평균단가를 직접 수정해주세요.`
          : "매수 기록을 삭제하지 못했습니다.",
        conflicts,
      },
      { status: 409 }
    );
  }

  const foreignHoldings = (result.foreign_holdings ?? []) as unknown[];
  if (foreignHoldings.length > 0) {
    return NextResponse.json({ ok: true, recordId: id, holdings: result.holdings ?? [], foreignHoldings });
  }
  return NextResponse.json({ ok: true, recordId: id, holdings: result.holdings ?? [] });
}
