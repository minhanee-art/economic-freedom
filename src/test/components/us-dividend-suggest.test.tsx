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

  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "2025-11-13 배당으로 칸 채우기" }));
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
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당락일 2025-08-11 배당으로 칸 채우기" }));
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
