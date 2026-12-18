// Sign in with Apple(iOS 앱) — identityToken(JWT) 검증, DB 스키마 보장, 선택적 토큰 폐기(계정 삭제 시).
//
// 로그인 흐름:
// 1) iOS 앱이 난수 rawNonce 를 만들고 sha256(rawNonce) 를 AppleAuthentication.signInAsync({ nonce }) 에 넘긴다.
// 2) 앱은 Apple 이 발급한 identityToken 과 rawNonce(평문), 선택적으로 fullName·authorizationCode 를 서버에 보낸다.
// 3) 서버는 Apple JWKS(https://appleid.apple.com/auth/keys)로 서명·iss·aud 를 검증하고,
//    토큰의 nonce 클레임과 sha256(rawNonce) 가 일치하는지 확인한다(리플레이 방지).
//
// 계정 삭제 시 토큰 폐기(App Store 심사 가이드라인 5.1.1(v)):
// APPLE_TEAM_ID, APPLE_SIGN_IN_KEY_ID, APPLE_SIGN_IN_PRIVATE_KEY(.p8)가 모두 설정된 경우에만
// 로그인 때 authorizationCode 를 refresh_token 으로 교환해 보관하고, DELETE /api/me 에서 /auth/revoke 를 호출한다.
import { createHash, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT, type JWTVerifyGetKey } from "jose";
import { sql } from "@/lib/db";
import { normalizeEmail } from "@/lib/auth-account";
import { describeMobileAuthError } from "@/lib/mobile-google-auth";

const APPLE_ISSUER = "https://appleid.apple.com";
const APPLE_JWKS_URL = new URL("https://appleid.apple.com/auth/keys");
const APPLE_TOKEN_URL = "https://appleid.apple.com/auth/token";
const APPLE_REVOKE_URL = "https://appleid.apple.com/auth/revoke";
const DEFAULT_APPLE_BUNDLE_ID = "family.pension.plan";

const NONCE_PATTERN = /^[A-Za-z0-9\-._~]{32,128}$/;

let cachedJwks: JWTVerifyGetKey | null = null;
function getAppleJwks(): JWTVerifyGetKey {
  cachedJwks ??= createRemoteJWKSet(APPLE_JWKS_URL);
  return cachedJwks;
}

export function appleBundleId(): string {
  return process.env.APPLE_BUNDLE_ID?.trim() || DEFAULT_APPLE_BUNDLE_ID;
}

export function isValidAppleNonce(value: unknown): value is string {
  return typeof value === "string" && NONCE_PATTERN.test(value);
}

/** Apple signInAsync 에 넘긴 nonce 값(sha256 소문자 hex). */
export function hashAppleNonce(rawNonce: string): string {
  return createHash("sha256").update(rawNonce, "utf8").digest("hex");
}

function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export type VerifiedAppleIdentity = {
  sub: string;
  email: string | null;
  emailVerified: boolean;
};

/**
 * Apple identityToken JWT 검증(서명·만료·iss·aud·nonce).
 * 실패 시 null 을 돌려주고 내부 세부 원인은 호출자에게 노출하지 않는다.
 */
export async function verifyAppleIdentityToken(
  identityToken: string,
  rawNonce: string,
  options?: { jwks?: JWTVerifyGetKey; audience?: string }
): Promise<VerifiedAppleIdentity | null> {
  if (!identityToken || !isValidAppleNonce(rawNonce)) return null;
  try {
    const { payload } = await jwtVerify(identityToken, options?.jwks ?? getAppleJwks(), {
      issuer: APPLE_ISSUER,
      audience: options?.audience ?? appleBundleId(),
    });
    const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
    const tokenNonce = typeof payload.nonce === "string" ? payload.nonce : "";
    if (!sub || !tokenNonce) return null;
    if (!safeEqualString(tokenNonce, hashAppleNonce(rawNonce))) return null;

    const email = normalizeEmail(payload.email) || null;
    // Apple 은 email_verified 를 boolean true 또는 문자열 "true" 로 줄 수 있다.
    const emailVerified = payload.email_verified === true || payload.email_verified === "true";
    return { sub, email, emailVerified };
  } catch {
    return null;
  }
}

let schemaReady: Promise<void> | null = null;

/** users.apple_id · apple_refresh_token 컬럼 보장 — 저장소의 ALTER ... IF NOT EXISTS 패턴. */
export function ensureAppleAuthSchema(): Promise<void> {
  schemaReady ??= (async () => {
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS apple_id TEXT`;
    await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_apple_id ON users(apple_id) WHERE apple_id IS NOT NULL`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS apple_refresh_token TEXT`;
  })().catch((err) => {
    schemaReady = null;
    throw err;
  });
  return schemaReady;
}

/** 테스트 전용: 모듈 캐시된 스키마 보장 Promise 초기화. */
export function resetAppleAuthSchemaCache(): void {
  schemaReady = null;
}

function appleRevocationConfig(): { teamId: string; keyId: string; privateKey: string; clientId: string } | null {
  const teamId = process.env.APPLE_TEAM_ID?.trim() || "";
  const keyId = process.env.APPLE_SIGN_IN_KEY_ID?.trim() || "";
  const rawKey = process.env.APPLE_SIGN_IN_PRIVATE_KEY?.trim() || "";
  if (!teamId || !keyId || !rawKey) return null;
  // 환경변수에 \n 이스케이프로 들어온 PEM 키를 실제 줄바꿈으로 복원한다.
  return { teamId, keyId, privateKey: rawKey.replaceAll("\\n", "\n"), clientId: appleBundleId() };
}

export function isAppleRevocationConfigured(): boolean {
  return appleRevocationConfig() !== null;
}

async function createAppleClientSecret(cfg: {
  teamId: string;
  keyId: string;
  privateKey: string;
  clientId: string;
}): Promise<string> {
  const key = await importPKCS8(cfg.privateKey, "ES256");
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: cfg.keyId })
    .setIssuer(cfg.teamId)
    .setIssuedAt()
    .setExpirationTime("5m")
    .setAudience(APPLE_ISSUER)
    .setSubject(cfg.clientId)
    .sign(key);
}

/**
 * Apple authorizationCode → refresh_token 교환(최선 시도).
 * 환경변수가 없거나 Apple API 호출이 실패해도 로그인을 막지 않는다.
 */
export async function saveAppleRefreshToken(userId: string, authorizationCode: unknown): Promise<void> {
  if (typeof authorizationCode !== "string" || !authorizationCode.trim()) return;
  const cfg = appleRevocationConfig();
  if (!cfg) return;
  try {
    const clientSecret = await createAppleClientSecret(cfg);
    const res = await fetch(APPLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: clientSecret,
        code: authorizationCode.trim(),
        grant_type: "authorization_code",
      }),
    });
    if (!res.ok) return;
    const data = (await res.json().catch(() => null)) as { refresh_token?: unknown } | null;
    if (typeof data?.refresh_token !== "string" || !data.refresh_token) return;
    await sql`UPDATE users SET apple_refresh_token = ${data.refresh_token} WHERE id = ${userId}`;
  } catch (err) {
    console.error("Apple refresh_token 교환 실패:", describeMobileAuthError(err));
  }
}

/**
 * 계정 삭제 시 연결된 Apple refresh_token 폐기(최선 시도, 가이드라인 5.1.1(v)).
 * 환경변수가 미설정이면 DB 를 조회하지 않고 바로 돌아간다.
 */
export async function revokeAppleAccountIfLinked(userId: string): Promise<void> {
  const cfg = appleRevocationConfig();
  if (!cfg) return;
  try {
    const rows = (await sql`SELECT apple_refresh_token FROM users WHERE id = ${userId} LIMIT 1`) as {
      apple_refresh_token?: unknown;
    }[];
    const token = typeof rows[0]?.apple_refresh_token === "string" ? rows[0].apple_refresh_token : "";
    if (!token) return;
    const clientSecret = await createAppleClientSecret(cfg);
    await fetch(APPLE_REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: clientSecret,
        token,
        token_type_hint: "refresh_token",
      }),
    });
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    // 아직 apple_refresh_token 컬럼이 없는 환경이면 조용히 건너뛴다.
    if (code === "42703") return;
    console.error("Apple 토큰 폐기 실패:", describeMobileAuthError(err));
  }
}
