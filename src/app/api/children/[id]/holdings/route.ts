// 자녀 명의 보유 종목 CRUD API (간이 관리 — 성인 holdings와 별도 테이블)
import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { getRequestSession } from "@/lib/session";
import { dual } from "@/lib/dual-write";
import {
  foreignValue,
  foreignWritesEnabled,
  FOREIGN_WRITES_DISABLED_MESSAGE,
  InputError,
  LEGACY_CLIENT_FOREIGN_MESSAGE,
  parseForeignPrice,
  parseForeignQuantityOrZero,
  PRICE_SCALE,
} from "@/lib/foreign-write";
import { findInstrument } from "@/lib/instruments";
import { fetchNaverWorldQuotes } from "@/lib/naver-world-price";
import { isUuid } from "@/lib/record-validation";
import { roundTo, toDecimalString } from "@/lib/money";
import { withChildValuation, type ChildHoldingRow } from "@/lib/read-contract";
import { CHILD_HOLDING_LEGACY_FIELDS, LEGACY_CURRENCY_KEY, withLegacyNumbers } from "@/lib/legacy-contract";

const INT_MAX = 2_147_483_647;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const { id } = await params;
  // 기존 필드는 그대로(외화 보유의 옛 숫자 필드는 null — *_dec 에서 legacyNumber 로 만든다, src/lib/legacy-contract.ts),
  // 다중 통화 필드를 더한다(docs/multi-currency-api.md):
  // currency, instrument_id, shares_dec·avg_price_dec·current_price_dec(원본 통화), valuation(원화 평가·손익 분리·환율 기준 시각)
  const rows = await sql`
    SELECT id, child_id, code, name,
           shares_dec::text AS shares, avg_price_dec::text AS avg_price, current_price_dec::text AS current_price,
           created_at::text, updated_at::text,
           currency_code AS currency, instrument_id,
           trim_scale(shares_dec)::text AS shares_dec,
           trim_scale(avg_price_dec)::text AS avg_price_dec,
           trim_scale(current_price_dec)::text AS current_price_dec
    FROM child_holdings WHERE child_id = ${id} AND user_id = ${session.userId} ORDER BY created_at ASC
  `;
  const legacyRows = rows.map((row) => withLegacyNumbers(row, CHILD_HOLDING_LEGACY_FIELDS, "currency"));
  return NextResponse.json(await withChildValuation(legacyRows as ChildHoldingRow[]));
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const { id: childId } = await params;

  const [child] = await sql`SELECT id FROM children WHERE id = ${childId} AND user_id = ${session.userId}`;
  if (!child) return NextResponse.json({ error: "자녀를 찾을 수 없습니다." }, { status: 404 });

  const body = await request.json().catch(() => null);
  if (body?.instrumentId !== undefined && body?.instrumentId !== null) {
    return postForeignChildHolding(session.userId, String(childId), body as Record<string, unknown>);
  }
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const shares = Number(body?.shares ?? 0);
  const avgPrice = Number(body?.avgPrice ?? 0);
  const currentPrice = Number(body?.currentPrice ?? 0);

  if (!code || !name) {
    return NextResponse.json({ error: "종목코드와 종목명을 입력해주세요." }, { status: 400 });
  }
  for (const [label, v] of [["shares", shares], ["avgPrice", avgPrice], ["currentPrice", currentPrice]] as const) {
    if (!Number.isFinite(v) || v < 0 || v > INT_MAX) {
      return NextResponse.json({ error: `${label} 값이 올바르지 않습니다.` }, { status: 400 });
    }
  }

  // 옛 정수 컬럼과 새 NUMERIC 컬럼에 같은 값을 함께 쓴다(예전처럼 정수로 반올림 — 소수 입력 개방은 뒤 PR).
  const qty = dual(shares);
  const avg = dual(avgPrice);
  const price = dual(currentPrice);
  const [row] = await sql`
    INSERT INTO child_holdings (child_id, user_id, code, name, shares, avg_price, current_price,
                                shares_dec, avg_price_dec, current_price_dec)
    VALUES (${childId}, ${session.userId}, ${code}, ${name}, ${qty.legacy}, ${avg.legacy}, ${price.legacy},
            ${qty.dec}, ${avg.dec}, ${price.dec})
    ON CONFLICT (child_id, code) DO UPDATE SET
      name = EXCLUDED.name, shares = EXCLUDED.shares, avg_price = EXCLUDED.avg_price, current_price = EXCLUDED.current_price,
      shares_dec = EXCLUDED.shares_dec, avg_price_dec = EXCLUDED.avg_price_dec, current_price_dec = EXCLUDED.current_price_dec
    WHERE child_holdings.currency_code = mc_legacy_currency_code()
    RETURNING id, child_id, code, name,
              shares_dec::text AS shares, avg_price_dec::text AS avg_price, current_price_dec::text AS current_price,
              created_at::text, updated_at::text, currency_code AS legacy_currency
  `;
  // 같은 코드의 외화(해외 종목) 보유가 있으면 원화 숫자로 덮어쓰지 않는다(구버전 앱 보호)
  if (!row) return NextResponse.json({ error: LEGACY_CLIENT_FOREIGN_MESSAGE, code: "foreign_holding_legacy_field" }, { status: 409 });
  return NextResponse.json(withLegacyNumbers(row, CHILD_HOLDING_LEGACY_FIELDS, LEGACY_CURRENCY_KEY, true), { status: 201 });
}

/**
 * 해외 종목 자녀 보유 — POST { instrumentId, shares, avgPrice } (기능 플래그가 켜졌을 때만).
 *   - code(표시 티커)·통화는 종목 마스터에서 온다. shares(소수 8자리)·avgPrice(소수 6자리)는 원본 통화 Decimal 문자열.
 *   - currentPrice 는 받지 않는다 — 서버가 시세 출처에서 받아 원본 통화로 저장하고, 받지 못하면 0(모름).
 *   - 옛 INTEGER 컬럼은 NULL. 같은 자녀·같은 코드가 이미 있으면 같은 통화일 때만 갱신하고, 통화가 다르면 409.
 */
async function postForeignChildHolding(userId: string, childId: string, body: Record<string, unknown>) {
  if (!(await foreignWritesEnabled())) {
    return NextResponse.json({ error: FOREIGN_WRITES_DISABLED_MESSAGE }, { status: 409 });
  }
  const instrumentId = typeof body.instrumentId === "string" ? body.instrumentId.toLowerCase() : "";
  if (!isUuid(instrumentId)) return NextResponse.json({ error: "종목을 찾을 수 없습니다." }, { status: 404 });
  const instrument = await findInstrument(instrumentId);
  if (!instrument) return NextResponse.json({ error: "종목을 찾을 수 없습니다." }, { status: 404 });
  if (instrument.legacy !== false) return NextResponse.json({ error: "국내 종목은 instrumentId 없이 추가합니다." }, { status: 400 });
  if (body.currentPrice !== undefined) {
    return NextResponse.json({ error: "해외 종목의 현재가는 서버가 시세 출처에서 받습니다. currentPrice 를 보내지 마세요." }, { status: 400 });
  }
  let shares;
  let avgPrice;
  try {
    shares = foreignValue(parseForeignQuantityOrZero(body.shares ?? 0, "shares"));
    avgPrice = foreignValue(parseForeignPrice(body.avgPrice ?? 0, "avgPrice", true));
  } catch (error) {
    if (error instanceof InputError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : instrument.name;
  let priceDec = "0";
  const { quotes } = await fetchNaverWorldQuotes([instrument.quote_code]);
  const quote = quotes[instrument.quote_code];
  if (quote && quote.currency === instrument.currency_code) priceDec = toDecimalString(roundTo(quote.price, PRICE_SCALE));

  const [row] = await sql`
    INSERT INTO child_holdings (child_id, user_id, code, name, shares, avg_price, current_price,
                                shares_dec, avg_price_dec, current_price_dec, instrument_id, currency_code)
    VALUES (${childId}, ${userId}, ${instrument.ticker}, ${name}, NULL, NULL, NULL,
            ${shares.dec}, ${avgPrice.dec}, ${priceDec}, ${instrumentId}, ${instrument.currency_code})
    ON CONFLICT (child_id, code) DO UPDATE SET
      name = EXCLUDED.name, shares_dec = EXCLUDED.shares_dec, avg_price_dec = EXCLUDED.avg_price_dec,
      current_price_dec = EXCLUDED.current_price_dec, instrument_id = EXCLUDED.instrument_id
    WHERE child_holdings.currency_code = EXCLUDED.currency_code
    RETURNING id, child_id, code, name,
              shares_dec::text AS shares, avg_price_dec::text AS avg_price, current_price_dec::text AS current_price,
              created_at::text, updated_at::text,
              currency_code, instrument_id, shares_dec::text AS shares_dec, avg_price_dec::text AS avg_price_dec,
              current_price_dec::text AS current_price_dec
  `;
  if (!row) return NextResponse.json({ error: "같은 코드의 다른 통화 종목이 이미 있습니다." }, { status: 409 });
  return NextResponse.json(withLegacyNumbers(row, CHILD_HOLDING_LEGACY_FIELDS, "currency_code"), { status: 201 });
}
