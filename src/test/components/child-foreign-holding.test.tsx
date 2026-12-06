// 자녀 계좌 해외 종목 추가(웹)
//   - 요청 본문: POST /api/children/:id/holdings {instrumentId, name?, shares, avgPrice} — 문자열 그대로, 환율·결제액·목표 비중은 보내지 않는다
//   - foreign_writes_enabled 가 false 면 해외 종목 추가를 숨기고 검색도 하지 않는다
//   - 기존 대시보드 사용처(childId 없음)는 그대로 POST /api/holdings
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";

let rtl: typeof import("@testing-library/react");
let React: typeof import("react");
let form: typeof import("@/components/portfolio/foreign-holding-form");
let ChildDetailClient: typeof import("@/app/dashboard/children/[id]/child-detail-client").ChildDetailClient;
let toForeignSearchItems: typeof import("@/app/dashboard/children/[id]/child-detail-client").toForeignSearchItems;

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
  form = await import("@/components/portfolio/foreign-holding-form");
  ({ ChildDetailClient, toForeignSearchItems } = await import("@/app/dashboard/children/[id]/child-detail-client"));
});

after(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  rtl.cleanup();
  calls = [];
  handler = () => json({});
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = {
      url: typeof input === "string" ? input : input.toString(),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : null,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
});

const CHILD_ID = "22222222-0000-4000-8000-000000000001";
const INSTRUMENT_ID = "33333333-0000-4000-8000-000000000001";
const currencies = [
  { code: "KRW", minor_unit: 0, name: "원", symbol: "₩" },
  { code: "USD", minor_unit: 2, name: "달러", symbol: "$" },
];

const foreignRow = {
  id: "44444444-0000-4000-8000-000000000001",
  child_id: CHILD_ID,
  code: "AAPL",
  name: "애플",
  shares: null,
  avg_price: null,
  current_price: null,
  currency: "USD",
  valuation: {
    currency_code: "USD",
    shares_dec: "0.5",
    current_price_original: "210",
    avg_price_original: "180.5",
    market_value_original: "105",
    total_cost_original: "90.25",
    market_value_krw: "147000",
    cost_krw: "126350",
    cost_krw_basis: "current_fx",
    price_pnl_krw: 20650,
    fx_pnl_krw: null,
    fee_other_krw: null,
    cost_at_trade_fx_krw: null,
    fx_rate: "1400",
    fx_status: "fresh",
    fx_as_of: "2026-12-05",
    fx_is_stale: false,
    valuation_included: true,
  },
};

function route(call: Call) {
  const url = new URL(call.url, "https://x.test");
  if (url.pathname === "/api/market/search-stocks") {
    return json({
      items: [
        { code: "005930", name: "삼성전자", price: 70000, category: "", kind: "stock", market: "KOSPI" },
        { code: "AAPL", name: "애플", price: null, category: "", kind: "stock", market: "NASDAQ", quoteCode: "AAPL.O", nationCode: "USA" },
      ],
    });
  }
  if (url.pathname === "/api/instruments") {
    return json({
      instrument: { id: INSTRUMENT_ID, ticker: "AAPL", name: "Apple Inc", currency: "USD", market: "NASDAQ", assetType: "stock" },
      quote: { price: "210", currency: "USD" },
    });
  }
  if (url.pathname === `/api/children/${CHILD_ID}/holdings` && call.method === "POST") {
    return json({ id: foreignRow.id, code: "AAPL", name: "애플", currency_code: "USD" }, 201);
  }
  if (url.pathname === `/api/children/${CHILD_ID}/holdings`) return json([foreignRow]);
  if (url.pathname === "/api/holdings") return json({ id: "h1" }, 201);
  return json({});
}

function renderChild(foreignWritesEnabled: boolean, initialHoldings: unknown[] = []) {
  rtl.render(
    React.createElement(ChildDetailClient, {
      child: { id: CHILD_ID, name: "첫째", birth_date: "2020-01-01", created_at: "2026-01-01" },
      initialGifts: [],
      initialHoldings: initialHoldings as never,
      currencies,
      foreignWritesEnabled,
    }),
  );
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "보유 종목" }));
}

// ── 순수 함수 ────────────────────────────────────────────────────────

test("자녀 해외 보유 요청 본문: 입력 문자열 그대로, 환율·결제액·수수료·목표 비중·현재가는 없다", () => {
  const req = form.buildChildForeignHoldingRequest(CHILD_ID, {
    instrumentId: INSTRUMENT_ID,
    displayName: " 애플 ",
    shares: "0.12345678",
    avgPrice: "180.500001",
  });
  assert.equal(req.url, `/api/children/${CHILD_ID}/holdings`);
  assert.deepEqual(req.body, { instrumentId: INSTRUMENT_ID, name: "애플", shares: "0.12345678", avgPrice: "180.500001" });
});

test("자녀 해외 보유 요청 본문: 수량이 없으면 shares \"0\" 만, 평단은 보내지 않는다. 이름이 비면 서버 종목명을 쓴다", () => {
  const req = form.buildChildForeignHoldingRequest(CHILD_ID, { instrumentId: INSTRUMENT_ID, displayName: "  ", shares: "", avgPrice: "12" });
  assert.deepEqual(req.body, { instrumentId: INSTRUMENT_ID, shares: "0" });
});

test("검색 응답에서 해외 종목(quoteCode 있음)만 고른다", () => {
  const items = toForeignSearchItems({
    items: [
      { code: "005930", name: "삼성전자", market: "KOSPI" },
      { code: "AAPL", name: "애플", market: "NASDAQ", quoteCode: "AAPL.O" },
      { code: "", name: "빈 코드", quoteCode: "X" },
    ],
  });
  assert.deepEqual(items, [{ code: "AAPL", name: "애플", market: "NASDAQ", quoteCode: "AAPL.O" }]);
  assert.deepEqual(toForeignSearchItems(null), []);
});

// ── 화면 ─────────────────────────────────────────────────────────────

test("외화 입력이 닫혀 있으면(foreign_writes_enabled false) 해외 종목 추가가 보이지 않고 검색도 하지 않는다", async () => {
  handler = route;
  renderChild(false);
  assert.equal(rtl.screen.queryByTestId("child-foreign-add"), null);
  assert.equal(rtl.screen.queryByLabelText("해외 종목 검색"), null);
  assert.ok(rtl.screen.getByLabelText("종목코드"), "국내 종목 추가는 그대로");
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!calls.some((c) => c.url.includes("/api/market/search-stocks")));
});

test("자녀 계좌 해외 종목 추가: include=foreign 검색 → 선택 → 원본 통화 문자열로 자녀 보유 저장 → 목록 새로고침", async () => {
  handler = route;
  renderChild(true);
  rtl.fireEvent.change(rtl.screen.getByLabelText("해외 종목 검색"), { target: { value: "애플" } });
  const pick = await rtl.screen.findByRole("button", { name: /AAPL/ }, { timeout: 2000 });
  const search = calls.find((c) => c.url.includes("/api/market/search-stocks"))!;
  const params = new URL(search.url, "https://x.test").searchParams;
  assert.equal(params.get("include"), "foreign");
  assert.equal(params.get("q"), "애플");
  assert.equal(rtl.screen.queryByRole("button", { name: /삼성전자/ }), null, "국내 결과는 해외 추가 목록에 넣지 않는다");

  rtl.fireEvent.click(pick);
  await rtl.waitFor(() => assert.ok(rtl.screen.getByTestId("foreign-holding-form").textContent?.includes("AAPL")));
  assert.deepEqual(calls.find((c) => c.url === "/api/instruments")!.body, { quoteCode: "AAPL.O" });
  // 자녀 보유는 목표 비중·환율·결제액을 저장하지 않으므로 입력도 없다
  assert.equal(rtl.screen.queryByLabelText(/목표 비중/), null);

  rtl.fireEvent.change(rtl.screen.getByLabelText(/^보유수량/), { target: { value: "0.5" } });
  assert.equal(rtl.screen.queryByLabelText(/거래 당시 환율/), null);
  assert.equal(rtl.screen.queryByLabelText(/실제 원화 결제액/), null);
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^평균단가/), { target: { value: "180.5" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "해외 종목 추가" }));

  await rtl.waitFor(() => assert.ok(rtl.screen.queryByTestId("child-foreign-holding")));
  const post = calls.find((c) => c.method === "POST" && c.url === `/api/children/${CHILD_ID}/holdings`)!;
  assert.deepEqual(post.body, { instrumentId: INSTRUMENT_ID, name: "애플", shares: "0.5", avgPrice: "180.5" });
  assert.ok(!calls.some((c) => c.url === "/api/holdings"), "내 보유로 저장하지 않는다");
  assert.ok(calls.some((c) => c.method === "GET" && c.url === `/api/children/${CHILD_ID}/holdings`), "평가가 붙은 목록을 다시 받는다");
  assert.ok(rtl.screen.getByText("\"애플\" 종목을 추가했습니다."));
});

test("자녀 계좌 해외 추가: 수량이 있는데 평단이 없으면 저장하지 않는다", async () => {
  handler = route;
  rtl.render(
    React.createElement(form.ForeignHoldingForm, { quoteCode: "AAPL.O", displayName: "애플", childId: CHILD_ID, onAdded: () => {} }),
  );
  await rtl.screen.findByTestId("foreign-holding-form");
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^보유수량/), { target: { value: "1" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "해외 종목 추가" }));
  await rtl.screen.findByText(/평균단가\(USD\)를 입력해 주세요/);
  assert.ok(!calls.some((c) => c.method === "POST" && c.url.includes("/holdings")));
});

test("기존 사용처(childId 없음)는 그대로 POST /api/holdings {instrument_id, target_pct, shares, avg_price}", async () => {
  handler = route;
  let added = "";
  rtl.render(
    React.createElement(form.ForeignHoldingForm, { quoteCode: "AAPL.O", displayName: "애플", onAdded: (n: string) => (added = n) }),
  );
  await rtl.screen.findByTestId("foreign-holding-form");
  assert.ok(rtl.screen.getByLabelText(/목표 비중/));
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^보유수량/), { target: { value: "2" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^평균단가/), { target: { value: "200" } });
  assert.ok(rtl.screen.getByLabelText(/실제 원화 결제액/));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "해외 종목 추가" }));
  await rtl.waitFor(() => assert.equal(added, "Apple Inc"));
  const post = calls.find((c) => c.url === "/api/holdings")!;
  assert.deepEqual(post.body, { instrument_id: INSTRUMENT_ID, target_pct: 0, shares: "2", avg_price: "200" });
  assert.ok(!calls.some((c) => c.url.includes("/api/children/")));
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

async function pickForeign(query: string) {
  rtl.fireEvent.change(rtl.screen.getByLabelText("해외 종목 검색"), { target: { value: query } });
  rtl.fireEvent.click(await rtl.screen.findByRole("button", { name: /AAPL/ }, { timeout: 2000 }));
  await rtl.waitFor(() => assert.ok(rtl.screen.getByTestId("foreign-holding-form").textContent?.includes("AAPL")));
}

test("저장 중 다른 종목을 골라 입력하면, 늦게 온 앞 저장 응답이 지금 선택·검색어·입력을 지우지 않는다", async () => {
  const post = deferred<Response>();
  handler = (call) =>
    call.method === "POST" && call.url === `/api/children/${CHILD_ID}/holdings` ? post.promise : route(call);
  renderChild(true);
  await pickForeign("애플");
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^보유수량/), { target: { value: "0.5" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^평균단가/), { target: { value: "180.5" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "해외 종목 추가" }));
  await rtl.waitFor(() => assert.ok(calls.some((c) => c.method === "POST")));

  // A 저장이 끝나기 전에 검색을 바꿔 다시 고르고(B 폼) 수량을 넣는다
  await pickForeign("AAPL");
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^보유수량/), { target: { value: "3" } });

  post.resolve(json({ id: foreignRow.id, code: "AAPL", name: "애플", currency_code: "USD" }, 201));
  await rtl.screen.findByText("\"애플\" 종목을 추가했습니다.");
  await rtl.waitFor(() => assert.ok(rtl.screen.queryByTestId("child-foreign-holding")));
  assert.equal((rtl.screen.getByLabelText("해외 종목 검색") as HTMLInputElement).value, "AAPL 애플");
  assert.ok(rtl.screen.getByTestId("foreign-holding-form"), "B 폼이 그대로 열려 있다");
  assert.equal((rtl.screen.getByLabelText(/^보유수량/) as HTMLInputElement).value, "3");
});

test("추가 뒤 목록 재조회가 늦게 오는 사이 삭제하면, 옛 목록으로 덮어쓰지 않고 다시 받는다", async () => {
  const krRow = {
    id: "55555555-0000-4000-8000-000000000001", child_id: CHILD_ID, code: "005930", name: "삼성전자",
    shares: 1, avg_price: 70000, current_price: 70000, created_at: "2026-01-01", updated_at: "2026-01-01",
  };
  const firstGet = deferred<Response>();
  let gets = 0;
  handler = (call) => {
    if (call.url === `/api/children/${CHILD_ID}/holdings/${krRow.id}` && call.method === "DELETE") return json({ ok: true });
    if (call.url === `/api/children/${CHILD_ID}/holdings` && call.method === "GET") {
      gets += 1;
      return gets === 1 ? firstGet.promise : json([foreignRow]);
    }
    return route(call);
  };
  renderChild(true, [krRow]);
  await pickForeign("애플");
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^보유수량/), { target: { value: "0.5" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText(/^평균단가/), { target: { value: "180.5" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "해외 종목 추가" }));
  await rtl.waitFor(() => assert.equal(gets, 1));

  // 재조회가 걸려 있는 동안 국내 종목을 지운다
  rtl.fireEvent.click(rtl.screen.getByLabelText("삼성전자 종목 삭제"));
  const confirmDelete = await rtl.screen.findByText("종목 삭제", { selector: "button" });
  await rtl.act(async () => {
    rtl.fireEvent.click(confirmDelete);
  });
  await rtl.waitFor(() => assert.equal(rtl.screen.queryByLabelText("삼성전자 종목 삭제"), null));

  // 삭제 전에 읽힌 옛 목록이 이제 도착한다
  firstGet.resolve(json([krRow, foreignRow]));
  await rtl.waitFor(() => assert.equal(gets, 2, "세대가 바뀌었으니 다시 받는다"));
  await rtl.waitFor(() => assert.ok(rtl.screen.queryByTestId("child-foreign-holding")));
  assert.equal(rtl.screen.queryByLabelText("삼성전자 종목 삭제"), null, "지운 종목이 다시 보이지 않는다");
});

test("해외 종목 추가 제출 오류: 칸 아래 오류를 상태 줄에 또 쓰지 않고 첫 오류 칸으로 포커스를 옮긴다", async () => {
  handler = route;
  rtl.render(React.createElement(form.ForeignHoldingForm, { quoteCode: "AAPL.O", displayName: "애플", onAdded: () => {} }));
  await rtl.screen.findByTestId("foreign-holding-form");
  const shares = rtl.screen.getByLabelText(/^보유수량/) as HTMLInputElement;
  rtl.fireEvent.change(shares, { target: { value: "0.123456789" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "해외 종목 추가" }));
  const text = document.getElementById("fh-shares-error")?.textContent ?? "";
  assert.match(text, /소수 8자리/);
  assert.equal(Array.from(document.querySelectorAll("p")).filter((p) => p.textContent === text).length, 1);
  assert.equal(document.activeElement, shares);
  assert.ok(!calls.some((c) => c.method === "POST" && c.url === "/api/holdings"));
});
