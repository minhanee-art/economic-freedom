import test, { before, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";

let rtl: typeof import("@testing-library/react");
let PnLAreaChart: typeof import("@/components/charts/pnl-area-chart").PnLAreaChart;
let PnlTrendCard: typeof import("@/components/charts/pnl-trend-card").PnlTrendCard;

const TODAY = "2026-12-15";
const data = [
  { date: "2025-01-10", invested: 1_000_000, value: 1_000_000 },
  { date: "2026-12-01", invested: 2_000_000, value: 2_000_000 },
  { date: TODAY, invested: 3_000_000, value: 3_300_000 },
];

before(async () => {
  setupDom();
  (globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  rtl = await import("@testing-library/react");
  ({ PnLAreaChart } = await import("@/components/charts/pnl-area-chart"));
  ({ PnlTrendCard } = await import("@/components/charts/pnl-trend-card"));
});

beforeEach(() => {
  rtl.cleanup();
});

const readout = () => rtl.screen.getByTestId("pnl-readout").textContent ?? "";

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

test("PnLAreaChart: 고정 줄은 기본으로 마지막 점, 키보드로 옮기면 바뀐다", () => {
  const { container } = rtl.render(<PnLAreaChart data={data} />);
  const chart = rtl.screen.getByRole("application");
  const live = () => container.querySelector('[aria-live="polite"]')?.textContent ?? "";
  const press = (key: string) => rtl.fireEvent.keyDown(chart, { key });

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
  assert.equal(live(), "");

  press("Home");
  rtl.fireEvent.blur(chart);
  assert.match(readout(), /2026-12-15/);
});
