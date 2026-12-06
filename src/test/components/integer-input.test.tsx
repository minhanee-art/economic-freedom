// 원화 정수 입력 칸 재현 테스트 — 예전에는 replace(/[^0-9]/g, "") 로 숫자 아닌 글자를 지워 "1000.50" 을 붙여 넣으면 100050 으로 저장됐다.
//   - 쉼표·공백·"원"·"₩" 같은 표시 문자만 지운다
//   - 소수점이 있으면 값을 그대로 두고 칸 아래 오류 + 제출(저장 요청)을 막는다 (#109 공통 소수 검사, 자릿수 0)
//   - 개월 수 같은 순수 정수 칸도 같은 규칙
import test, { after, before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";
import type { HoldingWithPnL } from "@/types";

mock.module("next/navigation", {
  namedExports: {
    useRouter: () => ({ push: () => {}, refresh: () => {}, prefetch: () => {}, replace: () => {} }),
    useSearchParams: () => new URLSearchParams(window.location.search),
    usePathname: () => window.location.pathname,
  },
});

let rtl: typeof import("@testing-library/react");
let React: typeof import("react");
let integer: typeof import("@/components/portfolio/integer-input");
let ChildDetailClient: typeof import("@/app/dashboard/children/[id]/child-detail-client").ChildDetailClient;
let RebalanceAlert: typeof import("@/components/portfolio/rebalance-alert").RebalanceAlert;
let DividendClient: typeof import("@/app/dashboard/dividend/dividend-client").DividendClient;
let BuyClient: typeof import("@/app/dashboard/buy/buy-client").BuyClient;
let InvestTab: typeof import("@/components/settings/invest-tab").InvestTab;

const realFetch = globalThis.fetch;
type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let handler: (call: Call) => Response | Promise<Response> = () => json({});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const posts = () => calls.filter((c) => c.method !== "GET");

before(async () => {
  setupDom();
  rtl = await import("@testing-library/react");
  React = await import("react");
  integer = await import("@/components/portfolio/integer-input");
  ({ ChildDetailClient } = await import("@/app/dashboard/children/[id]/child-detail-client"));
  ({ RebalanceAlert } = await import("@/components/portfolio/rebalance-alert"));
  ({ DividendClient } = await import("@/app/dashboard/dividend/dividend-client"));
  ({ BuyClient } = await import("@/app/dashboard/buy/buy-client"));
  ({ InvestTab } = await import("@/components/settings/invest-tab"));
});

after(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  rtl.cleanup();
  localStorage.clear();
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

const child = { id: "22222222-0000-4000-8000-000000000001", name: "첫째", birth_date: "2020-01-01", created_at: "" };

function inputValue(label: string): string {
  return (rtl.screen.getByLabelText(label) as HTMLInputElement).value;
}

// ── 공통 검사 ───────────────────────────────────────────────

test("정수 칸 공통 검사: 표시 문자만 지우고 소수점은 지우지 않는다", () => {
  assert.equal(integer.formatIntegerInput("1000.50"), "1000.50", "소수점과 그 뒤 숫자를 붙여 쓰지 않는다");
  assert.equal(integer.formatIntegerInput("1,000원"), "1,000");
  assert.equal(integer.formatIntegerInput("₩ 2500000"), "2,500,000");
  assert.equal(integer.formatIntegerInput("012", { grouping: false }), "12");
  assert.equal(integer.integerFieldError("금액 (원)", "1000.50"), "금액은(는) 정수로 입력해주세요.");
  assert.equal(integer.integerFieldError("금액", "12abc"), "금액은(는) 숫자로 입력해주세요.");
  assert.equal(integer.integerFieldError("금액", "1,000원"), null);
  assert.equal(integer.integerFieldError("금액", ""), null, "빈 칸은 필수 검사가 따로 본다");
  assert.equal(integer.parseIntegerInput("1000.50"), null, "정수가 아니면 100050 이 아니라 null");
  assert.equal(integer.parseIntegerInput("1,000"), 1000);
  assert.equal(integer.parseIntegerInput("1000.00"), 1000, "끝의 0 은 자릿수로 세지 않는다(#109 와 같은 규칙)");
  assert.equal(integer.firstIntegerError([["수량", "3"], ["단가", "1.5"]]), "단가은(는) 정수로 입력해주세요.");
});

// ── 자녀 상세 ──────────────────────────────────────────────

test("자녀 증여 금액: 1000.50 을 붙여 넣으면 그대로 두고 오류, 저장 요청을 보내지 않는다", async () => {
  rtl.render(React.createElement(ChildDetailClient, { child, initialGifts: [], initialHoldings: [] }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("금액 (원)"), { target: { value: "1000.50" } });
  assert.equal(inputValue("금액 (원)"), "1000.50");
  assert.ok(rtl.screen.getByText("금액은(는) 정수로 입력해주세요."));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "입금 기록 추가" }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(posts().length, 0, "100050 으로 저장하지 않는다");
});

test("자녀 증여 금액: 쉼표·원은 지우고 정수로 저장한다", async () => {
  handler = (call) => (call.method === "POST" ? json({ id: "g1", date: "2026-12-06", amount: 1000, gift_type: "lump", memo: null, reported: false }) : json([]));
  rtl.render(React.createElement(ChildDetailClient, { child, initialGifts: [], initialHoldings: [] }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("금액 (원)"), { target: { value: "1,000원" } });
  assert.equal(inputValue("금액 (원)"), "1,000");
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "입금 기록 추가" }));
  await rtl.waitFor(() => assert.equal(posts().length, 1));
  assert.equal(posts()[0].body!.amount, 1000);
});

test("자녀 분할 증여 미리보기: 개월 수·월 납입액에 소수점이 있으면 오류만 보이고 계산하지 않는다", () => {
  rtl.render(React.createElement(ChildDetailClient, { child, initialGifts: [], initialHoldings: [] }));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "분할(정기금) 증여" }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("월 납입액(원)"), { target: { value: "200000" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("개월 수"), { target: { value: "12.5" } });
  assert.equal(inputValue("개월 수"), "12.5", "125개월로 붙여 쓰지 않는다");
  assert.ok(rtl.screen.getByText("개월 수은(는) 정수로 입력해주세요."));
  assert.equal(rtl.screen.queryByText("정기금 시작일"), null);
  rtl.fireEvent.change(rtl.screen.getByLabelText("개월 수"), { target: { value: "12" } });
  assert.ok(rtl.screen.getByText("정기금 시작일"));
  rtl.fireEvent.change(rtl.screen.getByLabelText("월 납입액(원)"), { target: { value: "200000.5" } });
  assert.equal(inputValue("월 납입액(원)"), "200000.5");
  assert.equal(rtl.screen.queryByText("정기금 시작일"), null);
});

test("자녀 보유 종목 추가: 수량·평균 매수가·현재가에 소수점이 있으면 저장하지 않는다", async () => {
  rtl.render(React.createElement(ChildDetailClient, { child, initialGifts: [], initialHoldings: [] }));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "보유 종목" }));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목코드"), { target: { value: "069500" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목명"), { target: { value: "KODEX 200" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("보유 수량"), { target: { value: "10" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("평균 매수가"), { target: { value: "35000.50" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("현재가"), { target: { value: "36,000원" } });
  assert.equal(inputValue("평균 매수가"), "35000.50");
  assert.equal(inputValue("현재가"), "36,000");
  assert.ok(rtl.screen.getAllByText("평균 매수가은(는) 정수로 입력해주세요.").length >= 1);
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "종목 추가" }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(posts().length, 0);

  handler = (call) => (call.method === "POST" ? json({ id: "c1", child_id: child.id, code: "069500", name: "KODEX 200", shares: 10, avg_price: 35000, current_price: 36000 }) : json([]));
  rtl.fireEvent.change(rtl.screen.getByLabelText("평균 매수가"), { target: { value: "35,000" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "종목 추가" }));
  await rtl.waitFor(() => assert.equal(posts().length, 1));
  assert.deepEqual(
    { shares: posts()[0].body!.shares, avgPrice: posts()[0].body!.avgPrice, currentPrice: posts()[0].body!.currentPrice },
    { shares: 10, avgPrice: 35000, currentPrice: 36000 }
  );
});

// ── 대시보드 종목 추가 ──────────────────────────────────────

function makeHolding(overrides: Partial<HoldingWithPnL> = {}): HoldingWithPnL {
  return {
    id: "h1", user_id: "u", account_id: "a", code: "305050", name: "KODEX 200", category: "주식", sub_category: "국장",
    current_price: 10_000, shares: 10, target_pct: 100, expense_ratio: 0.15, created_at: "", updated_at: "",
    total_cost: 90_000, avg_price: 9_000, current_value: 100_000, profit_loss: 10_000, profit_loss_pct: 11.1, actual_pct: 100,
    ...overrides,
  };
}

test("대시보드 종목 추가: 평균단가 19000.50 은 그대로 두고 오류, onAddHolding 을 부르지 않는다", async () => {
  handler = (call) =>
    call.url.includes("/api/market/search-stocks")
      ? json({ items: [{ code: "360750", name: "TIGER 미국S&P500", market: "KOSPI", kind: "etf", price: 20_000, category: "미국" }] })
      : json({});
  const added: unknown[] = [];
  rtl.render(
    React.createElement(RebalanceAlert, {
      holdings: [makeHolding()],
      categoryData: [{ name: "주식", target: 100, current: 100 }],
      onAddHolding: async (payload) => {
        added.push(payload);
      },
    })
  );
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "+ 신규 추가" }));
  const dialog = rtl.within(await rtl.screen.findByRole("dialog"));
  rtl.fireEvent.change(dialog.getByPlaceholderText("예: 삼성전자, TIGER 미국S&P500, 005930"), { target: { value: "TIGER" } });
  rtl.fireEvent.click(await dialog.findByText("TIGER 미국S&P500", undefined, { timeout: 2000 }));
  rtl.fireEvent.change(dialog.getByLabelText("보유수량"), { target: { value: "10" } });
  rtl.fireEvent.change(dialog.getByLabelText("평균단가"), { target: { value: "19000.50" } });
  assert.equal((dialog.getByLabelText("평균단가") as HTMLInputElement).value, "19000.50");
  assert.ok(dialog.getAllByText("평균단가은(는) 정수로 입력해주세요.").length >= 1);
  rtl.fireEvent.click(dialog.getByRole("button", { name: "종목 추가" }));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(added.length, 0, "1900050원으로 저장하지 않는다");

  rtl.fireEvent.change(dialog.getByLabelText("평균단가"), { target: { value: "19,000원" } });
  rtl.fireEvent.click(dialog.getByRole("button", { name: "종목 추가" }));
  await rtl.waitFor(() => assert.equal(added.length, 1));
  assert.equal((added[0] as { avg_price: number }).avg_price, 19_000);
});

// ── 배당 ───────────────────────────────────────────────────

test("원화 배당금액: 1000.50 은 그대로 두고 오류, 저장하지 않는다", async () => {
  const krw = { id: "33333333-0000-4000-8000-000000000001", code: "069500", name: "KODEX 200", category: "주식", shares: 10, currency: "KRW", shares_dec: "10" };
  handler = () => json([]);
  rtl.render(React.createElement(DividendClient, { holdings: [krw], initialDividends: [], userId: "u", currencies: [] } as never));
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목"), { target: { value: krw.id } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("배당금액 (원)"), { target: { value: "1000.50" } });
  assert.equal(inputValue("배당금액 (원)"), "1000.50");
  assert.ok(rtl.screen.getAllByText("배당금액은(는) 정수로 입력해주세요.").length >= 1);
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "배당금 추가" }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(posts().length, 0);
});

// ── 적립 배분(매수 기록) ────────────────────────────────────

const buyHolding = {
  id: "b1", user_id: "u", account_id: "a", code: "305050", name: "KODEX 200", category: "주식", sub_category: "국장",
  current_price: 10_000, shares: 10, target_pct: 100, expense_ratio: 0, created_at: "", updated_at: "", currency: "KRW",
};

test("적립금: 100000.5 를 넣으면 그대로 두고 오류, 계산 금액을 바꾸지 않는다", () => {
  rtl.render(React.createElement(BuyClient, { initialHoldings: [buyHolding], initialCostBases: [], defaultBudget: 100_000, lastPurchaseDates: {}, userId: "u" } as never));
  rtl.fireEvent.change(rtl.screen.getByLabelText("이번 달 적립금(원)"), { target: { value: "100000.5" } });
  assert.equal(inputValue("이번 달 적립금(원)"), "100000.5", "1000005 로 붙여 쓰지 않는다");
  assert.ok(rtl.screen.getByText("이번 달 적립금은(는) 정수로 입력해주세요."));
  assert.equal(rtl.screen.queryByText(/1,000,005원/), null);
});

test("기록 단가: 10000.50 은 그대로 두고 오류, '이 종목만 기록 저장'이 저장하지 않는다", async () => {
  rtl.render(React.createElement(BuyClient, { initialHoldings: [buyHolding], initialCostBases: [], defaultBudget: 100_000, lastPurchaseDates: {}, userId: "u" } as never));
  const priceInput = await rtl.screen.findByLabelText("KODEX 200 기록 단가(원)");
  rtl.fireEvent.change(priceInput, { target: { value: "10000.50" } });
  assert.equal((priceInput as HTMLInputElement).value, "10000.50");
  assert.ok(rtl.screen.getByText("기록 단가은(는) 정수로 입력해주세요."));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "이 종목만 기록 저장" }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(posts().filter((c) => c.url.includes("/api/purchases")).length, 0, "1000050원으로 저장하지 않는다");
  assert.ok(rtl.screen.getAllByText(/기록 단가은\(는\) 정수로 입력해주세요/).length >= 2, "저장을 누르면 위에도 오류");
});

// ── 설정(투자 탭) ──────────────────────────────────────────

const tools = { flash: () => {}, showError: () => {}, confirm: async () => true };

test("설정 월 적립금: 500000.5 는 그대로 두고 오류, 저장 요청을 보내지 않는다", async () => {
  rtl.render(React.createElement(InvestTab, { initialMonthlyBudget: 0, holdings: [], tools } as never));
  const input = document.getElementById("settings-field-2") as HTMLInputElement;
  rtl.fireEvent.change(input, { target: { value: "500000.5" } });
  assert.equal(input.value, "500000.5");
  assert.ok(rtl.screen.getAllByText("월 적립금은(는) 정수로 입력해주세요.").length >= 1);
  rtl.fireEvent.click(rtl.screen.getByTestId("settings-save-budget"));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(posts().length, 0);
});

test("설정 보유 종목 현재가: 소수점이 있으면 자동 저장하지 않고 칸 아래 오류", async () => {
  rtl.render(React.createElement(InvestTab, { initialMonthlyBudget: 0, holdings: [buyHolding], tools } as never));
  const input = document.getElementById("holding-b1-price") as HTMLInputElement;
  rtl.fireEvent.change(input, { target: { value: "10000.5" } });
  assert.ok(rtl.screen.getByText("현재가은(는) 정수로 입력해주세요."));
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(posts().length, 0, "100005원으로 자동 저장하지 않는다");
});
