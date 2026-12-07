import test, { before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

import {
  createAccountsState,
  createFakeSql,
  createSessionState,
  jsonRequest,
  readJson,
  rawRequest,
  legacyColumnWrites,
} from "@/test/api-helpers";

const session = createSessionState("user-1");
const db = createFakeSql();
const accounts = createAccountsState();

mock.module("@/lib/session", { namedExports: session.namedExports });
mock.module("@/lib/db", { namedExports: { sql: db.sql } });
mock.module("@/lib/portfolio-accounts", { namedExports: accounts.namedExports });

type RouteModule = typeof import("@/app/api/holdings/route");
let route: RouteModule;

before(async () => {
  route = await import("@/app/api/holdings/route");
});

beforeEach(() => {
  db.reset();
  // 가짜 sql 은 호출 즉시 handler 를 돌리므로, 트랜잭션 결과는 각 문장의 handler 결과다.
  db.sql.transaction = async (queries: unknown[]) => {
    db.calls.push({ query: "<transaction>", values: queries });
    return Promise.all(queries as Promise<unknown>[]);
  };
  session.state.userId = "user-1";
});

const validBody = {
  code: "305050",
  name: "ACE 코스피",
  category: "주식",
  sub_category: "국장",
  current_price: 57490,
  target_pct: 13,
  shares: 0,
  avg_price: 0,
};

test("GET: 현재 계좌 종목만 조회한다 — 기존 필드 그대로 + currency·valuation", async () => {
  // SQL 은 옛 숫자 필드 자리에 *_dec 텍스트를 읽고(옛 컬럼은 읽지 않는다) 라우트가 legacyNumber 로 바꾼다
  const rows = [{ id: "h1", name: "ACE 코스피", current_price: "10000.0000", shares: "3.00000000", currency: "KRW", instrument_id: null }];
  const valuationRows = [
    { id: "h1", user_id: "user-1", account_id: "acc-1", code: "305050", name: "ACE 코스피", category: "주식", sub_category: "국장",
      current_price: 10_000, shares: 3, target_pct: 0, expense_ratio: 0, created_at: "", updated_at: "",
      currency_code: "KRW", shares_dec: "3", current_price_dec: "10000" },
  ];
  db.setHandler((query) => {
    if (query.includes("currency_code AS currency")) return rows;
    if (query.includes("FROM holdings")) return valuationRows;
    if (query.includes("FROM cost_basis")) return [{ id: "c1", user_id: "user-1", account_id: "acc-1", holding_id: "h1", total_cost: 27_000,
      total_shares: 3, updated_at: "", currency_code: "KRW", total_cost_dec: "27000", total_shares_dec: "3", total_settled_krw: null,
      total_cost_at_trade_fx_krw: null }];
    return [];
  });

  const response = await route.GET(jsonRequest("GET"));
  assert.equal(response.status, 200);
  const [body] = await readJson<Record<string, unknown>[]>(response);
  const { valuation, ...legacy } = body as { valuation: Record<string, unknown> };
  assert.deepEqual(legacy, { ...rows[0], current_price: 10_000, shares: 3 });
  const [listQuery] = db.find("currency_code AS currency");
  assert.match(listQuery.query, /current_price_dec::text AS current_price, shares_dec::text AS shares/);
  assert.equal(valuation.currency_code, "KRW");
  assert.equal(valuation.price_pnl_krw, 3_000);
  assert.equal(valuation.fx_pnl_krw, 0);
  assert.equal(valuation.fee_other_krw, 0);
  assert.equal(valuation.avg_price_original, "9000");
  assert.equal(valuation.fx_status, "base");

  const [select] = db.find("currency_code AS currency");
  assert.match(select.query, /user_id = \? AND account_id = \?/);
  assert.deepEqual(select.values, ["user-1", "acc-1"]);
});

test("POST: 종목코드가 없으면 400", async () => {
  const response = await route.POST(jsonRequest("POST", { ...validBody, code: "  " }));
  assert.equal(response.status, 400);
  assert.match((await readJson<{ error: string }>(response)).error, /종목코드/);
});

test("POST: JSON이 깨져도 400으로 응답한다", async () => {
  const response = await route.POST(rawRequest("POST", "{broken"));
  assert.equal(response.status, 400);
});

test("POST: 현재가가 음수면 400", async () => {
  const response = await route.POST(jsonRequest("POST", { ...validBody, current_price: -1 }));
  assert.equal(response.status, 400);
  assert.match((await readJson<{ error: string }>(response)).error, /현재가/);
});

test("POST: 수량 × 평균단가가 int4 를 넘으면 400(옛 INTEGER 컬럼 오버플로 500 대신 — D12 상한 유지), 아무것도 쓰지 않는다", async () => {
  const response = await route.POST(jsonRequest("POST", { ...validBody, shares: 100_000, avg_price: 30_000 }));
  assert.equal(response.status, 400);
  assert.match((await readJson<{ error: string }>(response)).error, /수량 × 평균단가/);
  assert.equal(db.find("INSERT INTO").length, 0);
  // 경계: 정확히 int4 상한(2,147,483,647 = 1 × 2,147,483,647)은 받는다
  db.setHandler((query) => (query.includes("FROM holdings") ? [{ id: "h-new" }] : []));
  const edge = await route.POST(jsonRequest("POST", { ...validBody, shares: 1, avg_price: 2_147_483_647 }));
  assert.equal(edge.status, 201);
});

test("POST: 곱이 2^53 을 넘는 입력(수량·평단 모두 int4 상한)도 RangeError(500) 대신 같은 400", async () => {
  const response = await route.POST(jsonRequest("POST", { ...validBody, shares: 2_147_483_647, avg_price: 2_147_483_647 }));
  assert.equal(response.status, 400);
  assert.match((await readJson<{ error: string }>(response)).error, /수량 × 평균단가/);
  assert.equal(db.find("INSERT INTO").length, 0);
});

test("POST: 목표 비중이 100을 넘으면 400", async () => {
  const response = await route.POST(jsonRequest("POST", { ...validBody, target_pct: 101 }));
  assert.equal(response.status, 400);
  assert.match((await readJson<{ error: string }>(response)).error, /목표 비중/);
});

test("POST: 보유수량이 정수가 아니면 400", async () => {
  const response = await route.POST(jsonRequest("POST", { ...validBody, shares: 1.5 }));
  assert.equal(response.status, 400);
  assert.match((await readJson<{ error: string }>(response)).error, /보유수량/);
});

test("POST: 수량이 있는데 평균단가가 0이면 400", async () => {
  const response = await route.POST(jsonRequest("POST", { ...validBody, shares: 10, avg_price: 0 }));
  assert.equal(response.status, 400);
  assert.match((await readJson<{ error: string }>(response)).error, /평균단가/);
});

test("POST: 수량 0이면 원가·매수기록을 만들지 않는다", async () => {
  db.setHandler((query) => (query.includes("FROM holdings") ? [{ id: "h-new", name: "ACE 코스피" }] : []));

  const response = await route.POST(jsonRequest("POST", validBody));
  assert.equal(response.status, 201);
  assert.equal(db.find("INSERT INTO cost_basis").length, 0);
  assert.equal(db.find("INSERT INTO purchase_records").length, 0);

  const inserts = db.find("INSERT INTO holdings");
  assert.equal(inserts.length, 1);
  assert.deepEqual(inserts[0].values.slice(1, 5), ["user-1", "acc-1", "305050", "ACE 코스피"]);
});

test("POST: 수량이 있으면 원가와 매수기록을 함께 만든다", async () => {
  db.setHandler((query) => (query.includes("FROM holdings") ? [{ id: "h-new", shares: 10 }] : []));

  const response = await route.POST(
    jsonRequest("POST", { ...validBody, shares: 10, avg_price: 1234.6 })
  );
  assert.equal(response.status, 201);

  const costBasis = db.find("INSERT INTO cost_basis");
  assert.equal(costBasis.length, 1);
  // 수량 10 × 반올림 평균단가 1235 = 12,350 / values: [user, account, holdingId, cost_dec, shares_dec]
  // 새 NUMERIC 컬럼에만 쓰고(옛 정수 컬럼은 쓰지 않는다), 실제 원화 결제액 합은 NULL(모름)이다.
  assert.match(String(costBasis[0].values[2]), /^[0-9a-f-]{36}$/);
  assert.deepEqual(costBasis[0].values.slice(3), ["12350", "10"]);
  assert.deepEqual(legacyColumnWrites(costBasis[0].query), []);
  assert.match(costBasis[0].query.replace(/\s+/g, " "), /total_settled_krw\) VALUES \(.*NULL\)/);

  const purchaseItems = db.find("INSERT INTO purchase_items");
  assert.equal(purchaseItems.length, 1);
  assert.deepEqual(purchaseItems[0].values.slice(-3), ["10", "1235", "12350"]);
  assert.deepEqual(legacyColumnWrites(purchaseItems[0].query), []);
  for (const call of [...db.find("INSERT INTO holdings"), ...db.find("INSERT INTO purchase_records")]) {
    assert.deepEqual(legacyColumnWrites(call.query), []);
  }
});

test("POST: 분류를 생략하면 종목명으로 추론한다", async () => {
  db.setHandler((query) => (query.includes("FROM holdings") ? [{ id: "h-new" }] : []));

  const response = await route.POST(
    jsonRequest("POST", {
      code: "458730",
      name: "TIGER 미국배당다우존스",
      current_price: 14635,
      target_pct: 10,
    })
  );
  assert.equal(response.status, 201);

  const [insert] = db.find("INSERT INTO holdings");
  // values: [id, user_id, account_id, code, name, category, sub_category, ...]
  assert.equal(insert.values[5], "주식");
  assert.equal(insert.values[6], "배당");
});

test("POST: 목록에 없는 자산군는 주식으로 처리한다", async () => {
  db.setHandler((query) => (query.includes("FROM holdings") ? [{ id: "h-new" }] : []));

  await route.POST(jsonRequest("POST", { ...validBody, category: "코인" }));
  const [insert] = db.find("INSERT INTO holdings");
  assert.equal(insert.values[5], "주식");
});

test("POST: 종목명과 종목코드만 보내도(모바일 종목 추가) 분류를 추론해 0주로 만든다", async () => {
  db.setHandler((query) => (query.includes("FROM holdings") ? [{ id: "h-new" }] : []));

  const response = await route.POST(jsonRequest("POST", { code: "069500", name: "KODEX 200" }));
  assert.equal(response.status, 201);
  const [insert] = db.find("INSERT INTO holdings");
  // values: [id, user_id, account_id, code, name, category, sub_category, target_pct, current_price_dec, shares_dec]
  assert.deepEqual(insert.values.slice(3, 5), ["069500", "KODEX 200"]);
  assert.ok(insert.values[5], "자산군가 비어 있으면 안 된다");
  assert.deepEqual(insert.values.slice(7), [0, "0", "0"]);
  assert.deepEqual(legacyColumnWrites(insert.query), []);
  assert.equal(db.find("INSERT INTO purchase_records").length, 0);
});

test("POST: kind: stock 이면 개별 주식 이름이 채권·원자재 키워드에 걸려도 주식으로 둔다", async () => {
  db.setHandler((query) => (query.includes("FROM holdings") ? [{ id: "h-new" }] : []));

  const response = await route.POST(jsonRequest("POST", { code: "0011T0", name: "채비", kind: "stock" }));
  assert.equal(response.status, 201);
  const [insert] = db.find("INSERT INTO holdings");
  assert.deepEqual(insert.values.slice(5, 7), ["주식", "기타"]);
});

test("POST: kind 가 없으면 기존처럼 이름으로만 추론한다", async () => {
  db.setHandler((query) => (query.includes("FROM holdings") ? [{ id: "h-new" }] : []));

  await route.POST(jsonRequest("POST", { code: "114260", name: "KODEX 국고채3년" }));
  const [insert] = db.find("INSERT INTO holdings");
  assert.equal(insert.values[5], "채권");
});

test("POST: 종목코드 형식이 틀리면 400이고 아무것도 쓰지 않는다", async () => {
  for (const code of ["30 5050", "305050;", "가나다", "1234567890123"]) {
    db.reset();
    const response = await route.POST(jsonRequest("POST", { code, name: "테스트" }));
    assert.equal(response.status, 400, code);
    assert.equal(db.find("INSERT INTO holdings").length, 0);
  }
});

test("POST: 같은 계좌에 같은 종목코드가 있으면 409", async () => {
  db.sql.transaction = async () => {
    throw Object.assign(new Error("duplicate key"), { code: "23505" });
  };
  const response = await route.POST(jsonRequest("POST", { code: "305050", name: "ACE 코스피" }));
  assert.equal(response.status, 409);
  assert.match((await readJson<{ error: string }>(response)).error, /이미/);
});

const H1 = "11111111-1111-4111-8111-111111111111";
const H_OTHER = "22222222-2222-4222-8222-222222222222";

test("PATCH: 하이픈 없는·중괄호 UUID 같은 비표준 id 는 DB 를 보지 않고 400", async () => {
  for (const id of [H1.replaceAll("-", ""), `{${H1}}`, "h1"]) {
    const response = await route.PATCH(jsonRequest("PATCH", { id, current_price: 1000 }));
    assert.equal(response.status, 400, id);
  }
  assert.equal(db.find("holdings").length, 0);
});

test("PATCH: id가 없으면 400", async () => {
  const response = await route.PATCH(jsonRequest("PATCH", { current_price: 1000 }));
  assert.equal(response.status, 400);
  assert.match((await readJson<{ error: string }>(response)).error, /id/);
});

test("PATCH: current_price 가 int4 를 넘으면 400(옛 INTEGER 컬럼 오버플로 500 대신 — D12 상한 유지), 아무것도 쓰지 않는다", async () => {
  // 반올림한 값으로 본다: 2147483647.5 → 2147483648(넘음), 2^53 넘는 값·1e300 도 RangeError(500) 대신 400
  for (const current_price of [2_147_483_648, 2_147_483_647.5, 2 ** 60, 1e300]) {
    const response = await route.PATCH(jsonRequest("PATCH", { id: H1, current_price }));
    assert.equal(response.status, 400, `current_price=${current_price}`);
    assert.match((await readJson<{ error: string }>(response)).error, /current_price/);
  }
  assert.equal(db.find("UPDATE holdings").length, 0);
});

test("PATCH: current_price 2147483647.4 는 예전처럼 2147483647 로 반올림해 저장한다(상한은 반올림한 값으로 본다)", async () => {
  db.setHandler((query) => (query.includes("FROM holdings") ? [{ id: H1 }] : []));
  const response = await route.PATCH(jsonRequest("PATCH", { id: H1, current_price: 2_147_483_647.4 }));
  assert.equal(response.status, 200);
  const [update] = db.find("UPDATE holdings SET current_price_dec");
  assert.equal(update.values[0], "2147483647");
});

test("PATCH: 목표 비중 범위를 벗어나면 400", async () => {
  const response = await route.PATCH(jsonRequest("PATCH", { id: H1, target_pct: 101 }));
  assert.equal(response.status, 400);
});

test("PATCH: 종목코드 형식이 틀리면 400", async () => {
  const response = await route.PATCH(jsonRequest("PATCH", { id: H1, code: "3050-50!" }));
  assert.equal(response.status, 400);
  assert.match((await readJson<{ error: string }>(response)).error, /종목코드/);
});

test("PATCH: 수량을 0으로 바꾸면 원가를 지운다", async () => {
  db.setHandler((query) => {
    if (query.includes("RETURNING id")) return [{ id: H1 }];
    if (query.includes("FROM holdings")) return [{ id: H1, shares: 0 }];
    return [];
  });

  const response = await route.PATCH(jsonRequest("PATCH", { id: H1, shares: 0 }));
  assert.equal(response.status, 200);
  assert.equal(db.find("DELETE FROM cost_basis").length, 1);
  assert.equal(db.find("INSERT INTO cost_basis").length, 0);
});

test("PATCH: 수량이 있는데 평균단가가 0이면 400", async () => {
  const response = await route.PATCH(jsonRequest("PATCH", { id: H1, shares: 3, avg_price: 0 }));
  assert.equal(response.status, 400);
  assert.match((await readJson<{ error: string }>(response)).error, /평균단가/);
  assert.equal(db.find("<transaction>").length, 0);
});

test("PATCH: 계좌에 없는 종목이면 404", async () => {
  db.setHandler(() => []);

  const response = await route.PATCH(jsonRequest("PATCH", { id: H_OTHER, shares: 3, avg_price: 100 }));
  assert.equal(response.status, 404);
});

test("PATCH: 평균단가만 보내면 수량을 읽어 되쓰지 않고 한 문장으로 원가만 다시 계산한다", async () => {
  db.setHandler((query) => (query.includes("WITH h AS") ? [{ found: 1, shares: 7 }] : query.includes("FROM holdings") ? [{ id: H1, shares: 7 }] : []));

  const response = await route.PATCH(jsonRequest("PATCH", { id: H1, avg_price: 1200 }));
  assert.equal(response.status, 200);

  assert.equal(db.find("UPDATE holdings SET shares").length, 0, "shares 를 다시 쓰지 않는다");
  const [stmt] = db.find("WITH h AS");
  assert.match(stmt.query, /FOR UPDATE/);
  // 잠근 최신 수량 × 평단을 원본 통화 자릿수로 반올림한 한 값을 새 원가 컬럼에 쓴다
  assert.match(stmt.query, /ROUND\(holdings\.shares_dec \* \?::numeric, cur\.minor_unit\) AS cost/);
  assert.match(stmt.query, /FOR UPDATE OF holdings/);
  assert.equal(stmt.values[0], "1200");
  // 옛 컬럼은 읽지도 쓰지도 않는다: 조건·삭제는 shares_dec, 원가는 새 컬럼에만
  assert.match(stmt.query, /SELECT \?, \?, h\.id, h\.cost, h\.shares_dec, NULL FROM h/);
  assert.deepEqual(legacyColumnWrites(stmt.query), []);
  assert.match(stmt.query, /FROM h WHERE h\.shares_dec > 0 AND \?::numeric > 0/);
  assert.match(stmt.query, /WHERE shares_dec = 0/);
  assert.doesNotMatch(stmt.query, /holdings\.shares,|h\.shares >|WHERE shares = 0/);
  assert.equal(db.find("SELECT shares FROM holdings").length, 0, "트랜잭션 밖 사전 조회 없음");
  assert.equal(db.find("SELECT shares_dec::text AS shares FROM holdings").length, 0, "트랜잭션 밖 사전 조회 없음");
});

test("PATCH: 평균단가만 보냈는데 종목이 없으면 404", async () => {
  db.setHandler((query) => (query.includes("WITH h AS") ? [{ found: 0, shares: 0 }] : []));

  const response = await route.PATCH(jsonRequest("PATCH", { id: H_OTHER, avg_price: 1200 }));
  assert.equal(response.status, 404);
});

test("PATCH: 평균단가만 0으로 보내면 수량이 있을 때 400, 아무 것도 쓰지 않는다", async () => {
  db.setHandler((query) => (query.includes("SELECT shares_dec::text AS shares FROM holdings") ? [{ shares: "5" }] : []));

  const response = await route.PATCH(jsonRequest("PATCH", { id: H1, name: "새 이름", avg_price: 0 }));
  assert.equal(response.status, 400);
  assert.equal(db.find("<transaction>").length, 0);
});

test("PATCH: 여러 필드를 보내면 한 트랜잭션으로 묶고, 검증 실패 시 하나도 쓰지 않는다", async () => {
  db.setHandler((query) => (query.includes("FROM holdings") ? [{ id: H1 }] : []));

  const ok = await route.PATCH(jsonRequest("PATCH", { id: H1, current_price: 1000, target_pct: 10, name: "새 이름" }));
  assert.equal(ok.status, 200);
  const [tx] = db.find("<transaction>");
  assert.equal((tx.values as unknown[]).length, 3);

  db.reset();
  const bad = await route.PATCH(jsonRequest("PATCH", { id: H1, current_price: 1000, name: "  " }));
  assert.equal(bad.status, 400);
  assert.equal(db.find("<transaction>").length, 0, "트랜잭션을 시작하지 않으므로 앞 필드도 반영되지 않는다");
});

test("DELETE: 계좌·사용자 범위로만 지운다", async () => {
  const response = await route.DELETE(jsonRequest("DELETE", { id: "h1" }));
  assert.equal(response.status, 200);

  const [deleted] = db.find("DELETE FROM holdings");
  assert.match(deleted.query, /WHERE id = \? AND user_id = \? AND account_id = \?/);
  assert.deepEqual(deleted.values, ["h1", "user-1", "acc-1"]);
});
