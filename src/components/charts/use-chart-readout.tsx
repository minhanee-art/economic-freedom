"use client";

import { useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from "react";
import { cn } from "@/lib/utils";
import { moveBand } from "./chart-readout";

export interface ReadoutItem {
  label: string;
  value: string;
}

/**
 * 범주형 차트의 값 읽기 상태. 선택은 키보드·마우스·터치가 같이 쓰고,
 * 화면 낭독기 알림은 키보드로 옮길 때만 갱신한다(마우스 이동마다 읽지 않는다).
 */
export function useChartReadout(count: number, describe: (index: number) => string) {
  const [selected, setSelected] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // 항목 수가 줄어 범위를 벗어난 선택은 표시에서만 빼지 않고 상태에서도 버린다(다시 늘어도 되살아나지 않게)
  if (selected !== null && selected >= count) {
    setSelected(null);
    setAnnouncement("");
  }
  const index = selected !== null && selected < count ? selected : null;

  // 알림도 같이 비워야, 같은 항목을 다시 골랐을 때 live 영역의 문자열이 바뀌어 낭독된다
  const clear = () => {
    setSelected(null);
    setAnnouncement("");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const next = moveBand(index, event.key, count);
    if (next === undefined) return;
    event.preventDefault();
    setSelected(next);
    setAnnouncement(next === null ? (index === null ? "" : "선택 해제") : describe(next));
  };

  // 누르면 recharts 가 tabindex="-1" 을 준 안쪽 <g> 가 포커스를 가져가므로, 차트 상자가 직접 받는다
  const onMouseDown = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
  };

  // 포커스가 차트 밖으로 나갈 때만 해제한다
  const onBlur = (event: FocusEvent<HTMLElement>) => {
    if (event.currentTarget.contains(event.relatedTarget)) return;
    clear();
  };

  return { index, select: setSelected, clear, announcement, boxProps: { onKeyDown, onMouseDown, onBlur } };
}

/** 차트 위의 고정 줄. 선택이 없어도 같은 높이를 차지해 화면이 밀리지 않는다. */
export function ChartReadout({ items, hint, testId }: { items: ReadoutItem[] | null; hint: string; testId: string }) {
  return (
    <div data-testid={testId} className="h-12 text-xs">
      {items ? (
        <dl className="grid h-full grid-flow-col auto-cols-fr content-start gap-3">
          {items.map((item) => (
            <div key={item.label} className="min-w-0">
              <dt className="text-ink-mute">{item.label}</dt>
              <dd className={cn("text-sm font-semibold tabular-nums text-ink")}>{item.value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-ink-mute">{hint}</p>
      )}
    </div>
  );
}

/** 화면 낭독기 알림 자리 */
export function ChartAnnouncement({ text }: { text: string }) {
  return (
    <p className="sr-only" aria-live="polite">
      {text}
    </p>
  );
}

export const CHART_BOX_CLASS =
  "touch-pan-y select-none **:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";
