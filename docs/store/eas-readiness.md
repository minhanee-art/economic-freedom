# EAS 빌드 준비 상태 점검

> 점검일: 2026-11-27, 브랜치 `docs/store-submission-prep`. **읽기와 로컬 점검만 했습니다.** `eas` 명령(빌드·제출·로그인)은 실행하지 않았고 `mobile/` 의 어떤 파일도 고치지 않았습니다.
> 판정: **준비됨**(코드·파일로 확인) / **확인 필요**(사용자 확인이나 실제 빌드가 있어야 알 수 있음) / **문제**(그대로 제출하면 곤란한 것).
> 공식 문서 근거(2026-11-27 열람): https://docs.expo.dev/build-reference/app-versions/ , https://docs.expo.dev/build-reference/project-upload.md , https://docs.expo.dev/build-reference/easignore.md , https://docs.expo.dev/build-reference/npm-hooks/. `node_modules` 의 expo·EAS 관련 파일에는 `autoIncrement`·`appVersionSource` 설명이 없었습니다(grep 결과 없음).

## 0. 2026-11-30 점검 결과 (운영자 보고)

아래는 2026-11-30 점검에서 확인됐다고 운영자가 알려 준 내용을 옮긴 것입니다. 이 문서 작성자가 `eas` 명령을 직접 실행해 다시 본 것은 아닙니다.
- EAS 업로드 압축본에 `mobile/.npmrc` 가 들어갑니다.
- `npx expo-doctor`: 21개 검사 통과.
- `autoIncrement`: 빌드를 시작할 때 `mobile/app.json` 의 `android.versionCode` 를 4에서 5로 직접 고칩니다. 이 브랜치(main 기준)의 `app.json` 값은 아직 4 입니다(2026-12-01 확인).
- Android 서명 키는 EAS 원격에 이미 있어 새로 만들지 않고 그대로 씁니다.
- **빌드는 아직 한 번도 성공하지 못했습니다.** EAS 무료 플랜의 월 빌드 횟수를 모두 썼기 때문입니다. 따라서 빌드 서버의 `npm ci` 통과, 산출물(aab)의 타깃 API 레벨·권한, Play 업로드는 모두 미확인입니다. 이 문서의 어떤 항목도 "빌드 성공"을 뜻하지 않습니다.

## 0-1. 2026-12-01 갱신 (운영자·에이전트 보고, `eas`·Play Console 을 이 문서 작성자가 직접 실행하지 않음)

- production 빌드가 성공했습니다: v5(`c711ecc9`) → v6(PR #79) → v7(PR #81, 빌드 `0d02b57f`). 위 0절의 "빌드는 아직 한 번도 성공하지 못했습니다"와 아래 1절 표의 '미확인' 중 **빌드 서버 `npm ci` 통과(`.npmrc`), targetSdk 36·minSdk 24, 권한 3개 확정, Play 업로드**는 이 갱신으로 해소됐습니다. `main` 의 `app.json` versionCode 는 **7**(아래 표의 "4" 표기는 작성 당시 값).
- Play 에 올라간 상태: 내부 테스트 v7 출시, 비공개 테스트 v7 검토 전송 후 같은 날 거부('Play Console Requirements' 위반, 조직 계정 필요 취지)됐으나 금융 기능 선언을 '금융 기능 없음'으로 바꿔 재전송해 게시됨(`checklist.md` 0절). 세부는 `checklist.md` 0절.
- 아직 확인하지 못한 것: 서명 키를 Play 앱 서명에 어떻게 등록했는지(Play 앱 서명 약관 동의 화면은 나오지 않았음), 실기기에서 v7 아이콘·스플래시, `slug` 정리(여전히 `economic-freedom`), iOS 설정 전부.

## 1. 항목별 판정

| 항목 | 판정 | 확인한 사실 / 근거 | 남은 일 |
|---|---|---|---|
| `mobile/.npmrc` (`legacy-peer-deps=true`) | **압축본 포함은 확인됨(2026-11-30)** | git 추적 중(`git ls-files mobile/.npmrc`), `mobile/.gitignore`·`.easignore` 어디에도 제외되지 않음. 2026-11-30 점검에서 EAS 업로드 압축본에 `mobile/.npmrc` 가 들어간 것을 확인함. 로컬에서 `mobile/` 의 `npm ci --legacy-peer-deps` 성공, 플래그 없이 `npm ci --dry-run`(`.npmrc` 적용)도 성공. **EAS 빌드 서버의 `npm ci` 가 이 파일을 읽어 통과하는지는 빌드가 성공하지 못해 확인하지 못함** | 빌드 횟수가 다시 열린 뒤 빌드 로그의 "Install dependencies" 단계에서 ERESOLVE 여부 확인. 대안(설정 파일 수정이라 이번엔 안 함): EAS 환경변수 `NPM_CONFIG_LEGACY_PEER_DEPS=true` 지정 — 효과는 **미확인** |
| `mobile/package-lock.json` | 준비됨 | 추적 중. `npm ci` 는 lock 필요 | |
| `eas.json` `cli.version` | 확인 필요 | `">= 16.0.0"`. 사용자의 `eas --version` 이 이 조건을 만족하는지는 읽지 못함 | `eas --version` |
| `appVersionSource: "local"` | 준비됨 | 버전은 `app.json` 에서 읽음. 문서: local 이면 "app version values 를 읽어 그대로 빌드" | |
| `production.autoIncrement: true` + local | **동작 확인됨(2026-11-30), 커밋 필요** | 문서는 "autoIncrement 를 쓰면 변경을 매 빌드 커밋해야 유지된다"고 함. 2026-11-30 점검에서 빌드 시작 때 `mobile/app.json` 의 `versionCode` 를 4에서 5로 직접 고치는 것을 확인함. 이 브랜치의 `app.json` 은 아직 4. 빌드가 실패해도 5가 소모되는지, 다음 시도에서 6이 되는지는 **확인하지 못함** | 빌드가 성공하면 `git diff mobile/app.json` 으로 값을 보고 **그 변경을 커밋**(다음 빌드·재현용) |
| 현재 `versionCode` | 4(`app.json`), 빌드 시작 때 5로 올라감 | `app.json` 과 `npx expo config --type public` 모두 `versionCode: 4`. 기존 앱(`kr.kimvibe.economicfreedom`)에는 versionCode 2~4 가 올라가 있음. `family.pension.plan` 은 Play 에서 새 앱이라 그 이력과 무관하게 새로 시작함(아래 4절). 로컬 `mobile/builds/economic-freedom-v4.aab` 는 옛 패키지의 빌드 | 새 앱의 첫 업로드는 5 로 가는 것이 자연스러움. Play 가 새 앱에서 versionCode 에 요구하는 하한은 문서로 **확인하지 못함** |
| 기존 `mobile/builds/*.aab` v2~v4 | 준비됨(제출 대상 아님) | `mobile/builds/` 는 `mobile/.gitignore` 의 `builds/` 로 git 미추적(`git check-ignore` 확인), 그래서 EAS 업로드에도 안 들어갈 것. 2026-09-29 v2, 10-01 v3, 10-16 v4 작성. 모두 앱 이름 변경(가족연금계획)·패키지 정책 문서 갱신 **이전** 빌드 | 제출용으로 쓰지 말고 새 production 빌드를 만들 것 |
| `production` 프로필 | 준비됨 | `android.buildType: app-bundle`, `ios.buildConfiguration: Release`, `EXPO_PUBLIC_API_BASE_URL` 지정 | |
| `EXPO_PUBLIC_API_BASE_URL` | 확정 | `preview`·`production` 둘 다 `https://family-pension-plan.vercel.app`. 최종 웹 도메인이 이 주소로 정해졌고 응답(200)도 확인됨. 빌드 시점에 번들에 박히므로 **이 값이 반영된 뒤에 스토어 빌드를 새로 만들어야 함**(이전 주소로 만든 빌드는 쓰지 말 것). `development` 프로필엔 값이 없음 | 도메인은 확정됨. 정책 요건은 아니고 **현재 구현** 때문: 앱의 설정 탭이 방침·계정 삭제 링크를 API 기본 주소에 경로를 붙여 만듦(`mobile/src/api/client.ts:16` `webUrl`, `settings.tsx:61-62`). 그래서 도메인을 바꾸면 이 링크도 같이 바뀌고, 스토어에 넣는 방침·삭제 URL 은 따로 같은 도메인으로 맞춰야 함(Play 요구는 정상 로드되는 URL) |
| `submit.production.android` | **확인 필요** | `track: "internal"` 만 있고 `serviceAccountKeyPath` 가 **없음**. 키 파일이 저장소에 없는 것은 의도적일 수 있음(비밀 키) | `eas submit` 으로 올리려면 Play 서비스 계정 키가 필요(EAS 에 등록했는지는 **미확인**). 처음 올리는 앱은 Play Console 에서 직접 올려야 할 수 있음 — 이 점은 **확인하지 못함** |
| `submit.production.ios` | **확인 필요** | 설정 없음(ascAppId 등). iOS 빌드를 만든 적이 있는지도 이 저장소에서는 알 수 없음 | iOS 를 낼 때만 필요 |
| iOS `bundleIdentifier` | 준비됨 | `family.pension.plan`. **결정됨: family.pension.plan (2026-11-27)** | 아래 패키지 ID 항목 |
| iOS `ITSAppUsesNonExemptEncryption` | 확인 필요 | `app.json` `ios.infoPlist` 에 `false`. 수출 규정 판단은 개발자 책임 | `checklist.md` B절 '수출 규정' |
| iOS `buildNumber` | **확인 필요** | `app.json` 에 없음. local 소스에서 `autoIncrement` 가 없는 `buildNumber` 를 어떻게 처리하는지 문서에 없음 | iOS 빌드 전에 `buildNumber` 를 직접 넣을지(설정 파일 수정은 사용자 결정) 판단 |
| `supportsTablet: true` | 확인 필요 | iPad 스크린샷(13인치)이 필요해짐(`checklist.md` B절). 태블릿 화면을 점검했는지는 기록 없음 | 태블릿 미지원으로 낮출지 결정 |
| `version` | 준비됨 | `1.0.0`(`app.json`, `package.json`) | |
| 이름·아이콘·적응형 아이콘·스플래시 | 준비됨(2026-12-01) | 이름 `가족연금계획`. 아이콘은 A안 '장부'(Expo 기본 템플릿 그림에서 교체): `assets/icon.png` 1024×1024, 적응형 아이콘 3종(foreground/background/monochrome, 각 1024). 스플래시는 `expo-splash-screen` 플러그인(배경 #1c1e54, `splash-icon.png`, `imageWidth` 240) | 스토어용 512 아이콘·피처 그래픽은 `store-assets/2026-12-01/a-ledger/`(`screenshots.md` 7절). 예전 `store-assets/app-icon-512*.png` 는 옛 이름이라 쓰지 않음. versionCode 6 빌드에는 예전 아이콘이 들어 있음 — 다음 빌드부터 반영 |
| `slug` | **확인 필요 / 사실상 문제 후보** | 여전히 `economic-freedom`(앱 이름 '가족연금계획'과 다름). `package.json` name 도 `economic-freedom-mobile`. 이 값이 스토어에 노출되는지, EAS 프로젝트(`projectId a374e4aa-…`)와 어긋나 문제가 되는지는 **확인하지 못함** | 바꾸면 EAS 프로젝트·딥링크에 영향이 갈 수 있어 **이번엔 수정하지 않음**. 사용자가 이름 정리 여부 결정 |
| `scheme` | 준비됨 | `economicfreedom`(앱 이름과 다르지만 동작에는 무관) | |
| 패키지 ID `family.pension.plan` | **결정됨: family.pension.plan (2026-11-27)** | 이전 값은 `kr.kimvibe.economicfreedom`. `app.json` 의 `ios.bundleIdentifier`·`android.package` 를 함께 바꿈. Play 에 앱을 한 번 올리면 패키지 이름은 바꿀 수 없으므로 **이 값으로 첫 업로드 전에 확정된 것으로 취급**. 결과는 아래 '패키지 ID 변경의 결과' 참고 | 아래 절 |
| Android 서명 키(keystore) | **EAS 원격에 이미 있고 그대로 사용(2026-11-30 점검)** | `*.jks` 는 `.gitignore` 처리. 점검에서 EAS 가 가진 키가 있어 새로 만들지 않는 것을 확인함(운영자 보고). 이 키를 Play App Signing 의 업로드 키로 어떻게 등록하는지는 **확인하지 못함** | Play Console 에서 Play App Signing 사용 여부와 업로드 키 등록 확인 |
| 타깃 API 레벨 | **확인 필요** | Expo SDK 57 / RN 0.86 기본 `targetSdk` 가 Play 요구(`checklist.md` A절)를 만족하는지 설정 파일에는 없음 | 새 production aab 를 만든 뒤 Play Console 업로드 단계 경고 또는 `bundletool` 로 확인 |
| 권한 | 준비됨 | `app.json` 에 `android.permissions` 선언 없음. 플러그인: `expo-router`, `expo-status-bar`, `expo-secure-store`, `expo-build-properties`(minify·shrink 켬) | 최종 aab 의 병합 매니페스트 권한은 빌드 후 확인 |
| `npx expo-doctor` | **준비됨** | `mobile/` 에서 실행: 21/21 checks passed(2026-11-27). 2026-11-30 점검에서도 21개 통과(운영자 보고) | |
| `.easignore` | 준비됨 | 없음 → `.gitignore` 규칙이 적용됨(문서). `builds/`·`*.jks`·`.env*.local` 은 제외됨 | |

요약: **"문제"로 단정한 항목은 없습니다.** 패키지 ID(`family.pension.plan`)와 최종 도메인(`https://family-pension-plan.vercel.app`)은 확정, `autoIncrement` 의 `app.json` 수정과 압축본의 `.npmrc` 포함은 2026-11-30 에 확인됐습니다. 빌드는 한 번도 성공하지 못했으므로 `.npmrc` 가 빌드 서버에서 통과하는지, 산출물의 타깃 API 레벨·권한, Play 업로드는 **실제 빌드로만 확인**됩니다. slug 정리는 사용자 결정입니다.

## 2. 사용자가 직접 실행할 명령 (순서대로)

이 문서 작업에서는 실행하지 않았습니다. `eas login` 이 필요한 단계는 사용자가 직접 하세요(`! eas login` 으로 이 세션에서 실행 가능).
**각 단계 앞의 `[루트]` 는 저장소 루트, `[mobile]` 은 `mobile/` 디렉터리에서 실행한다는 뜻입니다.** EAS 명령은 모두 `[mobile]` 에서 실행합니다(`eas.json`·`app.json` 이 거기 있음).

1. `[루트]` 최종 머지된 `main` 에서 시작: `git checkout main && git pull`
2. `[루트]` → `[mobile]` 이동: `cd mobile`
3. `[mobile]` 의존성·점검: `npm ci && npx expo-doctor` (`.npmrc` 가 적용되므로 플래그 불필요. 실패하면 `npm ci --legacy-peer-deps`)
4. `family.pension.plan` 은 Play 에서 새 앱이므로 기존 앱의 versionCode(2~4)와 비교하지 않음. `[mobile]` 의 `app.json` `android.versionCode`(현재 4, autoIncrement 가 5로 올림)를 확인
5. `[mobile]` `eas --version`(16 이상), `eas whoami`(로그인 확인), 안 되어 있으면 `eas login`
6. `[mobile]` 압축본 점검(선택, `.npmrc` 포함은 2026-11-30 에 확인됨): `eas build:inspect --platform android --stage archive --output ./eas-archive` 후 `ls -a ./eas-archive`(압축본 안의 `.npmrc` 위치는 출력 구조에 따름 — **미확인**). 확인 뒤 `rm -rf ./eas-archive`(git 에 올리지 않음)
7. `[mobile]` 서명 키 확인(선택): `eas credentials`(Android → production)
8. 최종 웹 도메인이 `eas.json` 의 `EXPO_PUBLIC_API_BASE_URL` 과 같은지 확인(다르면 설정 수정 후 커밋 — 사용자 결정)
9. `[mobile]` 빌드: `eas build --platform android --profile production`
10. 빌드 후 `[mobile]` 에서 `git diff app.json`(루트라면 `git diff mobile/app.json`)으로 `versionCode` 변경 확인 → 변경이 있으면 커밋·PR(2026-11-30 점검에서 4→5 수정이 관찰됨). 변경이 없으면 EAS 빌드 페이지의 번호를 `app.json` 에 직접 반영
11. 산출물(aab) 확인: Play Console 업로드 화면의 경고(타깃 API, 권한, 64비트)를 읽는다
12. 제출: Play Console 에서 **내부 테스트**에 직접 업로드하거나(서비스 계정 키가 없다면) `[mobile]` 에서 `eas submit --platform android --profile production`
13. iOS 는 별도 결정 후: `[mobile]` 에서 `eas build --platform ios --profile production`, `buildNumber`·`submit.ios` 설정 필요(위 표)

## 3. 사용자 확인 사항 (이 문서에서 판정할 수 없음)

- 기존 앱(`kr.kimvibe.economicfreedom`)에는 versionCode 2~4 가 업로드돼 있음. 새 앱 `family.pension.plan` 에는 아직 올린 것이 없음.
- 패키지 ID: **결정됨: family.pension.plan (2026-11-27)**. 아래 '패키지 ID 변경의 결과'의 확인 필요 항목은 사용자 확인 대상.
- slug 정리 여부(최종 웹 도메인은 확정).
- 서비스 계정 키·EAS 로그인 상태. EAS 무료 플랜 월 빌드 횟수가 다시 열리는 시점(또는 유료 전환 여부).

## 4. 패키지 ID 변경의 결과 (`kr.kimvibe.economicfreedom` → `family.pension.plan`)

`slug`(`economic-freedom`)·`scheme`·EAS `projectId`·`versionCode` 는 이번에 바꾸지 않았습니다(결정 안 됨). 2026-12-01 결정: Play 에서는 기존 앱과 별개의 새 앱으로 등록합니다.

| 항목 | 내용 | 근거·상태 |
|---|---|---|
| 옛 ID 로 Play 에 올린 빌드가 있을 때 | 기존 앱 `kr.kimvibe.economicfreedom` 에는 versionCode 2~4 가 업로드돼 있음(운영자 확인). Play 에서 앱의 정체성은 패키지 이름이므로 `family.pension.plan` 은 **별개의 새 앱**이 됨(기존 앱 업데이트로 이어지지 않고, 기존 설치 사용자는 새 앱으로 자동 이전되지 않음). 옛 앱의 목록·리뷰·설치 수는 이어지지 않음 | 이전 동작 설명은 일반적인 Play 동작이며 공식 문서로 **확인하지 못함**. 새 앱이므로 데이터 보안·금융 기능 선언·콘텐츠 등급 등 App content 양식을 모두 새로 작성 |
| 서명 키(keystore) | 2026-11-30 점검에서 EAS 원격에 이미 있는 Android 서명 키가 그대로 사용됨(운영자 보고). 이전 초안의 "새 ID 에는 새 keystore 가 만들어진다"는 추정은 맞지 않았음 | `eas credentials` 로 키가 어느 앱 식별자에 연결돼 있는지는 이 문서 작성자가 직접 확인하지 못함. Play App Signing 쪽 등록은 **확인하지 못함** |
| `versionCode` 제약 | 새 앱이면 Play 의 "이전에 올린 최댓값보다 커야 한다"는 제약이 새로 시작됨(옛 ID 의 이력에는 영향 없음). `autoIncrement` 는 빌드 시작 때 4를 5로 올림(2026-11-30 관찰) | 새 앱에서 Play 가 요구하는 하한은 문서로 **확인하지 못함**. 첫 업로드 성공 전에는 확정할 수 없음 |
| iOS | `bundleIdentifier` 도 같이 바뀜. 옛 번들 ID 로 App Store Connect 앱을 만들었는지는 이 저장소에서 알 수 없음. 만들었다면 별개의 새 앱 | **확인 필요** |
| 코드·딥링크 | 저장소 코드에서 옛 ID 를 참조하는 곳은 `mobile/app.json` 뿐이었음(`scheme` 은 별개 값이라 유지). 서버·Google OAuth 등 외부 설정에 옛 ID 가 등록돼 있는지는 저장소에서 알 수 없음 | 외부 설정은 **확인 필요**(예: Google Cloud 안드로이드 OAuth 클라이언트가 있다면 패키지명·SHA-1 재등록) |


## 첫 production 빌드와 Play Console 상태 (2026-12-01, 운영자 보고)

- EAS production 빌드 성공: 빌드 ID `c711ecc9-842c-419b-8afe-2521efd2563b`, versionCode 5, targetSdk 36, minSdk 24.
- Play Console 에 새 앱(`family.pension.plan`)을 만들었음(임시). 내부 테스트 트랙에 versionCode 5 가 임시 버전으로 올라가 있으나 **출시하지 않음**(권한 9개 중 앱이 쓰지 않는 것이 있어 정리 후 재빌드, `data-safety.md` 1-1절). 다음 빌드는 autoIncrement 로 6 이 됨(`app.json` 의 versionCode 는 이 PR 에서 건드리지 않음).
- **2026-12-01 이후 경과**: 위 versionCode 5 는 끝내 출시하지 않았고(비활성), 6(쓰지 않는 권한 제거, #79)과 7(아이콘 A안·스플래시, #81)로 갔습니다. Play 가 v6·v7 에서 잡은 권한은 `INTERNET`, `com.android.vending.CHECK_LICENSE`, `family.pension.plan.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` 3개입니다. 내부 테스트에 v7 출시(오후 1:36), 비공개 테스트(Alpha, 대한민국만)에 v7 지정 후 검토 전송(오후 2:21, 같은 날 거부됨 — `checklist.md` 0절 ⚠).
- Play Console 타겟층 설문은 '앱 액세스'(로그인 세부정보)를 먼저 채워야 열림.
- 앱 액세스 안내문 입력란은 500자 제한(`review-notes.md` 2절).
