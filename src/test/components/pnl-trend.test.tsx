import test, { before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";
import type { CostBasis, Holding, PurchaseRecord } from "@/types";
import type { PnlPoint } from "@/components/charts/pnl-range";

let rtl: typeof import("@testing-library/react");
let PnLAreaChart: typeof import("@/components/charts/pnl-area-chart").PnLAreaChart;
let PnLClient: typeof import("@/app/dashboard/pnl/pnl-client").PnLClient;
let PnlTrendCard: typeof import("@/components/charts/pnl-trend-card").PnlTrendCard;
let sliceRange: typeof import("@/components/charts/pnl-range").sliceRange;

const TODAY = "2026-12-15";
const data = [
  { date: "2025-01-10", invested: 1_000_000, value: 1_000_000 },
  { date: "2026-12-01", invested: 2_000_000, value: 2_000_000 },
  { date: TODAY, invested: 3_000_000, value: 3_300_000 },
];

before(async () => {
  const dom = setupDom();
  const global = globalThis as unknown as Record<string, unknown>;
  // jsdom 은 배치를 하지 않는다. ResponsiveContainer 가 읽는 contentRect 를 줘서 SVG 를 실제로 그리게 한다
  global.ResizeObserver = class {
    constructor(private callback: (entries: { contentRect: { width: number; height: number } }[]) => void) {}
    observe() {
      this.callback([{ contentRect: { width: 600, height: 220 } }]);
    }
    unobserve() {}
    disconnect() {}
  };
  // jsdom 에는 PointerEvent 가 없어 clientX·pointerType 이 사라진다
  class PointerEventStub extends dom.window.MouseEvent {
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? "";
    }
  }
  Object.assign(dom.window, { PointerEvent: PointerEventStub });
  rtl = await import("@testing-library/react");
  ({ PnLAreaChart } = await import("@/components/charts/pnl-area-chart"));
  ({ PnlTrendCard } = await import("@/components/charts/pnl-trend-card"));
  ({ sliceRange } = await import("@/components/charts/pnl-range"));
  ({ PnLClient } = await import("@/app/dashboard/pnl/pnl-client"));
});

beforeEach(() => {
  rtl.cleanup();
});

/** PnLClient 는 오늘(한국 날짜)을 시계에서 읽는다 — 테스트가 어느 날 돌아도 TODAY 정오(KST)로 고정한다 */
async function atToday(run: () => Promise<void>) {
  mock.timers.enable({ apis: ["Date"], now: Date.parse(`${TODAY}T03:00:00Z`) });
  try {
    await run();
  } finally {
    mock.timers.reset();
  }
}

const readout = () => rtl.screen.getByTestId("pnl-readout").textContent ?? "";
const crosshair = () => document.querySelectorAll(".recharts-reference-line").length;

/** 그림 영역 판을 화면의 (100, 0)에 scale 배로 놓고, 판 안의 비율 위치로 포인터를 보낸다 */
async function drawChart(scale = 1) {
  const view = rtl.render(<PnLAreaChart data={data} />);
  const area = await rtl.screen.findByTestId("pnl-pointer-area");
  const width = Number(area.getAttribute("width")) * scale;
  assert.ok(width > 0, "그림 영역이 그려져야 한다");
  area.getBoundingClientRect = () => ({ left: 100, top: 0, width, height: 200 }) as DOMRect;
  const point = (type: "pointerDown" | "pointerMove" | "pointerLeave" | "pointerCancel", ratio: number, pointerType = "mouse") =>
    rtl.fireEvent[type](area, { clientX: 100 + width * ratio, pointerType });
  const chart = rtl.screen.getByRole("application");
  const live = () => view.container.querySelector('[aria-live="polite"]')?.textContent ?? "";
  const press = (key: string) => rtl.fireEvent.keyDown(chart, { key });
  return { ...view, area, point, chart, live, press };
}

test("PnlTrendCard: 기간 버튼을 누르면 aria-pressed 와 요약이 바뀐다", async () => {
  rtl.render(<PnlTrendCard data={data} hasForeign={false} today={TODAY} />);
  const button = (name: string) => rtl.screen.getByRole("button", { name });
  const chart = () => rtl.screen.findByRole("application");

  assert.equal(button("전체").getAttribute("aria-pressed"), "true");
  assert.match((await chart()).getAttribute("aria-label") ?? "", /2025-01-10부터 2026-12-15까지/);

  rtl.fireEvent.click(button("1개월"));
  assert.equal(button("1개월").getAttribute("aria-pressed"), "true");
  assert.equal(button("전체").getAttribute("aria-pressed"), "false");
  assert.match((await chart()).getAttribute("aria-label") ?? "", /2026-11-15부터 2026-12-15까지/);
});

test("PnLClient: 한국 시각 오전에도 데이터와 기간이 같은 한국 날짜를 쓴다", async () => {
  // UTC 2026-12-14 16:00 = KST 2026-12-15 01:00
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-14T16:00:00Z") });
  try {
    rtl.render(
      <PnLClient
        holdings={[{ id: "h1", code: "360750", name: "ETF", category: "주식", shares: 1, current_price: 3_300_000 } as Holding]}
        costBases={[{ holding_id: "h1", total_cost: 3_000_000, total_shares: 1 } as CostBasis]}
        purchaseRecords={[
          { date: "2026-01-02", total_spent: 1_000_000 },
          { date: TODAY, total_spent: 2_000_000 },
        ] as PurchaseRecord[]}
        totalDividend={0}
      />
    );
    const chart = await rtl.screen.findByRole("application");
    assert.match(chart.getAttribute("aria-label") ?? "", /2026-12-15까지.*평가금액 330만원/);
    assert.match(readout(), /2026-12-15.*▲ \+30만원/);
    rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "1개월" }));
    assert.match((await rtl.screen.findByRole("application")).getAttribute("aria-label") ?? "", /2026-11-15부터 2026-12-15까지/);
  } finally {
    mock.timers.reset();
  }
});

test("PnLAreaChart: 포인터로 가장 가까운 점을 고르고, 마우스가 벗어나면 해제한다", async () => {
  const { point } = await drawChart();
  assert.equal(crosshair(), 0);

  point("pointerMove", 0);
  assert.match(readout(), /2025-01-10/);
  assert.equal(crosshair(), 2);
  assert.equal(document.querySelectorAll(".recharts-reference-dot").length, 1);
  point("pointerMove", 0.95);
  assert.match(readout(), /2026-12-01/);
  point("pointerMove", 1);
  assert.match(readout(), /2026-12-15/);

  point("pointerLeave", 1);
  assert.equal(crosshair(), 0);
});

test("PnLAreaChart: 화면에서 확대·축소돼 그려져도 같은 점을 고른다", async () => {
  for (const scale of [0.5, 2]) {
    rtl.cleanup();
    const { point } = await drawChart(scale);
    point("pointerMove", 0.95);
    assert.match(readout(), /2026-12-01/, `scale ${scale}`);
  }
});

test("PnLAreaChart: 터치는 손을 떼도 남고, pointercancel 이면 해제한다", async () => {
  const { point } = await drawChart();
  point("pointerDown", 0, "touch");
  point("pointerLeave", 0, "touch");
  assert.match(readout(), /2025-01-10/);
  assert.equal(crosshair(), 2);

  point("pointerCancel", 0, "touch");
  assert.match(readout(), /2026-12-15/);
  assert.equal(crosshair(), 0);
});

test("PnLAreaChart: 누르면 차트가 포커스를 받고, 안쪽으로 옮겨 가도 선택이 남는다", async () => {
  const { area, chart, point, press } = await drawChart();
  point("pointerDown", 0);
  // false = preventDefault 됨(안쪽 <g> 가 포커스를 가져가지 않는다)
  assert.equal(rtl.fireEvent.mouseDown(area), false);
  assert.equal(document.activeElement, chart);
  press("ArrowRight");
  assert.match(readout(), /2026-12-01/);

  const inner = chart.querySelector<SVGGElement>('g[tabindex="-1"]');
  assert.ok(inner);
  rtl.act(() => inner.focus());
  assert.match(readout(), /2026-12-01/);
  rtl.fireEvent.keyDown(inner, { key: "ArrowLeft" });
  assert.match(readout(), /2025-01-10/);

  rtl.act(() => inner.blur());
  assert.match(readout(), /2026-12-15/);
});

test("PnLAreaChart: 고정 줄은 기본으로 마지막 점, 키보드로 옮기면 바뀐다", async () => {
  const { chart, live, press } = await drawChart();

  assert.equal(chart.getAttribute("tabindex"), "0");
  assert.match(readout(), /2026-12-15.*300만원.*330만원.*▲ \+30만원 \(\+10\.00%\)/);
  assert.equal(live(), "");

  press("ArrowLeft");
  assert.match(readout(), /2026-12-01.*200만원.*200만원.*0원 \(\+0\.00%\)/);
  assert.match(live(), /^2026-12-01, 누적 투입 200만원/);
  press("Home");
  assert.match(readout(), /2025-01-10/);
  press("ArrowRight");
  assert.match(readout(), /2026-12-01/);
  press("End");
  assert.match(readout(), /2026-12-15/);
  press("Home");
  press("Escape");
  assert.match(readout(), /2026-12-15/);
  assert.match(live(), /^선택 해제\. 2026-12-15, 누적 투입 300만원, 평가금액 330만원/);

  press("Home");
  rtl.act(() => chart.focus());
  rtl.act(() => chart.blur());
  assert.match(readout(), /2026-12-15/);
  assert.equal(live(), "");
});

test("PnLAreaChart: 첫 측정 전에도 recharts 크기 경고를 내지 않는다", async () => {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(" "));
  try {
    await drawChart();
  } finally {
    console.warn = original;
  }
  assert.deepEqual(warnings.filter((w) => w.includes("should be greater than 0")), []);
});

test("PnLAreaChart: 키보드 좌우 이동은 전체 범위의 점을 하나씩 빠짐없이 지난다", async () => {
  const dense = Array.from({ length: 40 }, (_, i) => ({
    date: i < 30 ? `2025-0${1 + Math.floor(i / 10)}-${String((i % 10) + 1).padStart(2, "0")}` : `2026-12-${String(i - 29 + 5).padStart(2, "0")}`,
    invested: 1_000_000 + i * 10_000,
    value: 1_000_000 + i * 10_000,
  }));
  rtl.render(<PnLAreaChart data={dense} />);
  const chart = await rtl.screen.findByRole("application");
  rtl.fireEvent.keyDown(chart, { key: "Home" });
  assert.match(readout(), new RegExp(dense[0].date));
  for (let i = 1; i < dense.length; i++) {
    rtl.fireEvent.keyDown(chart, { key: "ArrowRight" });
    assert.match(readout(), new RegExp(dense[i].date), `${i}번째 점`);
  }
  for (let i = dense.length - 2; i >= 0; i--) {
    rtl.fireEvent.keyDown(chart, { key: "ArrowLeft" });
    assert.match(readout(), new RegExp(dense[i].date), `${i}번째 점(되돌아가기)`);
  }
});

/** recharts 가 선 그리기 애니메이션 동안 붙이는 클립(폭이 0 → 전체로 늘어나는 사각형) */
const animationClips = () => document.querySelectorAll('clipPath[id^="animationClipPath-"]');
const curvePaths = () => [...document.querySelectorAll("path.recharts-area-curve")].map((p) => p.getAttribute("d"));

test("PnlTrendCard: 기간을 바꾼 차트는 선 그리기 애니메이션 없이 바로 최종 모양으로 그린다", async () => {
  rtl.render(<PnlTrendCard data={history} hasForeign={false} today={TODAY} />);
  const first = await rtl.screen.findByRole("application");
  await rtl.waitFor(() => assert.equal(curvePaths().length, 2));
  // 대조: 처음 그릴 때는 실제로 애니메이션한다(클립이 있고, 첫 프레임의 클립 폭은 그림 영역보다 좁다)
  assert.equal(first.getAttribute("data-animated"), "true");
  assert.equal(animationClips().length, 2);
  const plotWidth = Number(rtl.screen.getByTestId("pnl-pointer-area").getAttribute("width"));
  const clipWidth = Number(animationClips()[0].querySelector("rect")?.getAttribute("width"));
  assert.ok(clipWidth < plotWidth, `첫 프레임 클립 폭 ${clipWidth} < ${plotWidth}`);

  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "1년" }));
  const chart = await rtl.screen.findByRole("application");
  await rtl.waitFor(() => assert.equal(curvePaths().length, 2));
  assert.equal(chart.getAttribute("data-animated"), "false");
  // 전환 직후 바로: 애니메이션 클립이 없고, 선 모양이 애니메이션 없이 그린 같은 기간 차트와 같다
  assert.equal(animationClips().length, 0, "기간 전환 뒤 애니메이션 클립이 없어야 한다");
  const switched = curvePaths();

  rtl.cleanup();
  rtl.render(<PnLAreaChart data={sliceRange(history, "1y", TODAY)} animate={false} />);
  await rtl.waitFor(() => assert.equal(curvePaths().length, 2));
  assert.deepEqual(switched, curvePaths());
});

test("PnLAreaChart: 누르고 있는 동안은 포커스 테두리를 쓰지 않고, 키를 누르면 돌아온다", async () => {
  const { area, chart, press } = await drawChart();
  const ring = () => chart.className.includes("focus-visible:outline-2");
  const noOutline = () => chart.className.split(/\s+/).includes("outline-none");
  assert.equal(ring(), true);
  assert.equal(noOutline(), false);
  rtl.fireEvent.mouseDown(area);
  assert.equal(ring(), false);
  assert.equal(noOutline(), true);
  press("ArrowLeft");
  assert.equal(ring(), true);
  assert.equal(noOutline(), false);
});

// ── 과거 평가 기록(스냅샷) ─────────────────────────────────────────────

/** 매수 2건(01-10, 06-01), 평가 기록 2건(09-17, 10-23), 오늘 */
const history = [
  { date: "2026-01-10", invested: 1_000_000, value: null },
  { date: "2026-06-01", invested: 2_000_000, value: null },
  { date: "2026-09-17", invested: 2_000_000, value: 2_100_000 },
  { date: "2026-10-23", invested: 2_000_000, value: 2_400_000 },
  { date: TODAY, invested: 3_000_000, value: 3_300_000 },
];

const curve = (stroke: string) =>
  [...document.querySelectorAll<SVGPathElement>("path.recharts-area-curve")].find((p) => p.getAttribute("stroke") === stroke);
/** path d 의 꼭짓점 [x, y] 목록 */
const vertices = (path: SVGPathElement | undefined) =>
  [...(path?.getAttribute("d") ?? "").matchAll(/[ML]\s*([-\d.]+)[ ,]([-\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);

test("PnLAreaChart: 평가금액은 기록한 날만 점, 첫 기록 전에는 선이 없고 기록 사이는 직선", async () => {
  rtl.render(<PnLAreaChart data={history} animate={false} />);
  const chart = await rtl.screen.findByRole("application");
  await rtl.waitFor(() => assert.ok(curve("currentColor")));

  assert.equal(document.querySelectorAll('[data-testid="pnl-value-dot"]').length, 3);
  // 평가금액 선은 09-17 → 10-23 → 오늘 세 꼭짓점(첫 기록 전 01-10·06-01 은 그리지 않는다)
  const value = vertices(curve("currentColor"));
  assert.equal(value.length, 3);
  const pointer = rtl.screen.getByTestId("pnl-pointer-area");
  assert.ok(value[0][0] > Number(pointer.getAttribute("x")) + 100, "첫 점은 왼쪽 끝이 아니다");
  // 누적 투입은 계단: 4점 → 꼭짓점 2×5−1 = 9, 이웃 꼭짓점끼리 x 나 y 하나가 같다
  const invested = vertices(curve("#7c8696"));
  assert.equal(invested.length, 9);
  for (let i = 1; i < invested.length; i++) {
    assert.ok(invested[i][0] === invested[i - 1][0] || invested[i][1] === invested[i - 1][1], `계단 ${i}`);
  }

  assert.match(chart.getAttribute("aria-label") ?? "", /평가금액은 기록한 3일의 값이고, 그 사이는 직선으로 이었습니다/);
  assert.match(document.body.textContent ?? "", /누적 투입\(매수 기록\).*평가금액\(점: 기록한 날, 그 사이는 직선\)/);
});

test("PnLAreaChart: 기록이 없는 날을 고르면 평가금액은 '기록 없음', 크로스헤어는 누적 투입 선 위", async () => {
  rtl.render(<PnLAreaChart data={history} animate={false} />);
  const chart = await rtl.screen.findByRole("application");
  const live = () => document.querySelector('[aria-live="polite"]')?.textContent ?? "";

  rtl.fireEvent.keyDown(chart, { key: "Home" });
  assert.match(readout(), /2026-01-10.*100만원.*기록 없음.*—/);
  assert.equal(live(), "2026-01-10, 누적 투입 100만원, 평가금액 기록 없음");
  const dot = document.querySelector(".recharts-reference-dot circle, .recharts-reference-dot .recharts-dot");
  assert.equal(dot?.getAttribute("fill"), "#7c8696");

  rtl.fireEvent.keyDown(chart, { key: "ArrowRight" });
  rtl.fireEvent.keyDown(chart, { key: "ArrowRight" });
  assert.match(readout(), /2026-09-17.*200만원.*210만원.*▲ \+10만원 \(\+5\.00%\)/);
  assert.match(live(), /^2026-09-17, 누적 투입 200만원, 평가금액 210만원, 차이 ▲ \+10만원/);
  const valueDot = document.querySelector(".recharts-reference-dot circle, .recharts-reference-dot .recharts-dot");
  assert.equal(valueDot?.getAttribute("fill"), "currentColor");
});

test("PnlTrendCard: 기간을 자르면 평가금액 선은 왼쪽 경계에서 시작하지만 경계 날짜는 '기록 없음'", async () => {
  rtl.render(<PnlTrendCard data={history} hasForeign={false} today={TODAY} />);
  await rtl.screen.findByRole("application");
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "1개월" }));
  const chart = await rtl.screen.findByRole("application");
  await rtl.waitFor(() => assert.ok(curve("currentColor")));

  const left = Number(rtl.screen.getByTestId("pnl-pointer-area").getAttribute("x"));
  const value = vertices(curve("currentColor"));
  assert.ok(Math.abs(value[0][0] - left) < 0.5, `선이 왼쪽 경계(${left})에서 시작: ${value[0][0]}`);
  // 경계(11-15)는 기록이 아니라 점을 찍지 않는다 — 점은 오늘 하나
  assert.equal(document.querySelectorAll('[data-testid="pnl-value-dot"]').length, 1);
  rtl.fireEvent.keyDown(chart, { key: "Home" });
  assert.match(readout(), /2026-11-15.*200만원.*기록 없음/);
  assert.match(chart.getAttribute("aria-label") ?? "", /2026-11-15부터.*기록한 1일의 값/);
});

test("PnLClient: 스냅샷을 그리고, 마지막 점은 위 카드의 총 투입금액·현재 평가금액과 같다", async () => {
  await atToday(async () => {
    rtl.render(
      <PnLClient
        holdings={[{ id: "h1", code: "360750", name: "ETF", category: "주식", shares: 1, current_price: 3_300_000 } as Holding]}
        costBases={[{ holding_id: "h1", total_cost: 3_000_000, total_shares: 1 } as CostBasis]}
        purchaseRecords={[
          { date: "2026-01-02", total_spent: 1_000_000 },
          { date: "2026-11-02", total_spent: 2_000_000 },
        ] as PurchaseRecord[]}
        valueSnapshots={[
          { date: "2026-09-17", value: 1_100_000, cost: 1_000_000, fxMissing: false },
          { date: "2026-10-01", value: 500_000, cost: 1_000_000, fxMissing: true },
          // 매도 뒤: 스냅샷 원가(220만원)가 매수 누적(300만원)보다 작다
          { date: "2026-12-01", value: 2_500_000, cost: 2_200_000, fxMissing: false },
          { date: TODAY, value: 9_999_999, cost: 9_999_999, fxMissing: false },
        ]}
        totalDividend={0}
      />
    );
    const chart = await rtl.screen.findByRole("application");
    const live = () => document.querySelector('[aria-live="polite"]')?.textContent ?? "";
    assert.match(chart.getAttribute("aria-label") ?? "", /기록한 3일의 값.*누적 투입 300만원, 평가금액 330만원/);
    // 오늘: 화면 카드와 같은 값, 원가 = 누적 투입이라 원가를 따로 보이지 않는다
    assert.match(readout(), new RegExp(`${TODAY}.*300만원.*330만원.*차이▲ \\+30만원 \\(\\+10\\.00%\\)`));
    rtl.fireEvent.keyDown(chart, { key: "Home" });
    rtl.fireEvent.keyDown(chart, { key: "ArrowRight" });
    assert.match(readout(), /2026-09-17.*100만원.*110만원.*차이▲ \+10만원/);
    assert.doesNotMatch(readout(), /원가/);
    assert.doesNotMatch(live(), /원가/);
    rtl.fireEvent.keyDown(chart, { key: "ArrowRight" });
    assert.match(readout(), /2026-11-02.*300만원.*기록 없음.*차이—/);
    // 매도 뒤 기록일: 차이는 그날 원가(220만원) 기준이고, 그 원가를 라벨에 따로 보인다
    rtl.fireEvent.keyDown(chart, { key: "ArrowRight" });
    assert.match(readout(), /2026-12-01.*누적 투입300만원.*평가금액250만원.*차이 · 원가 220만원▲ \+30만원 \(\+13\.64%\)/);
    assert.equal(live(), "2026-12-01, 누적 투입 300만원, 평가금액 250만원, 그날 원가 220만원, 차이 ▲ +30만원 (+13.64%)");
  });
});

test("PnLAreaChart: 평가금액 색을 쓰는 곳(선·면·점·크로스헤어 점·범례)은 모두 같은 색 클래스를 따른다", async () => {
  rtl.render(<PnLAreaChart data={history} animate={false} />);
  const chart = await rtl.screen.findByRole("application");
  await rtl.waitFor(() => assert.ok(curve("currentColor")));
  rtl.fireEvent.keyDown(chart, { key: "End" });

  // 라이트 text-brand(#533afd, 예전 값 그대로), 다크 text-brand-soft(#665efd)
  const colorOwner = (el: Element) => el.closest(".text-brand");
  const area = document.querySelector('path.recharts-area-area');
  const elements = {
    선: curve("currentColor"),
    면: [...document.querySelectorAll("path.recharts-area-area")].find((p) => p.getAttribute("fill") === "currentColor"),
    "기록 점": document.querySelector('[data-testid="pnl-value-dot"]'),
    "크로스헤어 점": document.querySelector(".recharts-reference-dot circle, .recharts-reference-dot .recharts-dot"),
    "범례 선": [...document.querySelectorAll("ul svg path")].find((p) => p.getAttribute("stroke") === "currentColor"),
    "범례 점": document.querySelector("ul svg circle"),
  };
  assert.ok(area);
  for (const [name, el] of Object.entries(elements)) {
    assert.ok(el, `${name} 가 그려져야 한다`);
    assert.ok(el.getAttribute("stroke") === "currentColor" || el.getAttribute("fill") === "currentColor", `${name}: currentColor`);
    const owner = colorOwner(el);
    assert.ok(owner?.classList.contains("dark:text-brand-soft"), `${name}: 라이트·다크 색 클래스 아래`);
  }
  // 차트 안 어디에도 브랜드 색 hex 를 직접 쓰지 않는다(다크에서 혼자 어두운 색이 남지 않게)
  assert.equal(document.querySelectorAll('[stroke="#533afd"], [fill="#533afd"]').length, 0);
});

// ── 오늘 값을 알 수 없을 때(환율 누락) · 매수 기록이 없을 때 ─────────────────────────

const usd = (over: Record<string, unknown> = {}) => ({
  currency_code: "USD", shares_dec: "1", current_price_original: "100", avg_price_original: "90", market_value_original: "100",
  total_cost_original: "90", market_value_krw: null, cost_krw: null, price_pnl_krw: null, fx_pnl_krw: null, fee_other_krw: null,
  cost_at_trade_fx_krw: null, cost_krw_basis: "settled", fx_rate: null, fx_status: "unavailable", fx_as_of: null,
  fx_is_stale: false, valuation_included: false, ...over,
});
const krwHolding = { id: "h1", code: "360750", name: "ETF", category: "주식", shares: 1, current_price: 3_300_000 } as Holding;
const usdHolding = { id: "h2", code: "AAPL", name: "애플", category: "주식", shares: 1, current_price: 0, valuation: usd() } as unknown as Holding;
const twoSnapshots = [
  { date: "2026-11-01", value: 2_200_000, cost: 2_000_000, fxMissing: false },
  { date: "2026-12-01", value: 2_600_000, cost: 2_000_000, fxMissing: false },
];

test("PnLClient: 외화 보유가 전부 환율 없음이면 오늘 점을 0 으로 그리지 않고, 설명·요약이 마지막 날이 오늘이 아님을 알린다", async () => {
  await atToday(async () => {
    rtl.render(
      <PnLClient
        holdings={[usdHolding]}
        costBases={[{ holding_id: "h2", total_cost: 0, total_shares: 1 } as CostBasis]}
        purchaseRecords={[{ date: "2026-10-01", total_spent: 2_000_000 }] as PurchaseRecord[]}
        valueSnapshots={twoSnapshots}
        totalDividend={0}
        valuationNotice={{ excludedHoldingCount: 1, dividendIncomplete: false }}
      />
    );
    const chart = await rtl.screen.findByRole("application");
    const label = chart.getAttribute("aria-label") ?? "";
    assert.match(label, /2026-12-01까지/);
    assert.match(label, /오늘\(2026-12-15\) 값은 환율이 없는 외화 보유가 있어 그리지 않았습니다/);
    assert.doesNotMatch(label, /평가금액 0원/);
    // 고정 줄의 기본은 마지막 기록일
    assert.match(readout(), /2026-12-01.*260만원/);
    assert.doesNotMatch(readout(), new RegExp(TODAY));
    // 차트 설명(InfoTip)을 열면 오늘 값을 그리지 않았다는 문장이 있다(같은 내용인 카드 위 제외 안내와는 다른 말: 차트가 어디서 끝나는지)
    rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "추이 차트 설명" }));
    const tip = rtl.screen.getByText(/오늘 값을 그리지 않았고, 차트는 마지막 기록일에서 끝납니다/);
    assert.doesNotMatch(tip.textContent ?? "", /마지막 점은 지금의 총 투입금액/);
  });
});

test("PnLClient: 일부 보유만 환율이 없어도(부분 합계) 오늘 점을 그리지 않는다 — fx_missing 스냅샷을 빼는 것과 같은 기준", async () => {
  await atToday(async () => {
    rtl.render(
      <PnLClient
        holdings={[krwHolding, usdHolding]}
        costBases={[
          { holding_id: "h1", total_cost: 3_000_000, total_shares: 1 } as CostBasis,
          { holding_id: "h2", total_cost: 0, total_shares: 1 } as CostBasis,
        ]}
        purchaseRecords={[{ date: "2026-10-01", total_spent: 2_000_000 }] as PurchaseRecord[]}
        valueSnapshots={twoSnapshots}
        totalDividend={0}
        valuationNotice={{ excludedHoldingCount: 1, dividendIncomplete: false }}
      />
    );
    // 위 카드는 부분 합계라고 이미 알린다
    assert.ok(rtl.screen.getByTestId("pnl-partial"));
    const chart = await rtl.screen.findByRole("application");
    assert.match(chart.getAttribute("aria-label") ?? "", /2026-12-01까지.*오늘\(2026-12-15\) 값은 환율이 없는/);
    assert.match(readout(), /2026-12-01/);
  });
});

test("PnLClient: 매수 기록이 없어도 스냅샷과 오늘 점을 그리고, 누적 투입은 오늘 원가 한 점으로 보인다", async () => {
  await atToday(async () => {
    rtl.render(
      <PnLClient
        holdings={[krwHolding]}
        costBases={[{ holding_id: "h1", total_cost: 3_000_000, total_shares: 1 } as CostBasis]}
        purchaseRecords={[]}
        valueSnapshots={twoSnapshots}
        totalDividend={0}
      />
    );
    const chart = await rtl.screen.findByRole("application");
    assert.match(chart.getAttribute("aria-label") ?? "", /2026-11-01부터 2026-12-15까지.*기록한 3일의 값.*누적 투입 300만원, 평가금액 330만원/);
    await rtl.waitFor(() => assert.equal(document.querySelectorAll('[data-testid="pnl-invested-dot"]').length, 1));
    assert.equal(document.querySelectorAll('[data-testid="pnl-value-dot"]').length, 3);
    assert.match(document.body.textContent ?? "", /누적 투입\(매수 기록 없음 · 오늘 원가만\)/);
    rtl.fireEvent.keyDown(chart, { key: "Home" });
    // 그날 원가(200만원)로 차이를 계산하고, 누적 투입은 기록 없음
    assert.match(readout(), /2026-11-01.*누적 투입기록 없음.*평가금액220만원.*차이 · 원가 200만원▲ \+20만원 \(\+10\.00%\)/);
  });
});

// ── 화면 점검 손질: 점 밀도 · 상태별 설명 · 고정 줄 넘침 ─────────────────────────

/** 화면 점검 S2 와 같은 모양: 2025-07 부터 매달 매수, 2026-08-17 부터 평일 매일 평가 기록 86건 */
function denseHistory(): PnlPoint[] {
  const points: PnlPoint[] = [];
  for (let m = 0; m < 13; m++) {
    const date = new Date(Date.UTC(2025, 6 + m, 1)).toISOString().slice(0, 10);
    points.push({ date, invested: 200_000 * (m + 1), value: null });
  }
  let t = Date.UTC(2026, 7, 17);
  for (let i = 0; i < 86; i++) {
    const date = new Date(t).toISOString().slice(0, 10);
    points.push({ date, invested: 2_600_000, value: 2_600_000 + i * 10_000, cost: 2_600_000 });
    t += (i % 5 === 4 ? 3 : 1) * 86_400_000;
  }
  points.push({ date: TODAY, invested: 3_000_000, value: 3_500_000, cost: 3_000_000 });
  return points;
}
const valueDots = () => document.querySelectorAll('[data-testid="pnl-value-dot"]').length;

test("PnLAreaChart: 촘촘한 기록을 넓은 기간으로 보면 기록일 점을 생략하고, 범례도 '점 생략'이라고 말한다", async () => {
  rtl.render(<PnlTrendCard data={denseHistory()} hasForeign={false} today={TODAY} />);
  const chart = await rtl.screen.findByRole("application");
  await rtl.waitFor(() => assert.ok(curve("currentColor")));
  await rtl.waitFor(() => assert.match(document.body.textContent ?? "", /촘촘해 점 생략/));
  assert.equal(valueDots(), 0);
  assert.doesNotMatch(document.body.textContent ?? "", /점: 기록한 날/);
  assert.equal(document.querySelectorAll("ul svg circle").length, 0, "범례에도 점이 없다");

  // 점을 생략해도 키보드로 기록일을 고르면 그날 점(크로스헤어 점)이 보인다
  rtl.fireEvent.keyDown(chart, { key: "End" });
  rtl.fireEvent.keyDown(chart, { key: "ArrowLeft" });
  assert.match(readout(), /2026-12-14/);
  const dot = document.querySelector(".recharts-reference-dot circle, .recharts-reference-dot .recharts-dot");
  assert.equal(dot?.getAttribute("fill"), "currentColor");

  // 1개월로 줄이면 점 간격이 넓어져 기록일 점이 다시 보이고, 범례도 돌아온다
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "1개월" }));
  await rtl.screen.findByRole("application");
  await rtl.waitFor(() => assert.ok(valueDots() > 10));
  assert.match(document.body.textContent ?? "", /점: 기록한 날, 그 사이는 직선/);
  assert.equal(document.querySelector('[data-testid="pnl-value-dot"]')?.getAttribute("r"), "3");
});

test("PnLAreaChart: 드문 기록은 전체 범위에서도 기록일 점이 보인다", async () => {
  rtl.render(<PnlTrendCard data={history} hasForeign={false} today={TODAY} />);
  await rtl.screen.findByRole("application");
  await rtl.waitFor(() => assert.equal(valueDots(), 3));
  assert.match(document.body.textContent ?? "", /점: 기록한 날, 그 사이는 직선/);
});

test("PnLClient: 매수 기록이 없으면 설명·요약이 '누적 투입은 오늘 원가뿐'이라고 말한다", async () => {
  await atToday(async () => {
    rtl.render(
      <PnLClient
        holdings={[krwHolding]}
        costBases={[{ holding_id: "h1", total_cost: 3_000_000, total_shares: 1 } as CostBasis]}
        purchaseRecords={[]}
        valueSnapshots={twoSnapshots}
        totalDividend={0}
      />
    );
    const chart = await rtl.screen.findByRole("application");
    assert.match(chart.getAttribute("aria-label") ?? "", /매수 기록이 없어 누적 투입은 오늘 원가만 있습니다/);
    rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "추이 차트 설명" }));
    const tip = rtl.screen.getByText(/매수 기록이 없어 누적 투입은 오늘 원가 한 점뿐이고/);
    assert.doesNotMatch(tip.textContent ?? "", /매수한 날에만 오르고/);
    assert.match(tip.textContent ?? "", /평가금액은 평가를 기록한 날의 값/);
  });
});

test("PnLClient: 과거 평가 기록이 없으면 설명·요약이 '평가금액은 오늘 값뿐'이라고 말한다", async () => {
  await atToday(async () => {
    rtl.render(
      <PnLClient
        holdings={[krwHolding]}
        costBases={[{ holding_id: "h1", total_cost: 3_000_000, total_shares: 1 } as CostBasis]}
        purchaseRecords={[{ date: "2026-10-01", total_spent: 3_000_000 }] as PurchaseRecord[]}
        valueSnapshots={[]}
        totalDividend={0}
      />
    );
    const chart = await rtl.screen.findByRole("application");
    const label = chart.getAttribute("aria-label") ?? "";
    assert.match(label, /과거 평가 기록이 아직 없어 평가금액은 오늘 값만 있습니다/);
    assert.doesNotMatch(label, /기록한 \d+일의 값/);
    rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "추이 차트 설명" }));
    const tip = rtl.screen.getByText(/과거 평가 기록이 아직 없어 평가금액은 오늘 값 한 점뿐입니다/);
    assert.match(tip.textContent ?? "", /^누적 투입은 매수 기록을 더한 값이라/);
    // 1~3문장
    assert.ok((tip.textContent ?? "").split(/(?<=다\.)\s*/).filter(Boolean).length <= 3);
  });
});

test("PnLAreaChart: 고정 줄은 폭이 모자라면 라벨만 말줄임하고 값은 줄이지 않는다(값이 칸보다 길 때만 칸 폭에서 말줄임)", async () => {
  const long: PnlPoint[] = [
    { date: "2026-01-10", invested: 100_000_000, value: null },
    { date: "2026-11-18", invested: 123_456_789, value: 3_456_789, cost: 123_456_789 + 1 },
  ];
  rtl.render(<PnLAreaChart data={long} animate={false} />);
  await rtl.screen.findByRole("application");
  const cells = [...rtl.screen.getByTestId("pnl-readout").querySelectorAll(":scope > div")];
  assert.equal(cells.length, 4);
  for (const cell of cells) {
    assert.ok(cell.classList.contains("min-w-0"), "칸이 줄어들 수 있다");
    const dt = cell.querySelector("dt");
    const dd = cell.querySelector("dd");
    assert.ok(dt && dd);
    // 라벨: 줄어들 수 있고(min-w-0) 넘치면 말줄임
    assert.ok(dt.classList.contains("min-w-0") && dt.classList.contains("truncate"), "라벨 말줄임");
    assert.ok(!dt.classList.contains("shrink-0"));
    // 값: 줄어들지 않고(shrink-0, min-w-0 없음) 칸 폭을 넘지도 않는다(max-w-full + truncate)
    assert.ok(dd.classList.contains("shrink-0"), "값은 줄어들지 않는다");
    assert.ok(!dd.classList.contains("min-w-0"), "값에 min-w-0 이 있으면 라벨과 함께 줄어든다");
    assert.ok(dd.classList.contains("max-w-full") && dd.classList.contains("truncate"), "값이 칸보다 길 때만 칸 폭에서 말줄임");
    // 간격은 칸의 gap 이 아니라 값의 안쪽 여백 — 값이 칸 폭을 다 차지해도 칸 밖으로 넘치지 않는다
    assert.ok(!cell.className.split(/\s+/).includes("gap-2"), "칸에 gap 을 두지 않는다");
    assert.ok(dd.classList.contains("pl-2"));
    for (const el of [dt, dd]) assert.equal(el.getAttribute("title"), el.textContent, `${el.tagName} 전체 값은 title`);
  }
  const diff = cells[3];
  assert.match(diff.querySelector("dt")?.getAttribute("title") ?? "", /^차이 · 원가 1억 2,346만원$/);
  assert.match(diff.querySelector("dd")?.getAttribute("title") ?? "", /^▼ -1억 2,000만원 \(-97\.20%\)$/);
});
