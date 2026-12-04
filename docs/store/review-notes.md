# 심사자용 메모 초안 (Play 앱 액세스 / App Store 심사 메모)

> 비밀번호·실제 이메일은 이 저장소에 쓰지 않습니다. 제출 시 Play Console '앱 액세스', App Store Connect '심사 정보 → 로그인 정보' 입력란에만 직접 넣으세요.
> 문의 이메일: `NEXT_PUBLIC_SUPPORT_EMAIL` (공개 문의 이메일은 아직 미정이라 결정 대기)
>
> **Console 입력 현황(2026-12-01 Console 입력 기준, 에이전트 보고)**: 앱 액세스·금융 기능 선언·타겟층은 Play Console 에 입력·제출됨(전체 목록·경과는 `checklist.md` 0절). **금융 기능 선언은 한 번 바뀌었습니다**: 처음 3-3 의 2번 권고대로 '주식 거래 및 포트폴리오 관리'를 냈다가 같은 날 Google 이 'Play Console Requirements' 정책 위반("Some types of apps can only be distributed by organizations")으로 거부했고, **현재 선언은 '앱에서 금융 기능을 제공하지 않음'**입니다. 이 선언으로 재전송하자 거부 없이 게시됐습니다. 근거와 한계는 3-3 의 2번.
> - 앱 액세스: '전체 또는 일부 기능 제한됨', 심사용 계정 심사 전용 별칭 주소(운영자 Gmail 의 +review 별칭, 실제 값은 Play Console 앱 액세스에만 기재), 영어 안내문 465자(입력란 500자 제한), '모든 기능에 대한 전체 액세스' 확인 체크. 실제 입력한 안내문 전문과 비밀번호는 이 저장소에 없음(2절은 초안이며 Console 입력본과 글자가 같지 않음).
> - 금융 기능 선언: 현재 '앱에서 금융 기능을 제공하지 않음'(2단계 문서 화면은 추가 문서 불필요 안내, 확인 체크 없음). 이전 선택 '주식 거래 및 포트폴리오 관리'는 거부로 이어져 철회됨(3-3 의 2번).
> - 개발자 계정은 개인 계정으로 진행했고 3-3 의 3번 권고(Play 지원에 먼저 문의)는 **사람 상담으로는 하지 않음**(AI 어시스턴트 답만 받음, 3-3 의 2번). Google 이 이후 추가 요구를 할지는 모름 → 권고로 남김.

## 1. 데모 계정 준비 절차

요건(공식 페이지, 확인일 2026-11-27):
- Apple 2.1(a): "include demo account info (and turn on your back-end service!)". 원문 확인. 출처 https://developer.apple.com/app-store/review/guidelines/
- Google: 로그인 정보는 항상 유효하고 재사용 가능해야 하며, 2단계 인증·일회용 코드를 우회해야 하고, 영어로 제공. 비밀번호가 만료되면 심사가 불가할 수 있음. 출처 https://support.google.com/googleplay/android-developer/answer/15748846

절차 (계정을 만드는 방법만 적음):
1. 배포 서버가 살아 있고 `DATABASE_URL`, `JWT_SECRET`이 설정돼 있는지 확인합니다.
2. 모바일 앱(또는 웹 `/signup`)의 회원가입 화면에서 **심사 전용 이메일**로 가입합니다. 이메일 인증 단계는 코드에 없습니다(`src/lib/auth-account.ts`). 비밀번호는 6자 이상 72바이트 이하이며 별도 만료가 없습니다.
3. 새 계정은 **종목 없이 빈 상태로 시작**합니다(가입 시 예시 종목을 만들지 않음 — `src/lib/auth-account.ts`, 2026-11-27 변경). 홈·자산 탭은 "아직 종목이 없습니다"와 '종목 추가' 버튼을 보입니다. 앱 자산 탭의 '종목 추가'에서 가상의 종목명과 종목코드(숫자·영문 12자 이하)를 넣어 종목을 만들고(`mobile/src/app/add-holding.tsx`, 0주로 추가), 이어서 매수 기록·배당 기록을 입력합니다. 앱의 종목 추가는 시세를 조회하지 않으므로 현재가는 첫 매수 기록의 단가로 채워집니다(`src/app/api/purchases/route.ts`). 웹 대시보드에서도 종목을 추가할 수 있습니다. 매수·배당 기록은 모바일 앱에서도 입력할 수 있고, 잘못 넣은 기록은 매수 기록 화면의 최근 기록에서 한 건씩 '삭제'할 수 있습니다(확인 창이 뜨며, 삭제하면 보유 수량·원가가 되돌아갑니다. 같은 종목 매도 기록이 이후에 있는 등 되돌릴 수 없는 기록은 서버가 거절하고 안내를 표시합니다 — `src/app/api/purchases/[id]/route.ts`). 다만 **은퇴 목표·연금 소득원·연금 납입 기록은 웹 대시보드에서만 입력**하므로 연금 탭까지 채우려면 같은 계정으로 웹에도 로그인해야 합니다.
4. 앱에서 로그인해 홈·자산·배당·연금 탭에 값이 보이는지 직접 확인합니다.
5. 입력한 값은 **가상 데이터**여야 하며 실제 본인 자산을 쓰지 않습니다.
6. 앱에서 비밀번호를 바꾸면 다른 기기의 기존 로그인은 풀립니다(`session_version` 증가, `src/app/api/auth/password/route.ts`). 심사 중에는 이 계정의 비밀번호를 바꾸거나 계정을 삭제하지 않습니다. 심사 계정으로 계정 삭제를 시연하게 하려면 삭제용 계정을 **하나 더** 만듭니다.
7. 로그인 시도 제한: 10분에 10회(`src/lib/rate-limit.ts`, 모바일 로그인은 IP+이메일 기준). 비밀번호 변경·계정 삭제 시도에도 같은 제한이 있습니다. 심사자가 오타로 막히지 않도록 안내하세요.

## 2. 로그인 방법 (심사자에게 전달할 문구)

```
앱 실행 → 로그인 화면에서 아래 계정으로 로그인합니다.
이메일: (Console 입력란에 기재)
비밀번호: (Console 입력란에 기재)
심사용 계정은 이메일/비밀번호로 로그인합니다. Android 앱에는 'Google로 로그인' 버튼도 있지만 심사에는 필요하지 않습니다. iOS 앱에는 외부 로그인이 없습니다. 2단계 인증은 없습니다.
홈·자산·배당·연금 탭에서 요약을 보고, 자산 탭의 '종목 추가'로 종목(종목명·종목코드)을 만들고, 자산·배당 탭의 버튼으로 매수·배당 수령 기록을 입력할 수 있습니다(이미 한 거래를 적는 것이며 주문은 실행되지 않습니다).
연금 탭에서 은퇴 목표·연금 소득원·계좌 세제 유형·연간 납입액을 입력할 수 있습니다(2026-12-04부터). 보유 종목 편집 등 일부 기능은 웹 서비스(주소: https://family-pension-plan.vercel.app)에서 합니다.
비밀번호 변경·계정 삭제: 설정 탭.
```

iOS 앱에는 외부 로그인이 없으므로 App Store 4.8(Sign in with Apple 동등 옵션)은 적용 대상이 아닐 가능성이 높습니다. 4.8 원문 중 일부(예외 목록)는 요약 기준이라 **미확인(원문 재확인 필요)**. 웹에는 Google 로그인이 있고, 모바일 앱은 **Android 에만** Google 로그인을 넣었습니다(2026-12-03, `feat/mobile-google-login-app`, Android versionCode 8 부터). iOS 에 넣지 않은 이유는 4.8 검토를 피하기 위한 운영 결정이며, 넣으면 4.8 판단을 다시 해야 합니다. 위 '앱 액세스' 영어 안내문(Console 입력본)에 Google 버튼 언급을 넣을지는 아직 정하지 않았습니다.

> 2026-12-01 메모: 심사용 계정 심사 전용 별칭 주소(운영자 Gmail 의 +review 별칭, 실제 값은 Play Console 앱 액세스에만 기재) 을 만들었고 가상 종목 3개·매수 6건·배당 7건이 들어 있습니다(비밀번호는 이 문서에 쓰지 않음). Play Console '앱 액세스' 안내문 입력란은 **500자 제한**이라 위 문안을 그대로 넣으면 넘쳐서, **영어 465자로 줄여 입력함**(2026-12-01, 에이전트 보고). 위 문안은 한글 초안이라 Console 입력본과 다릅니다.

## 3. 금융 기능 신고 답변 초안

### 3-1. 답변 문안 (영문/한글 병기 권장)

> 가족연금계획은 이용자가 **직접 입력한** 보유 종목·매수·배당·연금 정보를 기록하고 계산해 보여 주는 개인용 도구입니다. 증권사·은행 계좌와 연결하지 않으며, 매매 중개, 투자 자문·권유, 자금 예치·송금·대출·결제 기능이 없습니다.
> This app is a personal record-keeping and calculation tool for holdings the user types in. It does not connect to brokerage or bank accounts and offers no trading, brokerage, investment advice, deposits, transfers, loans or payments.

### 3-2. 코드 근거

| 주장 | 근거 |
|---|---|
| 계좌 연동·자동 조회 없음 | 모바일 의존성에 금융 SDK 없음(`mobile/package.json`). 스키마에 계좌번호·증권사 인증 컬럼 없음(`neon-schema.sql`). 연동 제외는 계획서에도 명시(`docs/mobile-app-playstore-plan.md` 5.2) |
| 매매 기능 없음 | 앱 API 호출은 `/api/mobile/auth/*`, `/api/mobile/portfolio-summary`, `/api/accounts`, `/api/pension/*`(조회), `/api/purchases`·`/api/dividends`(기록 입력·조회, 매수·배당 개별 삭제 `DELETE /api/purchases/{id}`·`DELETE /api/dividends`), `/api/auth/password`, `DELETE /api/me`(`mobile/src/api/*`). 주문·체결 API 없음(`/api/trades`는 웹의 기록용 매수·매도 입력이며 외부 주문을 내지 않는지는 이번에 코드 전체를 읽어 확인하지 않음 → **확인 필요**) |
| 결제·예치·송금 없음 | `src/app/api` 전체에 결제 라우트 없음(라우트 목록 확인). IAP·결제 SDK 없음 |
| 수익 계산은 입력값 기반 | `src/lib/portfolio.ts`(평가·손익 계산), 모바일은 서버 응답 표시만(`mobile/src/components`) |
| 시세는 공개 API 조회 | 네이버·Yahoo 등(`data-safety.md` 2-3). 한국투자증권 API 키는 운영자 시세 조회용(`src/lib/kis.ts`)이며 이용자 계좌가 아님 |
| 매수·매도 추천 문구 | 사용자 문구에는 금지 표현(`추천`·`매수하세요` 등)이 없도록 테스트가 막음(`src/test/wording.test.ts`). 예외는 부정문 2문장뿐: 방침 "매수·매도 권유, 투자 자문, 중개, 수익 보장 기능을 제공하지 않습니다"(`src/app/privacy/page.tsx` 2항), AI 프롬프트의 금지 지시(`src/lib/ai-text.ts`) |

### 3-3. 신고 시 위험 항목 (이용자가 결정해야 함)

1. **웹·운영자 전용 기능의 문구.** 아래는 이전 조사 때의 우려였고, 현재 main 코드는 다음과 같이 바뀌었습니다(2026-11-27 재확인).
   - `src/app/api/telegram-bot/route.ts`: `TELEGRAM_WEBHOOK_SECRET`이 없으면 503, 헤더가 다르면 401(연결 코드 메시지 포함). 질문 답변은 허용 chat_id(`TELEGRAM_ALLOWED_CHAT_IDS`+`TELEGRAM_CHAT_ID`)에 없으면 응답·OpenAI 호출 없이 무시(fail closed, `src/lib/telegram-bot-auth.ts`)하고 이 경로는 DB를 조회하지 않음. 예외로 연결 코드 메시지(`/start <코드>`)만 허용 목록과 무관하게 받으며, 이 경로는 chat_id별 레이트리밋·코드 확인·고정 문구 답장만 하고 OpenAI를 호출하지 않음.
   - 이용자 텔레그램 리포트(PR #41): 웹 설정 > 텔레그램 연결에서 일회용 연결 코드(10자리·10분·1회용, DB에는 해시만)를 발급받아 봇에 보내 그 채팅의 chat_id 소유를 확인한 계좌로만 리포트가 나갑니다(`src/lib/telegram-link.ts`, `src/app/api/portfolio-returns/route.ts`). 이용자가 chat_id를 직접 입력·저장하는 경로는 없습니다. 연결 해제는 웹 설정에서 합니다. 모바일 앱에는 텔레그램 기능이 없습니다. 크론은 `Authorization: Bearer <CRON_SECRET>` 헤더만 받습니다(`src/lib/cron-auth.ts`). 프롬프트는 "정보 정리 도구"이며 전문가 사칭·매매 권유·단정 전망 금지, 답변 끝에 고지 문구 `ℹ️ AI가 공개 정보를 정리한 것으로, 투자 권유가 아닌 정보 정리입니다.`(`src/lib/ai-text.ts`).
   - 이용자용 연결 안내 페이지 `https://family-pension-plan.vercel.app/guide/telegram`(로그인 없이 열림): 연결·해제 방법, 받는 것/받지 않는 것(정기 리포트와 봇 대화 답변은 운영자 전용), 저장 정보를 적었습니다. 모바일 앱에는 이 기능이 없습니다.
   - `cron/market-close`·`sentiment`·`dividend-news`: 같은 공통 프롬프트와 고지 문구 사용(코드상 `withAiDisclaimer` 호출 확인, 이번 작업에서 이 파일들은 수정하지 않음).
   - 웹 '매수 계획'은 화면 이름이 '적립 배분 계산'으로 바뀜(`src/lib/dashboard-navigation.tsx`, `buy-client.tsx`). 계산 결과 문구 전체를 이번에 모두 읽지는 않음 → **확인 필요**(금지 표현 테스트는 통과).
   - 웹 '시장 현황'(2026-11-27 범위 축소): 주요 지수와 '내 보유 종목 시세'만 보여 줍니다. 거래량 순위(TOP 10) 목록과 그 API(`/api/market/volume`)를 없앴습니다. 'ETF 관련 뉴스'는 외부 언론 기사 링크이며 화면에 "이 서비스의 의견이나 투자 권유가 아닙니다"라고 적었습니다(`src/app/dashboard/market/market-client.tsx`).
   - 웹 'ETF 비교': 상단에 "공개 시세를 나란히 놓고 보는 참고 정보이며 투자 권유가 아닙니다. 주문은 실행되지 않습니다." 고지, 기본 정렬은 이름순, 거래량·거래대금은 유동성을 비교하는 항목·정렬 기준(순위 목록 아님). 각 ETF 의 '내 종목에 추가' 버튼은 지금 선택한 계좌의 종목 목록에 **0주·목표 비중 0%로 종목을 등록**할 뿐이며(`POST /api/holdings`), 완료 문구가 "주문은 실행되지 않습니다. 실제로 매수한 뒤 매수 기록에 남기면 보유 수량이 반영됩니다."라고 알립니다(`src/app/dashboard/compare/compare-client.tsx`).
   남은 확인: 운영 환경의 `TELEGRAM_WEBHOOK_SECRET`·허용 목록 설정값, 웹훅이 시크릿과 함께 다시 등록됐는지는 코드로 알 수 없음 → **미확인**. 연결 코드로 이용자 계좌를 연결하는 기능이 실제로 동작하려면 시크릿 설정과 웹훅 재등록이 필요합니다(`checklist.md` C절). 모바일 앱에는 이 기능들이 없지만 같은 서비스에 있으므로 신고 답변과 모순되지 않는지 제출 전 한 번 더 판단하세요.
2. **Google 금융 기능 선언** (2026-12-01, 아래 세 페이지의 영문 원문을 HTTP 로 내려받아 직접 읽음. 검색 요약만 본 것은 이 항목에 없음)
   - 선택지(https://support.google.com/googleplay/android-developer/answer/13849271): Trading and funds 아래 "Stock trading and portfolio management", Support services 아래 "Financial advice" 등과, 금융 기능이 없으면 "My app doesn’t provide any financial features". 그리고 "Even developers with apps that do not offer any financial features must complete this form and certify that no financial features are offered through the app." 이 페이지는 'portfolio management' 가 무엇인지, 이용자가 직접 입력한 기록을 계산만 하는 앱이 해당하는지를 정의하지 않습니다. 검색에서도 Google 의 별도 정의를 찾지 못했습니다.
   - 정책(https://support.google.com/googleplay/android-developer/answer/9876821): "For the purposes of this policy, we consider financial products and services to be those related to the management or investment of money and cryptocurrencies, including personalized advice." 그리고 "Any app that contains any financial features must complete the Financial features declaration form within Play Console."
   - **현재 선언: "My app doesn’t provide any financial features"(앱에서 금융 기능을 제공하지 않음)** — 2026-12-01 운영자 결정. 아래는 왜 이렇게 됐는지의 이력이므로 선언을 바꾸기 전에 읽으세요.
   - **이력(이전 권고는 거부로 이어졌음)**: 이 문서의 이전 권고는 "Stock trading and portfolio management" 선택이었습니다. 이유는 입력된 기록으로 평가금액·손익을 계산하는 것이 일상적 뜻의 포트폴리오 관리이고, '기록 전용은 제외'라는 문장이 읽은 페이지에 없어 "없음" 선택은 허위 신고가 될 수 있다는 것이었습니다. 이 권고대로 입력하자 같은 날 Google 이 변경사항 13개를 "Some types of apps can only be distributed by organizations … You have selected an app category or declared your app offers certain features that require you to submit your app using an organization account" 로 거부했습니다(`checklist.md` 0절).
   - **근거(AI 어시스턴트, 사람 아님)**: 거부 상세의 정책 전문가팀 문의 양식에 앱 설명과 질문을 내자 Play Console 의 AI 어시스턴트가 답했습니다(원문 인용, 에이전트 보고): "금융 기능 선언에서 주식 거래 및 포트폴리오 관리를 선택한 항목이 이번 거부의 직접적인 원인입니다." 직접 입력한 값으로 계산·통계를 보여 주는 개인 기록·계산 도구라면 "해당 기능 선언은 앱의 실제 동작과 일치하지 않습니다." / "금융 기능 선언에서 앱에서 금융 기능을 제공하지 않음을 선택하는 것이 올바릅니다." / "앱 카테고리를 '금융'으로 설정한 것 자체가 조직 계정을 강제하지는 않습니다." / 고치면 "개인 계정으로도 배포할 수 있습니다." 화면에 "실수를 할 수 있으니 출력을 다시 한번 확인하세요" 주의 문구가 있었습니다. 전문은 메인 체크아웃 `mobile/store-assets/2026-12-01/support/ai-recommendation.png`·`.txt`(gitignore, 저장소에 없음).
   - **결과**: 선언만 '금융 기능 없음'으로 바꾸고(카테고리 '금융'·스토어 설명 유지) 오후 3:07 에 재전송하자 거부 없이 게시됐고 정책 상태는 '발견된 문제 없음'입니다.
   - **한계(단정하지 않음)**: ① 통과 원인이 선언 변경이라는 것은 정황이며 화면에 원인 문구는 없습니다. ② 근거는 AI 어시스턴트의 답이고 사람 상담 티켓은 만들지 않아 **사람이 확인한 답은 없습니다**. ③ 이 문서의 위 3-3 1번처럼 앱에 계산 기능이 있다는 사실은 그대로이므로, "없음" 선언이 Google 의 다른 해석이나 이후 재심사에서 문제될지는 모릅니다. ④ 이전 권고가 말한 "없음 선택은 허위 신고 위험"은 AI 답변이 반대로 판단했으나 Google 의 공식 정의 문장은 여전히 읽은 페이지에 없습니다. 확인하려면 사람 상담을 요청하세요(선택, `checklist.md` 0절 남은 일).
   - 신고문에는 3-1 의 문안(계좌 연동·매매·자문·결제·예치 없음, 이용자 입력값 계산)을 그대로 쓰면 어떤 기능을 하고 안 하는지가 함께 전달됩니다.
3. **Play 개발자 계정 유형** (https://support.google.com/googleplay/android-developer/answer/10788890, 2026-12-01 원문 직접 읽음): "When creating your Play Console account, developers providing the following services must register as an Organization: 1.1. Financial products and services, including but not limited to banking, loans, stock trading, investment funds, cryptocurrency software wallets, and cryptocurrency exchanges." 핵심 고려사항에는 "Register as an organization if developing for financial, health, VPN, or government services." 이 있습니다.
   - (2026-12-01 이후 메모: 이 거부는 실제로 'Some types of apps can only be distributed by organizations' 였고 선언을 바꾸자 풀렸습니다. 아래는 거부 전 판단이며, 2번의 이력 참고.) 이 두 문장이 "Stock trading and portfolio management" 선언과 연결된다고 적은 곳은 읽은 페이지에 없습니다. 본문은 은행·대출·주식 거래·투자 펀드 같은 금융 상품·서비스를 '제공하는' 개발자에게 조직 계정을 요구합니다. 이 앱은 매매·중개·자문·예치를 하지 않는 기록 계산 도구이므로 개인 계정이 문언상 막혀 있다고 읽기는 어렵습니다. 다만 Google 이 선언 선택과 계정 유형을 어떻게 맞춰 심사하는지는 **확인하지 못함**.
   - 권고: 개인 계정으로 진행하되, 앱 만들기 전에 Play Console 의 도움 요청(Help)으로 "가족 구성원이 입력한 보유 종목 기록을 계산해 보여 주는 앱이며 매매·자문·결제 없음, 개인 계정으로 가능한지" 를 문의해 답을 받아 둡니다. 개인 계정으로 만든 뒤 조직 계정으로 바꿀 수 있는지는 **확인하지 못함**이라 계정 생성 전에 묻는 쪽이 안전합니다. 개인 계정 신규 앱의 비공개 테스트 요건(12명, 14일)은 `checklist.md` A절에 있습니다.
4. **Apple 3.2.1(viii)** 원문: "Apps used for financial trading, investing, or money management should be submitted by the financial institution performing such services and must have necessary licensing and permissions in the locations where you make them available." 개인 기록 도구가 "money management"에 해당하는지는 원문으로 판단되지 않습니다. 심사 메모에 "금융 서비스를 제공하지 않으며 이용자 입력값을 기록·계산만 한다"고 명확히 적고, 거절 시 이의 제기 근거로 3-2를 사용하세요. (법률 자문 아님)

## 4. 계정 삭제 경로

- 앱: 설정 탭 → 맨 아래 '계정 삭제'(로그인 시 표시) → 비밀번호 입력 → '계정 영구 삭제' → 확인 대화상자 '계정 삭제'. 서버가 비밀번호를 확인하고 `users` 행을 삭제, 관련 테이블은 CASCADE로 함께 삭제(`src/app/api/me/route.ts`, `neon-schema.sql`). 삭제 시도에는 IP+사용자 기준 속도 제한이 있습니다.
- 수량 0 종목: 새 계정에는 종목이 없습니다. 앱에서 종목을 추가하면 0주로 만들어지고, 기록 입력의 종목 목록은 보유 중(수량 > 0)인 종목을 먼저 보이고 0주 종목은 '보유하지 않은 종목 N개 보기'로 펼쳐 고릅니다(보유 중 종목이 하나도 없으면 처음부터 펼침, PR #46 — `mobile/src/utils/holdings.ts`). 종목이 하나도 없으면 목록 자리에 '종목 추가'로 가는 안내가 보입니다.
- 서버 참고(PR #45, 머지됨): `GET /api/me` 가 Bearer 토큰을 받고, `GET /api/purchases` 의 `date` 는 `YYYY-MM-DD` 문자열입니다(시간대 때문에 하루 밀리지 않음). 이 PR 의 문서 서술에는 이와 어긋나는 문장이 없었습니다(`grep` 확인).
- 개별 기록 삭제(계정 삭제와 별개): 모바일 매수 기록 화면의 최근 기록 '삭제'(확인 창), 배당 수령 기록 삭제. 심사자가 시연하려면 가상 매수 기록을 하나 입력한 뒤 삭제해 보면 됩니다(그 종목에 이후 매도 기록이 없는 상태에서).
- 웹 링크(Play 요건): `https://family-pension-plan.vercel.app/account-deletion` — 앱·개발자 이름 '가족연금계획' 표기, 삭제 방법 상단 노출(`src/app/account-deletion/page.tsx`).
- 근거 요건: Play는 앱 내 삭제 경로 + 앱을 열지 않고 요청 가능한 웹 링크를 모두 요구(출처 https://support.google.com/googleplay/android-developer/answer/13327111). Apple은 앱 내 삭제 개시 필수, 임시 비활성화만으로는 불충분, 고객센터 전화·이메일만으로는 불가(출처 https://developer.apple.com/support/offering-account-deletion-in-your-app/). 위 두 요건을 코드상 충족하는 것으로 보이나 실제 기기에서 시연 확인은 아직 하지 않았습니다 → **미확인**.
- Google 전용 계정(비밀번호 없음): Android 앱에서 Google 로 로그인할 수 있게 됐습니다(2026-12-03, `feat/mobile-google-login-app`, Android versionCode 8 부터). 앱 삭제 화면은 비밀번호가 없는 계정이면 비밀번호 대신 가입 이메일을 입력받습니다(`mobile/src/app/delete-account.tsx` 의 `confirmEmail`, 서버 `DELETE /api/me`). 이 경로를 실제 기기에서 시연해 보지는 않았습니다 → **미확인**.

## 5. 심사에서 예상되는 질문

| 예상 질문 | 준비한 답 |
|---|---|
| 앱이 웹뷰/링크 모음 아닌가(Apple 4.2)? | 네이티브 화면(RN) 5개 탭(홈·자산·배당·연금·설정) + 로그인·가입·기록 입력·비밀번호 변경·계정 삭제. 연금 입력(은퇴 목표·소득원·계좌 유형·납입액)도 앱 화면(`pension-goal.tsx`·`pension-source.tsx`·`pension-accounts.tsx`)에서 함. 원문: "If your app is not particularly useful, unique, or 'app-like,' it doesn't belong on the App Store." → `checklist.md` 위험 항목 |
| 입력 없이 내용이 비어 있다? | 데모 계정에 가상 데이터를 미리 입력(1절 3번) |
| 시세는 어디서? | 공개 시세 조회. 실시간·정확성을 보장하지 않음. 앱 화면 문구는 보장 표현을 쓰지 않음 |
| 개인정보 | 방침 `/privacy`, 삭제 `/account-deletion` |
