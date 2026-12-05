// GET /api/config — 인증, 플래그(환경변수 + 0003), 통화 자릿수
import test, { before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

import { createFakeSql, createSessionState, jsonRequest, readJson } from "@/test/api-helpers";

const session = createSessionState("user-1");
const db = createFakeSql();
mock.module("@/lib/session", { namedExports: session.namedExports });
mock.module("@/lib/db", { namedExports: { sql: db.sql } });

let route: typeof import("@/app/api/config/route");
before(async () => {
  route = await import("@/app/api/config/route");
});

const currencyRows = [
  { code: "KRW", minor_unit: 0, name: "대한민국 원", symbol: "₩" },
  { code: "USD", minor_unit: "2", name: "미국 달러", symbol: "$" },
];

beforeEach(() => {
  db.reset();
  session.state.userId = "user-1";
  delete process.env.FOREIGN_WRITES_ENABLED;
});

test("인증이 없으면 401", async () => {
  session.state.userId = null;
  assert.equal((await route.GET(jsonRequest("GET"))).status, 401);
});

test("플래그 꺼짐: DB 의 0003 표시를 보지 않고 false, 통화 자릿수는 숫자로", async () => {
  db.setHandler((query) => (query.includes("FROM currencies") ? currencyRows : [{ ready: true }]));
  const body = await readJson<{ foreign_writes_enabled: boolean; base_currency: string; currencies: { code: string; minor_unit: number }[] }>(
    await route.GET(jsonRequest("GET"))
  );
  assert.equal(body.foreign_writes_enabled, false);
  assert.equal(body.base_currency, "KRW");
  assert.deepEqual(body.currencies.map((c) => [c.code, c.minor_unit]), [["KRW", 0], ["USD", 2]]);
  assert.equal(db.find("pg_constraint").length, 0);
});

test("플래그 켜짐 + 0003 적용: true / 0003 미적용: false", async () => {
  process.env.FOREIGN_WRITES_ENABLED = "true";
  db.setHandler((query) => (query.includes("FROM currencies") ? currencyRows : [{ ready: true }]));
  assert.equal((await readJson<{ foreign_writes_enabled: boolean }>(await route.GET(jsonRequest("GET")))).foreign_writes_enabled, true);
  db.setHandler((query) => (query.includes("FROM currencies") ? currencyRows : [{ ready: false }]));
  assert.equal((await readJson<{ foreign_writes_enabled: boolean }>(await route.GET(jsonRequest("GET")))).foreign_writes_enabled, false);
});
