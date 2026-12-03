// 모바일 앱 Google 로그인 — 웹 Google OAuth 흐름을 재사용하고, 세션 쿠키 대신 1회용 코드를 앱으로 넘긴다.
//
// 흐름(서버-앱 계약)
// 1) 앱이 브라우저 탭으로 GET /api/auth/google?mobile=1&challenge=<C> 를 연다.
//    C = base64url(sha256(verifier)) 패딩 없음(43자). verifier 는 앱만 아는 43~128자 [A-Za-z0-9-._~] 난수(PKCE S256).
//    시작 라우트는 challenge 를 httpOnly 쿠키로 보관한다.
// 2) 콜백은 세션 쿠키를 심지 않고 1회용 코드를 발급해 economicfreedom://auth/google?code=<코드> 로 302.
//    실패는 같은 주소에 ?error=<google_failed|google_unverified|google_conflict>.
//    리다이렉트 대상은 이 고정 스킴뿐이다(요청 파라미터로 받지 않는다).
// 3) 앱이 POST /api/mobile/auth/google/exchange { code, verifier } → 토큰.
//
// 코드 성질
// - 32바이트 난수(base64url 43자). DB에는 SHA-256 해시만 저장한다.
// - 유효 2분, 발급 당시 challenge 에 묶인다. base64url(sha256(verifier)) === challenge 일 때만 통과.
// - 소비는 DELETE ... RETURNING 한 문장 — 동시에 두 번 교환해도 한 요청만 행을 얻는다.
// - verifier 가 틀리면 코드를 소비하지 않는다(커스텀 스킴을 가로챈 다른 앱이 코드를 태워 정상 로그인을 막지 못하게).
//   verifier 추측은 2^256 공간이라 불가능하고, 교환 라우트에 레이트리밋도 건다.
// - 토큰은 교환 시점의 users.session_version 으로 발급한다.
import { createHash, randomBytes } from "node:crypto";
import { sql } from "@/lib/db";
import { ensureSessionVersionSchema, toSessionVersion } from "@/lib/session-version";
import { normalizeEmail } from "@/lib/auth-account";

/** 앱 딥링크 — 모바일 모드 콜백이 보낼 수 있는 유일한 리다이렉트 대상 */
export const MOBILE_GOOGLE_REDIRECT = "economicfreedom://auth/google";
/** 시작 라우트가 challenge 를 보관하는 쿠키 */
export const MOBILE_CHALLENGE_COOKIE = "g_oauth_mobile_challenge";
export const MOBILE_CODE_TTL_SECONDS = 120;

export type MobileGoogleError = "google_failed" | "google_unverified" | "google_conflict";

const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;
const CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function isValidChallenge(value: unknown): value is string {
  return typeof value === "string" && CHALLENGE_PATTERN.test(value);
}

export function isValidVerifier(value: unknown): value is string {
  return typeof value === "string" && VERIFIER_PATTERN.test(value);
}

export function isValidMobileCode(value: unknown): value is string {
  return typeof value === "string" && CODE_PATTERN.test(value);
}

/** PKCE S256 — base64url(sha256(verifier)), 패딩 없음 */
export function challengeFromVerifier(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

export function hashMobileCode(code: string): string {
  return createHash("sha256").update(`mobile-google:${code}`).digest("hex");
}

export function mobileSuccessUrl(code: string): string {
  return `${MOBILE_GOOGLE_REDIRECT}?${new URLSearchParams({ code })}`;
}

export function mobileErrorUrl(reason: MobileGoogleError): string {
  return `${MOBILE_GOOGLE_REDIRECT}?${new URLSearchParams({ error: reason })}`;
}

let schemaReady: Promise<void> | null = null;

/** 1회용 코드 테이블 보장 — 코드 안 CREATE IF NOT EXISTS 패턴(neon-schema.sql 과 같은 정의). */
export function ensureMobileGoogleAuthSchema(): Promise<void> {
  schemaReady ??= (async () => {
    await ensureSessionVersionSchema();
    await sql`
      CREATE TABLE IF NOT EXISTS mobile_auth_codes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        code_hash TEXT NOT NULL UNIQUE,
        challenge TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_mobile_auth_codes_expires ON mobile_auth_codes(expires_at)`;
  })().catch((err) => {
    schemaReady = null;
    throw err;
  });
  return schemaReady;
}

/** 로그인에 성공한 사용자에게 challenge 에 묶인 1회용 코드를 발급한다. 평문 코드는 반환값으로만 나간다. */
export async function issueMobileAuthCode(userId: string, challenge: string): Promise<string> {
  if (!isValidChallenge(challenge)) throw new Error("challenge 형식이 올바르지 않습니다.");
  await ensureMobileGoogleAuthSchema();
  // 쓰이지 않고 만료된 코드 정리(행이 쌓이지 않게)
  await sql`DELETE FROM mobile_auth_codes WHERE expires_at <= NOW()`;
  const code = randomBytes(32).toString("base64url");
  await sql`
    INSERT INTO mobile_auth_codes (user_id, code_hash, challenge, expires_at)
    VALUES (${userId}, ${hashMobileCode(code)}, ${challenge}, NOW() + make_interval(secs => ${MOBILE_CODE_TTL_SECONDS}))
  `;
  return code;
}

export type RedeemedMobileUser = {
  id: string;
  email: string;
  displayName: string | null;
  sessionVersion: number;
};

/**
 * 코드와 verifier 로 1회용 코드를 소비한다. 성공하면 교환 시점의 사용자 정보(세션 버전 포함), 아니면 null.
 * 틀린 코드·만료·재사용·verifier 불일치는 모두 같은 null 이다.
 */
export async function redeemMobileAuthCode(code: unknown, verifier: unknown): Promise<RedeemedMobileUser | null> {
  if (!isValidMobileCode(code) || !isValidVerifier(verifier)) return null;
  await ensureMobileGoogleAuthSchema();
  const rows = (await sql`
    WITH used AS (
      DELETE FROM mobile_auth_codes
      WHERE code_hash = ${hashMobileCode(code)}
        AND challenge = ${challengeFromVerifier(verifier)}
        AND expires_at > NOW()
      RETURNING user_id
    )
    SELECT u.id, u.email, u.session_version, p.display_name
    FROM used
    JOIN users u ON u.id = used.user_id
    LEFT JOIN profiles p ON p.id = u.id
  `) as Record<string, unknown>[];
  const row = rows[0];
  if (!row) return null;
  return {
    id: String(row.id),
    email: normalizeEmail(row.email) || String(row.email),
    displayName: row.display_name ? String(row.display_name) : null,
    sessionVersion: toSessionVersion(row.session_version),
  };
}
