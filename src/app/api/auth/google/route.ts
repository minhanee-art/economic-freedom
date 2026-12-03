// Google OAuth 2.0 인증 시작 — state(CSRF 토큰) 발급 후 Google 로그인 페이지로 리다이렉트
//
// 모바일 모드(?mobile=1&challenge=<C>): 앱이 브라우저 탭으로 연다. challenge 를 httpOnly 쿠키로 보관해 두면
// 콜백이 세션 쿠키 대신 그 challenge 에 묶인 1회용 코드를 앱 딥링크로 넘긴다(src/lib/mobile-google-auth.ts).
// mobile 파라미터가 없으면 기존 웹 동작 그대로다.
import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { MOBILE_CHALLENGE_COOKIE, isValidChallenge } from "@/lib/mobile-google-auth";

const OAUTH_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  maxAge: 600,
  path: "/",
} as const;

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const origin = url.origin;

  let challenge: string | null = null;
  if (url.searchParams.has("mobile")) {
    const raw = url.searchParams.get("challenge");
    if (url.searchParams.get("mobile") !== "1" || !isValidChallenge(raw)) {
      return NextResponse.json({ error: "잘못된 로그인 요청입니다. 앱에서 다시 시도해주세요." }, { status: 400 });
    }
    challenge = raw;
  }

  const state = randomUUID();
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!,
    redirect_uri: `${origin}/api/auth/google/callback`,
    response_type: "code",
    scope: "openid email profile",
    access_type: "offline",
    prompt: "select_account",
    state,
  });
  const res = NextResponse.redirect(
    `https://accounts.google.com/o/oauth2/v2/auth?${params}`
  );
  // 콜백에서 대조할 state를 HTTP-only 쿠키로 저장 (CSRF 방지)
  res.cookies.set("g_oauth_state", state, OAUTH_COOKIE_OPTIONS);
  if (challenge) {
    res.cookies.set(MOBILE_CHALLENGE_COOKIE, challenge, OAUTH_COOKIE_OPTIONS);
  } else {
    // 같은 브라우저에 남은 모바일 시도 쿠키가 웹 로그인을 모바일 모드로 바꾸지 않게 지운다
    res.cookies.delete(MOBILE_CHALLENGE_COOKIE);
  }
  return res;
}
