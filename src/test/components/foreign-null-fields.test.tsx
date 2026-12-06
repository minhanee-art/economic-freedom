// 외화 보유 행(옛 컬럼 current_price·shares 가 null — 0003 계약)을 받는 화면이 깨지지 않는지 확인한다.
//   - 설정 투자 탭: 외화 종목 카드는 원본 통화 현재가를 읽기 전용으로 보이고, 원화 현재가 칸(저장 경로)을 만들지 않는다
//   - 설정 월 적립금: 비운 채 저장하면 오류가 한 번만 보이고, 0 저장은 "0원으로 저장" 문구
//   - getHoldings: null 을 0 으로 채우고 원본 통화 값(*_dec)을 함께 준다 → 비교·시장·기록 화면이 null 에 메서드를 부르지 않는다
//   - 자녀 상세: 평가(valuation)가 없는 null 행도 그려진다
import test, { after, before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";

let queryRows: unknown[] = [];
mock.module("@/lib/db", { namedExports: { sql: async () => queryRows } });
mock.module("next/navigation", {
  namedExports: { useRouter: () => ({ push: () => {}, refresh: () => {}, prefetch: () => {} }), usePathname: () => "/dashboard", useSearchParams: () => new URLSearchParams() },
});

let rtl: typeof import("@testing-library/react");
let React: typeof import("react");
let InvestTab: typeof import("@/components/settings/invest-tab").InvestTab;
let CompareClient: typeof import("@/app/dashboard/compare/compare-client").CompareClient;
let MarketClient: typeof import("@/app/dashboard/market/market-client").MarketClient;
let ChildDetailClient: typeof import("@/app/dashboard/children/[id]/child-detail-client").ChildDetailClient;
let getHoldings: typeof import("@/lib/queries").getHoldings;

const realFetch = globalThis.fetch;
let calls: { url: string; method: string; body: Record<string, unknown> | null }[] = [];

before(async () => {
  setupDom();
  rtl = await import("@testing-library/react");
  React = await import("react");
  ({ InvestTab } = await import("@/components/settings/invest-tab"));
  ({ CompareClient } = await import("@/app/dashboard/compare/compare-client"));
  ({ MarketClient } = await import("@/app/dashboard/market/market-client"));
  ({ ChildDetailClient } = await import("@/app/dashboard/children/[id]/child-detail-client"));
  ({ getHoldings } = await import("@/lib/queries"));
});

after(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  rtl.cleanup();
  calls = [];
  queryRows = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});

const writes = () => calls.filter((c) => c.method !== "GET");
const byId = (id: string) => document.getElementById(id) as HTMLInputElement;

/** getHoldings 가 외화 행에 주는 모양(옛 컬럼 0 + 원본 통화 값) */
const usdHolding = {
  id: "f1", user_id: "u", account_id: "a", code: "AAPL", name: "애플", category: "주식", sub_category: "미장",
  current_price: 0, shares: 0, target_pct: 0, expense_ratio: 0, created_at: "", updated_at: "",
  currency_code: "USD", shares_dec: "2.5", current_price_dec: "210.5",
};

function renderInvest(holdings: unknown[], budget: number | null = 500_000) {
  const tools = { flash: () => {}, showError: () => {}, confirm: async () => true };
  rtl.render(React.createElement(InvestTab, { initialMonthlyBudget: budget, holdings: holdings as never, tools }));
}

test("설정 투자 탭: 외화 종목 카드는 깨지지 않고 원본 통화 현재가·소수 수량을 읽기 전용으로 보인다", () => {
  renderInvest([usdHolding]);
  assert.ok(rtl.screen.getByText("애플"));
  assert.match(document.body.textContent ?? "", /2\.5주 보유/);
  assert.match(rtl.screen.getByTestId("holding-f1-foreign-price").textContent ?? "", /\$210\.50|210\.5/);
  assert.equal(document.getElementById("holding-f1-price"), null, "원화 현재가 입력 칸이 없다");
  assert.equal(rtl.screen.queryByRole("button", { name: "애플 종목 삭제" }), null, "수량이 있으면 삭제 버튼이 없다");
  assert.equal(writes().length, 0);
});

test("설정 투자 탭: 수량 0 인 외화 종목은 삭제할 수 있고, 목표 비중은 그대로 저장한다", async () => {
  renderInvest([{ ...usdHolding, shares_dec: "0" }]);
  assert.ok(rtl.screen.getByRole("button", { name: "애플 종목 삭제" }));
  rtl.fireEvent.change(byId("holding-f1-target"), { target: { value: "10" } });
  await rtl.waitFor(() => assert.equal(writes().length, 1), { timeout: 2000 });
  assert.deepEqual(writes()[0].body, { id: "f1", target_pct: 10 });
});

test("설정 투자 탭: 원화 종목 카드는 그대로 원화 현재가 칸을 가진다", () => {
  renderInvest([{ ...usdHolding, id: "k1", code: "069500", name: "KODEX 200", sub_category: "국장", currency_code: "KRW", shares: 3, current_price: 36000, shares_dec: "3", current_price_dec: "36000" }]);
  assert.equal(byId("holding-k1-price").value, "36,000");
});

test("월 적립금: 비우고 저장하면 오류는 칸 아래 한 번만 보이고 상태 줄은 짧은 안내다", () => {
  renderInvest([]);
  rtl.fireEvent.change(byId("settings-field-2"), { target: { value: "" } });
  rtl.fireEvent.click(rtl.screen.getByTestId("settings-save-budget"));
  assert.equal(writes().length, 0);
  const text = document.body.textContent ?? "";
  assert.equal(text.split("월 적립금을 입력하세요.").length - 1, 1, "같은 문장이 한 번만");
  assert.match(document.getElementById("settings-monthly-budget-error")?.textContent ?? "", /월 적립금을 입력하세요/);
  assert.equal(document.activeElement, byId("settings-field-2"), "첫 오류 칸으로 포커스");
});

test("월 적립금: 0 을 저장하면 '0원으로 저장' 문구(미설정이라고 하지 않는다)", async () => {
  renderInvest([]);
  rtl.fireEvent.change(byId("settings-field-2"), { target: { value: "0" } });
  rtl.fireEvent.click(rtl.screen.getByTestId("settings-save-budget"));
  await rtl.waitFor(() => assert.match(document.body.textContent ?? "", /월 적립금을 0원으로 저장했습니다\./));
  assert.doesNotMatch(document.body.textContent ?? "", /미설정/);
  assert.deepEqual(writes().map((c) => c.body), [{ monthlyBudget: 0 }]);
});

test("getHoldings: 외화 행의 null 옛 컬럼을 0 으로 채우고 원본 통화 값을 함께 준다", async () => {
  queryRows = [
    { id: "f1", code: "AAPL", current_price: null, shares: null, currency_code: "USD", shares_dec: "2.5", current_price_dec: "210.5" },
    { id: "k1", code: "069500", current_price: 36000, shares: 3, currency_code: "KRW", shares_dec: "3", current_price_dec: "36000" },
  ];
  const rows = await getHoldings("u", "a");
  assert.equal(rows[0].current_price, 0);
  assert.equal(rows[0].shares, 0);
  assert.equal(rows[0].current_price_dec, "210.5");
  assert.equal(rows[0].currency_code, "USD");
  assert.equal(rows[1].current_price, 36000);
  assert.equal(rows[1].shares, 3);
});

test("비교·시장 화면: getHoldings 가 준 외화 행으로 열어도 깨지지 않는다", () => {
  rtl.render(React.createElement(CompareClient, { holdings: [usdHolding] as never }));
  rtl.cleanup();
  rtl.render(React.createElement(MarketClient, {
    holdings: [usdHolding].map((h) => ({ id: h.id, code: h.code, name: h.name, shares: h.shares, currentPrice: Number(h.current_price) })),
  }));
});

test("비교 화면: 옛 컬럼이 null 인 행이 그대로 와도 깨지지 않는다(방어)", () => {
  rtl.render(React.createElement(CompareClient, { holdings: [{ ...usdHolding, shares: null, current_price: null }] as never }));
});

test("자녀 상세: 평가가 없는 null 외화 행도 깨지지 않고 그려진다", () => {
  const child = { id: "c1", name: "첫째", birth_date: "2020-01-01", created_at: "" };
  const row = { id: "ch1", child_id: "c1", code: "AAPL", name: "애플", shares: null, avg_price: null, current_price: null, created_at: "", updated_at: "" };
  rtl.render(React.createElement(ChildDetailClient, { child, initialGifts: [], initialHoldings: [row] as never, currencies: [{ code: "KRW", minor_unit: 0, name: "원", symbol: "₩" }] }));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "보유 종목" }));
  assert.ok(rtl.screen.getByText("애플"));
});
