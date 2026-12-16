"use client";

import { useEffect, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  ResponsiveContainer,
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
import { dateToTime, formatTick, moveIndex, nearestIndex, pointDifference, recordDotRadius, timeTicks, type PnlPoint } from "./pnl-range";
import { usePrefersReducedMotion } from "./use-reduced-motion";

const TICK = { fontSize: 12, fill: "#5f6f88" };
// 평가금액 선 색은 currentColor — 감싼 요소의 글자색(VALUE_COLOR_CLASS)을 따른다.
// 다크 모드는 카드 배경(zinc-900) 대비 3:1 을 넘는 밝은 브랜드 색(brand-soft #665efd, 3.87:1; brand 는 2.86:1)을 쓴다
const VALUE_COLOR = "currentColor";
const VALUE_COLOR_CLASS = "text-brand dark:text-brand-soft";
const NO_RECORD = "기록 없음";

const amount = (v: number | null) => (v === null ? NO_RECORD : formatKRW(v));

/** 평가금액 − 그날 원가(pointDifference). 평가 기록이 없는 날은 null(직선으로 이은 값으로 계산하지 않는다) */
function difference(p: PnlPoint): string | null {
  const d = pointDifference(p);
  if (!d) return null;
  return d.pct === null ? formatPnlKRW(d.diff) : `${formatPnlKRW(d.diff)} (${formatPercent(d.pct)})`;
}

/**
 * 차이의 기준 원가가 누적 투입 선 높이와 다를 때만 그 원가(같으면 null — 같은 금액을 두 번 보이지 않는다).
 * 매도·보유 직접 수정·외화 매수가 있으면 스냅샷 원가가 매수 기록 누적과 달라진다.
 */
function separateCost(p: PnlPoint): number | null {
  const d = pointDifference(p);
  return d && d.base !== p.invested ? d.base : null;
}

/** 키보드로 옮길 때 화면 낭독기가 읽을 한 줄 — 고정 줄과 같은 값 */
function describe(p: PnlPoint): string {
  const diff = difference(p);
  const cost = separateCost(p);
  return (
    `${p.date}, 누적 투입 ${amount(p.invested)}, 평가금액 ${amount(p.value)}` +
    `${cost === null ? "" : `, 그날 원가 ${formatKRW(cost)}`}${diff === null ? "" : `, 차이 ${diff}`}`
  );
}

/**
 * 범례: 색 말고도 선 모양(점선 계단 / 실선 + 점)으로 구별한다.
 * investedLine = false: 누적 투입 값이 한 점뿐(매수 기록 없이 보유를 직접 입력한 계좌 — 오늘 원가만)이라 선 대신 점.
 */
function PnlLegend({ investedLine, valueDots }: { investedLine: boolean; valueDots: boolean }) {
  return (
    <ul className="mt-1 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-ink-mute">
      <li className="flex items-center gap-1.5">
        <svg width="22" height="10" aria-hidden="true">
          {investedLine ? (
            <path d="M1 8 H10 V2 H21" fill="none" stroke={CHART_MUTED} strokeWidth="2" strokeDasharray="4 2" />
          ) : (
            <circle cx="11" cy="5" r="3" fill={CHART_MUTED} stroke="var(--surface)" strokeWidth="1" />
          )}
        </svg>
        {investedLine ? "누적 투입(매수 기록)" : "누적 투입(매수 기록 없음 · 오늘 원가만)"}
      </li>
      <li className="flex items-center gap-1.5">
        <svg width="22" height="10" aria-hidden="true" className={VALUE_COLOR_CLASS}>
          <path d="M1 8 L21 2" fill="none" stroke={VALUE_COLOR} strokeWidth="2" />
          {valueDots && <circle cx="11" cy="5" r="3" fill={VALUE_COLOR} stroke="var(--surface)" strokeWidth="1" />}
        </svg>
        {/* 점을 생략했을 때 "점이 기록일"이라고 말하지 않는다 */}
        {valueDots ? "평가금액(점: 기록한 날, 그 사이는 직선)" : "평가금액(기록한 날을 직선으로 이음 · 촘촘해 점 생략)"}
      </li>
    </ul>
  );
}

/** 그림 영역 폭을 부모에 알린다(기록일 점 크기를 화면 밀도로 정하는 데 쓴다) */
function PlotWidthProbe({ onWidth }: { onWidth: (width: number) => void }) {
  const width = usePlotArea()?.width;
  useEffect(() => {
    if (width !== undefined) onWidth(width);
  }, [width, onWidth]);
  return null;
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
/** omittedToday·noPurchases·noSnapshots: 데이터 상태(낭독 요약에만 쓴다, chart-summary 의 PnlTrendState) */
export function PnLAreaChart({
  data,
  animate = true,
  omittedToday,
  noPurchases = false,
  noSnapshots = false,
}: {
  data: PnlPoint[];
  animate?: boolean;
  omittedToday?: string;
  noPurchases?: boolean;
  noSnapshots?: boolean;
}) {
  const reduceMotion = usePrefersReducedMotion();
  const animated = animate && !reduceMotion;
  // 마우스로 누른 뒤의 포커스는 테두리를 숨기고, 키를 누르면 다시 보인다(:focus-visible 은 스크립트 포커스에 첫 클릭부터 켜질 수 있다)
  const [pointerFocus, setPointerFocus] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [plotWidth, setPlotWidth] = useState(0);

  // line: 평가금액 선을 그리는 값. 기록한 날의 값(또는 기간 첫 점의 edge)만 있고, 나머지 날은 비워 직선으로 잇는다
  const points = data.map((p) => ({ ...p, time: dateToTime(p.date), line: p.value ?? p.edge ?? null }));
  const times = points.map((p) => p.time);
  const first = times[0] ?? 0;
  const last = times[times.length - 1] ?? 0;
  const active = selected !== null && selected < points.length ? points[selected] : null;
  const shown = active ?? points[points.length - 1];
  // 크로스헤어는 그날 실제 값이 있는 선 위에 둔다: 평가 기록이 있으면 평가금액, 없으면 누적 투입
  const activeY = active ? (active.value ?? active.invested) : null;
  const activeOnValue = active?.value != null;
  // 기록일 점 크기는 화면 밀도로 정한다: 촘촘하면 작게, 겹쳐 덩어리가 되면 생략(0). 고른 날의 크로스헤어 점은 언제나 보인다
  const dotRadius = recordDotRadius(
    points.filter((p) => p.value !== null).map((p) => p.time),
    first,
    last,
    plotWidth
  );
  const shownDiff = shown ? difference(shown) : null;
  // 누적 투입 값이 한 점뿐이면 선이 그려지지 않으므로 점으로 보인다
  const investedLine = points.filter((p) => p.invested !== null).length >= 2;
  const shownCost = shown ? separateCost(shown) : null;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    setPointerFocus(false);
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const next = moveIndex(active ? selected : null, event.key, points.length);
    if (next === undefined) return;
    event.preventDefault();
    setSelected(next);
    const p = points[next ?? points.length - 1];
    if (!p) return;
    setAnnouncement(`${next === null ? "선택 해제. " : ""}${describe(p)}`);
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
            { label: "누적 투입", value: amount(shown.invested), tone: shown.invested === null ? "text-ink-mute" : undefined },
            { label: "평가금액", value: amount(shown.value), tone: shown.value === null ? "text-ink-mute" : undefined },
            {
              // 기준 원가가 누적 투입과 다를 때만 라벨에 그 원가를 붙인다
              label: shownCost === null ? "차이" : `차이 · 원가 ${formatKRW(shownCost)}`,
              value: shownDiff ?? "—",
              tone: shownDiff === null ? "text-ink-mute" : pnlTextClass(pointDifference(shown)?.diff ?? 0),
            },
          ].map((item) => (
            // 폭이 모자라면 라벨(dt)만 줄어들며 말줄임하고 값(dd)은 끝까지 보인다(shrink-0).
            // 값이 칸 폭보다 긴 극단 경우에만 값도 칸 폭(max-w-full)에서 말줄임한다. 전체 문구는 각각 title 로 둔다.
            // 라벨과의 간격은 gap 대신 값의 pl-2 로 둔다 — gap 이면 값이 칸 폭을 다 차지할 때 간격만큼 칸 밖으로 넘친다
            <div key={item.label} className="flex h-6 min-w-0 items-center justify-between md:h-auto md:flex-col md:items-start">
              <dt className="min-w-0 truncate text-ink-mute md:max-w-full" title={item.label}>
                {item.label}
              </dt>
              <dd
                className={cn("max-w-full shrink-0 truncate pl-2 text-sm font-semibold tabular-nums md:pl-0", item.tone ?? "text-ink")}
                title={item.value}
              >
                {item.value}
              </dd>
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
        aria-label={pnlTrendSummary(data, { omittedToday, noPurchases, noSnapshots })}
        aria-roledescription="추이 차트"
        aria-keyshortcuts="ArrowLeft ArrowRight Home End Escape"
        data-animated={animated}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        onMouseDown={onMouseDown}
        // touch-pan-y: 세로 스크롤은 브라우저에 맡기고 가로 끌기만 차트가 받는다
        className={cn(
          "h-55 touch-pan-y select-none **:outline-none",
          VALUE_COLOR_CLASS,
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
            {/* 누적 투입: 회색 점선 계단(매수한 날에만 오른다, 채움 없음) */}
            <Area
              type="stepAfter"
              dataKey="invested"
              name="누적 투입"
              stroke={CHART_MUTED}
              strokeWidth={2}
              strokeDasharray="5 3"
              fill="none"
              dot={
                investedLine
                  ? false
                  : (props) =>
                      props.payload?.invested != null && props.cx != null && props.cy != null ? (
                        <circle
                          key={`invested-dot-${props.index}`}
                          data-testid="pnl-invested-dot"
                          cx={props.cx}
                          cy={props.cy}
                          r={4}
                          fill={CHART_MUTED}
                          stroke="var(--surface)"
                          strokeWidth={1}
                        />
                      ) : null
              }
              activeDot={false}
              isAnimationActive={animated}
            />
            {/* 평가금액: 기록한 날을 점으로 찍고 그 사이는 직선(connectNulls). 첫 기록 전은 그리지 않는다 */}
            <Area
              type="linear"
              dataKey="line"
              name="평가금액"
              stroke={VALUE_COLOR}
              strokeWidth={2}
              fill={VALUE_COLOR}
              fillOpacity={0.12}
              connectNulls
              dot={(props) =>
                dotRadius > 0 && props.payload?.value != null && props.cx != null && props.cy != null ? (
                  <circle
                    key={`value-dot-${props.index}`}
                    className="recharts-area-dot"
                    data-testid="pnl-value-dot"
                    cx={props.cx}
                    cy={props.cy}
                    r={dotRadius}
                    fill={VALUE_COLOR}
                    stroke="var(--surface)"
                    strokeWidth={1}
                  />
                ) : null
              }
              activeDot={false}
              isAnimationActive={animated}
            />
            {active && <ReferenceLine x={active.time} stroke="var(--ink-mute)" strokeDasharray="3 3" />}
            {active && activeY !== null && <ReferenceLine y={activeY} stroke="var(--ink-mute)" strokeDasharray="3 3" />}
            {active && activeY !== null && (
              <ReferenceDot
                x={active.time}
                y={activeY}
                r={5}
                fill={activeOnValue ? VALUE_COLOR : CHART_MUTED}
                stroke="var(--surface)"
                strokeWidth={2}
              />
            )}
            <PlotWidthProbe onWidth={setPlotWidth} />
            <PointerArea times={times} onPick={setSelected} onLeave={() => setSelected(null)} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <PnlLegend investedLine={investedLine} valueDots={dotRadius > 0} />
    </div>
  );
}
