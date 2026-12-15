import test, { before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { setupDom } from "@/test/dom";

// 실제 recharts 3.8 이 내는 눈금 DOM 에 globals.css 의 축 눈금 선택자가 맞는지 확인한다.
// jsdom 은 CSS 를 계산하지 않으므로 색 값 자체는 보지 않는다. 대신
// (1) 선택자가 실제 눈금 글자를 잡는가, (2) 눈금 글자가 인라인 style 로 fill 을 갖지 않는가
// (= CSS 규칙이 속성 fill 을 이길 수 있는가)를 확인한다.

let rtl: typeof import("@testing-library/react");
let recharts: typeof import("recharts");
let PnLAreaChart: typeof import("@/components/charts/pnl-area-chart").PnLAreaChart;

// 주석을 먼저 지워야 규칙 앞의 주석 글자가 선택자로 잘못 읽히지 않는다
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** globals.css 에서 `--ink-mute` 를 채우는 recharts 눈금 규칙의 선택자 목록을 읽는다 */
function tickSelectors(): string[] {
  const match = css.match(/([^{}]*recharts[^{}]*)\{\s*fill:\s*var\(--ink-mute\);?\s*\}/);
  assert.ok(match, "globals.css 에 recharts 눈금 fill 규칙이 있어야 한다");
  return match[1].split(",").map((s) => s.trim()).filter(Boolean);
}

const cartesianData = [
  { month: "1월", value: 10 },
  { month: "2월", value: 20 },
  { month: "3월", value: 15 },
];
const radarData = [
  { metric: "수익률", value: 60 },
  { metric: "배당", value: 40 },
  { metric: "분산", value: 80 },
];

before(async () => {
  setupDom();
  const global = globalThis as unknown as Record<string, unknown>;
  // ResponsiveContainer 가 크기를 읽도록 ResizeObserver 를 흉내 낸다(pnl-trend 테스트와 같은 방식)
  global.ResizeObserver = class {
    constructor(private callback: (entries: { contentRect: { width: number; height: number } }[]) => void) {}
    observe() {
      this.callback([{ contentRect: { width: 600, height: 220 } }]);
    }
    unobserve() {}
    disconnect() {}
  };
  rtl = await import("@testing-library/react");
  recharts = await import("recharts");
  ({ PnLAreaChart } = await import("@/components/charts/pnl-area-chart"));
});

beforeEach(() => {
  rtl.cleanup();
});

test("직교축 눈금: 글자는 tick-label 그룹 안에 있고, 옛 선택자는 아무것도 잡지 못한다", () => {
  rtl.render(
    <recharts.AreaChart width={600} height={220} data={cartesianData}>
      <recharts.XAxis dataKey="month" tick={{ fontSize: 12, fill: "#5f6f88" }} />
      <recharts.YAxis tick={{ fontSize: 12, fill: "#5f6f88" }} />
      <recharts.Area dataKey="value" />
    </recharts.AreaChart>,
  );

  const labels = document.querySelectorAll(".recharts-cartesian-axis-tick-label text");
  assert.ok(labels.length >= 3, `눈금 글자가 있어야 한다(실제 ${labels.length})`);
  // 옛 규칙(.recharts-cartesian-axis-tick text)은 선만 감싸는 그룹을 잡아 글자를 하나도 못 잡는다
  assert.equal(document.querySelectorAll(".recharts-cartesian-axis-tick text").length, 0);
  // 눈금 글자의 fill 은 속성이고 인라인 style 이 아니어야 CSS 규칙이 이긴다
  for (const text of Array.from(labels)) {
    assert.equal(text.getAttribute("fill"), "#5f6f88");
    assert.equal((text as SVGElement).style.fill, "");
  }
});

test("극좌표 눈금: 레이더 축 글자는 polar-angle-axis-tick 그룹 안에 있다", () => {
  rtl.render(
    <recharts.RadarChart width={400} height={300} data={radarData} cx={200} cy={150} outerRadius={100}>
      <recharts.PolarAngleAxis dataKey="metric" tick={{ fontSize: 12, fill: "#5f6f88" }} />
      <recharts.Radar dataKey="value" />
    </recharts.RadarChart>,
  );

  const labels = document.querySelectorAll(".recharts-polar-angle-axis-tick text");
  assert.equal(labels.length, radarData.length, "극좌표 눈금 글자 수가 항목 수와 같아야 한다");
  for (const text of Array.from(labels)) {
    assert.equal((text as SVGElement).style.fill, "");
  }
});

test("globals.css 의 눈금 선택자가 실제 차트 DOM 의 눈금 글자를 잡는다", async () => {
  rtl.render(
    <PnLAreaChart
      data={[
        { date: "2026-01-10", invested: 1_000_000, value: 1_000_000 },
        { date: "2026-12-15", invested: 2_000_000, value: 2_100_000 },
      ]}
    />,
  );
  rtl.render(
    <recharts.RadarChart width={400} height={300} data={radarData} cx={200} cy={150} outerRadius={100}>
      <recharts.PolarAngleAxis dataKey="metric" tick={{ fontSize: 12, fill: "#5f6f88" }} />
      <recharts.Radar dataKey="value" />
    </recharts.RadarChart>,
  );

  const selectors = tickSelectors();
  assert.ok(selectors.length > 0);
  for (const selector of selectors) {
    assert.ok(
      document.querySelectorAll(selector).length > 0,
      `선택자 "${selector}" 가 실제 눈금 글자를 하나도 잡지 못했다`,
    );
  }
});
