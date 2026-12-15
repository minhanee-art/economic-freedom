import test, { before, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";

let rtl: typeof import("@testing-library/react");
let AllocationBarChart: typeof import("@/components/charts/allocation-bar-chart").AllocationBarChart;
let CategoryPieChart: typeof import("@/components/charts/category-pie-chart").CategoryPieChart;
let DividendBarChart: typeof import("@/components/charts/dividend-bar-chart").DividendBarChart;

const allocation = [
  { name: "주식", current: 55.5, target: 60 },
  { name: "채권", current: 30, target: 30 },
  { name: "현금", current: 14.5, target: 10 },
];
const pie = [
  { name: "주식", value: 5_550_000, pct: 55.5 },
  { name: "채권", value: 3_000_000, pct: 30 },
  { name: "현금", value: 1_450_000, pct: 14.5 },
];
const dividend = [
  { month: "1월", amount: 120_000 },
  { month: "2월", amount: 0 },
  { month: "3월", amount: 340_000 },
  { month: "4월", amount: 50_000 },
];

before(async () => {
  const dom = setupDom();
  const global = globalThis as unknown as Record<string, unknown>;
  global.ResizeObserver = class {
    constructor(private callback: (entries: { contentRect: { width: number; height: number } }[]) => void) {}
    observe() {
      this.callback([{ contentRect: { width: 600, height: 220 } }]);
    }
    unobserve() {}
    disconnect() {}
  };
  class PointerEventStub extends dom.window.MouseEvent {
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? "";
    }
  }
  Object.assign(dom.window, { PointerEvent: PointerEventStub });
  // 모션 줄이기를 켠 환경: 진입 애니메이션 없이 조각이 바로 그려진다(이 경로도 함께 확인)
  Object.assign(dom.window, {
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
  });
  rtl = await import("@testing-library/react");
  ({ AllocationBarChart } = await import("@/components/charts/allocation-bar-chart"));
  ({ CategoryPieChart } = await import("@/components/charts/category-pie-chart"));
  ({ DividendBarChart } = await import("@/components/charts/dividend-bar-chart"));
});

beforeEach(() => {
  rtl.cleanup();
});

const text = (id: string) => rtl.screen.getByTestId(id).textContent ?? "";
const live = (container: HTMLElement) => container.querySelector('[aria-live="polite"]')?.textContent ?? "";

/** 판을 화면의 (100, 50)에 놓고, 판 안의 비율 위치(x, y)로 포인터를 보낸다 */
async function drawBars(element: React.ReactElement, areaId: string) {
  const view = rtl.render(element);
  const area = await rtl.screen.findByTestId(areaId);
  const width = Number(area.getAttribute("width"));
  const height = Number(area.getAttribute("height"));
  assert.ok(width > 0 && height > 0, "그림 영역이 그려져야 한다");
  area.getBoundingClientRect = () => ({ left: 100, top: 50, width, height }) as DOMRect;
  const point = (type: "pointerDown" | "pointerMove" | "pointerLeave" | "pointerCancel", x: number, y: number, pointerType = "mouse") =>
    rtl.fireEvent[type](area, { clientX: 100 + width * x, clientY: 50 + height * y, pointerType });
  const box = rtl.screen.getByRole("application");
  return { ...view, area, point, box, press: (key: string) => rtl.fireEvent.keyDown(box, { key }) };
}

test("배분 막대: 역할·이름이 있고 Tab 으로 포커스가 가며, 선택 전에도 줄 높이가 유지된다", async () => {
  const { box } = await drawBars(<AllocationBarChart data={allocation} />, "allocation-pointer-area");
  assert.equal(box.getAttribute("tabindex"), "0");
  assert.match(box.getAttribute("aria-label") ?? "", /현재 vs 목표 비중: 주식 현재 55.5%, 목표 60.0%/);
  assert.ok(box.getAttribute("aria-roledescription"));
  assert.ok(rtl.screen.getByTestId("allocation-readout").className.includes("h-12"));
  assert.match(text("allocation-readout"), /고르면 값이 보입니다/);
  assert.equal(document.querySelectorAll('[data-testid="allocation-pointer-area-selected"]').length, 0);
  // 떠다니는 recharts 툴팁은 없다
  assert.equal(document.querySelectorAll(".recharts-tooltip-wrapper").length, 0);
});

test("배분 막대: 방향키·Home·End·Escape 로 옮기고 값·표시·알림이 나온다", async () => {
  const { box, press, container } = await drawBars(<AllocationBarChart data={allocation} />, "allocation-pointer-area");
  const marked = () => document.querySelectorAll('[data-testid="allocation-pointer-area-selected"]').length;

  press("ArrowDown");
  assert.match(text("allocation-readout"), /주식.*현재.*55\.5%.*목표.*60\.0%/);
  assert.equal(marked(), 1);
  assert.match(live(container), /^항목 주식, 현재 55\.5%, 목표 60\.0%/);
  press("ArrowDown");
  assert.match(text("allocation-readout"), /채권.*30\.0%.*30\.0%/);
  press("End");
  assert.match(text("allocation-readout"), /현금.*14\.5%.*10\.0%/);
  press("ArrowDown");
  assert.match(text("allocation-readout"), /현금/);
  press("Home");
  assert.match(text("allocation-readout"), /주식/);
  press("Escape");
  assert.equal(marked(), 0);
  assert.match(text("allocation-readout"), /고르면 값이 보입니다/);
  assert.equal(live(container), "선택 해제");

  press("End");
  rtl.act(() => box.focus());
  rtl.act(() => box.blur());
  assert.equal(marked(), 0);
  assert.equal(live(container), "");
});

test("배분 막대: 마우스는 올리면 보이고 벗어나면 해제, 터치는 손을 떼도 남는다", async () => {
  const { point, area } = await drawBars(<AllocationBarChart data={allocation} />, "allocation-pointer-area");
  point("pointerMove", 0.5, 0.05);
  assert.match(text("allocation-readout"), /주식/);
  point("pointerMove", 0.5, 0.5);
  assert.match(text("allocation-readout"), /채권/);
  point("pointerMove", 0.5, 0.95);
  assert.match(text("allocation-readout"), /현금/);
  point("pointerLeave", 0.5, 0.95);
  assert.match(text("allocation-readout"), /고르면 값이 보입니다/);

  point("pointerDown", 0.5, 0.05, "touch");
  point("pointerLeave", 0.5, 0.05, "touch");
  assert.match(text("allocation-readout"), /주식/);
  point("pointerCancel", 0.5, 0.05, "touch");
  assert.match(text("allocation-readout"), /고르면 값이 보입니다/);

  // 누르면 안쪽 <g tabindex=-1> 이 아니라 차트 상자가 포커스를 받는다
  point("pointerDown", 0.5, 0.5);
  assert.equal(rtl.fireEvent.mouseDown(area), false);
  assert.equal(document.activeElement, rtl.screen.getByRole("application"));
});

test("배분 막대: 확대·축소돼 그려져도 같은 칸을 고른다", async () => {
  for (const scale of [0.5, 2]) {
    rtl.cleanup();
    const { area, point } = await drawBars(<AllocationBarChart data={allocation} />, "allocation-pointer-area");
    const w = Number(area.getAttribute("width")) * scale;
    const h = Number(area.getAttribute("height")) * scale;
    area.getBoundingClientRect = () => ({ left: 100, top: 50, width: w, height: h }) as DOMRect;
    rtl.fireEvent.pointerMove(area, { clientX: 100 + w * 0.5, clientY: 50 + h * 0.95, pointerType: "mouse" });
    assert.match(text("allocation-readout"), /현금/, `scale ${scale}`);
    void point;
  }
});

test("배당 막대: 값 표기는 기존 툴팁(원화)과 같고 가로로 옮긴다", async () => {
  const { box, press, point, container } = await drawBars(<DividendBarChart data={dividend} />, "dividend-pointer-area");
  assert.match(box.getAttribute("aria-label") ?? "", /월별 배당금 4개월/);
  assert.ok(rtl.screen.getByTestId("dividend-readout").className.includes("h-12"));

  press("ArrowRight");
  assert.match(text("dividend-readout"), /1월.*120,000원/);
  assert.match(live(container), /^월 1월, 배당금 120,000원/);
  press("End");
  assert.match(text("dividend-readout"), /4월.*50,000원/);
  press("ArrowLeft");
  assert.match(text("dividend-readout"), /3월.*340,000원/);
  press("ArrowLeft");
  assert.match(text("dividend-readout"), /2월.*0원/);

  point("pointerMove", 0.9, 0.5);
  assert.match(text("dividend-readout"), /4월/);
  point("pointerMove", 0.01, 0.5);
  assert.match(text("dividend-readout"), /1월/);
  point("pointerLeave", 0, 0);
  assert.match(text("dividend-readout"), /고르면 값이 보입니다/);
  point("pointerDown", 0.4, 0.5, "touch");
  point("pointerLeave", 0.4, 0.5, "touch");
  assert.match(text("dividend-readout"), /2월/);
});

test("자산군 파이: 키보드·마우스·터치로 값을 읽고 선택 조각은 테두리로 구분된다", async () => {
  const { container } = rtl.render(<CategoryPieChart data={pie} />);
  const box = await rtl.screen.findByRole("application");
  await rtl.waitFor(() => assert.equal(document.querySelectorAll("path.recharts-sector").length, 3));
  assert.equal(box.getAttribute("tabindex"), "0");
  assert.match(box.getAttribute("aria-label") ?? "", /자산군별 비중: 주식 55\.5%/);
  assert.ok(rtl.screen.getByTestId("category-readout").className.includes("h-12"));
  assert.match(text("category-readout"), /고르면 값이 보입니다/);

  const sectors = () => Array.from(document.querySelectorAll<SVGElement>("path.recharts-sector"));
  assert.equal(sectors().length, 3);
  const widths = () => sectors().map((s) => s.getAttribute("stroke-width"));
  assert.deepEqual(widths(), ["2", "2", "2"]);

  rtl.fireEvent.keyDown(box, { key: "ArrowRight" });
  assert.match(text("category-readout"), /주식.*55\.5%.*555만원/);
  assert.deepEqual(widths(), ["3", "2", "2"]);
  assert.match(live(container), /^자산군 주식, 비중 55\.5%, 금액 555만원/);
  rtl.fireEvent.keyDown(box, { key: "End" });
  assert.match(text("category-readout"), /현금.*14\.5%.*145만원/);
  assert.deepEqual(widths(), ["2", "2", "3"]);
  rtl.fireEvent.keyDown(box, { key: "Escape" });
  assert.deepEqual(widths(), ["2", "2", "2"]);

  rtl.fireEvent.mouseEnter(sectors()[1]);
  assert.match(text("category-readout"), /채권.*30\.0%.*300만원/);
  rtl.fireEvent.mouseLeave(sectors()[1]);
  assert.match(text("category-readout"), /고르면 값이 보입니다/);

  rtl.fireEvent.touchStart(sectors()[2]);
  assert.match(text("category-readout"), /현금/);
  rtl.act(() => box.focus());
  rtl.act(() => box.blur());
  assert.match(text("category-readout"), /고르면 값이 보입니다/);
});

test("안쪽 Tab 정지점: 세 차트 모두 차트 상자 밖에 tabindex=0 이 없어 Tab 한 번에 지나간다", async () => {
  for (const [name, element] of [
    ["배분 막대", <AllocationBarChart key="a" data={allocation} />],
    ["배당 막대", <DividendBarChart key="d" data={dividend} />],
    ["파이", <CategoryPieChart key="p" data={pie} />],
  ] as const) {
    rtl.cleanup();
    rtl.render(element);
    const box = await rtl.screen.findByRole("application");
    if (name === "파이") await rtl.waitFor(() => assert.equal(document.querySelectorAll("path.recharts-sector").length, 3));
    else await rtl.waitFor(() => assert.ok(document.querySelector("svg.recharts-surface")));
    const inner = Array.from(box.querySelectorAll("[tabindex]")).filter((el) => el.getAttribute("tabindex") === "0");
    assert.equal(inner.length, 0, `${name}: 안쪽 정지점 ${inner.map((e) => e.getAttribute("class")).join(",")}`);
  }
});

test("알림: 해제 뒤 같은 항목을 키보드로 다시 고르면 live 영역이 다시 갱신된다", async () => {
  const { container } = rtl.render(<DividendBarChart data={dividend} />);
  const box = await rtl.screen.findByRole("application");
  const area = await rtl.screen.findByTestId("dividend-pointer-area");
  const region = container.querySelector('[aria-live="polite"]') as HTMLElement;
  let mutations = 0;
  const observer = new window.MutationObserver((records) => (mutations += records.length));
  observer.observe(region, { childList: true, characterData: true, subtree: true });

  rtl.fireEvent.keyDown(box, { key: "Home" });
  await Promise.resolve();
  assert.match(live(container), /1월/);
  // 마우스 이탈로 해제: 알림도 비워야 한다
  rtl.fireEvent.pointerLeave(area, { pointerType: "mouse" });
  await Promise.resolve();
  assert.equal(live(container), "");
  mutations = 0;
  rtl.fireEvent.keyDown(box, { key: "Home" });
  await Promise.resolve();
  assert.match(live(container), /1월/);
  assert.ok(mutations > 0, "같은 항목 재선택도 DOM 변경이 있어야 한다");
  observer.disconnect();
});

test("범위 밖 선택: 항목이 줄면 선택과 알림을 버리고, 다시 늘어도 되살아나지 않는다", async () => {
  const view = rtl.render(<DividendBarChart data={dividend} />);
  const box = await rtl.screen.findByRole("application");
  rtl.fireEvent.keyDown(box, { key: "End" });
  assert.match(text("dividend-readout"), /4월/);
  assert.match(live(view.container), /4월/);

  view.rerender(<DividendBarChart data={dividend.slice(0, 1)} />);
  assert.match(text("dividend-readout"), /고르면 값이 보입니다/);
  assert.equal(live(view.container), "", "사라진 항목 설명이 live 영역에 남으면 안 된다");

  view.rerender(<DividendBarChart data={dividend} />);
  assert.match(text("dividend-readout"), /고르면 값이 보입니다/, "되살아나면 안 된다");
});

test("recharts 경고: 세 차트 모두 width(-1) height(-1) 경고 없이 그려진다", async () => {
  const messages: string[] = [];
  const origWarn = console.warn;
  const origError = console.error;
  const capture = (...args: unknown[]) => void messages.push(args.map(String).join(" "));
  console.warn = capture;
  console.error = capture;
  try {
    for (const element of [
      <AllocationBarChart key="a" data={allocation} />,
      <DividendBarChart key="d" data={dividend} />,
      <CategoryPieChart key="p" data={pie} />,
    ]) {
      rtl.cleanup();
      rtl.render(element);
      await rtl.screen.findByRole("application");
      await rtl.waitFor(() => assert.ok(document.querySelector("svg.recharts-surface")));
    }
  } finally {
    console.warn = origWarn;
    console.error = origError;
  }
  assert.deepEqual(messages.filter((m) => /width\(-?\d+\) and height\(-?\d+\)/.test(m)), []);
});

const ring = (box: HTMLElement) => box.className.includes("focus-visible:outline-2");
const noOutline = (box: HTMLElement) => box.className.split(/\s+/).includes("outline-none");

test("포커스 테두리: 세 차트 모두 누르는 동안 상자 outline 을 없애고, 키를 누르거나 포커스가 나가면 돌아온다", async () => {
  const views = [
    <AllocationBarChart key="a" data={allocation} />,
    <DividendBarChart key="d" data={dividend} />,
    <CategoryPieChart key="p" data={pie} />,
  ];
  for (const view of views) {
    rtl.cleanup();
    rtl.render(view);
    const box = await rtl.screen.findByRole("application");
    assert.equal(ring(box), true);
    assert.equal(noOutline(box), false);

    rtl.fireEvent.mouseDown(box);
    assert.equal(ring(box), false);
    assert.equal(noOutline(box), true);
    rtl.fireEvent.keyDown(box, { key: "ArrowRight" });
    assert.equal(ring(box), true);
    assert.equal(noOutline(box), false);

    rtl.fireEvent.mouseDown(box);
    assert.equal(noOutline(box), true);
    rtl.act(() => box.blur());
    assert.equal(ring(box), true);
    assert.equal(noOutline(box), false);

    // 방향키가 아닌 키(Tab)도 키보드로 들어온 것으로 본다
    rtl.fireEvent.mouseDown(box);
    rtl.fireEvent.keyDown(box, { key: "Tab" });
    assert.equal(ring(box), true);
  }
});

test("배당 고정 줄: 1만원 이상도 원 단위 전체 값이라 막대 높이가 다른 달이 구분된다", async () => {
  const data = [
    { month: "1월", amount: 12_400 },
    { month: "2월", amount: 13_500 },
  ];
  const { box, press, container } = await drawBars(<DividendBarChart data={data} />, "dividend-pointer-area");
  press("ArrowRight");
  assert.match(text("dividend-readout"), /12,400원/);
  assert.match(live(container), /배당금 12,400원/);
  press("ArrowRight");
  assert.match(text("dividend-readout"), /13,500원/);
  assert.doesNotMatch(text("dividend-readout"), /1만원/);
  assert.ok(box);
});

test("파이 고정 줄: 금액이 파이 옆 범례와 같은 표기다", async () => {
  const { container } = rtl.render(<CategoryPieChart data={pie} />);
  const box = await rtl.screen.findByRole("application");
  rtl.fireEvent.keyDown(box, { key: "ArrowRight" });
  const legend = container.querySelector(".text-xs.text-zinc-500")?.textContent ?? "";
  assert.ok(legend.length > 0);
  assert.ok(text("category-readout").includes(legend), `${text("category-readout")} / ${legend}`);
});

test("자산군 파이: 터치가 취소되면(스와이프로 페이지가 스크롤되면) 선택이 해제된다", async () => {
  rtl.render(<CategoryPieChart data={pie} />);
  const box = await rtl.screen.findByRole("application");
  await rtl.waitFor(() => assert.equal(document.querySelectorAll("path.recharts-sector").length, 3));
  const sectors = Array.from(document.querySelectorAll<SVGElement>("path.recharts-sector"));
  rtl.fireEvent.touchStart(sectors[1]);
  assert.match(text("category-readout"), /채권/);
  rtl.fireEvent.pointerCancel(document.querySelectorAll("path.recharts-sector")[1], { pointerType: "touch" });
  assert.match(text("category-readout"), /고르면 값이 보입니다/);
  assert.ok(box);
});

test("자산군 파이: 모바일 첫 탭 — touchstart → mousedown → mouseup → 조각 mouseout(click 없음) 뒤에도 값이 남는다", async () => {
  rtl.render(<CategoryPieChart data={pie} />);
  const box = await rtl.screen.findByRole("application");
  await rtl.waitFor(() => assert.equal(document.querySelectorAll("path.recharts-sector").length, 3));
  const sector = () => document.querySelectorAll<SVGElement>("path.recharts-sector")[1];
  rtl.fireEvent.pointerDown(sector(), { pointerType: "touch" });
  rtl.fireEvent.touchStart(sector());
  assert.match(text("category-readout"), /채권/);
  rtl.fireEvent.mouseDown(sector());
  rtl.fireEvent.mouseUp(sector());
  rtl.fireEvent.mouseOut(sector());
  assert.match(text("category-readout"), /채권/);
  // 다른 조각 탭, 차트 밖 탭(포커스 이탈)
  rtl.fireEvent.pointerDown(document.querySelectorAll("path.recharts-sector")[2], { pointerType: "touch" });
  rtl.fireEvent.touchStart(document.querySelectorAll("path.recharts-sector")[2]);
  assert.match(text("category-readout"), /현금/);
  rtl.act(() => box.blur());
  assert.match(text("category-readout"), /고르면 값이 보입니다/);
});

test("자산군 파이: 하이브리드 — 터치를 쓴 뒤 진짜 마우스로 바꾸면 마우스 이탈로 다시 해제된다", async () => {
  rtl.render(<CategoryPieChart data={pie} />);
  await rtl.screen.findByRole("application");
  await rtl.waitFor(() => assert.equal(document.querySelectorAll("path.recharts-sector").length, 3));
  const sector = () => document.querySelectorAll<SVGElement>("path.recharts-sector")[1];
  rtl.fireEvent.pointerDown(sector(), { pointerType: "touch" });
  rtl.fireEvent.touchStart(sector());
  rtl.fireEvent.mouseOut(sector());
  assert.match(text("category-readout"), /채권/);
  rtl.fireEvent.pointerMove(sector(), { pointerType: "mouse" });
  rtl.fireEvent.mouseEnter(sector());
  assert.match(text("category-readout"), /채권/);
  rtl.fireEvent.mouseLeave(sector());
  assert.match(text("category-readout"), /고르면 값이 보입니다/);
});

test("고정 줄: 값이 길어도 한 줄 말줄임이고 전체 값은 title 로 볼 수 있다", async () => {
  const long = [{ name: "아주아주긴자산군이름입니다", value: 1_234_567_890_123, pct: 100 }];
  rtl.render(<CategoryPieChart data={long} />);
  const box = await rtl.screen.findByRole("application");
  rtl.fireEvent.keyDown(box, { key: "ArrowRight" });
  const values = Array.from(rtl.screen.getByTestId("category-readout").querySelectorAll("dd"));
  assert.equal(values.length, 3);
  for (const dd of values) {
    assert.ok(dd.className.split(/\s+/).includes("truncate"));
    assert.equal(dd.getAttribute("title"), dd.textContent);
  }
  assert.equal(values[0].getAttribute("title"), "아주아주긴자산군이름입니다");
});
