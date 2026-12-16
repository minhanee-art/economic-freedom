"use client";

import { useState } from "react";
import { InfoTip } from "@/components/ui/info-tip";
import { LazyPnLAreaChart } from "./lazy";
import { PNL_RANGES, sliceRange, type PnlPoint, type PnlRange } from "./pnl-range";

/**
 * "투입 vs 평가 추이" 카드: 제목 · 기간 선택 · 차트. today 는 data 를 만들 때 쓴 날짜와 같아야 한다.
 * todayOmitted: 환율이 없어 오늘 점을 넣지 않았다(buildChartData 에 current = null) — 차트는 마지막 기록일에서 끝난다.
 */
export function PnlTrendCard({
  data,
  hasForeign,
  today,
  todayOmitted = false,
  noPurchases = false,
}: {
  data: PnlPoint[];
  hasForeign: boolean;
  today: string;
  todayOmitted?: boolean;
  /** 매수 기록이 0건(보유 직접 입력) — 누적 투입은 오늘 원가뿐 */
  noPurchases?: boolean;
}) {
  // 과거(오늘 전) 평가 기록이 하나도 없으면 평가금액은 오늘 값뿐이다
  const noSnapshots = !data.some((p) => p.value !== null && p.date < today);
  const [range, setRange] = useState<PnlRange>("all");
  // 선 그리기 애니메이션은 처음 한 번만. 기간을 바꾼 뒤에는 크로스헤어가 선보다 먼저 보이지 않게 바로 그린다
  const [changed, setChanged] = useState(false);

  return (
    <div className="border border-hairline dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 shadow-card transition-shadow hover:shadow-float">
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-base font-bold tracking-tight text-ink">
          투입 vs 평가 추이
          <InfoTip label="추이 차트 설명" align="start">
            {/* 1~3문장: 선 읽는 법(데이터 상태별) · 차이 기준(과 마지막 점) · 외화/오늘 값 안내 */}
            {noPurchases
              ? "매수 기록이 없어 누적 투입은 오늘 원가 한 점뿐이고, "
              : "누적 투입은 매수 기록을 더한 값이라 매수한 날에만 오르고, "}
            {noSnapshots
              ? todayOmitted
                ? "과거 평가 기록이 아직 없어 평가금액 선이 없습니다."
                : "과거 평가 기록이 아직 없어 평가금액은 오늘 값 한 점뿐입니다."
              : "평가금액은 평가를 기록한 날의 값이며 그 사이 직선은 실제 기록이 아닙니다(기록 없는 날은 ‘기록 없음’)."}{" "}
            {todayOmitted
              ? "차이는 누적 투입이 아니라 그날 기록한 원가 기준입니다. 지금은 환율이 없는 외화 보유가 있어 오늘 값을 그리지 않았고, 차트는 마지막 기록일에서 끝납니다."
              : "차이는 누적 투입이 아니라 그날 기록한 원가 기준이고, 마지막 점은 지금의 총 투입금액과 현재 평가금액입니다."}
            {hasForeign &&
              !todayOmitted &&
              " 외화 매수 기록은 원화 투입액이 없어 과거 누적 투입에서 빠지고, 환율이 빠진 날의 평가 기록은 쓰지 않습니다."}
          </InfoTip>
        </h2>
        <div role="group" aria-label="차트 기간" className="flex flex-wrap gap-1">
          {PNL_RANGES.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={range === option.value}
              onClick={() => {
                setRange(option.value);
                setChanged(true);
              }}
              className={`border px-2 py-1 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${
                range === option.value
                  ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950"
                  : "border-zinc-200 bg-white text-zinc-500 hover:border-indigo-200 hover:text-indigo-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
      {/* 기간을 바꾸면 고른 점을 버리도록 key 로 다시 만든다 */}
      <LazyPnLAreaChart
        key={range}
        data={sliceRange(data, range, today)}
        animate={!changed}
        omittedToday={todayOmitted ? today : undefined}
        noPurchases={noPurchases}
        noSnapshots={noSnapshots}
      />
    </div>
  );
}
