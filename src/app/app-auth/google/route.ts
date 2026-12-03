// Android App Link(/app-auth/google)의 웹 대체 페이지 — 앱이 링크를 받지 못해 브라우저에 그대로 열렸을 때 뜬다.
// 서버에서 쿼리를 검증해 패키지 지정 intent:// 버튼 하나만 그린다. 코드 값은 화면·로그에 남기지 않는다.
// 페이지(page.tsx) 대신 route handler 인 이유: 루트 레이아웃이 외부(jsDelivr) 글꼴 CSS를 불러오는데,
// 이 주소는 외부 스크립트·글꼴·분석 요청이 없어야 하고 응답 헤더(Referrer-Policy·Cache-Control)도 직접 정해야 한다.
// proxy.ts matcher 밖이라 로그인 여부와 무관하게 열린다.
import { APP_AUTH_FALLBACK_HEADERS, renderAppAuthFallback } from "@/lib/android-app-links";

export const dynamic = "force-dynamic";

export function GET(request: Request): Response {
  const url = new URL(request.url);
  const { status, html } = renderAppAuthFallback(url.host, url.searchParams);
  return new Response(html, { status, headers: APP_AUTH_FALLBACK_HEADERS });
}
