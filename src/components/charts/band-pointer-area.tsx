"use client";

import type { PointerEvent } from "react";
import { usePlotArea, ZIndexLayer, DefaultZIndexes } from "recharts";
import { bandIndex } from "./chart-readout";

/**
 * 막대 차트의 그림 영역을 항목 수만큼 똑같이 나눈 투명 판. 포인터 위치의 칸을 고르고, 고른 칸을 테두리로 표시한다.
 * recharts 3 은 막대를 위쪽 z 층에 따로 그려서 판을 그 위 층에 올려야 포인터를 받는다.
 */
export function BandPointerArea({
  count,
  vertical,
  selected,
  onPick,
  onLeave,
  testId,
}: {
  count: number;
  /** true 면 항목이 세로로 쌓인다(가로 막대) */
  vertical: boolean;
  selected: number | null;
  onPick: (index: number) => void;
  onLeave: () => void;
  testId: string;
}) {
  const plot = usePlotArea();
  if (!plot || count === 0) return null;

  const pick = (event: PointerEvent<SVGRectElement>) => {
    // 화면 좌표 → SVG 좌표. 판의 화면 크기와 비교해 확대·축소(CSS transform/zoom)를 되돌린다
    const rect = event.currentTarget.getBoundingClientRect();
    const length = vertical ? rect.height : rect.width;
    if (length <= 0) return;
    const ratio = vertical ? (event.clientY - rect.top) / length : (event.clientX - rect.left) / length;
    const index = vertical ? bandIndex(plot.y + ratio * plot.height, plot.y, plot.height, count) : bandIndex(plot.x + ratio * plot.width, plot.x, plot.width, count);
    if (index !== null) onPick(index);
  };

  const size = vertical ? plot.height / count : plot.width / count;

  return (
    <ZIndexLayer zIndex={DefaultZIndexes.label + 1}>
      {selected !== null && (
        <rect
          data-testid={`${testId}-selected`}
          x={vertical ? plot.x : plot.x + size * selected}
          y={vertical ? plot.y + size * selected : plot.y}
          width={vertical ? plot.width : size}
          height={vertical ? size : plot.height}
          fill="#533afd"
          fillOpacity={0.06}
          stroke="var(--ink)"
          strokeWidth={1.5}
          strokeDasharray="4 3"
          pointerEvents="none"
        />
      )}
      <rect
        data-testid={testId}
        x={plot.x}
        y={plot.y}
        width={plot.width}
        height={plot.height}
        fill="transparent"
        onPointerDown={pick}
        onPointerMove={pick}
        // 터치는 손을 떼도 고른 값이 남는다. 마우스가 벗어나거나 세로 스크롤로 넘어가면 해제.
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") onLeave();
        }}
        onPointerCancel={onLeave}
      />
    </ZIndexLayer>
  );
}
