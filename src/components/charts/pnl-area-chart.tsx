"use client";

import { useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  ResponsiveContainer,
  Legend,
  ReferenceLine,
  ReferenceDot,
  usePlotArea,
  useXAxisScale,
  ZIndexLayer,
  DefaultZIndexes,
} from "recharts";
import { cn, formatKRW, formatKRWAxis, formatPercent, formatPnlKRW, pnlTextClass } from "@/lib/utils";
import { CHART_MUTED } from "@/lib/colors";
import { pnlTrendSummary } from "./chart-summary";
import { dateToTime, formatTick, moveIndex, nearestIndex, timeTicks, type PnlPoint } from "./pnl-range";
import { usePrefersReducedMotion } from "./use-reduced-motion";

const TICK = { fontSize: 12, fill: "#5f6f88" };

function difference({ invested, value }: PnlPoint): string {
  const diff = value - invested;
  return invested > 0 ? `${formatPnlKRW(diff)} (${formatPercent((diff / invested) * 100)})` : formatPnlKRW(diff);
}

/** 그림 영역을 덮는 투명 판: 포인터 x 에 가장 가까운 점을 고른다. */
function PointerArea({ times, onPick, onLeave }: { times: number[]; onPick: (index: number) => void; onLeave: () => void }) {
  const plot = usePlotArea();
  const scale = useXAxisScale();
  if (!plot || !scale) return null;

  const pick = (event: PointerEvent<SVGRectElement>) => {
    // 화면 좌표 → SVG 좌표. 판의 화면 크기와 비교해 확대·축소(CSS transform/zoom)를 되돌린다
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const x = plot.x + ((event.clientX - rect.left) / rect.width) * plot.width;
    const index = nearestIndex(times.map((t) => scale(t) ?? 0), x);
    if (index !== null) onPick(index);
  };

  // recharts 3 는 면·선을 위쪽 z 층에 따로 그려서, 기본 층의 판은 면 아래에 깔려 포인터를 못 받는다
  return (
    <ZIndexLayer zIndex={DefaultZIndexes.label + 1}>
      <rect
        data-testid="pnl-pointer-area"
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

/** data 는 날짜순, 날짜당 한 점(sliceRange 의 결과) */
export function PnLAreaChart({ data, animate = true }: { data: PnlPoint[]; animate?: boolean }) {
  const reduceMotion = usePrefersReducedMotion();
  const animated = animate && !reduceMotion;
  // 마우스로 누른 뒤의 포커스는 테두리를 숨기고, 키를 누르면 다시 보인다(:focus-visible 은 스크립트 포커스에 첫 클릭부터 켜질 수 있다)
  const [pointerFocus, setPointerFocus] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const points = data.map((p) => ({ ...p, time: dateToTime(p.date) }));
  const times = points.map((p) => p.time);
  const first = times[0] ?? 0;
  const last = times[times.length - 1] ?? 0;
  const active = selected !== null && selected < points.length ? points[selected] : null;
  const shown = active ?? points[points.length - 1];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    setPointerFocus(false);
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const next = moveIndex(active ? selected : null, event.key, points.length);
    if (next === undefined) return;
    event.preventDefault();
    setSelected(next);
    const p = points[next ?? points.length - 1];
    if (!p) return;
    setAnnouncement(
      `${next === null ? "선택 해제. " : ""}${p.date}, 누적 투입 ${formatKRW(p.invested)}, 평가금액 ${formatKRW(p.value)}, 차이 ${difference(p)}`
    );
  };

  // 누르면 recharts 가 tabindex="-1" 을 준 안쪽 <g> 가 포커스를 가져가므로, 차트가 직접 받는다
  const onMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    setPointerFocus(true);
    event.currentTarget.focus({ preventScroll: true });
  };

  // 포커스가 차트 밖으로 나갈 때만 해제한다
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget)) return;
    setPointerFocus(false);
    setSelected(null);
    setAnnouncement("");
  };

  return (
    <div>
      {/* 고정 줄: 높이를 고정해 값이 바뀌어도 차트가 밀리지 않는다 */}
      {shown && (
        <dl data-testid="pnl-readout" className="grid h-24 grid-cols-1 content-start text-xs md:h-12 md:grid-cols-4 md:gap-3">
          {[
            { label: "날짜", value: shown.date },
            { label: "누적 투입", value: formatKRW(shown.invested) },
            { label: "평가금액", value: formatKRW(shown.value) },
            { label: "차이", value: difference(shown), tone: pnlTextClass(shown.value - shown.invested) },
          ].map((item) => (
            <div key={item.label} className="flex h-6 items-center justify-between gap-2 md:h-auto md:flex-col md:items-start md:gap-0">
              <dt className="text-ink-mute">{item.label}</dt>
              <dd className={cn("whitespace-nowrap text-sm font-semibold tabular-nums", item.tone ?? "text-ink")}>{item.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {/* 화면 낭독기: 키보드로 옮길 때만 한 줄을 읽는다(마우스 이동은 읽지 않는다) */}
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
      <div
        role="application"
        tabIndex={0}
        aria-label={pnlTrendSummary(data)}
        aria-roledescription="추이 차트"
        aria-keyshortcuts="ArrowLeft ArrowRight Home End Escape"
        data-animated={animated}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        onMouseDown={onMouseDown}
        // touch-pan-y: 세로 스크롤은 브라우저에 맡기고 가로 끌기만 차트가 받는다
        className={cn(
          "h-55 touch-pan-y select-none **:outline-none",
          pointerFocus
            ? "outline-none"
            : "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        )}
      >
        {/* 첫 측정 전 기본 크기(-1)가 recharts 경고를 내므로 양수 초기값을 준다. 높이는 h-55(220px)로 고정이다 */}
        <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 1, height: 220 }}>
          <AreaChart data={points} accessibilityLayer={false} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
            <XAxis
              dataKey="time"
              type="number"
              scale="time"
              domain={["dataMin", "dataMax"]}
              ticks={timeTicks(first, last)}
              interval="preserveStartEnd"
              minTickGap={8}
              tick={TICK}
              tickFormatter={(v) => formatTick(v, first, last)}
            />
            <YAxis tick={TICK} tickFormatter={(v) => formatKRWAxis(v)} width={55} />
            <Legend wrapperStyle={{ fontSize: 12 }} formatter={(value) => <span className="text-ink-mute">{value}</span>} />
            {/* 누적 투입: 회색 점선(채움 없음), 평가금액: 브랜드 실선 + 옅은 단색 면 */}
            <Area
              type="monotone"
              dataKey="invested"
              name="누적 투입"
              stroke={CHART_MUTED}
              strokeWidth={2}
              strokeDasharray="5 3"
              fill="none"
              dot={points.length === 1}
              activeDot={false}
              isAnimationActive={animated}
            />
            <Area
              type="monotone"
              dataKey="value"
              name="평가금액"
              stroke="#533afd"
              strokeWidth={2}
              fill="#533afd"
              fillOpacity={0.12}
              dot={points.length === 1}
              activeDot={false}
              isAnimationActive={animated}
            />
            {active && <ReferenceLine x={active.time} stroke="var(--ink-mute)" strokeDasharray="3 3" />}
            {active && <ReferenceLine y={active.value} stroke="var(--ink-mute)" strokeDasharray="3 3" />}
            {active && (
              <ReferenceDot x={active.time} y={active.value} r={5} fill="#533afd" stroke="var(--surface)" strokeWidth={2} />
            )}
            <PointerArea times={times} onPick={setSelected} onLeave={() => setSelected(null)} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
