// 매수 기록 API — 페이지네이션 + 매수 실행
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { sql } from "@/lib/db";
import { getRequestSession } from "@/lib/session";
import { selectRequestAccount } from "@/lib/account-selection";
import { checkRecordDate, INT_MAX, isUuid, MAX_PURCHASE_ITEMS, toPositiveInt } from "@/lib/record-validation";
import { dual, dualSum } from "@/lib/dual-write";
import { deadlockResponse, isDeadlock, withDeadlockRetry } from "@/lib/db-retry";

export async function GET(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  const { searchParams } = new URL(request.url);
  const offset = Number(searchParams.get("offset") ?? 0);
  const limit = Number(searchParams.get("limit") ?? 20);

  const records = await sql`
    SELECT pr.id, pr.user_id, pr.account_id, pr.total_spent, pr.total_value_after,
           pr.date::text AS date, pr.created_at,
           json_agg(json_build_object(
             'id', pi.id, 'record_id', pi.record_id, 'holding_id', pi.holding_id, 'code', pi.code, 'name', pi.name,
             'quantity', pi.quantity, 'price_at_purchase', pi.price_at_purchase, 'cost', pi.cost
           ) ORDER BY pi.id) FILTER (WHERE pi.id IS NOT NULL) AS purchase_items
    FROM purchase_records pr
    LEFT JOIN purchase_items pi ON pi.record_id = pr.id
    WHERE pr.user_id = ${session.userId} AND pr.account_id = ${accountId}
    GROUP BY pr.id
    ORDER BY pr.date DESC
    LIMIT ${limit} OFFSET ${offset}
  `;
  const [{ count }] = await sql`SELECT COUNT(*)::int AS count FROM purchase_records WHERE user_id = ${session.userId} AND account_id = ${accountId}`;
  return NextResponse.json({ records, count });
}

export async function POST(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;

  const body = await request.json().catch(() => null);
  const rawItems: unknown = body?.items;

  if (!body?.date || !Array.isArray(rawItems) || rawItems.length === 0) {
    return NextResponse.json({ error: "date와 items가 필요합니다." }, { status: 400 });
  }
  const dateCheck = checkRecordDate(body.date);
  if (!dateCheck.ok) return NextResponse.json({ error: dateCheck.error }, { status: 400 });
  const date = dateCheck.date;
  if (rawItems.length > MAX_PURCHASE_ITEMS) {
    return NextResponse.json({ error: `한 번에 ${MAX_PURCHASE_ITEMS}개 종목까지 기록할 수 있습니다.` }, { status: 400 });
  }

  // 수량·단가·금액은 모두 1 이상 정수(INTEGER 컬럼) — 소수/0/음수/범위 초과는 400
  const items: { holdingId: string; quantity: number; price: number; cost: number }[] = [];
  for (const raw of rawItems as Record<string, unknown>[]) {
    const holdingId = typeof raw?.holdingId === "string" ? raw.holdingId.toLowerCase() : "";
    const quantity = toPositiveInt(raw?.quantity);
    const price = toPositiveInt(raw?.price);
    const cost = toPositiveInt(raw?.cost);
    if (!isUuid(holdingId) || quantity === null || price === null || cost === null) {
      return NextResponse.json(
        { error: "유효하지 않은 매수 항목이 있습니다. 수량·단가·금액은 1 이상의 정수여야 합니다." },
        { status: 400 }
      );
    }
    items.push({ holdingId, quantity, price, cost });
  }
  const totalSpent = dualSum(items.map((item) => item.cost));
  if (totalSpent.legacy > INT_MAX) {
    return NextResponse.json({ error: "총 매수 금액이 너무 큽니다." }, { status: 400 });
  }

  // 종목코드·이름은 클라이언트 값 대신 서버 보유 종목에서 가져온다
  const holdingIds = [...new Set(items.map((i) => i.holdingId))];
  const owned = await sql`SELECT id, code, name FROM holdings WHERE user_id = ${session.userId} AND account_id = ${accountId} AND id = ANY(${holdingIds}::uuid[])`.catch(() => null);
  if (!owned || owned.length !== holdingIds.length) {
    return NextResponse.json({ error: "유효하지 않거나 현재 계좌에 없는 종목이 포함됐습니다." }, { status: 400 });
  }
  const holdingById = new Map(owned.map((h) => [String(h.id), { code: String(h.code), name: String(h.name) }]));

  const recordId = randomUUID();

  // 문장 순서: 기록·항목 → 보유(holdings, 종목 id 순서) → 원가(cost_basis, 종목 id 순서) → 매수 후 평가액.
  // 다른 쓰기 경로와 같은 "보유 → 원가" 잠금 순서라 교착이 생기지 않게 하고, 그래도 교착(40P01)이 나면 트랜잭션 전체를
  // 다시 실행한다(실패한 트랜잭션은 아무것도 반영하지 않는다). 옛 정수 컬럼과 새 NUMERIC 컬럼에 같은 값을 함께 쓰고,
  // 실제 원화 결제액(settled_krw)은 입력받지 않으므로 NULL.
  const ordered = [...items].sort((a, b) => (a.holdingId < b.holdingId ? -1 : a.holdingId > b.holdingId ? 1 : 0));
  const buildQueries = () => {
    const queries: ReturnType<typeof sql>[] = [
      sql`
        INSERT INTO purchase_records (id, user_id, account_id, date, total_spent, total_value_after, total_spent_dec)
        VALUES (${recordId}, ${session.userId}, ${accountId}, ${date}, ${totalSpent.legacy}, 0, ${totalSpent.dec})
      `,
    ];
    for (const item of items) {
      const holding = holdingById.get(item.holdingId)!;
      const qty = dual(item.quantity);
      const price = dual(item.price);
      const cost = dual(item.cost);
      queries.push(sql`
        INSERT INTO purchase_items (record_id, holding_id, code, name, quantity, price_at_purchase, cost,
                                    quantity_dec, price_dec, amount_dec)
        VALUES (${recordId}, ${item.holdingId}, ${holding.code}, ${holding.name}, ${qty.legacy}, ${price.legacy}, ${cost.legacy},
                ${qty.dec}, ${price.dec}, ${cost.dec})
      `);
    }
    // 현재가를 모르는 종목(앱에서 종목명·코드만으로 추가한 0원 종목)은 기록 단가를 현재가로 채운다 — 평가금액이 0원(-100%)으로 보이지 않게.
    // 이미 현재가가 있으면 그대로 둔다(시세 갱신 값을 기록 단가로 덮지 않는다).
    for (const item of ordered) {
      const qty = dual(item.quantity);
      const price = dual(item.price);
      queries.push(sql`
        UPDATE holdings
        SET shares = shares + ${qty.legacy},
            current_price = CASE WHEN current_price > 0 THEN current_price ELSE ${price.legacy} END,
            shares_dec = shares_dec + ${qty.dec}::numeric,
            current_price_dec = CASE WHEN current_price > 0 THEN current_price_dec ELSE ${price.dec}::numeric END
        WHERE id = ${item.holdingId} AND user_id = ${session.userId} AND account_id = ${accountId}
      `);
    }
    // 결제액을 모르는 매수가 더해지므로 원가의 원화 결제액 합(total_settled_krw)은 NULL(모름)이 된다.
    for (const item of ordered) {
      const qty = dual(item.quantity);
      const cost = dual(item.cost);
      queries.push(sql`
        INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares,
                                total_cost_dec, total_shares_dec, total_settled_krw)
        VALUES (${session.userId}, ${accountId}, ${item.holdingId}, ${cost.legacy}, ${qty.legacy}, ${cost.dec}, ${qty.dec}, NULL)
        ON CONFLICT (user_id, holding_id)
        DO UPDATE SET total_cost = cost_basis.total_cost + EXCLUDED.total_cost,
                      total_shares = cost_basis.total_shares + EXCLUDED.total_shares,
                      total_cost_dec = cost_basis.total_cost_dec + EXCLUDED.total_cost_dec,
                      total_shares_dec = cost_basis.total_shares_dec + EXCLUDED.total_shares_dec,
                      total_settled_krw = NULL,
                      account_id = EXCLUDED.account_id
      `);
    }
    queries.push(sql`
      UPDATE purchase_records
      SET total_value_after = (
        SELECT COALESCE(SUM(h.shares * h.current_price), 0)
        FROM holdings h WHERE h.user_id = ${session.userId} AND h.account_id = ${accountId}
      )
      WHERE id = ${recordId}
    `);
    return queries;
  };

  try {
    await withDeadlockRetry(() => sql.transaction(buildQueries()));
  } catch (err) {
    if (isDeadlock(err)) return deadlockResponse();
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, recordId }, { status: 201 });
}
