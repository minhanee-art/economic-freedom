// 외화 보유 현재가 갱신 — POST /api/holdings/foreign-prices
//
// 원화 보유는 지금처럼 클라이언트가 /api/prices 숫자를 받아 PATCH /api/holdings 로 저장한다. 외화(해외 종목) 보유는
// 그 경로를 쓰지 않는다(PATCH 의 current_price 는 외화 보유에서 409). 대신 이 API 가 서버에서 직접 시세 출처
// (src/lib/naver-world-price.ts — 네이버 polling, 키 = 종목 마스터의 quote_code)를 조회해 원본 통화 Decimal 그대로
// current_price_dec 에 저장한다. 시세 통화가 보유 통화와 다르면 저장하지 않는다. 옛 INTEGER current_price 는 건드리지 않는다
// (외화 행은 NULL).
// 범위: 선택한 계좌의 외화 보유 + 이 사용자의 자녀 계좌 외화 보유. 외화 보유가 없으면 아무 요청도 보내지 않는다.
import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { getRequestSession } from "@/lib/session";
import { selectRequestAccount } from "@/lib/account-selection";
import { fetchNaverWorldQuotes } from "@/lib/naver-world-price";
import { FOREIGN_WRITES_DISABLED_MESSAGE, foreignWritesEnabled, PRICE_SCALE } from "@/lib/foreign-write";
import { roundTo, toDecimalString } from "@/lib/money";

export async function POST(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  // 기능 플래그 OFF(또는 0003 미적용)면 시세를 받지도, 아무 행도 바꾸지도 않는다.
  if (!(await foreignWritesEnabled())) {
    return NextResponse.json({ error: FOREIGN_WRITES_DISABLED_MESSAGE, code: "foreign_writes_disabled" }, { status: 409 });
  }
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  const userId = session.userId;

  const targets = (await sql`
    SELECT 'holding' AS kind, h.id, i.quote_code, h.currency_code
    FROM holdings h JOIN instruments i ON i.id = h.instrument_id AND i.currency_code = h.currency_code
    WHERE h.user_id = ${userId} AND h.account_id = ${accountId} AND h.currency_code <> mc_legacy_currency_code()
    UNION ALL
    SELECT 'child' AS kind, ch.id, i.quote_code, ch.currency_code
    FROM child_holdings ch JOIN instruments i ON i.id = ch.instrument_id AND i.currency_code = ch.currency_code
    WHERE ch.user_id = ${userId} AND ch.currency_code <> mc_legacy_currency_code()
  `) as { kind: string; id: string; quote_code: string; currency_code: string }[];
  if (targets.length === 0) return NextResponse.json({ updated: { holdings: 0, childHoldings: 0 }, prices: {}, errors: {} });

  const { quotes, errors } = await fetchNaverWorldQuotes([...new Set(targets.map((t) => t.quote_code))]);
  const holdingIds: string[] = [];
  const holdingPrices: string[] = [];
  const childIds: string[] = [];
  const childPrices: string[] = [];
  const mismatched: Record<string, "currency_mismatch"> = {};
  for (const target of targets) {
    const quote = quotes[target.quote_code];
    if (!quote) continue;
    if (quote.currency !== target.currency_code) {
      mismatched[target.quote_code] = "currency_mismatch";
      continue;
    }
    const price = toDecimalString(roundTo(quote.price, PRICE_SCALE));
    if (target.kind === "holding") {
      holdingIds.push(target.id);
      holdingPrices.push(price);
    } else {
      childIds.push(target.id);
      childPrices.push(price);
    }
  }

  const [h, c] = (await sql.transaction([
    sql`
      UPDATE holdings h SET current_price_dec = v.price::numeric
      FROM unnest(${holdingIds}::uuid[], ${holdingPrices}::text[]) AS v(id, price)
      WHERE h.id = v.id AND h.user_id = ${userId} AND h.account_id = ${accountId} AND h.currency_code <> mc_legacy_currency_code()
      RETURNING h.id
    `,
    sql`
      UPDATE child_holdings ch SET current_price_dec = v.price::numeric
      FROM unnest(${childIds}::uuid[], ${childPrices}::text[]) AS v(id, price)
      WHERE ch.id = v.id AND ch.user_id = ${userId} AND ch.currency_code <> mc_legacy_currency_code()
      RETURNING ch.id
    `,
  ])) as Record<string, unknown>[][];

  const prices: Record<string, { currency: string; price: string; localTradedAt: string }> = {};
  for (const [code, quote] of Object.entries(quotes)) {
    prices[code] = { currency: quote.currency, price: quote.price, localTradedAt: quote.localTradedAt };
  }
  return NextResponse.json({
    updated: { holdings: h.length, childHoldings: c.length },
    prices,
    errors: { ...errors, ...mismatched },
  });
}
