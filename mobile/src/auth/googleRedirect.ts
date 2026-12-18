import { webUrl } from "@/api/client";

/**
 * 앱 Google 로그인의 복귀 주소. src/auth/google.ts 와 src/app/+native-intent.tsx 가 함께 쓴다.
 * react-native 등 무거운 모듈을 불러오지 않게 따로 둔다(+native-intent 는 앱 시작 때 불린다).
 */

/** 서버가 돌려보내는 경로. app.json 의 android.intentFilters(pathPrefix)와 같아야 한다. */
export const GOOGLE_REDIRECT_PATH = "/app-auth/google";

/** iOS(ASWebAuthenticationSession)용 고정 커스텀 스킴 복귀 주소(서버 mobile=1 계약). */
export const MOBILE_GOOGLE_SCHEME_REDIRECT = "economicfreedom://auth/google";

/**
 * 서버가 돌려보내는 주소({API BASE}/app-auth/google). API 주소가 설정되지 않았으면 null.
 * app.json 인텐트 필터의 host 와 API BASE 의 host 가 같아야 App Link 로 앱에 돌아온다.
 */
export function googleRedirectUrl(): string | null {
  return webUrl(GOOGLE_REDIRECT_PATH);
}
