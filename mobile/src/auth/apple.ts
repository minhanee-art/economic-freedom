import * as AppleAuthentication from "expo-apple-authentication";
import * as Crypto from "expo-crypto";
import { Platform } from "react-native";
import { loginWithApple } from "@/api/auth";
import { base64UrlEncode } from "@/auth/google";
import type { AuthSession } from "@/types";

/** Sign in with Apple 버튼을 보일 플랫폼인지(iOS 네이티브 전용). */
export const appleLoginAvailable = Platform.OS === "ios";

const GENERIC_APPLE_ERROR = "Apple 로그인 중 오류가 발생했습니다. 다시 시도해주세요.";

export type AppleLoginResult =
  | { type: "success"; session: AuthSession; passwordCleared: boolean }
  | { type: "cancel" };

function formatAppleFullName(fullName: AppleAuthentication.AppleAuthenticationFullName | null): string | undefined {
  if (!fullName) return undefined;
  const parts = [fullName.familyName, fullName.givenName].filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  const joined = parts.join(" ").trim();
  return joined || undefined;
}

function isCanceledError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "ERR_REQUEST_CANCELED" || code === "ERR_CANCELED";
}

/**
 * iOS Sign in with Apple 흐름:
 * 난수 rawNonce 를 만들고 sha256(rawNonce) 를 Apple 인증 시트에 넘긴 뒤,
 * 발급된 identityToken 과 rawNonce 를 백엔드로 보내 세션을 받는다.
 * 사용자가 시트를 닫으면 { type: "cancel" } 을 돌려준다.
 */
export async function signInWithApple(): Promise<AppleLoginResult> {
  const rawNonce = base64UrlEncode(Crypto.getRandomBytes(32));
  const hashedNonce = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, rawNonce);

  let credential: AppleAuthentication.AppleAuthenticationCredential;
  try {
    credential = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
      nonce: hashedNonce,
    });
  } catch (err) {
    if (isCanceledError(err)) return { type: "cancel" };
    throw new Error(GENERIC_APPLE_ERROR);
  }

  if (!credential.identityToken) {
    throw new Error(GENERIC_APPLE_ERROR);
  }

  const { session, passwordCleared } = await loginWithApple({
    identityToken: credential.identityToken,
    nonce: rawNonce,
    fullName: formatAppleFullName(credential.fullName),
    authorizationCode: credential.authorizationCode ?? undefined,
  });
  return { type: "success", session, passwordCleared };
}
