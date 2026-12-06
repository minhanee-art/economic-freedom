// 자녀 보유 종목 개별 수정/삭제 API
import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { getRequestSession } from "@/lib/session";
import { dual } from "@/lib/dual-write";
import { CHILD_HOLDING_LEGACY_FIELDS, LEGACY_CURRENCY_KEY, legacyInt, withLegacyNumbers } from "@/lib/legacy-contract";
import {
  currencyEchoMatches,
  foreignWritesEnabled,
  FOREIGN_WRITES_DISABLED_MESSAGE,
  InputError,
  LEGACY_CLIENT_FOREIGN_MESSAGE,
  optional,
  parseForeignPrice,
  parseForeignQuantityOrZero,
  readHoldingCurrency,
} from "@/lib/foreign-write";
import { isUuid } from "@/lib/record-validation";
import { toDecimalString } from "@/lib/money";

const INT_MAX = 2_147_483_647;

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string; hid: string }> }
) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const { id: childId, hid } = await params;

  // 표준 형식이 아닌 id(하이픈 없는 UUID 등)는 거절한다 — PostgreSQL 은 같은 UUID 로 받으므로 외화 확인을 건너뛰는 우회가 된다.
  if (!isUuid(hid)) return NextResponse.json({ error: "id 형식이 올바르지 않습니다." }, { status: 400 });

  const body = await request.json().catch(() => null);
  // 외화(해외 종목) 자녀 보유: 옛 방식 숫자(원화 정수로 해석되던 shares·avgPrice·currentPrice)는 거절하고,
  // 새 필드(sharesDec·avgPriceDec, Decimal 문자열)와 보유 통화(currency)로만 바꾼다. 현재가는 서버가 받는다.
  {
    const [current] = await sql`
      SELECT ch.currency_code, (ch.currency_code = mc_legacy_currency_code()) AS legacy, cur.minor_unit
      FROM child_holdings ch JOIN currencies cur ON cur.code = ch.currency_code
      WHERE ch.id = ${hid} AND ch.child_id = ${childId} AND ch.user_id = ${session.userId}
    `;
    const currency = readHoldingCurrency(current);
    if (currency.foreign) return patchForeignChildHolding(session.userId, childId, hid, currency, body ?? {});
  }
  const shares = body?.shares !== undefined ? Number(body.shares) : undefined;
  const avgPrice = body?.avgPrice !== undefined ? Number(body.avgPrice) : undefined;
  const currentPrice = body?.currentPrice !== undefined ? Number(body.currentPrice) : undefined;

  for (const v of [shares, avgPrice, currentPrice]) {
    if (v !== undefined && (!Number.isFinite(v) || v < 0 || v > INT_MAX)) {
      return NextResponse.json({ error: "값이 올바르지 않습니다." }, { status: 400 });
    }
  }

  // 새 NUMERIC 컬럼은 보낸 값으로(보내지 않은 값은 그대로) 바꾸고, 옛 정수 컬럼에는 같은 식의 결과를 L(e)로 쓴다
  // (src/lib/legacy-contract.ts — 옛 값은 읽지 않는다).
  const qty = shares !== undefined ? dual(shares) : null;
  const avg = avgPrice !== undefined ? dual(avgPrice) : null;
  const price = currentPrice !== undefined ? dual(currentPrice) : null;
  const nextShares = sql`COALESCE(${qty?.dec ?? null}::numeric, shares_dec)`;
  const nextAvg = sql`COALESCE(${avg?.dec ?? null}::numeric, avg_price_dec)`;
  const nextPrice = sql`COALESCE(${price?.dec ?? null}::numeric, current_price_dec)`;
  const [row] = await sql`
    UPDATE child_holdings
    SET shares = ${legacyInt(nextShares)},
        avg_price = ${legacyInt(nextAvg)},
        current_price = ${legacyInt(nextPrice)},
        shares_dec = ${nextShares},
        avg_price_dec = ${nextAvg},
        current_price_dec = ${nextPrice}
    -- 이중 보호: 옛 방식 숫자는 원화(기준 통화) 보유에만 쓴다
    WHERE id = ${hid} AND child_id = ${childId} AND user_id = ${session.userId} AND currency_code = mc_legacy_currency_code()
    RETURNING id, child_id, code, name,
              shares_dec::text AS shares, avg_price_dec::text AS avg_price, current_price_dec::text AS current_price,
              created_at::text, updated_at::text, currency_code AS legacy_currency
  `;
  if (!row) return NextResponse.json({ error: "종목을 찾을 수 없습니다." }, { status: 404 });
  return NextResponse.json(withLegacyNumbers(row, CHILD_HOLDING_LEGACY_FIELDS, LEGACY_CURRENCY_KEY, true));
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string; hid: string }> }
) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const { id: childId, hid } = await params;
  await sql`DELETE FROM child_holdings WHERE id = ${hid} AND child_id = ${childId} AND user_id = ${session.userId}`;
  return NextResponse.json({ ok: true });
}

async function patchForeignChildHolding(
  userId: string,
  childId: string,
  hid: string,
  currency: ReturnType<typeof readHoldingCurrency>,
  body: Record<string, unknown>
) {
  if (body.shares !== undefined || body.avgPrice !== undefined || body.currentPrice !== undefined) {
    return NextResponse.json({ error: LEGACY_CLIENT_FOREIGN_MESSAGE, code: "foreign_holding_legacy_field" }, { status: 409 });
  }
  if (!(await foreignWritesEnabled())) return NextResponse.json({ error: FOREIGN_WRITES_DISABLED_MESSAGE }, { status: 409 });
  if (!currencyEchoMatches(body.currency, currency)) {
    return NextResponse.json({ error: LEGACY_CLIENT_FOREIGN_MESSAGE, code: "currency_required" }, { status: 409 });
  }
  let shares: string | null;
  let avgPrice: string | null;
  try {
    const q = optional(body.sharesDec, (v) => parseForeignQuantityOrZero(v, "sharesDec"));
    const p = optional(body.avgPriceDec, (v) => parseForeignPrice(v, "avgPriceDec", true));
    shares = q === null ? null : toDecimalString(q);
    avgPrice = p === null ? null : toDecimalString(p);
  } catch (error) {
    if (error instanceof InputError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
  if (shares === null && avgPrice === null) return NextResponse.json({ error: "바꿀 값(sharesDec, avgPriceDec)이 필요합니다." }, { status: 400 });
  const [row] = await sql`
    UPDATE child_holdings
    SET shares_dec = COALESCE(${shares}::numeric, shares_dec),
        avg_price_dec = COALESCE(${avgPrice}::numeric, avg_price_dec)
    WHERE id = ${hid} AND child_id = ${childId} AND user_id = ${userId} AND currency_code = ${currency.code}
    RETURNING id, child_id, code, name,
              shares_dec::text AS shares, avg_price_dec::text AS avg_price, current_price_dec::text AS current_price,
              created_at::text, updated_at::text,
              currency_code, instrument_id, shares_dec::text AS shares_dec, avg_price_dec::text AS avg_price_dec,
              current_price_dec::text AS current_price_dec
  `;
  if (!row) return NextResponse.json({ error: "종목을 찾을 수 없습니다." }, { status: 404 });
  return NextResponse.json(withLegacyNumbers(row, CHILD_HOLDING_LEGACY_FIELDS, "currency_code"));
}
