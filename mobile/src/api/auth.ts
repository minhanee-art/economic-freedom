import type { AuthSession } from "@/types";
import { apiRequest } from "./client";

type AuthResponse = { ok: boolean; token: string; user: AuthSession["user"] };

function toSession(body: AuthResponse): AuthSession {
  return { token: body.token, user: body.user };
}

export async function loginWithEmail(email: string, password: string): Promise<AuthSession> {
  const body = await apiRequest<AuthResponse>("/api/mobile/auth/login", {
    method: "POST",
    body: { email, password },
    fallbackError: "로그인하지 못했습니다.",
  });
  return toSession(body);
}

export async function signupWithEmail(email: string, password: string): Promise<AuthSession> {
  const body = await apiRequest<AuthResponse>("/api/mobile/auth/signup", {
    method: "POST",
    body: { email, password },
    fallbackError: "회원가입하지 못했습니다.",
  });
  return toSession(body);
}

/** 계정 삭제 확인값: 비밀번호 계정은 { password }, Google 전용(비밀번호 없음) 계정은 { confirmEmail }. */
export type DeleteConfirmation = { password: string } | { confirmEmail: string };

export async function deleteAccount(token: string, confirmation: DeleteConfirmation): Promise<void> {
  await apiRequest<unknown>("/api/me", {
    method: "DELETE",
    token,
    body: confirmation,
    fallbackError: "계정을 삭제하지 못했습니다.",
  });
}

export async function getPasswordStatus(token: string): Promise<boolean> {
  const body = await apiRequest<{ hasPassword?: boolean }>("/api/auth/password", {
    token,
    fallbackError: "비밀번호 상태를 불러오지 못했습니다.",
  });
  return Boolean(body.hasPassword);
}

/**
 * 비밀번호 설정·변경. PR #26 이후 서버는 다른 기기의 토큰을 폐기하고 이 요청용 새 토큰을 `token`으로 준다.
 * 현재 main 서버는 토큰 없이 { ok, hasPassword }만 주므로, 새 토큰이 없으면 null을 돌려준다(기존 토큰을 계속 쓴다).
 */
export async function changePassword(
  token: string,
  currentPassword: string | null,
  newPassword: string
): Promise<{ newToken: string | null }> {
  const body = await apiRequest<{ token?: unknown }>("/api/auth/password", {
    method: "POST",
    token,
    body: currentPassword === null ? { newPassword } : { currentPassword, newPassword },
    fallbackError: "비밀번호를 변경하지 못했습니다.",
  });
  return { newToken: typeof body.token === "string" && body.token ? body.token : null };
}

/**
 * Google 로그인(앱): 서버가 딥링크로 준 1회용 code 와 PKCE verifier 를 세션으로 바꾼다.
 * passwordCleared: 기존 이메일·비밀번호 계정에 Google 을 처음 연결하면서 서버가 기존 비밀번호를 무효화했으면 true.
 */
export async function exchangeGoogleCode(
  code: string,
  verifier: string
): Promise<{ session: AuthSession; passwordCleared: boolean }> {
  const body = await apiRequest<AuthResponse & { passwordCleared?: unknown }>("/api/mobile/auth/google/exchange", {
    method: "POST",
    body: { code, verifier },
    fallbackError: "Google 로그인을 완료하지 못했습니다.",
  });
  return { session: toSession(body), passwordCleared: body.passwordCleared === true };
}

export type AppleLoginPayload = {
  identityToken: string;
  nonce: string;
  fullName?: string;
  authorizationCode?: string;
};

/**
 * Apple 로그인(iOS): identityToken 과 rawNonce 를 검증해 세션을 받는다.
 * passwordCleared: 기존 이메일·비밀번호 계정에 Apple 을 처음 연결하면서 기존 비밀번호가 무효화됐으면 true.
 */
export async function loginWithApple(
  payload: AppleLoginPayload
): Promise<{ session: AuthSession; passwordCleared: boolean }> {
  const body = await apiRequest<AuthResponse & { passwordCleared?: unknown }>("/api/mobile/auth/apple", {
    method: "POST",
    body: payload,
    fallbackError: "Apple 로그인을 완료하지 못했습니다.",
  });
  return { session: toSession(body), passwordCleared: body.passwordCleared === true };
}
