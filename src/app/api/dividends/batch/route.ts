// 배당금 배치 저장 API — 분배금 자동 조회에서 사용. 같은 종목·같은 기준일의 자동 조회 결과는 한 건으로 유지한다
// (다시 조회해 넣어도 중복이 생기지 않고 금액이 갱신된다 — src/lib/dividend-write.ts).
// 응답: { inserted, updated } 는 예전 그대로, skipped = 같은 날 다른 출처 배당이 있어 건너뛴 건수(새 필드).
import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { toDecimalString } from "@/lib/money";
import { autoEtfDividendKey, DIVIDEND_SOURCE, withDividendSchema } from "@/lib/dividend-write";
import { deadlockResponse, isDeadlock, withDeadlockRetry } from "@/lib/db-retry";
import { getRequestSession } from "@/lib/session";
import { selectRequestAccount } from "@/lib/account-selection";

interface BatchItem {
  holdingId: string;
  amount: number;
  date: string;
  memo: string;
}

export async function POST(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const selected = await selectRequestAccount(request, session.userId);
  if (!selected.ok) return selected.response;
  const accountId = selected.accountId;

  const body = (await request.json().catch(() => null)) as { items?: BatchItem[] } | null;
  const items = body?.items;
  if (!Array.isArray(items) || items.length === 0) {
    return NextResponse.json({ inserted: 0, updated: 0, skipped: 0 });
  }
  // 입력 검증 — 비정상 amount/date로 인한 비-JSON 500 방지. 금액은 0 이상 int4 이하(D12 — PR-5 까지 유지).
  // 정수 검사는 저장 대상 항목만 본다(아래 — 건너뛰는 외화·남의 보유 항목은 예전처럼 거절 사유가 아니다).
  for (const it of items) {
    const amount = Number(it?.amount);
    if (!it?.holdingId || !it?.date || typeof it.date !== "string" || !Number.isFinite(amount) || amount < 0 || amount > 2_147_483_647) {
      return NextResponse.json({ error: "유효하지 않은 배당 항목이 있습니다." }, { status: 400 });
    }
  }

  // holding이 실제로 이 사용자 소유인지 검증. 분배금 자동 조회는 국내 ETF 출처(원화 정수)라 외화 보유는 받지 않는다
  // (소유하지 않은 종목처럼 건너뛴다 — 원화 금액이 외화 배당으로 저장되지 않게).
  const holdingIds = [...new Set(items.map((i) => i.holdingId))];
  const ownedHoldings = await sql`
    SELECT id FROM holdings WHERE id = ANY(${holdingIds}::uuid[]) AND user_id = ${session.userId} AND account_id = ${accountId}
      AND currency_code = mc_legacy_currency_code()
  `;
  const ownedSet = new Set(ownedHoldings.map((h) => h.id));

  const validItems = items.filter((i) => ownedSet.has(i.holdingId));
  if (validItems.length === 0) return NextResponse.json({ inserted: 0, updated: 0, skipped: 0 });
  // 저장 대상(원화 보유) 항목의 금액은 정수만 받는다. 예전에는 옛 INTEGER 컬럼(amount) 캐스트 오류(500)가 대신 막았다 —
  // 옛 컬럼을 쓰지 않으므로 여기서 400 으로 거절한다(원화 amount_dec 에 소수가 들어가지 않게). 건너뛰는 항목은 예전처럼 보지 않는다.
  if (validItems.some((item) => !Number.isInteger(Number(item.amount)))) {
    return NextResponse.json({ error: "유효하지 않은 배당 항목이 있습니다." }, { status: 400 });
  }

  // 금액은 새 NUMERIC 컬럼(amount_dec)에만 쓴다(옛 INTEGER 컬럼 amount 는 쓰지 않는다).
  const values = validItems.map((item) => toDecimalString(Number(item.amount)));

  try {
    const result = await withDeadlockRetry(() =>
      withDividendSchema((ready) => (ready ? saveKeyed(session.userId, accountId, validItems, values) : saveLegacy(session.userId, accountId, holdingIds, validItems, values)))
    );
    return NextResponse.json(result);
  } catch (err) {
    if (isDeadlock(err)) return deadlockResponse();
    throw err;
  }
}

type BatchResult = { inserted: number; updated: number; skipped: number };

/** 0002 적용 전: 예전 방식 — 같은 (종목, 날짜)는 UNIQUE 라 덮어쓴다. */
async function saveLegacy(
  userId: string, accountId: string, holdingIds: string[], validItems: BatchItem[], values: string[]
): Promise<BatchResult> {
  const existing = await sql`
    SELECT holding_id, date::text AS date FROM dividends
    WHERE user_id = ${userId} AND account_id = ${accountId} AND holding_id = ANY(${holdingIds}::uuid[])
  `;
  const existingSet = new Set(existing.map((e) => `${e.holding_id}|${e.date}`));
  let inserted = 0;
  let updated = 0;
  for (const item of validItems) {
    if (existingSet.has(`${item.holdingId}|${item.date}`)) updated++;
    else inserted++;
  }
  await sql.transaction(
    validItems.map((item, index) => sql`
      INSERT INTO dividends (user_id, account_id, holding_id, amount_dec, date, memo)
      VALUES (${userId}, ${accountId}, ${item.holdingId}, ${values[index]}, ${item.date}, ${item.memo})
      ON CONFLICT (holding_id, date) DO UPDATE
        SET amount_dec = EXCLUDED.amount_dec, memo = EXCLUDED.memo, account_id = EXCLUDED.account_id
    `)
  );
  return { inserted, updated, skipped: 0 };
}

/**
 * 0002 적용 후: 자동 조회 결과는 (종목, 출처 auto_etf, 키 = 기준일)로 한 건이다. 다시 넣으면 그 행을 갱신한다.
 * 그 행이 없고 같은 종목·같은 날에 다른 출처 행(출처 모름·수동·가져오기)이 있으면 그 행을 덮어쓰지도, 자동 조회 행으로
 * 바꾸지도 않고 건너뛴다(skipped) — 출처가 다른 같은 날 배당은 사람이 확인한다.
 * 같은 키가 동시에 들어오면 유니크 인덱스가 한 건으로 합친다.
 * 항목마다 먼저 자동 조회 행을 잠그는 문장을 따로 실행하고, 판단·쓰기 문장은 그 뒤 새 스냅샷에서 한다. 한 문장으로 하면
 * 그 행을 수동으로 바꾸는 PATCH 가 커밋되기를 기다리는 동안 문장 시작 시점 스냅샷(아직 자동 조회 행)으로 "다른 출처 행"을
 * 찾게 되어 target·other 가 모두 비고 새 자동 조회 행이 하나 더 생긴다(skipped 0).
 */
async function saveKeyed(userId: string, accountId: string, validItems: BatchItem[], values: string[]): Promise<BatchResult> {
  const results = (await sql.transaction(
    validItems.flatMap((item, index) => {
      const key = autoEtfDividendKey(item.date);
      const lock = sql`
        SELECT id FROM dividends
        WHERE holding_id = ${item.holdingId} AND source = ${DIVIDEND_SOURCE.autoEtf} AND source_key = ${key}
        FOR UPDATE
      `;
      return [lock, sql`
        WITH target AS (
          SELECT id FROM dividends
          WHERE holding_id = ${item.holdingId} AND source = ${DIVIDEND_SOURCE.autoEtf} AND source_key = ${key}
          FOR UPDATE
        ),
        other AS (
          SELECT 1 FROM dividends
          WHERE holding_id = ${item.holdingId} AND date = ${item.date}::date
            AND (source IS NULL OR source <> ${DIVIDEND_SOURCE.autoEtf})
          LIMIT 1
        ),
        upd AS (
          UPDATE dividends d
          SET amount_dec = ${values[index]}::numeric, memo = ${item.memo}, account_id = ${accountId}
          FROM target WHERE d.id = target.id
          RETURNING d.id
        ),
        ins AS (
          INSERT INTO dividends (user_id, account_id, holding_id, amount_dec, date, memo, source, source_key)
          SELECT ${userId}, ${accountId}, ${item.holdingId}, ${values[index]}::numeric,
                 ${item.date}::date, ${item.memo}, ${DIVIDEND_SOURCE.autoEtf}, ${key}
          WHERE NOT EXISTS (SELECT 1 FROM target) AND NOT EXISTS (SELECT 1 FROM other)
          ON CONFLICT (holding_id, source, source_key) WHERE source_key IS NOT NULL
          DO UPDATE SET amount_dec = EXCLUDED.amount_dec, memo = EXCLUDED.memo,
                        account_id = EXCLUDED.account_id
          RETURNING (xmax = 0) AS fresh
        )
        SELECT (SELECT COUNT(*) FROM ins WHERE fresh)::int AS inserted,
               ((SELECT COUNT(*) FROM upd) + (SELECT COUNT(*) FROM ins WHERE NOT fresh))::int AS updated,
               (NOT EXISTS (SELECT 1 FROM target) AND EXISTS (SELECT 1 FROM other))::int AS skipped
      `];
    })
  )) as Record<string, unknown>[][];
  const total: BatchResult = { inserted: 0, updated: 0, skipped: 0 };
  // 결과는 항목마다 [잠금, 쓰기] 두 개 — 쓰기 문장(홀수 번째) 결과만 센다
  for (const rows of results.filter((_, i) => i % 2 === 1)) {
    total.inserted += Number(rows[0]?.inserted ?? 0);
    total.updated += Number(rows[0]?.updated ?? 0);
    total.skipped += Number(rows[0]?.skipped ?? 0);
  }
  return total;
}
