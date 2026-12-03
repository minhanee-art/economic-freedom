/**
 * Google 로그인 딥링크(economicfreedom://auth/google?code=… | ?error=…)를 라우터가 화면 경로로 해석하지 않게 한다.
 *
 * 이 주소는 WebBrowser.openAuthSessionAsync 가 Linking 이벤트로 직접 받아 처리한다(src/auth/google.ts).
 * 그대로 두면 expo-router 도 같은 이벤트를 받아 /auth/google 로 이동하려다 "Unmatched Route" 를 띄운다.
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
  // economicfreedom://auth/google?… 또는 라우터가 넘기는 /auth/google?… 둘 다 처리한다.
  const withoutQuery = path.split(/[?#]/)[0];
  return /^(?:economicfreedom:)?\/*auth\/google\/?$/i.test(withoutQuery);
}
