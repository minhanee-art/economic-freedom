// Android App Links — 모바일 Google 로그인 복귀 주소(서버-앱 계약 v2)
//
// 커스텀 스킴(economicfreedom://)은 같은 기기의 다른 앱이 같은 스킴을 등록해 가로챌 수 있다. 그래서 mobile=2 모드는
// 검증된 https App Link({origin}/app-auth/google)로 돌아온다. Android 는 /.well-known/assetlinks.json 으로
// 이 도메인이 아래 패키지·서명 키에 위임됐는지 확인한 앱(autoVerify)에만 이 주소를 넘긴다.
//
// 앱이 링크를 받지 못해(검증 전·앱 미설치 등) 브라우저에 그대로 열리면 /app-auth/google 웹 대체 페이지가 뜬다.
// 그 페이지는 코드 값을 보여 주지 않고, 패키지를 지정한 intent:// 버튼 하나만 둔다(다른 앱이 받을 수 없다).
import { isValidMobileCode, type MobileGoogleError } from "@/lib/mobile-google-auth";

export const ANDROID_PACKAGE_NAME = "family.pension.plan";

/** assetlinks.json 에 싣는 서명 인증서 SHA-256 지문 */
export const ANDROID_CERT_FINGERPRINTS = [
  // Play 앱 서명 키 — 스토어에서 받은 앱
  "A5:3C:00:F5:64:CD:5F:03:E1:71:71:CF:17:5F:4B:EC:BA:C2:1B:68:05:56:93:C8:0B:92:9D:85:4B:A8:5E:45",
  // 업로드 키(EAS keystore) — 스토어 밖 직접 설치용
  "26:19:80:D7:2A:12:E5:C6:E9:93:D5:B4:75:78:96:90:9E:41:CB:39:1C:05:D5:14:17:02:BF:D0:ED:49:8B:D6",
] as const;

/** 앱이 인텐트 필터(pathPrefix)로 받는 경로 — 같은 경로에 웹 대체 페이지가 있다 */
export const APP_AUTH_GOOGLE_PATH = "/app-auth/google";

export const ASSET_LINKS = [
  {
    relation: ["delegate_permission/common.handle_all_urls"],
    target: {
      namespace: "android_app",
      package_name: ANDROID_PACKAGE_NAME,
      sha256_cert_fingerprints: [...ANDROID_CERT_FINGERPRINTS],
    },
  },
];

const MOBILE_GOOGLE_ERRORS: readonly MobileGoogleError[] = ["google_failed", "google_unverified", "google_conflict"];

export function isMobileGoogleError(value: unknown): value is MobileGoogleError {
  return typeof value === "string" && (MOBILE_GOOGLE_ERRORS as readonly string[]).includes(value);
}

/** mobile=2 콜백 성공 리다이렉트 — 요청 origin 의 App Link */
export function appLinkSuccessUrl(origin: string, code: string): string {
  return `${origin}${APP_AUTH_GOOGLE_PATH}?${new URLSearchParams({ code })}`;
}

/** mobile=2 콜백 실패 리다이렉트 */
export function appLinkErrorUrl(origin: string, reason: MobileGoogleError): string {
  return `${origin}${APP_AUTH_GOOGLE_PATH}?${new URLSearchParams({ error: reason })}`;
}

export type AppAuthFallback =
  | { kind: "code"; query: string }
  | { kind: "error"; reason: MobileGoogleError; query: string }
  | { kind: "invalid" };

/**
 * 대체 페이지의 쿼리 검증. 콜백이 만드는 두 모양만 통과한다.
 * - code 하나(base64url 43자), 다른 키 없음
 * - error 하나(세 값 중 하나), 다른 키 없음
 * 그 밖(빈 쿼리·중복 키·추가 키·형식 오류)은 invalid — 버튼 없이 '앱에서 다시 시도' 안내만 한다.
 * 통과한 값만으로 쿼리를 다시 만든다(원래 쿼리 문자열을 그대로 옮기지 않는다).
 */
export function parseAppAuthFallback(params: URLSearchParams): AppAuthFallback {
  const keys = [...params.keys()];
  if (keys.length !== 1) return { kind: "invalid" };
  const code = params.get("code");
  if (code !== null) {
    return isValidMobileCode(code) ? { kind: "code", query: `${new URLSearchParams({ code })}` } : { kind: "invalid" };
  }
  const error = params.get("error");
  if (error !== null && isMobileGoogleError(error)) {
    return { kind: "error", reason: error, query: `${new URLSearchParams({ error })}` };
  }
  return { kind: "invalid" };
}

const HOST_PATTERN = /^[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/;

/**
 * 앱으로 돌아가는 intent URL. 패키지를 지정해 이 앱만 받을 수 있다.
 * host 는 요청 Host(검증 후), query 는 parseAppAuthFallback 이 다시 만든 값만 받는다.
 */
export function appAuthIntentUrl(host: string, query: string): string | null {
  if (!HOST_PATTERN.test(host)) return null;
  return `intent://${host}${APP_AUTH_GOOGLE_PATH}?${query}#Intent;scheme=https;package=${ANDROID_PACKAGE_NAME};end`;
}

// ── 웹 대체 페이지(/app-auth/google) ─────────────────────────────
// 루트 레이아웃(외부 글꼴 CSS)을 거치지 않도록 route handler 가 이 HTML 을 그대로 돌려준다.
// 스크립트·외부 글꼴·분석 요청이 없고, 코드 값은 화면·로그에 나오지 않는다(intent 버튼의 href 에만 들어간다).

const ERROR_MESSAGES: Record<MobileGoogleError, string> = {
  google_failed: "Google 로그인에 실패했습니다. 앱으로 돌아가 잠시 후 다시 시도해주세요.",
  google_unverified: "Google에서 이메일 인증이 되지 않은 계정이라 연결할 수 없습니다.",
  google_conflict: "이 이메일은 이미 다른 Google 계정에 연결되어 있습니다.",
};

/** 대체 페이지 응답 헤더 — 주소(코드)가 Referer·캐시로 새지 않게 한다 */
export const APP_AUTH_FALLBACK_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "text/html; charset=utf-8",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
};

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// DESIGN.md: 남색 머리띠(brand-dark) + 흰 면, 각진 모서리, 브랜드 주 버튼 하나, 오류는 danger 테두리 + role=alert.
// 글꼴은 시스템 글꼴로 대신한다(외부 글꼴 요청 금지).
const STYLE = `
:root{color-scheme:light dark;--ink:#0d253d;--mute:#5f6f88;--canvas:#ffffff;--soft:#f6f9fc;--line:#e3e8ee;--danger:#b42318;--danger-soft:#fef3f2;--danger-line:#fecdca}
@media (prefers-color-scheme:dark){:root{--ink:#f4f4f5;--mute:#a1a1aa;--canvas:#18181b;--soft:#09090b;--line:#27272a;--danger:#fda29b;--danger-soft:#2b1615;--danger-line:#7a271a}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:var(--soft);color:var(--ink);font:400 14px/1.6 Pretendard,system-ui,-apple-system,sans-serif}
header{background:#1c1e54;color:#fff;padding:8px 24px;font-weight:600;font-size:14px;line-height:1.4}
main{max-width:480px;margin:32px auto;padding:0 16px}
section{background:var(--canvas);border:1px solid var(--line);padding:20px}
h1{margin:0 0 8px;font-size:18px;font-weight:700;line-height:1.35;letter-spacing:-0.01em}
p{margin:0 0 16px}
.notice{border:1px solid var(--danger-line);background:var(--danger-soft);color:var(--danger);font-size:12px;padding:10px 12px;margin:0 0 16px}
.button{display:flex;align-items:center;justify-content:center;min-height:44px;padding:10px 16px;background:#533afd;color:#fff;font-weight:600;text-decoration:none}
.button:focus-visible{outline:2px solid #533afd;outline-offset:2px}
.hint{margin:16px 0 0;color:var(--mute);font-size:12px}
`;

export type AppAuthFallbackPage = { status: number; html: string };

/** 대체 페이지 HTML. 쿼리는 parseAppAuthFallback 으로 검증한 값만 intent URL 에 넣는다. */
export function renderAppAuthFallback(host: string, params: URLSearchParams): AppAuthFallbackPage {
  const parsed = parseAppAuthFallback(params);
  const intent = parsed.kind === "invalid" ? null : appAuthIntentUrl(host, parsed.query);

  let body: string;
  if (!intent) {
    body = `<h1>로그인을 이어갈 수 없습니다</h1>
<p>로그인 정보를 확인할 수 없습니다. 가족연금계획 앱에서 Google 로그인을 다시 시도해주세요.</p>`;
  } else {
    const notice =
      parsed.kind === "error" ? `<p class="notice" role="alert">${escapeHtml(ERROR_MESSAGES[parsed.reason])}</p>` : "";
    const lead =
      parsed.kind === "error"
        ? "앱으로 돌아가 다시 시도할 수 있습니다."
        : "로그인을 마치려면 가족연금계획 앱으로 돌아가야 합니다.";
    body = `<h1>${parsed.kind === "error" ? "Google 로그인을 마치지 못했습니다" : "앱으로 돌아가기"}</h1>
${notice}<p>${lead}</p>
<a class="button" href="${escapeHtml(intent)}">앱으로 돌아가기</a>
<p class="hint">버튼을 눌러도 앱이 열리지 않으면 앱을 최신 버전으로 업데이트한 뒤 앱에서 다시 로그인해주세요.</p>`;
  }

  const html = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex, nofollow">
<title>가족연금계획 - 앱으로 돌아가기</title>
<style>${STYLE}</style>
</head>
<body>
<header>가족연금계획</header>
<main><section>
${body}
</section></main>
</body>
</html>
`;
  return { status: intent ? 200 : 400, html };
}
