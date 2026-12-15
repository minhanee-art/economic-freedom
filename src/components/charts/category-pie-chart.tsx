"use client";

import { PieChart, Pie, Cell, ResponsiveContainer } from "recharts";
import type { CSSProperties } from "react";
import { getCategoryColor } from "@/lib/colors";
import { formatKRW } from "@/lib/utils";
import { categorySummary } from "./chart-summary";
import { CHART_BOX_CLASS, ChartAnnouncement, ChartReadout, useChartReadout, type ReadoutItem } from "./use-chart-readout";
import { usePrefersReducedMotion } from "./use-reduced-motion";

interface PieData {
  name: string;
  value: number;
  pct: number;
}

interface CategoryPieChartProps {
  data: PieData[];
}

function items(d: PieData): ReadoutItem[] {
  return [
    { label: "자산군", value: d.name },
    { label: "비중", value: `${d.pct.toFixed(1)}%` },
    { label: "금액", value: formatKRW(d.value) },
  ];
}

export function CategoryPieChart({ data }: CategoryPieChartProps) {
  const total = data.reduce((s, d) => s + d.value, 0);
  const reduceMotion = usePrefersReducedMotion();
  const readout = useChartReadout(data.length, (i) => items(data[i]).map((x) => `${x.label} ${x.value}`).join(", "));
  const active = readout.index === null ? null : data[readout.index];

  return (
    <div>
    <ChartReadout testId="category-readout" items={active ? items(active) : null} hint="조각을 누르거나 방향키로 고르면 값이 보입니다" />
    <ChartAnnouncement text={readout.announcement} />
    <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
      <div
        className={`w-40 h-40 shrink-0 ${CHART_BOX_CLASS}`}
        role="application"
        tabIndex={0}
        aria-label={categorySummary(data)}
        aria-roledescription="자산군 파이 차트"
        aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home End Escape"
        {...readout.boxProps}
      >
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 1, height: 160 }}>
          <PieChart accessibilityLayer={false}>
            <Pie
              data={data}
              cx="50%"
              cy="50%"
              innerRadius={45}
              outerRadius={72}
              dataKey="value"
              // 안쪽 <g> 를 Tab 정지점으로 만들지 않는다: 차트 상자가 유일한 정지점이다
              rootTabIndex={-1}
              stroke="var(--surface)"
              strokeWidth={2}
              isAnimationActive={!reduceMotion}
              // 터치는 손을 떼도 남고, 마우스는 조각을 벗어나면 해제한다
              onMouseEnter={(_, i) => readout.select(i)}
              onMouseLeave={readout.clear}
              onClick={(_, i) => readout.select(i)}
              onTouchStart={(_, i) => readout.select(i)}
            >
              {data.map((entry, i) => (
                <Cell
                  key={entry.name}
                  fill={getCategoryColor(entry.name)}
                  // 고른 조각은 색과 상관없이 굵은 테두리로 구분한다
                  stroke={i === readout.index ? "var(--ink)" : "var(--surface)"}
                  strokeWidth={i === readout.index ? 3 : 2}
                />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
      </div>
      <div className="flex flex-col gap-2 text-sm">
        {data.map((d) => (
          <div key={d.name} className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="dot-bg w-3 h-3 shrink-0"
              style={{ "--dot-bg": getCategoryColor(d.name) } as CSSProperties}
            />
            <span className="text-zinc-600 dark:text-zinc-400 w-10">{d.name}</span>
            <span className="font-medium">{d.pct.toFixed(1)}%</span>
            <span className="text-zinc-500 dark:text-zinc-400 text-xs">{formatKRW(d.value)}</span>
          </div>
        ))}
        {total > 0 && (
          <div className="pt-1 border-t border-zinc-200 dark:border-zinc-700 text-xs text-zinc-500 dark:text-zinc-400">
            합계 {formatKRW(total)}
          </div>
        )}
      </div>
    </div>
    </div>
  );
}
