import { GOOGLE_REDIRECT_PATH, googleRedirectUrl } from "@/auth/googleRedirect";

/**
 * Google 로그인 복귀 주소를 라우터가 화면 경로로 해석하지 않게 한다.
 * - App Link: https://family-pension-plan.vercel.app/app-auth/google?code=… | ?error=… (현재 흐름, mobile=2)
 * - 커스텀 스킴: economicfreedom://auth/google?… (versionCode 8 이하 흐름. 서버가 mobile=1 을 없앨 때까지 남겨 둔다)
 *
 * 이 주소는 WebBrowser.openAuthSessionAsync 가 Linking 이벤트로 직접 받아 처리한다(src/auth/google.ts).
 * 그대로 두면 expo-router 도 같은 이벤트를 받아 /app-auth/google 로 이동하려다 "Unmatched Route" 를 띄운다.
 * 라우터는 App Link 를 전체 URL(https://…)로 넘기고, 경우에 따라 경로(/app-auth/google)만 넘길 수 있어 둘 다 본다.
 * 다른 origin 이나 /app-auth/google-extra 같은 비슷한 경로는 인증 복귀로 보지 않는다.
 * - 앱이 떠 있는 동안(initial=false): null 을 돌려 현재 화면(로그인·회원가입)에 그대로 머문다.
 * - 앱이 그 주소로 새로 시작된 경우(initial=true, 브라우저에 있는 동안 시스템이 앱을 정리함):
 *   인증 세션이 없어 code 를 쓸 수 없으므로 로그인 화면으로 보낸다(사용자가 다시 시도).
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  try {
    if (isGoogleAuthRedirect(path)) return initial ? "/login" : null;
  } catch {
    // 해석에 실패하면 원래 경로를 그대로 둔다.
  }
  return path;
}

function isGoogleAuthRedirect(path: string): boolean {
  const withoutQuery = path.split(/[?#]/)[0];
  // App Link: 전체 URL 은 googleRedirectUrl()(API BASE 의 origin + /app-auth/google)과 정확히 같을 때만,
  // 상대 경로는 /app-auth/google 과 정확히 같을 때만 가로챈다. parseGoogleRedirect 와 같게 끝 슬래시·대소문자 차이는 받지 않는다.
  const redirectUrl = googleRedirectUrl();
  if (redirectUrl && withoutQuery === redirectUrl) return true;
  if (withoutQuery === GOOGLE_REDIRECT_PATH) return true;
  // 구버전 커스텀 스킴: economicfreedom://auth/google 또는 /auth/google
  return /^(?:economicfreedom:)?\/*auth\/google\/?$/i.test(withoutQuery);
}
