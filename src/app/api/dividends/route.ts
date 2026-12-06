// 배당금 CRUD API
//
// POST 계약(배포된 웹·앱이 "같은 종목·같은 날짜는 덮어씁니다"라고 안내한다 — mobile/src/app/record-dividend.tsx):
// - 옵션 없는 POST: 같은 종목·같은 날의 수동(manual)·출처 모름(0002 이전, source NULL) 행이 하나면 그 행을 덮어쓰고,
//   없으면 새 행을 만든다. 그런 행이 둘 이상이면 어느 것을 덮을지 모르므로 아무것도 바꾸지 않고 409.
//   자동 조회·가져오기로 생긴 같은 날 행은 덮어쓰지 않는다(출처가 다른 배당은 합치지 않는다).
// - mode "add" + requestKey: 같은 날이어도 새 행을 만든다. 같은 requestKey 를 다시 보내면 새 행 없이 처음 만든 행을
//   돌려준다(200). 화면은 아직 이 옵션을 보내지 않는다.
// - 0002 적용 전(source 컬럼 없음): 예전처럼 ON CONFLICT (holding_id, date) 로 덮어쓰고, mode "add" 는 요청 키를
//   남길 수 없으므로 저장하지 않고 409(src/lib/dividend-write.ts).
// - PATCH 는 id 로 지정한 행만 고친다. 자동 조회 행의 날짜·금액을 바꾸면 수동 행(키 없음)으로 바꾼다.
// - 금액은 옛 INTEGER 컬럼(amount)과 새 NUMERIC 컬럼(amount_dec)에 같은 값을 함께 쓴다. 세전·세후 구분(amount_basis)은
//   입력받지 않으므로 기본값 unknown 그대로 둔다.
// - 세전·세후(다중 통화 PR5, 기능 플래그 FOREIGN_WRITES_ENABLED 가 켜졌을 때만): grossAmount(세전)·withholdingTax(원천징수)·
//   netAmount(세후)·payFxRate(지급일 환율)·receivedKrw(실제 원화 입금액)와 보유 통화(currency)를 보내면 그 값으로 저장한다
//   (아래 "세전·세후 입력"). 이때 amount 는 보내지 않는다. 외화 보유의 배당은 이 방식으로만 쓴다 — 옛 방식(amount 숫자)은
//   원화 정수로 해석되던 값이라 외화 보유에는 409 로 거절한다(구버전 앱 보호).
// - 옛 방식으로 금액을 다시 쓰면(원화 보유) 세전·세후 구분을 알 수 없으므로 amount_basis 를 unknown 으로, 세전·원천징수·
//   세후를 NULL 로 되돌린다(이전 세전·세후 값이 새 금액과 어긋난 채 남지 않게).
import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { getRequestSession } from "@/lib/session";
import { selectRequestAccount } from "@/lib/account-selection";
import { checkRecordDate, isUuid, MAX_MEMO_LENGTH, toPositiveInt } from "@/lib/record-validation";
import { dual, type DualValue } from "@/lib/dual-write";
import { DIVIDEND_SOURCE, isValidDividendKey, withDividendSchema } from "@/lib/dividend-write";
import { deadlockResponse, isDeadlock, withDeadlockRetry } from "@/lib/db-retry";
import {
  currencyEchoMatches,
  foreignWritesEnabled,
  InputError,
  LEGACY_CLIENT_FOREIGN_MESSAGE,
  optional,
  parseForeignAmount,
  parseFxRate,
  parseSettledKrw,
  readHoldingCurrency,
  type HoldingCurrency,
} from "@/lib/foreign-write";
import { toDecimalString, type Dec } from "@/lib/money";
import { withDividendFields } from "@/lib/read-contract";
import { LEGACY_CURRENCY_KEY, legacyInt, withLegacyNumbers } from "@/lib/legacy-contract";

export async function GET(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  // 기존 필드는 그대로, 다중 통화 필드(통화·원본 금액·세전/세후·지급일 환율·원화 입금액·출처·원화 금액)를 더한다
  // (src/lib/read-contract.ts, docs/multi-currency-api.md). source 는 0002 전 DB 에서도 깨지지 않게 jsonb 로 읽는다.
  const rows = await sql`
    SELECT d.id, d.user_id, d.account_id, d.holding_id, d.amount_dec::text AS amount, d.date::text AS date, d.memo, d.created_at,
           h.name AS holding_name, h.code AS holding_code,
           d.currency_code,
           trim_scale(d.amount_dec)::text AS amount_dec,
           d.amount_basis,
           trim_scale(d.gross_amount)::text AS gross_amount, trim_scale(d.withholding_tax)::text AS withholding_tax,
           trim_scale(d.net_amount)::text AS net_amount, trim_scale(d.pay_fx_rate)::text AS pay_fx_rate,
           trim_scale(d.received_krw)::text AS received_krw,
           to_jsonb(d) ->> 'source' AS source
    FROM dividends d
    LEFT JOIN holdings h ON h.id = d.holding_id
    WHERE d.user_id = ${session.userId} AND d.account_id = ${accountId}
    ORDER BY d.date DESC
  `;
  return NextResponse.json(await withDividendFields(rows as Record<string, unknown>[]));
}

export async function POST(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;
  const rawBody = await request.json().catch(() => ({}));
  const {
    holdingId, amount: rawAmount, date: rawDate, memo: rawMemo, mode: rawMode, requestKey: rawRequestKey,
  } = rawBody;
  if (hasBreakdownFields(rawBody) && (await foreignWritesEnabled())) {
    return postBreakdown(session.userId, accountId, rawBody as Record<string, unknown>);
  }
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
  // 외화 보유에는 옛 방식(원화 정수 amount)으로 쓰지 않는다
  if ((await holdingCurrency(session.userId, accountId, String(holdingId))).foreign) {
    return NextResponse.json({ error: LEGACY_CLIENT_FOREIGN_MESSAGE, code: "foreign_holding_legacy_field" }, { status: 409 });
  }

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
      SELECT ins.id, ins.user_id, ins.account_id, ins.holding_id, ins.amount_dec::text AS amount, ins.date::text AS date, ins.memo, ins.created_at,
             h.name AS holding_name, h.code AS holding_code, ins.currency_code AS legacy_currency
      FROM ins LEFT JOIN holdings h ON h.id = ins.holding_id
    `;
    return { kind: "created", row: legacyDividendRow(row) };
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
            account_id = ${accountId}, source = ${DIVIDEND_SOURCE.manual},
            amount_basis = 'unknown', gross_amount = NULL, withholding_tax = NULL, net_amount = NULL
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
        SELECT id, user_id, account_id, holding_id, amount_dec, currency_code, date, memo, created_at FROM upd
        UNION ALL
        SELECT id, user_id, account_id, holding_id, amount_dec, currency_code, date, memo, created_at FROM ins
      )
      SELECT (SELECT n FROM cnt) AS existing,
             s.id, s.user_id, s.account_id, s.holding_id, s.amount_dec::text AS amount, s.date::text AS date, s.memo, s.created_at,
             h.name AS holding_name, h.code AS holding_code, s.currency_code AS legacy_currency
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
  return { kind: "created", row: legacyDividendRow(row) };
}

/**
 * mode "add" — 같은 날이어도 새 행. 같은 requestKey 재전송은 처음 만든 행을 돌려준다.
 * 0002 적용 전(source_key 컬럼 없음)에는 키를 남길 수 없어, 저장하면 0002 뒤 같은 요청 재전송이 중복 행을 만든다 —
 * 그래서 아무것도 쓰지 않고 409. 쓰기는 source_key 를 명시한 SQL 하나로만 하므로, 스키마 확인 뒤 0002 가 되돌려지면
 * 컬럼 없음(42703)으로 실패하고 withDividendSchema 가 다시 확인해 이 409 로 바뀐다 — 키 없는 add 행은 생기지 않는다.
 */
async function addDividend(input: WriteInput, ready: boolean, requestKey: string): Promise<WriteOutcome> {
  const { userId, accountId, holdingId, value, date, memo } = input;
  if (!ready) {
    return { kind: "conflict", message: "아직 같은 날 추가를 지원하지 않습니다." };
  }
  const [result] = await sql`
    WITH ins AS (
      INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date, memo, source, source_key)
      VALUES (${userId}, ${accountId}, ${holdingId}, ${value.legacy}, ${value.dec}, ${date}, ${memo},
              ${DIVIDEND_SOURCE.manual}, ${requestKey})
      ON CONFLICT (holding_id, source, source_key) WHERE source_key IS NOT NULL DO NOTHING
      RETURNING id, user_id, account_id, holding_id, amount_dec, currency_code, date, memo, created_at
    )
    SELECT ins.id, ins.user_id, ins.account_id, ins.holding_id, ins.amount_dec::text AS amount, ins.date::text AS date, ins.memo, ins.created_at,
           h.name AS holding_name, h.code AS holding_code, ins.currency_code AS legacy_currency
    FROM ins LEFT JOIN holdings h ON h.id = ins.holding_id
  `;
  if (result) return { kind: "created", row: legacyDividendRow(result) };
  // 충돌로 INSERT 가 생략됐다. 같은 키의 행은 이 문장 시작 뒤에 다른 요청이 커밋했을 수 있어(문장 스냅샷에 안 보임)
  // 별도 문장(새 스냅샷)으로 다시 읽는다. ON CONFLICT 는 상대 트랜잭션이 끝날 때까지 기다리므로 그 행은 이미 커밋됐다.
  const [existing] = await sql`
    SELECT d.id, d.user_id, d.account_id, d.holding_id, d.amount_dec::text AS amount, d.date::text AS date, d.memo, d.created_at,
           h.name AS holding_name, h.code AS holding_code, d.currency_code AS legacy_currency
    FROM dividends d LEFT JOIN holdings h ON h.id = d.holding_id
    WHERE d.holding_id = ${holdingId} AND d.source = ${DIVIDEND_SOURCE.manual} AND d.source_key = ${requestKey}
      AND d.user_id = ${userId}
  `;
  if (!existing) {
    // 충돌한 행이 그 사이 지워졌다 — 다시 보내면 새로 만든다
    return { kind: "conflict", message: "같은 요청이 처리 중입니다. 잠시 후 다시 시도해 주세요." };
  }
  return { kind: "replayed", row: legacyDividendRow(existing) };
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
  if (hasBreakdownFields(body) && (await foreignWritesEnabled())) {
    return patchBreakdown(session.userId, accountId, id, body as Record<string, unknown>);
  }
  if (rawAmount !== undefined) {
    // 외화 배당 행의 금액은 옛 방식(원화 정수 amount)으로 바꾸지 않는다
    const [row] = await sql`
      SELECT (d.currency_code = mc_legacy_currency_code()) AS legacy
      FROM dividends d WHERE d.id = ${id} AND d.user_id = ${session.userId} AND d.account_id = ${accountId}
    `;
    if (row?.legacy === false) {
      return NextResponse.json({ error: LEGACY_CLIENT_FOREIGN_MESSAGE, code: "foreign_holding_legacy_field" }, { status: 409 });
    }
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

  // 옛 amount 는 원화 행에서만 새 금액(nextAmount)의 L(e)로 다시 쓰고, 외화 행은 건드리지 않는다(이 경로는 외화 행의
  // 금액을 바꾸지 않는다 — 위 409). 출처 전환 조건도 새 컬럼으로 비교한다.
  const nextAmount = () => sql`COALESCE(${value?.dec ?? null}::numeric, amount_dec)`;
  const legacyAmount = () =>
    sql`CASE WHEN currency_code = mc_legacy_currency_code() THEN ${legacyInt(nextAmount())} ELSE amount END`;
  let rows: Record<string, unknown>[];
  try {
    rows = await withDividendSchema((ready) =>
      ready
        ? sql`
            WITH upd AS (
              UPDATE dividends
              SET amount = ${legacyAmount()},
                  amount_dec = ${nextAmount()},
                  amount_basis = CASE WHEN ${value !== null}::boolean THEN 'unknown' ELSE amount_basis END,
                  gross_amount = CASE WHEN ${value !== null}::boolean THEN NULL ELSE gross_amount END,
                  withholding_tax = CASE WHEN ${value !== null}::boolean THEN NULL ELSE withholding_tax END,
                  net_amount = CASE WHEN ${value !== null}::boolean THEN NULL ELSE net_amount END,
                  date = COALESCE(${date}::date, date),
                  memo = CASE WHEN ${memoGiven}::boolean THEN ${memo} ELSE memo END,
                  source = CASE WHEN source = ${DIVIDEND_SOURCE.autoEtf}
                                 AND (${date}::date IS DISTINCT FROM NULL AND ${date}::date <> date
                                      OR ${value?.dec ?? null}::numeric IS DISTINCT FROM NULL AND ${value?.dec ?? null}::numeric <> amount_dec)
                                THEN ${DIVIDEND_SOURCE.manual} ELSE source END,
                  source_key = CASE WHEN source = ${DIVIDEND_SOURCE.autoEtf}
                                 AND (${date}::date IS DISTINCT FROM NULL AND ${date}::date <> date
                                      OR ${value?.dec ?? null}::numeric IS DISTINCT FROM NULL AND ${value?.dec ?? null}::numeric <> amount_dec)
                                THEN NULL ELSE source_key END
              WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}
              RETURNING *
            )
            SELECT upd.id, upd.user_id, upd.account_id, upd.holding_id, upd.amount_dec::text AS amount, upd.date::text AS date, upd.memo, upd.created_at,
                   h.name AS holding_name, h.code AS holding_code, upd.currency_code AS legacy_currency
            FROM upd LEFT JOIN holdings h ON h.id = upd.holding_id
          `
        : sql`
            WITH upd AS (
              UPDATE dividends
              SET amount = ${legacyAmount()},
                  amount_dec = ${nextAmount()},
                  date = COALESCE(${date}::date, date),
                  memo = CASE WHEN ${memoGiven}::boolean THEN ${memo} ELSE memo END
              WHERE id = ${id} AND user_id = ${session.userId} AND account_id = ${accountId}
              RETURNING *
            )
            SELECT upd.id, upd.user_id, upd.account_id, upd.holding_id, upd.amount_dec::text AS amount, upd.date::text AS date, upd.memo, upd.created_at,
                   h.name AS holding_name, h.code AS holding_code, upd.currency_code AS legacy_currency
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
  return NextResponse.json(legacyDividendRow(rows[0]));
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

// ── 세전·세후 입력 (기능 플래그가 켜졌을 때) ─────────────────────────────
//
// POST  { holdingId, date, currency, grossAmount?, withholdingTax?, netAmount?, payFxRate?, receivedKrw?, memo?, mode?, requestKey? }
// PATCH { id, currency, (grossAmount·withholdingTax·netAmount 중 하나라도)?, payFxRate?, receivedKrw?, date?, memo? }
//   - currency: 보유 통화(원본 통화). 다르거나 없으면 409(구버전 앱 보호). 금액은 모두 원본 통화, 통화 자릿수까지.
//   - 세전·세후 중 하나만 있어도 저장한다. 없는 값은 NULL(지어내지 않는다 — 원천징수도 계산해 채우지 않는다).
//     셋을 모두 주면 세전 − 원천징수 = 세후여야 한다.
//   - amount_dec(합계에 쓰는 금액)는 세후가 있으면 세후(amount_basis 'net'), 없으면 세전('gross').
//   - 옛 INTEGER amount 는 원화 보유면 amount_dec 와 같은 정수, 외화 보유면 NULL.
//   - payFxRate·receivedKrw 는 외화 보유에만(원화 보유에는 환율이 없다). 모르면 NULL.
//   - PATCH 에서 세전·원천징수·세후 중 하나라도 보내면 세 값을 보낸 값으로 함께 바꾼다(보내지 않은 칸은 NULL).
//     payFxRate·receivedKrw 는 보낸 것만 바꾼다(null 로 지운다).
// 응답은 예전 행 모양에 원본 통화 값(문자열)을 더한다.

const BREAKDOWN_KEYS = ["grossAmount", "withholdingTax", "netAmount", "payFxRate", "receivedKrw", "currency"] as const;
const TRIPLE_KEYS = ["grossAmount", "withholdingTax", "netAmount"] as const;

function hasBreakdownFields(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  return BREAKDOWN_KEYS.some((key) => (body as Record<string, unknown>)[key] !== undefined);
}

async function holdingCurrency(userId: string, accountId: string, holdingId: string): Promise<HoldingCurrency & { found: boolean }> {
  const [row] = await sql`
    SELECT h.currency_code, (h.currency_code = mc_legacy_currency_code()) AS legacy, cur.minor_unit
    FROM holdings h JOIN currencies cur ON cur.code = h.currency_code
    WHERE h.id = ${holdingId} AND h.user_id = ${userId} AND h.account_id = ${accountId}
  `;
  return { ...readHoldingCurrency(row), found: Boolean(row) };
}

type Breakdown = {
  gross: string | null;
  tax: string | null;
  net: string | null;
  amountDec: string;
  basis: "gross" | "net";
  legacy: number | null;
};

/** 세전·원천징수·세후를 검증해 저장할 값을 만든다. */
function parseBreakdown(body: Record<string, unknown>, currency: HoldingCurrency): Breakdown {
  const gross = optional(body.grossAmount, (v) => parseForeignAmount(v, currency.minorUnit, "세전 배당금"));
  const tax = optional(body.withholdingTax, (v) => parseForeignAmount(v, currency.minorUnit, "원천징수"));
  const net = optional(body.netAmount, (v) => parseForeignAmount(v, currency.minorUnit, "세후 배당금"));
  if (gross === null && net === null) throw new InputError("세전 또는 세후 배당금 중 하나는 있어야 합니다.");
  if (gross !== null && tax !== null && tax.greaterThan(gross)) throw new InputError("원천징수가 세전 배당금보다 클 수 없습니다.");
  if (gross !== null && tax !== null && net !== null && !gross.minus(tax).equals(net)) {
    throw new InputError("세전 − 원천징수 = 세후가 되어야 합니다.");
  }
  const chosen: Dec = (net ?? gross)!;
  if (!chosen.greaterThan(0)) throw new InputError("배당금은 0보다 커야 합니다.");
  let legacy: number | null = null;
  if (!currency.foreign) {
    // 원화 보유: 통화 자릿수(0)라 정수다. 옛 INTEGER 범위를 넘으면 거절
    legacy = chosen.toNumber();
    if (!Number.isSafeInteger(legacy) || legacy > 2_147_483_647) throw new InputError("배당금이 너무 큽니다.");
  }
  return {
    gross: gross === null ? null : toDecimalString(gross),
    tax: tax === null ? null : toDecimalString(tax),
    net: net === null ? null : toDecimalString(net),
    amountDec: toDecimalString(chosen),
    basis: net !== null ? "net" : "gross",
    legacy,
  };
}

function parsePayFx(body: Record<string, unknown>, currency: HoldingCurrency) {
  const payFxRate = optional(body.payFxRate, (v) => parseFxRate(v, "지급일 환율"));
  const receivedKrw = optional(body.receivedKrw, (v) => parseSettledKrw(v, "원화 입금액"));
  if (!currency.foreign && (payFxRate !== null || receivedKrw !== null)) {
    throw new InputError("원화 보유의 배당에는 지급일 환율·원화 입금액을 적지 않습니다.");
  }
  return {
    payFxRate: payFxRate === null ? null : toDecimalString(payFxRate),
    receivedKrw: receivedKrw === null ? null : toDecimalString(receivedKrw),
  };
}


/** 배당 행 + 원본 통화 값(문자열) */
async function readBreakdownRow(id: string, userId: string) {
  const [row] = await sql`
    SELECT d.id, d.user_id, d.account_id, d.holding_id, d.amount_dec::text AS amount, d.date::text AS date, d.memo, d.created_at,
           h.name AS holding_name, h.code AS holding_code,
           d.currency_code, d.amount_dec::text AS amount_dec, d.amount_basis,
           d.gross_amount::text AS gross_amount, d.withholding_tax::text AS withholding_tax, d.net_amount::text AS net_amount,
           d.pay_fx_rate::text AS pay_fx_rate, d.received_krw::text AS received_krw
    FROM dividends d LEFT JOIN holdings h ON h.id = d.holding_id
    WHERE d.id = ${id} AND d.user_id = ${userId}
  `;
  return row ? withLegacyNumbers(row, ["amount"], "currency_code") : null;
}

/** 배당 쓰기 응답 행 — 옛 amount 는 amount_dec 에서 legacyNumber 로 만들고(외화 null), 보조 통화 키는 뺀다. */
function legacyDividendRow(row: Record<string, unknown>): Record<string, unknown>;
function legacyDividendRow(row: Record<string, unknown> | undefined): Record<string, unknown> | undefined;
function legacyDividendRow(row: Record<string, unknown> | undefined) {
  return row ? withLegacyNumbers(row, ["amount"], LEGACY_CURRENCY_KEY, true) : row;
}

async function postBreakdown(userId: string, accountId: string, body: Record<string, unknown>) {
  const { holdingId, date: rawDate, memo: rawMemo, mode: rawMode, requestKey: rawRequestKey } = body;
  if (body.amount !== undefined) {
    return NextResponse.json({ error: "amount 와 세전·세후 금액을 함께 보낼 수 없습니다." }, { status: 400 });
  }
  if (!holdingId || !rawDate) return NextResponse.json({ error: "holdingId, date 필요" }, { status: 400 });
  const dateCheck = checkRecordDate(rawDate);
  if (!dateCheck.ok) return NextResponse.json({ error: dateCheck.error }, { status: 400 });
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
  if (!isUuid(holdingId)) return NextResponse.json({ error: "현재 계좌 보유 종목이 아닙니다." }, { status: 400 });
  const currency = await holdingCurrency(userId, accountId, holdingId);
  if (!currency.found) return NextResponse.json({ error: "현재 계좌 보유 종목이 아닙니다." }, { status: 400 });
  if (!currencyEchoMatches(body.currency, currency)) {
    return NextResponse.json({ error: LEGACY_CLIENT_FOREIGN_MESSAGE, code: "currency_required" }, { status: 409 });
  }
  let breakdown: Breakdown;
  let payFx: ReturnType<typeof parsePayFx>;
  try {
    breakdown = parseBreakdown(body, currency);
    payFx = parsePayFx(body, currency);
  } catch (error) {
    if (error instanceof InputError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }

  const input: BreakdownWrite = {
    userId, accountId, holdingId, date: dateCheck.date, memo, breakdown, payFx, currencyCode: currency.code!,
  };
  let outcome: { kind: "created" | "replayed"; id: string } | { kind: "conflict"; message: string };
  try {
    outcome = await withDeadlockRetry(() =>
      withDividendSchema((ready) => {
        if (!ready) return Promise.resolve({ kind: "conflict" as const, message: "아직 세전·세후 입력을 지원하지 않습니다." });
        return addMode ? addBreakdown(input, rawRequestKey as string) : saveBreakdown(input);
      })
    );
  } catch (err) {
    if (isDeadlock(err)) return deadlockResponse();
    throw err;
  }
  if (outcome.kind === "conflict") return NextResponse.json({ error: outcome.message }, { status: 409 });
  const row = await readBreakdownRow(outcome.id, userId);
  return NextResponse.json(row, { status: outcome.kind === "replayed" ? 200 : 201 });
}

type BreakdownWrite = {
  userId: string;
  accountId: string;
  holdingId: string;
  date: string;
  memo: string | null;
  breakdown: Breakdown;
  payFx: { payFxRate: string | null; receivedKrw: string | null };
  currencyCode: string;
};

/** 옵션 없는 POST 와 같은 덮어쓰기 규칙(saveDividend) — 같은 종목·같은 날 수동·출처 모름 행 하나를 덮어쓰거나 새로 만든다. */
async function saveBreakdown(input: BreakdownWrite): Promise<{ kind: "created"; id: string } | { kind: "conflict"; message: string }> {
  const { userId, accountId, holdingId, date, memo, breakdown: b, payFx, currencyCode } = input;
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
        SET amount = ${b.legacy}::int, amount_dec = ${b.amountDec}::numeric, amount_basis = ${b.basis},
            gross_amount = ${b.gross}::numeric, withholding_tax = ${b.tax}::numeric, net_amount = ${b.net}::numeric,
            pay_fx_rate = ${payFx.payFxRate}::numeric, received_krw = ${payFx.receivedKrw}::numeric,
            memo = ${memo}, account_id = ${accountId}, source = ${DIVIDEND_SOURCE.manual}
        FROM cand, cnt
        WHERE cnt.n = 1 AND d.id = cand.id
        RETURNING d.id
      ),
      ins AS (
        INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, amount_basis, gross_amount, withholding_tax,
                               net_amount, pay_fx_rate, received_krw, currency_code, date, memo, source)
        SELECT ${userId}, ${accountId}, ${holdingId}, ${b.legacy}::int, ${b.amountDec}::numeric, ${b.basis},
               ${b.gross}::numeric, ${b.tax}::numeric, ${b.net}::numeric, ${payFx.payFxRate}::numeric, ${payFx.receivedKrw}::numeric,
               ${currencyCode}, ${date}::date, ${memo}, ${DIVIDEND_SOURCE.manual}
        FROM cnt WHERE cnt.n = 0
        RETURNING id
      )
      SELECT (SELECT id FROM upd UNION ALL SELECT id FROM ins LIMIT 1) AS id
    `,
  ])) as Record<string, unknown>[][];
  const id = results[1]?.[0]?.id;
  if (!id) {
    return {
      kind: "conflict",
      message: "같은 종목·같은 날짜의 배당 기록이 여러 건이라 어느 것을 덮어쓸지 알 수 없습니다. 고칠 기록을 골라 수정해 주세요.",
    };
  }
  return { kind: "created", id: String(id) };
}

/** mode "add" 와 같은 규칙(addDividend) — 같은 requestKey 재전송은 처음 만든 행을 돌려준다. */
async function addBreakdown(
  input: BreakdownWrite,
  requestKey: string
): Promise<{ kind: "created" | "replayed"; id: string } | { kind: "conflict"; message: string }> {
  const { userId, accountId, holdingId, date, memo, breakdown: b, payFx, currencyCode } = input;
  const [inserted] = await sql`
    INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, amount_basis, gross_amount, withholding_tax,
                           net_amount, pay_fx_rate, received_krw, currency_code, date, memo, source, source_key)
    VALUES (${userId}, ${accountId}, ${holdingId}, ${b.legacy}::int, ${b.amountDec}::numeric, ${b.basis},
            ${b.gross}::numeric, ${b.tax}::numeric, ${b.net}::numeric, ${payFx.payFxRate}::numeric, ${payFx.receivedKrw}::numeric,
            ${currencyCode}, ${date}::date, ${memo}, ${DIVIDEND_SOURCE.manual}, ${requestKey})
    ON CONFLICT (holding_id, source, source_key) WHERE source_key IS NOT NULL DO NOTHING
    RETURNING id
  `;
  if (inserted) return { kind: "created", id: String(inserted.id) };
  const [existing] = await sql`
    SELECT id FROM dividends
    WHERE holding_id = ${holdingId} AND source = ${DIVIDEND_SOURCE.manual} AND source_key = ${requestKey} AND user_id = ${userId}
  `;
  if (!existing) return { kind: "conflict", message: "같은 요청이 처리 중입니다. 잠시 후 다시 시도해 주세요." };
  return { kind: "replayed", id: String(existing.id) };
}

async function patchBreakdown(userId: string, accountId: string, id: string, body: Record<string, unknown>) {
  if (body.amount !== undefined) {
    return NextResponse.json({ error: "amount 와 세전·세후 금액을 함께 보낼 수 없습니다." }, { status: 400 });
  }
  const [current] = await sql`
    SELECT d.currency_code, (d.currency_code = mc_legacy_currency_code()) AS legacy, cur.minor_unit
    FROM dividends d JOIN currencies cur ON cur.code = d.currency_code
    WHERE d.id = ${id} AND d.user_id = ${userId} AND d.account_id = ${accountId}
  `;
  if (!current) return NextResponse.json({ error: "배당 기록을 찾을 수 없습니다." }, { status: 404 });
  const currency = readHoldingCurrency(current);
  if (!currencyEchoMatches(body.currency, currency)) {
    return NextResponse.json({ error: LEGACY_CLIENT_FOREIGN_MESSAGE, code: "currency_required" }, { status: 409 });
  }
  let date: string | null = null;
  if (body.date !== undefined) {
    const dateCheck = checkRecordDate(body.date);
    if (!dateCheck.ok) return NextResponse.json({ error: dateCheck.error }, { status: 400 });
    date = dateCheck.date;
  }
  const memoGiven = body.memo !== undefined;
  if (memoGiven && body.memo !== null && typeof body.memo !== "string") {
    return NextResponse.json({ error: "메모는 문자열이어야 합니다." }, { status: 400 });
  }
  const memo = typeof body.memo === "string" && body.memo.trim() ? body.memo : null;
  if (memo && memo.length > MAX_MEMO_LENGTH) {
    return NextResponse.json({ error: `메모는 ${MAX_MEMO_LENGTH}자 이하여야 합니다.` }, { status: 400 });
  }
  const tripleGiven = TRIPLE_KEYS.some((key) => body[key] !== undefined);
  let b: Breakdown | null = null;
  let payFx: ReturnType<typeof parsePayFx>;
  try {
    if (tripleGiven) b = parseBreakdown(body, currency);
    payFx = parsePayFx(body, currency);
  } catch (error) {
    if (error instanceof InputError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
  const payGiven = body.payFxRate !== undefined;
  const receivedGiven = body.receivedKrw !== undefined;
  if (!tripleGiven && !payGiven && !receivedGiven && !date && !memoGiven) {
    return NextResponse.json({ error: "바꿀 값이 필요합니다." }, { status: 400 });
  }

  // 옛 amount: 원화 행은 새 금액(nextAmount)의 L(e), 외화 행은 예전처럼 세 값을 주면 NULL(b.legacy), 아니면 그대로
  const nextAmount = () => sql`CASE WHEN ${tripleGiven}::boolean THEN ${b?.amountDec ?? null}::numeric ELSE amount_dec END`;
  const legacyBreakdownAmount = () => sql`CASE WHEN currency_code = mc_legacy_currency_code() THEN ${legacyInt(nextAmount())}
                                               WHEN ${tripleGiven}::boolean THEN NULL ELSE amount END`;
  const rows = await withDividendSchema((ready) => {
    if (!ready) return Promise.resolve([] as Record<string, unknown>[]);
    return sql`
      UPDATE dividends
      SET amount = ${legacyBreakdownAmount()},
          amount_dec = ${nextAmount()},
          amount_basis = CASE WHEN ${tripleGiven}::boolean THEN ${b?.basis ?? null} ELSE amount_basis END,
          gross_amount = CASE WHEN ${tripleGiven}::boolean THEN ${b?.gross ?? null}::numeric ELSE gross_amount END,
          withholding_tax = CASE WHEN ${tripleGiven}::boolean THEN ${b?.tax ?? null}::numeric ELSE withholding_tax END,
          net_amount = CASE WHEN ${tripleGiven}::boolean THEN ${b?.net ?? null}::numeric ELSE net_amount END,
          pay_fx_rate = CASE WHEN ${payGiven}::boolean THEN ${payFx.payFxRate}::numeric ELSE pay_fx_rate END,
          received_krw = CASE WHEN ${receivedGiven}::boolean THEN ${payFx.receivedKrw}::numeric ELSE received_krw END,
          date = COALESCE(${date}::date, date),
          memo = CASE WHEN ${memoGiven}::boolean THEN ${memo} ELSE memo END,
          source = CASE WHEN source = ${DIVIDEND_SOURCE.autoEtf}
                         AND (${date}::date IS DISTINCT FROM NULL AND ${date}::date <> date
                              OR ${tripleGiven}::boolean AND ${b?.amountDec ?? null}::numeric <> amount_dec)
                        THEN ${DIVIDEND_SOURCE.manual} ELSE source END,
          source_key = CASE WHEN source = ${DIVIDEND_SOURCE.autoEtf}
                         AND (${date}::date IS DISTINCT FROM NULL AND ${date}::date <> date
                              OR ${tripleGiven}::boolean AND ${b?.amountDec ?? null}::numeric <> amount_dec)
                        THEN NULL ELSE source_key END
      WHERE id = ${id} AND user_id = ${userId} AND account_id = ${accountId}
      RETURNING id
    `;
  });
  if (!rows[0]) return NextResponse.json({ error: "배당 기록을 찾을 수 없습니다." }, { status: 404 });
  return NextResponse.json(await readBreakdownRow(id, userId));
}
