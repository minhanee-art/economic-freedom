// 가입 원자성 통합 테스트 — 실제 Postgres에서 이메일 가입이 users 와 profiles 를 함께 만들고,
// 중복 이메일(UNIQUE 위반)이면 둘 다 만들지 않는지 확인한다.
// TEST_DATABASE_URL이 없으면 전체를 건너뛴다. 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after, before, beforeEach, mock } from "node:test";

import { createPgTestDb, type PgTestDb } from "@/test/pg-sql";

process.env.JWT_SECRET ||= "test-only-secret-for-pension-manager";

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString
  ? false
  : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const EMAIL = "atomic-signup@pension.local";

let db: PgTestDb;
let account: typeof import("@/lib/auth-account");

mock.module("@/lib/rate-limit", {
  namedExports: { authRateLimit: async () => true, clientIp: () => "127.0.0.1" },
});

// 가입 뒤 기본 계좌 선택이 쿠키를 읽는다 — 요청 컨텍스트가 없으니 빈 쿠키로 대신한다
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => undefined }) } });

before(async () => {
  if (!connectionString) return;
  db = await createPgTestDb(connectionString);
  mock.module("@/lib/db", { namedExports: { sql: db.sql } });
  await db.pool.query(readFileSync("neon-schema.sql", "utf8"));
  const accounts = await import("@/lib/portfolio-accounts");
  await accounts.ensurePortfolioAccountSchema();
  account = await import("@/lib/auth-account");
});

after(async () => {
  if (db) await db.pool.end();
});

beforeEach(async () => {
  if (!db) return;
  await db.sql`DELETE FROM users WHERE email = ${EMAIL}`;
});

const request = new Request("http://localhost/api/auth/signup", { method: "POST" });

test("이메일 가입: users 와 profiles(월 적립금 0)를 함께 만든다", { skip }, async () => {
  const result = await account.signupWithPassword(request, { email: EMAIL, password: "secret123" });
  assert.equal(result.ok, true);
  const rows = await db.sql`
    SELECT u.email AS user_email, p.email AS profile_email, p.monthly_budget
    FROM users u JOIN profiles p ON p.id = u.id WHERE u.email = ${EMAIL}
  `;
  assert.deepEqual(rows, [{ user_email: EMAIL, profile_email: EMAIL, monthly_budget: 0 }]);
});

test("이메일 가입: 이미 있는 이메일은 409이고 새 행을 남기지 않는다", { skip }, async () => {
  await account.signupWithPassword(request, { email: EMAIL, password: "secret123" });
  const again = await account.signupWithPassword(request, { email: EMAIL, password: "secret123" });
  assert.equal(again.ok, false);
  const [counts] = await db.sql`
    SELECT (SELECT count(*) FROM users WHERE email = ${EMAIL})::int AS users,
           (SELECT count(*) FROM profiles WHERE email = ${EMAIL})::int AS profiles
  `;
  assert.deepEqual(counts, { users: 1, profiles: 1 });
});

test("Google 가입 모양의 문장(display_name 포함)도 한 문장으로 두 행을 만든다", { skip }, async () => {
  // createGoogleUser 와 같은 CTE — 파라미터 타입 추론(::text)이 실제 Postgres 에서 통하는지 확인한다
  const email = EMAIL;
  const rows = await db.sql`
    WITH created AS (
      INSERT INTO users (email, google_id)
      VALUES (${email}, ${"g-atomic"})
      RETURNING id, session_version
    ), profile AS (
      INSERT INTO profiles (id, email, display_name, monthly_budget)
      SELECT id, ${email}::text, ${"홍길동"}::text, 0 FROM created
    )
    SELECT id, session_version FROM created
  `;
  assert.equal(rows.length, 1);
  const [p] = await db.sql`SELECT display_name, monthly_budget FROM profiles WHERE id = ${rows[0].id}`;
  assert.deepEqual(p, { display_name: "홍길동", monthly_budget: 0 });
});
