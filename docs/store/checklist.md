# 스토어 제출 체크리스트

확인 방식: 공식 페이지를 에이전트로 열어 읽었습니다(확인일 **2026-11-27**). 페이지 중 일부는 앞부분만 원문이고 나머지는 모델 요약이라 항목마다 구분했습니다. 열지 못했거나 근거가 약한 것은 **미확인(기억 기준)**. 페이지에 "최종 수정일"이 없어 확인일만 적습니다. 정책은 자주 바뀌므로 제출 직전에 재확인하세요.

2026-12-01 에 개발자 계정 유형·금융 기능 선언·데이터 보안 양식 세 항목은 Google 안내 영문 원문을 전체 내려받아 읽고 갱신했습니다(근거 문장은 `review-notes.md` 3-3, `data-safety.md` 5-2·5-4·5-4a). 해당 행에 "2026-12-01" 로 표시했습니다.

범례: ☑ Play Console 에 입력·제출 완료(2026-12-01, 단 아래 0절의 **거부 사실** 참고) / ◐ 일부만 됨(남은 일은 행 안에 적음) / ☐ 아직 안 함·해당 없음 / 앱 사실은 `mobile/app.json`, `mobile/eas.json` 기준. ☑ 는 **Console 에 넣었다는 뜻이지 Google 이 승인했다는 뜻이 아닙니다**. 2026-12-01 에 한 번 거부됐다가 금융 기능 선언을 바꿔 재전송한 변경사항은 거부 없이 게시됐습니다(0절).

## 0. Play Console 실제 입력 현황 (2026-12-01 Console 입력 기준, 에이전트 보고)

> **2026-12-01 경과: 거부 → 선언 변경 → 재전송 → 게시(운영자·에이전트 보고, 값의 출처는 Console 을 조작한 에이전트의 보고)**
>
> **1) 거부(오후 초).** Google 이 변경사항 13개를 거부했습니다(정책 상태 화면 원문). 제목 'Play Console Requirements: Violation of Play Console Requirements'. 본문: "Your app is not compliant with the Play Console Requirements policy. Some types of apps can only be distributed by organizations. You have selected an app category or declared your app offers certain features that require you to submit your app using an organization account." 제시된 해결 방법: Play Console Requirements 정책 읽기, "Make sure that your App content declarations accurately reflect your app's features.", 조직 계정으로 앱 이전 안내, 조직 계정 설정 안내. 당시 화면에는 카테고리 '금융'인지 금융 기능 선언인지 원인이 나오지 않았습니다. 이 거부는 `review-notes.md` 3-3 이 **확인하지 못함**으로 남겨 둔 지점(포트폴리오 관리 선언과 개인 계정의 양립, 계정 유형 문의 권고)에서 나온 결과였습니다. 당시 선언은 3-3 2번의 이전 권고대로 '주식 거래 및 포트폴리오 관리'였습니다.
>
> **2) Play Console AI 어시스턴트 답변(사람 상담 아님).** 거부 상세 화면의 'Play 정책 전문가팀에 문의하기' 양식(카테고리 '앱이 거부, 삭제 또는 정지됨')에 앱 설명과 질문 3개를 제출하자, 사람 상담 접수 대신 Play Console 의 AI 어시스턴트 답변이 먼저 나왔습니다. 화면에 "AI 어시스턴트가 개발자 계정 및 앱에 관한 데이터를 사용합니다. 실수를 할 수 있으니 출력을 다시 한번 확인하세요." 라는 주의 문구가 있었습니다. 답변 요지(원문 인용): "금융 기능 선언에서 주식 거래 및 포트폴리오 관리를 선택한 항목이 이번 거부의 직접적인 원인입니다." / 직접 입력한 값으로 계산·통계를 보여 주는 개인 기록·계산 도구라면 "해당 기능 선언은 앱의 실제 동작과 일치하지 않습니다." / "금융 기능 선언에서 앱에서 금융 기능을 제공하지 않음을 선택하는 것이 올바릅니다." / "앱 카테고리를 '금융'으로 설정한 것 자체가 조직 계정을 강제하지는 않습니다." / 고치면 "개인 계정으로도 배포할 수 있습니다."
> - **한계**: 이 답은 AI 어시스턴트의 것이고 사람이 확인한 답이 아닙니다. 사람 상담 티켓은 만들지 않았습니다('아니요, 지원 티켓 만들기'를 누르지 않음). 화면 스크린샷과 텍스트 전문은 메인 체크아웃의 `mobile/store-assets/2026-12-01/support/ai-recommendation.png`, `.txt` 에 있으며 gitignore 대상이라 저장소에는 없습니다.
>
> **3) 선언 변경(운영자 결정).** 금융 기능 선언을 **'앱에서 금융 기능을 제공하지 않음'** 으로 바꿨습니다(2단계 문서 화면은 추가 문서 불필요 안내, 확인 체크 없음). 카테고리 '금융'과 스토어 설명은 그대로 두었습니다. 이 선언을 손대는 사람을 위한 근거와 한계는 `review-notes.md` 3-3 2번에 있습니다.
>
> **4) 재전송 → 게시.** 변경사항 13개를 오후 3:07 에 다시 전송했고 거부 없이 게시됐습니다. 게시 개요 '최근 게시일 2026년 12월 1일', 정책 상태 '발견된 문제 없음', 알림 '앱 업데이트가 게시되었습니다'. 비공개 테스트 Alpha: 7 (1.0.0) '선택한 테스터에게 제공됩니다', 게시 오후 3:20. 트랙 요약에는 '비활성'으로 표시되는데 이유는 화면에 없습니다(테스터 미지정 상태). 참여 링크는 아직 없습니다.
> - **통과 원인은 정황입니다**: 선언만 바꾸고 재전송하자 통과했다는 사실뿐이고, 화면에 원인 문구는 없습니다. 카테고리 '금융'이 그대로인데 통과했다는 점, 위 AI 답변이 선언을 원인으로 짚었다는 점이 같은 방향이지만, Google 사람 검토자가 확인한 것은 아닙니다. 게시 이후 재심사나 선언 재검토가 있을지는 모릅니다.

> **2026-12-03 추가: versionCode 8(Android 앱 Google 로그인) 업로드·검토 전송(에이전트 보고, 스크린샷으로 확인).**
> - EAS production 빌드 `c966623d` → `8 (1.0.0)` aab 를 비공개 테스트 - Alpha 에 새 버전으로 올림. 출시 노트 ko-KR 'Google 계정으로 로그인할 수 있습니다.' 검토 화면에 오류·경고 없음. 국가·테스터 설정은 바꾸지 않음.
> - 데이터 보안 양식: 계정 생성 방법에 'OAuth' 추가(기존 '사용자 이름 및 비밀번호' 유지), '개인 정보 > 이름' 추가(수집됨·공유 안 함·임시 처리 아님·선택·목적 앱 기능/계정 관리). 미리보기 '제3자와 공유되는 데이터 없음' 유지.
> - 오후 5:37 에 변경사항 2개(Alpha 8 (1.0.0) 전체 출시 시작, 데이터 보안 설문지)를 검토에 전송함(제출 ID 4). 트랙 화면 '출시 버전 8 (1.0.0) 검토 중', 7 (1.0.0) 은 그대로 테스터에게 제공 중. **검토 결과는 이 시점에 아직 모름.**
> - 전송 직전 상태: Alpha 트랙 '활성', 게시 개요에 거부·검토 대기 표시 없음, 최근 게시일 2026-12-02.

아래는 2026-12-01 하루 동안 Play Console 을 조작한 에이전트의 보고를 옮긴 것입니다. 이 문서 작성자가 Console 화면을 직접 보지는 않았습니다. 비밀번호·개인 이메일 주소는 적지 않습니다. 이 절에 없는 것은 확인되지 않은 것입니다.

**앱·빌드**
- 앱: 이름 가족연금계획, 패키지 `family.pension.plan`, 기본 언어 ko-KR, 앱(게임 아님), 무료. 앱 만들 때 개발자 프로그램 정책 준수·미국 수출법 확인에 동의함. 개발자 계정은 개인 계정.
- 빌드 이력: versionCode 5(Play 가 권한 9개를 잡아 **출시하지 않음**, 비활성) → 6(쓰지 않는 권한 제거, PR #79) → 7(앱 아이콘 A안 '장부'·스플래시, PR #81). `main` 의 `app.json` versionCode 는 7. EAS production 빌드: v5 `c711ecc9`, v7 `0d02b57f`(v6 빌드 ID 는 보고에 없음).
- Play 가 v6·v7 에서 잡은 권한은 3개: `INTERNET`, `com.android.vending.CHECK_LICENSE`, `family.pension.plan.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`(`data-safety.md` 1-1 의 "남김" 3개와 일치). targetSdk 36, minSdk 24. Play 앱 서명 약관 동의 화면은 나오지 않았음.

**테스트 트랙**
- 내부 테스트: 7 (1.0.0) 출시됨(오후 1:36). 테스터 목록 `internal`(1명). 참여 링크 https://play.google.com/apps/internaltest/4700817966852431924
- 비공개 테스트(Alpha): 국가 대한민국만, 버전 7 (1.0.0), **테스터 목록 미지정**(운영자가 직접 만들 예정). 변경사항 13개를 검토에 전송함(오후 2:21) → 같은 날 거부됨(위 1) → 선언 변경 후 오후 3:07 재전송 → **게시됨**: 7 (1.0.0) '선택한 테스터에게 제공됩니다'(오후 3:20), 트랙 요약은 '비활성'(이유 화면에 없음, 테스터 미지정 상태), 참여 링크 없음.
- 새 앱은 앱 설정만으로는 '검토를 위해 앱 전송' 버튼이 열리지 않았고, 비공개 테스트 트랙에 국가·버전을 넣은 뒤에야 전송할 수 있었음.
- 프로덕션 신청 조건: 12명 이상 테스터가 14일 이상 비공개 테스트 참여(A절 '비공개 테스트 요건').

**스토어 등록정보(확정)**
- 짧은 설명 48자, 자세한 설명 1,299자(`listing-ko.md` 문안, 문의 줄 제외), 휴대전화 스크린샷 8장(`mobile/store-assets/2026-11-27-v2/captioned`, 웹 타깃 촬영), 앱 아이콘 512 와 피처 그래픽은 A안(`mobile/design/app-icon` 에서 만든 파일). 카테고리 금융.
- 연락처 이메일: 운영자 개인 메일로 설정됨(**스토어에 공개됨**). 주소는 문서에 적지 않음.
- AI 애셋 선언('리뷰' 단계에서 나오는 질문): 'AI를 사용하여 생성 또는 수정한 것으로 라벨 지정' — **앱 아이콘과 피처 그래픽 2개에 라벨**, 스크린샷 8장은 라벨 없음(실제 화면 캡처에 문구를 합성한 것).

**앱 콘텐츠**
- 개인정보처리방침 URL `/privacy`(웹 주소는 `https://family-pension-plan.vercel.app`). 광고 없음.
- 앱 액세스: '전체 또는 일부 기능 제한됨', 심사용 계정 심사 전용 별칭 주소(운영자 Gmail 의 +review 별칭, 실제 값은 Play Console 앱 액세스에만 기재), 안내문 영어 465자(입력란 500자 제한), '모든 기능에 대한 전체 액세스' 확인 체크. 비밀번호는 문서에 적지 않음.
- 타겟층: 만 18세 이상만 + 'Google 에서 미성년자로 확인된 사용자의 앱 사용 제한' 켬.
- 데이터 보안: `data-safety.md` 5절 권고대로 입력 — 이메일·사용자 ID 필수/앱 기능·계정 관리, 기타 정보 선택/앱 기능, 구매 내역·기타 금융 정보 필수/앱 기능, 기기 또는 기타 ID 필수/사기 예방·보안·규정 준수, 공유 없음, 전송 중 암호화, 삭제 URL `/account-deletion`, 독립 보안 검토 없음. 선택 질문 '계정을 삭제하지 않고 일부 데이터 삭제 요청'은 답하지 않음.
- 콘텐츠 등급: 카테고리 '다른 모든 앱 유형', 9개 질문 모두 아니요. 결과 — 대한민국 3세 이상, ESRB 전체이용가, PEGI 3, USK 전체이용가, IARC 만 3세 이상.
- 광고 ID 사용 안 함, 정부 앱 아님, 건강 기능 없음.
- 금융 기능: **'앱에서 금융 기능을 제공하지 않음'**(현재 선언, 2026-12-01 운영자 결정; 2단계 문서 화면은 추가 문서 불필요 안내, 확인 체크 없음). 처음에는 '주식 거래 및 포트폴리오 관리'를 선택했다가 거부돼 바꿨음(위 ⚠ 경과, `review-notes.md` 3-3 2번). 카테고리는 '금융' 그대로.
- 판매자 상태: '예, 적용됨'(개발자 계정이 판매자로 선언돼 있어 상속됨). 서비스 약관 URL 은 비워 둠.

**운영 확인**: Vercel 플랜 Pro(`data-safety.md` 5-4 전제, 이미 반영됨). Neon·Upstash DPA 는 보고에 없어 **미확인 그대로**.

**남은 일 / 모르는 것**
1. 비공개 테스트 테스터 목록을 운영자가 만들어 Alpha 트랙에 연결(지금 참여 링크 없음). 이후 12명 이상이 14일 이상 참여한 뒤 프로덕션 신청.
2. 실기기에서 v7 아이콘·스플래시·로그인 확인(F절 5번, 아직 안 함).
3. 공개 문의 이메일을 전용 주소로 바꿀지 결정, 정하면 Vercel `NEXT_PUBLIC_SUPPORT_EMAIL` 설정(C절 1번)과 Console 연락처 갱신.
4. 스크린샷을 실기기에서 다시 찍을지 결정(`screenshots.md`).
5. 앱 태그(Console 의 앱 태그 항목) — 아직 안 함.
6. iOS(App Store) 전체 — 아직 안 함(B절).
7. (선택) 사람 상담으로 금융 기능 선언이 맞는지 확인. 지금까지는 AI 어시스턴트 답과 재전송 통과라는 정황뿐임(위 ⚠ 2)·4)).

## A. Google Play

| ☐ | 항목 | 내용 | 출처 / 확인 상태 |
|---|---|---|---|
| ◐ | 개발자 계정 유형 | **2026-12-01: 개인 계정으로 진행. 처음 낸 '포트폴리오 관리' 선언은 조직 계정 필요 취지로 거부됐고, 선언을 '금융 기능 없음'으로 바꿔(카테고리 '금융' 유지) 재전송하자 게시됨(0절). 아래 권고의 사람 상담 문의는 하지 않음 — AI 어시스턴트는 "개인 계정으로도 배포할 수 있습니다"라고 답했으나 사람 확인은 아님. 이후 Google 이 추가 요구를 할지는 모름.** 개인 / 조직 두 종류. 원문(2026-12-01 확인): "developers providing the following services must register as an Organization: 1.1. Financial products and services, including but not limited to banking, loans, stock trading, investment funds, cryptocurrency software wallets, and cryptocurrency exchanges." 이 앱(매매·중개·자문·예치가 없는 기록·계산 도구)이 해당하는지는 페이지에 없음. 조직은 D-U-N-S 필요. **권고: 개인 계정으로 진행하되 계정 만들기 전에 Play 지원에 문의**. 개인 계정을 조직으로 바꿀 수 있는지는 **확인하지 못함** → `review-notes.md` 3-3 3번 | https://support.google.com/googleplay/android-developer/answer/10788890 (원문 확인) |
| ◐ | 비공개 테스트 요건 | **2026-12-01: 비공개(Alpha) 트랙에 대한민국·v7 을 넣고 검토에 전송 → 거부 → 선언 변경 후 재전송해 게시됨(0절). 트랙 요약은 '비활성'(테스터 미지정 상태, 이유는 화면에 없음), 참여 링크 없음. 테스터 목록을 만들어 연결해야 12명·14일이 시작됨(남은 일).** **2023-11-13 이후 생성된 개인 계정**은 비공개(closed) 테스트에서 **12명 이상이 14일 연속 옵트인** 후 프로덕션 신청. 신청서에 테스트 피드백 요약 포함, 검토는 보통 7일 이내. 조직 계정은 이 페이지에서 다루지 않음. 내부 테스트는 요건 없음 | https://support.google.com/googleplay/android-developer/answer/14151465 (원문 확인) |
| ☑ | 앱 번들 | **2026-12-01: v7(1.0.0) 내부 테스트 출시(오후 1:36), 같은 v7 을 비공개 트랙에 지정.** `eas.json`의 production은 `app-bundle`. 현재 `submit.production.android.track`은 `internal` | `mobile/eas.json` |
| ☑ | 타깃 API 레벨 | **2026-12-01: targetSdk 36, minSdk 24 로 업로드·출시됨(운영자·에이전트 보고). 아래 '확인 필요'는 해소.** 페이지 문구: 2026-08-31부터 신규 앱·업데이트는 **Android 16(API 36) 이상** 타깃, 연장 기한 2026-11-01도 이미 지남. 현재 Expo SDK 57 / RN 0.86 빌드가 API 36을 타깃하는지 **확인 필요**(빌드 산출물 검사) | https://support.google.com/googleplay/android-developer/answer/11926878 (원문 확인) |
| ☐ | 패키지 이름 등록 | 정책 마감일 페이지에 "Android developer verification용 패키지 이름 등록" 항목(마감 2026-09-30)이 있음. 패키지 `family.pension.plan` 은 확정이며 Play 에서는 기존 앱(`kr.kimvibe.economicfreedom`)과 별개의 새 앱으로 등록함. 이 패키지의 개발자 검증 등록 여부는 **확인 필요** | https://support.google.com/googleplay/android-developer/answer/9876714 (요약 기준, 내용 재확인 필요) |
| ☑ | 콘텐츠 등급 | **2026-12-01 입력: '다른 모든 앱 유형', 9개 질문 모두 아니요 → 대한민국 3세 이상, ESRB 전체이용가, PEGI 3, USK 전체이용가, IARC 만 3세 이상.** App content → 콘텐츠 등급 설문(IARC), 이메일 입력, 앱 변경 시 재작성. 선행: 광고 여부 선언, 앱 액세스 안내, 개인정보처리방침 | https://support.google.com/googleplay/android-developer/answer/9859655 (원문 확인) |
| ☑ | 타깃 연령 | **2026-12-01 입력: 만 18세 이상만 + 'Google 에서 미성년자로 확인된 사용자의 앱 사용 제한' 켬.** 연령대 선택(5세 이하…18세 이상). 방침은 만 18세 이상 대상(`src/app/privacy/page.tsx` 6항). "18세 이상만 선택 + Restrict Minor Access" 옵션이 있음. 아동 포함 시 Families 정책 적용 | https://support.google.com/googleplay/android-developer/answer/9867159 (원문 확인) |
| ☑ | 금융 기능 신고 | **2026-12-01 현재 선언: '앱에서 금융 기능을 제공하지 않음'(운영자 결정). 2단계 문서 화면은 추가 문서 불필요 안내, 확인 체크 없음. 이력: 처음에는 '주식 거래 및 포트폴리오 관리'를 선택했다가 Google 이 'Some types of apps can only be distributed by organizations' 로 거부 → AI 어시스턴트가 그 선언을 직접 원인으로 짚음 → 선언만 바꿔 재전송하자 게시됨(0절). 통과 원인이 선언 변경이라는 것은 정황이며 화면에 원인 문구는 없음.** App content → Financial features. 금융 기능이 없는 앱도 양식 작성 필요("My app doesn’t provide any financial features"). 옵션에 "Stock trading and portfolio management", "Financial advice" 있음. 왜 '없음'인지·근거와 한계 → `review-notes.md` 3-3 2번. **이 선언을 바꾸려면 거부 이력을 먼저 읽을 것** | https://support.google.com/googleplay/android-developer/answer/13849271 (원문 확인). 정책 본문: https://support.google.com/googleplay/android-developer/answer/9876821 (원문 확인) |
| ☑ | 데이터 보안 | **2026-12-01 입력: `data-safety.md` 5절 권고대로(이메일·사용자 ID 필수, 기타 정보 선택, 구매 내역·기타 금융 정보 필수, 기기 또는 기타 ID 필수, 공유 없음, 전송 중 암호화, 독립 보안 검토 없음). Vercel Pro 전제는 확인됨.** 비공개·공개·프로덕션 트랙 앱은 양식 필수(내부 테스트 전용은 면제). 전송 중 암호화·삭제 요청 가능 여부 답변. 새 앱(`family.pension.plan`)이라 양식을 새로 작성. 2026-12-01 권고: 재무 정보 필수, 구매 내역 신고, 비밀번호 별도 유형 없음, IP 는 기기 또는 기타 ID, 공유 아니오(Vercel 플랜 등 전제 확인 후). 답안: `data-safety.md` | https://support.google.com/googleplay/android-developer/answer/10787469 (2026-12-01 영문 원문 전체 확인) |
| ☑ | 계정 삭제 URL | **2026-12-01 입력: 데이터 보안 양식의 삭제 URL 로 `/account-deletion`.** 앱 내 삭제 경로 **그리고** 웹 링크 둘 다 필요. 웹 링크는 정상 로드, 삭제 방법이 눈에 띔, 스토어에 표시된 앱/개발자 이름 포함. `https://family-pension-plan.vercel.app/account-deletion` 입력(도메인 확정) | https://support.google.com/googleplay/android-developer/answer/13327111 (원문 확인) |
| ☑ | 앱 액세스(로그인 정보) | **2026-12-01 입력: '전체 또는 일부 기능 제한됨', 심사용 계정 심사 전용 별칭 주소(운영자 Gmail 의 +review 별칭, 실제 값은 Play Console 앱 액세스에만 기재), 영어 안내문 465자(500자 제한), '모든 기능에 대한 전체 액세스' 확인 체크. 비밀번호는 문서에 없음.** 항상 유효·재사용 가능·2단계 인증 우회·영어. 절차: `review-notes.md` | https://support.google.com/googleplay/android-developer/answer/15748846 (원문 확인) |
| ☑ | 개인정보처리방침 URL | **2026-12-01 입력: `/privacy`. 방침과 코드의 불일치 정리(`data-safety.md` 7절)는 이 입력과 별개로 남아 있음.** 필수. `/privacy`. 코드와 불일치 항목 정리 필요 → `data-safety.md` 7절 | 위 앱 액세스·콘텐츠 등급 페이지 선행 조건 |
| ☑ | 스토어 등록정보 | **2026-12-01 확정: 짧은 설명 48자, 자세한 설명 1,299자, 휴대전화 스크린샷 8장, 아이콘 512·피처 그래픽(A안), 카테고리 금융, 연락처 이메일은 운영자 개인 메일(공개됨).** 앱 이름 30자, 짧은 설명 80자, 자세한 설명 4,000자, 연락처 이메일 필수, 휴대전화 스크린샷 2~8장, 아이콘 512×512, 피처 그래픽 1024×500 | https://support.google.com/googleplay/android-developer/answer/9859152, https://support.google.com/googleplay/android-developer/answer/9866151 (원문 확인) |
| ☑ | 광고 여부 선언 | **2026-12-01 입력: 광고 없음, 광고 ID 사용 안 함.** 광고 없음으로 선언(코드에 광고 SDK 없음) | `data-safety.md` 2-4 |

## B. App Store

| ☐ | 항목 | 내용 | 출처 / 확인 상태 |
|---|---|---|---|
| ☐ | Apple Developer Program | 연 99 USD. 개인은 거주 지역 성년·2단계 인증 Apple 계정, 조직은 법인과 D-U-N-S(정부 기관 제외) 필요 | https://developer.apple.com/programs/enroll/ (원문 확인) |
| ☐ | 번들 ID·앱 이름 | 번들 ID `family.pension.plan`(첫 빌드 업로드 후 변경 불가). 앱 이름 2~30자, 부제 30자 이내 | `mobile/app.json`, https://developer.apple.com/help/app-store-connect/reference/app-information (앞부분 원문). 키워드 100바이트 한도는 **미확인(기억 기준)** |
| ☐ | TestFlight | 내부 테스터 최대 100명(App Store Connect 사용자), 외부 최대 10,000명. 외부 테스터 첫 빌드는 베타 앱 심사 필요, 빌드는 최대 90일 테스트 가능. **iOS 빌드는 `eas.json`에 submit.ios 설정이 없고 iOS 빌드를 만든 적이 있는지 확인 필요** | https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview (앞부분 원문, 한도 수치는 요약 기준) |
| ☐ | 심사 가이드라인 2.1 | 로그인이 있으면 데모 계정(백엔드 켜 둔 상태)이나 데모 모드를 제공. 충돌·미완성 빌드 거절 | https://developer.apple.com/app-store/review/guidelines/ (원문 확인) |
| ☐ | 가이드라인 4.2 최소 기능 | "useful, unique, 'app-like'"이어야 함. 현재 앱은 조회 전용이 아니라 계좌 전환, 연금 설계 요약(읽기 전용), 매수·배당 기록 입력, 비밀번호 변경을 지원함(2026-11-27 코드 확인). 다만 은퇴 목표·연금 소득원 입력은 웹에만 있음. 거절 시 대응 계획을 미리 정할 것 | 위 가이드라인 페이지(원문 확인) |
| ☐ | 가이드라인 4.8 로그인 서비스 | 제3자·소셜 로그인을 주 계정으로 쓰면 동등한 대체 로그인 제공. iOS 앱은 이메일 로그인만 있어 해당 가능성 낮음(Google 로그인은 2026-12-03 코드부터 **Android 에만** 있음, iOS 에 넣으면 다시 판단). 예외 목록 원문은 요약 기준이라 재확인 | 위 가이드라인 페이지(첫 문장 원문, 예외는 **요약 기준**) |
| ☐ | 가이드라인 5.1.1 | (i) 개인정보처리방침을 메타데이터와 앱 안에 링크 — 앱은 설정 탭·가입 화면에서 링크함. (v) 계정 생성을 지원하면 **앱 내 계정 삭제** 필수 — 설정 탭에 있음 | 5.1.1 본문은 요약 기준 → **재확인 필요**. 삭제 요건은 원문 확인: https://developer.apple.com/support/offering-account-deletion-in-your-app/ |
| ☐ | 가이드라인 3.2.1(viii) | "금융 거래·투자·자금 관리 앱은 해당 서비스를 수행하는 금융기관이 제출해야 하고 면허 필요". 이 앱 해당 여부 → `review-notes.md` 3-3 | 원문 확인 |
| ☐ | 앱 개인정보(영양 성분표) | 신규 앱·업데이트 제출 시 필수, 제3자 파트너 데이터 포함. 답안 초안: `data-safety.md` 6절. 개인정보 처리방침 URL 필수 | https://developer.apple.com/app-store/app-privacy-details/ (원문 확인) |
| ☐ | 수출 규정 | `mobile/app.json`에 `ITSAppUsesNonExemptEncryption: false`. 해당 Apple 페이지는 이 키를 언급하지 않고 면제 판단은 개발자 책임이라고 함 → HTTPS만 쓰는 앱이 면제인지 Apple 문서 "Complying with encryption export regulations"로 **확인 필요**. | https://developer.apple.com/help/app-store-connect/manage-app-information/overview-of-export-compliance (위 키 관련은 **미확인(기억 기준)**) |
| ☐ | 스크린샷 | 기기 크기별 최대 10장, JPEG/PNG, 알파 불가. `supportsTablet: true`라 iPad 13인치 필요. 2027-04부터 iOS 27.1 SDK 이상 앱은 스크린샷 필수라고 페이지에 있음(수치는 요약 기준) | https://developer.apple.com/help/app-store-connect/reference/screenshot-specifications (픽셀 수치 **요약 기준**) |
| ☐ | 심사 메모 | `review-notes.md` 내용 입력, 로그인 정보는 App Store Connect 입력란에만 | 2.1 |

## C. 코드·설정에서 제출 전에 정할 것 (이번 작업에서는 수정하지 않음)

1. `NEXT_PUBLIC_SUPPORT_EMAIL`을 Vercel 환경변수에 설정 — 안 하면 방침·삭제 안내 페이지에 이메일이 표시되지 않고 "스토어 등록정보의 개발자 연락처" 문구로 대체됨(`src/app/privacy/page.tsx`).
2. 방침과 코드 불일치 정리(`data-safety.md` 7절).
3. 텔레그램 연결 코드(PR #41) 운영 설정 — 모두 운영자가 직접 할 일이며 이 문서 작업에서는 하지 않았고 **미확인**입니다(운영 환경변수·웹훅 상태는 코드로 알 수 없음).
   - `TELEGRAM_WEBHOOK_SECRET` 설정: 없으면 웹훅이 연결 코드 메시지까지 모두 503으로 거부(`src/app/api/telegram-bot/route.ts`).
   - 시크릿 설정(또는 변경) 뒤 웹훅 **재등록**: `GET /api/telegram-bot?setup=1` + `Authorization: Bearer <CRON_SECRET>`가 `secret_token`을 붙여 `setWebhook`을 호출(`.env.example`도 같은 안내). 재등록 전에는 Telegram이 헤더를 보내지 않아 401이 됨.
   - `TELEGRAM_BOT_TOKEN` 필요, `TELEGRAM_BOT_USERNAME`은 선택(있으면 `t.me` 딥링크 생성, 없으면 코드만 표시).
   - `CRON_SECRET` 필요: 크론은 `Authorization: Bearer` 헤더만 받고 `?secret=` 쿼리는 받지 않음(`src/lib/cron-auth.ts`). 호출하는 쪽(수동 curl·외부 스케줄러)이 쿼리 방식이었다면 헤더로 바꿔야 함. `vercel.json`의 Vercel Cron은 `CRON_SECRET`을 두면 헤더로 보낸다고 코드 주석에 적혀 있으나 실제 호출은 **미확인**.
   - **기존 사용자 재연결 필요**: 예전에 대시보드에 직접 입력해 둔 chat_id는 확인 시각이 없어 리포트가 나가지 않고 409(`telegram_needs_relink`)가 됨. 이용자가 설정 > 텔레그램 연결에서 코드로 다시 연결해야 함. 별도 마이그레이션이 값을 확인 처리하는 코드는 읽지 못함.
   - 컬럼·테이블(`telegram_chat_verified_at`, `telegram_link_codes`)은 코드가 `IF NOT EXISTS`로 만들고 `neon-schema.sql`에도 있음. 운영 DB 반영 여부는 **미확인**.
4. 모바일 최소 기능(4.2): 입력 기능이 늘었으므로 남은 위험(은퇴 목표 입력이 웹에만 있음)을 판단.
5. EAS iOS 제출 설정. 최종 웹 도메인은 `https://family-pension-plan.vercel.app` 로 확정됨.
6. 실제 기기에서 가입 → 기록 입력·조회 → 비밀번호 변경 → 계정 삭제 흐름 시연 확인(아직 하지 않음).
7. `mobile/npm ci` 실패(react-native-reanimated peer 충돌)를 `mobile/.npmrc`로 해결함. 2026-11-30 점검에서 EAS 업로드 압축본에 `mobile/.npmrc` 가 들어가는 것은 확인했습니다. 다만 EAS 무료 플랜의 월 빌드 횟수를 모두 써서 실제 빌드가 아직 성공하지 못했으므로 EAS 서버에서 `npm ci` 가 통과하는지는 **미확인**입니다(`eas-readiness.md`). **→ 2026-12-01 production 빌드가 성공해(v5 `c711ecc9`, 이후 v6·v7) 해소됨.**

## D. 개인정보처리방침 시행일·본문 판단 (방침 페이지는 수정하지 않음 — 사용자가 결정)

대상: `src/app/privacy/page.tsx`. 현재 시행일 표기는 `시행일: 2026년 11월 27일`(97행, 2026-11-27 갱신 — 그 전까지는 2026년 9월 29일). 방침 파일 이력: 최초 `e185ca5`(2026-09-29), 이후 `15f54c3`(11-26), `377d383`(11-27), `a0f0151`(11-27, PR #41에 포함)에서 본문이 바뀌었으나 시행일 문자열은 한 번도 안 바뀜(`git log -- src/app/privacy/page.tsx`).

**처리됨(2026-11-27): 시행일을 2026년 11월 27일로 갱신했습니다.** 아래는 갱신이 필요했던 근거입니다. 선택 보강 문장은 반영하지 않았습니다.
- 근거: PR #41(`a0f0151`)이 방침 본문의 처리 항목을 실제로 바꿨습니다 — 1항 '텔레그램 리포트'가 "연결 코드를 봇에게 보낸 채팅의 chat_id와 연결 확인 시각(연결 코드는 해시로만 잠시 보관, 10분 뒤 만료)"으로, 3항 Telegram이 "연결 코드로 본인 채팅임을 확인한 chat_id로만 … 연결은 웹 설정에서 언제든 해제"로 바뀌었습니다. 코드와 일치함은 `src/lib/telegram-link.ts`·`src/app/api/portfolio-returns/route.ts`로 확인했습니다. 수집 항목(연결 확인 시각·연결 코드 해시)이 늘었는데 시행일이 2026-09-29라서, 처음 방침 시행 후 11월에 본문이 바뀐 사실이 표시에 드러나지 않습니다.
- 고칠 문장: `시행일: 2026년 9월 29일` → 방침을 실제로 게시(배포)하는 날짜로 변경. **결정됨: 2026년 11월 27일**(사용자 결정, 2026-11-27). 변경 이력을 남길 거면 "최초 시행 2026-09-29" 같은 표기를 함께 쓸지도 결정 대기.
- **추가 사유(PR #50, 2026-11-27)**: 방침 1항 '연금·은퇴 계획' 줄의 "총급여 구간"이 "총급여 구간(본인·배우자)"로 바뀌었습니다(`git diff origin/main...origin/feat/spouse-income-bracket -- src/app/privacy/page.tsx`). 서버에 저장되는 항목이 실제로 늘었습니다(`profiles.spouse_salary_bracket`, `neon-schema.sql`). 배우자(제3자)에 관한 정보를 이용자가 입력하는 항목이라, 시행일이 2026-09-29 로 남아 있으면 처리 항목이 바뀐 사실이 표시에 드러나지 않습니다. 시행일 갱신 필요성이 더 커졌고, 날짜는 여전히 **결정 대기**(사용자). 데이터 보안 양식 쪽 정리는 `data-safety.md` 의 '배우자 총급여 구간' 항.
- 본문 판단(PR #36 포함): **본문 수정 필수는 없음.** 모바일 매수 기록 삭제(PR #36)는 새 수집 항목이 아니라 이용자가 입력한 기록을 지우는 기능이라 방침의 처리 항목과 충돌하지 않으며, 5항 "열람·수정·삭제"는 웹 기준 표현이라 모바일 삭제를 굳이 적지 않아도 모순되지 않습니다(선택 사항).
- 아래는 **선택 사항(사용자 판단)** 입니다. 필수가 아니라 정확성 보강입니다.
  1. 1항 텔레그램 줄의 "연결 코드는 해시로만 잠시 보관하며 10분 뒤 만료" — 코드는 10분 뒤 **무효**가 되지만 행은 같은 사용자의 다음 발급·연결 해제·계정 삭제 때 지워집니다(`issueTelegramLinkCode`, `unlinkTelegram`). "보관 후 삭제"까지 정확히 쓰려면 "만료 후 다음 발급·해제·계정 삭제 시 삭제"로 고치는 것을 검토.
  2. 예전에 직접 입력해 확인되지 않은 chat_id가 DB에 남을 수 있음(`needsRelink`, 리포트는 안 나감). 방침 1항은 "연결 확인한 chat_id"만 적고 있음 → "이전에 직접 입력해 아직 확인되지 않은 chat_id가 남아 있을 수 있으며 다시 연결하거나 해제·계정 삭제하면 삭제됩니다" 취지의 문장 추가 여부 검토. 운영 DB에 실제로 남은 값이 있는지는 **미확인**.
  3. **(제안, 5항 문구 보강)** 1항 텔레그램 줄의 "연결 코드는 해시로만 잠시 보관하며 10분 뒤 만료"는 실제 보존보다 짧게 읽힙니다. 코드는 10분 뒤 **무효**가 되지만 행은 만료 후에도 남습니다: 같은 사용자가 새 코드를 발급할 때 그 사용자의 만료 행이 지워지고(`issueTelegramLinkCode`), 연결 해제 시 그 계좌의 코드 행이 전부 지워지며(`unlinkTelegram`, `src/lib/telegram-link.ts:218`), 계정 삭제 시 `ON DELETE CASCADE` 로 지워집니다. 제안 문장: "연결 코드는 해시로만 보관하며 발급 10분 뒤 사용할 수 없게 되고, 이후 새 코드 발급·연결 해제·계정 삭제 때 삭제됩니다." (방침 `src/app/privacy/page.tsx:24` — 수정은 사용자 결정, 이 PR 에서는 수정하지 않음)
  4. 8항 문의 이메일은 `NEXT_PUBLIC_SUPPORT_EMAIL` 설정 여부에 따라 달라집니다. 공개 문의 이메일이 아직 정해지지 않았으므로 방침의 문의 문장·등록정보 연락처 칸은 **결정 대기**.
- 이 판단은 코드 확인만으로 한 것이며 법적 검토가 아닙니다.

## E. 결정 대기 (문장 의존 목록)

| 결정 | 영향 받는 문서·문장 | 상태 |
|---|---|---|
| 모바일 Google 로그인 지원 여부 | `data-safety.md` 1절 Google 식별자 행의 "모바일 앱에는 Google 로그인 없음", 4절 삭제 주의, `review-notes.md` 4절 마지막 줄, 이 문서 B절 4.8 항목. 2026-12-03 코드(`feat/mobile-google-login-app`)는 Android 에만 Google 로그인 추가, iOS 는 이메일만 | **결정됨: Android 만 도입(2026-12-03, versionCode 8)**. 위 문서들은 고쳤음. Play 데이터 보안 양식 반영(`data-safety.md` 5-6)은 **아직 안 함** |
| 공개 문의 이메일 | 이 문서 C절 1번, 방침 8항, Play·App Store 연락처 칸, 계정 삭제 안내 | **결정 대기.** 2026-12-01: Play 연락처 칸에는 운영자 개인 메일을 임시로 넣었고 스토어에 공개됨. 전용 주소로 바꿀지와 `NEXT_PUBLIC_SUPPORT_EMAIL` 설정은 남음 |
| 패키지 ID(`family.pension.plan`) | 이 문서 A절 '패키지 이름 등록'·B절 '번들 ID' 행(첫 업로드 뒤 변경 불가) | **결정됨: family.pension.plan (2026-11-27)**. 2026-12-01: Play 에서는 기존 앱(`kr.kimvibe.economicfreedom`, versionCode 2~4 업로드됨)과 별개의 새 앱으로 등록. 변경 결과는 `eas-readiness.md` 4절 |
| 최종 웹 도메인 | `listing-ko.md`, `review-notes.md`, `data-safety.md` 의 URL, `mobile/eas.json` | **결정됨: https://family-pension-plan.vercel.app** (문서의 `{웹 주소}` 자리표시는 이 주소로 채움) |

## F. 사용자가 직접 할 일 (순서대로)

각 항목 끝의 `→`는 참고할 문서 위치입니다. 이 목록은 문서 기준이며 어느 것도 에이전트가 실행·확인하지 않았습니다(운영 환경·Play Console·EAS 상태는 모두 **미확인**).

**1. 결정**
- [ ] 공개 문의 이메일 정하기. 모바일 Google 로그인은 Android 에만 도입(2026-12-03 코드, 데이터 보안 양식 반영은 남음), 패키지 ID 는 `family.pension.plan`, 최종 웹 도메인은 `https://family-pension-plan.vercel.app` 로 확정됨 → E절, `eas-readiness.md` 1절
- [x] 방침 시행일을 2026년 11월 27일로 갱신(`src/app/privacy/page.tsx`). 선택 보강 3건은 미반영 — 반영 여부는 따로 판단 → D절

**2. 운영 환경변수·웹훅 (운영자 작업)**
- [ ] Vercel 에 `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_BOT_TOKEN`, `CRON_SECRET` 설정, 필요하면 `TELEGRAM_BOT_USERNAME`·`TELEGRAM_ALLOWED_CHAT_IDS` → C절 3번, `.env.example`
- [ ] 시크릿 설정 뒤 웹훅 재등록(`GET /api/telegram-bot?setup=1`, Bearer `CRON_SECRET`) → C절 3번
- [ ] 크론 호출이 헤더 방식인지 확인(쿼리 `?secret=` 는 거부됨) → C절 3번
- [ ] 운영 DB 에 `telegram_chat_verified_at`·`telegram_link_codes` 반영 확인(`neon-schema.sql` 15번 또는 코드의 자동 생성) → C절 3번
- [ ] 기존 텔레그램 사용자에게 설정 > 텔레그램 연결에서 **다시 연결**하라고 안내 → C절 3번
- [ ] `NEXT_PUBLIC_SUPPORT_EMAIL` 설정(공개 문의 이메일 결정 후) → C절 1번

**3. Play Console**
- [ ] 개발자 계정 유형: 개인 계정으로 진행함(2026-12-01, 선언 변경 후 게시됨). **사람 상담 문의는 안 함, 권고로 남김**. 원래 항목: 개인 계정 권고, 계정 만들기 전에 Play 지원에 문의(조직이면 D-U-N-S) → A절 첫 행, `review-notes.md` 3-3 3번
- [ ] 비공개 테스트: 2026-12-01 거부 후 선언 변경·재전송으로 게시됨(0절). **남은 일: 테스터 목록 만들어 연결, 12명·14일** → A절 두 번째 행
- [x] 앱 만들기: 새 앱, 패키지 이름 `family.pension.plan`(올리면 변경 불가) → E절, `eas-readiness.md` — 2026-12-01 완료
- [x] 스토어 등록정보: 이름·짧은 설명·자세한 설명·연락처 이메일 → `listing-ko.md` — 2026-12-01 완료(연락처는 개인 메일 임시)
- [x] 스크린샷 8장·피처 그래픽·아이콘 준비(탭바 PR 머지 뒤 촬영) → `screenshots.md` — 스크린샷 8장(2026-11-27)·피처 그래픽·512 아이콘(2026-12-01, 7절) 파일은 준비됨. 남은 일: 실기기 재촬영 여부 결정(Play Console 업로드는 2026-12-01 완료)
- [ ] **서비스 제공자 전제 확인(Vercel Pro 확인됨, Neon·Upstash DPA 는 남음)**: 약관·DPA 원문은 2026-12-01 에 읽음(세 업체 모두 processor 문장 있음). 남은 일은 Vercel 플랜이 Pro 이상인지(Hobby 는 DPA 적용 대상이 아님), Neon·Upstash 계정에 DPA 가 포함되는지 확인. 충족하지 못하면 '공유' 답 변경 → `data-safety.md` 5-4
- [x] 데이터 보안 양식 작성(재무 정보 필수·구매 내역·IP 신고 등 2026-12-01 권고 반영) → `data-safety.md` 5절 — 2026-12-01 완료
- [x] 금융 기능 선언: 현재 '금융 기능 없음'(처음의 '포트폴리오 관리' 선택은 거부돼 변경) → `review-notes.md` 3-3 2번(Google 안내 13849271) — 2026-12-01 변경·게시 완료
- [x] 콘텐츠 등급 설문, 타깃 연령(18세 이상), 광고 없음 선언 → A절 — 2026-12-01 완료
- [x] 계정 삭제 URL(`https://family-pension-plan.vercel.app/account-deletion`) 입력, 개인정보처리방침 URL(`/privacy`) 입력 → A절, `data-safety.md` 4절 — 2026-12-01 완료
- [x] 심사용 앱 액세스: 데모 계정 만들고(가상 보유·매수·배당 기록 입력) 로그인 정보 입력, 삭제 시연용 계정은 따로 → `review-notes.md` 1~3절, 4절 — 심사용 계정 입력 2026-12-01 완료. 삭제 시연용 계정을 따로 만들었는지는 보고에 없음(미확인)
- [x] 타깃 API 레벨 확인(업로드 경고 또는 빌드 산출물 검사) → A절, `eas-readiness.md` — targetSdk 36 확인

**4. EAS 빌드·제출**
- [x] 새 앱이라 기존 앱의 versionCode 2~4 와 무관하게 시작하는지 확인 — 5(미출시)→6→7 로 진행됨 → `eas-readiness.md` 1·3·4절
- [x] production 빌드 성공(2026-12-01: v5 `c711ecc9`, v6, v7 `0d02b57f`; `app.json` versionCode 는 main 에서 7). 원래 항목: EAS 무료 플랜의 월 빌드 횟수가 다시 열릴 때(또는 유료 전환 뒤) production 빌드를 처음 성공시키기. 의존성 → production 빌드 → `app.json` versionCode 변경 확인·커밋 → 업로드 → `eas-readiness.md` 2절
- [ ] iOS 를 낼 경우 `buildNumber`·`submit.ios`·iPad 스크린샷 → `eas-readiness.md` 1절, B절

**5. 실기기 확인**
- [ ] **v7 아이콘·스플래시·로그인 확인(미수행)** 포함, 가입 → 매수·배당 기록 입력 → 매수 기록 삭제 → 연금 탭 조회 → 비밀번호 변경 → 로그아웃 → 계정 삭제 흐름 → C절 6번, `review-notes.md`
- [ ] 화면에 '경제적 자유' 이름이 남아 있지 않은지(앱 이름·설정 화면·스토어 이미지)
- [ ] 방침·삭제 안내 링크가 앱에서 열리는지(설정 탭) → `review-notes.md` 4절
- [ ] **스크린리더(TalkBack, iOS 는 VoiceOver) 읽기 순서** — 설정 › 접근성 › TalkBack 을 켜고, 예시 계정으로 각 화면을 위에서부터 한 손가락 오른쪽 쓸기로 끝까지 넘깁니다.
  - 홈: 화면 제목 → (빈 계정이면) '처음 시작하기' 1·2·3단계 → '종목 추가' → 세액공제 카드 → 은퇴 현금흐름 카드 → 계좌 이름(제목) → 계좌 칩 순서인지. 칩은 "내 계좌, 본인, 선택됨"처럼 이름과 선택 상태를 함께 읽는지.
  - 배당 탭: 월별 막대마다 "3월 1,150,000원, 버튼"으로 읽고, 두 번 탭하면 위 문구가 그 달 금액으로 바뀌어 다시 읽히는지(라이브 영역). 왼쪽 금액 눈금·아래 월 숫자는 건너뛰는지(장식으로 숨김).
  - 로그인·가입: 비밀번호 칸 다음에 "비밀번호 표시, 버튼"이 오고, 두 번 탭하면 "숨기기"로 바뀌며 입력값이 보이는지. 빈 칸으로 '로그인'을 누르면 초점이 첫 오류 칸(이메일)으로 가서 "이메일, 이메일을 입력해주세요"를 읽는지.
  - 매수·배당 기록: 기록 목록의 버튼을 "2026-11-15 매수 기록 삭제"처럼 대상과 함께 읽는지. 삭제 확인 창의 첫 초점이 '취소'인지.
- [ ] **시스템 최대 글씨 크기** — 설정 › 디스플레이 › 글꼴 크기와 화면 크기(디스플레이 크기)를 둘 다 최대로 둔 뒤 앱을 다시 엽니다. 확인: 하단 탭 라벨 5개가 잘리거나 겹치지 않는지, 홈 카드의 큰 숫자(남은 공제 한도·월 현금흐름)가 두 줄로 넘어가도 겹치지 않는지, 자산 탭 종목 행의 금액과 손익이 서로 덮지 않는지, 배당 막대의 금액 눈금(왼쪽 40px 칸)이 막대 쪽으로 넘치지 않는지, 버튼 글자가 두 줄까지 보이는지. 깨지면 화면 이름과 사진을 남깁니다.
- [ ] **키보드 가림** — 390 폭 웹 측정에서 매수 기록 화면의 '기록 저장'은 y=862(첫 화면 밖)라 스크롤이 필요했습니다. 실기기에서: 매수 기록 추가 → 수량 칸을 눌러 키보드를 올림 → 키보드의 '다음'으로 단가 → 거래일 칸까지 이동하는 동안 지금 입력 중인 칸이 키보드에 가리지 않는지, 거래일 칸에서 '완료'를 누르면 저장이 실행되는지(또는 키보드를 내린 뒤 '기록 저장'까지 스크롤되는지). 같은 확인을 배당 수령 기록·종목 추가·가입(비밀번호 확인 칸)·비밀번호 변경 카드에서 합니다.
- [ ] **눌림 피드백(리플)** — Android 에서 주 버튼·테두리 버튼·계좌 칩·종목 라디오 행·설정의 링크 행·배당 막대·비밀번호 '표시' 버튼을 눌러 물결이 요소 모양 안에서만 퍼지는지(둥근 모서리 밖으로 새지 않는지), 누른 채 손가락을 밖으로 빼면 실행되지 않는지.
- [ ] **예측 뒤로가기(Android 14 이상)** — 개발자 옵션의 '예측 뒤로 애니메이션'을 켭니다. 매수 기록 추가·종목 추가·배당 수령 기록·계정 삭제 화면에서 화면 가장자리를 천천히 끌어 이전 화면(자산·배당·설정 탭)이 미리 보이는지, 끝까지 끌면 돌아가고 중간에 놓으면 그대로 남는지. 입력 중인 값이 있을 때 뒤로 가면 저장되지 않는다는 점(경고 없음)을 확인하고, 탭 화면에서 뒤로가기는 앱을 닫는지(홈 화면 미리보기).
