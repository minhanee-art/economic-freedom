// 대시보드 즉시 매수/매도 API
//
// 매도는 "보유 수량 검사 + 매도 기록 + 보유 수량·원가 차감"을 하나의 SQL 문(데이터 변경 CTE)으로 처리한다.
// Neon HTTP 트랜잭션은 앞 쿼리 결과로 분기할 수 없어, 트랜잭션 밖에서 수량을 읽고 검사하면 동시 매도 두 건이
// 같은 수량을 보고 둘 다 통과한다(10주 보유에 8주 매도 두 건 → 매도 기록 16주, 보유 0). 그래서 보유 행을
// FOR UPDATE로 잠그고, 잠근 뒤 최신 수량으로 검사한 결과(ok)가 참일 때만 INSERT/UPDATE가 실행되게 한다.
// 수량이 모자라면 아무것도 바꾸지 않고 409를 돌려준다 (0에서 조용히 멈추지 않는다).
//
// 원가(cost_basis): 매도는 평균원가 비율로 원본 통화 원가(total_cost_dec)를 줄이고, 줄인 원가를 매도 행
// removed_cost_dec 에 남긴다. 실제 원화 결제액 합(total_settled_krw)도 같은 비율로 줄이되, NULL(모름)이면 NULL 로 둔다.
// 매도 행의 amount_dec 는 체결금액(수량 × 단가)이고 실제 결제액이 아니다 — settled_krw 는 NULL 로 남긴다.
// 옛 INTEGER 컬럼과 새 NUMERIC 컬럼에는 같은 값을 직접 함께 쓴다(src/lib/dual-write.ts).
//
// 매수는 shares = shares + q, total_cost = total_cost + cost 처럼 현재 값에 더하는 갱신만 하므로
// 동시 요청이 와도 서로를 덮어쓰지 않는다 (행 잠금으로 직렬화된다).
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { sql } from "@/lib/db";
import { getRequestSession } from "@/lib/session";
import { selectRequestAccount } from "@/lib/account-selection";
import { checkRecordDate, INT_MAX, isUuid, todayKstDateKey, toPositiveInt } from "@/lib/record-validation";
import { dual, dualProduct, type DualValue } from "@/lib/dual-write";
import { deadlockResponse, isDeadlock, withDeadlockRetry } from "@/lib/db-retry";

type TradeAction = "buy" | "sell";

export async function POST(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;

  const body = await request.json().catch(() => null) as {
    holdingId?: unknown;
    action?: TradeAction;
    quantity?: unknown;
    price?: unknown;
    date?: unknown;
  } | null;

  const holdingId = typeof body?.holdingId === "string" ? body.holdingId.toLowerCase() : "";
  const action = body?.action;

  if (!holdingId || (action !== "buy" && action !== "sell")) {
    return NextResponse.json({ error: "holdingId와 action이 필요합니다." }, { status: 400 });
  }
  // UUID가 아니면 Postgres 캐스팅 오류가 나므로 쿼리 전에 404로 돌려준다 (다른 계좌 종목과 같은 응답)
  if (!isUuid(holdingId)) {
    return NextResponse.json({ error: "현재 계좌에서 종목을 찾을 수 없습니다." }, { status: 404 });
  }

  // 수량은 1 이상 정수, 단가는 0 이상(소수는 반올림해 저장), 금액은 INTEGER 컬럼 범위 이내
  const quantity = toPositiveInt(body?.quantity);
  const rawPrice = body?.price;
  const price =
    typeof rawPrice === "number" || (typeof rawPrice === "string" && rawPrice.trim() !== "") ? Number(rawPrice) : NaN;
  if (quantity === null || !Number.isFinite(price) || price < 0 || price > INT_MAX) {
    return NextResponse.json({ error: "수량과 가격이 올바르지 않습니다." }, { status: 400 });
  }
  const totalAmount = dualProduct(quantity, price);
  if (totalAmount.legacy > INT_MAX) {
    return NextResponse.json({ error: "거래 금액이 너무 큽니다." }, { status: 400 });
  }
  const qty = dual(quantity);
  const roundedPrice = dual(price);

  // 날짜는 없으면 오늘(KST), 있으면 YYYY-MM-DD·실제 날짜·오늘(KST) 이하만 허용
  const dateCheck = checkRecordDate(body?.date === undefined || body?.date === "" ? todayKstDateKey() : body.date);
  if (!dateCheck.ok) return NextResponse.json({ error: dateCheck.error }, { status: 400 });
  const date = dateCheck.date;

  if (action === "sell") {
    const sold = await sellAtomically({ userId: session.userId, accountId, holdingId, quantity: qty, price: roundedPrice, amount: totalAmount, date });
    if (!sold.ok) return sold.response;
  } else {
    const [holding] = await sql`
      SELECT id, code, name, shares
      FROM holdings
      WHERE id = ${holdingId} AND user_id = ${session.userId} AND account_id = ${accountId}
    `.catch(() => []);

    if (!holding) {
      return NextResponse.json({ error: "현재 계좌에서 종목을 찾을 수 없습니다." }, { status: 404 });
    }

    const recordId = randomUUID();
    // 교착으로 다시 실행할 수 있도록 문장 목록을 함수로 만든다(실패한 트랜잭션은 아무것도 반영하지 않는다).
    // 잠금 순서: 보유(holdings) → 원가(cost_basis).
    const buildQueries = () => {
      const queries: ReturnType<typeof sql>[] = [];
      queries.push(sql`
        INSERT INTO purchase_records (id, user_id, account_id, date, total_spent, total_value_after, total_spent_dec)
        VALUES (${recordId}, ${session.userId}, ${accountId}, ${date}, ${totalAmount.legacy}, 0, ${totalAmount.dec})
      `);
      // 실제 원화 결제액(settled_krw)은 입력받지 않는다 → NULL. 원가의 결제액 합도 하나라도 모르면 NULL 이 된다.
      queries.push(sql`
        INSERT INTO purchase_items (record_id, holding_id, code, name, quantity, price_at_purchase, cost,
                                    quantity_dec, price_dec, amount_dec)
        VALUES (${recordId}, ${holdingId}, ${holding.code}, ${holding.name}, ${qty.legacy}, ${roundedPrice.legacy}, ${totalAmount.legacy},
                ${qty.dec}, ${roundedPrice.dec}, ${totalAmount.dec})
      `);
      queries.push(sql`
        UPDATE holdings
        SET shares = shares + ${qty.legacy}, current_price = ${roundedPrice.legacy},
            shares_dec = shares_dec + ${qty.dec}::numeric, current_price_dec = ${roundedPrice.dec}
        WHERE id = ${holdingId} AND user_id = ${session.userId} AND account_id = ${accountId}
      `);
      queries.push(sql`
        INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares,
                                total_cost_dec, total_shares_dec, total_settled_krw)
        VALUES (${session.userId}, ${accountId}, ${holdingId}, ${totalAmount.legacy}, ${qty.legacy},
                ${totalAmount.dec}, ${qty.dec}, NULL)
        ON CONFLICT (user_id, holding_id)
        DO UPDATE SET total_cost = cost_basis.total_cost + EXCLUDED.total_cost,
                      total_shares = cost_basis.total_shares + EXCLUDED.total_shares,
                      total_cost_dec = cost_basis.total_cost_dec + EXCLUDED.total_cost_dec,
                      total_shares_dec = cost_basis.total_shares_dec + EXCLUDED.total_shares_dec,
                      total_settled_krw = NULL,
                      account_id = EXCLUDED.account_id
      `);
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
  }

  const [updatedHolding] = await sql`
    SELECT id, user_id, account_id, code, name, category, sub_category,
           current_price, shares,
           target_pct::float, expense_ratio::float,
           created_at::text, updated_at::text
    FROM holdings
    WHERE id = ${holdingId} AND user_id = ${session.userId} AND account_id = ${accountId}
  `;
  const [updatedCostBasis] = await sql`
    SELECT id, user_id, account_id, holding_id, total_cost, total_shares, updated_at::text
    FROM cost_basis
    WHERE holding_id = ${holdingId} AND user_id = ${session.userId} AND account_id = ${accountId}
  `;

  return NextResponse.json({
    ok: true,
    action,
    holding: updatedHolding,
    costBasis: updatedCostBasis ?? null,
  });
}

type SellInput = {
  userId: string;
  accountId: string;
  holdingId: string;
  quantity: DualValue;
  price: DualValue;
  /** 체결금액(수량 × 단가) — 실제 결제액이 아니다 */
  amount: DualValue;
  date: string;
};
type SellResult = { ok: true } | { ok: false; response: NextResponse };

/**
 * 보유 수량 검사와 매도 반영을 한 SQL 문으로 처리한다.
 * - held: 보유 행을 FOR UPDATE로 잠근다. 동시 매도는 여기서 기다렸다가, 앞 요청이 커밋한 뒤의 최신 수량을 읽는다.
 * - ok: 잠근 최신 수량이 매도 수량 이상일 때만 참 — 아래 INSERT/UPDATE는 모두 ok.ok 조건으로만 실행된다.
 * - 잠금 순서는 보유 → 원가다(cb 가 held 를 참조하므로 held 가 먼저 실행된다). 다른 경로도 같은 순서를 쓴다.
 *   교착(40P01)이 나면 문장 전체가 되돌려지므로 다시 실행하고, 그래도 안 되면 409 로 다시 시도하라고 알린다.
 * - cb/plan: 원가 행도 FOR UPDATE로 잠그고(최신 값) 새 원가를 한 번 계산한다. 평균원가 비율로 줄이고
 *   (C − C·q/S 를 원본 통화 자릿수로 반올림), 수량이 0이 되면 원가도 0으로 맞춘다. 원화 결제액 합 K 도 같은 비율로
 *   원 단위까지 줄이고, K 가 NULL 이면 NULL 로 둔다. 옛 컬럼·새 컬럼·매도 행의 제거 원가가 모두 이 한 계산에서 나온다.
 */
async function sellAtomically(input: SellInput): Promise<SellResult> {
  const { userId, accountId, holdingId, quantity, price, amount, date } = input;
  let result: Record<string, unknown> | undefined;
  try {
    [result] = await withDeadlockRetry(() => sql`
      WITH held AS (
        SELECT id, code, name, shares
        FROM holdings
        WHERE id = ${holdingId} AND user_id = ${userId} AND account_id = ${accountId}
        FOR UPDATE
      ),
      ok AS (
        SELECT EXISTS (SELECT 1 FROM held WHERE held.shares >= ${quantity.legacy}::int) AS ok
      ),
      cb AS (
        SELECT cost_basis.id, cost_basis.total_cost_dec AS c, cost_basis.total_shares_dec AS s,
               cost_basis.total_settled_krw AS k, cur.minor_unit
        FROM cost_basis JOIN currencies cur ON cur.code = cost_basis.currency_code
        WHERE cost_basis.holding_id IN (SELECT id FROM held) AND cost_basis.user_id = ${userId}
          AND cost_basis.total_shares > 0
        FOR UPDATE OF cost_basis
      ),
      plan AS (
        SELECT cb.id, cb.c, cb.k,
               CASE WHEN cb.s <= ${quantity.dec}::numeric THEN 0
                    ELSE GREATEST(0, ROUND(cb.c - cb.c * ${quantity.dec}::numeric / cb.s, cb.minor_unit)) END AS new_cost,
               GREATEST(0, cb.s - ${quantity.dec}::numeric) AS new_shares,
               CASE WHEN cb.k IS NULL THEN NULL
                    WHEN cb.s <= ${quantity.dec}::numeric THEN 0
                    ELSE GREATEST(0, ROUND(cb.k - cb.k * ${quantity.dec}::numeric / cb.s, 0)) END AS new_krw
        FROM cb
      ),
      ins AS (
        INSERT INTO sell_items (user_id, account_id, holding_id, code, name, quantity, price, date,
                                quantity_dec, price_dec, amount_dec, settled_krw, removed_cost_dec, removed_cost_krw)
        SELECT ${userId}, ${accountId}, held.id, held.code, held.name, ${quantity.legacy}::int, ${price.legacy}::int, ${date}::date,
               ${quantity.dec}::numeric, ${price.dec}::numeric, ${amount.dec}::numeric, NULL,
               (SELECT p.c - p.new_cost FROM plan p), (SELECT p.k - p.new_krw FROM plan p)
        FROM held, ok
        WHERE ok.ok
        RETURNING id
      ),
      upd_h AS (
        UPDATE holdings h
        SET shares = h.shares - ${quantity.legacy}::int, current_price = ${price.legacy}::int,
            shares_dec = h.shares_dec - ${quantity.dec}::numeric, current_price_dec = ${price.dec}::numeric,
            updated_at = NOW()
        FROM ok
        WHERE ok.ok AND h.id = ${holdingId} AND h.user_id = ${userId} AND h.account_id = ${accountId}
        RETURNING h.id, h.shares
      ),
      upd_cb AS (
        UPDATE cost_basis
        SET total_cost = p.new_cost, total_cost_dec = p.new_cost,
            total_shares = p.new_shares, total_shares_dec = p.new_shares,
            total_settled_krw = p.new_krw,
            updated_at = NOW()
        FROM plan p, ok
        WHERE ok.ok AND cost_basis.id = p.id
        RETURNING cost_basis.holding_id
      )
      SELECT
        (SELECT COUNT(*) FROM held)::int AS found,
        (SELECT shares FROM held) AS shares,
        (SELECT COUNT(*) FROM ins)::int AS sold,
        (SELECT COUNT(*) FROM upd_h)::int AS updated
    `);
  } catch (err) {
    if (isDeadlock(err)) return { ok: false, response: deadlockResponse() };
    return { ok: false, response: NextResponse.json({ error: (err as Error).message }, { status: 500 }) };
  }

  if (!result || Number(result.found) === 0) {
    return { ok: false, response: NextResponse.json({ error: "현재 계좌에서 종목을 찾을 수 없습니다." }, { status: 404 }) };
  }
  if (Number(result.sold) === 0 || Number(result.updated) === 0) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "보유 수량보다 많이 매도할 수 없습니다.", shares: Number(result.shares ?? 0) },
        { status: 409 }
      ),
    };
  }
  return { ok: true };
}
