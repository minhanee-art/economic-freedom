// 웹 배당 화면 — 미국 종목 배당 제안값: 칸을 미리 채우기만 하고 저장 호출은 일어나지 않는다.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";

let rtl: typeof import("@testing-library/react");
let React: typeof import("react");
let DividendClient: typeof import("@/app/dashboard/dividend/dividend-client").DividendClient;

const realFetch = globalThis.fetch;
type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let handler: (call: Call) => Response | Promise<Response> = () => json({});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

before(async () => {
  setupDom();
  rtl = await import("@testing-library/react");
  React = await import("react");
  ({ DividendClient } = await import("@/app/dashboard/dividend/dividend-client"));
});

after(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  rtl.cleanup();
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
});

const currencies = [
  { code: "KRW", minor_unit: 0, name: "원", symbol: "₩" },
  { code: "USD", minor_unit: 2, name: "달러", symbol: "$" },
];
const aapl = { id: "22222222-0000-4000-8000-000000000001", code: "AAPL", name: "애플", category: "주식", shares: null, currency: "USD", shares_dec: "12.5" };
const krw = { id: "33333333-0000-4000-8000-000000000001", code: "005930", name: "삼성전자", category: "주식", shares: 10, currency: "KRW", shares_dec: "10" };

const suggestions = [
  { source: "nasdaq", currency: "USD", perShareAmount: "0.26", exDate: "2025-11-10", payDate: "2025-11-13", basis: "gross", grossTotal: "3.25" },
  { source: "yahoo", currency: "USD", perShareAmount: "0.278", exDate: "2025-08-11", payDate: null, basis: "gross", grossTotal: "3.48" },
];

const writes = () => calls.filter((c) => c.method !== "GET");
const value = (label: RegExp | string) => (rtl.screen.getByLabelText(label) as HTMLInputElement).value;

function renderUsd() {
  rtl.render(React.createElement(DividendClient, { holdings: [aapl, krw], initialDividends: [], userId: "u", foreignWritesEnabled: true, currencies }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: aapl.id } });
}

async function loadSuggestions() {
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당 제안 불러오기" }));
  await rtl.waitFor(() => assert.ok(rtl.screen.getAllByRole("button", { name: /칸 채우기/ }).length > 0));
}

test("Nasdaq 제안을 고르면 세전 배당금·날짜(지급일)가 채워지고, 저장 호출은 없다", async () => {
  handler = (call) => (call.url.startsWith("/api/market/us-dividend") ? json({ symbol: "AAPL", source: "nasdaq", suggestions }) : json({}));
  renderUsd();
  await loadSuggestions();

  // 조회 주소: 심볼·통화·자릿수·보유 수량(서버 안에서 decimal 로 곱한다)
  const query = new URL(calls[0].url, "https://pension.test").searchParams;
  assert.equal(query.get("symbol"), "AAPL");
  assert.equal(query.get("quantity"), "12.5");
  assert.equal(query.get("currency"), "USD");
  assert.equal(query.get("minorUnit"), "2");

  assert.match(document.body.textContent ?? "", /세전/);
  assert.match(document.body.textContent ?? "", /지급일 미상/, "Yahoo 행은 지급일 미상으로 보인다");

  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "지급일 2025-11-13 주당 0.26 배당으로 칸 채우기" }));
  assert.equal(value(/세전 배당금/), "3.25");
  assert.equal(value(/세후 배당금/), "", "세후는 채우지 않는다");
  assert.equal(value("날짜"), "2025-11-13");
  assert.ok(rtl.screen.getByTestId("us-dividend-applied"));

  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(writes(), [], "제안을 채워도 저장하지 않는다");
  assert.equal(calls.some((c) => c.url.startsWith("/api/dividends")), false);
});

test("Yahoo 제안(지급일 미상)은 날짜를 비우고, 지급일 없이 '배당금 추가'를 누르면 막는다", async () => {
  handler = (call) => (call.url.startsWith("/api/market/us-dividend") ? json({ source: "yahoo", suggestions }) : json({}));
  renderUsd();
  await loadSuggestions();
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "지급일 미상(배당락일 2025-08-11) 주당 0.278 배당으로 칸 채우기" }));
  assert.equal(value(/세전 배당금/), "3.48");
  assert.equal(value("날짜"), "", "배당락일을 지급일로 쓰지 않는다");
  assert.match(rtl.screen.getByTestId("us-dividend-applied").textContent ?? "", /지급일 미상/);

  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당금 추가" }));
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(writes(), []);
  assert.match(document.body.textContent ?? "", /날짜\(지급일\)를 입력해 주세요/);

  // 사용자가 지급일을 넣고 눌러야 저장된다(기존 외화 배당 저장 규칙 그대로: mode add + requestKey)
  handler = (call) => (call.method === "POST" ? json({ id: "d1" }, 201) : json([]));
  rtl.fireEvent.change(rtl.screen.getByLabelText("날짜"), { target: { value: "2025-08-14" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당금 추가" }));
  await rtl.waitFor(() => assert.equal(writes().length, 1));
  const body = writes()[0].body!;
  assert.equal(body.grossAmount, "3.48");
  assert.equal(body.date, "2025-08-14");
  assert.equal(body.mode, "add");
  assert.equal(typeof body.requestKey, "string");
  assert.equal(body.netAmount, undefined);
});

test("빈 목록(출처 모두 실패)이면 직접 입력 안내, 저장 호출 없음", async () => {
  handler = (call) => (call.url.startsWith("/api/market/us-dividend") ? json({ source: null, suggestions: [] }) : json({}));
  renderUsd();
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당 제안 불러오기" }));
  await rtl.waitFor(() => assert.match(document.body.textContent ?? "", /불러올 배당 이력이 없습니다/));
  assert.deepEqual(writes(), []);
});

test("원화(국내) 종목에는 제안 패널이 없다", () => {
  rtl.render(React.createElement(DividendClient, { holdings: [aapl, krw], initialDividends: [], userId: "u", foreignWritesEnabled: true, currencies }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: krw.id } });
  assert.equal(rtl.screen.queryByTestId("us-dividend-suggest"), null);
});

// ── 교차 검토 회귀 ─────────────────────────────────────────────
const msft = { id: "22222222-0000-4000-8000-000000000002", code: "MSFT", name: "마이크로소프트", category: "주식", shares: null, currency: "USD", shares_dec: "3" };
const today = () => new Date().toISOString().split("T")[0];
const fillButtons = () => rtl.screen.getAllByRole("button", { name: /칸 채우기/ });
const suggestRoute = (rows = suggestions) => (call: Call) =>
  call.url.startsWith("/api/market/us-dividend") ? json({ source: "nasdaq", suggestions: rows }) : json({});

test("[검토 1] 제안으로 채운 뒤 종목을 바꾸면 채운 금액·날짜·자동 메모가 지워져 다른 종목으로 저장되지 않는다", async () => {
  handler = suggestRoute();
  rtl.render(React.createElement(DividendClient, { holdings: [aapl, msft], initialDividends: [], userId: "u", foreignWritesEnabled: true, currencies }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: aapl.id } });
  await loadSuggestions();
  rtl.fireEvent.click(fillButtons()[0]);
  assert.equal(value(/세전 배당금/), "3.25");

  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: msft.id } });
  assert.equal(value(/세전 배당금/), "", "AAPL 제안 금액이 MSFT 에 남지 않는다");
  assert.equal(value("날짜"), today(), "AAPL 지급일이 남지 않는다(처음 기본값으로)");
  assert.equal(value("메모 (선택)"), "");
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당금 추가" }));
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(writes(), []);
});

test("[검토 1] 채운 값을 사용자가 고친 칸은 종목을 바꿔도 남긴다(기존 동작: 종목 변경은 환율만 지운다)", async () => {
  handler = suggestRoute();
  rtl.render(React.createElement(DividendClient, { holdings: [aapl, msft], initialDividends: [], userId: "u", foreignWritesEnabled: true, currencies }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: aapl.id } });
  await loadSuggestions();
  rtl.fireEvent.click(fillButtons()[0]);
  rtl.fireEvent.change(rtl.screen.getByLabelText(/세전 배당금/), { target: { value: "4.00" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: msft.id } });
  assert.equal(value(/세전 배당금/), "4.00");
  assert.equal(value("날짜"), today(), "고치지 않은 제안 날짜는 지운다");
});

test("[검토 1] 계좌가 바뀌면(새 목록) 제안으로 채운 값을 지운다", async () => {
  handler = suggestRoute();
  const props = { holdings: [aapl], initialDividends: [], userId: "u", foreignWritesEnabled: true, currencies };
  const view = rtl.render(React.createElement(DividendClient, props));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: aapl.id } });
  await loadSuggestions();
  rtl.fireEvent.click(fillButtons()[0]);
  const otherAccountAapl = { ...aapl, id: "22222222-0000-4000-8000-000000000009" };
  view.rerender(React.createElement(DividendClient, { ...props, holdings: [otherAccountAapl], initialDividends: [] }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: otherAccountAapl.id } });
  assert.equal(value(/세전 배당금/), "");
  assert.equal(value("날짜"), today());
});

test("[검토 2] 조회 뒤 보유 수량이 바뀌면 이전 수량 기준 목록을 버린다", async () => {
  handler = suggestRoute();
  const props = { holdings: [aapl], initialDividends: [], userId: "u", foreignWritesEnabled: true, currencies };
  const view = rtl.render(React.createElement(DividendClient, props));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: aapl.id } });
  await loadSuggestions();
  assert.match(document.body.textContent ?? "", /12\.5주/);
  view.rerender(React.createElement(DividendClient, { ...props, holdings: [{ ...aapl, shares_dec: "20" }] }));
  // 같은 보유(id)라도 수량이 바뀌면 3.25(12.5주 기준) 목록을 보이지 않는다
  assert.equal(rtl.screen.queryAllByRole("button", { name: /칸 채우기/ }).length, 0);
  assert.doesNotMatch(document.body.textContent ?? "", /3\.25/);
  assert.ok(rtl.screen.getByRole("button", { name: "배당 제안 불러오기" }));
});

test("[검토 3] 지급일 미상 행이 있으면 아직 지급 전일 수 있다고 알린다", async () => {
  handler = suggestRoute();
  renderUsd();
  await loadSuggestions();
  assert.match(document.body.textContent ?? "", /아직 지급되지 않았을 수 있습니다/);
});

test("[검토 4] 같은 지급일의 정규·추가 배당 두 행을 따로 고를 수 있다", async () => {
  const base = { source: "nasdaq", currency: "USD", exDate: "2025-11-10", payDate: "2025-11-13", basis: "gross" };
  handler = suggestRoute([
    { ...base, perShareAmount: "0.42", grossTotal: "5.25" },
    { ...base, perShareAmount: "0.03", grossTotal: "0.38" },
  ]);
  renderUsd();
  await loadSuggestions();
  assert.equal(fillButtons().length, 2);
  assert.notEqual(fillButtons()[0].getAttribute("aria-label"), fillButtons()[1].getAttribute("aria-label"));
  rtl.fireEvent.click(fillButtons()[1]);
  assert.equal(value(/세전 배당금/), "0.38");
});

test("[검토 5] 늦게 온 이전 종목 응답이 지금 종목의 목록을 지우지 않는다", async () => {
  let releaseAapl: (r: Response) => void = () => {};
  handler = (call) => {
    if (!call.url.startsWith("/api/market/us-dividend")) return json({});
    if (call.url.includes("symbol=AAPL")) return new Promise<Response>((resolve) => (releaseAapl = resolve));
    return json({ source: "nasdaq", suggestions: [{ ...suggestions[0], grossTotal: "0.78" }] });
  };
  rtl.render(React.createElement(DividendClient, { holdings: [aapl, msft], initialDividends: [], userId: "u", foreignWritesEnabled: true, currencies }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: aapl.id } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당 제안 불러오기" }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: msft.id } });
  await loadSuggestions();
  releaseAapl(json({ source: "nasdaq", suggestions }));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(fillButtons().length, 1, "MSFT 목록이 남아 있다");
  assert.match(document.body.textContent ?? "", /0\.78/);
});

test("[검토 7] 자동 메모는 새 제안으로 바뀌고, 사용자가 고친 메모는 그대로 둔다", async () => {
  handler = suggestRoute();
  renderUsd();
  await loadSuggestions();
  rtl.fireEvent.click(fillButtons()[0]);
  assert.match(value("메모 (선택)"), /2025-11-10/);
  rtl.fireEvent.click(fillButtons()[1]);
  assert.match(value("메모 (선택)"), /Yahoo.*2025-08-11/, "다른 제안으로 채우면 자동 메모도 새 제안을 가리킨다");
  rtl.fireEvent.change(rtl.screen.getByLabelText("메모 (선택)"), { target: { value: "특별배당 포함" } });
  rtl.fireEvent.click(fillButtons()[0]);
  assert.equal(value("메모 (선택)"), "특별배당 포함");
});

// ── 2차 교차 검토 회귀 ─────────────────────────────────────────
test("[2차 1] 채운 뒤 사용자가 지우고 같은 값을 다시 친 칸은 사용자 값이다 — 종목을 바꿔도 남긴다", async () => {
  handler = suggestRoute();
  rtl.render(React.createElement(DividendClient, { holdings: [aapl, msft], initialDividends: [], userId: "u", foreignWritesEnabled: true, currencies }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: aapl.id } });
  await loadSuggestions();
  rtl.fireEvent.click(fillButtons()[0]);
  const autoMemo = value("메모 (선택)");
  // 세 칸 모두 지웠다가 같은 값을 직접 다시 친다
  for (const [label, v] of [[/세전 배당금/, "3.25"], ["날짜", "2025-11-13"], ["메모 (선택)", autoMemo]] as const) {
    rtl.fireEvent.change(rtl.screen.getByLabelText(label), { target: { value: "" } });
    rtl.fireEvent.change(rtl.screen.getByLabelText(label), { target: { value: v } });
  }
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: msft.id } });
  assert.equal(value(/세전 배당금/), "3.25");
  assert.equal(value("날짜"), "2025-11-13");
  assert.equal(value("메모 (선택)"), autoMemo);
});

test("[2차 1] 손대지 않은 칸만 지운다 — 금액만 다시 친 경우 날짜·자동 메모는 지운다", async () => {
  handler = suggestRoute();
  rtl.render(React.createElement(DividendClient, { holdings: [aapl, msft], initialDividends: [], userId: "u", foreignWritesEnabled: true, currencies }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: aapl.id } });
  await loadSuggestions();
  rtl.fireEvent.click(fillButtons()[0]);
  // 한 글자 지웠다가 다시 쳐 같은 값으로 돌아온다
  rtl.fireEvent.change(rtl.screen.getByLabelText(/세전 배당금/), { target: { value: "3.2" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/세전 배당금/), { target: { value: "3.25" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: msft.id } });
  assert.equal(value(/세전 배당금/), "3.25");
  assert.equal(value("날짜"), today());
  assert.equal(value("메모 (선택)"), "");
});

test("[2차 1] 사용자가 같은 글자로 다시 친 메모는 다른 제안으로 채워도 바꾸지 않는다", async () => {
  handler = suggestRoute();
  renderUsd();
  await loadSuggestions();
  rtl.fireEvent.click(fillButtons()[0]);
  const autoMemo = value("메모 (선택)");
  rtl.fireEvent.change(rtl.screen.getByLabelText("메모 (선택)"), { target: { value: "" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("메모 (선택)"), { target: { value: autoMemo } });
  rtl.fireEvent.click(fillButtons()[1]);
  assert.equal(value("메모 (선택)"), autoMemo);
});

// ── 화면 점검 회귀 ─────────────────────────────────────────────
test("[화면 2] 안내 조사: '10주로', '12.5주로' — '주으로' 가 아니다", async () => {
  handler = suggestRoute();
  for (const [h, shares] of [[{ ...aapl, shares_dec: "10" }, "10"], [aapl, "12.5"]] as const) {
    rtl.cleanup();
    rtl.render(React.createElement(DividendClient, { holdings: [h], initialDividends: [], userId: "u", foreignWritesEnabled: true, currencies }));
    rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: h.id } });
    await loadSuggestions();
    const text = document.body.textContent ?? "";
    assert.match(text, new RegExp(`지금 보유 수량 ${shares.replace(".", "\\.")}주로 계산한`));
    assert.doesNotMatch(text, /주으로/);
  }
});

test("[화면 1] 좁은 화면: 날짜는 줄바꿈되지 않는 덩어리이고, 행은 좁으면 세로(금액·버튼은 아래 줄), sm 이상은 가로", async () => {
  handler = suggestRoute();
  renderUsd();
  await loadSuggestions();
  const rows = rtl.screen.getByTestId("us-dividend-suggest").querySelectorAll("li");
  assert.equal(rows.length, 2);
  for (const li of rows) {
    const cls = li.className.split(/\s+/);
    assert.ok(cls.includes("flex-col") && cls.includes("sm:flex-row") && cls.includes("sm:items-center"), li.className);
  }
  // 날짜가 들어간 조각은 모두 whitespace-nowrap 안에 통째로 있다
  const nowrap = [...rows[0].querySelectorAll(".whitespace-nowrap")].map((el) => el.textContent);
  assert.ok(nowrap.includes("지급일 2025-11-13"), JSON.stringify(nowrap));
  assert.ok(nowrap.includes("배당락일 2025-11-10"), JSON.stringify(nowrap));
  const yahooNowrap = [...rows[1].querySelectorAll(".whitespace-nowrap")].map((el) => el.textContent);
  assert.ok(yahooNowrap.includes("지급일 미상") && yahooNowrap.includes("배당락일 2025-08-11"), JSON.stringify(yahooNowrap));
});

test("[화면 3] 날짜 없이 '배당금 추가'를 누르면 날짜 칸 아래에 안내가 보이고 날짜 칸으로 포커스가 간다", async () => {
  handler = suggestRoute();
  renderUsd();
  await loadSuggestions();
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: /지급일 미상.*칸 채우기/ }));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당금 추가" }));
  await new Promise((r) => setTimeout(r, 20));
  const dateInput = rtl.screen.getByLabelText("날짜") as HTMLInputElement;
  const describedBy = dateInput.getAttribute("aria-describedby");
  assert.ok(describedBy, "날짜 칸이 안내를 가리킨다");
  assert.equal(document.getElementById(describedBy!)?.textContent, "날짜(지급일)를 입력해 주세요.");
  assert.equal(dateInput.getAttribute("aria-invalid"), "true");
  assert.equal(document.activeElement, dateInput, "날짜 칸으로 포커스가 간다(화면도 그리로 스크롤된다)");
  assert.deepEqual(writes(), []);
  // 날짜를 넣으면 칸 아래 안내는 사라진다
  rtl.fireEvent.change(dateInput, { target: { value: "2025-08-14" } });
  assert.equal(dateInput.getAttribute("aria-invalid"), null);
  assert.equal(document.getElementById(describedBy!), null);
});

// ── 화면 재점검 회귀 ───────────────────────────────────────────
function trackScroll(reduce = false) {
  // 포커스와 스크롤을 일어난 순서대로 적는다(스크롤 시점의 대상 클래스도 — 숨김 상태가 아니어야 위치가 맞다)
  const log: ({ focus: string } | { scroll: string; opts: ScrollIntoViewOptions | undefined; cls: string })[] = [];
  const proto = window.HTMLElement.prototype as HTMLElement & { scrollIntoView: (o?: ScrollIntoViewOptions) => void };
  const prevScroll = proto.scrollIntoView;
  proto.scrollIntoView = function (this: HTMLElement, opts?: ScrollIntoViewOptions) {
    log.push({ scroll: this.id, opts, cls: this.className });
  };
  const onFocus = (e: Event) => log.push({ focus: (e.target as HTMLElement).id });
  document.addEventListener("focusin", onFocus, true);
  const prevMatch = window.matchMedia;
  window.matchMedia = ((q: string) => ({ matches: reduce && q.includes("prefers-reduced-motion"), media: q, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as typeof window.matchMedia;
  return {
    log,
    restore: () => { proto.scrollIntoView = prevScroll; window.matchMedia = prevMatch; document.removeEventListener("focusin", onFocus, true); },
  };
}

const scrolls = (log: ReturnType<typeof trackScroll>["log"]) => log.filter((e) => "scroll" in e);

test("[재점검 1·스크롤] 지급일 있음: 세전 칸 포커스 뒤에 채움 안내로 스크롤(부드럽게) — 안내·세전 라벨이 고정 헤더 아래(scroll-mt)", async () => {
  const t = trackScroll(false);
  try {
    handler = suggestRoute();
    renderUsd();
    await loadSuggestions();
    const live = rtl.screen.getByTestId("us-dividend-applied");
    assert.equal(live.getAttribute("role"), "status", "채우기 전부터 있는 상태 영역");
    assert.equal(live.textContent, "");
    rtl.fireEvent.click(fillButtons()[0]);
    await rtl.waitFor(() => assert.equal(scrolls(t.log).length, 1));
    const focusAt = t.log.findIndex((e) => "focus" in e && e.focus === "dividend-gross");
    const scrollAt = t.log.findIndex((e) => "scroll" in e);
    assert.ok(focusAt >= 0 && focusAt < scrollAt, `포커스가 먼저, 스크롤이 나중: ${JSON.stringify(t.log)}`);
    const sc = t.log[scrollAt] as { scroll: string; opts: ScrollIntoViewOptions; cls: string };
    assert.equal(sc.scroll, "us-dividend-applied");
    assert.deepEqual(sc.opts, { block: "start", behavior: "smooth" });
    assert.ok(sc.cls.split(" ").includes("scroll-mt-24") && !sc.cls.split(" ").includes("sr-only"), `스크롤 시점에 안내가 보이는 상태: ${sc.cls}`);
    assert.equal(document.activeElement, rtl.screen.getByLabelText(/세전 배당금/));
    assert.match(live.textContent ?? "", /세전 배당금과 날짜\(지급일 2025-11-13\)를 채웠습니다/);
  } finally {
    t.restore();
  }
});

test("[재점검 1·스크롤] 지급일 미상: 날짜 칸 포커스(브라우저가 가운데로 옮겨도) 뒤에 채움 안내로 다시 스크롤, 모션 줄이기면 즉시", async () => {
  const t = trackScroll(true);
  try {
    handler = suggestRoute();
    renderUsd();
    await loadSuggestions();
    rtl.fireEvent.click(fillButtons()[1]);
    await rtl.waitFor(() => assert.equal(scrolls(t.log).length, 1));
    const focusAt = t.log.findIndex((e) => "focus" in e && e.focus === "dividend-form-3");
    const scrollAt = t.log.findIndex((e) => "scroll" in e);
    assert.ok(focusAt >= 0 && focusAt < scrollAt, `날짜 칸 포커스 뒤에 스크롤: ${JSON.stringify(t.log)}`);
    const sc = t.log[scrollAt] as { scroll: string; opts: ScrollIntoViewOptions; cls: string };
    assert.equal(sc.scroll, "us-dividend-applied");
    assert.deepEqual(sc.opts, { block: "start", behavior: "auto" });
    assert.ok(!sc.cls.split(" ").includes("sr-only"));
    assert.equal(document.activeElement, rtl.screen.getByLabelText("날짜"));
  } finally {
    t.restore();
  }
});

// ── 최종 교차 검토 회귀 ───────────────────────────────────────
const saveRoute = (call: Call) => {
  if (call.url.startsWith("/api/market/us-dividend")) return json({ source: "nasdaq", suggestions });
  if (call.url === "/api/dividends" && call.method === "POST") return json({ id: `d${writes().length}` }, 201);
  if (call.url === "/api/dividends") return json([]);
  return json({});
};
const posts = () => writes().filter((c) => c.url === "/api/dividends").map((c) => c.body!);

test("[최종] 제안 지급일을 편집 없이 저장한 뒤 다른 종목을 금액만 넣어 저장하면 날짜는 오늘이다(이전 종목 지급일이 아니다)", async () => {
  handler = saveRoute;
  rtl.render(React.createElement(DividendClient, { holdings: [aapl, msft], initialDividends: [], userId: "u", foreignWritesEnabled: true, currencies }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: aapl.id } });
  await loadSuggestions();
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "지급일 2025-11-13 주당 0.26 배당으로 칸 채우기" }));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당금 추가" }));
  await rtl.waitFor(() => assert.equal(posts().length, 1));
  assert.equal(posts()[0].holdingId, aapl.id);
  assert.equal(posts()[0].date, "2025-11-13");
  await rtl.waitFor(() => assert.equal((rtl.screen.getByLabelText("종목") as HTMLSelectElement).value, ""));

  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: msft.id } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/세전 배당금/), { target: { value: "1.00" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당금 추가" }));
  await rtl.waitFor(() => assert.equal(posts().length, 2));
  assert.equal(posts()[1].holdingId, msft.id);
  assert.equal(posts()[1].grossAmount, "1.00");
  assert.equal(posts()[1].date, today(), "MSFT 에 AAPL 지급일이 들어가지 않는다");
});

test("[최종] 사용자가 직접 넣은 날짜는 저장 뒤에도 남는다(기존 동작) — 제안을 채운 뒤 날짜를 고친 경우도 같다", async () => {
  handler = saveRoute;
  rtl.render(React.createElement(DividendClient, { holdings: [aapl, msft], initialDividends: [], userId: "u", foreignWritesEnabled: true, currencies }));
  // (가) 제안 없이 직접 넣은 날짜
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: aapl.id } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/세전 배당금/), { target: { value: "2.00" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("날짜"), { target: { value: "2025-10-01" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당금 추가" }));
  await rtl.waitFor(() => assert.equal(posts().length, 1));
  await rtl.waitFor(() => assert.equal((rtl.screen.getByLabelText("종목") as HTMLSelectElement).value, ""));
  assert.equal(value("날짜"), "2025-10-01");
  // (나) 제안을 채운 뒤 날짜를 사용자가 고침
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: aapl.id } });
  await loadSuggestions();
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "지급일 2025-11-13 주당 0.26 배당으로 칸 채우기" }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("날짜"), { target: { value: "2025-11-14" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당금 추가" }));
  await rtl.waitFor(() => assert.equal(posts().length, 2));
  assert.equal(posts()[1].date, "2025-11-14");
  await rtl.waitFor(() => assert.equal((rtl.screen.getByLabelText("종목") as HTMLSelectElement).value, ""));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: msft.id } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/세전 배당금/), { target: { value: "1.00" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당금 추가" }));
  await rtl.waitFor(() => assert.equal(posts().length, 3));
  assert.equal(posts()[2].date, "2025-11-14");
});
