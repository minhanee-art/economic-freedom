// holdings CRUD API
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { sql } from "@/lib/db";
import { getRequestSession } from "@/lib/session";
import { selectRequestAccount } from "@/lib/account-selection";
import { inferHoldingClassification, normalizePortfolioCategory } from "@/lib/holding-classification";
import { dual, dualProduct } from "@/lib/dual-write";
import { deadlockResponse, isDeadlock, withDeadlockRetry } from "@/lib/db-retry";
import {
  currencyEchoMatches,
  foreignProduct,
  foreignValue,
  foreignWritesEnabled,
  FOREIGN_WRITES_DISABLED_MESSAGE,
  InputError,
  LEGACY_CLIENT_FOREIGN_MESSAGE,
  NO_TRADE_FX,
  costAtTradeFx,
  parseForeignPrice,
  parseForeignQuantityOrZero,
  parseTradeFx,
  PRICE_SCALE,
  readHoldingCurrency,
} from "@/lib/foreign-write";
import { findInstrument, TICKER_PATTERN } from "@/lib/instruments";
import { fetchNaverWorldQuotes } from "@/lib/naver-world-price";
import { isUuid } from "@/lib/record-validation";
import { parseDecimal, roundTo, toDecimalString, type DecimalInput } from "@/lib/money";
import { guardBaseScalePrices, readHoldingQuoteCodes } from "@/lib/foreign-price-guard";
import { loadValuation, resolveValueAfterFx, updateTotalValueAfter } from "@/lib/valuation-data";

const INT_MAX = 2_147_483_647;

export async function GET(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  // 컬럼을 나열한다(SELECT * 금지): 기존 필드는 예전 값 그대로(외화 보유의 옛 숫자 필드는 null) 두고,
  // 다중 통화 필드는 정리한 이름으로만 더한다(docs/multi-currency-api.md):
  //   currency, instrument_id, valuation(원본 통화 수량·단가·원가, 원화 평가액, 주가/환율/수수료·기타 손익, 환율 기준 시각)
  const [rows, valuation] = await Promise.all([
    sql`
      SELECT id, user_id, code, name, category, sub_category, current_price, shares, target_pct, expense_ratio,
             created_at, updated_at, account_id, currency_code AS currency, instrument_id
      FROM holdings WHERE user_id = ${session.userId} AND account_id = ${accountId} ORDER BY target_pct DESC
    `,
    loadValuation(session.userId, accountId),
  ]);
  const byId = new Map(valuation.holdings.map((h) => [String(h.holding.id), h.holding.valuation ?? null]));
  return NextResponse.json(rows.map((row) => ({ ...row, valuation: byId.get(String(row.id)) ?? null })));
}

export async function POST(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  const body = await request.json().catch(() => ({}));
  // 해외 종목(종목 마스터에 등록된 종목)으로 보유를 만든다 — 통화·티커는 마스터에서 온다(아래 postInstrumentHolding).
  if (body?.instrument_id !== undefined && body?.instrument_id !== null) {
    return postInstrumentHolding(session.userId, accountId, body as Record<string, unknown>);
  }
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
    // 매수 후 평가액은 계좌의 외화 보유까지 현재 환율로 환산해 더한다(환율은 트랜잭션 전에 받는다 — valuation-data.ts).
    const valueAfterFx = await resolveValueAfterFx(session.userId, accountId);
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
    queries.push(updateTotalValueAfter(purchaseRecordId, session.userId, accountId, valueAfterFx));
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
  const rawBody = await request.json().catch(() => ({}));
  const { id, current_price, target_pct, code, name, shares, avg_price, category, sub_category } = rawBody;
  if (!id) return NextResponse.json({ error: "id 필요" }, { status: 400 });
  // 표준 형식(하이픈 있는 8-4-4-4-12)이 아닌 id 는 거절한다. PostgreSQL 은 하이픈 없는 UUID·중괄호 UUID 도 같은 값으로
  // 받으므로, 여기서 거르지 않으면 아래 외화 보유 확인(isUuid)을 건너뛰고 UPDATE 만 실행되는 우회가 생긴다.
  if (!isUuid(id)) return NextResponse.json({ error: "id 형식이 올바르지 않습니다." }, { status: 400 });

  // 외화 보유 보호: 금액·수량·코드를 바꾸는 요청이면 보유 통화를 먼저 읽는다. 외화 보유의 옛 방식 숫자 필드
  // (current_price·shares·avg_price — 원화 정수로 해석되던 값)와 코드 변경은 거절한다. 외화 보유의 수량·평단은
  // 새 필드(shares_dec·avg_price_dec, Decimal 문자열)와 보유 통화(currency_code)로만 바꾼다. 현재가는 서버가
  // 시세 출처에서 받아 저장한다(POST /api/holdings/foreign-prices).
  const body = (rawBody ?? {}) as Record<string, unknown>;
  let foreign: ReturnType<typeof readHoldingCurrency> | null = null;
  const touchesValues = [current_price, shares, avg_price, code, body.shares_dec, body.avg_price_dec].some((v) => v !== undefined);
  if (touchesValues) {
    const [current] = await sql`
      SELECT h.currency_code, (h.currency_code = mc_legacy_currency_code()) AS legacy, cur.minor_unit
      FROM holdings h JOIN currencies cur ON cur.code = h.currency_code
      WHERE h.id = ${id} AND h.user_id = ${session.userId} AND h.account_id = ${accountId}
    `;
    const currency = readHoldingCurrency(current);
    if (currency.foreign) {
      if ([current_price, shares, avg_price, code].some((v) => v !== undefined)) {
        return NextResponse.json({ error: LEGACY_CLIENT_FOREIGN_MESSAGE, code: "foreign_holding_legacy_field" }, { status: 409 });
      }
      foreign = currency;
    }
  }

  // 요청에 들어 있는 필드만 바꾼다 (읽은 값을 되쓰지 않는다). 검증을 모두 끝낸 뒤 한 트랜잭션으로 실행해,
  // 중간에 400이 나도 일부만 반영되지 않는다.
  const queries: ReturnType<typeof sql>[] = [];
  if (current_price !== undefined) {
    const p = Number(current_price);
    if (!Number.isFinite(p) || p < 0) return NextResponse.json({ error: "current_price는 0 이상이어야 합니다." }, { status: 400 });
    const price = dual(p);
    // 이중 보호: 위 확인과 별개로, 원화(기준 통화) 보유만 이 옛 방식 현재가로 바꾼다(외화 보유는 서버 시세 저장으로만).
    queries.push(sql`UPDATE holdings SET current_price = ${price.legacy}, current_price_dec = ${price.dec} WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId} AND currency_code = mc_legacy_currency_code()`);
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
    queries.push(sql`UPDATE holdings SET code = ${nextCode} WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId} AND currency_code = mc_legacy_currency_code()`);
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
  if (foreign && (body.shares_dec !== undefined || body.avg_price_dec !== undefined)) {
    const planned = await planForeignSharesEdit(session.userId, accountId, String(id), foreign, body);
    if (!planned.ok) return planned.response;
    existsIndex = queries.length;
    avgOnly = planned.avgOnly;
    queries.push(...planned.queries);
  } else if (shares !== undefined) {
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
        // 외화 평단만 수정: 수량이 있는데 평단 0 이면 아무것도 쓰지 않았다(planForeignSharesEdit)
        if (head.bad === true) return NextResponse.json({ error: "보유수량이 있으면 평균단가는 0보다 커야 합니다." }, { status: 400 });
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
  if (foreign) {
    return NextResponse.json({ ok: true, holding: row, costBasis: costBasis ?? null, foreign: await foreignSnapshot(session.userId, accountId, String(id)) });
  }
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

// ── 해외 종목(외화) 보유 ──────────────────────────────────────────────

type Body = Record<string, unknown>;

/** 외화 보유의 원본 통화 값(새 컬럼). 응답의 foreign 필드 — 옛 숫자 필드(원화 정수)는 외화 보유에서 null 이다. */
async function foreignSnapshot(userId: string, accountId: string, holdingId: string) {
  const [row] = await sql`
    SELECT h.instrument_id, h.currency_code, h.shares_dec::text AS shares, h.current_price_dec::text AS current_price,
           cb.total_cost_dec::text AS total_cost, cb.total_shares_dec::text AS total_shares,
           cb.total_settled_krw::text AS total_settled_krw,
           cb.total_cost_at_trade_fx_krw::text AS total_cost_at_trade_fx_krw
    FROM holdings h
    LEFT JOIN cost_basis cb ON cb.holding_id = h.id AND cb.user_id = h.user_id
    WHERE h.id = ${holdingId} AND h.user_id = ${userId} AND h.account_id = ${accountId}
  `;
  return row ?? null;
}

/**
 * POST /api/holdings { instrument_id, ... } — 종목 마스터의 해외 종목으로 보유를 만든다.
 *   - code(표시 티커)·통화는 종목 마스터에서 온다. 요청의 code·current_price 는 받지 않는다(현재가는 서버가 시세 출처에서
 *     받아 원본 통화로 저장하고, 받지 못하면 0 = 모름).
 *   - shares(소수 8자리)·avg_price(소수 6자리)는 원본 통화 Decimal 문자열(또는 숫자). 수량이 있으면 오늘 날짜 매수 기록을
 *     만들고, fx_rate·settled_krw·fee·fx_source(선택)를 그 매수 항목에 남긴다. 결제액이 없으면 원가의 결제액 합도 NULL.
 *   - 옛 INTEGER 컬럼은 모두 NULL(외화 행은 옛 컬럼으로 표현할 수 없다 — src/lib/foreign-write.ts).
 */
async function postInstrumentHolding(userId: string, accountId: string, body: Body) {
  if (!(await foreignWritesEnabled())) {
    return NextResponse.json({ error: FOREIGN_WRITES_DISABLED_MESSAGE }, { status: 409 });
  }
  const instrumentId = typeof body.instrument_id === "string" ? body.instrument_id.toLowerCase() : "";
  if (!isUuid(instrumentId)) return NextResponse.json({ error: "종목을 찾을 수 없습니다." }, { status: 404 });
  const instrument = await findInstrument(instrumentId);
  if (!instrument) return NextResponse.json({ error: "종목을 찾을 수 없습니다." }, { status: 404 });
  if (instrument.legacy !== false) {
    return NextResponse.json({ error: "국내 종목은 instrument_id 없이 추가합니다." }, { status: 400 });
  }
  if (body.current_price !== undefined) {
    return NextResponse.json({ error: "해외 종목의 현재가는 서버가 시세 출처에서 받습니다. current_price 를 보내지 마세요." }, { status: 400 });
  }
  if (body.code !== undefined && String(body.code).trim() !== instrument.ticker) {
    return NextResponse.json({ error: "종목코드는 종목 마스터의 티커와 같아야 합니다." }, { status: 400 });
  }
  const code = instrument.ticker;
  if (!TICKER_PATTERN.test(code)) return NextResponse.json({ error: "종목 티커 형식이 아닙니다." }, { status: 400 });
  const name = String(body.name ?? instrument.name).trim();
  if (!name || name.length > 100) return NextResponse.json({ error: "종목명은 1~100자로 입력해주세요." }, { status: 400 });
  const kindHint = instrument.asset_type === "stock" ? { kind: "stock" as const } : {};
  const inferred = inferHoldingClassification(name, String(body.sub_category ?? body.category ?? ""), kindHint);
  const category = body.category !== undefined ? normalizePortfolioCategory(String(body.category).trim()) : inferred.category;
  const subCategory = String(body.sub_category ?? inferred.subCategory).trim() || inferred.subCategory;
  const targetPct = Number(body.target_pct ?? 0);
  if (!Number.isFinite(targetPct) || targetPct < 0 || targetPct > 100) return NextResponse.json({ error: "목표 비중은 0~100이어야 합니다." }, { status: 400 });

  const minorUnit = Number(instrument.minor_unit);
  let qty;
  let avg;
  let fx = NO_TRADE_FX;
  try {
    qty = parseForeignQuantityOrZero(body.shares ?? 0);
    avg = parseForeignPrice(body.avg_price ?? 0, "평균단가", true);
    if (qty.greaterThan(0) && !avg.greaterThan(0)) throw new InputError("보유수량을 입력할 때는 평균단가가 0보다 커야 합니다.");
    if (qty.greaterThan(0)) {
      fx = parseTradeFx({ fxRate: body.fx_rate, settledKrw: body.settled_krw, fee: body.fee, fxSource: body.fx_source }, minorUnit);
    }
  } catch (error) {
    if (error instanceof InputError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }

  // 현재가: 서버가 시세 출처에서 받는다. 통화가 종목 통화와 다르거나 받지 못하면 0(모름)으로 둔다.
  let priceDec = "0";
  const { quotes } = await fetchNaverWorldQuotes([instrument.quote_code]);
  const quote = quotes[instrument.quote_code];
  if (quote && quote.currency === instrument.currency_code) priceDec = toDecimalString(roundTo(quote.price, PRICE_SCALE));
  // 평균단가(매수 단가)가 원화로 환산한 값이면 거절한다 — 방금 받은 시세를 그대로 기준으로 쓴다(src/lib/foreign-price-guard.ts)
  if (avg.greaterThan(0)) {
    const guard = await guardBaseScalePrices(
      "POST /api/holdings",
      [{ label: `${instrument.ticker} 평균단가`, price: avg, currency: instrument.currency_code, quoteCode: instrument.quote_code }],
      { quotes: async () => quotes }
    );
    if (!guard.ok) return NextResponse.json({ error: guard.error, code: guard.code }, { status: 400 });
  }

  const holdingId = randomUUID();
  const currencyCode = instrument.currency_code;
  const qtyV = foreignValue(qty);
  const avgV = foreignValue(avg);
  const totalCost = foreignProduct(qty, avg, minorUnit);
  const queries: ReturnType<typeof sql>[] = [
    sql`
      INSERT INTO holdings (id, user_id, account_id, code, name, category, sub_category, current_price, shares, target_pct,
                            current_price_dec, shares_dec, instrument_id, currency_code)
      VALUES (${holdingId}, ${userId}, ${accountId}, ${code}, ${name}, ${category}, ${subCategory}, NULL, NULL, ${targetPct},
              ${priceDec}, ${qtyV.dec}, ${instrumentId}, ${currencyCode})
    `,
  ];
  if (qty.greaterThan(0)) {
    const recordId = randomUUID();
    const valueAfterFx = await resolveValueAfterFx(userId, accountId, [currencyCode]);
    const today = new Date().toISOString().split("T")[0];
    queries.push(sql`
      INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares,
                              total_cost_dec, total_shares_dec, total_settled_krw, total_cost_at_trade_fx_krw, currency_code)
      VALUES (${userId}, ${accountId}, ${holdingId}, NULL, NULL, ${totalCost.dec}, ${qtyV.dec}, ${fx.settledKrw},
              ${costAtTradeFx(totalCost.dec, fx)}, ${currencyCode})
    `);
    queries.push(sql`
      INSERT INTO purchase_records (id, user_id, account_id, date, total_spent, total_value_after, total_spent_dec, currency_code)
      VALUES (${recordId}, ${userId}, ${accountId}, ${today}, NULL, 0, ${totalCost.dec}, ${currencyCode})
    `);
    queries.push(sql`
      INSERT INTO purchase_items (record_id, holding_id, code, name, quantity, price_at_purchase, cost,
                                  quantity_dec, price_dec, amount_dec, currency_code, fx_rate, settled_krw, fee, fx_source)
      VALUES (${recordId}, ${holdingId}, ${code}, ${name}, NULL, NULL, NULL,
              ${qtyV.dec}, ${avgV.dec}, ${totalCost.dec}, ${currencyCode}, ${fx.fxRate}, ${fx.settledKrw}, ${fx.fee}, ${fx.fxSource})
    `);
    // 매수 후 평가액: 이 외화 보유를 포함해 현재 환율로 환산한 합(환율이 없으면 빼고 fx_missing = true).
    queries.push(updateTotalValueAfter(recordId, userId, accountId, valueAfterFx));
  }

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
    WHERE id = ${holdingId} AND user_id = ${userId} AND account_id = ${accountId}
  `;
  const [costBasis] = await sql`
    SELECT id, user_id, account_id, holding_id, total_cost, total_shares, updated_at::text
    FROM cost_basis
    WHERE holding_id = ${holdingId} AND user_id = ${userId} AND account_id = ${accountId}
  `;
  return NextResponse.json(
    { ...row, holding: row, costBasis: costBasis ?? null, foreign: await foreignSnapshot(userId, accountId, holdingId) },
    { status: 201 }
  );
}

/** 외화 평균단가 직접 수정의 원화 크기 검사. 거절이면 { error, code }, 통과면 null. */
async function guardForeignAvgPrice(userId: string, accountId: string, id: string, currencyCode: string, avg: DecimalInput) {
  if (!parseDecimal(avg).greaterThan(0)) return null;
  const info = (await readHoldingQuoteCodes(userId, accountId, [id])).get(id);
  const guard = await guardBaseScalePrices("PATCH /api/holdings", [
    { label: `${info?.code ?? "종목"} 평균단가`, price: avg, currency: currencyCode, quoteCode: info?.quoteCode ?? null },
  ]);
  return guard.ok ? null : { error: guard.error, code: guard.code };
}

type ForeignEditPlan =
  | { ok: true; avgOnly: boolean; queries: ReturnType<typeof sql>[] }
  | { ok: false; response: NextResponse };

/**
 * 외화 보유의 수량·평단 직접 수정(PATCH shares_dec / avg_price_dec). 원화 보유의 shares / avg_price 와 같은 규칙이다.
 *   - 기능 플래그가 켜져 있고 보유 통화(currency_code)를 함께 보낼 때만 받는다(구버전 앱 보호).
 *   - shares_dec 를 주면 수량을 그 값으로 맞추고 원가 = 수량 × avg_price_dec(통화 자릿수 반올림). 0 이면 원가 행을 지운다.
 *   - avg_price_dec 만 주면 잠근 최신 수량으로 원가만 다시 계산한다(동시 매도를 되돌리지 않게).
 *   - 사용자가 직접 맞춘 원가라 실제 원화 결제액 합·거래 당시 환율 원가는 모른다 → total_settled_krw·total_cost_at_trade_fx_krw NULL.
 *     옛 컬럼은 NULL.
 * 첫 문장의 결과가 종목 존재 여부를 알려 준다(수량 수정: RETURNING id, 평단만: found).
 */
async function planForeignSharesEdit(
  userId: string,
  accountId: string,
  id: string,
  currency: ReturnType<typeof readHoldingCurrency>,
  body: Body
): Promise<ForeignEditPlan> {
  const fail = (status: number, error: string, code?: string) =>
    ({ ok: false, response: NextResponse.json(code ? { error, code } : { error }, { status }) }) as const;
  if (!(await foreignWritesEnabled())) return fail(409, FOREIGN_WRITES_DISABLED_MESSAGE);
  if (!currencyEchoMatches(body.currency_code, currency)) {
    return fail(409, LEGACY_CLIENT_FOREIGN_MESSAGE, "currency_required");
  }
  const currencyCode = currency.code!;
  try {
    if (body.shares_dec !== undefined) {
      const qty = parseForeignQuantityOrZero(body.shares_dec);
      const avg = parseForeignPrice(body.avg_price_dec ?? 0, "평균단가", true);
      if (qty.greaterThan(0) && !avg.greaterThan(0)) return fail(400, "보유수량이 있으면 평균단가는 0보다 커야 합니다.");
      const guarded = await guardForeignAvgPrice(userId, accountId, id, currencyCode, avg);
      if (guarded) return fail(400, guarded.error, guarded.code);
      const qtyV = foreignValue(qty);
      const totalCost = foreignProduct(qty, avg, currency.minorUnit);
      const queries: ReturnType<typeof sql>[] = [
        sql`UPDATE holdings SET shares_dec = ${qtyV.dec}::numeric WHERE id = ${id} AND user_id = ${userId} AND account_id = ${accountId} RETURNING id`,
      ];
      if (qty.greaterThan(0)) {
        queries.push(sql`
          INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares,
                                  total_cost_dec, total_shares_dec, total_settled_krw, currency_code)
          SELECT ${userId}, ${accountId}, h.id, NULL, NULL, ${totalCost.dec}::numeric, ${qtyV.dec}::numeric, NULL, h.currency_code
          FROM holdings h WHERE h.id = ${id} AND h.user_id = ${userId} AND h.account_id = ${accountId} AND h.currency_code = ${currencyCode}
          ON CONFLICT (user_id, holding_id)
          DO UPDATE SET total_cost = NULL, total_shares = NULL,
                        total_cost_dec = EXCLUDED.total_cost_dec, total_shares_dec = EXCLUDED.total_shares_dec,
                        total_settled_krw = NULL, total_cost_at_trade_fx_krw = NULL, account_id = EXCLUDED.account_id
        `);
      } else {
        queries.push(sql`DELETE FROM cost_basis WHERE holding_id = ${id} AND user_id = ${userId} AND account_id = ${accountId}`);
      }
      return { ok: true, avgOnly: false, queries };
    }
    const avg = parseForeignPrice(body.avg_price_dec, "평균단가", true);
    const guarded = await guardForeignAvgPrice(userId, accountId, id, currencyCode, avg);
    if (guarded) return fail(400, guarded.error, guarded.code);
    const avgDec = toDecimalString(avg);
    return {
      ok: true,
      avgOnly: true,
      queries: [
        sql`
          WITH h AS (
            SELECT holdings.id, holdings.shares_dec, holdings.currency_code,
                   ROUND(holdings.shares_dec * ${avgDec}::numeric, cur.minor_unit) AS cost
            FROM holdings JOIN currencies cur ON cur.code = holdings.currency_code
            WHERE holdings.id = ${id} AND holdings.user_id = ${userId} AND holdings.account_id = ${accountId}
            FOR UPDATE OF holdings
          ),
          bad AS (SELECT EXISTS (SELECT 1 FROM h WHERE h.shares_dec > 0 AND ${avgDec}::numeric <= 0) AS bad),
          costed AS (
            INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares,
                                    total_cost_dec, total_shares_dec, total_settled_krw, currency_code)
            SELECT ${userId}, ${accountId}, h.id, NULL, NULL, h.cost, h.shares_dec, NULL, h.currency_code
            FROM h, bad WHERE NOT bad.bad AND h.shares_dec > 0
            ON CONFLICT (user_id, holding_id)
            DO UPDATE SET total_cost = NULL, total_shares = NULL,
                          total_cost_dec = EXCLUDED.total_cost_dec, total_shares_dec = EXCLUDED.total_shares_dec,
                          total_settled_krw = NULL, total_cost_at_trade_fx_krw = NULL, account_id = EXCLUDED.account_id
            RETURNING id
          ),
          cleared AS (
            DELETE FROM cost_basis WHERE holding_id IN (SELECT id FROM h WHERE shares_dec = 0) RETURNING id
          )
          SELECT (SELECT COUNT(*) FROM h)::int AS found, (SELECT bad FROM bad) AS bad
        `,
      ],
    };
  } catch (error) {
    if (error instanceof InputError) return fail(400, error.message);
    throw error;
  }
}
