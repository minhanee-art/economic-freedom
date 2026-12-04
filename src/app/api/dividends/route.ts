// 배당금 CRUD API
//
// POST 계약(배포된 웹·앱이 "같은 종목·같은 날짜는 덮어씁니다"라고 안내한다 — mobile/src/app/record-dividend.tsx):
// - 옵션 없는 POST: 같은 종목·같은 날의 수동(manual)·출처 모름(0002 이전, source NULL) 행이 하나면 그 행을 덮어쓰고,
//   없으면 새 행을 만든다. 그런 행이 둘 이상이면 어느 것을 덮을지 모르므로 아무것도 바꾸지 않고 409.
//   자동 조회·가져오기로 생긴 같은 날 행은 덮어쓰지 않는다(출처가 다른 배당은 합치지 않는다).
// - mode "add" + requestKey: 같은 날이어도 새 행을 만든다. 같은 requestKey 를 다시 보내면 새 행 없이 처음 만든 행을
//   돌려준다(200). 화면은 아직 이 옵션을 보내지 않는다.
// - 0002 적용 전(source 컬럼 없음): 예전처럼 ON CONFLICT (holding_id, date) 로 덮어쓰고, mode "add" 는 같은 날 행이
//   있으면 409(src/lib/dividend-write.ts).
// - PATCH 는 id 로 지정한 행만 고친다. 자동 조회 행의 날짜·금액을 바꾸면 수동 행(키 없음)으로 바꾼다.
// - 금액은 옛 INTEGER 컬럼(amount)과 새 NUMERIC 컬럼(amount_dec)에 같은 값을 함께 쓴다. 세전·세후 구분(amount_basis)은
//   입력받지 않으므로 기본값 unknown 그대로 둔다.
import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { getRequestSession } from "@/lib/session";
import { selectRequestAccount } from "@/lib/account-selection";
import { checkRecordDate, isUuid, MAX_MEMO_LENGTH, toPositiveInt } from "@/lib/record-validation";
import { dual, type DualValue } from "@/lib/dual-write";
import { DIVIDEND_SOURCE, isValidDividendKey, withDividendSchema } from "@/lib/dividend-write";
import { deadlockResponse, isDeadlock, withDeadlockRetry } from "@/lib/db-retry";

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
  const {
    holdingId, amount: rawAmount, date: rawDate, memo: rawMemo, mode: rawMode, requestKey: rawRequestKey,
  } = await request.json().catch(() => ({}));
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
  if (rawMode !== undefined && rawMode !== null && rawMode !== "add") {
    return NextResponse.json({ error: "mode 는 \"add\" 만 쓸 수 있습니다." }, { status: 400 });
  }
  const addMode = rawMode === "add";
  if (addMode && !isValidDividendKey(rawRequestKey)) {
    return NextResponse.json(
      { error: "같은 날 배당을 추가하려면 requestKey(영문·숫자·._:- 1~100자)가 필요합니다." },
      { status: 400 }
    );
  }
  if (!isUuid(holdingId)) {
    return NextResponse.json({ error: "현재 계좌 보유 종목이 아닙니다." }, { status: 400 });
  }
  const [owned] = await sql`SELECT id FROM holdings WHERE id = ${holdingId} AND user_id = ${session.userId} AND account_id = ${accountId}`;
  if (!owned) return NextResponse.json({ error: "현재 계좌 보유 종목이 아닙니다." }, { status: 400 });

  const input = { userId: session.userId, accountId, holdingId: String(holdingId), value: dual(amount), date, memo };
  let outcome: WriteOutcome;
  try {
    outcome = await withDeadlockRetry(() =>
      withDividendSchema((ready) =>
        addMode ? addDividend(input, ready, rawRequestKey as string) : saveDividend(input, ready)
      )
    );
  } catch (err) {
    if (isDeadlock(err)) return deadlockResponse();
    throw err;
  }
  if (outcome.kind === "conflict") return NextResponse.json({ error: outcome.message }, { status: 409 });
  return NextResponse.json(outcome.row, { status: outcome.kind === "replayed" ? 200 : 201 });
}

type WriteInput = { userId: string; accountId: string; holdingId: string; value: DualValue; date: string; memo: string | null };
type WriteOutcome =
  | { kind: "created" | "replayed"; row: Record<string, unknown> }
  | { kind: "conflict"; message: string };

/**
 * 옵션 없는 POST — 같은 종목·같은 날의 수동·출처 모름 행 하나를 덮어쓰거나 새로 만든다.
 * 같은 종목·날짜를 동시에 저장해 행이 둘 생기지 않도록, 트랜잭션 첫 문장에서 (종목, 날짜) advisory lock 을 잡고
 * 다음 문장(새 스냅샷)에서 기존 행을 찾는다.
 */
async function saveDividend(input: WriteInput, ready: boolean): Promise<WriteOutcome> {
  const { userId, accountId, holdingId, value, date, memo } = input;
  if (!ready) {
    const [row] = await sql`
      WITH ins AS (
        INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date, memo)
        VALUES (${userId}, ${accountId}, ${holdingId}, ${value.legacy}, ${value.dec}, ${date}, ${memo})
        ON CONFLICT (holding_id, date) DO UPDATE
          SET amount = EXCLUDED.amount, amount_dec = EXCLUDED.amount_dec, memo = EXCLUDED.memo, account_id = EXCLUDED.account_id
        RETURNING *
      )
      SELECT ins.id, ins.user_id, ins.account_id, ins.holding_id, ins.amount, ins.date::text AS date, ins.memo, ins.created_at,
             h.name AS holding_name, h.code AS holding_code
      FROM ins LEFT JOIN holdings h ON h.id = ins.holding_id
    `;
    return { kind: "created", row };
  }
  const results = (await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`dividend:${holdingId}:${date}`}, 0))`,
    sql`
      WITH cand AS (
        SELECT id FROM dividends
        WHERE holding_id = ${holdingId} AND date = ${date}::date AND (source IS NULL OR source = ${DIVIDEND_SOURCE.manual})
        FOR UPDATE
      ),
      cnt AS (SELECT COUNT(*)::int AS n FROM cand),
      upd AS (
        UPDATE dividends d
        SET amount = ${value.legacy}::int, amount_dec = ${value.dec}::numeric, memo = ${memo},
            account_id = ${accountId}, source = ${DIVIDEND_SOURCE.manual}
        FROM cand, cnt
        WHERE cnt.n = 1 AND d.id = cand.id
        RETURNING d.*
      ),
      ins AS (
        INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date, memo, source)
        SELECT ${userId}, ${accountId}, ${holdingId}, ${value.legacy}::int, ${value.dec}::numeric, ${date}::date, ${memo},
               ${DIVIDEND_SOURCE.manual}
        FROM cnt WHERE cnt.n = 0
        RETURNING *
      ),
      saved AS (
        SELECT id, user_id, account_id, holding_id, amount, date, memo, created_at FROM upd
        UNION ALL
        SELECT id, user_id, account_id, holding_id, amount, date, memo, created_at FROM ins
      )
      SELECT (SELECT n FROM cnt) AS existing,
             s.id, s.user_id, s.account_id, s.holding_id, s.amount, s.date::text AS date, s.memo, s.created_at,
             h.name AS holding_name, h.code AS holding_code
      FROM (SELECT 1) one
      LEFT JOIN saved s ON true
      LEFT JOIN holdings h ON h.id = s.holding_id
    `,
  ])) as Record<string, unknown>[][];
  const result = results[1]?.[0];
  if (!result || !result.id) {
    return {
      kind: "conflict",
      message: "같은 종목·같은 날짜의 배당 기록이 여러 건이라 어느 것을 덮어쓸지 알 수 없습니다. 고칠 기록을 골라 수정해 주세요.",
    };
  }
  const row = { ...result };
  delete row.existing;
  return { kind: "created", row };
}

/** mode "add" — 같은 날이어도 새 행. 같은 requestKey 재전송은 처음 만든 행을 돌려준다. */
async function addDividend(input: WriteInput, ready: boolean, requestKey: string): Promise<WriteOutcome> {
  const { userId, accountId, holdingId, value, date, memo } = input;
  if (!ready) {
    try {
      const [row] = await sql`
        WITH ins AS (
          INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date, memo)
          VALUES (${userId}, ${accountId}, ${holdingId}, ${value.legacy}, ${value.dec}, ${date}, ${memo})
          RETURNING *
        )
        SELECT ins.id, ins.user_id, ins.account_id, ins.holding_id, ins.amount, ins.date::text AS date, ins.memo, ins.created_at,
               h.name AS holding_name, h.code AS holding_code
        FROM ins LEFT JOIN holdings h ON h.id = ins.holding_id
      `;
      return { kind: "created", row };
    } catch (err) {
      if ((err as { code?: string })?.code === "23505") {
        return { kind: "conflict", message: "같은 종목·같은 날짜의 배당 기록이 이미 있습니다(같은 날 추가는 아직 지원하지 않습니다)." };
      }
      throw err;
    }
  }
  const [result] = await sql`
    WITH ins AS (
      INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date, memo, source, source_key)
      VALUES (${userId}, ${accountId}, ${holdingId}, ${value.legacy}, ${value.dec}, ${date}, ${memo},
              ${DIVIDEND_SOURCE.manual}, ${requestKey})
      ON CONFLICT (holding_id, source, source_key) WHERE source_key IS NOT NULL DO NOTHING
      RETURNING id, user_id, account_id, holding_id, amount, date, memo, created_at
    ),
    saved AS (
      SELECT * FROM ins
      UNION ALL
      SELECT d.id, d.user_id, d.account_id, d.holding_id, d.amount, d.date, d.memo, d.created_at
      FROM dividends d
      WHERE d.holding_id = ${holdingId} AND d.source = ${DIVIDEND_SOURCE.manual} AND d.source_key = ${requestKey}
        AND d.user_id = ${userId} AND NOT EXISTS (SELECT 1 FROM ins)
    )
    SELECT (SELECT COUNT(*) FROM ins)::int AS created,
           s.id, s.user_id, s.account_id, s.holding_id, s.amount, s.date::text AS date, s.memo, s.created_at,
           h.name AS holding_name, h.code AS holding_code
    FROM saved s LEFT JOIN holdings h ON h.id = s.holding_id
  `;
  if (!result) {
    // 같은 요청 키가 다른 요청에서 아직 처리 중이다(그 요청이 끝나면 다시 보내면 처음 행이 돌아온다)
    return { kind: "conflict", message: "같은 요청이 처리 중입니다. 잠시 후 다시 시도해 주세요." };
  }
  const row = { ...result };
  delete row.created;
  return { kind: Number(result.created) > 0 ? "created" : "replayed", row };
}

/**
 * 배당 한 건 수정 — id 로 지정한 행의 금액·날짜·메모 중 보낸 값만 바꾼다. 응답은 POST 와 같은 행 모양.
 * 자동 조회(auto_etf) 행의 날짜·금액이 바뀌면 기준일 키와 어긋나므로 수동 행(manual, 키 없음)으로 바꾼다 — 다음 자동
 * 조회는 그 날짜의 수동 행을 건드리지 않는다. 가져오기(import) 행의 키는 날짜와 무관한 거래 식별자라 그대로 둔다.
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
  let value: DualValue | null = null;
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
    rows = await withDividendSchema((ready) =>
      ready
        ? sql`
            WITH upd AS (
              UPDATE dividends
              SET amount = COALESCE(${value?.legacy ?? null}::int, amount),
                  amount_dec = COALESCE(${value?.dec ?? null}::numeric, amount_dec),
                  date = COALESCE(${date}::date, date),
                  memo = CASE WHEN ${memoGiven}::boolean THEN ${memo} ELSE memo END,
                  source = CASE WHEN source = ${DIVIDEND_SOURCE.autoEtf}
                                 AND (${date}::date IS DISTINCT FROM NULL AND ${date}::date <> date
                                      OR ${value?.legacy ?? null}::int IS DISTINCT FROM NULL AND ${value?.legacy ?? null}::int <> amount)
                                THEN ${DIVIDEND_SOURCE.manual} ELSE source END,
                  source_key = CASE WHEN source = ${DIVIDEND_SOURCE.autoEtf}
                                 AND (${date}::date IS DISTINCT FROM NULL AND ${date}::date <> date
                                      OR ${value?.legacy ?? null}::int IS DISTINCT FROM NULL AND ${value?.legacy ?? null}::int <> amount)
                                THEN NULL ELSE source_key END
              WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}
              RETURNING *
            )
            SELECT upd.id, upd.user_id, upd.account_id, upd.holding_id, upd.amount, upd.date::text AS date, upd.memo, upd.created_at,
                   h.name AS holding_name, h.code AS holding_code
            FROM upd LEFT JOIN holdings h ON h.id = upd.holding_id
          `
        : sql`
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
          `
    );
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
