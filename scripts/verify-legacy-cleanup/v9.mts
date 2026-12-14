// 옛 INTEGER 컬럼 정리 교차 검증 — v9 기대값 재검사(계획 §5-5 "v9 기대값 검사", §5-3 롤백 연습의 마지막 확인).
// TREE 의 코드(기준 PR-1 또는 새 코드)로 구버전 앱 v9(4529e59 mobile/src/api/records.ts 의 listPurchases·listDividends)가 읽는
// 목록 응답을 받아, v9 와 같은 변환(Number(...))을 한 값이 DB *_dec 에서 계산한 기대값과 행마다 같은지 본다.
//   기대값: 원화 행 = ROUND_HALF_UP 정수(ROUND(dec)), 외화 행 = Number(null) = 0(지금 계약). 0·null·NaN 으로 조용히 바뀐 원화 값이
//   없어야 한다. DELETE /api/purchases/:id 의 404(없는 기록) 의미도 본다.
// 옛 컬럼이 있든(0006 이전) 없든(0007) 같은 결과여야 한다 — 앱은 옛 컬럼을 읽지 않고 *_dec 에서 옛 필드를 만든다.
// scripts/verify-legacy-cleanup/run.sh 가 트리마다 실행한다. 다르면 종료 코드 1.
import { mock } from "node:test";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const TREE = process.env.TREE!;
const LABEL = process.env.LABEL ?? "v9";
const u = (p: string) => pathToFileURL(`${TREE}/${p}`).href;
const req = createRequire(`${TREE}/package.json`);

process.env.JWT_SECRET ||= "verify-only-secret";
globalThis.fetch = (async () => {
  throw new Error("verify-legacy-cleanup: offline");
}) as typeof fetch;

const { createPgTestDb } = await import(u("src/test/pg-sql.ts"));
const db = await createPgTestDb(process.env.VLC_DB_URL!);

const U1 = "f1f1f1f1-0000-4000-8000-000000000001";
const ACC = "f1f1f1f1-0000-4000-8000-0000000000a1";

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

const purchasesRoute = await import(u("src/app/api/purchases/route.ts"));
const purchaseDeleteRoute = await import(u("src/app/api/purchases/[id]/route.ts"));
const dividendsRoute = await import(u("src/app/api/dividends/route.ts"));

const request = (method: string, path: string) =>
  new Request(`https://pension.test/api${path}`, { method, headers: { "x-portfolio-account-id": ACC } });

const problems: string[] = [];
const fail = (message: string) => problems.push(message);
type Row = Record<string, unknown>;
const byId = <T extends { id: unknown }>(rows: T[]) => [...rows].sort((x, y) => (String(x.id) < String(y.id) ? -1 : 1));

const raw = (text: string) => db.sql([text] as unknown as TemplateStringsArray) as Promise<Row[]>;
const [{ n: recordCount }] = await raw(`SELECT COUNT(*)::int AS n FROM purchase_records WHERE user_id = '${U1}' AND account_id = '${ACC}'`);
const limit = Number(recordCount) + 10;

// v9 listPurchases
const purchasesResponse = await purchasesRoute.GET(request("GET", `/purchases?limit=${limit}`));
if (purchasesResponse.status !== 200) fail(`GET /api/purchases ${purchasesResponse.status}`);
const purchases = (await purchasesResponse.json()) as { records?: Row[] };
const got = byId(
  (purchases.records ?? []).map((row) => ({
    id: row.id,
    totalSpent: Number(row.total_spent),
    items: byId(((row.purchase_items ?? []) as Row[]).map((item) => ({
      id: item.id, quantity: Number(item.quantity), price: Number(item.price_at_purchase), cost: Number(item.cost),
    }))),
  }))
);
const krw = (dec: string, alias: string) =>
  `CASE WHEN ${alias}.currency_code = mc_legacy_currency_code() THEN ROUND(${alias}.${dec})::bigint ELSE 0 END`;
const expectedRecords = await raw(
  `SELECT pr.id::text AS id, ${krw("total_spent_dec", "pr")} AS total, pr.currency_code = mc_legacy_currency_code() AS is_krw,
          COALESCE((SELECT json_agg(json_build_object('id', pi.id, 'quantity', ${krw("quantity_dec", "pi")},
                     'price', ${krw("price_dec", "pi")}, 'cost', ${krw("amount_dec", "pi")})) FROM purchase_items pi WHERE pi.record_id = pr.id), '[]'::json) AS items
   FROM purchase_records pr WHERE pr.user_id = '${U1}' AND pr.account_id = '${ACC}'`
);
const want = byId(
  expectedRecords.map((r) => ({
    id: r.id,
    totalSpent: Number(r.total),
    items: byId((r.items as Row[]).map((i) => ({ id: i.id, quantity: Number(i.quantity), price: Number(i.price), cost: Number(i.cost) }))),
  }))
);
if (want.length === 0) fail("매수 기록이 없다(빈 비교)");
if (JSON.stringify(got) !== JSON.stringify(want)) {
  fail(`v9 매수 목록이 *_dec 기대값과 다르다: 받은 ${got.length}건, 기대 ${want.length}건`);
  for (let i = 0; i < Math.max(got.length, want.length); i++) {
    if (JSON.stringify(got[i]) !== JSON.stringify(want[i])) {
      fail(`  첫 차이: ${JSON.stringify(got[i])} ≠ ${JSON.stringify(want[i])}`);
      break;
    }
  }
}
const krwIds = new Set(expectedRecords.filter((r) => r.is_krw).map((r) => r.id));
for (const r of got) {
  if (krwIds.has(r.id) && !(Number.isFinite(r.totalSpent) && r.totalSpent > 0)) fail(`원화 매수 합계가 0·NaN: ${JSON.stringify(r)}`);
}

// v9 listDividends
const dividendsResponse = await dividendsRoute.GET(request("GET", "/dividends"));
if (dividendsResponse.status !== 200) fail(`GET /api/dividends ${dividendsResponse.status}`);
const dividendRows = (await dividendsResponse.json()) as Row[];
const gotDiv = byId((Array.isArray(dividendRows) ? dividendRows : []).map((row) => ({ id: row.id, amount: Number(row.amount) })));
const expectedDividends = await raw(
  `SELECT d.id::text AS id, ${krw("amount_dec", "d")} AS amount, d.currency_code = mc_legacy_currency_code() AND d.amount_dec > 0 AS positive_krw
   FROM dividends d WHERE d.user_id = '${U1}' AND d.account_id = '${ACC}'`
);
const wantDiv = byId(expectedDividends.map((r) => ({ id: r.id, amount: Number(r.amount) })));
if (wantDiv.length === 0) fail("배당이 없다(빈 비교)");
if (JSON.stringify(gotDiv) !== JSON.stringify(wantDiv)) fail(`v9 배당 목록이 *_dec 기대값과 다르다: 받은 ${gotDiv.length}건, 기대 ${wantDiv.length}건`);
const positive = new Set(expectedDividends.filter((r) => r.positive_krw).map((r) => r.id));
for (const d of gotDiv) {
  if (positive.has(d.id) && !(Number.isFinite(d.amount) && d.amount > 0)) fail(`원화 배당이 0·NaN: ${JSON.stringify(d)}`);
}

// DELETE /api/purchases/:id — 없는 기록은 404(v9 문구 처리)
const missing = "f1f1f1f1-0000-4000-8000-0000000000fe";
const del = await purchaseDeleteRoute.DELETE(request("DELETE", `/purchases/${missing}`), { params: Promise.resolve({ id: missing }) });
if (del.status !== 404) fail(`DELETE 없는 기록 ${del.status}(404 여야 함)`);

await db.pool.end();
if (problems.length) {
  console.error(`실패: ${LABEL} — ${problems.length}건`);
  for (const p of problems.slice(0, 20)) console.error(`  ${p}`);
  process.exit(1);
}
const items = got.reduce((n, r) => n + r.items.length, 0);
console.log(`통과: ${LABEL} — 매수 기록 ${got.length}건(항목 ${items}개)·배당 ${gotDiv.length}건이 *_dec 기대값과 같고, 원화 값에 0·NaN 없음, 없는 기록 DELETE 404`);
