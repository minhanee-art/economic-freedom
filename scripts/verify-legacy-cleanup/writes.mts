// 옛 INTEGER 컬럼 정리 교차 검증 — TREE 의 코드(기준 PR-1 또는 새 PR-3b)로 같은 원화 쓰기 순서를 실행하고, 응답(정규화)을 OUT 에 쓴다.
// scripts/verify-legacy-cleanup/run.sh 가 트리마다 실행한다. 두 트리에 모두 있는 경로·모듈만 쓴다(dual-write·krw-input 은 부르지 않는다).
//   ROUND=1 은 사용자·계좌·자녀를 만들고 시작한다. ROUND=2·3 은 날짜·종목코드를 바꿔 새 보유·기록을 만든다.
//   EXISTING=1 이면 ROUND=1 이 만든 기존 보유·기록·배당 위에 쓴다(existingRows — 롤백 검증의 핵심 상태).
// 기대한 상태 코드와 다르면 즉시 종료 코드 1 로 끝난다.
import { mock } from "node:test";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const TREE = process.env.TREE!;
const OUT = process.env.OUT!;
const ROUND = Number(process.env.ROUND ?? "1");
const u = (p: string) => pathToFileURL(`${TREE}/${p}`).href;
const req = createRequire(`${TREE}/package.json`);

process.env.JWT_SECRET ||= "verify-only-secret";
process.env.FOREIGN_WRITES_ENABLED = "1"; // 원화 세전·세후 배당 경로(§3-3 "세전·세후 PUT")
globalThis.fetch = (async () => {
  throw new Error("verify-legacy-cleanup: offline");
}) as typeof fetch;

const { createPgTestDb } = await import(u("src/test/pg-sql.ts"));
const db = await createPgTestDb(process.env.VLC_DB_URL!);

const U1 = "f1f1f1f1-0000-4000-8000-000000000001";
const ACC = "f1f1f1f1-0000-4000-8000-0000000000a1";
const ACC2 = "f1f1f1f1-0000-4000-8000-0000000000a2";
const CHILD = "f1f1f1f1-0000-4000-8000-0000000000c1";
const state = { accountId: ACC };

mock.module(u("src/lib/db.ts"), { namedExports: { sql: db.sql } });
mock.module(u("src/lib/session.ts"), {
  namedExports: {
    getSession: async () => ({ userId: U1 }),
    getBearerSession: async () => null,
    getRequestSession: async () => ({ userId: U1, source: "cookie" as const }),
  },
});
mock.module(pathToFileURL(req.resolve("next/headers")).href, {
  namedExports: { cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() },
});

const holdingsRoute = await import(u("src/app/api/holdings/route.ts"));
const tradesRoute = await import(u("src/app/api/trades/route.ts"));
const purchasesRoute = await import(u("src/app/api/purchases/route.ts"));
const purchaseDeleteRoute = await import(u("src/app/api/purchases/[id]/route.ts"));
const dividendsRoute = await import(u("src/app/api/dividends/route.ts"));
const batchRoute = await import(u("src/app/api/dividends/batch/route.ts"));
const importRoute = await import(u("src/app/api/import/route.ts"));
const dangerRoute = await import(u("src/app/api/danger/purchases/route.ts"));
const childHoldingsRoute = await import(u("src/app/api/children/[id]/holdings/route.ts"));
const childHoldingRoute = await import(u("src/app/api/children/[id]/holdings/[hid]/route.ts"));
const returns = await import(u("src/lib/portfolio-returns.ts"));

const URL_BASE = "https://pension.test/api";
function request(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-portfolio-account-id": state.accountId };
  if (body !== undefined) headers["content-type"] = "application/json";
  return new Request(`${URL_BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

const responses: Record<string, unknown> = {};
async function call(label: string, promise: Promise<Response>, status: number) {
  const response = await promise;
  const text = await response.text();
  if (response.status !== status) {
    console.error(`${label}: 상태 ${response.status} (기대 ${status}) ${text.slice(0, 300)}`);
    process.exit(1);
  }
  const body = text ? JSON.parse(text) : {};
  responses[label] = body;
  return body as Record<string, unknown>;
}

// ROUND 1→9월, 2→10월, 3→11월, 4→8월(미래 날짜는 거절되므로 12월을 쓰지 않는다)
const day = (n: number) => `2026-${String(8 + (ROUND % 4)).padStart(2, "0")}-${String(n).padStart(2, "0")}`;
const code = (base: string) => `${base}${ROUND}`;

if (ROUND === 1 && process.env.EXISTING !== "1") {
  await db.sql`INSERT INTO users (id, email) VALUES (${U1}, ${"vlc@pension.local"})`;
  await db.sql`INSERT INTO profiles (id, email) VALUES (${U1}, ${"vlc@pension.local"})`;
  await db.sql`INSERT INTO portfolio_accounts (id, user_id, name, display_order) VALUES (${ACC}, ${U1}, ${"내 계좌"}, ${0}), (${ACC2}, ${U1}, ${"초기화 계좌"}, ${1})`;
  await db.sql`INSERT INTO children (id, user_id, name, birth_date) VALUES (${CHILD}, ${U1}, ${"첫째"}, ${"2020-01-01"})`;
}

const holding = async (c: string, shares: number, avg: number, price: number) =>
  String((await call(`보유 추가 ${c}`, holdingsRoute.POST(request("POST", "/holdings", { code: c, name: `종목 ${c}`, category: "국내주식", sub_category: "국내ETF", shares, avg_price: avg, current_price: price })), 201)).id);

async function newRows() {
  const a = await holding(code("A0000"), 10, 1234.6, 1200);
  const b = await holding(code("B0000"), 20, 500, 600);
  const z = await holding(code("Z0000"), 0, 0, 0);
  await call("원화 매수", purchasesRoute.POST(request("POST", "/purchases", { date: day(1), items: [{ holdingId: z, quantity: 3, price: 10_000, cost: 30_015 }, { holdingId: a, quantity: 1, price: 1300, cost: 1300 }] })), 201);
  const recB = String((await call("매수 B", purchasesRoute.POST(request("POST", "/purchases", { date: day(2), items: [{ holdingId: b, quantity: 4, price: 550, cost: 2_200 }] })), 201)).recordId);
  await call("즉시 매수", tradesRoute.POST(request("POST", "/trades", { holdingId: a, action: "buy", quantity: 2, price: 1250.4, date: day(3) })), 200);
  await call("즉시 매도", tradesRoute.POST(request("POST", "/trades", { holdingId: b, action: "sell", quantity: 5, price: 700, date: day(4) })), 200);
  await call("즉시 매도 409", tradesRoute.POST(request("POST", "/trades", { holdingId: b, action: "sell", quantity: 9999, price: 700, date: day(4) })), 409);
  const recZ = String((await call("매수 Z", purchasesRoute.POST(request("POST", "/purchases", { date: day(5), items: [{ holdingId: z, quantity: 1, price: 9_000, cost: 9_000 }] })), 201)).recordId);
  await call("매수 삭제", purchaseDeleteRoute.DELETE(request("DELETE", `/purchases/${recZ}`), { params: Promise.resolve({ id: recZ }) }), 200);
  await call("매수 삭제 409", purchaseDeleteRoute.DELETE(request("DELETE", `/purchases/${recB}`), { params: Promise.resolve({ id: recB }) }), 409);
  const missing = "f1f1f1f1-0000-4000-8000-0000000000ff";
  await call("매수 삭제 404", purchaseDeleteRoute.DELETE(request("DELETE", `/purchases/${missing}`), { params: Promise.resolve({ id: missing }) }), 404);
  const items = [
    { date: day(6), code: code("A0000"), name: "A", type: "매수", qty: 1, price: 1400, amount: 1400 },
    { date: day(6), code: code("N0000"), name: "새 종목", type: "매수", qty: 2, price: 3000, amount: 6000 },
    { date: day(7), code: code("A0000"), name: "A", type: "매수", qty: 1, price: 1500, amount: 1500 },
    { date: day(8), code: code("B0000"), name: "B", type: "매도", qty: 2, price: 800, amount: 1600 },
    { date: day(9), code: code("A0000"), name: "A", type: "배당", qty: 0, price: 0, amount: 700 },
  ];
  await call("가져오기", importRoute.POST(request("POST", "/import", { items })), 200);
  await call("가져오기 다시(중복)", importRoute.POST(request("POST", "/import", { items })), 200);
  await call("평단만 수정", holdingsRoute.PATCH(request("PATCH", "/holdings", { id: a, avg_price: 1111.5 })), 200);
  await call("수량 수정", holdingsRoute.PATCH(request("PATCH", "/holdings", { id: b, shares: 15, avg_price: 550 })), 200);
  await call("현재가", holdingsRoute.PATCH(request("PATCH", "/holdings", { id: a, current_price: 1350.6 })), 200);
  const d1 = String((await call("배당 POST", dividendsRoute.POST(request("POST", "/dividends", { holdingId: a, amount: 1000, date: day(10) })), 201)).id);
  await call("배당 PATCH 금액", dividendsRoute.PATCH(request("PATCH", "/dividends", { id: d1, amount: 1111 })), 200);
  await call("배당 PATCH 날짜", dividendsRoute.PATCH(request("PATCH", "/dividends", { id: d1, date: day(11) })), 200);
  await call("배당 POST 추가", dividendsRoute.POST(request("POST", "/dividends", { holdingId: a, amount: 556, date: day(11), mode: "add", requestKey: `vlc-add-${ROUND}` })), 201);
  await call("배당 batch", batchRoute.POST(request("POST", "/dividends/batch", { items: [{ holdingId: b, amount: 999, date: day(12), memo: "자동조회" }] })), 200);
  const net = String((await call("세전·세후 POST", dividendsRoute.POST(request("POST", "/dividends", { holdingId: b, date: day(13), currency: "KRW", grossAmount: "1500", netAmount: "1268" })), 201)).id);
  await call("세전·세후 PATCH", dividendsRoute.PATCH(request("PATCH", "/dividends", { id: net, currency: "KRW", netAmount: "1300" })), 200);
  const k = String((await call("자녀 추가", childHoldingsRoute.POST(request("POST", `/children/${CHILD}/holdings`, { code: code("K0000"), name: "자녀 종목", shares: 10.6, avgPrice: 50_000.4, currentPrice: 57_000.5 }), { params: Promise.resolve({ id: CHILD }) }), 201)).id);
  await call("자녀 수정", childHoldingRoute.PATCH(request("PATCH", `/children/${CHILD}/holdings/${k}`, { shares: 3.4 }), { params: Promise.resolve({ id: CHILD, hid: k }) }), 200);
  const summary = await returns.getPortfolioReturnSummary(U1, ACC);
  responses["스냅샷"] = { totalValue: summary.totalValue, totalCost: summary.totalCost };
  // 전체 초기화는 다른 계좌에서(기록·원가를 지우므로 위 행들을 남기려고)
  state.accountId = ACC2;
  const e = await holding(code("E0000"), 4, 700, 800);
  await call("초기화 계좌 매수", purchasesRoute.POST(request("POST", "/purchases", { date: day(14), items: [{ holdingId: e, quantity: 1, price: 750, cost: 750 }] })), 201);
  await call("전체 초기화", dangerRoute.DELETE(request("DELETE", "/danger/purchases")), 200);

}

/**
 * EXISTING=1 — ROUND=1 이 만든 기존 보유·기록·배당(코드 끝자리 1) 위에 쓴다. 롤백 검증(run.sh 2단계)에서 0006 이 적용되고
 * PR-3b 가 옛 컬럼을 NULL 로 둔 행이 있는 DB 에 기준 코드(PR-1)와 새 코드(PR-3b)를 각각 같은 순서로 돌려 비교한다.
 * 누적(매수·가져오기)·차감(매도)·되돌림(매수 삭제)·덮어쓰기(배당 POST·batch)·수정(배당·세전세후·평단·수량·현재가·자녀)·
 * 스냅샷 갱신(같은 날)·전체 초기화를 모두 기존 행에 한다. 날짜는 ROUND 로 바꾼다(새로 생기는 기록만).
 */
async function existingRows() {
  const id = async (text: string) => {
    const rows = await db.sql([text] as unknown as TemplateStringsArray);
    if (rows.length !== 1) {
      console.error(`기존 행을 하나로 찾지 못했다(${rows.length}): ${text}`);
      process.exit(1);
    }
    return String(rows[0].id);
  };
  const a = await id("SELECT id FROM holdings WHERE code = 'A00001'");
  const b = await id("SELECT id FROM holdings WHERE code = 'B00001'");
  const z = await id("SELECT id FROM holdings WHERE code = 'Z00001'");
  const k = await id("SELECT id FROM child_holdings WHERE code = 'K00001'");
  const firstBuy = await id(
    "SELECT pr.id FROM purchase_records pr WHERE pr.date = '2026-09-01' AND pr.account_id = 'f1f1f1f1-0000-4000-8000-0000000000a1'"
  );
  const manual = await id(`SELECT id FROM dividends WHERE holding_id = '${a}' AND date = '2026-09-11' AND source = 'manual' AND source_key IS NULL`);
  const net = await id(`SELECT id FROM dividends WHERE holding_id = '${b}' AND date = '2026-09-13'`);
  // 기존 행의 옛 컬럼이 NULL 인지(PR-3b 가 만든 행) — 아니면 이 검증의 전제가 깨진 것
  const [pre] = await db.sql`SELECT (SELECT shares FROM holdings WHERE id = ${a}) AS shares, (SELECT total_spent FROM purchase_records WHERE id = ${firstBuy}) AS spent`;
  if (pre.shares !== null || pre.spent !== null) {
    console.error(`기존 행의 옛 컬럼이 NULL 이 아니다: ${JSON.stringify(pre)}`);
    process.exit(1);
  }
  await call("기존 매수 누적", purchasesRoute.POST(request("POST", "/purchases", { date: day(1), items: [{ holdingId: a, quantity: 2, price: 1300, cost: 2600 }, { holdingId: z, quantity: 1, price: 10_000, cost: 10_000 }] })), 201);
  await call("기존 즉시 매수", tradesRoute.POST(request("POST", "/trades", { holdingId: a, action: "buy", quantity: 1, price: 1333.4, date: day(2) })), 200);
  await call("기존 즉시 매도", tradesRoute.POST(request("POST", "/trades", { holdingId: b, action: "sell", quantity: 3, price: 710, date: day(3) })), 200);
  await call("기존 즉시 매도 409", tradesRoute.POST(request("POST", "/trades", { holdingId: b, action: "sell", quantity: 9999, price: 710, date: day(3) })), 409);
  await call("기존 매수 삭제", purchaseDeleteRoute.DELETE(request("DELETE", `/purchases/${firstBuy}`), { params: Promise.resolve({ id: firstBuy }) }), 200);
  await call("기존 배당 PATCH 금액", dividendsRoute.PATCH(request("PATCH", "/dividends", { id: manual, amount: 2222 })), 200);
  // 같은 날 수동 행이 둘(ROUND 1 의 add 행)이라 날짜를 옮긴 뒤 그 날짜로 덮어쓴다
  await call("기존 배당 PATCH 날짜", dividendsRoute.PATCH(request("PATCH", "/dividends", { id: manual, date: day(7) })), 200);
  await call("기존 배당 POST 덮어쓰기", dividendsRoute.POST(request("POST", "/dividends", { holdingId: a, amount: 3333, date: day(7) })), 201);
  await call("기존 세전·세후 PATCH", dividendsRoute.PATCH(request("PATCH", "/dividends", { id: net, currency: "KRW", grossAmount: "1600", netAmount: "1355" })), 200);
  await call("기존 배당 batch 갱신", batchRoute.POST(request("POST", "/dividends/batch", { items: [{ holdingId: b, amount: 1005, date: "2026-09-12", memo: "자동조회" }] })), 200);
  await call("기존 평단만 수정", holdingsRoute.PATCH(request("PATCH", "/holdings", { id: a, avg_price: 1200.5 })), 200);
  await call("기존 수량 수정", holdingsRoute.PATCH(request("PATCH", "/holdings", { id: b, shares: 11, avg_price: 560 })), 200);
  await call("기존 현재가", holdingsRoute.PATCH(request("PATCH", "/holdings", { id: a, current_price: 1400 })), 200);
  const items = [
    { date: day(4), code: "A00001", name: "A", type: "매수", qty: 2, price: 1450, amount: 2900 },
    { date: day(5), code: "B00001", name: "B", type: "매도", qty: 1, price: 820, amount: 820 },
    { date: day(6), code: "A00001", name: "A", type: "배당", qty: 0, price: 0, amount: 650 },
  ];
  await call("기존 가져오기", importRoute.POST(request("POST", "/import", { items })), 200);
  await call("기존 자녀 수정", childHoldingRoute.PATCH(request("PATCH", `/children/${CHILD}/holdings/${k}`, { avgPrice: 51_000, currentPrice: 58_000 }), { params: Promise.resolve({ id: CHILD, hid: k }) }), 200);
  const summary = await returns.getPortfolioReturnSummary(U1, ACC);
  responses["기존 스냅샷 갱신"] = { totalValue: summary.totalValue, totalCost: summary.totalCost };
  // 교차 검토 3: 건너뛰는 외화 보유 항목의 소수 금액은 거절 사유가 아니다 — 원화 항목만 저장하고 200(두 코드가 같아야 한다)
  const [usd] = await db.sql`
    INSERT INTO holdings (user_id, account_id, code, name, category, sub_category, shares_dec, current_price_dec, currency_code)
    VALUES (${U1}, ${ACC}, ${"U00001"}, ${"외화 보유"}, ${"해외주식"}, ${"해외주식"}, 1, 100, ${"USD"}) RETURNING id
  `;
  await call(
    "기존 배당 batch(원화 + 외화 소수)",
    batchRoute.POST(request("POST", "/dividends/batch", { items: [{ holdingId: b, amount: 1000, date: day(8), memo: "자동조회" }, { holdingId: String(usd.id), amount: 12.5, date: day(8), memo: "자동조회" }] })),
    200
  );
  // 교차 검토 4: 현재가 상한은 반올림한 값으로 본다 — 2147483647.4 는 2147483647 로 저장(두 코드가 같아야 한다)
  await call("기존 현재가(상한 반올림)", holdingsRoute.PATCH(request("PATCH", "/holdings", { id: z, current_price: 2_147_483_647.4 })), 200);
  state.accountId = ACC2;
  await call("기존 전체 초기화", dangerRoute.DELETE(request("DELETE", "/danger/purchases")), 200);
}

if (process.env.EXISTING === "1") await existingRows();
else await newRows();

// 실행마다 달라지는 값(UUID·시각)을 지운다
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TS_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/;
const normalize = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(normalize);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(v as Record<string, unknown>)) {
      if (["created_at", "updated_at"].includes(key)) continue;
      out[key] = normalize(inner);
    }
    return out;
  }
  if (typeof v === "string" && UUID_RE.test(v)) return "<uuid>";
  if (typeof v === "string" && TS_RE.test(v)) return "<ts>";
  return v;
};
writeFileSync(OUT, JSON.stringify(normalize(responses), null, 1));
console.log(`쓰기 ${Object.keys(responses).length}건 (ROUND ${ROUND})`);
await db.pool.end();
