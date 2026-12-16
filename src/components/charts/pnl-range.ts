// "투입 vs 평가 추이" 차트의 데이터 계산(순수 함수). 날짜는 모두 "YYYY-MM-DD" 문자열이고,
// 타임스탬프로 바꿀 때는 UTC 자정으로만 다뤄 시간대 때문에 하루 밀리지 않게 한다.
import type { PurchaseRecord } from "@/types";

export interface PnlPoint {
  date: string;
  /** 그날까지의 누적 투입(매수 기록 기준). 첫 매수 기록보다 앞선 날은 null */
  invested: number | null;
  /** 그날 기록한 평가금액(스냅샷, 오늘은 현재 평가금액). 기록이 없는 날은 null — 직선으로 이은 값을 만들지 않는다 */
  value: number | null;
  /**
   * 그날의 원가 합계 — "차이"의 기준. 기록한 날은 스냅샷에 저장된 원가(total_cost_dec), 오늘은 화면의 총 투입금액.
   * 매도·보유 직접 수정·외화 매수 때문에 매수 기록 누적(invested)과 다를 수 있다. 없으면 invested 를 기준으로 쓴다.
   */
  cost?: number;
  /**
   * 그리기 전용. 기간의 첫 점에 평가 기록이 없을 때, 앞뒤 기록을 이은 직선이 그 날짜를 지나는 높이.
   * 평가금액 선이 왼쪽 경계에서 끊기지 않게 할 뿐 화면의 값·낭독 문구로는 쓰지 않는다.
   */
  edge?: number;
}

/** 과거 평가 기록 한 줄(src/lib/portfolio-history.ts 의 ValueSnapshot 과 같은 모양) */
export interface ValueRecord {
  date: string;
  value: number;
  /** 그날 스냅샷에 저장된 원가 합계 */
  cost: number;
  fxMissing: boolean;
}

/** 한 점의 "차이" = 평가금액 − 그날 원가(cost, 없으면 누적 투입). 평가 기록이 없거나 기준이 없으면 null */
export function pointDifference(p: PnlPoint): { base: number; diff: number; pct: number | null } | null {
  const base = p.cost ?? p.invested;
  if (p.value === null || base === null) return null;
  const diff = p.value - base;
  return { base, diff, pct: base > 0 ? (diff / base) * 100 : null };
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

/**
 * 추이 데이터: 매수일과 평가 기록일을 합친 날짜마다 한 점, 마지막은 오늘 한 점.
 * - invested: 매수 기록(total_spent) 누적. 매수한 날에만 오른다(계단).
 * - value·cost: 그날의 평가 스냅샷과 그때 저장한 원가. 환율이 빠진 스냅샷(fxMissing)은 실제보다 낮은 값이라 쓰지 않는다.
 * - 오늘: current(화면에 표시된 총 투입금액·현재 평가금액)를 그대로 쓴다. 오늘 스냅샷이 있어도 current 가 이긴다.
 *   원가가 0 이어도(원가 없는 보유) 그린다. current 가 null 이면 — 환율이 없어 합계에서 빠진 외화 보유가 있어
 *   오늘 값이 실제보다 낮을 때(fxMissing 스냅샷과 같은 이유) — 오늘 점을 넣지 않고 마지막 기록일에서 끝낸다.
 * - 매수 기록이 없어도(보유 직접 입력) 스냅샷과 오늘 점은 그린다. 이때 누적 투입은 오늘 점에만 있다.
 * today 는 한국 날짜(todayKstDateKey) — sliceRange 에도 같은 값을 준다.
 */
export function buildChartData(
  records: PurchaseRecord[],
  snapshots: ValueRecord[],
  current: { invested: number; value: number } | null,
  today: string
): PnlPoint[] {
  // 같은 날 여러 건이면 그날의 마지막 누적값. 미래 날짜는 입력에서 막지만, 남아 있어도 오늘 뒤에 놓지 않는다.
  // 외화 기록은 원화 total_spent 가 없어(null) 더하지 않는다 — 오늘 점(current)에만 환산해 들어간다.
  const investedByDate = new Map<string, number>();
  let cumulative = 0;
  for (const r of [...records].sort((a, b) => a.date.localeCompare(b.date))) {
    cumulative += Number(r.total_spent ?? 0);
    if (r.date < today) investedByDate.set(r.date, cumulative);
  }
  const snapshotByDate = new Map(
    snapshots.filter((s) => !s.fxMissing && s.date < today && Number.isFinite(s.value)).map((s) => [s.date, s])
  );

  const dates = [...new Set([...investedByDate.keys(), ...snapshotByDate.keys()])].sort();
  let invested: number | null = null;
  const points: PnlPoint[] = dates.map((date) => {
    invested = investedByDate.get(date) ?? invested;
    const snapshot = snapshotByDate.get(date);
    if (!snapshot) return { date, invested, value: null };
    return Number.isFinite(snapshot.cost)
      ? { date, invested, value: snapshot.value, cost: snapshot.cost }
      : { date, invested, value: snapshot.value };
  });

  if (current === null) return points;
  return [...points, { date: today, invested: current.invested, value: current.value, cost: current.invested }];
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

/** 날짜축에 놓을 수 있게 날짜순 · 날짜당 한 점으로 정리한다(같은 날은 뒤에 온 점 = 그날의 마지막 누적값). */
function onePointPerDate(data: PnlPoint[]): PnlPoint[] {
  const byDate = new Map(data.map((p) => [p.date, p]));
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * 기간에 보일 점들. 시작일보다 앞선 점이 있으면 시작일에 그때까지의 누적 투입으로 기준점을 넣는다
 * (평가 기록은 없는 날이라 value = null). 시작일에 점이 있으면 그 점이 기준점이다.
 * 첫 점에 평가 기록이 없고 시작일 앞뒤로 기록이 있으면, 두 기록을 이은 직선의 높이를 edge 로 붙여
 * 평가금액 선이 왼쪽 경계에서 시작하게 한다.
 */
export function sliceRange(data: PnlPoint[], range: PnlRange, today: string): PnlPoint[] {
  const points = onePointPerDate(data);
  const months = PNL_RANGES.find((r) => r.value === range)?.months ?? null;
  if (months === null) return points;

  const start = monthsBefore(today, months);
  const inside = points.filter((p) => p.date >= start);
  const before = points.slice(0, points.length - inside.length);
  const previous = before[before.length - 1];
  const sliced = previous && inside[0]?.date !== start ? [{ date: start, invested: previous.invested, value: null }, ...inside] : inside;

  const head = sliced[0];
  if (!head || head.value !== null) return sliced;
  const from = before.findLast((p) => p.value !== null);
  const to = sliced.find((p) => p.value !== null);
  if (!from || !to || from.value === null || to.value === null) return sliced;
  const ratio = (dateToTime(head.date) - dateToTime(from.date)) / (dateToTime(to.date) - dateToTime(from.date));
  return [{ ...head, edge: from.value + (to.value - from.value) * ratio }, ...sliced.slice(1)];
}

/** 시간 눈금: 첫 날짜~마지막 날짜를 고르게 나눈 날짜(UTC 자정). */
export function timeTicks(first: number, last: number, count = 5): number[] {
  if (first >= last) return [first];
  const step = (last - first) / (count - 1);
  const ticks = Array.from({ length: count }, (_, i) => Math.round((first + step * i) / DAY) * DAY);
  return [...new Set(ticks)];
}

/** 범위가 약 1년(360일) 미만이면 MM-DD, 그 이상이면 YY-MM — 1년 범위의 양 끝이 같은 MM-DD 가 되지 않게 */
export function formatTick(time: number, first: number, last: number): string {
  const date = timeToDate(time);
  return last - first >= 360 * DAY ? date.slice(2, 7) : date.slice(5);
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

/**
 * 기록일 점의 반지름(px). 0 = 점을 생략하고 선만 그린다.
 * times 는 평가 기록이 있는 점의 시각(날짜순), first~last 는 가로축 범위, plotWidth 는 그림 영역 폭(px).
 * 첫 기록과 마지막 기록 사이에서 이웃한 기록일 점의 평균 화면 간격으로 정한다:
 * 점 지름(6px)+2px 이상이면 3, 1.4px 이상이면 2(작게), 그보다 좁으면 점이 겹쳐 선이 안 보이는 덩어리가 되므로 0.
 * 1.4 인 이유: 폭 320 폰의 그림 폭 약 175px 에서 오늘 점까지 센 드문 기록(약 1.45px)은 남기고, 매일 기록(약 0.46px)은 생략하려고.
 * 기준을 더 낮추면 중간 폭(약 480~530px)에서 매일 기록 점이 덩어리로 되살아난다.
 * 드문 기록(빈 날이 많은 기록)은 간격이 넓어 점이 남고, 매일 쌓인 기록을 넓은 기간으로 보면 점을 생략한다.
 */
export function recordDotRadius(times: number[], first: number, last: number, plotWidth: number): 0 | 2 | 3 {
  if (times.length < 2 || last <= first || plotWidth <= 0) return 3;
  const spacing = ((times[times.length - 1] - times[0]) / (last - first)) * plotWidth / (times.length - 1);
  if (spacing >= 8) return 3;
  if (spacing >= 1.4) return 2;
  return 0;
}
