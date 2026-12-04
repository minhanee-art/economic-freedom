// 배당금 배치 저장 API — 분배금 자동 조회에서 사용. 같은 종목·같은 기준일의 자동 조회 결과는 한 건으로 유지한다
// (다시 조회해 넣어도 중복이 생기지 않고 금액이 갱신된다 — src/lib/dividend-write.ts).
import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { toDecimalString } from "@/lib/money";
import { autoEtfDividendKey, DIVIDEND_SOURCE, dividendSourceKeysReady } from "@/lib/dividend-write";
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
    return NextResponse.json({ inserted: 0, updated: 0 });
  }
  // 입력 검증 — 비정상 amount/date로 인한 비-JSON 500·INTEGER 오버플로 방지
  for (const it of items) {
    const amount = Number(it?.amount);
    if (!it?.holdingId || !it?.date || typeof it.date !== "string" || !Number.isFinite(amount) || amount < 0 || amount > 2_147_483_647) {
      return NextResponse.json({ error: "유효하지 않은 배당 항목이 있습니다." }, { status: 400 });
    }
  }

  // holding이 실제로 이 사용자 소유인지 검증
  const holdingIds = [...new Set(items.map((i) => i.holdingId))];
  const ownedHoldings = await sql`
    SELECT id FROM holdings WHERE id = ANY(${holdingIds}::uuid[]) AND user_id = ${session.userId} AND account_id = ${accountId}
  `;
  const ownedSet = new Set(ownedHoldings.map((h) => h.id));

  const validItems = items.filter((i) => ownedSet.has(i.holdingId));
  if (validItems.length === 0) return NextResponse.json({ inserted: 0, updated: 0 });

  // 금액은 옛 INTEGER 컬럼(amount)과 새 NUMERIC 컬럼(amount_dec)에 같은 값(문자열 하나)을 쓴다.
  // 검증은 예전 그대로다 — 정수가 아닌 금액은 예전처럼 INTEGER 컬럼에서 거절된다.
  const values = validItems.map((item) => toDecimalString(Number(item.amount)));

  if (!(await dividendSourceKeysReady())) {
    // 0002 적용 전: 예전 방식 — 같은 (종목, 날짜)는 UNIQUE 라 덮어쓴다.
    const existing = await sql`
      SELECT holding_id, date::text AS date FROM dividends
      WHERE user_id = ${session.userId} AND account_id = ${accountId} AND holding_id = ANY(${holdingIds}::uuid[])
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
        INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date, memo)
        VALUES (${session.userId}, ${accountId}, ${item.holdingId}, ${values[index]}, ${values[index]}, ${item.date}, ${item.memo})
        ON CONFLICT (holding_id, date) DO UPDATE
          SET amount = EXCLUDED.amount, amount_dec = EXCLUDED.amount_dec, memo = EXCLUDED.memo, account_id = EXCLUDED.account_id
      `)
    );
    return NextResponse.json({ inserted, updated });
  }

  // 0002 적용 후: 자동 조회 결과는 (종목, 출처 auto_etf, 키 = 기준일)로 한 건이다. 다시 넣으면 그 행을 갱신한다.
  // 0002 이전 행(source NULL — 예전에는 같은 날 한 건만 있었다)이 같은 종목·같은 날에 있으면 예전처럼 그 행을 갱신하고
  // 자동 조회 키를 붙인다. 그 밖의 행(같은 날의 단건 입력·가져오기)은 건드리지 않는다.
  // 문장마다 갱신(updated)·새 행(inserted) 수를 돌려준다. 같은 키가 동시에 들어오면 유니크 인덱스가 한 건으로 합친다.
  const results = (await sql.transaction(
    validItems.map((item, index) => {
      const key = autoEtfDividendKey(item.date);
      return sql`
        WITH target AS (
          SELECT id FROM dividends
          WHERE holding_id = ${item.holdingId} AND date = ${item.date}::date
            AND ((source = ${DIVIDEND_SOURCE.autoEtf} AND source_key = ${key}) OR source IS NULL)
          ORDER BY (source IS NULL), created_at, id
          LIMIT 1
          FOR UPDATE
        ),
        upd AS (
          UPDATE dividends d
          SET amount = ${values[index]}::int, amount_dec = ${values[index]}::numeric, memo = ${item.memo},
              account_id = ${accountId}, source = ${DIVIDEND_SOURCE.autoEtf}, source_key = ${key}
          FROM target WHERE d.id = target.id
          RETURNING d.id
        ),
        ins AS (
          INSERT INTO dividends (user_id, account_id, holding_id, amount, amount_dec, date, memo, source, source_key)
          SELECT ${session.userId}, ${accountId}, ${item.holdingId}, ${values[index]}::int, ${values[index]}::numeric,
                 ${item.date}::date, ${item.memo}, ${DIVIDEND_SOURCE.autoEtf}, ${key}
          WHERE NOT EXISTS (SELECT 1 FROM target)
          ON CONFLICT (holding_id, source, source_key) WHERE source_key IS NOT NULL
          DO UPDATE SET amount = EXCLUDED.amount, amount_dec = EXCLUDED.amount_dec, memo = EXCLUDED.memo,
                        account_id = EXCLUDED.account_id
          RETURNING (xmax = 0) AS fresh
        )
        SELECT (SELECT COUNT(*) FROM ins WHERE fresh)::int AS inserted,
               ((SELECT COUNT(*) FROM upd) + (SELECT COUNT(*) FROM ins WHERE NOT fresh))::int AS updated
      `;
    })
  )) as Record<string, unknown>[][];
  let inserted = 0;
  let updated = 0;
  for (const rows of results) {
    inserted += Number(rows[0]?.inserted ?? 0);
    updated += Number(rows[0]?.updated ?? 0);
  }
  return NextResponse.json({ inserted, updated });
}
