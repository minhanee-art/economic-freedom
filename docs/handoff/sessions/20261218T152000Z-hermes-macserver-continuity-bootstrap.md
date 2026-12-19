# 공통 인수인계 구성

- 확인 시각: 2026-12-18T15:29:42+00:00
- 저장소: minhanee-art/economic-freedom
- agent / host / session-id: Hermes / macserver / continuity-bootstrap
- worktree: `/home/minhanee/worktrees/shared-ai-context-20261219/economic-freedom`
- branch: `docs/shared-ai-context-20261219`
- 기준 기본 브랜치: `main` / `a83e4a5e06a97710a9bc3478f0d9c07c915dbfe7`
- 상태: 문서 PR 준비. 자동 에이전트 연결은 승인 차단.

## 수행

새 공통 인수인계 진입점과 템플릿, 기존 추적 노트 링크를 추가했다. 기존 코드와 agent instruction, dirty checkout에는 쓰지 않았다. 이 노트는 프로젝트 기능 구현·배포 완료를 뜻하지 않는다.

## 검증 범위

준비 단계에서 GitHub identity, 기본 브랜치 API SHA와 fetch SHA 일치, 격리 worktree 생성을 확인했다. 커밋 전 상대 Markdown 링크, 변경 파일 allowlist, git diff --check를 별도로 검증한다. 의존성 설치, dev server, 앱 build/test는 수행하지 않는다.

## 다음 세션

1. 이 작업 브랜치의 PR을 GitHub에서 조회하고 문서 변경과 실제 head SHA를 확인한다. 병합은 사람만 한다.
2. AGENTS.md/CLAUDE.md와 전역 지침 수정 승인 후에만 start/end 자동 연결을 보강한다. 현재 자동 로드 검증은 미완료다.
3. 실제 다음 프로젝트 작업은 [인수인계](../README.md)의 기존 관련 노트와 현재 코드 상태를 확인한 뒤 새 worktree에서 진행한다.

비밀값이나 private vault 본문은 이 PR에 포함하지 않는다.
