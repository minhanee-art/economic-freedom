import * as Crypto from "expo-crypto";
import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";
import { exchangeGoogleCode } from "@/api/auth";
import { webUrl } from "@/api/client";
import type { AuthSession } from "@/types";

/**
 * 앱 Google 로그인(Android 전용).
 *
 * 흐름: verifier·challenge 생성 → 브라우저 탭으로 {BASE}/api/auth/google?mobile=2&challenge=C →
 * 서버가 {BASE}/app-auth/google?code=… (Android App Link) 로 돌려보냄 → code 와 verifier 를 교환 API 에 보내 세션을 받는다.
 * 커스텀 스킴(economicfreedom://)은 같은 기기의 다른 앱이 가로챌 수 있어, 서명 지문으로 검증되는 App Link 를 쓴다.
 * iOS 는 App Store 4.8 때문에 넣지 않는다(화면에서 버튼을 Android 에서만 보인다).
 */

/** 서버가 돌려보내는 경로. app.json 의 android.intentFilters(pathPrefix)와 같아야 한다. +native-intent 도 이 경로를 가로챈다. */
export const GOOGLE_REDIRECT_PATH = "/app-auth/google";

/**
 * 서버가 돌려보내는 주소({API BASE}/app-auth/google). API 주소가 설정되지 않았으면 null.
 * app.json 인텐트 필터의 host 와 API BASE 의 host 가 같아야 App Link 로 앱에 돌아온다.
 */
export function googleRedirectUrl(): string | null {
  return webUrl(GOOGLE_REDIRECT_PATH);
}

/** Google 로그인 버튼을 보일 플랫폼인지. */
export const googleLoginAvailable = Platform.OS === "android";

const GOOGLE_ERROR_MESSAGES: Record<string, string> = {
  google_failed: "Google 로그인에 실패했습니다. 잠시 후 다시 시도해주세요.",
  google_unverified: "Google에서 이메일 인증이 되지 않은 계정이라 연결할 수 없습니다.",
  google_conflict: "이 이메일은 이미 다른 Google 계정에 연결되어 있습니다.",
};
const GENERIC_GOOGLE_ERROR = "Google 로그인 중 오류가 발생했습니다. 다시 시도해주세요.";
const CONNECTION_ERROR = "서버에 연결하지 못했습니다. 네트워크 상태를 확인하고 다시 시도해주세요.";

/** error 코드 → 고정 안내 문구. 쿼리 값을 화면에 그대로 내보내지 않는다. */
export function googleErrorMessage(code: string): string {
  return Object.hasOwn(GOOGLE_ERROR_MESSAGES, code) ? GOOGLE_ERROR_MESSAGES[code] : GENERIC_GOOGLE_ERROR;
}

const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** 바이트 → base64url(패딩 없음). */
export function base64UrlEncode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const remaining = bytes.length - i;
    out += BASE64URL[(n >> 18) & 63] + BASE64URL[(n >> 12) & 63];
    if (remaining > 1) out += BASE64URL[(n >> 6) & 63];
    if (remaining > 2) out += BASE64URL[n & 63];
  }
  return out;
}

/** PKCE S256 규칙: verifier 는 32바이트 난수의 base64url(43자, [A-Za-z0-9-_]), challenge 는 base64url(sha256(verifier)). */
export async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64UrlEncode(Crypto.getRandomBytes(32));
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, new TextEncoder().encode(verifier));
  return { verifier, challenge: base64UrlEncode(new Uint8Array(digest)) };
}

/** 서버가 주는 1회용 code 형식(base64url 43자). 이 형식이 아니면 교환에 보내지 않는다. */
const CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * 돌아온 URL 을 직접 검증·해석한다. openAuthSessionAsync 는 Android 에서 redirectUrl 과 startsWith 로만 비교하므로
 * https://…/app-auth/google-extra?… 나 https://…/app-auth/google/x 같은 주소도 결과로 올 수 있다.
 * scheme·host·path 가 정확히 redirectUrl 이고(포트·사용자 정보·대소문자 차이도 거부) 쿼리 키가 중복되지 않을 때만
 * 파라미터를 돌려준다(아니면 null). 커스텀 스킴(economicfreedom://auth/google) 주소는 받지 않는다.
 * RN 의 URL 구현은 브라우저와 동작이 달라 문자열로 직접 나눈다.
 */
export function parseGoogleRedirect(url: string, redirectUrl: string): Map<string, string> | null {
  const hashIndex = url.indexOf("#");
  const withoutHash = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const queryIndex = withoutHash.indexOf("?");
  const base = queryIndex === -1 ? withoutHash : withoutHash.slice(0, queryIndex);
  if (!redirectUrl.startsWith("https://") || base !== redirectUrl) return null;
  const params = new Map<string, string>();
  if (queryIndex === -1) return params;
  for (const pair of withoutHash.slice(queryIndex + 1).split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    let key: string;
    let value: string;
    try {
      key = decodeURIComponent((eq === -1 ? pair : pair.slice(0, eq)).replace(/\+/g, " "));
      value = decodeURIComponent((eq === -1 ? "" : pair.slice(eq + 1)).replace(/\+/g, " "));
    } catch {
      return null;
    }
    if (params.has(key)) return null;
    params.set(key, value);
  }
  return params;
}

export type GoogleLoginResult =
  | { type: "success"; session: AuthSession; passwordCleared: boolean }
  | { type: "cancel" };

/**
 * 브라우저로 Google 로그인을 진행하고 세션을 돌려준다. 사용자가 브라우저를 닫으면 { type: "cancel" }.
 * 실패는 사람이 읽을 한국어 메시지를 담은 Error 로 던진다.
 */
export async function signInWithGoogle(): Promise<GoogleLoginResult> {
  const { verifier, challenge } = await createPkcePair();
  const startUrl = webUrl(`/api/auth/google?mobile=2&challenge=${challenge}`);
  const redirectUrl = googleRedirectUrl();
  if (!startUrl || !redirectUrl) throw new Error(CONNECTION_ERROR);

  const result = await WebBrowser.openAuthSessionAsync(startUrl, redirectUrl);
  if (result.type !== "success") return { type: "cancel" };

  const params = parseGoogleRedirect(result.url, redirectUrl);
  if (!params) throw new Error(GENERIC_GOOGLE_ERROR);
  const error = params.get("error");
  if (error) throw new Error(googleErrorMessage(error));
  const code = params.get("code");
  if (!code || !CODE_PATTERN.test(code)) throw new Error(GENERIC_GOOGLE_ERROR);

  const { session, passwordCleared } = await exchangeGoogleCode(code, verifier);
  return { type: "success", session, passwordCleared };
}
