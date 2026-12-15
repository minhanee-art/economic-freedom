"use client";

import { BarChart, Bar, XAxis, YAxis, ResponsiveContainer, Legend } from "recharts";
import { CHART_MUTED } from "@/lib/colors";
import { allocationSummary } from "./chart-summary";
import { BandPointerArea } from "./band-pointer-area";
import { CHART_BOX_CLASS, ChartAnnouncement, ChartReadout, useChartReadout, type ReadoutItem } from "./use-chart-readout";
import { usePrefersReducedMotion } from "./use-reduced-motion";

interface BarData {
  name: string;
  current: number;
  target: number;
}

interface AllocationBarChartProps {
  data: BarData[];
}

const TICK = { fontSize: 12, fill: "#5f6f88" };

const pct = (v: number) => `${Number(v).toFixed(1)}%`;

function items(d: BarData): ReadoutItem[] {
  return [
    { label: "항목", value: d.name },
    { label: "현재", value: pct(d.current) },
    { label: "목표", value: pct(d.target) },
  ];
}

export function AllocationBarChart({ data }: AllocationBarChartProps) {
  const reduceMotion = usePrefersReducedMotion();
  const readout = useChartReadout(data.length, (i) => items(data[i]).map((x) => `${x.label} ${x.value}`).join(", "));
  const active = readout.index === null ? null : data[readout.index];

  return (
    <div>
      <ChartReadout testId="allocation-readout" items={active ? items(active) : null} hint="막대를 누르거나 방향키로 고르면 값이 보입니다" />
      <ChartAnnouncement text={readout.announcement} />
      <div
        role="application"
        tabIndex={0}
        aria-label={allocationSummary(data)}
        aria-roledescription="배분 막대 차트"
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Home End Escape"
        {...readout.boxProps}
        className={`h-50 ${CHART_BOX_CLASS}`}
      >
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 1, height: 200 }}>
          <BarChart data={data} layout="vertical" barGap={2} barSize={10} accessibilityLayer={false}>
            <XAxis type="number" domain={[0, "auto"]} unit="%" tick={TICK} />
            <YAxis type="category" dataKey="name" width={50} tick={TICK} />
            <Legend wrapperStyle={{ fontSize: 12 }} formatter={(value) => <span className="text-ink-mute">{value}</span>} />
            {/* 목표: 회색 테두리 막대(3:1 이상), 현재: 브랜드 채움 — 색과 모양 둘 다로 구분 */}
            <Bar dataKey="target" name="목표" fill="var(--hairline)" stroke={CHART_MUTED} strokeWidth={1.5} strokeDasharray="3 2" isAnimationActive={!reduceMotion} />
            <Bar dataKey="current" name="현재" fill="#533afd" isAnimationActive={!reduceMotion} />
            <BandPointerArea testId="allocation-pointer-area" count={data.length} vertical selected={readout.index} onPick={readout.select} onLeave={readout.clear} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
