# 세션 인수인계: 남은 화면 토큰 이전과 움직임 줄이기 (오케스트레이션)

- 확인 시각: 2026-12-19T18:54:00+09:00
- 저장소: minhanee-art/economic-freedom
- agent / host / session-id: Claude Code (Fable 5.2, 지휘) / macserver / 7d3f1c9a. 구현은 herdr 하위 에이전트(Sonnet 5.5 셋, Haiku 5.5), 교차 리뷰는 gpt-6.1-sol, 화면 측정은 구현에 참여하지 않은 서브에이전트
- worktree / branch / HEAD: `worktrees/tokens-handoff` / `docs/design-tokens-handoff` / 이 노트를 담은 커밋 (기준 `f789d5e`)
- 확인한 원격 기본 브랜치 / SHA: `main` / `f789d5e` (2026-12-19T18:54+09:00)
- 상태: PR 대기 (구현 PR 4개 + 이 노트 PR)
- PR: #143, #144, #145, #146 (모두 main 대상, 서로 독립, 병합 순서 무관)
- 이전 인수인계: [디자인 시스템 정리 후 남은 작업](20261219T070824Z-claude-macserver-83d72e34.md)

## 목표와 범위

이전 노트 "남은 것과 다음 행동" 1번(남은 화면 토큰 이전)과 2번(움직임 줄이기), 그리고 측정 스크립트 화면 목록 추가를 처리했다. 3번(글자 200%·실기기), 4번(`rebalance-alert.tsx` 렌더 측정), 5번(앱 로그인 화면 빈 띠), 6번(PRODUCT.md·재검수)은 하지 않았다. 서버 로직, API, DB, `mobile/` 은 건드리지 않았다.

## 수행한 변경

- **#143** 공개 화면 6개 파일(`app/page.tsx`, `guide/public-site.tsx`, `guide/telegram-guide.tsx`, `ui/auth-form.tsx`, `not-found.tsx`, `privacy/page.tsx`). 헤더 회원가입 버튼 hover 를 `hover:bg-white/90` 로(다크에서 1.05:1 이던 것), 인증 화면 계정 전환 링크를 44x44 이상으로.
- **#144** `buy-client.tsx`, `settings/*` 5개, `portfolio/` 보조 5개, `onboarding/first-run-guide.tsx`, `ui/info-tip.tsx`. ⓘ 버튼 hover·초점 색을 `brand-ink` 로(다크 2.86:1 이던 것, 이전부터 있던 문제).
- **#145** `children/[id]/child-detail-client.tsx` 등 13개 파일. 자녀 상세 비선택 탭과 증여 유형 배지는 `bg-hairline` 위 `text-ink`.
- **#146** `globals.css` 의 reduced-motion 블록에서 `.animate-spin`·`.animate-pulse` 만 예외, `save-status.tsx` 스피너를 `animate-spin` 으로, `:root`/`.dark` 에 `color-scheme`, `DESIGN.md` Motion 한 줄, `scripts/design-check/a11y.mjs`·`web.mjs` 에 자녀 상세와 공개 화면 6개 추가(다크 패스에 `colorScheme`, goto 120초).

결정과 이유:

- 유틸리티(`btn`·`field`·`panel`)로 통째 바꾸지 않고 색만 토큰으로 옮긴 곳이 많다. 표 안·설정 폼의 h-8/h-9 입력을 `field` 로 합치면 44px 기준과 부딪혀 결정이 필요하다(#144 본문).
- `bg-hairline` 위 `text-ink-mute` 는 라이트 4.14:1 이라 쓰지 않는다. 고정색 면(`bg-white`, `bg-brand-dark`) 위에는 테마에 따라 바뀌는 hover 면(`brand-tint`)을 얹지 않는다. 둘 다 이번에 실제로 났던 회귀다.

## 실제 검증

네 브랜치를 모두 합친 점검용 worktree(`tmp/verify-tokens`, `abe1295`, push 안 함)에서 지휘 세션이 직접 실행(2026-12-19 18:10~18:20 KST):

- `npm run lint`: 오류 0, 경고 54. `npm test`: 1,419 통과, 0 실패, 260 건너뜀. `npm run build`: 통과. 병합 충돌 없음.
- 남은 수: `src/**/*.tsx` 의 `dark:` 232 → 0. `zinc-`·`indigo-` 는 배정하지 않은 4개 파일에 9곳(`dashboard/confirm-dialog.tsx` 1, `portfolio/foreign-holding-form.tsx` 2, `portfolio/rebalance-alert.tsx` 4, `compare/compare-client.tsx` 1 등)과 테스트의 검사 패턴 2곳.
- 각 PR 의 GitHub 검사(verify, Vercel)는 SUCCESS.

브라우저 측정(로컬 예시 환경, 같은 병합본):

- 첫 측정(수정 전): `web.mjs` 라이트 4폭 × 17화면, 다크 3폭 × 17화면 모두 가로 넘침 0, 12px 미만 글자 0. hover 는 1440 폭 17화면. 4.5:1 미만은 위 두 회귀와 ⓘ 버튼뿐.
- 재측정(수정 후): 저장소의 `a11y.mjs` 원본 그대로 라이트 17 + 다크 17화면 모두 낮은 대비 0, 경계 3:1 미만 0, 이름 없는 컨트롤 0, h1 1개, 제목 건너뜀 0. 자녀 상세 비선택 탭 라이트 12.63·다크 13.55, 회원가입 hover 12.72, ⓘ hover 라이트 5.86~6.19·다크 8.89~9.98, 링크 44x44·56x44, reduce 에서 저장 스피너·스켈레톤은 돌고 버튼 전환은 0.01ms, `color-scheme` 은 시스템·화면 선택 조합 네 가지 모두 맞음. `web.mjs` 7화면 × 3폭 라이트·다크 넘침 0.
- gpt-6.1-sol 교차 리뷰(읽기 전용, high): 결함 2건(위 두 회귀) 외 #144·#146 신규 결함 없음. 수정 커밋은 sol 이 다시 보지 않았고 브라우저 재측정으로만 확인했다.

확인하지 못한 것 (통과로 읽지 말 것):

- 재측정에서 hover 전수(17화면)와 market 스켈레톤은 다시 돌리지 않았다. focus-visible·비활성 상태 대비, 확인 대화상자, 온보딩, 외화 입력 폼, 가져오기 모달에 파일을 올린 뒤 화면은 보지 않았다.
- `dashboard/loading.tsx` 라우트 스켈레톤이 실제로 보이는 순간, 펼쳐진 `<select>` 목록.
- 실기기, 화면 낭독기, 키보드 순서, 글자 200% 확대.
- 병합 전 main 을 같은 환경에서 다시 재지 않았다. "이전부터 있던 것" 판단은 diff 근거다.

## 남은 것과 다음 행동

1. PR #143~#146 병합(사람). 순서는 상관없다.
2. 남은 `zinc-`·`indigo-` 9곳(위 4개 파일)과 16진 색. `rebalance-alert.tsx` 의 `var(--color-zinc-500)`·`var(--color-indigo-tint)` 는 차트 SVG 색이다.
3. 다크 대시보드 "현재 vs 목표 비중" 범례의 "목표" 색 칸이 거의 안 보인다(눈으로만 봄, 수치 없음, 차트 쪽).
4. 다크 로그인의 "또는" 구분선(`hairline`)이 매우 옅다(장식).
5. h-8/h-9 입력을 `field` 유틸리티로 합칠지 결정.
6. 이전 노트의 3~6번은 그대로 남아 있다.

측정을 다시 돌릴 때 주의:

- 예시 계정은 `E2E_SCRIPT=screenshots.mjs` 로 띄워야 만들어진다(기본 smoke 로는 없음). `mobile/` 에서 `npm ci --legacy-peer-deps` 가 먼저 필요하다. 이전 노트의 명령에는 이 둘이 빠져 있다.
- 예시 계정에는 자녀가 없어 자녀 상세는 건너뛴다. 화면에서 자녀를 하나 만든 뒤 돌린다.
- 같은 worktree 에서 HEAD 를 바꾼 뒤 다시 띄우면 dev 서버가 화면을 계속 새로고침할 수 있다. `.next/dev` 를 지우면 사라졌다(원인은 추정).

## 보존 및 공유

- herdr 칸과 하위 에이전트는 닫았고, 작업용 worktree 와 점검용 로컬 브랜치 `tmp/verify-tokens` 는 지웠다. 측정 환경의 포트 3461·3462·8461·55461 과 컨테이너는 남지 않았다.
- 다른 세션의 worktree `shared-ai-context-20261219` 는 건드리지 않았다.
- 캡처와 원본 측정 로그는 세션 임시 폴더에만 있고 저장소에 올리지 않았다.
- Obsidian 사본은 만들지 않았다.
