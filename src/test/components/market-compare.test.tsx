import test, { after, before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";

mock.module("next/navigation", {
  namedExports: {
    useRouter: () => ({ push: () => {}, refresh: () => {}, prefetch: () => {} }),
  },
});

let render: typeof import("@testing-library/react").render;
let screen: typeof import("@testing-library/react").screen;
let fireEvent: typeof import("@testing-library/react").fireEvent;
let cleanup: typeof import("@testing-library/react").cleanup;
let act: typeof import("@testing-library/react").act;
let CompareClient: typeof import("@/app/dashboard/compare/compare-client").CompareClient;
let MarketClient: typeof import("@/app/dashboard/market/market-client").MarketClient;

const realFetch = globalThis.fetch;
let calls: { url: string; method: string; body: unknown }[] = [];

const ETFS = [
  { code: "360750", name: "TIGER 미국S&P500", price: 24265, change: 255, changePct: 1.06, volume: 23_664_017, tradingValue: 572_731_000_000, category: "미국" },
  { code: "069500", name: "KODEX 200", price: 57490, change: 100, changePct: 0.17, volume: 1_000_000, tradingValue: 57_490_000_000, category: "코스피" },
];

before(async () => {
  setupDom();
  ({ render, screen, fireEvent, cleanup, act } = await import("@testing-library/react"));
  ({ CompareClient } = await import("@/app/dashboard/compare/compare-client"));
  ({ MarketClient } = await import("@/app/dashboard/market/market-client"));
});

after(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  cleanup();
  calls = [];
  window.localStorage.clear();
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? "GET", body });
    if (url.startsWith("/api/market/search")) return new Response(JSON.stringify({ etfs: ETFS }));
    if (url === "/api/holdings" && init?.method === "POST") return new Response(JSON.stringify({ holding: { id: "n1" } }), { status: 201 });
    if (url.startsWith("/api/market/indices")) return new Response(JSON.stringify({ indices: [] }));
    if (url.startsWith("/api/market/news")) return new Response(JSON.stringify({ news: [] }));
    if (url === "/api/prices") return new Response(JSON.stringify({ prices: { "360750": 24500 }, errors: [] }));
    return new Response("{}");
  }) as typeof fetch;
});

test("ETF 비교: 상단에 참고 정보·투자 권유 아님 고지, 기본 정렬은 이름순이며 거래량·거래대금은 정렬 기준으로 고를 수 있다", async () => {
  render(<CompareClient holdings={[]} />);
  assert.ok(screen.getByText(/참고 정보이며 투자 권유가 아닙니다/));

  const sort = screen.getByLabelText("정렬") as HTMLSelectElement;
  assert.equal(sort.value, "name");
  assert.deepEqual([...sort.options].map((o) => o.textContent), ["이름순", "거래량 많은 순", "거래대금 많은 순"]);
  await screen.findByText("TIGER 미국S&P500");
  assert.match(calls.find((c) => c.url.startsWith("/api/market/search"))!.url, /sort=name/);

  fireEvent.change(sort, { target: { value: "value" } });
  assert.match(calls.filter((c) => c.url.startsWith("/api/market/search")).at(-1)!.url, /sort=value/);

  // 목록에 거래량·거래대금을 함께 보인다(순위 번호 없음)
  assert.ok(await screen.findByText(/거래대금 5,727억 3,100만원/));
  assert.equal(screen.queryByText(/TOP|순위|인기/), null);
});

test("ETF 비교: '내 종목에 추가'는 현재 계좌에 0주로 추가하고 주문이 아니라고 알린다", async () => {
  render(<CompareClient holdings={[]} />);
  await screen.findByText("TIGER 미국S&P500");
  const add = screen.getByRole("button", { name: "TIGER 미국S&P500 종목을 내 종목 목록에 0주로 추가(주문 아님)" });
  assert.equal(add.textContent, "내 종목에 추가");
  fireEvent.click(add);

  const status = await screen.findByRole("status");
  assert.match(status.textContent ?? "", /종목 목록에 0주로 추가했습니다\. 주문은 실행되지 않습니다\./);
  const post = calls.find((c) => c.url === "/api/holdings" && c.method === "POST")!;
  assert.deepEqual(
    { shares: (post.body as { shares: number }).shares, target: (post.body as { target_pct: number }).target_pct },
    { shares: 0, target: 0 }
  );
});

test("시장 현황: 거래량 순위 목록 없이 주요 지수와 내 보유 종목 시세만, 뉴스는 외부 기사라고 밝힌다", async () => {
  render(
    <MarketClient
      holdings={[
        { id: "h1", code: "360750", name: "TIGER 미국S&P500", shares: 300, currentPrice: 21430 },
        { id: "h2", code: "", name: "코드 없는 종목", shares: 1, currentPrice: 0 },
      ]}
    />
  );
  assert.ok(screen.getByRole("heading", { name: "주요 지수" }));
  assert.ok(screen.getByRole("heading", { name: "내 보유 종목 시세" }));
  assert.equal(screen.queryByText(/거래량 TOP|TOP 10/), null);
  assert.ok(screen.getByText(/투자 권유가 아닙니다/));
  assert.ok(screen.getByText("21,430원"));
  assert.equal(screen.queryByText("코드 없는 종목"), null);
  assert.equal(calls.some((c) => c.url.includes("/api/market/volume")), false);

  fireEvent.click(screen.getByRole("button", { name: "지금 시세 조회" }));
  assert.ok(await screen.findByText("24,500원"));
  assert.ok(screen.getByText("방금 조회"));
  assert.deepEqual(calls.find((c) => c.url === "/api/prices")!.body, { codes: ["360750"] });
});

test("시장 현황: 뉴스 조회에 실패하면 '불러오지 못했습니다', 결과가 없으면 '찾을 수 없습니다'", async () => {
  const base = globalThis.fetch;
  let failed = true;
  globalThis.fetch = (async (url: string, init?: RequestInit) =>
    url.startsWith("/api/market/news")
      ? new Response(JSON.stringify(failed ? { news: [], error: "조회 실패" } : { news: [] }))
      : base(url, init)) as typeof fetch;

  render(<MarketClient holdings={[]} />);
  assert.ok(await screen.findByText(/뉴스를 불러오지 못했습니다/));

  failed = false;
  fireEvent.click(screen.getByRole("button", { name: "채권" }));
  assert.ok(await screen.findByText("뉴스를 찾을 수 없습니다."));
  assert.equal(screen.queryByText(/뉴스를 불러오지 못했습니다/), null);
});

/** 뉴스 요청을 붙잡아 두고 테스트가 원하는 순서로 응답한다 */
function holdNewsRequests() {
  const base = globalThis.fetch;
  const pending: ((body: unknown) => Promise<void>)[] = [];
  globalThis.fetch = ((url: string, init?: RequestInit) =>
    url.startsWith("/api/market/news")
      ? new Promise<Response>((resolve) => {
          // json() 이 스트림을 읽지 않고 바로 풀리게 해, act 가 끝날 때 화면 반영까지 끝나 있게 한다
          pending.push((body) => act(async () => resolve({ ok: true, json: async () => body } as Response)));
        })
      : base(url, init)) as typeof fetch;
  return pending;
}

const article = (title: string) => ({ title, link: "https://news.example.com/x", source: "예시뉴스", date: "" });

for (const [label, late] of [
  ["실패", { news: [], error: "조회 실패" }],
  ["성공", { news: [article("연금 기사")] }],
] as const) {
  test(`시장 현황: 늦게 도착한 이전 검색어의 ${label} 응답은 버린다`, async () => {
    const pending = holdNewsRequests();
    render(<MarketClient holdings={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "채권" }));
    await pending[1]({ news: [article("채권 기사")] });
    await pending[0](late);

    assert.ok(screen.getByText("채권 기사"));
    assert.ok(screen.queryByText("연금 기사") === null);
    assert.ok(screen.queryByText(/뉴스를 불러오지 못했습니다/) === null);
  });
}

test("시장 현황: 이전 검색어 응답이 먼저 와도 최신 요청이 끝날 때까지 불러오는 중이다", async () => {
  const pending = holdNewsRequests();
  render(<MarketClient holdings={[]} />);
  fireEvent.click(screen.getByRole("button", { name: "채권" }));
  await pending[0]({ news: [article("연금 기사")] });

  assert.ok(screen.queryByText("연금 기사") === null);
  assert.ok(screen.queryByText("뉴스를 찾을 수 없습니다.") === null);

  await pending[1]({ news: [article("채권 기사")] });
  assert.ok(screen.getByText("채권 기사"));
});

const usdHolding = {
  id: "f1", user_id: "u", account_id: "a", code: "360750", name: "애플", category: "주식", sub_category: "미장",
  current_price: 0, shares: 0, target_pct: 0, expense_ratio: 0, created_at: "", updated_at: "",
  currency_code: "USD", shares_dec: "2.5", current_price_dec: "210.5",
};

test("시장 현황: 외화 보유 종목은 목록에서 빠지지 않고 원본 수량·원본 통화 가격으로 보이며, 시세 조회에는 국내 종목만 보낸다", async () => {
  render(
    <MarketClient
      holdings={[
        { id: "h1", code: "360750", name: "KODEX 200", shares: 3, currentPrice: 36000 },
        { id: "f1", code: "AAPL", name: "애플", shares: 0, currentPrice: 0, currencyCode: "USD", sharesDec: "2.5", currentPriceDec: "210.5" },
        { id: "f2", code: "MSFT", name: "수량 없는 외화", shares: 0, currentPrice: 0, currencyCode: "USD", sharesDec: "0", currentPriceDec: null },
      ]}
    />
  );
  assert.ok(screen.getByText("애플"));
  assert.ok(screen.getByText(/AAPL · 2\.5주 보유/));
  assert.ok(screen.getByText(/\$210\.50|210\.5/));
  assert.equal(screen.queryByText("수량 없는 외화"), null);
  assert.ok(screen.getByText("36,000원"));
  fireEvent.click(screen.getByRole("button", { name: "지금 시세 조회" }));
  await screen.findByText("방금 조회");
  assert.deepEqual(calls.find((c) => c.url === "/api/prices")!.body, { codes: ["360750"] });
});

test("ETF 비교: 외화 보유 종목의 내 보유수량은 shares_dec(소수 가능)로 보인다", async () => {
  render(<CompareClient holdings={[usdHolding] as never} />);
  await screen.findByText("TIGER 미국S&P500");
  fireEvent.click(screen.getByText("TIGER 미국S&P500").closest("button")!);
  fireEvent.click(screen.getByText("KODEX 200").closest("button")!);
  assert.match(document.body.textContent ?? "", /2\.5주/);
});
