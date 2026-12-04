# 데이터 보안(Google Play) / 앱 개인정보(App Store) 답변 초안

> 코드 기준 조사일: 2026-11-27, 브랜치 `docs/store-submission-prep`. 같은 날 main(PR #31~#35 머지 후) 코드로 다시 대조해 갱신함(`chore/post-merge-cleanup`). 이후 PR #36(모바일 매수 기록 삭제)·PR #41(텔레그램 연결 코드)을 `docs/store-telegram-link`에서 반영함. 코드를 읽고 grep으로 확인한 사실만 "확인됨"으로 적었고, 코드에서 확인할 수 없는 것은 **확인 필요**로 표시했습니다.
> 양식 규칙 출처(2026-11-27 확인):
> - Play 데이터 보안 양식: https://support.google.com/googleplay/android-developer/answer/10787469 (2026-11-27 에는 앞부분만 원문, 2026-12-01 에 영문 원문 전체를 내려받아 읽음. 문서 끝 변경 이력의 최신 항목은 2023-12-05)
> - 2026-12-01 추가 조사(5-2, 5-4, 5-4a 절과 `review-notes.md` 3-3): Google 안내 4쪽(데이터 보안 10787469, 금융 기능 선언 13849271, 금융 서비스 정책 9876821, 개발자 계정 정책 10788890)과 Vercel·Neon·Upstash 약관·DPA 를 원문으로 읽었습니다. 원문 인용·URL·확인일은 각 절에 있고, 읽지 못한 것은 "확인하지 못함"으로 적었습니다.
> - Play 계정 삭제 요건: https://support.google.com/googleplay/android-developer/answer/13327111
> - App Store 앱 개인정보: https://developer.apple.com/app-store/app-privacy-details/
>
> **Console 입력 현황(2026-12-01 Console 입력 기준, 에이전트 보고)**: 5절 권고대로 Play Console 데이터 보안 양식을 **입력·제출함**(`checklist.md` 0절). 입력값: 이메일·사용자 ID 필수/앱 기능·계정 관리, 기타 정보 선택/앱 기능, 구매 내역·기타 금융 정보 필수/앱 기능, 기기 또는 기타 ID 필수/사기 예방·보안·규정 준수, 공유 없음, 전송 중 암호화, 삭제 URL `/account-deletion`, 독립 보안 검토 없음. 선택 질문 '계정을 삭제하지 않고 일부 데이터 삭제 요청'은 답하지 않음. 비밀번호는 별도 유형으로 신고하지 않음(권고 그대로). 아래 본문은 입력의 근거를 적은 것이라 그대로 두었고, **같은 날 Google 이 변경사항을 'Play Console Requirements' 정책 위반(조직 계정 필요)으로 거부했으나, 금융 기능 선언만 '금융 기능 없음'으로 바꿔 재전송하자 게시됨**(`checklist.md` 0절). 이 양식의 답은 바꾸지 않았고 양식의 어느 칸도 원인으로 지목되지 않았음. 참고: 이 양식에는 '구매 내역·기타 금융 정보'가 들어 있는데 이는 이용자 입력 기록의 데이터 유형 신고이며, 금융 기능 선언('금융 기능 없음')과는 별개 항목임.
>
> 중요: 이 문서는 **초안**입니다. 제출 전 개인정보처리방침(`src/app/privacy/page.tsx`)과 모순이 없는지 대조해야 하며, 아래 "방침과 코드의 불일치" 절을 먼저 보세요.

## 1. 수집 항목 (코드 근거)

| 데이터 | 어디서 입력/생성 | 저장 위치(코드) | 모바일 앱에서 서버로 전송 | 비고 |
|---|---|---|---|---|
| 이메일 | 가입 화면 (`mobile/src/app/signup.tsx`) | `users.email`, `profiles.email` (`neon-schema.sql`, `src/lib/auth-account.ts`) | 예 | 소문자·공백 정규화 후 저장 |
| 비밀번호 | 가입·로그인 | `users.password_hash`에 **bcrypt 해시(cost 12)**만 저장. 원문 미저장 (`auth-account.ts`) | 가입·로그인·계정 삭제 요청 때 원문이 HTTPS로 전송 | 최소 6자, 최대 72바이트 |
| Google 계정 식별자 | 웹의 'Google로 로그인' (`src/app/api/auth/google/*`) | `users.google_id` | **예(Android 앱, 2026-12-03 코드부터)** — Android 앱의 'Google로 로그인'이 같은 서버 라우트(`?mobile=1`)를 브라우저로 열고 1회용 코드를 세션으로 교환(`mobile/src/auth/google.ts`). iOS 앱에는 없음. Play 양식 반영은 5-6 | 웹 로그인을 쓴 경우만. Google에서 이메일·이름도 받음(방침 3항). Google 이름은 `profiles.display_name`에 저장됨(`auth/google/callback/route.ts`, 이름이 없으면 이메일) |
| 세션 토큰(JWT, 30일, 비밀번호 변경·계정 삭제 시 `users.session_version`으로 폐기) | 로그인 응답 | 앱: `expo-secure-store`(`mobile/src/storage/session.ts`), 웹: httpOnly 쿠키 (`src/lib/session.ts`) | 요청마다 `Authorization: Bearer` | 기기 내 암호화 저장소 사용 |
| 보유 종목(종목코드·이름·수량·목표비중·현재가), 평균단가/원가 | **웹에서 입력**, 앱에서 **종목 추가**(종목명·종목코드만, `mobile/src/app/add-holding.tsx` → `POST /api/holdings`). 앱의 매수 기록 입력도 수량·원가에 반영됨 | `holdings`, `cost_basis`, `child_holdings` | 앱은 조회(`/api/mobile/portfolio-summary`), 종목 추가·매수 기록 입력 시 전송 | 가입 시 종목을 만들지 않음(빈 계정으로 시작, 2026-11-27). 앱에서 추가한 종목은 추가 직후 서버 시세 조회(`POST /api/prices`, 종목코드만)로 현재가를 채우고, 조회가 안 되면 0원으로 남았다가 첫 매수 기록 단가로 채워짐(`mobile/src/app/add-holding.tsx`, `src/app/api/purchases/route.ts`, PR #63) |
| 매수 기록·매도 기록 | 웹, 앱(매수 기록 입력 `mobile/src/app/record-purchase.tsx`) | `purchase_records`, `purchase_items`, `sell_items` | 앱: 매수 기록 입력·최근 기록 조회(`/api/purchases`)·**개별 삭제**(`DELETE /api/purchases/{id}`, 최근 기록의 '삭제' 버튼 + 확인 창, `mobile/src/app/record-purchase.tsx`, `mobile/src/api/records.ts`) | 서버가 날짜·수량 등 입력을 검증(`src/lib/record-validation.ts`). 삭제하면 그 기록이 더했던 보유 수량·원가를 되돌림. 이후 같은 종목 매도 기록이 있거나 보유 수량·원가 기록이 맞지 않으면 서버가 409로 거절하고 아무것도 바꾸지 않음(`src/app/api/purchases/[id]/route.ts`) |
| 배당 기록·배당 캘린더·메모 | 웹, 앱(배당 수령 기록 입력·삭제 `record-dividend.tsx`) | `dividends`, `dividend_calendar` | 앱: 조회·입력·삭제(`/api/dividends`) | 자유 입력 메모 포함(웹) |
| 연금 납입액·연금 수동 입력(국민연금·퇴직연금·연금보험 월 수령액, 본인/배우자) | 웹, 앱(2026-12-04부터 `mobile/src/app/pension-accounts.tsx`·`pension-source.tsx`) | `pension_contributions`, `pension_income_sources` | 앱이 연금 탭에서 조회하고 **입력 시 전송**(`PUT /api/pension/contributions`, `POST·PATCH·DELETE /api/pension/income-sources`) | 2026-12-04 이전 빌드는 읽기 전용 |
| 은퇴 목표·은퇴 나이·출생연도·배우자 출생연도·기대수익률·총급여 구간(본인·**배우자**)·월 적립금 | 웹 | `profiles` 컬럼(`salary_bracket`, **`spouse_salary_bracket`**(PR #50, 2026-11-27 추가)) | 앱이 **원값을 받음**: `GET /api/pension/goal` 응답의 목표·은퇴 나이·**본인·배우자 출생연도**·기대수익률·**본인·배우자 총급여 구간**(`salaryBracket`·`spouseSalaryBracket`)을 그대로 받아 화면 상태로 가짐(`mobile/src/api/pension.ts` `getRetirementPlan`·`EMPTY_GOAL`, 서버 `src/app/api/pension/goal/route.ts`). 연금 요약(`/api/pension/summary`)에도 같은 `goal` 객체가 들어 있음(`src/lib/pension-summary.ts`). 앱은 읽기만 하고 서버로 보내지 않음. 기기 저장소에는 세션·선택 계좌만 저장(`mobile/src/storage/` 에 `session.ts`·`account.ts`)하며 이 값은 저장하지 않음(코드상) | 출생연도·급여 구간은 민감도 높음 |
| 자녀 이름·생년월일, 증여/입금 기록, 신고 여부·메모 | 웹 | `children`, `child_gifts`, `child_holdings` | 앱 미조회 | **제3자(자녀) 개인정보를 이용자가 입력**함 → 확인 필요: 방침 반영 |
| 관심종목 | 웹 | `watchlist` | 앱 미조회 | |
| 텔레그램 chat_id, 연결 확인 시각 | 웹 설정 > 텔레그램 연결에서 연결 코드를 발급(`POST /api/telegram-link`)하고 이용자가 그 코드를 봇에 보내면 웹훅이 **그 메시지의 chat.id**를 저장(`src/lib/telegram-link.ts`). 이용자가 chat_id를 직접 입력하는 경로는 없음(`PATCH`로 저장하는 API 삭제됨, `src/test/api/telegram-link.test.ts`) | `portfolio_accounts.telegram_chat_id`, `telegram_chat_verified_at` (계좌 단위) | **아니오** (`mobile/src`에 텔레그램 관련 코드 없음) | 웹 전용 기능. 화면에는 chat_id 끝 4자리만 표시 |
| 텔레그램 연결 코드 | 연결 코드 발급 시 서버가 생성 | `telegram_link_codes`: **SHA-256 해시**, 사용자·계좌 ID, 발급 당시 세션 버전, 만료 시각(10분), 사용 시각. 평문 코드는 발급 응답에만 한 번 나감 | 아니오 | 1회용. 같은 계좌에 새로 발급하면 이전 미사용 코드 삭제. 만료된 코드는 같은 사용자의 다음 발급 때, 연결 해제·계정 삭제 때 삭제됨(만료 즉시 자동 삭제하는 코드는 읽지 못함) |
| 로그인·가입·비밀번호 변경·계정 삭제 시도 식별자(IP, 이메일/사용자 ID) | 서버가 요청에서 추출 (`src/lib/rate-limit.ts`) | Upstash Redis (설정 시) 또는 서버 메모리 | 요청 헤더로 자동 | 키 예: `mobile-login:{ip}:{email}`, `delete-account:{ip}:{userId}`, `password:{userId}` |

**수집하지 않는 것 (코드 확인)**: 위치, 연락처, 사진/파일, 마이크·카메라, 기기 ID(광고 ID 포함), 결제 정보, 광고·분석·크래시 SDK. 근거: `mobile/package.json` 의존성에 해당 SDK 없음, `mobile/app.json` 에 `android.permissions` 선언 없음(단 Expo 기본 템플릿·라이브러리가 넣는 권한 9개는 `android.blockedPermissions` 로 6개를 뺌, 아래 "Android 권한" 절), `src/`·`mobile/`에서 analytics/Sentry/Firebase 등을 grep했으나 해당 없음(2026-11-27). 앱은 증권사 계좌번호·계좌 비밀번호·주민등록번호를 입력받지 않음(스키마에 해당 컬럼 없음).

## 1-1. Android 권한 (2026-12-01 production 빌드 c711ecc9 업로드에서 확인된 것과 이 PR 의 조치)

`mobile/app.json` 에는 권한 선언이 없지만 Play Console 이 versionCode 5 aab 에서 아래 9개를 잡았습니다. 앱 코드는 파일 저장·다른 앱 위 표시·생체 인증·진동을 쓰지 않습니다(`mobile/src` 에 해당 API 없음, `expo-secure-store` 는 `requireAuthentication` 없이 세션·선택 계정 저장에만 사용 — `mobile/src/storage/`).

| 권한 | 출처(node_modules 로 확인) | 처리 |
|---|---|---|
| INTERNET | Expo 기본 매니페스트 템플릿(`@expo/config-plugins` withAndroidBaseMods), expo-file-system | **남김**(API 호출에 필요) |
| VIBRATE | Expo 기본 템플릿 | 뺌(진동·햅틱 API 미사용) |
| READ_EXTERNAL_STORAGE, WRITE_EXTERNAL_STORAGE | 기본 템플릿 + expo-file-system(expo 의 하위 의존성) 의 매니페스트·플러그인 | 뺌 |
| SYSTEM_ALERT_WINDOW | 기본 템플릿(react-native 의 debug 매니페스트에도 있음, 릴리스에는 들어가지 않음) | 뺌 |
| USE_BIOMETRIC, USE_FINGERPRINT | expo-secure-store 가 의존하는 `androidx.biometric:biometric:1.1.0` 라이브러리 매니페스트(앱 매니페스트에는 없고 병합 때 들어옴) | 뺌(`requireAuthentication` 미사용) |
| com.android.vending.CHECK_LICENSE | 앱 소스·`node_modules` 어디에도 없음. Play 쪽에서 붙는 것으로 추정(근거 문서는 **확인하지 못함**) | 남김(앱에서 뺄 수단 없음) |
| family.pension.plan.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION | androidx.core 가 병합 때 넣는 앱 자체 서명 권한으로 추정(소스 확인은 **하지 못함**) | 남김(이 앱 안에서만 쓰이는 권한) |

조치: `mobile/app.json` 의 `android.blockedPermissions` 에 READ/WRITE_EXTERNAL_STORAGE, SYSTEM_ALERT_WINDOW, USE_BIOMETRIC, USE_FINGERPRINT, VIBRATE 를 넣음. 근거 문서: Expo SDK 57 app.json 레퍼런스(https://docs.expo.dev/versions/v57.0.0/config/app.md 의 `android.blockedPermissions`: "List of permissions to block in the final `AndroidManifest.xml` ... uses the `tools:node="remove"` XML attribute"), expo-secure-store SDK 57 문서(https://docs.expo.dev/versions/v57.0.0/sdk/securestore.md, 생체 인증은 `requireAuthentication` 일 때만).

**2026-12-01 Play 확인(에이전트 보고)**: `blockedPermissions` 를 반영한 versionCode 6(PR #79)과 7(PR #81)을 올리자 Play 가 잡은 권한은 `INTERNET`, `com.android.vending.CHECK_LICENSE`, `family.pension.plan.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` 3개뿐이었습니다. 위 표의 "남김" 3개와 같고, 아래 '병합된 릴리스 매니페스트는 확인하지 못함'은 Play 업로드 화면 기준으로 확인됐습니다(aab 를 직접 열어 본 것은 아님). versionCode 5 는 9개가 잡혀 출시하지 않았습니다.

검증 범위: 임시 폴더에서 `expo prebuild --platform android` 로 만든 소스 `AndroidManifest.xml` 에 INTERNET 만 선언되고 위 6개는 `tools:node="remove"` 로 들어간 것까지 확인. 로컬에 Java·Android SDK 가 없어 **병합된 릴리스 매니페스트는 확인하지 못함**. 최종 확인은 EAS 새 빌드 산출물(aab)의 Play Console 권한 목록으로 해야 합니다. 이 PR 이전의 versionCode 5 빌드는 출시하지 않습니다.

## 2. 제3자 전송 (코드의 실제 외부 호출)

`grep -rnoE "https?://"`와 `process.env` 검색으로 확인했습니다.

### 2-1. 이용자 데이터가 나가는 곳

| 서비스 | 코드 위치 | 나가는 데이터 | 이용자 범위 |
|---|---|---|---|
| **Vercel** (호스팅) | `vercel.json`, 전체 API | 모든 요청(이메일, 비밀번호 원문 전송 구간, 입력 데이터, IP) 이 서버를 거침 | 모든 이용자 |
| **Neon** (PostgreSQL) | `src/lib/db.ts` `DATABASE_URL` | 1절의 저장 데이터 전부 | 모든 이용자 |
| **Upstash Redis** (레이트리밋) | `src/lib/rate-limit.ts` (`UPSTASH_REDIS_REST_URL/TOKEN` 설정 시에만) | IP + 이메일 또는 사용자 ID 문자열 (키), 시도 횟수. 10분 슬라이딩 윈도우 | 모든 이용자(설정 시). 미설정이면 서버 메모리 사용 |
| **Google OAuth** | `src/app/api/auth/google/route.ts`, `callback/route.ts` → `accounts.google.com`, `oauth2.googleapis.com/token`, `googleapis.com/oauth2/v2/userinfo` | 인증 코드 교환. Google에서 이메일·식별자 수신 | 웹에서 Google 로그인을 쓴 이용자만 |
| **Telegram Bot API** | `src/lib/telegram.ts`, `src/app/api/portfolio-returns/route.ts`, `src/app/api/telegram-bot/route.ts` | **연결 코드로 소유를 확인한 chat_id**로만 **포트폴리오 수익률 리포트**(계좌 이름·평가금액·원가·손익·기간별 수익률) 전송. 연결 코드 확인 결과(성공·실패 고정 문구)를 그 채팅에 답장 | 웹에서 텔레그램을 연결하고 리포트를 보낸 이용자만. 연결이 없으면 409, 확인되지 않은 chat_id(예전에 직접 입력한 값)로는 보내지 않음. 모바일 앱 이용자는 해당 없음 |

### 2-2. 운영자 개인 계정 데이터만 나가는 곳 (일반 이용자 데이터 아님 — 코드 근거)

`src/app/api/cron/*`과 `src/lib/reports.ts`는 환경변수 `REPORT_USER_ID`/`REPORT_USER_EMAIL`에 지정된 **한 명의 계정**과 `TELEGRAM_CHAT_ID`(운영자 채팅)만 대상으로 동작합니다. 따라서 일반 이용자 데이터가 OpenAI로 가거나 정기 텔레그램 리포트로 나가지 않습니다. 단, 운영 환경에서 이 환경변수가 실제로 어떤 계정으로 설정됐는지는 코드로 알 수 없어 **확인 필요**입니다.

텔레그램 봇(`src/app/api/telegram-bot/route.ts`)은 PR #41 이후 코드 기준으로 두 갈래이며 둘 다 **기본 거부(fail closed)** 입니다.
- 공통: `TELEGRAM_WEBHOOK_SECRET`이 없으면 요청을 처리하지 않고(503), `X-Telegram-Bot-Api-Secret-Token` 헤더가 다르면 401입니다(연결 코드 메시지도 포함, `src/lib/telegram-bot-auth.ts`).
- **연결 코드 경로**: `/start <코드>`·`/link <코드>`·코드만 보낸 메시지는 허용 목록과 무관하게 받습니다. chat_id별 10분 10회 제한 → 코드 확인(DB) → 고정 문구 답장만 하며 OpenAI는 호출하지 않습니다. 틀린 코드·만료·재사용은 같은 문구로 답하고, 한도를 넘으면 답하지 않습니다. 코드는 10자리·10분·1회용이고 DB에는 해시만 저장하며, 발급 이후 비밀번호 변경·Google 첫 연결 등으로 세션이 폐기되면 그 코드는 무효입니다(`src/lib/telegram-link.ts`). 코드 발급 API는 사용자별 10분 10회 제한입니다.
- **질문 답변 경로**: chat_id가 `TELEGRAM_ALLOWED_CHAT_IDS`·`TELEGRAM_CHAT_ID` 목록에 없으면 OpenAI를 호출하지 않고 무시합니다. 목록이 비면 모두 거부합니다. 이 경로는 DB를 조회하지 않습니다. 연결 코드로 확인된 이용자 chat_id는 이 허용 목록에 **들어가지 않으므로** 일반 이용자는 OpenAI 답변 기능을 쓸 수 없습니다.
- 크론 라우트(`src/app/api/cron/*`)는 `Authorization: Bearer <CRON_SECRET>` 헤더만 받고 `?secret=` 쿼리는 받지 않으며, `CRON_SECRET`이 비면 모두 거부합니다(`src/lib/cron-auth.ts`).
이전 초안의 "이용자가 입력한 chat_id로 전송"·"TELEGRAM_CHAT_ID 미설정이면 누구의 문장이든 OpenAI로 전달" 서술은 더 이상 맞지 않습니다. 운영 환경에 시크릿·허용 목록이 실제로 설정됐는지는 **미확인**입니다.

OpenAI 프롬프트는 '정보 정리 도구' 규칙(매매 권유·전문가 사칭·단정 전망 금지, 자료 안 지시 무시)을 쓰고, AI가 만든 메시지에는 고지 문구가 붙습니다(`src/lib/ai-text.ts`).

| 서비스 | 위치 | 나가는 데이터 |
|---|---|---|
| **OpenAI** (`api.openai.com/v1/chat/completions`) | `cron/market-close`, `cron/sentiment`, `cron/dividend-news` | 시장 데이터·뉴스 제목·관심종목 이름으로 구성한 프롬프트 (운영자 계정의 `watchlist` 이름 포함) |
| **OpenAI** | `src/app/api/telegram-bot/route.ts` | 허용된 채팅에서 봇에 보낸 질문 문장(최대 500자로 자름) |
| **Telegram** | `cron/*`, `telegram-bot` | 운영자 채팅으로 포트폴리오·시장 리포트, 봇 답변 |

### 2-3. 이용자 식별 정보 없이 호출하는 공개 시세·뉴스 API

| 서비스 | 위치 | 나가는 것 |
|---|---|---|
| 네이버 금융 (`finance.naver.com`, `m.stock.naver.com`, `polling.finance.naver.com`) | `api/prices`, `api/market/*` | 종목코드/검색어. 이용자 식별 정보 없음(서버가 호출하므로 출처 IP는 Vercel) |
| Yahoo Finance (`query1.finance.yahoo.com`) | `api/market/candles`, `indices`, `lib/yahoo.ts`, `cron/technical` | 종목코드/지수 |
| Google News RSS (`news.google.com/rss/search`) | `api/market/news`, `cron/sentiment`, `cron/dividend-news` | 종목명 검색어 |
| 한국투자증권 Open API (`openapi.koreainvestment.com`) | `src/lib/kis.ts` | 운영자의 `KIS_APP_KEY/SECRET`으로 시세 조회. 이용자 데이터 없음 |
| jsDelivr CDN | `src/app/layout.tsx` (Pretendard 글꼴) | **웹 방문자 브라우저**가 직접 요청 → IP 노출. 모바일 앱은 해당 없음 |

모바일 앱은 위 시세·뉴스 API를 직접 호출하지 않고 **자체 서버(`EXPO_PUBLIC_API_BASE_URL`)만** 호출합니다 (`mobile/src/api/client.ts`). 다만 PR #63(2026-11-27)부터 앱이 **종목 추가 직후**와 **자산 탭 '시세 새로고침'**에서 `POST /api/prices`(종목코드 배열) → `PATCH /api/holdings`(바뀐 종목의 현재가) → `POST /api/settings/price-update`(마지막 갱신 시각)를 호출합니다(`mobile/src/api/prices.ts`, `mobile/src/app/add-holding.tsx`, `mobile/src/app/(tabs)/holdings.tsx`). 이때 서버가 받은 종목코드로 네이버 등 외부 시세를 조회합니다. `POST /api/prices`는 클라이언트가 보낸 종목코드 배열(최대 30개)을 네이버 등에 조회합니다(`src/app/api/prices/route.ts`). 코드만 나가고 이메일·ID는 나가지 않으나, 종목코드 묶음이 포트폴리오 정보로 간주되는지는 **확인 필요**.

### 2-4. 광고·추적

- 광고 SDK 없음, 데이터 판매 없음, 앱 간 추적(ATT) 없음 — 코드·의존성 근거. 광고 ID 미사용.

## 3. 암호화

| 항목 | 상태 | 근거 |
|---|---|---|
| 전송 중 암호화 | 예 (HTTPS) | 앱 기본 API 주소 `https://…vercel.app` (`mobile/eas.json`). 앱에 http 예외 설정 없음(`mobile/app.json`). 서버 측 강제 리다이렉트는 Vercel 기본 동작 — **확인 필요** |
| 비밀번호 | bcrypt 해시(cost 12) | `src/lib/auth-account.ts` |
| 기기 내 세션 토큰 | `expo-secure-store` (iOS 키체인 / Android Keystore 기반) | `mobile/src/storage/session.ts` |
| 서버 저장 데이터(저장 시 암호화) | **확인 필요** | 앱 코드에서 필드 암호화 없음. Neon/Vercel의 저장 시 암호화 여부는 업체 문서로 확인 필요 |
| iOS 수출 규정 | `ITSAppUsesNonExemptEncryption: false` 선언 | `mobile/app.json`. 이 값이 맞는지는 Apple 공식 문서로 재확인 필요 → `checklist.md` |

## 4. 삭제 방법

- 앱 내: 설정 탭 → 계정 삭제 → 비밀번호 확인 → 확인 대화상자 → 영구 삭제 (`mobile/src/app/(tabs)/settings.tsx`, `delete-account.tsx`). 서버는 `DELETE /api/me` (`src/app/api/me/route.ts`)에서 속도 제한(IP+사용자)과 비밀번호(Google 전용 계정은 이메일) 확인 후 `DELETE FROM users` 한 줄로 삭제하며, 모든 데이터 테이블이 `ON DELETE CASCADE`(`neon-schema.sql`)로 연결돼 함께 삭제됩니다.
- 개별 데이터: 모바일 앱의 매수 기록 화면에서 최근 매수 기록을 한 건씩 삭제할 수 있고(확인 창 있음), 배당 수령 기록도 앱에서 삭제할 수 있습니다. 매수 기록을 삭제하면 그 기록이 더했던 보유 수량·원가가 되돌아갑니다. 이후 같은 종목 매도 기록이 있는 등 정확히 되돌릴 수 없으면 서버가 거절하고 아무것도 바꾸지 않습니다(`src/app/api/purchases/[id]/route.ts`, `mobile/src/app/record-purchase.tsx`). 이것은 계정 삭제를 대신하지 않습니다.
- 텔레그램 연결 해제: 웹 설정 > 텔레그램 연결에서 계좌별로 해제(`DELETE /api/telegram-link`). 확인된 chat_id·확인 시각·미확인 chat_id를 지우고, 그 사용자·계좌의 **연결 코드 행을 전부**(미사용·사용됨·만료 포함) 지웁니다(`src/lib/telegram-link.ts` `unlinkTelegram` 의 `DELETE … WHERE user_id AND account_id`, 218행. 같은 파일 주석은 '미사용 코드'라 적었으나 구현은 조건 없이 지움). 모바일 앱에는 이 화면이 없습니다. 계정 삭제 때는 `telegram_link_codes`도 `ON DELETE CASCADE`로 함께 삭제됩니다(`src/lib/telegram-link.ts`).
- 웹: 설정 화면 맨 아래 '계정 삭제'(방침·삭제 안내 페이지 기준. 웹 설정 화면 구현 자체는 읽지 않음 — **확인 필요**).
- 웹 링크(Play 필수): `/account-deletion` (`src/app/account-deletion/page.tsx`). 보조로 이메일 요청 안내 포함(`NEXT_PUBLIC_SUPPORT_EMAIL`).
- 주의: 앱 내 삭제 화면은 비밀번호 계정이면 비밀번호를, 비밀번호가 없는 Google 전용 계정이면 가입 이메일을 입력받습니다(`mobile/src/app/delete-account.tsx`). Android 앱에 Google 로그인이 들어가(2026-12-03 코드) Google 전용 계정도 앱에 로그인할 수 있으므로 이 경로가 실제로 쓰입니다. 실제 기기 시연은 하지 않음 — **확인 필요**.
- 삭제 범위 밖: 이미 텔레그램으로 전송된 메시지, Upstash 키(만료 시 자동 삭제로 추정 — **확인 필요**), 서버·업체 로그(Vercel 요청 로그 보존 기간 **확인 필요**), 백업(Neon 복구 기간 **확인 필요**).

## 5. Google Play '데이터 보안' 양식 최종본 (질문 → 선택할 답 → 근거)

기준: 2026-11-27 코드(`docs/store-submission-prep` 브랜치). **이 양식의 범위는 Play 에 올리는 모바일 앱(과 그 앱이 호출하는 서버 API)입니다.** 웹 전용 기능(Google 로그인, 텔레그램, 대시보드 입력)은 모바일 앱이 수집하지 않으므로 아래 '웹만 수집' 표로 따로 표시했습니다. 앞 절의 "확인 필요"는 이 절에서도 그대로 유지합니다. 항목 이름·정의는 2026-12-01 에 원문으로 읽은 공식 안내(https://support.google.com/googleplay/android-developer/answer/10787469)를 따랐습니다. Play Console 화면은 직접 열어 보지 못했으므로 입력할 때 **화면의 실제 문구와 대조**하세요.

**결정 사항(2026-12-01 기준)**
- 모바일 Google 로그인: 2026-12-01 Console 입력은 '없음' 기준이었습니다. 2026-12-03 코드에서 **Android 앱에 Google 로그인을 넣었으므로**(versionCode 8, `mobile/src/auth/google.ts`), 아래 표(없음 기준)와 5-6 의 차이를 **2026-12-03 에 Console 에 반영해 검토에 전송했습니다**(5-6, `checklist.md` 0절).
- 패키지 ID `family.pension.plan`, 최종 웹 도메인 `https://family-pension-plan.vercel.app` 은 확정입니다. Play 에서는 기존 앱(`kr.kimvibe.economicfreedom`, versionCode 2~4 업로드됨)과 별개의 새 앱으로 등록하므로 이 양식도 새로 작성합니다.

**결정 대기**
- 공개 문의 이메일: 데이터 보안 양식 자체에는 입력칸이 없고 **개인정보처리방침 URL·계정 삭제 URL·스토어 연락처**에서 쓰입니다. 정해지지 않았으므로 해당 칸은 **결정 대기**로 표시합니다.

### 5-1. 개요 질문

| 질문 | 선택할 답 | 근거(코드 위치) |
|---|---|---|
| 앱이 필수 사용자 데이터 유형을 수집하거나 공유합니까? | **예** (수집). 공유 여부는 5-4 | 5-2 |
| 전송 중 모든 사용자 데이터를 암호화합니까? | **예** | 앱 API 주소가 `https://…`(`mobile/eas.json`), `mobile/app.json` 에 http 예외 설정 없음. 서버 쪽 http→https 강제는 Vercel 기본 동작이라 **확인 필요**(코드 근거 없음) |
| 계정 생성 방법 | 사용자 이름(이메일)과 비밀번호. 모바일에 타사 계정 로그인이 없으므로 'OAuth' 등은 고르지 않음 | `mobile/src/app/signup.tsx`, `src/app/api/mobile/auth/*` |
| 사용자가 데이터 삭제를 요청할 수 있는 방법을 제공합니까? | **예** — 앱 내 삭제 경로와 웹 링크 둘 다 | 앱: 설정 탭 → 계정 삭제(`mobile/src/app/(tabs)/settings.tsx`, `delete-account.tsx`), 서버 `DELETE /api/me`(`src/app/api/me/route.ts`) |
| 데이터 삭제 URL | `https://family-pension-plan.vercel.app/account-deletion` | `src/app/account-deletion/page.tsx` |
| 삭제 URL 페이지의 연락 방법 | `NEXT_PUBLIC_SUPPORT_EMAIL` 설정 시 그 이메일, 미설정 시 "스토어 등록정보의 개발자 연락처" 문구 | 공개 문의 이메일 **결정 대기**: 정해지면 환경변수 설정 후 이 칸을 갱신 |
| 독립적인 보안 검토를 받았습니까? | **아니오** | 수행 기록 없음 |
| 개인정보처리방침 URL | `https://family-pension-plan.vercel.app/privacy` | `src/app/privacy/page.tsx`. 시행일 갱신 필요 여부는 `checklist.md` D절 |
| 일부 데이터만 선택적으로 수집하는지 / 임시 처리 여부 | 아래 5-2 의 '필수/선택' 표 참고. 모두 서버에 저장되므로 '임시로만 처리(ephemeral)'는 해당 없음 | |

### 5-2. 데이터 유형별 답 (모바일 앱이 수집·전송하는 것)

공통 선택: **수집 여부 = 예**, **암호화 전송 = 예**, **사용자가 삭제 요청 가능 = 예**(계정 삭제 시 `ON DELETE CASCADE`, 4절). 아래는 Play 양식의 범주 이름 기준 초안이며 범주 이름은 Console 화면에서 대조하세요.

| Play 범주 → 유형 | 수집 | 공유 | 필수/선택 | 목적(체크할 것) | 근거(코드) |
|---|---|---|---|---|---|
| 개인 정보 → **이메일 주소** | 예 | 아니오(5-4) | 필수(가입·로그인) | 앱 기능, 계정 관리 | `mobile/src/app/signup.tsx`, `src/lib/auth-account.ts`, `users.email` |
| 개인 정보 → **사용자 ID** | 예 | 아니오(5-4) | 필수 | 앱 기능, 계정 관리 | 서버가 발급하는 계정 UUID(`users.id`), 세션 토큰(JWT)에 포함(`src/lib/session.ts`). 앱에는 `expo-secure-store` 로 저장(`mobile/src/storage/session.ts`) |
| 개인 정보 → **이름** | **수집하지 않음** | – | – | – | 모바일 앱에는 이름 입력 화면이 없음(`signup.tsx`) |
| 비밀번호(양식에 전용 항목 없음) | 별도 유형으로는 **신고하지 않음(권고)**. 서버에는 bcrypt 해시만 저장 | 아니오 | – | (계정 관리는 이메일·사용자 ID 행에서 선택) | `auth-account.ts`. 근거와 한계는 아래 '비밀번호·IP 조사(2026-12-01)' |
| 재무 정보 → **기타 재무 정보** | 예 | 아니오 | **필수(권고)**. 근거는 5-4a 의 Google 원문 | 앱 기능 | 보유 종목·수량·평균단가/원가, 매수·매도·배당 기록, 연금 입력값과 은퇴 목표(앱은 일부만 조회·일부 입력). 앱이 서버로 보내는 것: 종목 추가(종목명·종목코드, `/api/holdings` POST), 매수 기록(`/api/purchases` POST·DELETE), 배당 기록(`/api/dividends` POST·DELETE), 시세 새로고침(종목 추가 직후·자산 탭: 종목코드 `/api/prices` POST → 현재가 `/api/holdings` PATCH → 갱신 시각 `/api/settings/price-update` POST, 서버가 종목코드로 외부 시세 조회). 조회: `/api/mobile/portfolio-summary`, `/api/pension/*`. '기타 재무 정보'(Google 설명: "Any other financial information such as user salary or debts.")가 맞는 범주라고 보지만 Google 이 이 앱 같은 입력 기록 앱을 어느 범주로 보는지 안내 원문에 없어 **확인하지 못함**. 결제 정보·신용 점수는 해당 없음. 구매 내역은 바로 아래 행 |
| 재무 정보 → **구매 내역** | 예(권고, 보수적 선택) | 아니오 | 필수(권고) | 앱 기능 | Google 설명: "Information about purchases or transactions a user has made." 앱의 매수 기록(`POST·DELETE /api/purchases`)은 이용자가 한 거래의 기록이라 이 설명에 걸릴 수 있음. 증권 거래 기록을 Google 이 이 유형으로 보는지는 원문에 없어 **확인하지 못함**. 신고했는데 불필요했을 때의 손해(목록에 한 줄 더 표시)가 신고하지 않았는데 필요했을 때(부정확한 신고)보다 작아 신고를 권고 |
| 개인 정보 → **기타 정보**(본인·배우자 출생연도) | 앱이 **서버에서 받아 화면 상태로 가짐**(`mobile/src/api/pension.ts` `getRetirementPlan`: `GET /api/pension/goal`; `src/app/api/pension/goal/route.ts`; `src/lib/pension-summary.ts` 의 `goal`). **2026-12-04부터 앱에서도 입력해 보냄**(`mobile/src/app/pension-goal.tsx` → `PATCH /api/pension/goal`). 그 전 빌드는 받기만 함. 자녀 생년월일은 앱이 받지 않음(앱 API 에 없음) | 아니오 | 선택(웹 입력, 가입에 불필요) | 앱 기능 | 이전 초안의 "앱은 원값을 받지 않고 계산 결과만 받는다"는 **틀렸음**(정정). 유형은 개인 정보 → 기타 정보. Play 가 '앱이 받아서 보여 주기만 하는 데이터'를 수집으로 보는지는 **확인 필요**하므로 **수집으로 신고하는 쪽을 기본**으로 함 |
| 재무 정보 → 기타 재무 정보(**총급여 구간(본인·배우자)**·기대수익률·목표 월 현금흐름·월 적립금) | 위와 같음: 앱이 `goal` 로 받아 표시·계산에 사용(`retirement.tsx` 의 '출생연도' 라벨, 세액공제 계산의 총급여 구간 가정 표시). **배우자 총급여 구간(`profiles.spouse_salary_bracket`, 2026-11-27 PR #50)** 은 이용자가 선택 입력하며, 앱은 `GET /api/pension/goal`·`/api/pension/summary` 로 받고 2026-12-04부터 은퇴 목표 입력 화면에서 **보내기도** 함(`PATCH /api/pension/goal`) | 아니오 | 개별 입력은 선택(웹 입력, 가입에 불필요). 다만 양식은 유형별로 한 번만 묻고 같은 유형에 필수인 항목(보유 기록)이 있으면 필수로 답해야 함(5-4a) | 앱 기능 | 같은 이유로 위 '기타 재무 정보' 행에 포함해 신고. **제3자(배우자)에 관한 정보를 이용자가 입력**한다는 점은 배우자 출생연도와 같음 — 양식에 별도 칸은 없고 방침 1항(연금·은퇴 계획 줄)에 '총급여 구간(본인·배우자)'로 적힘 |
| 앱 활동·앱 정보 및 성능·위치·연락처·사진·파일·기기 ID·광고 ID | **수집하지 않음** | – | – | – | 1절 '수집하지 않는 것' (저장소·위치·연락처·카메라·마이크 등 민감 권한 없음 — 최종 매니페스트에 INTERNET 만 남김, 아래 "Android 권한" 절. 분석·크래시·광고 SDK 없음 `mobile/package.json`) |
| IP 주소(로그인 제한용) | 서버가 요청에서 추출해 레이트리밋 키로만 사용(Upstash 설정 시 저장, 10분 슬라이딩 윈도우) | 아니오(5-4) | 필수(끌 수 없는 자동 처리) | 보안(사기·남용 방지) | 위치 유형으로는 신고하지 않음. **'기기 또는 기타 ID'(Device or other IDs)로 신고를 권고**(해석이며 Google 이 직접 답한 것은 아님). 근거는 아래 '비밀번호·IP 조사(2026-12-01)'. `src/lib/rate-limit.ts`(`prefix: "rl:auth"`, IP 는 `x-real-ip` 헤더), 모바일 로그인 키 `mobile-login:{ip}:{email}` |

### 5-3. 웹만 수집하는 것 (모바일 앱 양식에는 넣지 않는 것이 기본)

| 데이터 | 웹에서만인 이유(코드) | 처리 |
|---|---|---|
| Google 계정 식별자·이메일·이름 | 2026-12-03 코드부터 Android 앱도 이 라우트로 Google 로그인함(`mobile/src/auth/google.ts`) — 더 이상 웹만이 아님 | 5-6 에 따라 신고함(**2026-12-03 Console 반영·검토 전송**: 이름 추가, 계정 생성 방법 OAuth 추가) |
| 텔레그램 chat_id·연결 확인 시각·연결 코드 해시 | 연결은 웹 설정(`src/components/settings/telegram-link-section.tsx`), `mobile/src` 에 텔레그램 코드 없음 | **기본(권장): 양식에 넣지 않음.** 보수적으로 가려면 '개인 정보 → 사용자 ID'(이미 수집으로 체크됨) 설명에 "웹에서 선택적으로 연결한 텔레그램 채팅 ID" 를 덧붙이는 방법. 어느 쪽이 맞는지는 Play 가 '앱이 호출하는 백엔드의 모든 수집'을 어디까지 보는지에 달려 있어 **확인 필요**(사용자 결정) |
| 자녀 이름·생년월일, 증여·입금 기록, 관심종목 | 입력은 웹 화면. 앱은 일부 조회만(연금 납입 기록은 2026-12-04부터 앱에서도 입력 — 5-2 참고) | 위 5-2 '재무 정보'·'기타 정보'에 포함해 신고하는 편이 안전 |

### 5-4. 제3자 전송: '공유' vs '서비스 제공자 처리' 판단

Google 안내 원문(2026-12-01 직접 읽음, https://support.google.com/googleplay/android-developer/answer/10787469)의 정의와 예외입니다.

- "Sharing" refers to transferring user data collected from your app to a third party. 서버 간 전송도 포함합니다: "Off-device, such as server to server transfers. For example, if you transfer user data collected from your app from your server to a third-party server."
- 공유로 보지 않는 전송: "Service providers. Transferring user data to a 'service provider' that processes it on behalf of the developer." 정의는 "'Service provider' means an entity that processes user data on behalf of the developer and based on the developer’s instructions." 그리고 ""'Third party' means any organization other than the first party or its service providers."
- FAQ 원문: "A service provider may only process user data on your behalf. For example, an analytics provider that processes user data from your app solely on your behalf, or a cloud provider hosting user data from your app for your use, will typically qualify as “service providers.”" 반대 예: SDK 업체가 여러 고객의 앱 데이터로 광고 프로필을 만들면 서비스 제공자가 아니며 공유로 신고해야 함.

정리하면 호스팅·DB 업체는 개발자를 대신해 개발자 지시에 따라서만 처리할 때 공유가 아닙니다. 이 절의 질문은 세 업체의 약관이 그 조건을 뒷받침하는지입니다.

#### 업체 약관 조사 (2026-12-01, 모두 원문을 HTTP 로 내려받아 텍스트를 읽음. 검색 요약만 본 것은 없음)

| 업체 | 읽은 문서와 날짜 | 원문 | 판단 |
|---|---|---|---|
| Vercel | https://vercel.com/legal/dpa (Last Updated March 17, 2026, Effective March 31, 2026), https://vercel.com/legal/terms (Last Updated October 19, 2026) | DPA: "This Addendum applies to Vercel's Processing of Personal Data as a Processor under the Agreement for Customers who are on Enterprise and Pro plans." 처리 범위: "Vercel will Process Customer Data only in accordance with Customer's documented, lawful instructions on behalf of the controller". 이용약관: "if you are on a Hobby plan or trial Pro plan, you agree that we may use Your Content to train our artificial intelligence (“AI”) and machine learning models, and we may share Your Content with third parties for the purpose of developing and improving their products". Hobby 는 "only use the Services under a Hobby plan for your personal or non-commercial use" | Pro·Enterprise 플랜이면 '개발자 지시에 따라 대신 처리'하는 processor 라는 문장이 있어 서비스 제공자로 볼 근거가 됨. **Hobby 플랜이면 DPA 적용 대상이 아니고 약관에 제3자 공유·모델 학습 허용 문장이 있어 이 근거를 쓸 수 없음.** 운영 중인 Vercel 플랜은 Pro(운영자 확인, 2026-12-01). 약관의 'Your Content' 가 런타임에 들어오는 이용자 데이터까지 포함하는지도 **확인하지 못함** |
| Neon | https://neon.com/dpa 는 https://neon.com/platform-terms#3.4 로 이동. 'Product Specific Schedule (Neon)' (Last Updated: October 14, 2026). 그 안에서 인용하는 DPA 는 Databricks DPA(https://www.databricks.com/sites/default/files/legal/dpa-20230721.pdf, 문서 표기 "Databricks DPA v3 (2023-07-21)") | 약관 별지가 "Section 7 (Audits and Records) of the DPA" 를 고치는 문장으로 DPA 를 전제함. DPA 2.3: "when Databricks processes Customer Personal Data in its capacity as a processor on behalf of the Customer, Databricks will ... process the Customer Personal Data as necessary to perform its obligations under the Agreement, and only in accordance with Customer’s documented instructions" | processor 로서 지시에 따라서만 처리한다는 문장이 있어 서비스 제공자로 볼 근거가 됨. 다만 (1) 읽은 DPA PDF 가 2023-07-21 판이라 현행 판인지, (2) 셀프서비스(무료·종량) 계정에 이 DPA 가 자동 적용되는지, (3) 상위 Databricks Master Cloud Services Agreement(https://www.databricks.com/legal/mcsa)는 읽지 않음 → 모두 **확인하지 못함** |
| Upstash | https://upstash.com/static/trust/dpa.pdf ("Last Update Date: April, 2025") | 4.2: "Upstash shall not Process Customer Personal Data other than: (a) on Customer’s written instructions and as permitted under the Agreement; or (b) as required by applicable laws". Annex 1: "Role: Processor". 단서: DPA 는 Upstash 가 "its own information and systems security purposes" 등으로 처리하는 것에는 적용되지 않고, 비식별·집계한 정보는 제품 개선에 계속 쓸 수 있음(11.2) | 지시에 따라서만 처리하는 processor 문장이 있어 서비스 제공자로 볼 근거가 됨. 이 DPA 가 운영자 계정의 'Agreement' 에 포함되는지(Upstash 이용약관)는 읽지 않아 **확인하지 못함**. 키는 IP+이메일이지만 비식별·집계 예외가 이 키에 해당하는지도 **확인하지 못함** |

| 상대 | 코드에서 실제로 나가는 것 | 모바일 이용자에게 해당? | 판단 | 근거 |
|---|---|---|---|---|
| Vercel (호스팅) | 모든 요청(이메일, 로그인 시 비밀번호 원문 구간, 입력 기록, IP) | 예 | **서비스 제공자 처리로 볼 근거가 있음. 단 Pro·Enterprise 플랜일 때만**(위 조사). 플랜은 Pro(운영자 확인, 2026-12-01) | `vercel.json`, 전체 API |
| Neon (PostgreSQL) | 1절 저장 데이터 전체 | 예 | **서비스 제공자 처리로 볼 근거가 있음**(Databricks DPA 2.3). DPA 의 현행 판·적용 여부는 **확인하지 못함** | `src/lib/db.ts` |
| Upstash (요청 제한 저장소) | IP + 이메일 또는 사용자 ID 문자열 키, 시도 횟수 | 예(설정 시) | **서비스 제공자 처리로 볼 근거가 있음**(DPA 4.2, Annex 1). 계정에 DPA 가 적용되는지는 **확인하지 못함**. 보안 목적, 미설정 시 서버 메모리 | `src/lib/rate-limit.ts` |
| OpenAI | 운영자 전용: 시장 데이터·뉴스 제목·운영자 계정 관심종목 이름, 허용된 채팅의 질문(최대 500자) | **아니오**(일반 이용자 데이터를 보내지 않음) | 해당 없음 | `src/app/api/cron/*`, `src/app/api/telegram-bot/route.ts`, `MAX_QUESTION_LENGTH` in `src/lib/ai-text.ts`. 운영 환경에서 `REPORT_USER_ID` 가 누구인지는 **확인 필요** |
| Telegram | 이용자가 웹에서 연결·요청했을 때 그 채팅으로 계좌 이름·평가금액·원가·손익·수익률, 연결 코드 확인 답장 | **아니오**(웹 전용) | 웹 기준으로는 **사용자가 직접 요청한 전송**. 모바일 양식과 무관 | `src/app/api/portfolio-returns/route.ts`, `src/lib/telegram-link.ts` |
| Google OAuth | 인증 코드 교환, 이메일·식별자 수신 | **다시 판단 필요**(2026-12-03 코드부터 Android 앱에 Google 로그인 있음. 5-6) | 해당 없음 | `src/app/api/auth/google/*` |
| 네이버 금융·Yahoo·Google 뉴스·한국투자증권 | 종목코드·종목명·검색어만(이용자 식별 정보 없음) | **아니오(앱이 직접 부르지 않음)** — 앱은 이 API 를 직접 부르지 않고 `/api/mobile/portfolio-summary` 는 외부 fetch 없이 DB 값을 씀. 단 PR #63 부터 앱의 종목 추가 직후·'시세 새로고침'이 서버의 `POST /api/prices` 를 호출하고, **서버가** 그 종목코드로 네이버 등 외부 시세를 조회함(`mobile/src/api/prices.ts`) | 해당 없음. 웹과 앱의 `/api/prices` 는 종목코드만 보내며 이것이 포트폴리오 정보로 간주되는지 **확인 필요** | `src/app/api/prices/route.ts` |
| jsDelivr(글꼴) | 웹 브라우저 IP | 아니오(웹만) | 해당 없음 | `src/app/layout.tsx` |

**종합 답(권고): 공유 = 아니오. 단 제출 전에 아래 전제를 운영자가 확인한다는 조건부 답입니다.** 코드로 확인되는 것은 "무엇이 어디로 나가는가"까지이고 이용자 데이터를 광고·판매 목적으로 보내는 코드는 없습니다. 위 조사로 세 업체 모두 약관·DPA 에 '고객 지시에 따라 대신 처리하는 processor' 문장이 있다는 것까지는 원문으로 확인했습니다. 남은 것은 운영자 계정에 그 문서가 실제로 적용되는지입니다.

제출 전 운영자가 확인할 전제
1. ~~Vercel 플랜이 Pro 이상인지.~~ **운영자가 Pro 플랜이라고 확인함(2026-12-01, 운영자 보고. 대시보드 화면은 에이전트가 보지 못함).** 따라서 Vercel DPA 의 적용 대상(Enterprise·Pro)에 해당. 참고로 Hobby 였다면  위 DPA 는 적용 대상이 아니고 이용약관에 제3자 공유 허용 문장이 있어 '공유 = 아니오'의 근거가 약해집니다. Pro 로 올리거나, 올리지 않을 거면 '공유'로 신고할지 정해야 합니다(Hobby 는 약관상 개인·비상업 용도로 한정됨).
2. Neon·Upstash 계정에 DPA 가 포함되는지(각 대시보드의 법적 문서·DPA 동의 화면 또는 고객지원 확인).
3. 하나라도 충족되지 않으면 이메일·사용자 ID·재무 정보·(IP)의 '공유' 칸을 '예'로 바꾸고 방침 3항을 함께 고쳐야 합니다.

### 5-4a. 필수/선택 판정 (질문 2)

Google 안내 원문(2026-12-01 직접 읽음, 같은 10787469 문서)의 정의입니다.

- "'Optional' includes the ability to opt into or opt out of data collection. For example, you can declare a data type as 'optional' where a user has control over its collection and can use the app without providing it; or where a user chooses whether to manually provide that data type. If your app’s primary functionality requires the data type, you should declare that data as 'required.'"
- "You can declare that your app collects certain data optionally only if all users – regardless of device or region – can either optionally provide information, opt-out, or opt-in to have the data collected."
- FAQ: "If any version of your app requires the collection of certain data, you must declare its collection as required for the Data safety section. You should not describe collection as optional if it is required for any of your app’s users."
- Console 선택지 문구(같은 문서의 CSV 안내 표): "Users can choose whether this data is collected" / "Data collection is required (users can't turn off this data collection)".

재무 입력(보유·매수·배당 기록)에는 두 문장이 모두 걸립니다. 가입에 필요 없고 이용자가 직접 넣는 것이라 "a user chooses whether to manually provide that data type" 에 해당합니다. 그런데 이 앱의 핵심 용도가 입력한 기록의 계산·표시여서 "If your app’s primary functionality requires the data type, you should declare that data as 'required.'" 에도 해당하고, 기록이 비어 있으면 홈·자산·배당 탭에 보여 줄 것이 없습니다. 두 문장이 충돌할 때 Google 은 후자를 '해야 한다(should)'로 적었으므로 **권고: 기타 재무 정보(와 구매 내역)는 '필수'로 답합니다.** Google 이 이 앱 같은 경우를 예시한 문장은 없고 위 정의를 적용한 해석이며, 기존 초안의 '선택' 판정을 이번에 바꾼 것입니다. '선택'으로 답했는데 필수로 판단되면 부정확한 신고가 되고, '필수'로 답한 것이 과했다 해도 과소 신고는 아니어서 이 방향을 권고합니다. (이 문서에 옮긴 원문의 안쪽 큰따옴표는 작은따옴표로 바꿨습니다.)

| 유형 | 판정 | 근거(코드) |
|---|---|---|
| 이메일 | **필수** | 가입에 필요(`signupWithPassword` 가 이메일 정규화 실패 시 400, `src/lib/auth-account.ts:45`) |
| 사용자 ID | **필수** | 가입 시 서버가 자동 생성(`INSERT INTO users … RETURNING id`, `auth-account.ts:70`) |
| 재무 정보(기타 재무 정보, 구매 내역: 보유·매수·배당·연금 입력, 총급여 구간) | **필수(권고)** | 가입은 이메일·비밀번호만 받고 종목은 만들지 않음(빈 계정, `src/lib/auth-account.ts` `signupWithPassword`). 입력은 이용자가 고르지만 앱의 핵심 용도가 이 입력의 계산·표시. 양식은 유형별로 한 번만 묻고, 총급여 구간처럼 개별로는 선택인 값도 같은 '기타 재무 정보' 유형이라 필수 답에 포함됨 |
| 출생연도·배우자 출생연도(개인 정보 → 기타 정보) | 선택 | 웹에서 이용자가 입력, 가입 불필요, 입력하지 않아도 홈·자산·배당 탭을 쓸 수 있음. 연금 탭의 은퇴 계산이 앱의 핵심 용도인지는 운영자 판단이라 **확인하지 못함**. 핵심이라고 보면 필수 |
| IP(레이트리밋) | 필수 | 이용자가 끌 수 없는 자동 수집. 근거: `src/lib/rate-limit.ts` |

### 비밀번호·IP 조사 (2026-12-01)

출처: https://support.google.com/googleplay/android-developer/answer/10787469 (원문 직접 열람).

비밀번호
- 이 문서의 데이터 유형 표(위치, 개인 정보, 재무 정보 등)에 비밀번호·자격 증명 유형은 없습니다(원문에서 "password" 를 검색해 유형 설명에 나오는 곳이 없음). 가장 가까운 문장은 목적 설명 'Account management' 의 "to enable users to create accounts or add information to an account the developer provides for use across its services, log in to your app, or verify their credentials" 입니다.
- 수집 정의: "'Collect' means transmitting data from your app off a user’s device." 비밀번호 원문은 가입·로그인 때 기기 밖(서버)으로 나가므로 수집에 해당합니다. 한편 "Processing data 'ephemerally' means accessing and using it while the data is only stored in memory and retained for no longer than necessary to service the specific request in real-time." 서버는 원문을 요청 처리 중에만 메모리에 두고 bcrypt 해시(`users.password_hash`)만 저장합니다. 원문은 ephemeral 정의에 맞아 보이고, 저장되는 해시는 비밀번호에서 만든 파생값입니다.
- **권고: 비밀번호를 위한 별도 유형은 고르지 않습니다.** 맞는 유형이 양식에 없고, 'User IDs'("Identifiers that relate to an identifiable person. For example, an account ID, account number, or account name.")는 비밀번호를 설명하지 않습니다. 이메일·사용자 ID 의 목적에 '계정 관리'를 골라 로그인 인증 사용을 드러냅니다. 원문에 직접 답이 없어 유형 목록과 정의를 적용한 해석입니다. Play Console 입력 화면에 비밀번호 항목이 있는지는 화면을 열지 못해 **확인하지 못함**.

IP 주소
- 위치 유형: "Note: Approximate location that is inferred, such as via IP address or Access Point Name, must be disclosed here." 그리고 FAQ "As with other data types, you should disclose your collection, use and sharing of IP addresses based on their particular usage and practices. For example, where developers use IP addresses as a means to determine location, then that data type should be declared." 이 앱은 IP 로 위치를 추정하지 않고 로그인 횟수 제한 키로만 쓰므로 **위치 유형은 신고하지 않습니다.**
- 그 밖의 유형: IP 주소를 직접 다루는 유형은 없습니다. 다만 "Pseudonymous data: User data collected pseudonymously must be disclosed. For example, data that can reasonably be re-associated with a user must be disclosed." 라는 문장이 있고, 이 앱의 키는 `mobile-login:{ip}:{email}` 로 IP 와 이메일을 묶어 Upstash 에 10분 윈도우 동안 저장합니다(설정 시). 'Device or other IDs' 는 "Identifiers that relate to an individual device, browser or app." 입니다. 목적에는 "Fraud prevention, security, and compliance"(예시: "monitoring failed login attempts to identify possible fraudulent activity")가 맞습니다.
- **권고: 'Device or other IDs'(기기 또는 기타 ID)를 수집으로 신고하고 목적은 보안·사기 방지, 필수, 공유 아님으로 답합니다.** 근거는 위 가명 데이터 문장과 목적 예시이며 Google 이 IP 를 이 유형으로 안내한 문장은 없습니다. 신고하지 않아도 되는지는 원문에서 판단할 수 없어 **확인하지 못함**. 신고하면 스토어 상세에 항목이 하나 더 보일 뿐이라 이 방향을 권고합니다. 운영 환경에서 Upstash 가 설정돼 있는지(미설정이면 서버 메모리 키)도 **확인하지 못함**. 방침 3항에는 이미 적혀 있습니다.

### 5-5. 제출 전 남은 확인

- [x] 비밀번호·IP 신고 범주: 권고대로 입력함(비밀번호는 별도 유형 없음, IP 는 기기 또는 기타 ID, 2026-12-01)
- [ ] 서비스 제공자 전제: Vercel 은 Pro 로 확인됨(2026-12-01). **남은 일: Neon·Upstash 계정에 DPA 가 포함되는지 확인(5-4)** — 양식은 이미 '공유 없음'으로 제출됐으므로, 충족하지 못하면 양식을 고쳐 다시 제출해야 함
- [x] 재무 정보 필수/선택: '필수'로 입력함(5-4a, 2026-12-01)
- [ ] 저장 시 암호화(Neon/Vercel)는 업체 문서로 확인(3절). 양식의 "전송 중 암호화"에는 영향 없음
- [ ] (결정 대기) 공개 문의 이메일 결정 후 이 절과 `NEXT_PUBLIC_SUPPORT_EMAIL` 정리(모바일 Google 로그인은 2026-12-03 코드에서 Android 에 도입됨 → 5-6)

### 5-6. 모바일 Google 로그인을 도입하면 바뀌는 것

2026-12-01 Console 입력은 도입하지 않는 기준이었습니다. **2026-12-03 코드에서 Android 앱에 도입했으므로**(versionCode 8) 아래 예상 항목 중 Console 에 실제로 반영한 것은 다음과 같습니다(2026-12-03, 에이전트 보고·스크린샷 확인, 오후 5:37 검토 전송, 오후 6:24 통과·게시).
- 반영함: 계정 생성 방법에 'OAuth' 추가(화면 선택지: 사용자 이름 및 비밀번호 / 사용자 이름 및 기타 인증 / 사용자 이름, 비밀번호, 기타 인증 / OAuth / 기타 / 계정 만들기 허용 안 함). '개인 정보 > 이름' 추가: 수집됨, 공유 안 함, 임시 처리 아님, 선택(사용자가 수집 여부 선택 가능), 목적 앱 기능·계정 관리.
- 바꾸지 않음: 이메일·사용자 ID 항목(출처를 적는 칸이 양식에 없음), 공유 여부. Google 은 이용자가 고른 로그인 수단이고 서버는 Google 에서 이메일·식별자·이름을 **받기만** 하며 이용자 데이터를 Google 로 보내지 않으므로(인증 코드 교환만) '공유 = 아니오'를 유지함(운영자 최종 판단 대상).

아래는 도입 전에 정리한 예상 목록입니다.
- 계정 생성 방법에 'OAuth' 등 타사 계정 로그인을 추가로 선택.
- 이름: 수집 예, 공유 아니오, 선택, 목적 계정 관리(Google 이름이 표시 이름으로 저장됨, 웹 콜백 `src/app/api/auth/google/callback/route.ts` 기준).
- 이메일·사용자 ID 에 Google 계정 출처 반영, 5-3 의 Google 행을 5-2 로 옮김.
- 5-4 에 Google 을 사용자가 고른 로그인 수단(인증 제공자)으로 추가하고 공유 여부를 다시 판단.
- 삭제 화면: 비밀번호 없는 계정은 이미 가입 이메일로 확인함(`delete-account.tsx`, 정리됨). `review-notes.md` 4절 마지막 줄, `checklist.md` B절 4.8 항목은 2026-12-03 에 Android 전용 도입 사실로 고침.

## 6. App Store '앱 개인정보(영양 성분표)' 답변 초안

Apple 정의: 데이터를 기기 밖으로 보내 개발자·파트너가 실시간 처리에 필요한 시간보다 오래 접근할 수 있으면 "수집"(출처: app-privacy-details 페이지, 확인일 2026-11-27). 모든 항목이 **사용자와 연결됨(Linked to You)** 입니다(계정에 저장).

| 데이터 유형 | 수집 | 사용자 연결 | 추적 | 목적 |
|---|---|---|---|---|
| 연락처 정보 → 이메일 주소 | 예 | 예 | 아니오 | 앱 기능, 계정 관리 |
| 식별자 → 사용자 ID | 예 | 예 | 아니오 | 앱 기능 |
| 금융 정보 → 기타 금융 정보 | 예 | 예 | 아니오 | 앱 기능 |
| 사용자 콘텐츠 → 기타 사용자 콘텐츠(배당 메모 등) | 예 | 예 | 아니오 | 앱 기능 |
| 위치, 연락처, 사진, 검색 기록, 사용 데이터, 진단 | 아니오 | – | – | – |

- 위 분류명은 Apple 카테고리명(연락처 정보, 건강, **금융 정보**, 위치, 식별자 등)과 일치하는지 양식에서 재확인 **확인 필요**.
- 개인정보 처리방침 URL 필수(출처: https://developer.apple.com/help/app-store-connect/reference/app-information).
- 이용자 IP는 레이트리밋 키로 일시 저장됨 → Apple 기준에서 별도 "식별자"로 신고할지 **확인 필요**.

## 7. 방침과 코드의 대조 (2026-11-27 main 기준으로 갱신)

`src/app/privacy/page.tsx`가 코드 기준으로 개정되어(커밋 377d383) 이전 초안의 불일치 대부분이 해소됐습니다. 현재 방침 본문과 이 문서를 다시 대조한 결과:

**배우자 총급여 구간 (PR #50, 2026-11-27 — 결정됨: 추가)**
- 무엇: `profiles.spouse_salary_bracket`(`low`/`high`, 선택). 웹 연금 설계 화면에서 이용자가 배우자의 총급여 구간을 골라 저장하면 배우자 몫 세액공제율 계산에 쓰입니다(`src/lib/pension-summary.ts`). 입력하지 않으면 서버가 낮은 공제율 쪽으로 가정합니다.
- 분류: 데이터 보안 양식의 재무 정보 → 기타 재무 정보, **선택**(가입·앱 사용에 필요하지 않음), 앱 기능 용도. 앱은 값을 받아 표시만 하고 서버로 보내지 않으므로 앱이 새로 '수집'하는 것은 없고, 서버가 저장·처리하는 데이터는 늘었습니다.
- **제3자 정보**: 배우자 본인이 아니라 이용자가 대신 입력하는 배우자의 소득 관련 정보입니다. 배우자 출생연도·자녀 정보와 같은 성격이며, 배우자의 동의를 어떻게 볼지는 법적 판단이 필요한 부분이라 이 문서는 **확인 필요**로 남깁니다(코드로 확인할 수 없음).
- 방침 페이지(`src/app/privacy/page.tsx` 1항)는 PR #50 에서 '총급여 구간' → '총급여 구간(본인·배우자)'로 바뀜. 시행일은 2026년 11월 27일로 갱신함(`checklist.md` D절).
- 삭제: 계정 삭제 시 `profiles` 행과 함께 지워짐(컬럼은 `profiles` 안) — 삭제 경로 코드는 이 PR 에서 다시 확인하지 않음(**미확인**).

**해소됨 (방침에 반영 확인)**
- OpenAI: 운영자 전용 기능, 허용된 텔레그램 채팅의 질문 문장·운영자 계정 관심종목 이름·시세·공개 뉴스 제목이 전달되고 일반 이용자 계정 데이터는 보내지 않는다고 명시(3항).
- 네이버 금융·Yahoo·Google 뉴스 RSS·한국투자증권 API 호출과 종목 코드·종목명·검색어만 전송한다는 점, jsDelivr 글꼴 요청 시 IP 전달(3항).
- 자녀 이름·생년월일, 출생연도·총급여 구간(본인·배우자 — 방침 1항 '총급여 구간(본인·배우자)'은 PR #50 에서 반영, 아래 '배우자 총급여 구간' 항 참고), 연금 수령 정보, 계좌별 일별 평가금액 기록(1항). 자녀 정보는 보호자가 직접 입력한다는 안내(1·6항).
- 가입·로그인·비밀번호 변경·계정 삭제 시도 제한용 IP 처리(1·3항), 텔레그램 chat_id(1항).

**남은 확인 사항**
1. (해결됨) 방침 시행일을 본문 개정일에 맞춰 2026년 11월 27일로 갱신했습니다.
2. 방침 4항은 업체 로그·백업이 각 업체 정책을 따른다고만 적습니다. Vercel 요청 로그 보존 기간, Neon 백업 복구 기간은 코드로 알 수 없음 → **확인 필요**.
3. 모바일 가입 화면은 "가입하면 개인정보처리방침에 동의한 것으로 봅니다" 문구와 링크만 있고 체크박스가 없습니다(`mobile/src/app/signup.tsx`). 동의 방식이 충분한지는 법률 검토 영역 — **확인 필요**.
4. 방침 2항의 "특정 금융상품의 매수·매도 권유… 기능을 제공하지 않습니다"와 AI 프롬프트의 금지 지시는 `src/test/wording.test.ts`에서 부정문으로만 허용됩니다.
5. 방침은 텔레그램 봇의 접근 통제(웹훅 시크릿·허용 chat_id)를 따로 설명하지 않습니다. 정책 내용이므로 이 문서에서 새로 지어내지 않고 검토 항목으로만 남깁니다.
6. 방침 본문은 PR #41(`a0f0151`)에서 이미 연결 코드 방식으로 고쳐졌습니다(1항 '텔레그램 리포트', 3항 Telegram). 시행일 갱신 여부 판단은 `checklist.md` D절에 있습니다.
7. 예전에 직접 입력해 확인되지 않은 chat_id는 DB에 남아 있을 수 있습니다(리포트는 보내지 않음, `needsRelink`). 다시 연결하거나 연결을 해제하거나 계정을 삭제할 때까지 남는다는 점이 방침에 적혀 있지 않습니다 → `checklist.md` D절.
