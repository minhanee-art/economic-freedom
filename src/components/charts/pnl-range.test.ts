import test from "node:test";
import assert from "node:assert/strict";

import {
  buildChartData,
  dateToTime,
  formatTick,
  monthsBefore,
  moveIndex,
  nearestIndex,
  sliceRange,
  timeTicks,
  type PnlPoint,
} from "./pnl-range";
import type { CostBasis, Holding, PurchaseRecord } from "@/types";

const TODAY = "2026-12-15";
const past = (date: string, invested: number): PnlPoint => ({ date, invested, value: invested });
const now: PnlPoint = { date: TODAY, invested: 300, value: 360 };

test("sliceRange: 전체는 그대로", () => {
  const data = [past("2025-01-02", 100), past("2026-11-20", 300), now];
  assert.deepEqual(sliceRange(data, "all", TODAY), data);
});

test("sliceRange: 시작일보다 앞선 기록이 있으면 시작일에 누적 투입 기준점을 넣는다", () => {
  const data = [past("2025-01-02", 100), past("2026-06-01", 200), past("2026-11-20", 300), now];
  assert.deepEqual(sliceRange(data, "1m", TODAY), [past("2026-11-15", 200), past("2026-11-20", 300), now]);
});

test("sliceRange: 범위 안에 기록이 없어도 기준점 + 오늘 두 점", () => {
  const data = [past("2025-01-02", 100), past("2026-01-05", 300), now];
  assert.deepEqual(sliceRange(data, "3m", TODAY), [past("2026-09-15", 300), now]);
});

test("sliceRange: 데이터가 기간보다 짧으면 있는 데이터만", () => {
  const data = [past("2026-12-01", 100), now];
  for (const range of ["1m", "3m", "6m", "1y"] as const) {
    assert.deepEqual(sliceRange(data, range, TODAY), data);
  }
});

test("sliceRange: 시작일과 같은 날짜의 기록이 있으면 기준점을 더 넣지 않는다", () => {
  const data = [past("2026-01-02", 100), past("2026-11-15", 200), now];
  assert.deepEqual(sliceRange(data, "1m", TODAY), [past("2026-11-15", 200), now]);
});

test("sliceRange: 월말 — 3월 31일의 한 달 전은 2월 말일", () => {
  assert.equal(monthsBefore("2026-03-31", 1), "2026-02-28");
  assert.equal(monthsBefore("2024-03-31", 1), "2024-02-29");
  assert.equal(monthsBefore("2024-02-29", 12), "2023-02-28");
  assert.equal(monthsBefore("2026-01-15", 1), "2025-12-15");
  assert.equal(monthsBefore("2026-12-31", 6), "2026-06-30");
  const data = [past("2026-01-02", 100), { date: "2026-03-31", invested: 100, value: 120 }];
  assert.equal(sliceRange(data, "1m", "2026-03-31")[0].date, "2026-02-28");
});

test("sliceRange: 같은 날짜는 마지막 누적값 한 점", () => {
  const data = [past("2026-12-01", 100), past("2026-12-01", 200), now];
  assert.deepEqual(sliceRange(data, "all", TODAY), [past("2026-12-01", 200), now]);
});

test("buildChartData: 오늘 기록이 여러 건이어도 마지막은 오늘의 원가 합계·평가금액 한 점", () => {
  const records = [
    { date: "2026-12-01", total_spent: 100 },
    { date: TODAY, total_spent: 150 },
    { date: TODAY, total_spent: 50 },
  ] as PurchaseRecord[];
  const holdings = [{ current_price: 180, shares: 2 }] as Holding[];
  const costBases = [{ total_cost: 300 }] as CostBasis[];
  assert.deepEqual(buildChartData(records, holdings, costBases, TODAY), [past("2026-12-01", 100), now]);
});

test("buildChartData: 미래 날짜 기록은 현재 평가금액 뒤에 놓지 않는다", () => {
  const records = [
    { date: "2026-12-01", total_spent: 100 },
    { date: "2026-12-16", total_spent: 200 },
  ] as PurchaseRecord[];
  const holdings = [{ current_price: 180, shares: 2 }] as Holding[];
  const costBases = [{ total_cost: 300 }] as CostBasis[];
  assert.deepEqual(buildChartData(records, holdings, costBases, TODAY), [past("2026-12-01", 100), now]);
});

test("buildChartData: 누적 투입과 오늘 평가금액 한 점", () => {
  const records = [
    { date: "2026-02-01", total_spent: 200 },
    { date: "2026-01-01", total_spent: 100 },
  ] as PurchaseRecord[];
  const holdings = [{ current_price: 180, shares: 2 }] as Holding[];
  const costBases = [{ total_cost: 300 }] as CostBasis[];
  assert.deepEqual(buildChartData(records, holdings, costBases, TODAY), [
    past("2026-01-01", 100),
    past("2026-02-01", 300),
    now,
  ]);
  assert.deepEqual(buildChartData([], holdings, costBases, TODAY), []);
});

test("dateToTime·눈금: UTC 기준이라 하루 밀리지 않고, 1년을 넘으면 YY-MM", () => {
  const first = dateToTime("2026-01-15");
  const last = dateToTime("2026-03-15");
  assert.equal(first, Date.UTC(2026, 0, 15));
  const ticks = timeTicks(first, last);
  assert.equal(formatTick(ticks[0], first, last), "01-15");
  assert.equal(formatTick(ticks[ticks.length - 1], first, last), "03-15");
  assert.equal(formatTick(first, dateToTime("2024-01-15"), last), "26-01");
  // 1년 범위(365일)의 양 끝은 연도가 갈린다
  const yearAgo = dateToTime("2025-12-15");
  const end = dateToTime(TODAY);
  assert.deepEqual([yearAgo, end].map((t) => formatTick(t, yearAgo, end)), ["25-12", "26-12"]);
  assert.deepEqual(timeTicks(first, first), [first]);
  assert.equal(new Set(timeTicks(first, dateToTime("2026-01-17"))).size, 3);
});

test("nearestIndex·moveIndex", () => {
  assert.equal(nearestIndex([0, 10, 100], 54), 1);
  assert.equal(nearestIndex([0, 10, 100], 56), 2);
  assert.equal(nearestIndex([], 1), null);

  assert.equal(moveIndex(null, "ArrowLeft", 3), 1);
  assert.equal(moveIndex(null, "ArrowRight", 3), 2);
  assert.equal(moveIndex(0, "ArrowLeft", 3), 0);
  assert.equal(moveIndex(1, "Home", 3), 0);
  assert.equal(moveIndex(0, "End", 3), 2);
  assert.equal(moveIndex(1, "Escape", 3), null);
  assert.equal(moveIndex(1, "a", 3), undefined);
  assert.equal(moveIndex(null, "ArrowLeft", 0), undefined);
});
