// 모바일 Google 로그인 코드 교환 — 콜백이 앱 딥링크로 넘긴 1회용 코드 + 앱이 가진 PKCE verifier → 토큰.
// 응답 모양은 /api/mobile/auth/login 과 같다({ ok, token, user }). 계약은 src/lib/mobile-google-auth.ts 참고.
// 선택 필드 passwordCleared: true — 이번 Google 로그인에서 기존 이메일 계정에 처음 연결돼 비밀번호가 무효화됨
// (앱이 비밀번호 재설정 안내를 띄울 수 있게). 해당 없으면 생략한다.
import { NextResponse } from "next/server";
import { signToken } from "@/lib/session";
import { authRateLimit, clientIp } from "@/lib/rate-limit";
import {
  describeMobileAuthError,
  isValidMobileCode,
  isValidVerifier,
  redeemMobileAuthCode,
} from "@/lib/mobile-google-auth";

export async function POST(request: Request) {
  try {
    return await exchange(request);
  } catch (err) {
    console.error("모바일 Google 코드 교환 실패:", describeMobileAuthError(err));
    return NextResponse.json(
      { error: "Google 로그인 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요." },
      { status: 500 }
    );
  }
}

async function exchange(request: Request): Promise<NextResponse> {
  const body = (await request.json().catch(() => null)) as { code?: unknown; verifier?: unknown } | null;
  const code = body?.code;
  const verifier = body?.verifier;

  if (!isValidMobileCode(code) || !isValidVerifier(verifier)) {
    return NextResponse.json({ error: "잘못된 로그인 요청입니다. 다시 시도해주세요." }, { status: 400 });
  }

  if (!(await authRateLimit(`mobile-google-exchange:${clientIp(request)}`))) {
    return NextResponse.json({ error: "로그인 시도가 너무 많습니다. 잠시 후 다시 시도해주세요." }, { status: 429 });
  }

  const user = await redeemMobileAuthCode(code, verifier);
  if (!user) {
    return NextResponse.json(
      { error: "Google 로그인이 만료되었거나 올바르지 않습니다. 다시 시도해주세요." },
      { status: 401 }
    );
  }

  const token = await signToken(user.id, user.sessionVersion);
  return NextResponse.json({
    ok: true,
    token,
    user: { id: user.id, email: user.email, displayName: user.displayName },
    ...(user.passwordCleared ? { passwordCleared: true } : {}),
  });
}
