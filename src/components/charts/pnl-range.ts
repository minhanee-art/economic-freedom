// "투입 vs 평가 추이" 차트의 데이터 계산(순수 함수). 날짜는 모두 "YYYY-MM-DD" 문자열이고,
// 타임스탬프로 바꿀 때는 UTC 자정으로만 다뤄 시간대 때문에 하루 밀리지 않게 한다.
import type { CostBasis, Holding, PurchaseRecord } from "@/types";

export interface PnlPoint {
  date: string;
  invested: number;
  value: number;
}

export const PNL_RANGES = [
  { value: "1m", label: "1개월", months: 1 },
  { value: "3m", label: "3개월", months: 3 },
  { value: "6m", label: "6개월", months: 6 },
  { value: "1y", label: "1년", months: 12 },
  { value: "all", label: "전체", months: null },
] as const;

export type PnlRange = (typeof PNL_RANGES)[number]["value"];

const DAY = 86_400_000;

/** 차트가 쓰는 "오늘" */
export function todayString(now = new Date()): string {
  return now.toISOString().split("T")[0];
}

/** 매수 기록 기반 추이 데이터 생성 */
export function buildChartData(
  records: PurchaseRecord[],
  holdings: Holding[],
  costBases: CostBasis[],
  today = todayString()
): PnlPoint[] {
  if (records.length === 0) return [];

  // 과거 시점의 실제 시장 평가금액은 당시 시세가 없어 복원할 수 없다.
  // 따라서 과거 구간은 투입원금(원가) 기준선으로 표시하고, 실제 평가금액은
  // 아래에서 현재 시점 한 점으로만 추가한다(여기서 손익 괴리가 드러난다).
  let cumulativeCost = 0;
  const data = [...records]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((r) => {
      cumulativeCost += r.total_spent;
      return {
        date: r.date,
        invested: cumulativeCost,
        value: cumulativeCost,
      };
    });

  // 현재 시점 추가
  const currentValue = holdings.reduce(
    (s, h) => s + h.current_price * h.shares,
    0
  );
  const totalInvested = costBases.reduce((s, cb) => s + cb.total_cost, 0);

  if (totalInvested > 0) {
    const lastDate = data[data.length - 1]?.date;
    if (lastDate !== today) {
      data.push({
        date: today,
        invested: totalInvested,
        value: currentValue,
      });
    }
  }

  return data;
}

export function dateToTime(date: string): number {
  const [y, m, d] = date.slice(0, 10).split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function timeToDate(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

/** months 달 전 같은 날짜. 그 달에 없는 날이면 그 달의 말일(3월 31일의 한 달 전 = 2월 말일). */
export function monthsBefore(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m - months, 0)).getUTCDate();
  return timeToDate(Date.UTC(y, m - 1 - months, Math.min(d, lastDay)));
}

/**
 * 날짜축에 놓을 수 있게 날짜순 · 날짜당 한 점으로 정리한다(같은 날은 뒤에 온 점 = 그날의 마지막 누적값).
 * 오늘 점이 있으면 오늘보다 뒤 날짜의 점은 뺀다 — UTC "오늘"이 한국 날짜보다 하루 늦은 시간대에
 * 적은 기록이 현재 평가금액 점을 가리지 않게(그 금액은 오늘 점의 원가 합계에 이미 들어 있다).
 */
function onePointPerDate(data: PnlPoint[], today: string): PnlPoint[] {
  const hasToday = data.some((p) => p.date === today);
  const byDate = new Map<string, PnlPoint>();
  for (const p of data) {
    if (hasToday && p.date > today) continue;
    byDate.set(p.date, p);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * 기간에 보일 점들. 시작일보다 앞선 기록이 있으면 시작일에 그때까지의 누적 투입을
 * 기준점(invested = value)으로 넣는다. 시작일에 기록이 있으면 그 점이 기준점이다.
 */
export function sliceRange(data: PnlPoint[], range: PnlRange, today: string): PnlPoint[] {
  const points = onePointPerDate(data, today);
  const months = PNL_RANGES.find((r) => r.value === range)?.months ?? null;
  if (months === null) return points;

  const start = monthsBefore(today, months);
  const inside = points.filter((p) => p.date >= start);
  const previous = points[points.length - inside.length - 1];
  if (!previous || inside[0]?.date === start) return inside;
  return [{ date: start, invested: previous.invested, value: previous.invested }, ...inside];
}

/** 시간 눈금: 첫 날짜~마지막 날짜를 고르게 나눈 날짜(UTC 자정). */
export function timeTicks(first: number, last: number, count = 5): number[] {
  if (first >= last) return [first];
  const step = (last - first) / (count - 1);
  const ticks = Array.from({ length: count }, (_, i) => Math.round((first + step * i) / DAY) * DAY);
  return [...new Set(ticks)];
}

/** 범위가 1년 이하면 MM-DD, 넘으면 YY-MM */
export function formatTick(time: number, first: number, last: number): string {
  const date = timeToDate(time);
  return last - first > 366 * DAY ? date.slice(2, 7) : date.slice(5);
}

/** 화면 x 좌표에서 가장 가까운 점의 번호(점 사이 값을 만들지 않는다). */
export function nearestIndex(xs: number[], x: number): number | null {
  let best: number | null = null;
  for (let i = 0; i < xs.length; i++) {
    if (best === null || Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i;
  }
  return best;
}

/** 키보드 이동. current 가 null 이면 마지막 점에서 출발한다. 처리하지 않는 키는 undefined. */
export function moveIndex(current: number | null, key: string, length: number): number | null | undefined {
  if (key === "Escape") return null;
  if (length === 0) return undefined;
  const from = current ?? length - 1;
  if (key === "ArrowLeft") return Math.max(0, from - 1);
  if (key === "ArrowRight") return Math.min(length - 1, from + 1);
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  return undefined;
}
