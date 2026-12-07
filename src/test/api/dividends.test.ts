import test, { before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

import {
  createAccountsState,
  createFakeSql,
  createSessionState,
  jsonRequest,
  readJson,
} from "@/test/api-helpers";

const session = createSessionState("user-1");
const db = createFakeSql();
const accounts = createAccountsState();

mock.module("@/lib/session", { namedExports: session.namedExports });
mock.module("@/lib/db", { namedExports: { sql: db.sql } });
mock.module("@/lib/portfolio-accounts", { namedExports: accounts.namedExports });

let dividends: typeof import("@/app/api/dividends/route");

const H1 = "11111111-1111-4111-8111-111111111111";

before(async () => {
  dividends = await import("@/app/api/dividends/route");
});

beforeEach(() => {
  db.reset();
});

test("GET: 현재 계좌 배당 내역을 조회한다 — 기존 필드는 그대로, 다중 통화 필드를 더한다", async () => {
  const legacy = { id: "d1", amount: 10_000, date: "2026-01-15", holding_name: "ACE 코스피" };
  const rows = [
    {
      // SQL 은 옛 amount 자리에 amount_dec 텍스트를 읽는다(옛 컬럼은 읽지 않는다) — 응답은 legacyNumber 로 만든 정수
      ...legacy, amount: "10000.0000", currency_code: "KRW", amount_dec: "10000", amount_basis: "unknown", gross_amount: null, withholding_tax: null,
      net_amount: null, pay_fx_rate: null, received_krw: null, source: null,
    },
    {
      id: "d2", amount: "8.5000", date: "2026-01-10", holding_name: "SCHD", currency_code: "USD", amount_dec: "8.5", amount_basis: "net",
      gross_amount: "10", withholding_tax: "1.5", net_amount: "8.5", pay_fx_rate: "1400", received_krw: "11800", source: "manual",
    },
  ];
  db.setHandler((query) => (query.includes("FROM dividends d") ? rows : []));

  const response = await dividends.GET(jsonRequest("GET"));
  assert.equal(response.status, 200);
  const body = await readJson<Record<string, unknown>[]>(response);
  assert.deepEqual(body[0], {
    ...legacy, currency: "KRW", amount_dec: "10000", basis: "unknown", gross_amount: null, withholding_tax: null, net_amount: null,
    pay_fx_rate: null, received_krw: null, source: null, amount_krw: 10_000, amount_krw_basis: "original",
  });
  // 외화: 실제 원화 입금액이 있으면 그 값(환율 조회 없음), 세전·원천징수·세후는 원본 그대로
  assert.equal(body[1].currency, "USD");
  assert.equal(body[1].amount, null, "외화 행의 옛 amount 는 null");
  const [listQuery] = db.find("FROM dividends d");
  assert.match(listQuery.query, /d\.amount_dec::text AS amount/);
  assert.doesNotMatch(listQuery.query, /d\.amount[^_]/);
  assert.equal(body[1].amount_krw, 11_800);
  assert.equal(body[1].amount_krw_basis, "received");
  assert.equal(body[1].gross_amount, "10");
  assert.equal(body[1].basis, "net");
  assert.equal(body[1].amount, null);
  assert.equal("currency_code" in body[1], false);
  assert.deepEqual(db.find("FROM dividends d")[0].values, ["user-1", "acc-1"]);
});

test("POST: 필수 값이 없으면 400", async () => {
  const response = await dividends.POST(jsonRequest("POST", { holdingId: "h1", date: "2026-01-15" }));
  assert.equal(response.status, 400);
  assert.match((await readJson<{ error: string }>(response)).error, /필요/);
});

test("POST: 현재 계좌 보유 종목이 아니면 400", async () => {
  db.setHandler(() => []);

  const response = await dividends.POST(
    jsonRequest("POST", { holdingId: "h-other", amount: 10_000, date: "2026-01-15" })
  );
  assert.equal(response.status, 400);
  assert.match((await readJson<{ error: string }>(response)).error, /보유 종목/);
});

test("POST: 보유 종목이면 등록하고 201을 돌려준다", async () => {
  const row = { id: "d1", amount: 10_000, date: "2026-01-15", holding_name: "ACE 코스피" };
  db.setHandler((query) => {
    if (query.includes("SELECT id FROM holdings")) return [{ id: H1 }];
    if (query.includes("INSERT INTO dividends")) return [row];
    return [];
  });

  const response = await dividends.POST(
    jsonRequest("POST", { holdingId: H1, amount: 10_000, date: "2026-01-15", memo: "1분기" })
  );
  assert.equal(response.status, 201);
  assert.deepEqual(await readJson(response), row);

  // 마이그레이션 0002 전(source_key 컬럼 없음 — 가짜 DB 의 확인 쿼리가 빈 결과): 예전처럼 같은 날 행을 덮어쓴다.
  // 금액은 옛 컬럼(amount)과 새 컬럼(amount_dec)에 같은 값을 쓴다.
  const [insert] = db.find("INSERT INTO dividends");
  assert.deepEqual(insert.values, ["user-1", "acc-1", H1, 10_000, "10000", "2026-01-15", "1분기"]);
  assert.match(insert.query, /ON CONFLICT \(holding_id, date\) DO UPDATE/);
  assert.match(insert.query, /amount_dec = EXCLUDED\.amount_dec/);
});

/** 0002 적용 후 경로: 가짜 트랜잭션이 각 문장의 handler 결과를 돌려주게 한다 */
function readyHandler(rows: Record<string, (query: string) => unknown>) {
  db.sql.transaction = async (queries: unknown[]) => {
    db.calls.push({ query: "<transaction>", values: queries });
    return Promise.all(queries as Promise<unknown>[]);
  };
  db.setHandler((query) => {
    if (query.includes("attname = 'source_key'")) return [{ ready: true }];
    if (query.includes("SELECT id FROM holdings")) return [{ id: H1 }];
    for (const [fragment, answer] of Object.entries(rows)) if (query.includes(fragment)) return answer(query);
    return [];
  });
}

test("POST(0002 후, 옵션 없음): 같은 날 수동·출처 모름 행 하나를 덮어쓰는 계약 — (종목, 날짜) 잠금 뒤 한 문장", async () => {
  const row = { id: "d2", amount: 10_000, date: "2026-01-15", holding_name: "ACE 코스피" };
  readyHandler({ "WITH cand AS": () => [{ existing: 1, ...row }] });
  const response = await dividends.POST(jsonRequest("POST", { holdingId: H1, amount: 10_000, date: "2026-01-15" }));
  assert.equal(response.status, 201);
  assert.deepEqual(await readJson(response), row, "응답 키는 예전 그대로(existing 은 빠진다)");
  assert.equal(db.find("pg_advisory_xact_lock").length, 1);
  const [stmt] = db.find("WITH cand AS");
  assert.match(stmt.query, /source IS NULL OR source = \?/);
  assert.match(stmt.query, /WHERE cnt\.n = 1 AND d\.id = cand\.id/);
  assert.match(stmt.query, /FROM cnt WHERE cnt\.n = 0/);
  assert.ok(stmt.values.includes("manual"));
});

test("POST(0002 후, 옵션 없음): 같은 날 수동·출처 모름 행이 둘 이상이면 409", async () => {
  readyHandler({ "WITH cand AS": () => [{ existing: 2, id: null }] });
  const response = await dividends.POST(jsonRequest("POST", { holdingId: H1, amount: 10_000, date: "2026-01-15" }));
  assert.equal(response.status, 409);
  assert.match((await readJson<{ error: string }>(response)).error, /여러 건/);
});

test("POST mode add: requestKey 가 없거나 형식이 틀리면 400, mode 가 add 가 아니면 400", async () => {
  readyHandler({});
  for (const body of [{ mode: "add" }, { mode: "add", requestKey: "한글키" }, { mode: "replace", requestKey: "k1" }]) {
    const response = await dividends.POST(jsonRequest("POST", { holdingId: H1, amount: 1_000, date: "2026-01-15", ...body }));
    assert.equal(response.status, 400, JSON.stringify(body));
  }
  assert.equal(db.find("INSERT INTO dividends").length, 0);
});

test("POST mode add: 새 행은 201, 같은 requestKey 재전송은 새 행 없이(별도 문장으로 다시 읽어) 200", async () => {
  const row = { id: "d3", amount: 500, date: "2026-01-15", holding_name: "ACE 코스피" };
  let created = true;
  readyHandler({
    "INSERT INTO dividends": () => (created ? [row] : []),
    "FROM dividends d LEFT JOIN holdings": () => [row],
  });
  const body = { holdingId: H1, amount: 500, date: "2026-01-15", mode: "add", requestKey: "req-123" };
  let response = await dividends.POST(jsonRequest("POST", body));
  assert.equal(response.status, 201);
  assert.deepEqual(await readJson(response), row);
  const [insert] = db.find("INSERT INTO dividends");
  assert.match(insert.query, /ON CONFLICT \(holding_id, source, source_key\) WHERE source_key IS NOT NULL DO NOTHING/);
  assert.ok(insert.values.includes("req-123"));
  assert.equal(db.find("FROM dividends d LEFT JOIN holdings").length, 0, "새로 만들었으면 다시 읽지 않는다");
  created = false;
  response = await dividends.POST(jsonRequest("POST", body));
  assert.equal(response.status, 200);
  assert.deepEqual(await readJson(response), row);
  const [reread] = db.find("FROM dividends d LEFT JOIN holdings");
  assert.ok(reread.values.includes("req-123"));
});

test("POST mode add: 0002 전(source_key 컬럼 없음)에는 아무것도 쓰지 않고 409", async () => {
  db.setHandler((query) => (query.includes("SELECT id FROM holdings") ? [{ id: H1 }] : []));
  const response = await dividends.POST(
    jsonRequest("POST", { holdingId: H1, amount: 500, date: "2026-01-15", mode: "add", requestKey: "req-1" })
  );
  assert.equal(response.status, 409);
  assert.match((await readJson<{ error: string }>(response)).error, /아직 같은 날 추가를 지원하지 않습니다/);
  assert.equal(db.find("INSERT INTO dividends").length, 0);
});

test("POST: 확인 뒤 0002 가 적용돼 예전 방식 ON CONFLICT 가 '대상 제약 없음(42P10)'으로 실패하면 다시 확인해 새 방식으로 한 번 더 한다", async () => {
  let checks = 0;
  const row = { id: "d9", amount: 1_000, date: "2026-01-15", holding_name: "ACE 코스피" };
  db.sql.transaction = async (queries: unknown[]) => {
    db.calls.push({ query: "<transaction>", values: queries });
    return Promise.all(queries as Promise<unknown>[]);
  };
  db.setHandler((query) => {
    if (query.includes("attname = 'source_key'")) return [{ ready: ++checks > 1 }];
    if (query.includes("SELECT id FROM holdings")) return [{ id: H1 }];
    if (query.includes("ON CONFLICT (holding_id, date)")) {
      throw Object.assign(new Error("there is no unique or exclusion constraint matching the ON CONFLICT specification"), { code: "42P10" });
    }
    if (query.includes("WITH cand AS")) return [{ existing: 0, ...row }];
    return [];
  });
  const response = await dividends.POST(jsonRequest("POST", { holdingId: H1, amount: 1_000, date: "2026-01-15" }));
  assert.equal(response.status, 201);
  assert.deepEqual(await readJson(response), row);
  assert.equal(checks, 2);
});

test("PATCH: id 로 지정한 행의 보낸 값만 고친다(금액은 옛·새 컬럼 함께)", async () => {
  const D1 = "22222222-2222-4222-8222-222222222222";
  const row = { id: D1, amount: 12_000, date: "2026-01-15", holding_name: "ACE 코스피" };
  db.setHandler((query) => (query.includes("UPDATE dividends") ? [row] : []));
  const response = await dividends.PATCH(jsonRequest("PATCH", { id: D1, amount: 12_000 }));
  assert.equal(response.status, 200);
  assert.deepEqual(await readJson(response), row);
  const [update] = db.find("UPDATE dividends");
  // 옛 amount 는 원화 행에서만 새 금액의 L(e)로 다시 쓴다(옛 값을 읽지 않는다)
  assert.match(
    update.query,
    /SET amount = CASE WHEN currency_code = mc_legacy_currency_code\(\) THEN CASE WHEN abs\(ROUND\(COALESCE\(\?::numeric, amount_dec\)\)\) <= 2147483647 THEN ROUND\(COALESCE\(\?::numeric, amount_dec\)\)::int END ELSE amount END, amount_dec = COALESCE\(\?::numeric, amount_dec\)/
  );
  assert.deepEqual(update.values, ["12000", "12000", "12000", null, false, null, D1, "user-1", "acc-1"]);
});

test("PATCH: 잘못된 id 404, 바꿀 값이 없거나 잘못되면 400, 없는 행 404", async () => {
  const D1 = "22222222-2222-4222-8222-222222222222";
  assert.equal((await dividends.PATCH(jsonRequest("PATCH", { id: "x", amount: 1 }))).status, 404);
  assert.equal((await dividends.PATCH(jsonRequest("PATCH", { id: D1 }))).status, 400);
  assert.equal((await dividends.PATCH(jsonRequest("PATCH", { id: D1, amount: 10.5 }))).status, 400);
  assert.equal((await dividends.PATCH(jsonRequest("PATCH", { id: D1, date: "2026-02-30" }))).status, 400);
  db.setHandler(() => []);
  assert.equal((await dividends.PATCH(jsonRequest("PATCH", { id: D1, memo: null }))).status, 404);
});

test("POST: 메모를 생략하면 NULL로 저장한다", async () => {
  db.setHandler((query) => {
    if (query.includes("SELECT id FROM holdings")) return [{ id: H1 }];
    return [{ id: "d1" }];
  });

  await dividends.POST(jsonRequest("POST", { holdingId: H1, amount: 1_000, date: "2026-02-01" }));
  const [insert] = db.find("INSERT INTO dividends");
  assert.equal(insert.values[6], null);
});

test("POST: 배당금이 0·음수·소수·범위 초과·숫자가 아니면 400", async () => {
  db.setHandler(() => [{ id: H1 }]);
  for (const amount of [0, -100, 10.5, 2_147_483_648, "abc", "1e3.5"]) {
    const response = await dividends.POST(jsonRequest("POST", { holdingId: H1, amount, date: "2026-01-15" }));
    assert.equal(response.status, 400, `amount=${amount}`);
  }
  assert.equal(db.find("INSERT INTO dividends").length, 0);
});

test("POST: 날짜 형식이 틀리거나 없는 날짜·미래 날짜(KST)면 400", async () => {
  db.setHandler(() => [{ id: H1 }]);
  const { todayKstDateKey } = await import("@/lib/record-validation");
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  for (const date of ["2026/01/15", "2026-02-30", "15-01-2026", "1969-12-31", todayKstDateKey(tomorrow)]) {
    const response = await dividends.POST(jsonRequest("POST", { holdingId: H1, amount: 1_000, date }));
    assert.equal(response.status, 400, `date=${date}`);
  }
  assert.equal(db.find("INSERT INTO dividends").length, 0);
});

test("POST: 오늘(KST) 날짜와 숫자 문자열 금액은 허용한다", async () => {
  db.setHandler((query) => (query.includes("SELECT id FROM holdings") ? [{ id: H1 }] : [{ id: "d1" }]));
  const { todayKstDateKey } = await import("@/lib/record-validation");
  const response = await dividends.POST(jsonRequest("POST", { holdingId: H1, amount: "1500", date: todayKstDateKey() }));
  assert.equal(response.status, 201);
  assert.equal(db.find("INSERT INTO dividends")[0].values[3], 1500);
});

test("POST: 메모가 너무 길면 400", async () => {
  db.setHandler(() => [{ id: H1 }]);
  const response = await dividends.POST(
    jsonRequest("POST", { holdingId: H1, amount: 1_000, date: "2026-01-15", memo: "가".repeat(501) })
  );
  assert.equal(response.status, 400);
});

test("DELETE: 계좌·사용자 범위로만 지운다", async () => {
  const response = await dividends.DELETE(jsonRequest("DELETE", { id: "d1" }));
  assert.equal(response.status, 200);

  const [deleted] = db.find("DELETE FROM dividends");
  assert.match(deleted.query, /WHERE id = \? AND user_id = \? AND account_id = \?/);
  assert.deepEqual(deleted.values, ["d1", "user-1", "acc-1"]);
});
