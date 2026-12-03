// Android App Links 검증 파일 — Android 가 https://{host}/.well-known/assetlinks.json 을 받아
// /app-auth/google 링크를 family.pension.plan(아래 서명 키) 앱에만 넘긴다(autoVerify).
// 리다이렉트 없이 200 application/json 이어야 한다: proxy.ts matcher 밖이고, next.config 에 redirects·trailingSlash 가 없다.
// 요청 값을 쓰지 않으므로 빌드 때 정적으로 만들어진다.
import { ASSET_LINKS } from "@/lib/android-app-links";

export const dynamic = "force-static";

export function GET(): Response {
  return Response.json(ASSET_LINKS);
}
