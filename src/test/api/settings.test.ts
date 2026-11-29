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

let settings: typeof import("@/app/api/settings/route");

before(async () => {
  settings = await import("@/app/api/settings/route");
});

beforeEach(() => {
  db.reset();
  // 행이 있는 사용자 — UPDATE ... RETURNING id 가 1행을 돌려준다
  db.setHandler((query) => (query.includes("UPDATE profiles") ? [{ id: "user-1" }] : []));
});

test("PATCH: 월 투자금액이 정수가 아니면 400", async () => {
  const response = await settings.PATCH(jsonRequest("PATCH", { monthlyBudget: "10000" }));
  assert.equal(response.status, 400);
  assert.match((await readJson<{ error: string }>(response)).error, /monthlyBudget/);
});

test("PATCH: 월 투자금액이 음수면 400", async () => {
  const response = await settings.PATCH(jsonRequest("PATCH", { monthlyBudget: -1 }));
  assert.equal(response.status, 400);
});

test("PATCH: 표시 이름을 안 보내면 예산만 갱신한다", async () => {
  const response = await settings.PATCH(jsonRequest("PATCH", { monthlyBudget: 300_000 }));
  assert.equal(response.status, 200);
  assert.deepEqual(await readJson(response), { ok: true });

  const updates = db.find("UPDATE profiles");
  assert.equal(updates.length, 1);
  assert.doesNotMatch(updates[0].query, /display_name/);
  assert.deepEqual(updates[0].values, [300_000, "user-1"]);
});

test("PATCH: 표시 이름은 앞뒤 공백을 제거해 저장한다", async () => {
  await settings.PATCH(jsonRequest("PATCH", { displayName: "  홍길동  " }));

  const [update] = db.find("UPDATE profiles");
  assert.match(update.query, /display_name/);
  assert.deepEqual(update.values, [null, "홍길동", "user-1"]);
});

test("PATCH: 표시 이름만 보내면 월 적립금은 기존 값을 유지한다(부분 갱신)", async () => {
  // 설정 > 계정의 '표시 이름 저장'은 displayName 만 보낸다
  const response = await settings.PATCH(jsonRequest("PATCH", { displayName: "홍길동" }));
  assert.equal(response.status, 200);

  const [update] = db.find("UPDATE profiles");
  assert.match(update.query, /monthly_budget = COALESCE\(\?, monthly_budget\)/);
  assert.equal(update.values[0], null, "monthlyBudget 자리에 null → COALESCE 로 기존 값 유지");
});

test("PATCH: 빈 표시 이름은 NULL로 초기화한다", async () => {
  await settings.PATCH(jsonRequest("PATCH", { displayName: "   " }));

  const [update] = db.find("UPDATE profiles");
  assert.deepEqual(update.values, [null, null, "user-1"]);
});

test("PATCH: 표시 이름은 50자로 자른다", async () => {
  await settings.PATCH(jsonRequest("PATCH", { displayName: "가".repeat(80) }));

  const [update] = db.find("UPDATE profiles");
  assert.equal(String(update.values[1]).length, 50);
});

test("DELETE: 현재 계좌의 종목·원가·매수 기록을 지우고 예시 종목을 다시 넣지 않는다", async () => {
  const response = await settings.DELETE(jsonRequest("DELETE"));
  assert.equal(response.status, 200);

  // 세 문장을 한 트랜잭션으로
  assert.equal(db.find("<transaction>").length, 1);
  for (const fragment of ["DELETE FROM purchase_records", "DELETE FROM cost_basis", "DELETE FROM holdings"]) {
    const [call] = db.find(fragment);
    assert.ok(call, `${fragment} 없음`);
    assert.deepEqual(call.values, ["user-1", "acc-1"]);
  }
  assert.equal(db.find("INSERT INTO holdings").length, 0, "예시 종목 묶음을 넣지 않는다");
});

test("PATCH: UPDATE 전에 profiles 행을 보장한다(users 이메일, 월 적립금 0, ON CONFLICT DO NOTHING)", async () => {
  await settings.PATCH(jsonRequest("PATCH", { displayName: "홍길동" }));

  const [ensure] = db.find("INSERT INTO profiles");
  assert.ok(ensure, "profiles 행 보장 INSERT 없음");
  assert.match(ensure.query, /SELECT id, email, 0 FROM users WHERE id = \?/);
  assert.match(ensure.query, /ON CONFLICT DO NOTHING/);
  assert.deepEqual(ensure.values, ["user-1"]);

  const queries = db.calls.map((call) => call.query);
  assert.ok(
    queries.findIndex((q) => q.includes("INSERT INTO profiles")) < queries.findIndex((q) => q.includes("UPDATE profiles")),
    "INSERT 가 UPDATE 보다 먼저여야 한다"
  );
});

test("PATCH: 그래도 갱신된 행이 없으면(삭제된 계정) ok 대신 404", async () => {
  db.setHandler(() => []);
  const response = await settings.PATCH(jsonRequest("PATCH", { monthlyBudget: 1000 }));
  assert.equal(response.status, 404);
});
