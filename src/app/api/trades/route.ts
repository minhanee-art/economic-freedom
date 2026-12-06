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
import {
  currencyEchoMatches,
  foreignProduct,
  foreignValue,
  foreignWritesEnabled,
  FOREIGN_WRITES_DISABLED_MESSAGE,
  InputError,
  LEGACY_CLIENT_FOREIGN_MESSAGE,
  parseForeignPrice,
  parseForeignQuantity,
  costAtTradeFx,
  parseTradeFx,
  readHoldingCurrency,
  type HoldingCurrency,
  type TradeFx,
  type WriteValue,
} from "@/lib/foreign-write";
import { resolveValueAfterFx, updateTotalValueAfter } from "@/lib/valuation-data";
import { guardBaseScalePrices, readHoldingQuoteCodes } from "@/lib/foreign-price-guard";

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
    currency?: unknown;
    fxRate?: unknown;
    settledKrw?: unknown;
    fee?: unknown;
    fxSource?: unknown;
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

  // 해외 종목(외화 보유)은 외화 규칙으로 처리한다(foreignTrade). 새 앱은 외화 보유에 보유 통화(currency)를 함께 보낸다.
  // currency 가 없는 요청(구버전 앱·원화 보유)은 아래 예전 검증을 그대로 거친 뒤, 쓰기 전에 외화 보유인지 확인해 거절한다.
  const lookupCurrency = async () =>
    readHoldingCurrency(
      (
        await sql`
          SELECT h.currency_code, (h.currency_code = mc_legacy_currency_code()) AS legacy, cur.minor_unit
          FROM holdings h JOIN currencies cur ON cur.code = h.currency_code
          WHERE h.id = ${holdingId} AND h.user_id = ${session.userId} AND h.account_id = ${accountId}
        `.catch(() => [])
      )[0]
    );
  if (body?.currency !== undefined) {
    const holdingCurrency = await lookupCurrency();
    if (holdingCurrency.foreign) {
      return foreignTrade({ userId: session.userId, accountId, holdingId, action, body: body ?? {}, currency: holdingCurrency });
    }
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

  // 외화 보유에는 옛 방식(원화 정수로 해석되던 수량·가격)으로 쓰지 않는다
  if (body?.currency === undefined && (await lookupCurrency()).foreign) {
    return NextResponse.json({ error: LEGACY_CLIENT_FOREIGN_MESSAGE, code: "foreign_holding_legacy_field" }, { status: 409 });
  }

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
    // 매수 후 평가액은 계좌의 외화 보유까지 현재 환율로 환산해 더한다(환율은 트랜잭션 전에 받는다 — valuation-data.ts).
    const valueAfterFx = await resolveValueAfterFx(session.userId, accountId);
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
      queries.push(updateTotalValueAfter(recordId, session.userId, accountId, valueAfterFx));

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

// ── 해외 종목(외화) 즉시 매수·매도 ─────────────────────────────────────
//
// 요청: { holdingId, action, quantity, price, date?, currency, fxRate?, settledKrw?, fee?, fxSource? }
//   - currency: 보유 통화(구버전 앱 보호 — 보내지 않으면 409).
//   - quantity 소수 8자리(0보다 큼), price 소수 6자리(0보다 큼). 체결금액 = 수량 × 단가를 통화 자릿수로 반올림.
//   - fxRate·settledKrw(매수: 실제 원화 결제액, 매도: 실제 원화 수령액)·fee·fxSource 는 선택. 모르면 NULL.
//   - 옛 INTEGER 컬럼은 NULL. 원가 규칙은 원화와 같다: 매수는 더하고(결제액을 모르는 매수가 섞이면 결제액 합 NULL),
//     매도는 평균원가 비율로 원본통화 원가·결제액 합을 줄이고 줄인 값을 removed_cost_dec·removed_cost_krw 에 남긴다
//     (결제액 합이 NULL 이면 NULL 유지).
type ForeignTradeInput = {
  userId: string;
  accountId: string;
  holdingId: string;
  action: TradeAction;
  body: Record<string, unknown>;
  currency: HoldingCurrency;
};

async function foreignTrade(input: ForeignTradeInput) {
  const { userId, accountId, holdingId, action, body, currency } = input;
  if (!(await foreignWritesEnabled())) {
    return NextResponse.json({ error: FOREIGN_WRITES_DISABLED_MESSAGE }, { status: 409 });
  }
  if (!currencyEchoMatches(body.currency, currency)) {
    return NextResponse.json({ error: LEGACY_CLIENT_FOREIGN_MESSAGE, code: "currency_required" }, { status: 409 });
  }
  let quantity: WriteValue;
  let price: WriteValue;
  let amount: WriteValue;
  let fx: TradeFx;
  try {
    const q = parseForeignQuantity(body.quantity);
    const p = parseForeignPrice(body.price, "가격");
    quantity = foreignValue(q);
    price = foreignValue(p);
    amount = foreignProduct(q, p, currency.minorUnit);
    fx = parseTradeFx(body, currency.minorUnit);
  } catch (error) {
    if (error instanceof InputError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
  const dateCheck = checkRecordDate(body.date === undefined || body.date === "" ? todayKstDateKey() : body.date);
  if (!dateCheck.ok) return NextResponse.json({ error: dateCheck.error }, { status: 400 });
  const date = dateCheck.date;
  const currencyCode = currency.code!;
  // 매수·매도 체결가는 원가·매매 기록에 쓰이고, 현재가(current_price_dec)가 0(모름)이면 그 값으로도 채운다 — 원화로 환산한 단가는 거절한다(src/lib/foreign-price-guard.ts)
  const quoteInfo = (await readHoldingQuoteCodes(userId, accountId, [holdingId])).get(holdingId);
  const guard = await guardBaseScalePrices("POST /api/trades", [
    { label: `${quoteInfo?.code ?? "종목"} 가격`, price: price.dec, currency: currencyCode, quoteCode: quoteInfo?.quoteCode ?? null },
  ]);
  if (!guard.ok) return NextResponse.json({ error: guard.error, code: guard.code }, { status: 400 });

  if (action === "sell") {
    const sold = await sellForeignAtomically({ userId, accountId, holdingId, quantity, price, amount, date, fx, currencyCode });
    if (!sold.ok) return sold.response;
  } else {
    const [holding] = await sql`
      SELECT id, code, name FROM holdings
      WHERE id = ${holdingId} AND user_id = ${userId} AND account_id = ${accountId} AND currency_code = ${currencyCode}
    `.catch(() => []);
    if (!holding) return NextResponse.json({ error: "현재 계좌에서 종목을 찾을 수 없습니다." }, { status: 404 });
    const recordId = randomUUID();
    const valueAfterFx = await resolveValueAfterFx(userId, accountId, [currencyCode]);
    const buildQueries = () => [
      sql`
        INSERT INTO purchase_records (id, user_id, account_id, date, total_spent, total_value_after, total_spent_dec, currency_code)
        VALUES (${recordId}, ${userId}, ${accountId}, ${date}, NULL, 0, ${amount.dec}, ${currencyCode})
      `,
      sql`
        INSERT INTO purchase_items (record_id, holding_id, code, name, quantity, price_at_purchase, cost,
                                    quantity_dec, price_dec, amount_dec, currency_code, fx_rate, settled_krw, fee, fx_source)
        VALUES (${recordId}, ${holdingId}, ${holding.code}, ${holding.name}, NULL, NULL, NULL,
                ${quantity.dec}, ${price.dec}, ${amount.dec}, ${currencyCode}, ${fx.fxRate}, ${fx.settledKrw}, ${fx.fee}, ${fx.fxSource})
      `,
      sql`
        UPDATE holdings
        SET shares_dec = shares_dec + ${quantity.dec}::numeric,
            -- 외화 현재가는 시세 출처가 채우는 값이다 — 모름(0 — 보유 추가 때 시세를 못 받음, NOT NULL 컬럼이라 NULL 대신 0)일 때만 체결가로 채운다
            current_price_dec = CASE WHEN current_price_dec > 0 THEN current_price_dec ELSE ${price.dec}::numeric END
        WHERE id = ${holdingId} AND user_id = ${userId} AND account_id = ${accountId}
      `,
      sql`
        INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares,
                                total_cost_dec, total_shares_dec, total_settled_krw, total_cost_at_trade_fx_krw, currency_code)
        VALUES (${userId}, ${accountId}, ${holdingId}, NULL, NULL, ${amount.dec}, ${quantity.dec}, ${fx.settledKrw},
                ${costAtTradeFx(amount.dec, fx)}, ${currencyCode})
        ON CONFLICT (user_id, holding_id)
        DO UPDATE SET total_cost_dec = cost_basis.total_cost_dec + EXCLUDED.total_cost_dec,
                      total_shares_dec = cost_basis.total_shares_dec + EXCLUDED.total_shares_dec,
                      total_settled_krw = CASE WHEN cost_basis.total_shares_dec = 0 THEN EXCLUDED.total_settled_krw
                                               ELSE cost_basis.total_settled_krw + EXCLUDED.total_settled_krw END,
                      total_cost_at_trade_fx_krw = CASE WHEN cost_basis.total_shares_dec = 0 THEN EXCLUDED.total_cost_at_trade_fx_krw
                                               ELSE cost_basis.total_cost_at_trade_fx_krw + EXCLUDED.total_cost_at_trade_fx_krw END,
                      account_id = EXCLUDED.account_id
      `,
      updateTotalValueAfter(recordId, userId, accountId, valueAfterFx),
    ];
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
    WHERE id = ${holdingId} AND user_id = ${userId} AND account_id = ${accountId}
  `;
  const [updatedCostBasis] = await sql`
    SELECT id, user_id, account_id, holding_id, total_cost, total_shares, updated_at::text
    FROM cost_basis
    WHERE holding_id = ${holdingId} AND user_id = ${userId} AND account_id = ${accountId}
  `;
  const [foreign] = await sql`
    SELECT h.currency_code, h.shares_dec::text AS shares, h.current_price_dec::text AS current_price,
           cb.total_cost_dec::text AS total_cost, cb.total_shares_dec::text AS total_shares,
           cb.total_settled_krw::text AS total_settled_krw,
           cb.total_cost_at_trade_fx_krw::text AS total_cost_at_trade_fx_krw
    FROM holdings h LEFT JOIN cost_basis cb ON cb.holding_id = h.id AND cb.user_id = h.user_id
    WHERE h.id = ${holdingId} AND h.user_id = ${userId} AND h.account_id = ${accountId}
  `;
  return NextResponse.json({ ok: true, action, holding: updatedHolding, costBasis: updatedCostBasis ?? null, foreign: foreign ?? null });
}

/** sellAtomically 와 같은 구조(보유 → 원가 잠금, 잠근 최신 수량으로 검사)이되 새 컬럼만 보고 쓴다. */
async function sellForeignAtomically(input: {
  userId: string;
  accountId: string;
  holdingId: string;
  quantity: WriteValue;
  price: WriteValue;
  amount: WriteValue;
  date: string;
  fx: TradeFx;
  currencyCode: string;
}): Promise<SellResult> {
  const { userId, accountId, holdingId, quantity, price, amount, date, fx, currencyCode } = input;
  let result: Record<string, unknown> | undefined;
  try {
    [result] = await withDeadlockRetry(() => sql`
      WITH held AS (
        SELECT id, code, name, shares_dec
        FROM holdings
        WHERE id = ${holdingId} AND user_id = ${userId} AND account_id = ${accountId} AND currency_code = ${currencyCode}
        FOR UPDATE
      ),
      ok AS (
        SELECT EXISTS (SELECT 1 FROM held WHERE held.shares_dec >= ${quantity.dec}::numeric) AS ok
      ),
      cb AS (
        SELECT cost_basis.id, cost_basis.total_cost_dec AS c, cost_basis.total_shares_dec AS s,
               cost_basis.total_settled_krw AS k, cost_basis.total_cost_at_trade_fx_krw AS cb_fx, cur.minor_unit
        FROM cost_basis JOIN currencies cur ON cur.code = cost_basis.currency_code
        WHERE cost_basis.holding_id IN (SELECT id FROM held) AND cost_basis.user_id = ${userId}
          AND cost_basis.total_shares_dec > 0
        FOR UPDATE OF cost_basis
      ),
      plan AS (
        SELECT cb.id, cb.c, cb.k, cb.cb_fx,
               CASE WHEN cb.s <= ${quantity.dec}::numeric THEN 0
                    ELSE GREATEST(0, ROUND(cb.c - cb.c * ${quantity.dec}::numeric / cb.s, cb.minor_unit)) END AS new_cost,
               GREATEST(0, cb.s - ${quantity.dec}::numeric) AS new_shares,
               CASE WHEN cb.k IS NULL THEN NULL
                    WHEN cb.s <= ${quantity.dec}::numeric THEN 0
                    ELSE GREATEST(0, ROUND(cb.k - cb.k * ${quantity.dec}::numeric / cb.s, 0)) END AS new_krw,
               -- 거래 당시 환율 원가 합도 결제액 합과 같은 비율·규칙으로 줄인다(NULL 이면 NULL 유지)
               CASE WHEN cb.cb_fx IS NULL THEN NULL
                    WHEN cb.s <= ${quantity.dec}::numeric THEN 0
                    ELSE GREATEST(0, ROUND(cb.cb_fx - cb.cb_fx * ${quantity.dec}::numeric / cb.s, 0)) END AS new_cb_fx
        FROM cb
      ),
      ins AS (
        INSERT INTO sell_items (user_id, account_id, holding_id, code, name, quantity, price, date,
                                quantity_dec, price_dec, amount_dec, settled_krw, removed_cost_dec, removed_cost_krw,
                                removed_cost_at_trade_fx_krw, currency_code, fx_rate, fee, fx_source)
        SELECT ${userId}, ${accountId}, held.id, held.code, held.name, NULL, NULL, ${date}::date,
               ${quantity.dec}::numeric, ${price.dec}::numeric, ${amount.dec}::numeric, ${fx.settledKrw}::numeric,
               (SELECT p.c - p.new_cost FROM plan p), (SELECT p.k - p.new_krw FROM plan p),
               (SELECT p.cb_fx - p.new_cb_fx FROM plan p),
               ${currencyCode}, ${fx.fxRate}::numeric, ${fx.fee}::numeric, ${fx.fxSource}
        FROM held, ok
        WHERE ok.ok
        RETURNING id
      ),
      upd_h AS (
        UPDATE holdings h
        SET shares_dec = h.shares_dec - ${quantity.dec}::numeric,
            -- 외화 현재가는 시세 출처가 채우는 값이다 — 모름(0 — 보유 추가 때 시세를 못 받음, NOT NULL 컬럼이라 NULL 대신 0)일 때만 체결가로 채운다
            current_price_dec = CASE WHEN h.current_price_dec > 0 THEN h.current_price_dec ELSE ${price.dec}::numeric END,
            updated_at = NOW()
        FROM ok
        WHERE ok.ok AND h.id = ${holdingId} AND h.user_id = ${userId} AND h.account_id = ${accountId}
        RETURNING h.id
      ),
      upd_cb AS (
        UPDATE cost_basis
        SET total_cost_dec = p.new_cost, total_shares_dec = p.new_shares, total_settled_krw = p.new_krw,
            total_cost_at_trade_fx_krw = p.new_cb_fx,
            updated_at = NOW()
        FROM plan p, ok
        WHERE ok.ok AND cost_basis.id = p.id
        RETURNING cost_basis.holding_id
      )
      SELECT
        (SELECT COUNT(*) FROM held)::int AS found,
        (SELECT shares_dec::text FROM held) AS shares,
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
        // 외화 보유 수량은 Decimal 문자열이다(소수 수량)
        { error: "보유 수량보다 많이 매도할 수 없습니다.", shares: result.shares ?? "0" },
        { status: 409 }
      ),
    };
  }
  return { ok: true };
}
