// 설정 탭들이 함께 쓰는 도구와 입력칸 모양.
import type { ConfirmOptions } from "@/components/dashboard/confirm-dialog";

/** 표시 이름을 저장하면 window 에 보내는 이벤트(detail = 새 이름 또는 null). 헤더가 듣고 이름을 바꾼다. */
export const DISPLAY_NAME_EVENT = "settings:display-name-saved";

export type SettingsError = { message: string; retry?: () => void };

export interface SettingsTools {
  /** 화면 오른쪽 위 저장 알림 한 줄(2초). role=status 로 읽힌다. */
  flash: (message: string) => void;
  /** 화면 위 InlineError(role=alert). null 이면 닫는다. */
  showError: (error: SettingsError | null) => void;
  /** 삭제 확인 대화상자(useConfirmDialog). */
  confirm: (options: ConfirmOptions) => Promise<boolean>;
}

/** 설정 패널 한 장 — globals.css 의 공통 유틸리티(DESIGN.md 'Component Tokens'). */
export const panelClass = "panel panel-pad space-y-3";

/** 일반 입력칸. */
export const inputClass = "field";

/** 보조 버튼. */
export const secondaryButtonClass = "btn btn-secondary";
