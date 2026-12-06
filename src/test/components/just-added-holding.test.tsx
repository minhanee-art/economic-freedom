// 대시보드에서 방금 추가한 종목이 기본 숨김 규칙(보유 0주 또는 목표 0%면 테마의 '숨김 종목')에 걸려 바로 안 보이던 문제
//   - 숨김 규칙은 그대로 둔다(목표 0%·0주 종목 정리용 — 기존 테스트가 지킨다)
//   - 추가 직후 "목표 비중 0%라 ○○ 테마의 숨김 목록에 있습니다" 안내와 바로 가기(접힌 섹션·테마·숨김 목록을 펼친다)
//   - 국내(종목코드로 찾음)·해외(POST /api/holdings 응답의 보유 id 로 찾음) 모두
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";
import type { HoldingWithPnL } from "@/types";
import type { NewHoldingPayload } from "@/components/portfolio/rebalance-alert";

let rtl: typeof import("@testing-library/react");
let React: typeof import("react");
let RebalanceAlert: typeof import("@/components/portfolio/rebalance-alert").RebalanceAlert;
let justAddedNoticeMessage: typeof import("@/components/portfolio/rebalance-alert").justAddedNoticeMessage;
let MoneyProvider: typeof import("@/components/portfolio/money").MoneyProvider;
let CATEGORIES: readonly string[];

const realFetch = globalThis.fetch;
type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const INSTRUMENT_ID = "33333333-0000-4000-8000-000000000001";
const FOREIGN_HOLDING_ID = "44444444-0000-4000-8000-000000000001";

before(async () => {
  setupDom();
  rtl = await import("@testing-library/react");
  React = await import("react");
  ({ RebalanceAlert, justAddedNoticeMessage } = await import("@/components/portfolio/rebalance-alert"));
  ({ MoneyProvider } = await import("@/components/portfolio/money"));
  ({ CATEGORIES } = await import("@/lib/constants"));
});

after(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  rtl.cleanup();
  localStorage.clear();
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: typeof input === "string" ? input : input.toString(), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    const url = new URL(call.url, "https://x.test");
    if (url.pathname === "/api/market/search-stocks") {
      return json({
        items: [
          { code: "360750", name: "TIGER 미국S&P500", market: "KOSPI", kind: "etf", price: 20_000, category: "미국" },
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
    if (url.pathname === "/api/holdings" && call.method === "POST") {
      const row = { id: FOREIGN_HOLDING_ID, code: "AAPL", name: "Apple Inc", category: "주식", target_pct: 0, shares: 0 };
      return json({ ...row, holding: row, costBasis: null, foreign: null }, 201);
    }
    return json({ candles: [] });
  }) as typeof fetch;
});

function makeHolding(overrides: Partial<HoldingWithPnL> = {}): HoldingWithPnL {
  return {
    id: "h1", user_id: "u", account_id: "a", code: "305050", name: "KODEX 200", category: "주식", sub_category: "국장",
    current_price: 10_000, shares: 10, target_pct: 100, expense_ratio: 0.15, created_at: "", updated_at: "",
    total_cost: 90_000, avg_price: 9_000, current_value: 100_000, profit_loss: 10_000, profit_loss_pct: 11.1, actual_pct: 100,
    ...overrides,
  };
}

/** 대시보드처럼: 추가하면 부모가 holdings 를 늘린다(국내는 onAddHolding, 해외는 새로고침 뒤 서버 목록) */
function Dashboard() {
  const [holdings, setHoldings] = React.useState<HoldingWithPnL[]>([makeHolding()]);
  const categoryData = CATEGORIES.map((name) => ({ name, target: name === "주식" ? 100 : 0, current: name === "주식" ? 100 : 0 }));
  return React.createElement(
    MoneyProvider,
    { currencies: [{ code: "KRW", minor_unit: 0, name: "원", symbol: "₩" }, { code: "USD", minor_unit: 2, name: "달러", symbol: "$" }], foreignWritesEnabled: true },
    React.createElement(RebalanceAlert, {
      title: "보유 종목과 목표 비중",
      collapsible: true,
      defaultCollapsed: true,
      holdings,
      categoryData,
      onAddHolding: async (payload: NewHoldingPayload) => {
        setHoldings((prev) => [
          ...prev,
          makeHolding({
            id: "new-1", code: payload.code, name: payload.name, category: payload.category, sub_category: payload.sub_category,
            target_pct: payload.target_pct, shares: payload.shares, avg_price: payload.avg_price,
            current_value: payload.shares * payload.current_price, total_cost: payload.shares * payload.avg_price, actual_pct: 0,
          }),
        ]);
      },
      onForeignHoldingAdded: () => {
        // router.refresh() 뒤 서버 목록에 해외 보유가 들어온다
        setHoldings((prev) => [
          ...prev,
          makeHolding({ id: FOREIGN_HOLDING_ID, code: "AAPL", name: "Apple Inc", category: "주식", target_pct: 0, shares: 0, current_value: 0, total_cost: 0, actual_pct: 0 }),
        ]);
      },
    })
  );
}

async function openAddDialog() {
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "펼치기" }));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "+ 신규 추가" }));
  const dialog = rtl.within(await rtl.screen.findByRole("dialog"));
  return dialog;
}

const holdingCard = (id: string) => document.querySelector(`[data-holding-id="${id}"]`);

test("국내 종목을 목표 비중 0%로 추가하면 숨김 목록에 있다고 알리고, 바로 가기로 그 카드를 연다", async () => {
  rtl.render(React.createElement(Dashboard));
  const dialog = await openAddDialog();
  rtl.fireEvent.change(dialog.getByPlaceholderText("예: 삼성전자, TIGER 미국S&P500, 005930"), { target: { value: "TIGER" } });
  rtl.fireEvent.click(await dialog.findByText("TIGER 미국S&P500", undefined, { timeout: 2000 }));
  rtl.fireEvent.change(dialog.getByLabelText("보유수량"), { target: { value: "3" } });
  rtl.fireEvent.change(dialog.getByLabelText("평균단가"), { target: { value: "19000" } });
  rtl.fireEvent.click(dialog.getByRole("button", { name: "종목 추가" }));

  const notice = await rtl.screen.findByTestId("just-added-notice");
  assert.match(notice.textContent ?? "", /TIGER 미국S&P500: 목표 비중 0%라 .+ 테마의 숨김 목록에 있습니다\. 목표 비중을 올려야 일반 목록에 표시됩니다\./);
  assert.equal(holdingCard("new-1"), null, "기본 숨김 규칙은 그대로 — 아직 펼쳐져 있지 않다");

  // 접은 뒤에도 안내는 남고, 바로 가기가 섹션·테마·숨김 목록을 펼친다
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "접기" }));
  rtl.fireEvent.click(rtl.within(notice).getByRole("button", { name: "숨김 목록에서 보기" }));
  await rtl.waitFor(() => assert.ok(holdingCard("new-1"), "방금 추가한 종목 카드가 보인다"));
  assert.match(holdingCard("new-1")!.textContent ?? "", /숨김 사유: 목표 비중 0%/);
  assert.equal(rtl.screen.queryByTestId("just-added-notice"), null, "바로 가기 뒤 안내는 닫힌다");
});

test("목표 비중·보유수량이 있는 국내 종목은 '테마 목록에 추가' 안내 — 숨김 목록이라고 하지 않는다", async () => {
  rtl.render(React.createElement(Dashboard));
  const dialog = await openAddDialog();
  rtl.fireEvent.change(dialog.getByPlaceholderText("예: 삼성전자, TIGER 미국S&P500, 005930"), { target: { value: "TIGER" } });
  rtl.fireEvent.click(await dialog.findByText("TIGER 미국S&P500", undefined, { timeout: 2000 }));
  rtl.fireEvent.change(dialog.getByLabelText("보유수량"), { target: { value: "3" } });
  rtl.fireEvent.change(dialog.getByLabelText("평균단가"), { target: { value: "19000" } });
  rtl.fireEvent.change(dialog.getByLabelText("목표 비중 (%)"), { target: { value: "10" } });
  rtl.fireEvent.click(dialog.getByRole("button", { name: "종목 추가" }));

  const notice = await rtl.screen.findByTestId("just-added-notice");
  assert.doesNotMatch(notice.textContent ?? "", /숨김/);
  assert.match(notice.textContent ?? "", /테마 목록에 추가했습니다/);
  rtl.fireEvent.click(rtl.within(notice).getByRole("button", { name: "목록에서 보기" }));
  await rtl.waitFor(() => assert.ok(rtl.screen.getByRole("button", { name: "종목 비중 닫기" }), "그 테마를 펼친다"));
});

test("해외 종목을 목표 0%로 추가하면(서버 보유 id 로 찾아) 숨김 목록 안내와 바로 가기", async () => {
  rtl.render(React.createElement(Dashboard));
  const dialog = await openAddDialog();
  rtl.fireEvent.change(dialog.getByPlaceholderText("예: 삼성전자, TIGER 미국S&P500, 005930"), { target: { value: "AAPL" } });
  rtl.fireEvent.click(await dialog.findByText("애플", undefined, { timeout: 2000 }));
  await rtl.screen.findByTestId("foreign-holding-form");
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "해외 종목 추가" }));

  const notice = await rtl.screen.findByTestId("just-added-notice");
  assert.match(notice.textContent ?? "", /Apple Inc: 목표 비중 0%·보유 0주라 주식 테마의 숨김 목록에 있습니다\. 목표 비중을 올리고 매수 기록을 해야 일반 목록에 표시됩니다\./);
  assert.doesNotMatch(notice.textContent ?? "", /올리거나/, "둘 중 하나만 하면 된다고 하지 않는다");
  rtl.fireEvent.click(rtl.within(notice).getByRole("button", { name: "숨김 목록에서 보기" }));
  await rtl.waitFor(() => assert.ok(holdingCard(FOREIGN_HOLDING_ID)));
});

// 교차 리뷰: 안내 문구가 실제 숨김 조건(보유 0주 || 목표 0% || 직접 숨김 — 하나라도 걸리면 숨김)과 달랐다.
// 목표 0%·보유 0주인데 "목표 비중을 올리거나 매수 기록을 하면" 이라고 해, 하나만 해도 일반 목록에 나오는 것처럼 읽혔다.
test("추가 안내 문구: 숨김 이유 조합마다 해야 할 일을 모두 적는다(여러 개면 '…하고 …해야')", () => {
  const h = (target_pct: number, shares: number) => ({ category: "주식", target_pct, shares });
  const cases: Array<[target: number, shares: number, manual: boolean, expected: string]> = [
    [10, 3, false, "A: 주식 테마 목록에 추가했습니다."],
    [0, 3, false, "A: 목표 비중 0%라 주식 테마의 숨김 목록에 있습니다. 목표 비중을 올려야 일반 목록에 표시됩니다."],
    [10, 0, false, "A: 보유 0주라 주식 테마의 숨김 목록에 있습니다. 매수 기록을 해야 일반 목록에 표시됩니다."],
    [10, 3, true, "A: 직접 숨김이라 주식 테마의 숨김 목록에 있습니다. 숨김을 해제해야 일반 목록에 표시됩니다."],
    [0, 0, false, "A: 목표 비중 0%·보유 0주라 주식 테마의 숨김 목록에 있습니다. 목표 비중을 올리고 매수 기록을 해야 일반 목록에 표시됩니다."],
    [0, 3, true, "A: 목표 비중 0%·직접 숨김이라 주식 테마의 숨김 목록에 있습니다. 목표 비중을 올리고 숨김을 해제해야 일반 목록에 표시됩니다."],
    [10, 0, true, "A: 보유 0주·직접 숨김이라 주식 테마의 숨김 목록에 있습니다. 매수 기록을 하고 숨김을 해제해야 일반 목록에 표시됩니다."],
    [0, 0, true, "A: 목표 비중 0%·보유 0주·직접 숨김이라 주식 테마의 숨김 목록에 있습니다. 목표 비중을 올리고 매수 기록을 하고 숨김을 해제해야 일반 목록에 표시됩니다."],
  ];
  for (const [target, shares, manual, expected] of cases) {
    assert.equal(justAddedNoticeMessage("A", h(target, shares), manual), expected, `목표 ${target}% · ${shares}주 · 직접 숨김 ${manual}`);
  }
});

test("직접 숨김 목록에 들어 있는 종목을 추가하면(목표·수량은 있음) '숨김 해제' 를 안내한다", async () => {
  localStorage.setItem("pension-manager:hidden-holding-ids", JSON.stringify(["new-1"]));
  rtl.render(React.createElement(Dashboard));
  const dialog = await openAddDialog();
  rtl.fireEvent.change(dialog.getByPlaceholderText("예: 삼성전자, TIGER 미국S&P500, 005930"), { target: { value: "TIGER" } });
  rtl.fireEvent.click(await dialog.findByText("TIGER 미국S&P500", undefined, { timeout: 2000 }));
  rtl.fireEvent.change(dialog.getByLabelText("보유수량"), { target: { value: "3" } });
  rtl.fireEvent.change(dialog.getByLabelText("평균단가"), { target: { value: "19000" } });
  rtl.fireEvent.change(dialog.getByLabelText("목표 비중 (%)"), { target: { value: "10" } });
  rtl.fireEvent.click(dialog.getByRole("button", { name: "종목 추가" }));

  const notice = await rtl.screen.findByTestId("just-added-notice");
  assert.match(notice.textContent ?? "", /직접 숨김이라 .+ 테마의 숨김 목록에 있습니다\. 숨김을 해제해야 일반 목록에 표시됩니다\./);
  assert.ok(rtl.within(notice).getByRole("button", { name: "숨김 목록에서 보기" }));
});
