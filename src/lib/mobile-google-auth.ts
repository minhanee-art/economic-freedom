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
// 계약 v2(mobile=2, Android App Links): 1) 시작이 ?mobile=2&challenge=<C> 이고, 2) 콜백이 커스텀 스킴 대신
// {요청 origin}/app-auth/google?code=… (실패는 ?error=…)로 302 한다. 3) 교환은 같다. 자세한 것은 android-app-links.ts.
// mobile=1 은 이미 배포된 앱(versionCode 8)이 쓰므로 그대로 둔다(App Links 빌드 배포 뒤 별도 PR 로 제거).
//
// 모드 보관: challenge 쿠키 값 하나에 함께 담는다 — mobile=1 은 "<C>"(기존 형식 그대로), mobile=2 는 "2.<C>".
// 쿠키를 위조해 모드를 바꿔도 위험은 커지지 않는다:
// - 두 모드 모두 리다이렉트 대상은 코드에 고정돼 있다(스킴 상수 또는 같은 origin 의 고정 경로). 쿠키 값이 주소가 되지 않는다.
// - 어느 모드든 코드는 challenge 에 묶여 verifier 없이는 교환되지 않고, verifier 가 틀리면 소비되지도 않는다.
//   그래서 모드를 1로 낮춰 코드가 커스텀 스킴으로 새더라도 가로챈 쪽은 쓸 수도 태울 수도 없다.
// - 형식이 틀린 쿠키는 웹 세션으로 새지 않고 모바일 실패로 끝난다.
//
// 코드 성질
// - 32바이트 난수(base64url 43자). DB에는 SHA-256 해시만 저장한다.
// - 유효 2분, 발급 당시 challenge 에 묶인다. base64url(sha256(verifier)) === challenge 일 때만 통과.
// - 소비는 DELETE ... RETURNING 한 문장 — 동시에 두 번 교환해도 한 요청만 행을 얻는다.
// - verifier 가 틀리면 코드를 소비하지 않는다(커스텀 스킴을 가로챈 다른 앱이 코드를 태워 정상 로그인을 막지 못하게).
//   verifier 추측은 2^256 공간이라 불가능하고, 교환 라우트에 레이트리밋도 건다.
// - 발급 당시(콜백에서 첫 연결로 올라간 뒤)의 users.session_version 을 함께 저장하고, 교환 때 값이 같아야만 소비된다
//   → 발급 후 비밀번호 변경·계정 삭제 등으로 세션이 폐기되면 아직 교환하지 않은 코드도 무효. 이 컬럼 추가 전에
//   발급돼 값이 NULL 인 코드도 통과하지 않는다. 토큰은 교환 시점의 session_version(= 발급 당시 값)으로 발급한다.
// - password_cleared: 첫 연결로 기존 이메일 계정의 비밀번호가 무효화됐는지. 교환 응답의 passwordCleared 로 앱에 알린다.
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

/**
 * 로그에 남길 오류 요약 — 코드·verifier·토큰 같은 요청 값이나 오류 메시지 본문이 섞이지 않게
 * 오류 이름과 DB 오류 코드(SQLSTATE)만 돌려준다.
 */
export function describeMobileAuthError(err: unknown): string {
  const name = err instanceof Error ? err.name : typeof err;
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Za-z0-9_]{1,16}$/.test(code) ? `${name}(${code})` : name;
}

export type MobileMode = "1" | "2";

const MODE2_COOKIE_PREFIX = "2.";

/** challenge 쿠키 값 — mobile=1 은 challenge 그대로(기존 형식), mobile=2 는 "2." 접두 */
export function encodeMobileChallengeCookie(mode: MobileMode, challenge: string): string {
  return mode === "2" ? `${MODE2_COOKIE_PREFIX}${challenge}` : challenge;
}

/**
 * challenge 쿠키 값 → 모드와 challenge. challenge 형식이 틀리면 null(모드는 실패를 어디로 보낼지에만 쓴다).
 * "2." 으로 시작하면 mobile=2, 아니면 mobile=1.
 */
export function decodeMobileChallengeCookie(value: string): { mode: MobileMode; challenge: string | null } {
  if (value.startsWith(MODE2_COOKIE_PREFIX)) {
    const rest = value.slice(MODE2_COOKIE_PREFIX.length);
    return { mode: "2", challenge: isValidChallenge(rest) ? rest : null };
  }
  return { mode: "1", challenge: isValidChallenge(value) ? value : null };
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
        session_version INTEGER,
        password_cleared BOOLEAN NOT NULL DEFAULT FALSE,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    // 위 두 컬럼 없이 먼저 만들어진 테이블 보강
    await sql`ALTER TABLE mobile_auth_codes ADD COLUMN IF NOT EXISTS session_version INTEGER`;
    await sql`ALTER TABLE mobile_auth_codes ADD COLUMN IF NOT EXISTS password_cleared BOOLEAN NOT NULL DEFAULT FALSE`;
    await sql`CREATE INDEX IF NOT EXISTS idx_mobile_auth_codes_expires ON mobile_auth_codes(expires_at)`;
  })().catch((err) => {
    schemaReady = null;
    throw err;
  });
  return schemaReady;
}

export type MobileCodeOptions = {
  /** 로그인 처리 직후의 users.session_version — 교환 때 값이 같아야 통과 */
  sessionVersion: number;
  /** 이번 로그인에서 기존 이메일 계정에 처음 연결돼 비밀번호가 무효화됐는지 */
  passwordCleared: boolean;
};

/** 로그인에 성공한 사용자에게 challenge·세션 버전에 묶인 1회용 코드를 발급한다. 평문 코드는 반환값으로만 나간다. */
export async function issueMobileAuthCode(userId: string, challenge: string, options: MobileCodeOptions): Promise<string> {
  if (!isValidChallenge(challenge)) throw new Error("challenge 형식이 올바르지 않습니다.");
  if (!Number.isSafeInteger(options.sessionVersion) || options.sessionVersion < 0) {
    throw new Error("세션 버전이 올바르지 않습니다.");
  }
  await ensureMobileGoogleAuthSchema();
  // 쓰이지 않고 만료된 코드 정리(행이 쌓이지 않게)
  await sql`DELETE FROM mobile_auth_codes WHERE expires_at <= NOW()`;
  const code = randomBytes(32).toString("base64url");
  await sql`
    INSERT INTO mobile_auth_codes (user_id, code_hash, challenge, session_version, password_cleared, expires_at)
    VALUES (
      ${userId}, ${hashMobileCode(code)}, ${challenge}, ${options.sessionVersion}, ${options.passwordCleared},
      NOW() + make_interval(secs => ${MOBILE_CODE_TTL_SECONDS})
    )
  `;
  return code;
}

export type RedeemedMobileUser = {
  id: string;
  email: string;
  displayName: string | null;
  sessionVersion: number;
  passwordCleared: boolean;
};

/**
 * 코드와 verifier 로 1회용 코드를 소비한다. 성공하면 교환 시점의 사용자 정보(세션 버전 포함), 아니면 null.
 * 틀린 코드·만료·재사용·verifier 불일치·발급 후 세션 폐기는 모두 같은 null 이다.
 * 세션 버전 대조와 소비를 한 문장(DELETE ... USING users)으로 처리해 그 사이에 값이 바뀌는 틈이 없다.
 */
export async function redeemMobileAuthCode(code: unknown, verifier: unknown): Promise<RedeemedMobileUser | null> {
  if (!isValidMobileCode(code) || !isValidVerifier(verifier)) return null;
  await ensureMobileGoogleAuthSchema();
  const rows = (await sql`
    WITH used AS (
      DELETE FROM mobile_auth_codes c
      USING users u
      WHERE c.code_hash = ${hashMobileCode(code)}
        AND c.challenge = ${challengeFromVerifier(verifier)}
        AND c.expires_at > NOW()
        AND u.id = c.user_id
        AND u.session_version = c.session_version
      RETURNING c.user_id, c.session_version, c.password_cleared
    )
    SELECT u.id, u.email, used.session_version, used.password_cleared, p.display_name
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
    passwordCleared: row.password_cleared === true,
  };
}
