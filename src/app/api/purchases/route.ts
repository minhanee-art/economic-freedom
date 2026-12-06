// 매수 기록 API — 페이지네이션 + 매수 실행
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { sql } from "@/lib/db";
import { getRequestSession } from "@/lib/session";
import { selectRequestAccount } from "@/lib/account-selection";
import { checkRecordDate, INT_MAX, isUuid, MAX_PURCHASE_ITEMS, toPositiveInt } from "@/lib/record-validation";
import { dual, dualSum } from "@/lib/dual-write";
import { legacyInt, withLegacyPurchaseRecord } from "@/lib/legacy-contract";
import { deadlockResponse, isDeadlock, withDeadlockRetry } from "@/lib/db-retry";
import {
  currencyEchoMatches,
  foreignProduct,
  foreignValue,
  foreignWritesEnabled,
  FOREIGN_WRITES_DISABLED_MESSAGE,
  InputError,
  LEGACY_CLIENT_FOREIGN_MESSAGE,
  parseForeignAmount,
  parseForeignPrice,
  parseForeignQuantity,
  costAtTradeFx,
  parseTradeFx,
  readHoldingCurrency,
  type TradeFx,
  type WriteValue,
} from "@/lib/foreign-write";
import { sumDecimals, toDecimalString } from "@/lib/money";
import { resolveValueAfterFx, updateTotalValueAfter } from "@/lib/valuation-data";
import { guardBaseScalePrices, readHoldingQuoteCodes } from "@/lib/foreign-price-guard";

export async function GET(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  const { searchParams } = new URL(request.url);
  const offset = Number(searchParams.get("offset") ?? 0);
  const limit = Number(searchParams.get("limit") ?? 20);

  // 옛 숫자 필드(total_spent, purchase_items[].quantity·price_at_purchase·cost)는 옛 컬럼을 읽지 않고 *_dec 에서
  // legacyNumber 로 만든다(src/lib/legacy-contract.ts) — SQL 은 그 자리를 NULL 로 비워 두고 키 순서만 지킨다.
  const records = await sql`
    SELECT pr.id, pr.user_id, pr.account_id, NULL::int AS total_spent, pr.total_value_after,
           pr.fx_missing, pr.currency_code AS currency,
           trim_scale(pr.total_spent_dec)::text AS total_spent_dec,
           pr.date::text AS date, pr.created_at,
           json_agg(json_build_object(
             'id', pi.id, 'record_id', pi.record_id, 'holding_id', pi.holding_id, 'code', pi.code, 'name', pi.name,
             'quantity', NULL, 'price_at_purchase', NULL, 'cost', NULL,
             'currency', pi.currency_code,
             'quantity_dec', trim_scale(pi.quantity_dec)::text,
             'price_dec', trim_scale(pi.price_dec)::text,
             'amount_dec', trim_scale(pi.amount_dec)::text,
             'fx_rate', trim_scale(pi.fx_rate)::text, 'settled_krw', trim_scale(pi.settled_krw)::text, 'fee', trim_scale(pi.fee)::text, 'fx_source', pi.fx_source
           ) ORDER BY pi.id) FILTER (WHERE pi.id IS NOT NULL) AS purchase_items
    FROM purchase_records pr
    LEFT JOIN purchase_items pi ON pi.record_id = pr.id
    WHERE pr.user_id = ${session.userId} AND pr.account_id = ${accountId}
    GROUP BY pr.id
    ORDER BY pr.date DESC
    LIMIT ${limit} OFFSET ${offset}
  `;
  const [{ count }] = await sql`SELECT COUNT(*)::int AS count FROM purchase_records WHERE user_id = ${session.userId} AND account_id = ${accountId}`;
  return NextResponse.json({ records: records.map((record) => withLegacyPurchaseRecord(record)), count });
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

  // 해외 종목(외화 보유)이 들어 있으면 외화 규칙으로 처리한다(postForeignPurchase). 새 앱은 외화 보유 매수에 보유 통화
  // (currency)를 함께 보낸다. currency 가 없는 요청(구버전 앱·원화 종목)은 아래 예전 검증을 그대로 거치고, 쓰기 전에
  // 외화 보유가 섞였는지 확인해 거절한다.
  const rawHoldingIds = (rawItems as Record<string, unknown>[]).map((raw) =>
    typeof raw?.holdingId === "string" ? raw.holdingId.toLowerCase() : ""
  );
  if (body.currency !== undefined && rawHoldingIds.every((holdingId) => isUuid(holdingId))) {
    const uniqueIds = [...new Set(rawHoldingIds)];
    const currencies = await sql`
      SELECT h.id, h.currency_code, (h.currency_code = mc_legacy_currency_code()) AS legacy, cur.minor_unit
      FROM holdings h JOIN currencies cur ON cur.code = h.currency_code
      WHERE h.user_id = ${session.userId} AND h.account_id = ${accountId} AND h.id = ANY(${uniqueIds}::uuid[])
    `.catch(() => null);
    if (currencies?.some((row) => readHoldingCurrency(row).foreign)) {
      return postForeignPurchase({
        userId: session.userId,
        accountId,
        date,
        body: body as Record<string, unknown>,
        rawItems: rawItems as Record<string, unknown>[],
        currencies,
        uniqueIds,
      });
    }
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
  // 외화 보유에는 옛 방식(원화 정수로 해석되던 수량·단가·금액)으로 쓰지 않는다
  const foreignOwned = await sql`
    SELECT (currency_code = mc_legacy_currency_code()) AS legacy FROM holdings
    WHERE user_id = ${session.userId} AND account_id = ${accountId} AND id = ANY(${holdingIds}::uuid[])
  `.catch(() => []);
  if (foreignOwned.some((row) => row.legacy === false)) {
    return NextResponse.json({ error: LEGACY_CLIENT_FOREIGN_MESSAGE, code: "foreign_holding_legacy_field" }, { status: 409 });
  }

  const recordId = randomUUID();
  // 매수 후 평가액은 계좌의 외화 보유까지 현재 환율로 환산해 더한다(환율은 트랜잭션 전에 받는다 — valuation-data.ts).
  const valueAfterFx = await resolveValueAfterFx(session.userId, accountId);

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
    // 이미 현재가가 있으면 그대로 둔다(시세 갱신 값을 기록 단가로 덮지 않는다). 판단과 누적은 새 컬럼으로 하고,
    // 옛 컬럼에는 같은 식의 결과를 L(e)로 쓴다(src/lib/legacy-contract.ts — 옛 값은 읽지 않는다).
    for (const item of ordered) {
      const qty = dual(item.quantity);
      const price = dual(item.price);
      const nextShares = sql`shares_dec + ${qty.dec}::numeric`;
      const nextPrice = sql`CASE WHEN current_price_dec > 0 THEN current_price_dec ELSE ${price.dec}::numeric END`;
      queries.push(sql`
        UPDATE holdings
        SET shares = ${legacyInt(nextShares)},
            current_price = ${legacyInt(nextPrice)},
            shares_dec = ${nextShares},
            current_price_dec = ${nextPrice}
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
        DO UPDATE SET total_cost = ${legacyInt(sql`cost_basis.total_cost_dec + EXCLUDED.total_cost_dec`)},
                      total_shares = ${legacyInt(sql`cost_basis.total_shares_dec + EXCLUDED.total_shares_dec`)},
                      total_cost_dec = cost_basis.total_cost_dec + EXCLUDED.total_cost_dec,
                      total_shares_dec = cost_basis.total_shares_dec + EXCLUDED.total_shares_dec,
                      total_settled_krw = NULL,
                      account_id = EXCLUDED.account_id
      `);
    }
    queries.push(updateTotalValueAfter(recordId, session.userId, accountId, valueAfterFx));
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

// ── 해외 종목(외화) 매수 ──────────────────────────────────────────────
//
// 요청: { date, currency, items: [{ holdingId, quantity, price, cost?, fxRate?, settledKrw?, fee?, fxSource? }] }
//   - currency: 보유 통화(구버전 앱 보호 — 보내지 않으면 409). 한 기록 안의 종목은 모두 이 통화여야 한다(섞이면 400).
//   - quantity 소수 8자리, price 소수 6자리, cost(체결금액, 수수료 제외)는 통화 자릿수. cost 가 없으면 수량 × 단가를
//     통화 자릿수로 반올림한다. fxRate(거래 당시 환율)·settledKrw(실제 원화 결제액)·fee(수수료, 원본 통화)·fxSource 는 선택.
//   - 옛 INTEGER 컬럼은 NULL. 원가의 결제액 합(total_settled_krw)은 결제액을 모르는 항목이 하나라도 섞이면 NULL(모름)이다.
//     보유 수량이 0 이었던 원가 행(모두 판 뒤)은 이번 매수의 결제액으로 새로 시작한다.
// 문장 순서·잠금 순서는 원화 매수와 같다(기록·항목 → 보유 → 원가 → 매수 후 평가액).
type ForeignPurchaseInput = {
  userId: string;
  accountId: string;
  date: string;
  body: Record<string, unknown>;
  rawItems: Record<string, unknown>[];
  currencies: Record<string, unknown>[];
  uniqueIds: string[];
};

type ForeignItem = { holdingId: string; quantity: WriteValue; price: WriteValue; cost: WriteValue; fx: TradeFx };

async function postForeignPurchase(input: ForeignPurchaseInput) {
  const { userId, accountId, date, body, rawItems, currencies, uniqueIds } = input;
  if (!(await foreignWritesEnabled())) {
    return NextResponse.json({ error: FOREIGN_WRITES_DISABLED_MESSAGE }, { status: 409 });
  }
  if (currencies.length !== uniqueIds.length) {
    return NextResponse.json({ error: "유효하지 않거나 현재 계좌에 없는 종목이 포함됐습니다." }, { status: 400 });
  }
  const codes = new Set(currencies.map((row) => String(row.currency_code)));
  if (codes.size !== 1) {
    return NextResponse.json({ error: "한 매수 기록에는 같은 통화의 종목만 넣을 수 있습니다." }, { status: 400 });
  }
  const currency = readHoldingCurrency(currencies[0]);
  if (!currencyEchoMatches(body.currency, currency)) {
    return NextResponse.json({ error: LEGACY_CLIENT_FOREIGN_MESSAGE, code: "currency_required" }, { status: 409 });
  }

  const items: ForeignItem[] = [];
  try {
    for (const raw of rawItems) {
      const holdingId = String(raw.holdingId).toLowerCase();
      const quantity = parseForeignQuantity(raw.quantity);
      const price = parseForeignPrice(raw.price);
      const cost =
        raw.cost === undefined || raw.cost === null || raw.cost === ""
          ? foreignProduct(quantity, price, currency.minorUnit)
          : foreignValue(parseForeignAmount(raw.cost, currency.minorUnit, "금액", true));
      const fx = parseTradeFx(raw, currency.minorUnit);
      items.push({ holdingId, quantity: foreignValue(quantity), price: foreignValue(price), cost, fx });
    }
  } catch (error) {
    if (error instanceof InputError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
  const totalSpent = toDecimalString(sumDecimals(items.map((item) => item.cost.dec)));

  const owned = await sql`
    SELECT id, code, name FROM holdings
    WHERE user_id = ${userId} AND account_id = ${accountId} AND id = ANY(${uniqueIds}::uuid[]) AND currency_code = ${currency.code}
  `;
  if (owned.length !== uniqueIds.length) {
    return NextResponse.json({ error: "유효하지 않거나 현재 계좌에 없는 종목이 포함됐습니다." }, { status: 400 });
  }
  const holdingById = new Map(owned.map((h) => [String(h.id), { code: String(h.code), name: String(h.name) }]));
  // 원화로 환산한 단가(원본 통화 시세 × 환율 근처)는 거절한다(src/lib/foreign-price-guard.ts)
  const quoteCodes = await readHoldingQuoteCodes(userId, accountId, uniqueIds);
  const guard = await guardBaseScalePrices(
    "POST /api/purchases",
    items.map((item) => ({
      label: `${holdingById.get(item.holdingId)!.code} 단가`,
      price: item.price.dec,
      currency: currency.code!,
      quoteCode: quoteCodes.get(item.holdingId)?.quoteCode ?? null,
    }))
  );
  if (!guard.ok) return NextResponse.json({ error: guard.error, code: guard.code }, { status: 400 });
  const recordId = randomUUID();
  const valueAfterFx = await resolveValueAfterFx(userId, accountId, [currency.code]);
  const ordered = [...items].sort((a, b) => (a.holdingId < b.holdingId ? -1 : a.holdingId > b.holdingId ? 1 : 0));
  const buildQueries = () => {
    const queries: ReturnType<typeof sql>[] = [
      sql`
        INSERT INTO purchase_records (id, user_id, account_id, date, total_spent, total_value_after, total_spent_dec, currency_code)
        VALUES (${recordId}, ${userId}, ${accountId}, ${date}, NULL, 0, ${totalSpent}, ${currency.code})
      `,
    ];
    for (const item of items) {
      const holding = holdingById.get(item.holdingId)!;
      queries.push(sql`
        INSERT INTO purchase_items (record_id, holding_id, code, name, quantity, price_at_purchase, cost,
                                    quantity_dec, price_dec, amount_dec, currency_code, fx_rate, settled_krw, fee, fx_source)
        VALUES (${recordId}, ${item.holdingId}, ${holding.code}, ${holding.name}, NULL, NULL, NULL,
                ${item.quantity.dec}, ${item.price.dec}, ${item.cost.dec}, ${currency.code},
                ${item.fx.fxRate}, ${item.fx.settledKrw}, ${item.fx.fee}, ${item.fx.fxSource})
      `);
    }
    // 현재가를 모르는(0) 종목만 기록 단가로 채운다 — 원화 매수와 같은 규칙
    for (const item of ordered) {
      queries.push(sql`
        UPDATE holdings
        SET shares_dec = shares_dec + ${item.quantity.dec}::numeric,
            current_price_dec = CASE WHEN current_price_dec > 0 THEN current_price_dec ELSE ${item.price.dec}::numeric END
        WHERE id = ${item.holdingId} AND user_id = ${userId} AND account_id = ${accountId}
      `);
    }
    for (const item of ordered) {
      queries.push(sql`
        INSERT INTO cost_basis (user_id, account_id, holding_id, total_cost, total_shares,
                                total_cost_dec, total_shares_dec, total_settled_krw, total_cost_at_trade_fx_krw, currency_code)
        VALUES (${userId}, ${accountId}, ${item.holdingId}, NULL, NULL, ${item.cost.dec}, ${item.quantity.dec},
                ${item.fx.settledKrw}, ${costAtTradeFx(item.cost.dec, item.fx)}, ${currency.code})
        ON CONFLICT (user_id, holding_id)
        DO UPDATE SET total_cost_dec = cost_basis.total_cost_dec + EXCLUDED.total_cost_dec,
                      total_shares_dec = cost_basis.total_shares_dec + EXCLUDED.total_shares_dec,
                      total_settled_krw = CASE WHEN cost_basis.total_shares_dec = 0 THEN EXCLUDED.total_settled_krw
                                               ELSE cost_basis.total_settled_krw + EXCLUDED.total_settled_krw END,
                      total_cost_at_trade_fx_krw = CASE WHEN cost_basis.total_shares_dec = 0 THEN EXCLUDED.total_cost_at_trade_fx_krw
                                               ELSE cost_basis.total_cost_at_trade_fx_krw + EXCLUDED.total_cost_at_trade_fx_krw END,
                      account_id = EXCLUDED.account_id
      `);
    }
    queries.push(updateTotalValueAfter(recordId, userId, accountId, valueAfterFx));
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
