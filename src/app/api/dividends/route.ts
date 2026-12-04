// 배당금 CRUD API
//
// - POST 는 항상 새 행을 만든다(같은 종목·같은 날 배당 여러 건 허용 — 마이그레이션 0002). 0002 적용 전에는 예전처럼
//   같은 종목·같은 날 행을 덮어쓴다(src/lib/dividend-write.ts).
// - PATCH 는 id 로 지정한 행만 고친다.
// - 금액은 옛 INTEGER 컬럼(amount)과 새 NUMERIC 컬럼(amount_dec)에 같은 값을 함께 쓴다. 세전·세후 구분(amount_basis)은
//   입력받지 않으므로 기본값 unknown 그대로 둔다.
import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { getRequestSession } from "@/lib/session";
import { selectRequestAccount } from "@/lib/account-selection";
import { checkRecordDate, isUuid, MAX_MEMO_LENGTH, toPositiveInt } from "@/lib/record-validation";
import { dual } from "@/lib/dual-write";
import { DIVIDEND_SOURCE, dividendSourceKeysReady } from "@/lib/dividend-write";

export async function GET(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  const rows = await sql`
    SELECT d.id, d.user_id, d.account_id, d.holding_id, d.amount, d.date::text AS date, d.memo, d.created_at,
           h.name AS holding_name, h.code AS holding_code
    FROM dividends d
    LEFT JOIN holdings h ON h.id = d.holding_id
    WHERE d.user_id = ${session.userId} AND d.account_id = ${accountId}
    ORDER BY d.date DESC
  `;
  return NextResponse.json(rows);
}

export async function POST(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  const { holdingId, amount: rawAmount, date: rawDate, memo: rawMemo } = await request.json().catch(() => ({}));
  if (!holdingId || rawAmount === undefined || rawAmount === null || rawAmount === "" || !rawDate) {
    return NextResponse.json({ error: "holdingId, amount, date 필요" }, { status: 400 });
  }
  // 금액은 1 이상 정수(INTEGER 컬럼), 날짜는 형식·실존·미래(KST) 검증
  const amount = toPositiveInt(rawAmount);
  if (amount === null) {
    return NextResponse.json({ error: "배당금은 1원 이상의 정수여야 합니다." }, { status: 400 });
  }
  const dateCheck = checkRecordDate(rawDate);
  if (!dateCheck.ok) return NextResponse.json({ error: dateCheck.error }, { status: 400 });
  const date = dateCheck.date;
  if (rawMemo !== undefined && rawMemo !== null && typeof rawMemo !== "string") {
    return NextResponse.json({ error: "메모는 문자열이어야 합니다." }, { status: 400 });
  }
  const memo = typeof rawMemo === "string" && rawMemo.trim() ? rawMemo : null;
  if (memo && memo.length > MAX_MEMO_LENGTH) {
    return NextResponse.json({ error: `메모는 ${MAX_MEMO_LENGTH}자 이하여야 합니다.` }, { status: 400 });
  }
  if (!isUuid(holdingId)) {
    return NextResponse.json({ error: "현재 계좌 보유 종목이 아닙니다." }, { status: 400 });
  }
  const [owned] = await sql`SELECT id FROM holdings WHERE id = ${holdingId} AND user_id = ${session.userId} AND account_id = ${accountId}`;
  if (!owned) return NextResponse.json({ error: "현재 계좌 보유 종목이 아닙니다." }, { status: 400 });

  const value = dual(amount);
  const [row] = (await dividendSourceKeysReady())
    ? await sql`
        WITH ins AS (
          INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date, memo, source)
          VALUES (${session.userId}, ${accountId}, ${holdingId}, ${value.legacy}, ${value.dec}, ${date}, ${memo}, ${DIVIDEND_SOURCE.manual})
          RETURNING *
        )
        SELECT ins.id, ins.user_id, ins.account_id, ins.holding_id, ins.amount, ins.date::text AS date, ins.memo, ins.created_at,
               h.name AS holding_name, h.code AS holding_code
        FROM ins LEFT JOIN holdings h ON h.id = ins.holding_id
      `
    : await sql`
        WITH ins AS (
          INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date, memo)
          VALUES (${session.userId}, ${accountId}, ${holdingId}, ${value.legacy}, ${value.dec}, ${date}, ${memo})
          ON CONFLICT (holding_id, date) DO UPDATE
            SET amount = EXCLUDED.amount, amount_dec = EXCLUDED.amount_dec, memo = EXCLUDED.memo, account_id = EXCLUDED.account_id
          RETURNING *
        )
        SELECT ins.id, ins.user_id, ins.account_id, ins.holding_id, ins.amount, ins.date::text AS date, ins.memo, ins.created_at,
               h.name AS holding_name, h.code AS holding_code
        FROM ins LEFT JOIN holdings h ON h.id = ins.holding_id
      `;
  return NextResponse.json(row, { status: 201 });
}

/**
 * 배당 한 건 수정 — id 로 지정한 행의 금액·날짜·메모 중 보낸 값만 바꾼다. 응답은 POST 와 같은 행 모양.
 * 0002 적용 전에는 같은 종목·같은 날 다른 행이 있으면 유니크 제약 때문에 409 를 돌려준다.
 */
export async function PATCH(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  const body = await request.json().catch(() => ({}));
  const { id, amount: rawAmount, date: rawDate, memo: rawMemo } = (body ?? {}) as Record<string, unknown>;
  if (typeof id !== "string" || !isUuid(id)) {
    return NextResponse.json({ error: "배당 기록을 찾을 수 없습니다." }, { status: 404 });
  }
  let value: { legacy: number; dec: string } | null = null;
  if (rawAmount !== undefined) {
    const amount = toPositiveInt(rawAmount);
    if (amount === null) return NextResponse.json({ error: "배당금은 1원 이상의 정수여야 합니다." }, { status: 400 });
    value = dual(amount);
  }
  let date: string | null = null;
  if (rawDate !== undefined) {
    const dateCheck = checkRecordDate(rawDate);
    if (!dateCheck.ok) return NextResponse.json({ error: dateCheck.error }, { status: 400 });
    date = dateCheck.date;
  }
  const memoGiven = rawMemo !== undefined;
  if (memoGiven && rawMemo !== null && typeof rawMemo !== "string") {
    return NextResponse.json({ error: "메모는 문자열이어야 합니다." }, { status: 400 });
  }
  const memo = typeof rawMemo === "string" && rawMemo.trim() ? rawMemo : null;
  if (memo && memo.length > MAX_MEMO_LENGTH) {
    return NextResponse.json({ error: `메모는 ${MAX_MEMO_LENGTH}자 이하여야 합니다.` }, { status: 400 });
  }
  if (!value && !date && !memoGiven) {
    return NextResponse.json({ error: "바꿀 값(amount, date, memo)이 필요합니다." }, { status: 400 });
  }

  let rows: Record<string, unknown>[];
  try {
    rows = await sql`
      WITH upd AS (
        UPDATE dividends
        SET amount = COALESCE(${value?.legacy ?? null}::int, amount),
            amount_dec = COALESCE(${value?.dec ?? null}::numeric, amount_dec),
            date = COALESCE(${date}::date, date),
            memo = CASE WHEN ${memoGiven}::boolean THEN ${memo} ELSE memo END
        WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}
        RETURNING *
      )
      SELECT upd.id, upd.user_id, upd.account_id, upd.holding_id, upd.amount, upd.date::text AS date, upd.memo, upd.created_at,
             h.name AS holding_name, h.code AS holding_code
      FROM upd LEFT JOIN holdings h ON h.id = upd.holding_id
    `;
  } catch (err) {
    if ((err as { code?: string })?.code === "23505") {
      return NextResponse.json({ error: "같은 종목·같은 날 배당 기록이 이미 있습니다." }, { status: 409 });
    }
    throw err;
  }
  if (!rows[0]) return NextResponse.json({ error: "배당 기록을 찾을 수 없습니다." }, { status: 404 });
  return NextResponse.json(rows[0]);
}

export async function DELETE(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  const { id } = await request.json();
  await sql`DELETE FROM dividends WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}`;
  return NextResponse.json({ ok: true });
}
