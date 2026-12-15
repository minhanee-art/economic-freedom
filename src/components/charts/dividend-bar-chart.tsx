"use client";

import { BarChart, Bar, XAxis, YAxis, ResponsiveContainer } from "recharts";
import { formatKRW, formatKRWAxis } from "@/lib/utils";
import { dividendSummary } from "./chart-summary";
import { BandPointerArea } from "./band-pointer-area";
import { CHART_BOX_CLASS, ChartAnnouncement, ChartReadout, useChartReadout, type ReadoutItem } from "./use-chart-readout";
import { usePrefersReducedMotion } from "./use-reduced-motion";

interface ChartData {
  month: string;
  amount: number;
}

interface DividendBarChartProps {
  data: ChartData[];
}

const TICK = { fontSize: 12, fill: "#5f6f88" };

function items(d: ChartData): ReadoutItem[] {
  return [
    { label: "월", value: d.month },
    { label: "배당금", value: formatKRW(d.amount) },
  ];
}

export function DividendBarChart({ data }: DividendBarChartProps) {
  const reduceMotion = usePrefersReducedMotion();
  const readout = useChartReadout(data.length, (i) => items(data[i]).map((x) => `${x.label} ${x.value}`).join(", "));
  const active = readout.index === null ? null : data[readout.index];

  return (
    <div>
      <ChartReadout testId="dividend-readout" items={active ? items(active) : null} hint="막대를 누르거나 방향키로 고르면 값이 보입니다" />
      <ChartAnnouncement text={readout.announcement} />
      <div
        role="application"
        tabIndex={0}
        aria-label={dividendSummary(data)}
        aria-roledescription="월별 배당 막대 차트"
        aria-keyshortcuts="ArrowLeft ArrowRight Home End Escape"
        {...readout.boxProps}
        className={`h-50 ${CHART_BOX_CLASS}`}
      >
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 1, height: 200 }}>
          <BarChart data={data} accessibilityLayer={false}>
            <XAxis dataKey="month" tick={TICK} axisLine={{ stroke: "#e3e8ee" }} tickLine={false} />
            <YAxis tick={TICK} tickFormatter={(v) => formatKRWAxis(v)} width={50} axisLine={false} tickLine={false} />
            <Bar dataKey="amount" name="배당금" fill="#533afd" isAnimationActive={!reduceMotion} />
            <BandPointerArea testId="dividend-pointer-area" count={data.length} vertical={false} selected={readout.index} onPick={readout.select} onLeave={readout.clear} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
