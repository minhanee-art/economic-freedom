// verify-migration.sh (마) 단계 — 마이그레이션을 적용한 "기존 데이터 복제본"에서 실제 API 라우트 핸들러를 호출해
// 옛 코드가 옛 INTEGER 컬럼만 써도 새 NUMERIC 컬럼이 따라가는지 확인한다. 라우트의 SQL 을 그대로 실행한다.
//   - 충돌을 일으키는 upsert: 보유 중복 코드(409), 배당 같은 날 두 번(덮어쓰기)·0002 뒤 mode add, 가져오기 재실행
//   - 매수(일괄)·즉시 매수·평균원가 매도·평단 수정·현재가 수정·매수 기록 삭제·가져오기(import)
//   - danger 초기화(매수 기록 전체·배당 전체), 자녀 보유 추가·수정
//   - 계좌 삭제 CASCADE(계좌 삭제 라우트는 없어 DB 의 DELETE 로), 회원 탈퇴(DELETE /api/me) CASCADE
// 단계마다 "새 컬럼 = 옛 컬럼", "지어낸 값 없음", "고아 행 없음"을 확인한다.
// 직접 실행하지 않는다: verify-migration.sh 가 마이그레이션한 DB 의 사본을 TEST_DATABASE_URL 로 넘긴다.
import assert from "node:assert/strict";
import test, { after, before, mock } from "node:test";

import { authRequest } from "@/test/api-helpers";
import { createPgTestDb, type PgTestDb } from "@/test/pg-sql";

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString ? false : "TEST_DATABASE_URL 없음 — scripts/verify-migration.sh 가 실행한다";

// seed-legacy.sql 의 고정 id
const PARENT = "a0000000-0000-4000-8000-000000000001";
const GOOGLE = "a0000000-0000-4000-8000-000000000002";
const ACC_MAIN = "b0000000-0000-4000-8000-000000000011";
const ACC_PENSION = "b0000000-0000-4000-8000-000000000012";
const ACC_SPOUSE = "b0000000-0000-4000-8000-000000000013";
const KODEX = "c0000000-0000-4000-8000-000000000101";
const AAPL = "c0000000-0000-4000-8000-000000000102";
const RECORD_2 = "e0000000-0000-4000-8000-000000000002";
const CHILD_1 = "94000000-0000-4000-8000-000000000001";
const CHILD_HOLDING_1 = "96000000-0000-4000-8000-000000000001";

const session = { userId: null as string | null };
mock.module("@/lib/session", {
  namedExports: {
    getSession: async () => (session.userId ? { userId: session.userId } : null),
    getBearerSession: async () => null,
    getRequestSession: async () => (session.userId ? { userId: session.userId, source: "cookie" as const } : null),
    clearSessionCookie: (res: { cookies: { set: (n: string, v: string, o: object) => void } }) =>
      res.cookies.set("pension-session", "", { maxAge: 0, path: "/" }),
  },
});
mock.module("@/lib/rate-limit", {
  namedExports: { authRateLimit: async () => true, clientIp: () => "127.0.0.1" },
});

let db: PgTestDb;

const PAIRS: Record<string, [string, string][]> = {
  holdings: [["shares", "shares_dec"], ["current_price", "current_price_dec"]],
  cost_basis: [["total_cost", "total_cost_dec"], ["total_shares", "total_shares_dec"]],
  purchase_records: [["total_spent", "total_spent_dec"]],
  purchase_items: [["quantity", "quantity_dec"], ["price_at_purchase", "price_dec"], ["cost", "amount_dec"]],
  sell_items: [["quantity", "quantity_dec"], ["price", "price_dec"]],
  dividends: [["amount", "amount_dec"]],
  child_holdings: [["shares", "shares_dec"], ["avg_price", "avg_price_dec"], ["current_price", "current_price_dec"]],
  portfolio_value_snapshots: [["total_value", "total_value_dec"], ["total_cost", "total_cost_dec"]],
};
const MUST_BE_NULL: Record<string, string[]> = {
  holdings: ["instrument_id"],
  cost_basis: ["total_settled_krw"],
  purchase_items: ["fx_rate", "fx_rate_id", "settled_krw", "fee", "fx_source"],
  // 이중 기록(PR2)부터 새 매도 행은 체결금액(amount_dec)과 줄인 원가(removed_cost_dec)를 남긴다 — 아래에서 따로 본다.
  // 실제 결제액 합을 모르므로 줄인 결제액(removed_cost_krw)은 NULL 이어야 한다.
  sell_items: ["fx_rate", "fx_rate_id", "settled_krw", "fee", "fx_source", "removed_cost_krw", "tax"],
  dividends: ["gross_amount", "withholding_tax", "net_amount", "pay_fx_rate", "pay_fx_rate_id", "received_krw"],
  child_holdings: ["instrument_id"],
};

async function count(text: string, values: unknown[] = []): Promise<number> {
  const { rows } = await db.pool.query(text, values);
  return Number(rows[0].n);
}

/** 단계마다 부르는 불변식 검사 */
async function assertInvariants(step: string) {
  for (const [table, pairs] of Object.entries(PAIRS)) {
    const cond = pairs.map(([o, n]) => `${n} IS DISTINCT FROM ${o}::numeric`).join(" OR ");
    assert.equal(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE ${cond}`), 0, `${step}: ${table} 새 컬럼 ≠ 옛 컬럼`);
    assert.equal(
      await count(`SELECT COUNT(*) AS n FROM ${table} WHERE currency_code IS DISTINCT FROM mc_legacy_currency_code()`),
      0,
      `${step}: ${table} 통화`
    );
  }
  for (const [table, columns] of Object.entries(MUST_BE_NULL)) {
    const cond = columns.map((c) => `${c} IS NOT NULL`).join(" OR ");
    assert.equal(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE ${cond}`), 0, `${step}: ${table} 지어낸 값`);
  }
  assert.equal(await count("SELECT COUNT(*) AS n FROM dividends WHERE amount_basis <> 'unknown'"), 0, `${step}: amount_basis`);
  // 매도 행의 체결금액은 수량 × 단가(옛 행은 NULL), 제거 원가는 0 이상이고 체결금액과 함께 생긴다
  assert.equal(
    await count("SELECT COUNT(*) AS n FROM sell_items WHERE amount_dec IS NOT NULL AND amount_dec <> quantity::numeric * price"),
    0,
    `${step}: sell_items 체결금액`
  );
  assert.equal(
    await count("SELECT COUNT(*) AS n FROM sell_items WHERE removed_cost_dec < 0 OR (removed_cost_dec IS NOT NULL AND amount_dec IS NULL)"),
    0,
    `${step}: sell_items 제거 원가`
  );
}

const withAccount = (accountId: string) => ({ "x-portfolio-account-id": accountId });

before(async () => {
  if (!connectionString) return;
  db = await createPgTestDb(connectionString);
  mock.module("@/lib/db", { namedExports: { sql: db.sql } });
});

after(async () => {
  if (db) await db.pool.end();
});

test("실제 라우트로 쓴 뒤에도 새 컬럼 = 옛 컬럼", { skip }, async () => {
  await assertInvariants("시작");
  session.userId = PARENT;
  const holdings = await import("@/app/api/holdings/route");
  const trades = await import("@/app/api/trades/route");
  const purchases = await import("@/app/api/purchases/route");
  const purchaseItem = await import("@/app/api/purchases/[id]/route");
  const dividends = await import("@/app/api/dividends/route");
  const importRoute = await import("@/app/api/import/route");
  const dangerPurchases = await import("@/app/api/danger/purchases/route");
  const dangerDividends = await import("@/app/api/danger/dividends/route");
  const childHoldings = await import("@/app/api/children/[id]/holdings/route");
  const childHolding = await import("@/app/api/children/[id]/holdings/[hid]/route");

  const call = async (label: string, promise: Promise<Response>, expected: number) => {
    const response = await promise;
    assert.equal(response.status, expected, `${label}: ${await response.clone().text()}`);
    await assertInvariants(label);
    return response;
  };
  const post = (url: string, body: unknown, accountId = ACC_MAIN) =>
    authRequest("POST", { url: `https://pension.test${url}`, body, headers: withAccount(accountId) });

  // 보유 추가 + 같은 코드 중복(UNIQUE 충돌 → 409, 트랜잭션 전체 되돌림)
  const created = await call("보유 추가", holdings.POST(post("/api/holdings", { code: "VTI", name: "VTI(원화)", category: "해외주식", shares: 4, avg_price: 300000, current_price: 310000 })), 201);
  const vti = ((await created.json()) as { id: string }).id;
  await call("보유 중복 코드", holdings.POST(post("/api/holdings", { code: "069500", name: "dup", category: "국내주식", shares: 1, avg_price: 1 })), 409);

  // 매수(일괄)·즉시 매수·평균원가 매도·평단/수량 수정·현재가 수정
  const batch = { date: "2026-12-01", items: [{ holdingId: KODEX, quantity: 3, price: 41000, cost: 123000 }, { holdingId: vti, quantity: 1, price: 305000, cost: 305000 }] };
  const first = await call("매수 일괄", purchases.POST(post("/api/purchases", batch)), 201);
  // 매수 기록 하나 삭제(보유 수량·원가 되돌림). 라우트는 뒤에 다른 거래가 있어 정확히 되돌릴 수 없으면 409 로 거절하므로
  // 방금 만든 기록을 바로 지운다.
  const recordId = ((await first.json()) as { recordId: string }).recordId;
  await call("매수 기록 삭제", purchaseItem.DELETE(authRequest("DELETE", { url: `https://pension.test/api/purchases/${recordId}`, headers: withAccount(ACC_MAIN) }), { params: Promise.resolve({ id: recordId }) }), 200);
  await call("매수 일괄 다시", purchases.POST(post("/api/purchases", batch)), 201);
  await call("즉시 매수", trades.POST(post("/api/trades", { holdingId: KODEX, action: "buy", quantity: 2, price: 41100 })), 200);
  await call("평균원가 매도", trades.POST(post("/api/trades", { holdingId: KODEX, action: "sell", quantity: 7, price: 42000 })), 200);
  await call("평단·수량 수정", holdings.PATCH(authRequest("PATCH", { url: "https://pension.test/api/holdings", body: { id: AAPL, shares: 5, avg_price: 231234 }, headers: withAccount(ACC_MAIN) })), 200);
  await call("현재가 수정", holdings.PATCH(authRequest("PATCH", { url: "https://pension.test/api/holdings", body: { id: vti, current_price: 312345 }, headers: withAccount(ACC_MAIN) })), 200);

  // 배당 같은 날 두 번(옵션 없는 POST — 배포된 앱 방식) — 0002 전후 모두 덮어쓰기. 0002 뒤에는 mode "add" 로만 같은 날 추가.
  const after0002 = (await count("SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_name = 'dividends' AND column_name = 'source_key'")) === 1;
  await call("배당 저장", dividends.POST(post("/api/dividends", { holdingId: KODEX, amount: 4000, date: "2026-11-30" })), 201);
  await call("배당 같은 날 덮어쓰기", dividends.POST(post("/api/dividends", { holdingId: KODEX, amount: 4100, date: "2026-11-30" })), 201);
  assert.equal(await count("SELECT COUNT(*) AS n FROM dividends WHERE holding_id = $1 AND date = '2026-11-30' AND amount_dec = 4100", [KODEX]), 1);
  assert.equal(await count("SELECT COUNT(*) AS n FROM dividends WHERE holding_id = $1 AND date = '2026-11-30'", [KODEX]), 1);
  if (after0002) {
    const add = { holdingId: KODEX, amount: 900, date: "2026-11-30", mode: "add", requestKey: "verify-add-1" };
    await call("같은 날 추가(mode add)", dividends.POST(post("/api/dividends", add)), 201);
    await call("같은 요청 키 재전송", dividends.POST(post("/api/dividends", add)), 200);
    assert.equal(await count("SELECT COUNT(*) AS n FROM dividends WHERE holding_id = $1 AND date = '2026-11-30'", [KODEX]), 2);
  }

  // 정확히 되돌릴 수 없는 옛 기록(뒤에 매수·매도가 있음)은 409 로 거절하고 아무것도 바꾸지 않는다
  await call("매수 기록 삭제 거절", purchaseItem.DELETE(authRequest("DELETE", { url: `https://pension.test/api/purchases/${RECORD_2}`, headers: withAccount(ACC_MAIN) }), { params: Promise.resolve({ id: RECORD_2 }) }), 409);

  // 가져오기: 기존 종목 매수·새 종목 매수·매도·배당, 같은 내용 재실행(중복 건너뜀)
  const importBody = {
    items: [
      { date: "2026-10-01", code: "069500", name: "KODEX 200", type: "매수", qty: 4, price: 39000, amount: 156000 },
      { date: "2026-10-02", code: "SPLG", name: "SPLG(원화)", type: "매수", qty: 10, price: 90000, amount: 900000 },
      { date: "2026-10-03", code: "SPLG", name: "SPLG(원화)", type: "매도", qty: 3, price: 91000, amount: 273000 },
      { date: "2026-10-04", code: "SPLG", name: "SPLG(원화)", type: "배당", qty: 0, price: 0, amount: 1500 },
    ],
  };
  await call("가져오기", importRoute.POST(post("/api/import", importBody)), 200);
  await call("가져오기 재실행", importRoute.POST(post("/api/import", importBody)), 200);

  // 자녀 보유 추가·수정
  await call("자녀 보유 추가", childHoldings.POST(post(`/api/children/${CHILD_1}/holdings`, { code: "SCHD", name: "SCHD(원화)", shares: 3, avgPrice: 27000, currentPrice: 27500 }), { params: Promise.resolve({ id: CHILD_1 }) }), 201);
  await call("자녀 보유 수정", childHolding.PATCH(authRequest("PATCH", { url: "https://pension.test/x", body: { shares: 410, avgPrice: 35100, currentPrice: 41500 } }), { params: Promise.resolve({ id: CHILD_1, hid: CHILD_HOLDING_1 }) }), 200);

  // danger 초기화(연금 계좌): 매수 기록 전체 삭제 + 원가 삭제 + 수량 0
  await call("매수 기록 전체 초기화", dangerPurchases.DELETE(authRequest("DELETE", { url: "https://pension.test/api/danger/purchases", headers: withAccount(ACC_PENSION) })), 200);
  assert.equal(await count("SELECT COUNT(*) AS n FROM holdings WHERE account_id = $1 AND shares_dec <> 0", [ACC_PENSION]), 0);
  await call("배당 전체 초기화", dangerDividends.DELETE(authRequest("DELETE", { url: "https://pension.test/api/danger/dividends", headers: withAccount(ACC_PENSION) })), 200);

  // 계좌 삭제 CASCADE — 삭제 라우트가 없으므로 DB 의 FK CASCADE 를 직접 확인
  await db.pool.query("DELETE FROM portfolio_accounts WHERE id = $1", [ACC_SPOUSE]);
  await assertInvariants("계좌 삭제");
  for (const table of ["holdings", "cost_basis", "sell_items", "portfolio_value_snapshots"]) {
    assert.equal(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE account_id = $1`, [ACC_SPOUSE]), 0, `계좌 삭제 뒤 ${table} 남음`);
  }

  // 회원 탈퇴(Google 전용 계정) — 새 표 행도 함께 지워지는지 보려고 예수금·스냅샷 환율 연결을 먼저 만든다
  await db.pool.query(
    "INSERT INTO cash_ledger_entries (user_id, account_id, currency_code, entry_date, kind, amount) SELECT $1, id, 'KRW', '2026-12-01', 'deposit', 1000 FROM portfolio_accounts WHERE user_id = $1",
    [GOOGLE]
  );
  session.userId = GOOGLE;
  const me = await import("@/app/api/me/route");
  await call("회원 탈퇴", me.DELETE(authRequest("DELETE", { url: "https://pension.test/api/me", body: { confirmEmail: "google@verify.local" } })), 200);
  for (const table of ["holdings", "cost_basis", "purchase_records", "sell_items", "dividends", "portfolio_value_snapshots", "cash_ledger_entries", "portfolio_accounts"]) {
    assert.equal(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = $1`, [GOOGLE]), 0, `탈퇴 뒤 ${table} 남음`);
  }
  assert.equal(
    await count("SELECT COUNT(*) AS n FROM purchase_items pi LEFT JOIN purchase_records pr ON pr.id = pi.record_id WHERE pr.id IS NULL"),
    0,
    "고아 매수 항목"
  );
  // 다른 사용자 데이터는 그대로 있고 여전히 불변식을 지킨다
  assert.ok((await count("SELECT COUNT(*) AS n FROM holdings WHERE user_id = $1", [PARENT])) > 0);
});
