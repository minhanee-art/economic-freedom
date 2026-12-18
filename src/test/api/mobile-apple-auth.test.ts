// 모바일 Apple 로그인 — identityToken 검증(verifyAppleIdentityToken) + POST /api/mobile/auth/apple 라우트 테스트
import test, { before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";

import { answerSessionVersion, createFakeSql, jsonRequest, readJson } from "@/test/api-helpers";

process.env.JWT_SECRET ||= "test-only-secret-for-pension-manager";

const db = createFakeSql();
const rateLimit = { allow: true, keys: [] as string[] };
let verifyMock: (token: string, nonce: string) => Promise<{ sub: string; email: string | null; emailVerified: boolean } | null>;
const savedRefreshTokens: Array<{ userId: string; code: unknown }> = [];

mock.module("@/lib/db", { namedExports: { sql: db.sql } });
mock.module("@/lib/rate-limit", {
  namedExports: {
    authRateLimit: async (key: string) => {
      rateLimit.keys.push(key);
      return rateLimit.allow;
    },
    clientIp: () => "127.0.0.1",
  },
});
mock.module("@/lib/portfolio-accounts", {
  namedExports: {
    ACCOUNT_COOKIE: "pension-account",
    ensurePortfolioAccountSchema: async () => {},
    getActivePortfolioAccountId: async () => "acc-new",
    getPortfolioAccounts: async () => [],
  },
});

let realAppleAuth: typeof import("@/lib/apple-auth");
let route: typeof import("@/app/api/mobile/auth/apple/route");
let verifyToken: typeof import("@/lib/session").verifyToken;

const VALID_NONCE = "a".repeat(43);

before(async () => {
  realAppleAuth = await import("@/lib/apple-auth");
  const session = await import("@/lib/session");
  verifyToken = session.verifyToken;

  mock.module("@/lib/apple-auth", {
    namedExports: {
      ...realAppleAuth,
      verifyAppleIdentityToken: (token: string, nonce: string) => verifyMock(token, nonce),
      saveAppleRefreshToken: async (userId: string, code: unknown) => {
        savedRefreshTokens.push({ userId, code });
      },
    },
  });

  route = await import("@/app/api/mobile/auth/apple/route");
});

type UserRow = {
  id: string;
  email: string;
  apple_id: string | null;
  google_id: string | null;
  password_hash: string | null;
  session_version: number;
  display_name: string | null;
};

let rows: UserRow[];
let clearedTelegramFor: string[];

function setupDb(initial: UserRow[]) {
  rows = initial.map((r) => ({ ...r }));
  clearedTelegramFor = [];
  db.setHandler((query, values) => {
    const versions = new Map(rows.map((r) => [r.id, r.session_version]));
    const version = answerSessionVersion(query, values, versions);
    if (version) return version;

    if (query.startsWith("ALTER TABLE") || query.startsWith("CREATE UNIQUE INDEX")) return [];

    if (query.includes("WHERE u.apple_id =")) {
      const found = rows.find((r) => r.apple_id === values[0]);
      return found ? [found] : [];
    }

    if (query.includes("WHERE lower(email) =")) {
      const email = String(values[0]).toLowerCase();
      const found = rows.find((r) => r.email.toLowerCase() === email);
      return found ? [{ id: found.id, apple_id: found.apple_id, had_password: found.password_hash !== null }] : [];
    }

    if (query.includes("UPDATE users") && query.includes("SET apple_id =")) {
      const [appleId, userId] = values as [string, string];
      const found = rows.find((r) => r.id === userId && r.apple_id === null);
      if (!found) return [];
      found.apple_id = appleId;
      found.password_hash = null;
      found.session_version += 1;
      clearedTelegramFor.push(found.id);
      return [{ id: found.id, email: found.email, session_version: found.session_version, display_name: found.display_name }];
    }

    if (query.includes("INSERT INTO users (email, apple_id)")) {
      const [email, appleId, , displayName] = values as [string, string, string, string];
      if (rows.some((r) => r.email.toLowerCase() === email.toLowerCase() || r.apple_id === appleId)) {
        const err = Object.assign(new Error("unique violation"), { code: "23505" });
        throw err;
      }
      const created: UserRow = {
        id: "user-apple-new",
        email,
        apple_id: appleId,
        google_id: null,
        password_hash: null,
        session_version: 0,
        display_name: displayName,
      };
      rows.push(created);
      return [{ id: created.id, session_version: 0 }];
    }

    return [];
  });
}

beforeEach(() => {
  db.reset();
  realAppleAuth.resetAppleAuthSchemaCache();
  setupDb([]);
  rateLimit.allow = true;
  rateLimit.keys.length = 0;
  savedRefreshTokens.length = 0;
  verifyMock = async () => ({ sub: "apple-sub-1", email: "user@example.com", emailVerified: true });
});

test("verifyAppleIdentityToken: 유효한 RS256 토큰과 일치하는 nonce 를 통과시킨다", async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "apple-test-key";
  jwk.alg = "RS256";
  const jwks = createLocalJWKSet({ keys: [jwk] });

  const sign = (claims: Record<string, unknown>, opts?: { aud?: string; iss?: string; exp?: string }) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "apple-test-key" })
      .setIssuer(opts?.iss ?? "https://appleid.apple.com")
      .setAudience(opts?.aud ?? "family.pension.plan")
      .setIssuedAt()
      .setExpirationTime(opts?.exp ?? "5m")
      .sign(privateKey);

  const hashed = realAppleAuth.hashAppleNonce(VALID_NONCE);

  const okToken = await sign({ sub: "001.abc", email: "Test@Example.com", email_verified: "true", nonce: hashed });
  assert.deepEqual(await realAppleAuth.verifyAppleIdentityToken(okToken, VALID_NONCE, { jwks }), {
    sub: "001.abc",
    email: "test@example.com",
    emailVerified: true,
  });

  // nonce 불일치 거부
  assert.equal(await realAppleAuth.verifyAppleIdentityToken(okToken, "b".repeat(43), { jwks }), null);

  // aud 불일치 거부
  const wrongAud = await sign({ sub: "001.abc", nonce: hashed }, { aud: "other.bundle.id" });
  assert.equal(await realAppleAuth.verifyAppleIdentityToken(wrongAud, VALID_NONCE, { jwks }), null);

  // iss 불일치 거부
  const wrongIss = await sign({ sub: "001.abc", nonce: hashed }, { iss: "https://evil.example" });
  assert.equal(await realAppleAuth.verifyAppleIdentityToken(wrongIss, VALID_NONCE, { jwks }), null);
});

test("POST /api/mobile/auth/apple: 잘못된 nonce·토큰 누락은 400", async () => {
  assert.equal((await route.POST(jsonRequest("POST", { identityToken: "", nonce: VALID_NONCE }))).status, 400);
  assert.equal((await route.POST(jsonRequest("POST", { identityToken: "tok", nonce: "short" }))).status, 400);
});

test("POST /api/mobile/auth/apple: 레이트리밋 초과는 429", async () => {
  rateLimit.allow = false;
  const res = await route.POST(jsonRequest("POST", { identityToken: "tok", nonce: VALID_NONCE }));
  assert.equal(res.status, 429);
});

test("POST /api/mobile/auth/apple: 검증 실패는 401", async () => {
  verifyMock = async () => null;
  const res = await route.POST(jsonRequest("POST", { identityToken: "bad", nonce: VALID_NONCE }));
  assert.equal(res.status, 401);
});

test("POST /api/mobile/auth/apple: 신규 사용자를 생성하고 Bearer 토큰을 돌려준다", async () => {
  const res = await route.POST(
    jsonRequest("POST", {
      identityToken: "tok",
      nonce: VALID_NONCE,
      fullName: "김 민한",
      authorizationCode: "auth-code-1",
    })
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("set-cookie"), null);
  const body = await readJson<{ ok: boolean; token: string; user: { id: string; email: string; displayName: string }; passwordCleared?: boolean }>(res);
  assert.equal(body.ok, true);
  assert.deepEqual(body.user, { id: "user-apple-new", email: "user@example.com", displayName: "김 민한" });
  assert.equal(body.passwordCleared, undefined);
  assert.equal(await verifyToken(body.token), "user-apple-new");
  assert.deepEqual(savedRefreshTokens, [{ userId: "user-apple-new", code: "auth-code-1" }]);
});

test("POST /api/mobile/auth/apple: 이미 연결된 사용자는 토큰에 email 이 없어도 로그인된다", async () => {
  setupDb([
    {
      id: "u-existing",
      email: "hidden@privaterelay.appleid.com",
      apple_id: "apple-sub-1",
      google_id: null,
      password_hash: null,
      session_version: 2,
      display_name: "민한",
    },
  ]);
  verifyMock = async () => ({ sub: "apple-sub-1", email: null, emailVerified: false });

  const res = await route.POST(jsonRequest("POST", { identityToken: "tok", nonce: VALID_NONCE }));
  assert.equal(res.status, 200);
  const body = await readJson<{ ok: boolean; token: string; user: { id: string; email: string } }>(res);
  assert.equal(body.user.id, "u-existing");
  assert.equal(await verifyToken(body.token), "u-existing");
});

test("POST /api/mobile/auth/apple: 기존 비밀번호 계정에 처음 연결하면 비밀번호를 무효화하고 세션을 올린다", async () => {
  setupDb([
    {
      id: "u-pw",
      email: "user@example.com",
      apple_id: null,
      google_id: null,
      password_hash: "$2b$hash",
      session_version: 1,
      display_name: null,
    },
  ]);

  const res = await route.POST(jsonRequest("POST", { identityToken: "tok", nonce: VALID_NONCE }));
  assert.equal(res.status, 200);
  const body = await readJson<{ passwordCleared?: boolean; user: { id: string } }>(res);
  assert.equal(body.passwordCleared, true);
  assert.equal(rows[0].apple_id, "apple-sub-1");
  assert.equal(rows[0].password_hash, null);
  assert.equal(rows[0].session_version, 2);
  assert.deepEqual(clearedTelegramFor, ["u-pw"]);
});

test("POST /api/mobile/auth/apple: 기존 Google 전용 계정에 연결하면 passwordCleared 를 생략하고 google_id 를 유지한다", async () => {
  setupDb([
    {
      id: "u-google",
      email: "user@example.com",
      apple_id: null,
      google_id: "g-123",
      password_hash: null,
      session_version: 0,
      display_name: "구글유저",
    },
  ]);

  const res = await route.POST(jsonRequest("POST", { identityToken: "tok", nonce: VALID_NONCE }));
  assert.equal(res.status, 200);
  const body = await readJson<{ passwordCleared?: boolean }>(res);
  assert.equal(body.passwordCleared, undefined);
  assert.equal(rows[0].google_id, "g-123");
  assert.equal(rows[0].apple_id, "apple-sub-1");
});

test("POST /api/mobile/auth/apple: 다른 Apple 계정에 이미 연결된 이메일은 409", async () => {
  setupDb([
    {
      id: "u-other",
      email: "user@example.com",
      apple_id: "apple-other",
      google_id: null,
      password_hash: null,
      session_version: 0,
      display_name: null,
    },
  ]);

  const res = await route.POST(jsonRequest("POST", { identityToken: "tok", nonce: VALID_NONCE }));
  assert.equal(res.status, 409);
  assert.equal(rows[0].apple_id, "apple-other");
});

test("POST /api/mobile/auth/apple: 신규 사용자인데 이메일 미확인이면 400", async () => {
  verifyMock = async () => ({ sub: "apple-new", email: "user@example.com", emailVerified: false });
  const res = await route.POST(jsonRequest("POST", { identityToken: "tok", nonce: VALID_NONCE }));
  assert.equal(res.status, 400);
});
