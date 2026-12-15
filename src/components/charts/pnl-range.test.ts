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
import type { PurchaseRecord } from "@/types";

const TODAY = "2026-12-15";
/** 평가 기록이 없는 과거 점 */
const past = (date: string, invested: number | null): PnlPoint => ({ date, invested, value: null });
/** 평가 기록이 있는 과거 점 */
const rec = (date: string, invested: number | null, value: number): PnlPoint => ({ date, invested, value });
const now: PnlPoint = { date: TODAY, invested: 300, value: 360 };
const current = { invested: 300, value: 360 };
const buys = (...rows: [string, number | null][]) => rows.map(([date, total_spent]) => ({ date, total_spent })) as PurchaseRecord[];
const snap = (date: string, value: number, fxMissing = false) => ({ date, value, fxMissing });

test("sliceRange: 전체는 그대로", () => {
  const data = [past("2025-01-02", 100), rec("2026-11-20", 300, 310), now];
  assert.deepEqual(sliceRange(data, "all", TODAY), data);
});

test("sliceRange: 시작일보다 앞선 점이 있으면 시작일에 누적 투입 기준점(평가 기록 없음)을 넣는다", () => {
  const data = [past("2025-01-02", 100), past("2026-06-01", 200), past("2026-11-20", 300), now];
  // 시작일 앞에 평가 기록이 없으니 edge 도 없다 — 평가금액 선은 첫 기록(오늘)부터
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

test("sliceRange: 시작일과 같은 날짜의 점이 있으면 기준점을 더 넣지 않는다", () => {
  const data = [past("2026-01-02", 100), rec("2026-11-15", 200, 210), now];
  assert.deepEqual(sliceRange(data, "1m", TODAY), [rec("2026-11-15", 200, 210), now]);
});

test("sliceRange: 왼쪽 경계 — 앞뒤 평가 기록을 이은 직선의 높이를 edge 로만 붙이고 value 는 비운다", () => {
  // 2026-11-05 에 100 → 오늘(2026-12-15) 360. 시작일 11-15 는 40일 중 10일째 → 100 + 260 × 10/40 = 165
  const data = [rec("2026-11-05", 100, 100), past("2026-11-20", 300), now];
  const sliced = sliceRange(data, "1m", TODAY);
  assert.deepEqual(sliced, [{ date: "2026-11-15", invested: 100, value: null, edge: 165 }, past("2026-11-20", 300), now]);
});

test("sliceRange: 시작일에 매수만 있고 평가 기록이 없으면 그 점에 edge 를 붙인다", () => {
  const data = [rec("2026-11-05", 100, 100), past("2026-11-15", 200), rec("2026-11-25", 200, 300)];
  assert.deepEqual(sliceRange(data, "1m", TODAY), [{ ...past("2026-11-15", 200), edge: 200 }, rec("2026-11-25", 200, 300)]);
});

test("sliceRange: 첫 기록이 기간 안이면 edge 없이 그 기록부터 선이 시작한다", () => {
  const data = [past("2026-01-02", 100), rec("2026-12-01", 100, 120), now];
  const sliced = sliceRange(data, "1m", TODAY);
  assert.deepEqual(sliced, [past("2026-11-15", 100), rec("2026-12-01", 100, 120), now]);
  assert.equal(sliced[0].edge, undefined);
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

test("sliceRange: 같은 날짜는 마지막 점 하나", () => {
  const data = [past("2026-12-01", 100), past("2026-12-01", 200), now];
  assert.deepEqual(sliceRange(data, "all", TODAY), [past("2026-12-01", 200), now]);
});

test("buildChartData: 스냅샷이 없으면 과거는 누적 투입만, 평가금액은 오늘 한 점", () => {
  const data = buildChartData(buys(["2026-02-01", 200], ["2026-01-01", 100]), [], current, TODAY);
  assert.deepEqual(data, [past("2026-01-01", 100), past("2026-02-01", 300), now]);
  assert.deepEqual(buildChartData([], [snap("2026-01-01", 10)], current, TODAY), []);
});

test("buildChartData: 드문 스냅샷 — 매수일과 기록일을 합쳐 날짜순, 누적 투입은 계단으로 이어진다", () => {
  const data = buildChartData(
    buys(["2026-09-01", 100], ["2026-10-10", 100]),
    [snap("2026-09-17", 110), snap("2026-10-23", 230)],
    current,
    TODAY
  );
  assert.deepEqual(data, [
    past("2026-09-01", 100),
    rec("2026-09-17", 100, 110),
    past("2026-10-10", 200),
    rec("2026-10-23", 200, 230),
    now,
  ]);
});

test("buildChartData: 촘촘한 스냅샷 — 기록한 날마다 한 점, 매수일과 겹치면 한 점에 둘 다", () => {
  const days = Array.from({ length: 10 }, (_, i) => `2026-12-${String(i + 1).padStart(2, "0")}`);
  const data = buildChartData(
    buys(["2026-12-01", 100], ["2026-12-05", 50]),
    days.map((d, i) => snap(d, 100 + i)),
    current,
    TODAY
  );
  assert.equal(data.length, 11);
  assert.deepEqual(data[0], rec("2026-12-01", 100, 100));
  assert.deepEqual(data[4], rec("2026-12-05", 150, 104));
  assert.deepEqual(data[9], rec("2026-12-10", 150, 109));
  assert.ok(data.every((p) => p.value !== null));
});

test("buildChartData: 첫 스냅샷보다 앞선 매수는 평가 기록 없음, 첫 매수보다 앞선 스냅샷은 누적 투입 없음", () => {
  assert.deepEqual(buildChartData(buys(["2026-03-01", 100]), [snap("2026-09-17", 150)], current, TODAY), [
    past("2026-03-01", 100),
    rec("2026-09-17", 100, 150),
    now,
  ]);
  assert.deepEqual(buildChartData(buys(["2026-10-01", 100]), [snap("2026-09-17", 150)], current, TODAY), [
    rec("2026-09-17", null, 150),
    past("2026-10-01", 100),
    now,
  ]);
});

test("buildChartData: 오늘 스냅샷과 겹치면 오늘 점은 화면의 현재 값(current) 한 점", () => {
  const data = buildChartData(buys(["2026-12-01", 100], [TODAY, 150], [TODAY, 50]), [snap(TODAY, 999)], current, TODAY);
  assert.deepEqual(data, [past("2026-12-01", 100), now]);
});

test("buildChartData: 환율이 빠진 스냅샷(fxMissing)은 쓰지 않는다", () => {
  const data = buildChartData(
    buys(["2026-11-01", 100]),
    [snap("2026-11-10", 120), snap("2026-11-20", 80, true)],
    current,
    TODAY
  );
  assert.deepEqual(data, [past("2026-11-01", 100), rec("2026-11-10", 100, 120), now]);
});

test("buildChartData: 미래 날짜 기록·스냅샷은 오늘 뒤에 놓지 않고, 외화 기록(total_spent null)은 더하지 않는다", () => {
  const data = buildChartData(
    buys(["2026-12-01", 100], ["2026-12-03", null], ["2026-12-16", 200]),
    [snap("2026-12-16", 500)],
    current,
    TODAY
  );
  assert.deepEqual(data, [past("2026-12-01", 100), past("2026-12-03", 100), now]);
});

test("buildChartData: 원가 합계가 0 이하면 오늘 점을 붙이지 않는다", () => {
  assert.deepEqual(buildChartData(buys(["2026-12-01", 100]), [], { invested: 0, value: 0 }, TODAY), [past("2026-12-01", 100)]);
});

test("buildChartData → sliceRange: 기간을 잘라도 오늘 점은 화면의 현재 값", () => {
  const data = buildChartData(buys(["2025-01-02", 100]), [snap("2025-06-01", 90), snap("2026-12-10", 330)], current, TODAY);
  for (const range of ["1m", "3m", "6m", "1y", "all"] as const) {
    assert.deepEqual(sliceRange(data, range, TODAY).at(-1), now, range);
  }
  // 1개월: 시작일 11-15 는 2025-06-01(90) ~ 12-10(330) 직선 위
  const [head] = sliceRange(data, "1m", TODAY);
  assert.equal(head.value, null);
  assert.ok(head.edge !== undefined && head.edge > 300 && head.edge < 330);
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
