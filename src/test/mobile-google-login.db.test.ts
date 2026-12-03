// 모바일 Google 로그인 통합 테스트 — 실제 Postgres에 neon-schema.sql(+ 코드 안 CREATE/ALTER)을 적용하고
// 시작(모바일 모드) → 콜백(1회용 코드 딥링크) → 교환(PKCE verifier) 흐름을 실제 SQL로 확인한다.
// DB가 필요 없는 시작 라우트 검증은 항상 돌고, 나머지는 TEST_DATABASE_URL이 없으면 건너뛴다.
// 실행: scripts/verify-snapshot-db.sh
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after, before, beforeEach, mock } from "node:test";
import bcrypt from "bcryptjs";

import { createPgTestDb, type PgTestDb } from "@/test/pg-sql";

process.env.JWT_SECRET ||= "test-only-secret-for-pension-manager";
process.env.GOOGLE_CLIENT_ID ||= "test-client";
process.env.GOOGLE_CLIENT_SECRET ||= "test-secret";

const connectionString = process.env.TEST_DATABASE_URL;
const skip = connectionString
  ? false
  : "TEST_DATABASE_URL이 없어 건너뜀 (scripts/verify-snapshot-db.sh로 실행)";

const SQUAT = { id: "cccccccc-0000-4000-8000-000000000001", email: "victim@pension.local" };
const ATTACKER_PASSWORD = "attacker-password";
const DEEP_LINK = "economicfreedom://auth/google";

const rateLimit = { allow: true, keys: [] as string[] };
mock.module("@/lib/rate-limit", {
  namedExports: {
    authRateLimit: async (key: string) => {
      rateLimit.keys.push(key);
      return rateLimit.allow;
    },
    clientIp: () => "127.0.0.1",
  },
});

// 새 사용자 기본 계좌 선택이 cookies()를 읽는다 — 테스트에는 요청 스코프가 없으므로 빈 쿠키 저장소로 대신한다
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => undefined }) } });

const google = {
  profile: {} as Record<string, unknown>,
  /** 토큰 엔드포인트 장애 흉내 — throw: 네트워크 예외, bad-json: 200인데 본문이 JSON이 아님 */
  fault: null as "throw" | "bad-json" | null,
};
const realFetch = globalThis.fetch;

let db: PgTestDb;
let session: typeof import("@/lib/session");
let mobileAuth: typeof import("@/lib/mobile-google-auth");
let start: typeof import("@/app/api/auth/google/route");
let callback: typeof import("@/app/api/auth/google/callback/route");
let exchange: typeof import("@/app/api/mobile/auth/google/exchange/route");
let login: typeof import("@/app/api/mobile/auth/login/route");
let NextRequest: typeof import("next/server").NextRequest;

before(async () => {
  if (connectionString) {
    db = await createPgTestDb(connectionString);
    mock.module("@/lib/db", { namedExports: { sql: db.sql } });
    await db.pool.query(readFileSync("neon-schema.sql", "utf8"));
    const accounts = await import("@/lib/portfolio-accounts");
    await accounts.ensurePortfolioAccountSchema();
  }

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      if (google.fault === "throw") throw new TypeError("fetch failed");
      if (google.fault === "bad-json") return new Response("<html>oops</html>", { status: 200 });
      return Response.json({ access_token: "google-access" });
    }
    if (url.startsWith("https://www.googleapis.com/oauth2/v2/userinfo")) return Response.json(google.profile);
    throw new Error(`예상하지 못한 fetch: ${url}`);
  }) as typeof fetch;

  session = await import("@/lib/session");
  mobileAuth = await import("@/lib/mobile-google-auth");
  start = await import("@/app/api/auth/google/route");
  callback = await import("@/app/api/auth/google/callback/route");
  exchange = await import("@/app/api/mobile/auth/google/exchange/route");
  login = await import("@/app/api/mobile/auth/login/route");
  NextRequest = (await import("next/server")).NextRequest;
});

after(async () => {
  globalThis.fetch = realFetch;
  if (db) await db.pool.end();
});

function pkce() {
  const verifier = randomBytes(48).toString("base64url"); // 64자, [A-Za-z0-9_-]
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

const startRequest = (query: string, cookie?: string) =>
  new NextRequest(`https://pension.test/api/auth/google${query}`, cookie ? { headers: { cookie } } : undefined);

const callbackRequest = (challenge: string | null, state = "s1") =>
  new NextRequest(`https://pension.test/api/auth/google/callback?code=c1&state=${state}`, {
    headers: { cookie: challenge ? `g_oauth_state=s1; g_oauth_mobile_challenge=${challenge}` : "g_oauth_state=s1" },
  });

const exchangeRequest = (body: unknown) =>
  new Request("https://pension.test/api/mobile/auth/google/exchange", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

function location(response: Response): URL {
  return new URL(response.headers.get("location") ?? "");
}

function setCookies(response: Response): string[] {
  return response.headers.getSetCookie();
}

/** 콜백(모바일)을 거쳐 딥링크의 1회용 코드를 얻는다 */
async function mobileCode(challenge: string): Promise<string> {
  const response = await callback.GET(callbackRequest(challenge));
  assert.equal(response.status, 302);
  const url = location(response);
  assert.equal(`${url.protocol}//${url.host}${url.pathname}`, DEEP_LINK);
  const code = url.searchParams.get("code");
  assert.ok(code);
  return code;
}

async function userRow(id: string) {
  const [row] = await db.sql`SELECT password_hash, google_id, session_version FROM users WHERE id = ${id}`;
  return row;
}

beforeEach(async () => {
  rateLimit.allow = true;
  rateLimit.keys.length = 0;
  google.fault = null;
  google.profile = { id: "g-victim", email: "Victim@Pension.local", verified_email: true, name: "피해자" };
  if (!db) return;
  await db.sql`DELETE FROM users`;
  await db.sql`INSERT INTO users (id, email, password_hash) VALUES (${SQUAT.id}, ${SQUAT.email}, ${await bcrypt.hash(ATTACKER_PASSWORD, 4)})`;
  await db.sql`INSERT INTO profiles (id, email, display_name) VALUES (${SQUAT.id}, ${SQUAT.email}, ${"피해자"})`;
  await db.sql`
    INSERT INTO portfolio_accounts (user_id, name, telegram_chat_id, display_order)
    VALUES (${SQUAT.id}, ${"내 계좌"}, ${"99999"}, ${0})
  `;
});

// ── 시작 라우트(DB 불필요) ─────────────────────

test("시작: mobile=1 + 올바른 challenge → Google로 리다이렉트, state·challenge를 httpOnly 쿠키로 보관", async () => {
  const { challenge } = pkce();
  const response = await start.GET(startRequest(`?mobile=1&challenge=${challenge}`));
  assert.equal(location(response).origin, "https://accounts.google.com");
  assert.equal(location(response).searchParams.get("redirect_uri"), "https://pension.test/api/auth/google/callback");
  const cookies = setCookies(response);
  const mobileCookie = cookies.find((item) => item.startsWith("g_oauth_mobile_challenge="));
  assert.ok(mobileCookie);
  assert.ok(mobileCookie.startsWith(`g_oauth_mobile_challenge=${challenge};`));
  assert.match(mobileCookie, /HttpOnly/i);
  assert.ok(cookies.some((item) => /^g_oauth_state=[^;]+;.*HttpOnly/i.test(item)));
});

test("시작: challenge 형식이 틀리거나 mobile 값이 1이 아니면 400", async () => {
  const { challenge } = pkce();
  for (const query of [
    "?mobile=1",
    "?mobile=1&challenge=short",
    `?mobile=1&challenge=${challenge}=`,
    `?mobile=1&challenge=${challenge.slice(0, 42)}+`,
    `?mobile=true&challenge=${challenge}`,
  ]) {
    const response = await start.GET(startRequest(query));
    assert.equal(response.status, 400, query);
    assert.equal(response.headers.get("location"), null);
    assert.equal(typeof ((await response.json()) as { error: unknown }).error, "string");
  }
});

test("시작: mobile 파라미터가 없으면 웹 동작 그대로이고, 남은 모바일 쿠키는 지운다", async () => {
  const response = await start.GET(startRequest("", "g_oauth_mobile_challenge=leftover"));
  assert.equal(location(response).origin, "https://accounts.google.com");
  const cookies = setCookies(response);
  assert.ok(cookies.some((item) => item.startsWith("g_oauth_state=")));
  const cleared = cookies.find((item) => item.startsWith("g_oauth_mobile_challenge="));
  assert.ok(cleared, "모바일 쿠키 삭제 Set-Cookie가 있어야 한다");
  assert.match(cleared, /^g_oauth_mobile_challenge=;/);
});

// ── 콜백 + 교환 ─────────────────────────────────

// 이 파일에서 ensureMobileGoogleAuthSchema 가 처음 불리기 전에 돌아야 한다(인스턴스당 한 번만 실행)
test("기존 테이블(session_version·password_cleared 없음): 보강 컬럼을 추가하고, 그 전에 발급된 코드는 교환되지 않는다", { skip }, async () => {
  await db.sql`ALTER TABLE mobile_auth_codes DROP COLUMN session_version, DROP COLUMN password_cleared`;
  const { verifier, challenge } = pkce();
  const legacyCode = randomBytes(32).toString("base64url");
  await db.sql`
    INSERT INTO mobile_auth_codes (user_id, code_hash, challenge, expires_at)
    VALUES (${SQUAT.id}, ${mobileAuth.hashMobileCode(legacyCode)}, ${challenge}, NOW() + interval '2 minutes')
  `;

  const legacy = await exchange.POST(exchangeRequest({ code: legacyCode, verifier }));
  assert.equal(legacy.status, 401, "세션 버전이 없는(NULL) 코드는 통과하지 않는다");
  const columns = await db.sql`
    SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_name = 'mobile_auth_codes' AND column_name IN ('session_version', 'password_cleared')
    ORDER BY column_name
  `;
  assert.deepEqual(columns, [
    { column_name: "password_cleared", data_type: "boolean", is_nullable: "NO", column_default: "false" },
    { column_name: "session_version", data_type: "integer", is_nullable: "YES", column_default: null },
  ]);

  // 보강 뒤 새로 발급한 코드는 정상 교환
  const fresh = pkce();
  const code = await mobileCode(fresh.challenge);
  assert.equal((await exchange.POST(exchangeRequest({ code, verifier: fresh.verifier }))).status, 200);
});

test("성공(첫 연결): 딥링크로 1회용 코드, 세션 쿠키 없음, 교환하면 login과 같은 모양의 토큰 — 선점 차단 규칙도 그대로", { skip }, async () => {
  const { verifier, challenge } = pkce();
  const attackerToken = await session.signToken(SQUAT.id, 0);

  const response = await callback.GET(callbackRequest(challenge));
  assert.equal(response.status, 302);
  const cookies = setCookies(response);
  assert.ok(!cookies.some((item) => item.startsWith("pension-session=")), "모바일 모드는 세션 쿠키를 심지 않는다");
  assert.ok(cookies.some((item) => /^g_oauth_mobile_challenge=;/.test(item)));
  assert.ok(cookies.some((item) => /^g_oauth_state=;/.test(item)));
  const code = location(response).searchParams.get("code") ?? "";
  assert.match(code, /^[A-Za-z0-9_-]{43}$/);

  // 계정 선점 차단: 비밀번호 무효화·세션 버전 +1·텔레그램 chat_id 삭제
  assert.deepEqual(await userRow(SQUAT.id), { password_hash: null, google_id: "g-victim", session_version: 1 });
  const [account] = await db.sql`SELECT telegram_chat_id FROM portfolio_accounts WHERE user_id = ${SQUAT.id}`;
  assert.equal(account.telegram_chat_id, null);
  assert.equal(await session.verifyToken(attackerToken), null);

  // DB에는 원문 코드가 없고 해시만 있다
  const stored = await db.sql`SELECT code_hash, challenge, session_version, password_cleared FROM mobile_auth_codes`;
  assert.equal(stored.length, 1);
  assert.notEqual(stored[0].code_hash, code);
  assert.ok(!String(stored[0].code_hash).includes(code));
  assert.equal(stored[0].challenge, challenge);
  assert.equal(stored[0].session_version, 1, "첫 연결로 올라간 뒤의 세션 버전에 묶인다");
  assert.equal(stored[0].password_cleared, true);

  const exchanged = await exchange.POST(exchangeRequest({ code, verifier }));
  assert.equal(exchanged.status, 200);
  const body = (await exchanged.json()) as {
    ok: boolean;
    token: string;
    user: Record<string, unknown>;
    passwordCleared?: boolean;
  };
  assert.equal(body.ok, true);
  assert.equal(body.passwordCleared, true, "첫 연결로 비밀번호가 무효화됐음을 앱에 알린다");
  assert.deepEqual(body.user, { id: SQUAT.id, email: SQUAT.email, displayName: "피해자" });
  assert.equal(await session.verifyToken(body.token), SQUAT.id);
  assert.deepEqual(rateLimit.keys, ["mobile-google-exchange:127.0.0.1"]);

  // 응답 키 모양이 이메일 로그인과 같다(선택 필드 passwordCleared 만 추가)
  await db.sql`UPDATE users SET password_hash = ${await bcrypt.hash("new-password", 4)} WHERE id = ${SQUAT.id}`;
  const viaLogin = await login.POST(
    new Request("https://pension.test/api/mobile/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: SQUAT.email, password: "new-password" }),
    })
  );
  const loginBody = (await viaLogin.json()) as { user: Record<string, unknown> };
  assert.deepEqual(Object.keys(body).filter((key) => key !== "passwordCleared").sort(), Object.keys(loginBody).sort());

  // 이미 연결된 계정으로 다시 로그인하면 passwordCleared 는 없다
  const again = pkce();
  const againCode = await mobileCode(again.challenge);
  const againBody = (await (await exchange.POST(exchangeRequest({ code: againCode, verifier: again.verifier }))).json()) as {
    passwordCleared?: boolean;
  };
  assert.equal(againBody.passwordCleared, undefined);
  assert.equal((await userRow(SQUAT.id)).password_hash !== null, true, "재로그인은 비밀번호를 다시 무효화하지 않는다");
  assert.deepEqual(body.user, loginBody.user);
});

test("성공(새 사용자): 계정을 만들고 교환한 토큰이 그 사용자로 통과", { skip }, async () => {
  google.profile = { id: "g-new", email: "new@pension.local", verified_email: true, name: "새 사용자" };
  const { verifier, challenge } = pkce();
  const code = await mobileCode(challenge);
  const exchanged = await exchange.POST(exchangeRequest({ code, verifier }));
  assert.equal(exchanged.status, 200);
  const body = (await exchanged.json()) as {
    token: string;
    user: { id: string; email: string; displayName: string };
    passwordCleared?: boolean;
  };
  assert.equal(body.passwordCleared, undefined, "새 계정은 무효화할 비밀번호가 없다");
  assert.equal(body.user.email, "new@pension.local");
  assert.equal(body.user.displayName, "새 사용자");
  assert.equal(await session.verifyToken(body.token), body.user.id);
});

test("코드 재사용 거부: 두 번째 교환은 401, 동시 교환 두 번 중 하나만 성공", { skip }, async () => {
  const first = pkce();
  const code = await mobileCode(first.challenge);
  assert.equal((await exchange.POST(exchangeRequest({ code, verifier: first.verifier }))).status, 200);
  const reused = await exchange.POST(exchangeRequest({ code, verifier: first.verifier }));
  assert.equal(reused.status, 401);
  assert.equal(typeof ((await reused.json()) as { error: unknown }).error, "string");

  const second = pkce();
  const raceCode = await mobileCode(second.challenge);
  const results = await Promise.all(
    Array.from({ length: 4 }, () => exchange.POST(exchangeRequest({ code: raceCode, verifier: second.verifier })))
  );
  assert.deepEqual(results.map((item) => item.status).sort(), [200, 401, 401, 401]);
  assert.equal((await db.sql`SELECT count(*)::int AS n FROM mobile_auth_codes`)[0].n, 0);
});

test("verifier 불일치: 401이고 코드는 소비되지 않아 올바른 verifier로는 교환된다", { skip }, async () => {
  const { verifier, challenge } = pkce();
  const code = await mobileCode(challenge);
  const wrong = await exchange.POST(exchangeRequest({ code, verifier: pkce().verifier }));
  assert.equal(wrong.status, 401);
  // challenge 자체를 verifier로 보내도 통과하지 않는다
  assert.equal((await exchange.POST(exchangeRequest({ code, verifier: challenge }))).status, 401);
  assert.equal((await exchange.POST(exchangeRequest({ code, verifier }))).status, 200);
});

test("만료: 2분이 지난 코드는 401", { skip }, async () => {
  const { verifier, challenge } = pkce();
  const code = await mobileCode(challenge);
  const [row] = await db.sql`SELECT EXTRACT(EPOCH FROM expires_at - created_at)::float AS ttl FROM mobile_auth_codes`;
  assert.ok(Number(row.ttl) > 0 && Number(row.ttl) <= 120, `TTL ${row.ttl}초`);
  await db.sql`UPDATE mobile_auth_codes SET expires_at = NOW() - interval '1 second'`;
  assert.equal((await exchange.POST(exchangeRequest({ code, verifier }))).status, 401);
});

test("발급 후 session_version 이 오르면(비밀번호 변경 등 세션 폐기) 미교환 코드는 거부된다", { skip }, async () => {
  const { verifier, challenge } = pkce();
  const code = await mobileCode(challenge);
  await db.sql`UPDATE users SET session_version = session_version + 1 WHERE id = ${SQUAT.id}`;
  const rejected = await exchange.POST(exchangeRequest({ code, verifier }));
  assert.equal(rejected.status, 401);
  assert.equal(typeof ((await rejected.json()) as { error: unknown }).error, "string");
});

test("토큰은 교환 시점의 session_version(= 발급 당시 값)으로 발급되어 검증을 통과한다", { skip }, async () => {
  const { verifier, challenge } = pkce();
  const code = await mobileCode(challenge);
  const body = (await (await exchange.POST(exchangeRequest({ code, verifier }))).json()) as { token: string };
  const claims = await session.decodeToken(body.token);
  assert.equal(claims?.sessionVersion, (await userRow(SQUAT.id)).session_version);
  assert.equal(await session.verifyToken(body.token), SQUAT.id);
});

test("모바일 콜백 예외(fetch 예외·JSON 파싱 실패·DB 오류) → 500 대신 쿠키 지우고 딥링크 google_failed, 로그에 비밀값 없음", { skip }, async (t) => {
  const logged: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logged.push(args.map(String).join(" ")));
  const { challenge } = pkce();

  const expectMobileFailure = async (label: string) => {
    const response = await callback.GET(callbackRequest(challenge));
    assert.equal(response.status, 302, label);
    assert.equal(response.headers.get("location"), `${DEEP_LINK}?error=google_failed`, label);
    const cookies = setCookies(response);
    assert.ok(!cookies.some((item) => item.startsWith("pension-session=")), label);
    assert.ok(cookies.some((item) => /^g_oauth_mobile_challenge=;/.test(item)), label);
    assert.ok(cookies.some((item) => /^g_oauth_state=;/.test(item)), label);
  };

  google.fault = "throw";
  await expectMobileFailure("fetch 예외");
  google.fault = "bad-json";
  await expectMobileFailure("JSON 파싱 실패");
  google.fault = null;

  // DB 오류: 스키마 준비가 끝난 뒤 코드 테이블이 사라진 상황
  await db.sql`ALTER TABLE mobile_auth_codes RENAME TO mobile_auth_codes_off`;
  try {
    await expectMobileFailure("DB 오류");
  } finally {
    await db.sql`ALTER TABLE mobile_auth_codes_off RENAME TO mobile_auth_codes`;
  }

  assert.equal(logged.length, 3);
  for (const line of logged) {
    assert.ok(!line.includes(challenge) && !line.includes("google-access") && !line.includes("c1"), line);
  }
});

test("웹 모드 콜백의 예외 동작은 그대로(던진다)", { skip }, async () => {
  google.fault = "throw";
  await assert.rejects(() => callback.GET(callbackRequest(null)));
});

test("교환 예외(DB 오류) → 500 한국어 { error }, 로그에 코드·verifier 없음", { skip }, async (t) => {
  const logged: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logged.push(args.map(String).join(" ")));
  const { verifier, challenge } = pkce();
  const code = await mobileCode(challenge);

  await db.sql`ALTER TABLE mobile_auth_codes RENAME TO mobile_auth_codes_off`;
  let response: Response;
  try {
    response = await exchange.POST(exchangeRequest({ code, verifier }));
  } finally {
    await db.sql`ALTER TABLE mobile_auth_codes_off RENAME TO mobile_auth_codes`;
  }
  assert.equal(response.status, 500);
  const body = (await response.json()) as { error: string; token?: unknown };
  assert.match(body.error, /[가-힣]/);
  assert.equal(body.token, undefined);
  assert.equal(logged.length, 1);
  assert.ok(!logged[0].includes(code) && !logged[0].includes(verifier), logged[0]);

  // 예외로 코드가 사라지지 않았다 — 복구 뒤 정상 교환
  assert.equal((await exchange.POST(exchangeRequest({ code, verifier }))).status, 200);
});

test("실패 리다이렉트: state 불일치·미확인 이메일·다른 Google 계정 → 딥링크 error, 세션 쿠키·코드 없음", { skip }, async () => {
  const { challenge } = pkce();
  const cases: [() => void, NextRequestFactory, string][] = [
    [() => {}, () => callbackRequest(challenge, "other-state"), "google_failed"],
    [() => (google.profile = { ...google.profile, verified_email: false }), () => callbackRequest(challenge), "google_unverified"],
    [
      () => (google.profile = { id: "g-attacker", email: SQUAT.email, verified_email: true }),
      () => callbackRequest(challenge),
      "google_conflict",
    ],
  ];
  // google_conflict를 만들려면 이메일이 다른 Google 계정에 이미 연결돼 있어야 한다
  await db.sql`UPDATE users SET google_id = ${"g-victim"} WHERE id = ${SQUAT.id}`;
  for (const [arrange, request, reason] of cases) {
    arrange();
    const response = await callback.GET(request());
    assert.equal(response.status, 302, reason);
    assert.equal(response.headers.get("location"), `${DEEP_LINK}?error=${reason}`);
    const cookies = setCookies(response);
    assert.ok(!cookies.some((item) => item.startsWith("pension-session=")), reason);
    assert.ok(cookies.some((item) => /^g_oauth_mobile_challenge=;/.test(item)), reason);
  }
  assert.equal((await db.sql`SELECT count(*)::int AS n FROM mobile_auth_codes`)[0].n, 0);
  // 위조된(형식이 틀린) challenge 쿠키도 웹 세션으로 새지 않고 딥링크 실패로 끝난다
  const forged = await callback.GET(callbackRequest("not-a-challenge"));
  assert.equal(forged.headers.get("location"), `${DEEP_LINK}?error=google_failed`);
});

test("모바일 쿠키가 없으면 콜백은 기존 웹 동작(세션 쿠키 + /dashboard)", { skip }, async () => {
  const response = await callback.GET(callbackRequest(null));
  assert.equal(location(response).origin, "https://pension.test");
  assert.ok(setCookies(response).some((item) => item.startsWith("pension-session=")));
  assert.equal((await db.sql`SELECT count(*)::int AS n FROM mobile_auth_codes`)[0].n, 0);
});

test("교환: 형식 오류 400, 레이트리밋 초과 429", { skip }, async () => {
  const { verifier } = pkce();
  for (const body of ["not json", {}, { code: "short", verifier }, { code: "a".repeat(43), verifier: "short" }, { code: 1, verifier }]) {
    const response = await exchange.POST(exchangeRequest(body));
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(typeof ((await response.json()) as { error: unknown }).error, "string");
  }
  rateLimit.allow = false;
  const limited = await exchange.POST(exchangeRequest({ code: "a".repeat(43), verifier }));
  assert.equal(limited.status, 429);
});

type NextRequestFactory = () => InstanceType<typeof import("next/server").NextRequest>;
