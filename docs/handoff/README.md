# minhanee-art/economic-freedom 인수인계

- Canonical repository: [minhanee-art/economic-freedom](https://github.com/minhanee-art/economic-freedom)
- 기본 브랜치: `main`
- 초기 자료 확인 시각: `2026-12-18T15:29:42+00:00`
- 확인한 기본 브랜치 commit: `a83e4a5e06a97710a9bc3478f0d9c07c915dbfe7`
- 이 문서는 확인 시점 snapshot이다. 현재 GitHub 상태를 매 세션 다시 확인한다.
- 시작 기록: [공통 구성 세션](sessions/20261218T152000Z-hermes-macserver-continuity-bootstrap.md)

## 시작할 때

1. `git rev-parse --show-toplevel`, `git status --short --branch`, `git rev-parse HEAD`로 실제 경로와 작업 상태를 확인한다. 원격 URL은 로컬에서 확인하되 자격 증명 포함 URL은 노트에 복사하지 않는다.
2. 아래 저장소 identity와 `gh repo view <owner/repo> --json nameWithOwner,defaultBranchRef`를 대조한다. `gh pr list --repo <owner/repo> --state open`으로 병렬 작업을 확인한다.
3. 이 파일, 작업 관련 기존 노트, `sessions/`의 관련 세션을 읽는다. 파일명 최신순만 믿지 말고 기록의 branch/commit/PR을 GitHub 실제 상태와 비교한다. `gh pr view <번호> --repo <owner/repo> --json state,mergedAt,headRefOid,baseRefName`으로 재확인한다.
4. 기존 checkout의 dirty/untracked 파일을 보존한다. dirty checkout에서 pull/switch/reset/stash/clean을 하지 않는다. 검증된 단일 GitHub URL의 기본 브랜치를 fetch하고 `git worktree add -b <새브랜치> <새폴더> FETCH_HEAD`로 격리한다. 같은 파일에 여러 세션이 쓰지 않도록 소유권을 나눈다.
5. 목표와 확인한 상태, 이어받은 노트 경로를 짧게 알린다. 기록이 없거나 오래됐으면 그 사실부터 밝힌다. 프로젝트 코드 지침은 기존 AGENTS/CLAUDE와 작업 영역 지침을 계속 따른다.

## 끝나기 전에

1. [템플릿](TEMPLATE.md)을 새 파일 `sessions/<YYYYMMDDTHHMMSSZ>-<agent>-<host>-<random-id>.md`로 복사한다. UUID 등 고유 ID를 사용한다. 이미 발행한 타 세션의 노트, README, 공용 latest 파일에는 세션 상태를 덮어쓰거나 병렬 append하지 않는다.
2. 수행 내용, 결정 이유, 현재 branch/HEAD, 실제 검증 명령과 결과, 미완료·차단·다음 행동을 기록한다. 구현과 검증, PR 생성과 병합/배포를 구분한다. 앱 빌드가 필요 없는 문서 작업이면 Markdown 링크/내용 검사로 검증 범위를 명시한다. 미실행 빌드를 통과로 쓰지 않는다.
3. 자기 파일만 명시적으로 stage하고 검증한 작업 브랜치만 단일 URL로 push한다. PR은 아래 identity를 명시하여 만든다. 다중 push URL이 있는 origin으로 무조건 push하지 않는다.
4. main/master 직접 push, agent merge, 자동 배포는 하지 않는다. 병합은 사람이 한다. PR URL과 head SHA를 API로 읽어 실제 열린 상태를 확인한 뒤 인계한다. 사람이 나중에 병합해도 배포 완료는 별도 확인한다.
5. 세션 노트는 관련 작업 PR에 포함한다. PR을 만들지 못하면 로컬 note 경로/branch와 차단 이유를 보고한다. 공유 인덱스는 `git log -- docs/handoff/sessions`와 PR 목록으로 탐색하므로 매번 README를 수정할 필요가 없다.

## GitHub와 Obsidian

GitHub의 이 디렉터리가 프로젝트 연속성 기록의 기준이다. 기존 기능별 context-notes/날짜별 handover도 아래 링크에서 이어 읽는다. 별도 세션을 만들 때 참조한 기존 노트의 상대 링크를 남기며 원본 기록을 옮기거나 삭제하지 않는다.

Obsidian에는 프로젝트 링크와 확인 시각, 기준 commit/PR, 미병합 여부를 둔다. 사본을 읽은 뒤 항상 GitHub 현재 상태를 재확인한다. 자동 실시간 동기화나 병합을 가정하지 않는다. vault 전체·비밀값·개인정보·인증 설정·원시 채팅 기록을 GitHub에 올리지 않는다. 동기화는 필요한 작은 노트만 대상으로 하고 로컬 저장, 원격 byte-compare, 실제 기기 화면 확인을 각각 구분한다.

보이는 위치: `01_Projects / KingTire ERP / AI 프로젝트 공통 인수인계` (Linux LiveSync vault의 링크 인덱스). 이 경로는 다른 장치의 vault 경로나 LiveSync 연결을 보증하지 않는다.

## 에이전트 연결 상태

이 저장소의 `AGENTS.md`(그리고 `@AGENTS.md`를 가져오지 않는 `CLAUDE.md`·`GEMINI.MD`)에 이 디렉터리를 먼저 읽으라는 짧은 블록을 넣었다. Codex·Antigravity·Claude Code는 이 파일을 시작 지침으로 읽는다. Hermes는 `.hermes.md`를 두면 `AGENTS.md`를 가리므로 추가하지 않았다. 자동 로드가 실제로 동작하는지는 새 세션에서 따로 확인해야 하며, 이 PR만으로 확인된 것은 아니다. Antigravity plugin 설치 명령은 사용하지 않는다.

## 기존 인수인계 자료

- [docs/handover-2026-12-15.md](../../docs/handover-2026-12-15.md)
