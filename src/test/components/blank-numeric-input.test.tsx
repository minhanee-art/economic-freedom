// 비운 숫자 칸이 0 으로 저장되던 문제 재현 테스트 — 설정 투자 탭(월 적립금·새 종목 현재가·종목 카드 현재가)과 자녀 계좌 종목 추가.
//   - 필수 값을 비우면 칸 아래 "…을 입력하세요" 오류를 보이고 저장 요청을 보내지 않는다(0 으로 바꿔 보내지 않는다)
//   - 비우면 '없음'이 맞는 값(자녀 종목 평균 매수가: 0 = 알 수 없음)은 0 대신 본문에서 뺀다
//   - 직접 입력한 0 은 그대로 보낸다(월 적립금 0 = 미설정으로 되돌리기)
import test, { after, before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";

let rtl: typeof import("@testing-library/react");
let React: typeof import("react");
let InvestTab: typeof import("@/components/settings/invest-tab").InvestTab;
let ChildDetailClient: typeof import("@/app/dashboard/children/[id]/child-detail-client").ChildDetailClient;

const realFetch = globalThis.fetch;
type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];

before(async () => {
  setupDom();
  rtl = await import("@testing-library/react");
  React = await import("react");
  ({ InvestTab } = await import("@/components/settings/invest-tab"));
  ({ ChildDetailClient } = await import("@/app/dashboard/children/[id]/child-detail-client"));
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
    const created = call.method === "POST" ? { id: "new1", code: "069500", name: "KODEX 200", shares: 3, avg_price: 0, current_price: 36000, ...call.body } : {};
    return new Response(JSON.stringify(created), { status: call.method === "POST" ? 201 : 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});

const writes = () => calls.filter((c) => c.method !== "GET");
const byId = (id: string) => document.getElementById(id) as HTMLInputElement;

// ── 설정 투자 탭 ────────────────────────────────────────────────────
function renderInvest(over: { budget?: number | null; holdings?: unknown[] } = {}) {
  const errors: unknown[] = [];
  const tools = { flash: () => {}, showError: (e: unknown) => errors.push(e), confirm: async () => true };
  rtl.render(React.createElement(InvestTab, { initialMonthlyBudget: over.budget === undefined ? 500_000 : over.budget, holdings: (over.holdings ?? []) as never, tools }));
  return errors;
}

test("월 적립금: 칸을 비우고 저장하면 0 으로 보내지 않고 칸 아래 '입력하세요' 오류를 보인다", () => {
  renderInvest();
  rtl.fireEvent.change(byId("settings-field-2"), { target: { value: "" } });
  rtl.fireEvent.click(rtl.screen.getByTestId("settings-save-budget"));
  assert.equal(writes().length, 0);
  const error = document.getElementById("settings-monthly-budget-error");
  assert.ok(error, "칸 아래 오류");
  assert.match(error.textContent ?? "", /월 적립금을 입력하세요/);
  assert.equal(byId("settings-field-2").getAttribute("aria-invalid"), "true");
});

test("월 적립금: 직접 입력한 0 은 그대로 보낸다(미설정으로 되돌리기), 값이 있으면 그 값", () => {
  renderInvest();
  rtl.fireEvent.change(byId("settings-field-2"), { target: { value: "0" } });
  rtl.fireEvent.click(rtl.screen.getByTestId("settings-save-budget"));
  assert.deepEqual(writes().map((c) => c.body), [{ monthlyBudget: 0 }]);
});

test("새 종목: 현재가를 비우면 0 으로 추가하지 않고 칸 아래 '입력하세요' 오류를 보인다", () => {
  renderInvest();
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "+ 새 종목" }));
  rtl.fireEvent.change(byId("settings-field-3"), { target: { value: "069500" } });
  rtl.fireEvent.change(byId("settings-field-4"), { target: { value: "KODEX 200" } });
  rtl.fireEvent.change(byId("settings-field-6"), { target: { value: "국장" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "종목 추가" }));
  assert.equal(writes().length, 0);
  assert.match(document.getElementById("settings-field-7-error")?.textContent ?? "", /현재가를 입력하세요/);
});

test("새 종목: 현재가를 넣으면 그 값으로 추가한다", async () => {
  renderInvest();
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "+ 새 종목" }));
  rtl.fireEvent.change(byId("settings-field-3"), { target: { value: "069500" } });
  rtl.fireEvent.change(byId("settings-field-4"), { target: { value: "KODEX 200" } });
  rtl.fireEvent.change(byId("settings-field-6"), { target: { value: "국장" } });
  rtl.fireEvent.change(byId("settings-field-7"), { target: { value: "36,000" } });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "종목 추가" }));
  await rtl.waitFor(() => assert.equal(writes().length, 1));
  assert.equal(writes()[0].body?.current_price, 36000);
});

test("종목 카드 현재가: 칸을 비워도 0 으로 자동 저장하지 않고 칸 아래 오류만 보인다", async () => {
  const h = { id: "h1", code: "069500", name: "KODEX 200", category: "주식", sub_category: "국장", current_price: 36000, shares: 3, target_pct: 50 };
  renderInvest({ holdings: [h] });
  rtl.fireEvent.change(byId("holding-h1-price"), { target: { value: "" } });
  await new Promise((r) => setTimeout(r, 650)); // 자동 저장 대기(500ms)보다 길게
  assert.equal(writes().length, 0);
  assert.match(document.getElementById("holding-h1-price-error")?.textContent ?? "", /현재가를 입력하세요/);
});

// ── 자녀 계좌 종목 추가 ──────────────────────────────────────────────
const child = { id: "22222222-0000-4000-8000-000000000001", name: "첫째", birth_date: "2020-01-01", created_at: "" };

function renderChildHoldings() {
  rtl.render(React.createElement(ChildDetailClient, { child, initialGifts: [], initialHoldings: [] as never, currencies: [{ code: "KRW", minor_unit: 0, name: "원", symbol: "₩" }] }));
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "보유 종목" }));
}

function fillChild(values: { shares?: string; avg?: string; price?: string }) {
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목코드"), { target: { value: "069500" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("종목명"), { target: { value: "KODEX 200" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("보유 수량"), { target: { value: values.shares ?? "" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("평균 매수가"), { target: { value: values.avg ?? "" } });
  rtl.fireEvent.change(rtl.screen.getByLabelText("현재가"), { target: { value: values.price ?? "" } });
}

test("자녀 종목 추가: 보유 수량·현재가를 비우면 0 으로 보내지 않고 각 칸 아래 '입력하세요' 오류를 보인다", () => {
  renderChildHoldings();
  fillChild({ avg: "35,000" });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "종목 추가" }));
  assert.equal(writes().length, 0);
  assert.match(document.getElementById("child-holding-shares-error")?.textContent ?? "", /보유 수량을 입력하세요/);
  assert.match(document.getElementById("child-holding-current-error")?.textContent ?? "", /현재가를 입력하세요/);
});

test("자녀 종목 추가: 평균 매수가를 비우면 0 이 아니라 본문에서 뺀다(서버는 빠진 값을 0 = 알 수 없음으로 둔다)", async () => {
  renderChildHoldings();
  fillChild({ shares: "3", price: "36,000" });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "종목 추가" }));
  await rtl.waitFor(() => assert.equal(writes().length, 1));
  assert.deepEqual(writes()[0].body, { code: "069500", name: "KODEX 200", shares: 3, currentPrice: 36000 });
  assert.equal(document.getElementById("child-holding-avg-error"), null);
});

test("자녀 종목 추가: 세 칸을 모두 채우면 그 값으로 보낸다", async () => {
  renderChildHoldings();
  fillChild({ shares: "3", avg: "35,000", price: "36,000" });
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "종목 추가" }));
  await rtl.waitFor(() => assert.equal(writes().length, 1));
  assert.deepEqual(writes()[0].body, { code: "069500", name: "KODEX 200", shares: 3, avgPrice: 35000, currentPrice: 36000 });
});

test("종목 카드 목표 비중: 칸을 비워도 0 으로 자동 저장하지 않고 칸 아래 오류만 보인다, 0 은 직접 입력하면 저장한다", async () => {
  const h = { id: "h1", code: "069500", name: "KODEX 200", category: "주식", sub_category: "국장", current_price: 36000, shares: 3, target_pct: 50 };
  renderInvest({ holdings: [h] });
  rtl.fireEvent.change(byId("holding-h1-target"), { target: { value: "" } });
  await new Promise((r) => setTimeout(r, 650));
  assert.equal(writes().length, 0);
  assert.match(document.getElementById("holding-h1-target-error")?.textContent ?? "", /목표 비중을 입력하세요/);
  assert.equal(byId("holding-h1-target").getAttribute("aria-invalid"), "true");

  rtl.fireEvent.change(byId("holding-h1-target"), { target: { value: "0" } });
  await rtl.waitFor(() => assert.equal(writes().length, 1), { timeout: 2000 });
  assert.deepEqual(writes()[0].body, { id: "h1", target_pct: 0 });
  assert.equal(document.getElementById("holding-h1-target-error"), null);
});

// ── 교차 리뷰: 대기 중인 자동 저장 취소 · 월 적립금 0 표시 ─────────────────────
const holdingH1 = { id: "h1", code: "069500", name: "KODEX 200", category: "주식", sub_category: "국장", current_price: 36000, shares: 3, target_pct: 50 };

test("현재가: 바꾼 뒤 500ms 안에 칸을 비우면 대기 중인 자동 저장을 취소한다(직전 값이 저장되지 않는다)", (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout"] });
  renderInvest({ holdings: [holdingH1] });
  rtl.fireEvent.change(byId("holding-h1-price"), { target: { value: "4" } }); // 백스페이스 중간값
  mock.timers.tick(200);
  rtl.fireEvent.change(byId("holding-h1-price"), { target: { value: "" } });
  mock.timers.tick(2000);
  assert.equal(writes().length, 0);
  assert.match(document.getElementById("holding-h1-price-error")?.textContent ?? "", /현재가를 입력하세요/);
});

test("현재가: 소수 같은 틀린 값으로 바꿔도 대기 중인 자동 저장을 취소한다, 오류가 없는 값은 그대로 저장한다", (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout"] });
  renderInvest({ holdings: [holdingH1] });
  rtl.fireEvent.change(byId("holding-h1-price"), { target: { value: "40000" } });
  mock.timers.tick(200);
  rtl.fireEvent.change(byId("holding-h1-price"), { target: { value: "40000.5" } });
  mock.timers.tick(2000);
  assert.equal(writes().length, 0);
  rtl.fireEvent.change(byId("holding-h1-price"), { target: { value: "41,000" } });
  mock.timers.tick(600);
  assert.equal(writes().length, 1);
  assert.deepEqual(writes()[0].body, { id: "h1", current_price: 41000 });
});

test("목표 비중: 바꾼 뒤 500ms 안에 칸을 비우면 대기 중인 자동 저장을 취소한다", (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["setTimeout"] });
  renderInvest({ holdings: [holdingH1] });
  rtl.fireEvent.change(byId("holding-h1-target"), { target: { value: "6" } });
  mock.timers.tick(200);
  rtl.fireEvent.change(byId("holding-h1-target"), { target: { value: "" } });
  mock.timers.tick(2000);
  assert.equal(writes().length, 0);
  assert.match(document.getElementById("holding-h1-target-error")?.textContent ?? "", /목표 비중을 입력하세요/);
});

test("월 적립금: 서버 값이 0 이면 \"0\" 으로 보이고 고치지 않아도 저장할 수 있다, 값이 없을 때만 빈칸", () => {
  renderInvest({ budget: 0 });
  assert.equal(byId("settings-field-2").value, "0");
  rtl.fireEvent.click(rtl.screen.getByTestId("settings-save-budget"));
  assert.deepEqual(writes().map((c) => c.body), [{ monthlyBudget: 0 }]);
  assert.equal(document.getElementById("settings-monthly-budget-error"), null);
  rtl.cleanup();
  renderInvest({ budget: null });
  assert.equal(byId("settings-field-2").value, "");
  rtl.cleanup();
  renderInvest({ budget: 500000 });
  assert.equal(byId("settings-field-2").value, "500,000");
});
