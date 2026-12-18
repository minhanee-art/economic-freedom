// 모바일 Apple 로그인 API — identityToken(JWT) + rawNonce 검증 → 사용자 조회/연결/생성 → Bearer 토큰 발급.
// 응답 모양은 /api/mobile/auth/google/exchange 와 같다({ ok, token, user, passwordCleared? }).
//
// 계정 선점(pre-hijacking) 차단: Google 콜백과 같은 규칙으로, Apple 이 검증한 이메일로 기존 계정에
// "처음" 연결할 때 한 SQL 문으로 password_hash = NULL, session_version + 1, 텔레그램 chat_id 삭제를 수행한다.
// 기존 비밀번호가 실제로 있던 경우에만 passwordCleared: true 를 응답해 앱이 안내를 띄울 수 있게 한다.
// (기존 Google 전용 계정에 Apple 을 추가 연결할 때는 google_id 를 유지하고 passwordCleared 는 생략한다.)
import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { signToken } from "@/lib/session";
import { authRateLimit, clientIp } from "@/lib/rate-limit";
import { normalizeEmail } from "@/lib/auth-account";
import { ensureSessionVersionSchema, toSessionVersion } from "@/lib/session-version";
import { ensurePortfolioAccountSchema, getActivePortfolioAccountId } from "@/lib/portfolio-accounts";
import { describeMobileAuthError } from "@/lib/mobile-google-auth";
import {
  ensureAppleAuthSchema,
  isValidAppleNonce,
  saveAppleRefreshToken,
  verifyAppleIdentityToken,
} from "@/lib/apple-auth";

type AppleUser = {
  id: string;
  email: string;
  displayName: string | null;
  sessionVersion: number;
  passwordCleared: boolean;
};

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === "23505";
}

function sanitizeDisplayName(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const cleaned = value.trim().replace(/\s+/g, " ").slice(0, 80);
  return cleaned || fallback;
}

async function findByAppleId(appleId: string): Promise<AppleUser | null> {
  const rows = (await sql`
    SELECT u.id, u.email, u.session_version, p.display_name
    FROM users u
    LEFT JOIN profiles p ON p.id = u.id
    WHERE u.apple_id = ${appleId}
    LIMIT 1
  `) as Record<string, unknown>[];
  const row = rows[0];
  if (!row) return null;
  return {
    id: String(row.id),
    email: normalizeEmail(row.email) || String(row.email),
    displayName: row.display_name ? String(row.display_name) : null,
    sessionVersion: toSessionVersion(row.session_version),
    passwordCleared: false,
  };
}

async function linkExistingAccount(userId: string, appleId: string, hadPassword: boolean): Promise<AppleUser | null> {
  const rows = (await sql`
    WITH linked AS (
      UPDATE users
      SET apple_id = ${appleId}, password_hash = NULL, session_version = session_version + 1
      WHERE id = ${userId} AND apple_id IS NULL
      RETURNING id, email, session_version
    ), cleared AS (
      UPDATE portfolio_accounts SET telegram_chat_id = NULL
      WHERE user_id IN (SELECT id FROM linked)
    )
    SELECT l.id, l.email, l.session_version, p.display_name
    FROM linked l
    LEFT JOIN profiles p ON p.id = l.id
  `) as Record<string, unknown>[];
  const row = rows[0];
  if (!row) return null;
  return {
    id: String(row.id),
    email: normalizeEmail(row.email) || String(row.email),
    displayName: row.display_name ? String(row.display_name) : null,
    sessionVersion: toSessionVersion(row.session_version),
    passwordCleared: hadPassword,
  };
}

async function createAppleUser(email: string, appleId: string, displayName: string): Promise<AppleUser | null> {
  const inserted = (await sql`
    WITH created AS (
      INSERT INTO users (email, apple_id)
      VALUES (${email}, ${appleId})
      RETURNING id, session_version
    ), profile AS (
      INSERT INTO profiles (id, email, display_name, monthly_budget)
      SELECT id, ${email}::text, ${displayName}::text, 0 FROM created
    )
    SELECT id, session_version FROM created
  `.catch((err: unknown) => {
    if (isUniqueViolation(err)) return null;
    throw err;
  })) as Record<string, unknown>[] | null;
  if (!inserted || !inserted[0]) return null;
  const userId = String(inserted[0].id);
  await getActivePortfolioAccountId(userId);
  return {
    id: userId,
    email,
    displayName,
    sessionVersion: toSessionVersion(inserted[0].session_version),
    passwordCleared: false,
  };
}

export async function POST(request: Request) {
  try {
    return await handleAppleLogin(request);
  } catch (err) {
    console.error("모바일 Apple 로그인 처리 실패:", describeMobileAuthError(err));
    return NextResponse.json(
      { error: "Apple 로그인 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요." },
      { status: 500 }
    );
  }
}

async function handleAppleLogin(request: Request): Promise<NextResponse> {
  const body = (await request.json().catch(() => null)) as {
    identityToken?: unknown;
    nonce?: unknown;
    fullName?: unknown;
    authorizationCode?: unknown;
  } | null;

  const identityToken = typeof body?.identityToken === "string" ? body.identityToken.trim() : "";
  const nonce = body?.nonce;
  if (!identityToken || !isValidAppleNonce(nonce)) {
    return NextResponse.json({ error: "잘못된 로그인 요청입니다. 다시 시도해주세요." }, { status: 400 });
  }

  if (!(await authRateLimit(`mobile-apple-login:${clientIp(request)}`))) {
    return NextResponse.json({ error: "로그인 시도가 너무 많습니다. 잠시 후 다시 시도해주세요." }, { status: 429 });
  }

  const verified = await verifyAppleIdentityToken(identityToken, nonce);
  if (!verified) {
    return NextResponse.json({ error: "Apple 인증에 실패했습니다. 다시 시도해주세요." }, { status: 401 });
  }

  await ensureSessionVersionSchema();
  await ensureAppleAuthSchema();

  let user = await findByAppleId(verified.sub);
  if (!user) {
    if (!verified.email || !verified.emailVerified) {
      return NextResponse.json(
        { error: "Apple에서 이메일을 확인하지 못했습니다. Apple 계정 설정에서 앱 연결을 해제한 뒤 다시 시도해주세요." },
        { status: 400 }
      );
    }

    const existingRows = (await sql`
      SELECT id, apple_id, (password_hash IS NOT NULL) AS had_password
      FROM users
      WHERE lower(email) = ${verified.email}
      ORDER BY (email = ${verified.email}) DESC
      LIMIT 1
    `) as { id: string; apple_id: string | null; had_password: boolean }[];
    const existing = existingRows[0];

    if (existing) {
      if (existing.apple_id) {
        return NextResponse.json({ error: "이 이메일은 이미 다른 Apple 계정에 연결되어 있습니다." }, { status: 409 });
      }
      await ensurePortfolioAccountSchema();
      user = await linkExistingAccount(String(existing.id), verified.sub, Boolean(existing.had_password));
    } else {
      const displayName = sanitizeDisplayName(body?.fullName, verified.email);
      user = await createAppleUser(verified.email, verified.sub, displayName);
    }

    // 동시 요청 경합 — 다른 요청이 먼저 같은 Apple 계정을 연결·생성했으면 그 행을 쓴다.
    user ??= await findByAppleId(verified.sub);
    if (!user) {
      return NextResponse.json({ error: "이 이메일은 이미 다른 Apple 계정에 연결되어 있습니다." }, { status: 409 });
    }
  }

  await saveAppleRefreshToken(user.id, body?.authorizationCode);

  const token = await signToken(user.id, user.sessionVersion);
  return NextResponse.json({
    ok: true,
    token,
    user: { id: user.id, email: user.email, displayName: user.displayName },
    ...(user.passwordCleared ? { passwordCleared: true } : {}),
  });
}
