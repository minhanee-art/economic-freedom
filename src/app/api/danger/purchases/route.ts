// 매수 기록 전체 삭제 API
import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { getRequestSession } from "@/lib/session";
import { selectRequestAccount } from "@/lib/account-selection";
import { deadlockResponse, isDeadlock, withDeadlockRetry } from "@/lib/db-retry";

export async function DELETE(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  // 보유 수량은 옛 정수 컬럼과 새 NUMERIC 컬럼(shares_dec)을 함께 0 으로 맞춘다(이중 기록). 옛 컬럼은 통화로 고른다 —
  // 원화 행만 0, 외화 행은 NULL(옛 값은 읽지 않는다).
  // 3개 문장을 하나의 원자적 트랜잭션으로 — 부분 실패 시 포트폴리오 정합성 깨짐 방지.
  // 잠금 순서는 다른 쓰기 경로와 같게 보유(holdings) → 원가(cost_basis). 교착이면 다시 실행한다.
  try {
    await withDeadlockRetry(() =>
      sql.transaction([
        sql`DELETE FROM purchase_records WHERE user_id = ${session.userId} AND account_id = ${accountId}`,
        sql`UPDATE holdings SET shares = CASE WHEN currency_code = mc_legacy_currency_code() THEN 0 END, shares_dec = 0 WHERE user_id = ${session.userId} AND account_id = ${accountId}`,
        sql`DELETE FROM cost_basis WHERE user_id = ${session.userId} AND account_id = ${accountId}`,
      ])
    );
  } catch (err) {
    if (isDeadlock(err)) return deadlockResponse();
    throw err;
  }
  return NextResponse.json({ ok: true });
}
