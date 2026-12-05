// holdings CRUD API
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { sql } from "@/lib/db";
import { getRequestSession } from "@/lib/session";
import { selectRequestAccount } from "@/lib/account-selection";
import { inferHoldingClassification, normalizePortfolioCategory } from "@/lib/holding-classification";
import { dual, dualProduct } from "@/lib/dual-write";
import { deadlockResponse, isDeadlock, withDeadlockRetry } from "@/lib/db-retry";

const INT_MAX = 2_147_483_647;

export async function GET(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  // 컬럼을 나열한다(SELECT * 금지): 다중 통화 마이그레이션이 더한 컬럼(currency_code, *_dec 등)이 응답에 섞이지 않게
  // 기존 응답과 같은 컬럼만 돌려준다. 새 컬럼은 응답 형식을 정하는 뒤 PR 에서 추가한다.
  const rows = await sql`
    SELECT id, user_id, code, name, category, sub_category, current_price, shares, target_pct, expense_ratio,
           created_at, updated_at, account_id
    FROM holdings WHERE user_id = ${session.userId} AND account_id = ${accountId} ORDER BY target_pct DESC
  `;
  return NextResponse.json(rows);
}

export async function POST(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  const body = await request.json().catch(() => ({}));
  const code = String(body.code ?? "").trim();
  const name = String(body.name ?? "").trim();
  // kind: "stock" — 종목 검색에서 개별 주식으로 확인된 종목(앱이 보낸다). 이름 키워드로 채권·원자재로 잘못 분류되지 않게 한다.
  const inferred = inferHoldingClassification(
    name,
    String(body.sub_category ?? body.category ?? ""),
    body.kind === "stock" ? { kind: "stock" } : {}
  );
  const category = body.category !== undefined
    ? normalizePortfolioCategory(String(body.category).trim())
    : inferred.category;
  const subCategory = String(body.sub_category ?? inferred.subCategory).trim() || inferred.subCategory;
  const currentPrice = Number(body.current_price ?? 0);
  const targetPct = Number(body.target_pct ?? 0);
  const shares = Number(body.shares ?? 0);
  const avgPrice = Number(body.avg_price ?? 0);

  if (!code || !name || !category) return NextResponse.json({ error: "종목코드, 종목명, 자산군가 필요합니다." }, { status: 400 });
  if (!/^[0-9A-Za-z]{1,12}$/.test(code)) return NextResponse.json({ error: "종목코드는 숫자/영문 12자 이하여야 합니다." }, { status: 400 });
  if (name.length > 100) return NextResponse.json({ error: "종목명은 100자 이하로 입력해주세요." }, { status: 400 });
  if (!Number.isFinite(currentPrice) || currentPrice < 0 || currentPrice > INT_MAX) return NextResponse.json({ error: "현재가는 0 이상이어야 합니다." }, { status: 400 });
  if (!Number.isFinite(targetPct) || targetPct < 0 || targetPct > 100) return NextResponse.json({ error: "목표 비중은 0~100이어야 합니다." }, { status: 400 });
  if (!Number.isInteger(shares) || shares < 0 || shares > INT_MAX) return NextResponse.json({ error: "보유수량은 0 이상 정수여야 합니다." }, { status: 400 });
  if (!Number.isFinite(avgPrice) || avgPrice < 0 || avgPrice > INT_MAX || (shares > 0 && avgPrice <= 0)) {
    return NextResponse.json({ error: "보유수량을 입력할 때는 평균단가가 0보다 커야 합니다." }, { status: 400 });
  }

  const holdingId = randomUUID();
  // 옛 정수 컬럼과 새 NUMERIC 컬럼에 같은 값을 함께 쓴다(src/lib/dual-write.ts).
  const price = dual(currentPrice);
  const qty = dual(shares);
  const avg = dual(avgPrice);
  const totalCost = dualProduct(qty.dec, avg.dec);
  const queries: ReturnType<typeof sql>[] = [
    sql`
      INSERT INTO holdings (id, user_id, account_id, code, name, category, sub_category, current_price, shares, target_pct,
                            current_price_dec, shares_dec)
      VALUES (${holdingId}, ${session.userId}, ${accountId}, ${code}, ${name}, ${category}, ${subCategory}, ${price.legacy}, ${qty.legacy}, ${targetPct},
              ${price.dec}, ${qty.dec})
    `,
  ];

  let purchaseRecordId: string | null = null;
  if (shares > 0) {
    purchaseRecordId = randomUUID();
    const today = new Date().toISOString().split("T")[0];
    // 실제 원화 결제액(total_settled_krw·settled_krw)은 입력받지 않으므로 NULL(모름)로 둔다.
    queries.push(sql`
      INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares,
                              total_cost_dec, total_shares_dec, total_settled_krw)
      VALUES (${session.userId}, ${accountId}, ${holdingId}, ${totalCost.legacy}, ${qty.legacy},
              ${totalCost.dec}, ${qty.dec}, NULL)
      ON CONFLICT (user_id, holding_id)
      DO UPDATE SET total_cost = EXCLUDED.total_cost,
                    total_shares = EXCLUDED.total_shares,
                    total_cost_dec = EXCLUDED.total_cost_dec,
                    total_shares_dec = EXCLUDED.total_shares_dec,
                    total_settled_krw = NULL,
                    account_id = EXCLUDED.account_id
    `);
    queries.push(sql`
      INSERT INTO purchase_records (id, user_id, account_id, date, total_spent, total_value_after, total_spent_dec)
      VALUES (${purchaseRecordId}, ${session.userId}, ${accountId}, ${today}, ${totalCost.legacy}, 0, ${totalCost.dec})
    `);
    queries.push(sql`
      INSERT INTO purchase_items (record_id, holding_id, code, name, quantity, price_at_purchase, cost,
                                  quantity_dec, price_dec, amount_dec)
      VALUES (${purchaseRecordId}, ${holdingId}, ${code}, ${name}, ${qty.legacy}, ${avg.legacy}, ${totalCost.legacy},
              ${qty.dec}, ${avg.dec}, ${totalCost.dec})
    `);
    queries.push(sql`
      UPDATE purchase_records
      SET total_value_after = (
        SELECT COALESCE(SUM(h.shares * h.current_price), 0)
        FROM holdings h WHERE h.user_id = ${session.userId} AND h.account_id = ${accountId}
      )
      WHERE id = ${purchaseRecordId}
    `);
  }

  // 같은 계좌에 같은 종목코드가 이미 있으면 UNIQUE(user_id, account_id, code) 위반 — 500 대신 409로 알린다
  const inserted = await sql.transaction(queries).then(
    () => true,
    (err: { code?: string }) => {
      if (err?.code === "23505") return false;
      throw err;
    }
  );
  if (!inserted) return NextResponse.json({ error: "이 계좌에 이미 있는 종목코드입니다." }, { status: 409 });

  const [row] = await sql`
    SELECT id, user_id, account_id, code, name, category, sub_category,
           current_price, shares,
           target_pct::float, expense_ratio::float,
           created_at::text, updated_at::text
    FROM holdings
    WHERE id = ${holdingId} AND user_id = ${session.userId} AND account_id = ${accountId}
  `;
  const [costBasis] = await sql`
    SELECT id, user_id, account_id, holding_id, total_cost, total_shares, updated_at::text
    FROM cost_basis
    WHERE holding_id = ${holdingId} AND user_id = ${session.userId} AND account_id = ${accountId}
  `;
  return NextResponse.json({ ...row, holding: row, costBasis: costBasis ?? null }, { status: 201 });
}

export async function PATCH(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  const { id, current_price, target_pct, code, name, shares, avg_price, category, sub_category } = await request.json().catch(() => ({}));
  if (!id) return NextResponse.json({ error: "id 필요" }, { status: 400 });

  // 요청에 들어 있는 필드만 바꾼다 (읽은 값을 되쓰지 않는다). 검증을 모두 끝낸 뒤 한 트랜잭션으로 실행해,
  // 중간에 400이 나도 일부만 반영되지 않는다.
  const queries: ReturnType<typeof sql>[] = [];
  if (current_price !== undefined) {
    const p = Number(current_price);
    if (!Number.isFinite(p) || p < 0) return NextResponse.json({ error: "current_price는 0 이상이어야 합니다." }, { status: 400 });
    const price = dual(p);
    queries.push(sql`UPDATE holdings SET current_price = ${price.legacy}, current_price_dec = ${price.dec} WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}`);
  }
  if (target_pct !== undefined) {
    const t = Number(target_pct);
    if (!Number.isFinite(t) || t < 0 || t > 100) return NextResponse.json({ error: "target_pct는 0~100이어야 합니다." }, { status: 400 });
    queries.push(sql`UPDATE holdings SET target_pct = ${t} WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}`);
  }
  if (code !== undefined) {
    const nextCode = String(code).trim();
    if (nextCode && !/^[0-9A-Za-z]{1,12}$/.test(nextCode)) {
      return NextResponse.json({ error: "종목코드는 숫자/영문 12자 이하여야 합니다." }, { status: 400 });
    }
    queries.push(sql`UPDATE holdings SET code = ${nextCode} WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}`);
  }
  if (name !== undefined) {
    const nextName = String(name).trim();
    if (!nextName) return NextResponse.json({ error: "상품명을 입력해주세요." }, { status: 400 });
    queries.push(sql`UPDATE holdings SET name = ${nextName} WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}`);
  }
  if (category !== undefined) {
    const nextCategory = normalizePortfolioCategory(String(category).trim());
    queries.push(sql`UPDATE holdings SET category = ${nextCategory} WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}`);
  }
  if (sub_category !== undefined) {
    const nextSubCategory = String(sub_category).trim() || "기타";
    queries.push(sql`UPDATE holdings SET sub_category = ${nextSubCategory} WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}`);
  }

  // 종목 존재 여부를 알려 주는 문장의 위치 (수량·평단 편집이 있을 때만)
  let existsIndex = -1;
  let avgOnly = false;
  if (shares !== undefined) {
    // 수량을 절대값으로 지정하는 편집 — 나중 요청이 이기는 것(last-write-wins)이 의도된 동작이다.
    const nextShares = Number(shares);
    if (!Number.isInteger(nextShares) || nextShares < 0 || nextShares > INT_MAX) {
      return NextResponse.json({ error: "보유수량은 0 이상 정수여야 합니다." }, { status: 400 });
    }
    const nextAvgPrice = Number(avg_price ?? 0);
    if (!Number.isFinite(nextAvgPrice) || nextAvgPrice < 0 || nextAvgPrice > INT_MAX || (nextShares > 0 && nextAvgPrice <= 0)) {
      return NextResponse.json({ error: "보유수량이 있으면 평균단가는 0보다 커야 합니다." }, { status: 400 });
    }
    const qty = dual(nextShares);
    const totalCost = dualProduct(qty.dec, dual(nextAvgPrice).dec);
    if (totalCost.legacy > INT_MAX) return NextResponse.json({ error: "수량 × 평균단가가 너무 큽니다." }, { status: 400 });
    existsIndex = queries.length;
    queries.push(sql`UPDATE holdings SET shares = ${qty.legacy}, shares_dec = ${qty.dec} WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId} RETURNING id`);
    if (nextShares > 0) {
      // 종목이 없으면 아무 것도 넣지 않도록 holdings 에서 골라 넣는다 (FK 오류 대신 아래 404).
      // 사용자가 직접 맞춘 원가라 실제 원화 결제액 합은 알 수 없다 → total_settled_krw NULL.
      queries.push(sql`
        INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares,
                                total_cost_dec, total_shares_dec, total_settled_krw)
        SELECT ${session.userId}, ${accountId}, h.id, ${totalCost.legacy}, ${qty.legacy}, ${totalCost.dec}, ${qty.dec}, NULL
        FROM holdings h WHERE h.id = ${id} AND h.user_id = ${session.userId} AND h.account_id = ${accountId}
        ON CONFLICT (user_id, holding_id)
        DO UPDATE SET total_cost = EXCLUDED.total_cost,
                      total_shares = EXCLUDED.total_shares,
                      total_cost_dec = EXCLUDED.total_cost_dec,
                      total_shares_dec = EXCLUDED.total_shares_dec,
                      total_settled_krw = NULL,
                      account_id = EXCLUDED.account_id
      `);
    } else {
      queries.push(sql`DELETE FROM cost_basis WHERE holding_id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}`);
    }
  } else if (avg_price !== undefined) {
    // 평균단가만 바꾸는 편집 — 수량은 건드리지 않는다. 현재 수량을 앱에서 읽어 되쓰면 동시에 들어온 매도를
    // 되돌리므로, 보유 행을 FOR UPDATE 로 잠그고 같은 문장 안에서 최신 수량으로 원가만 다시 계산한다.
    const nextAvgPrice = Number(avg_price);
    if (!Number.isFinite(nextAvgPrice) || nextAvgPrice < 0 || nextAvgPrice > INT_MAX) {
      return NextResponse.json({ error: "보유수량이 있으면 평균단가는 0보다 커야 합니다." }, { status: 400 });
    }
    const avg = dual(nextAvgPrice);
    if (avg.legacy <= 0) {
      // 평균단가 0 은 수량이 0일 때만 허용된다. 쓰기 전에 읽기만 해서 거른다 (이 값을 다시 쓰지는 않는다).
      const [current] = await sql`SELECT shares FROM holdings WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}`;
      if (current && Number(current.shares) > 0) {
        return NextResponse.json({ error: "보유수량이 있으면 평균단가는 0보다 커야 합니다." }, { status: 400 });
      }
    }
    avgOnly = true;
    existsIndex = queries.length;
    // 원가 = 잠근 최신 수량 × 평단. 원본 통화 자릿수(currencies.minor_unit)로 반올림한 한 값을 옛·새 컬럼에 함께 쓴다.
    // 직접 맞춘 원가라 실제 원화 결제액 합은 모른다 → total_settled_krw NULL.
    queries.push(sql`
      WITH h AS (
        SELECT holdings.id, holdings.shares, holdings.shares_dec,
               ROUND(holdings.shares_dec * ${avg.dec}::numeric, cur.minor_unit) AS cost
        FROM holdings JOIN currencies cur ON cur.code = holdings.currency_code
        WHERE holdings.id = ${id} AND holdings.user_id = ${session.userId} AND holdings.account_id = ${accountId}
        FOR UPDATE OF holdings
      ),
      costed AS (
        INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares,
                                total_cost_dec, total_shares_dec, total_settled_krw)
        SELECT ${session.userId}, ${accountId}, h.id, h.cost, h.shares, h.cost, h.shares_dec, NULL
        FROM h WHERE h.shares > 0 AND ${avg.legacy}::int > 0
        ON CONFLICT (user_id, holding_id)
        DO UPDATE SET total_cost = EXCLUDED.total_cost,
                      total_shares = EXCLUDED.total_shares,
                      total_cost_dec = EXCLUDED.total_cost_dec,
                      total_shares_dec = EXCLUDED.total_shares_dec,
                      total_settled_krw = NULL,
                      account_id = EXCLUDED.account_id
        RETURNING id
      ),
      cleared AS (
        DELETE FROM cost_basis WHERE holding_id IN (SELECT id FROM h WHERE shares = 0) RETURNING id
      )
      SELECT (SELECT COUNT(*) FROM h)::int AS found, COALESCE((SELECT shares FROM h), 0)::int AS shares
    `);
  }

  if (queries.length > 0) {
    // 잠금 순서는 보유(holdings) → 원가(cost_basis)다(수량 수정: UPDATE holdings 다음 원가, 평단만: h FOR UPDATE 다음 원가).
    // 교착(40P01)이면 트랜잭션 전체가 되돌려지므로 다시 실행하고, 그래도 안 되면 409 로 다시 시도하라고 알린다.
    let results: Record<string, unknown>[][];
    try {
      results = (await withDeadlockRetry(() => sql.transaction(queries))) as Record<string, unknown>[][];
    } catch (err) {
      if (isDeadlock(err)) return deadlockResponse();
      throw err;
    }
    if (existsIndex >= 0) {
      const head = results[existsIndex]?.[0];
      if (avgOnly) {
        if (!head || Number(head.found) === 0) return NextResponse.json({ error: "현재 계좌에서 종목을 찾을 수 없습니다." }, { status: 404 });
      } else if (!head) {
        return NextResponse.json({ error: "현재 계좌에서 종목을 찾을 수 없습니다." }, { status: 404 });
      }
    }
  }
  const [row] = await sql`
    SELECT id, user_id, account_id, code, name, category, sub_category,
           current_price, shares,
           target_pct::float, expense_ratio::float,
           created_at::text, updated_at::text
    FROM holdings
    WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}
  `;
  if (!row) return NextResponse.json({ error: "현재 계좌에서 종목을 찾을 수 없습니다." }, { status: 404 });
  const [costBasis] = await sql`
    SELECT id, user_id, account_id, holding_id, total_cost, total_shares, updated_at::text
    FROM cost_basis
    WHERE holding_id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}
  `;
  return NextResponse.json({ ok: true, holding: row, costBasis: costBasis ?? null });
}

export async function DELETE(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  const { id } = await request.json();
  await sql`DELETE FROM holdings WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}`;
  return NextResponse.json({ ok: true });
}
