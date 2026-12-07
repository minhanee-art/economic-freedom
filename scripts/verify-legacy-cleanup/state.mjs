// 옛 INTEGER 컬럼 정리 교차 검증 — VLC_DB_URL 의 상태를 JSON 으로 쓴다(scripts/verify-legacy-cleanup/run.sh 가 부른다).
//   node state.mjs dec  <OUT>   새 컬럼(*_dec) 전부 — 행 id·시각 없이 값만, 정렬해서(두 코드의 쓰기 결과 비교용)
//   node state.mjs legacy <OUT> 옛 컬럼 상태 요약 — 원화 행 옛 ≠ ROUND(새) 수, 원화 행 옛 NULL 수, 외화 행 옛 값 있음 수,
//                               0003 CHECK 수, 마지막 마이그레이션
//   node state.mjs a34 <OUT>    계획 부록 A-3(원화 *_dec 소수)·A-4(int4 범위 밖, 스냅샷 2^53 초과) 행 수
//   node state.mjs schema <OUT> 옛 컬럼 정의 요약 — 마지막 마이그레이션, 옛 컬럼 수(16 또는 0), 그중 NOT NULL·DEFAULT 0 인 수,
//                               0003 CHECK 수, 동기화 트리거·함수 수(0007 뒤에도 돈다)
//   node state.mjs stamps <OUT> updated_at 이 있는 표의 id=updated_at 지문(되돌리기 동안 바뀌지 않아야 한다)
import { writeFileSync } from "node:fs";
import pg from "pg";

const [mode, out] = process.argv.slice(2);
const client = new pg.Client({ connectionString: process.env.VLC_DB_URL });
await client.connect();
const q = async (text) => (await client.query(text)).rows;

const LEGACY = {
  holdings: [["shares", "shares_dec"], ["current_price", "current_price_dec"]],
  cost_basis: [["total_cost", "total_cost_dec"], ["total_shares", "total_shares_dec"]],
  purchase_records: [["total_spent", "total_spent_dec"]],
  purchase_items: [["quantity", "quantity_dec"], ["price_at_purchase", "price_dec"], ["cost", "amount_dec"]],
  sell_items: [["quantity", "quantity_dec"], ["price", "price_dec"]],
  dividends: [["amount", "amount_dec"]],
  child_holdings: [["shares", "shares_dec"], ["avg_price", "avg_price_dec"], ["current_price", "current_price_dec"]],
  portfolio_value_snapshots: [["total_value", "total_value_dec"], ["total_cost", "total_cost_dec"]],
};

let result;
if (mode === "dec") {
  result = {
    holdings: await q("SELECT account_id::text, code, shares_dec::text, current_price_dec::text, currency_code FROM holdings ORDER BY 1, 2"),
    cost_basis: await q(
      "SELECT h.code, cb.total_cost_dec::text, cb.total_shares_dec::text, cb.total_settled_krw::text FROM cost_basis cb JOIN holdings h ON h.id = cb.holding_id ORDER BY 1"
    ),
    purchase_records: await q("SELECT account_id::text, date::text, total_spent_dec::text, total_value_after::text, fx_missing FROM purchase_records ORDER BY 1, 2, 3"),
    purchase_items: await q(
      "SELECT pr.date::text, pi.code, pi.quantity_dec::text, pi.price_dec::text, pi.amount_dec::text FROM purchase_items pi JOIN purchase_records pr ON pr.id = pi.record_id ORDER BY 1, 2, 3, 4"
    ),
    sell_items: await q("SELECT date::text, code, quantity_dec::text, price_dec::text, amount_dec::text, removed_cost_dec::text FROM sell_items ORDER BY 1, 2, 3, 4"),
    dividends: await q(
      "SELECT d.date::text, h.code, d.amount_dec::text, d.amount_basis, d.gross_amount::text, d.net_amount::text, d.source FROM dividends d JOIN holdings h ON h.id = d.holding_id ORDER BY 1, 2, 3"
    ),
    child_holdings: await q("SELECT code, shares_dec::text, avg_price_dec::text, current_price_dec::text FROM child_holdings ORDER BY 1"),
    snapshots: await q("SELECT account_id::text, total_value_dec::text, total_cost_dec::text FROM portfolio_value_snapshots ORDER BY 1"),
  };
} else if (mode === "legacy") {
  result = { tables: {} };
  for (const [table, pairs] of Object.entries(LEGACY)) {
    const round = table === "portfolio_value_snapshots" ? (dec) => dec : (dec) => `ROUND(${dec})`;
    const mismatch = pairs.map(([legacy, dec]) => `${legacy} IS DISTINCT FROM ${round(dec)}`).join(" OR ");
    const anyNull = pairs.map(([legacy]) => `${legacy} IS NULL`).join(" OR ");
    const notNull = pairs.map(([legacy]) => `${legacy} IS NOT NULL`).join(" OR ");
    const krw = table === "portfolio_value_snapshots" ? "true" : "currency_code = mc_legacy_currency_code()";
    const [row] = await q(`SELECT COUNT(*) FILTER (WHERE ${krw})::int AS krw_rows,
                                  COUNT(*) FILTER (WHERE ${krw} AND (${mismatch}))::int AS krw_mismatch,
                                  COUNT(*) FILTER (WHERE ${krw} AND (${anyNull}))::int AS krw_null,
                                  COUNT(*) FILTER (WHERE NOT (${krw}) AND (${notNull}))::int AS foreign_not_null
                           FROM ${table}`);
    result.tables[table] = row;
  }
  const [meta] = await q(`SELECT (SELECT max(version) FROM schema_migrations) AS version,
                                 (SELECT COUNT(*)::int FROM pg_constraint WHERE conname LIKE '%\\_legacy\\_values\\_present') AS checks`);
  Object.assign(result, meta);
  const sum = (key) => Object.values(result.tables).reduce((n, t) => n + t[key], 0);
  result.total = { krw_rows: sum("krw_rows"), krw_mismatch: sum("krw_mismatch"), krw_null: sum("krw_null"), foreign_not_null: sum("foreign_not_null") };
} else if (mode === "a34") {
  // 계획 부록 A-3(원화 *_dec 소수)·A-4(원화 int4 범위 밖, 스냅샷 2^53 초과) — 0006 down 사전 검사가 보는 것과 같다
  const krw = "WHERE currency_code = mc_legacy_currency_code()";
  const frac = (cols) => cols.map((c) => `${c} <> trunc(${c})`).join(" OR ");
  const big = (cols, limit = 2147483647) => cols.map((c) => `abs(${c}) > ${limit}`).join(" OR ");
  const decs = Object.fromEntries(Object.entries(LEGACY).map(([t, pairs]) => [t, pairs.map(([, dec]) => dec)]));
  result = { a3: {}, a4: {} };
  for (const [table, cols] of Object.entries(decs)) {
    const where = table === "portfolio_value_snapshots" ? "" : krw;
    const [row] = await q(`SELECT COUNT(*) FILTER (WHERE ${frac(cols)})::int AS a3,
                                  COUNT(*) FILTER (WHERE ${table === "portfolio_value_snapshots" ? big(cols, 9007199254740991) : big(cols)})::int AS a4
                           FROM ${table} ${where}`);
    result.a3[table] = row.a3;
    result.a4[table] = row.a4;
  }
  result.total = {
    a3: Object.values(result.a3).reduce((n, v) => n + v, 0),
    a4: Object.values(result.a4).reduce((n, v) => n + v, 0),
  };
} else if (mode === "schema") {
  const pairs = Object.entries(LEGACY).flatMap(([t, cols]) => cols.map(([c]) => `('${t}', '${c}')`)).join(", ");
  const [row] = await q(`SELECT (SELECT max(version) FROM schema_migrations) AS version,
    (SELECT COUNT(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND (table_name, column_name) IN (${pairs})) AS legacy_columns,
    (SELECT COUNT(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND (table_name, column_name) IN (${pairs}) AND is_nullable = 'NO') AS not_null,
    (SELECT COUNT(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND (table_name, column_name) IN (${pairs}) AND column_default = '0') AS default_zero,
    (SELECT COUNT(*)::int FROM pg_constraint WHERE contype = 'c' AND conname LIKE '%\\_legacy\\_values\\_present') AS checks,
    (SELECT COUNT(*)::int FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'trg\\_mc\\_sync\\_%' AND tgenabled = 'O') AS triggers,
    (SELECT COUNT(*)::int FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace WHERE ns.nspname = 'public' AND p.proname LIKE 'mc\\_sync\\_%\\_legacy') AS functions`);
  result = row;
} else if (mode === "stamps") {
  result = {};
  for (const table of ["holdings", "cost_basis", "child_holdings", "portfolio_value_snapshots"]) {
    const [row] = await q(`SELECT COUNT(*)::int AS n, md5(COALESCE(string_agg(id || '=' || updated_at::text, ',' ORDER BY id), '')) AS h FROM ${table}`);
    result[table] = `${row.n}:${row.h}`;
  }
} else {
  console.error("사용법: node state.mjs dec|legacy|a34|schema|stamps <OUT>");
  process.exit(2);
}
await client.end();
writeFileSync(out, JSON.stringify(result, null, 1));
