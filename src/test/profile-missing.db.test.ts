// profiles 행이 없는 계정 통합 테스트 — 실제 Postgres에서 설정 조회·/api/me·표시 이름/월 적립금 저장이
// 행이 없어도 깨지지 않는지(이메일은 users 기준, 저장은 조용히 사라지지 않음) 확인한다.
// TEST_DATABASE_URL이 없으면 전체를 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after, before, beforeEach, mock } from "node:test";

import { jsonRequest } from "@/test/api-helpers";
import { createPgTestDb, type PgTestDb } from "@/test/pg-sql";

process.env.JWT_SECRET ||= "test-only-secret-for-pension-manager";

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString
  ? false
  : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const USER = "dddddddd-0000-4000-8000-000000000001";
const EMAIL = "no-profile@pension.local";

const session = { userId: USER as string | null };
let db: PgTestDb;
let queries: typeof import("@/lib/queries");
let settings: typeof import("@/app/api/settings/route");
let me: typeof import("@/app/api/me/route");

mock.module("@/lib/session", {
  namedExports: {
    getSession: async () => (session.userId ? { userId: session.userId } : null),
    getBearerSession: async () => null,
    getRequestSession: async () => (session.userId ? { userId: session.userId, source: "cookie" as const } : null),
  },
});

before(async () => {
  if (!connectionString) return;
  db = await createPgTestDb(connectionString);
  mock.module("@/lib/db", { namedExports: { sql: db.sql } });
  await db.pool.query(readFileSync("neon-schema.sql", "utf8"));
  const accounts = await import("@/lib/portfolio-accounts");
  await accounts.ensurePortfolioAccountSchema();
  queries = await import("@/lib/queries");
  settings = await import("@/app/api/settings/route");
  me = await import("@/app/api/me/route");
});

after(async () => {
  if (db) await db.pool.end();
});

beforeEach(async () => {
  if (!db) return;
  session.userId = USER;
  await db.sql`DELETE FROM users WHERE id = ${USER}`;
  // users 행만 있고 profiles 행은 없는 계정(가입 중간 실패·예전 계정)
  await db.sql`INSERT INTO users (id, email) VALUES (${USER}, ${EMAIL})`;
});

const profileRows = () => db.sql`SELECT email, display_name, monthly_budget FROM profiles WHERE id = ${USER}`;

test("설정 조회: profiles 행이 없어도 users 이메일이 나오고 행이 만들어진다(월 적립금 0)", { skip }, async () => {
  assert.equal((await profileRows()).length, 0);
  const profile = await queries.getProfile(USER);
  assert.equal(profile?.email, EMAIL);
  assert.equal(Number(profile?.monthly_budget), 0);
  assert.deepEqual(await profileRows(), [{ email: EMAIL, display_name: null, monthly_budget: 0 }]);
});

test("설정 조회: 존재하지 않는 사용자는 null이고 행을 만들지 않는다", { skip }, async () => {
  const ghost = "dddddddd-0000-4000-8000-0000000000ff";
  assert.equal(await queries.getProfile(ghost), null);
  assert.equal((await db.sql`SELECT 1 FROM profiles WHERE id = ${ghost}`).length, 0);
});

test("표시 이름 PATCH: profiles 행이 없어도 실제로 저장된다", { skip }, async () => {
  const response = await settings.PATCH(jsonRequest("PATCH", { displayName: "  홍길동  " }));
  assert.equal(response.status, 200);
  assert.deepEqual(await profileRows(), [{ email: EMAIL, display_name: "홍길동", monthly_budget: 0 }]);
  assert.equal((await queries.getProfile(USER))?.display_name, "홍길동");
});

test("월 적립금 PATCH: profiles 행이 없어도 저장되고, 표시 이름은 건드리지 않는다", { skip }, async () => {
  const response = await settings.PATCH(jsonRequest("PATCH", { monthlyBudget: 250_000 }));
  assert.equal(response.status, 200);
  assert.deepEqual(await profileRows(), [{ email: EMAIL, display_name: null, monthly_budget: 250_000 }]);
});

test("PATCH: 이미 있는 행의 이메일·값은 덮어쓰지 않는다(ON CONFLICT DO NOTHING)", { skip }, async () => {
  await db.sql`INSERT INTO profiles (id, email, display_name, monthly_budget) VALUES (${USER}, ${"old@pension.local"}, ${"기존"}, ${100})`;
  const response = await settings.PATCH(jsonRequest("PATCH", { monthlyBudget: 200 }));
  assert.equal(response.status, 200);
  assert.deepEqual(await profileRows(), [{ email: "old@pension.local", display_name: "기존", monthly_budget: 200 }]);
});

test("PATCH: 계정이 삭제된 세션이면 ok 대신 404", { skip }, async () => {
  await db.sql`DELETE FROM users WHERE id = ${USER}`;
  const response = await settings.PATCH(jsonRequest("PATCH", { displayName: "x" }));
  assert.equal(response.status, 404);
});

test("GET /api/me: profiles 행이 없어도 로그인한 이메일을 돌려준다", { skip }, async () => {
  const response = await me.GET(new Request("http://localhost/api/me"));
  assert.equal(response.status, 200);
  const body = (await response.json()) as { email: string | null; displayName: string | null };
  assert.equal(body.email, EMAIL);
  assert.equal(body.displayName, null);
});
