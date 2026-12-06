// 연금 화면 원화 금액 칸 재현 테스트 — 예전에는 formatAmountInput/parseAmountInput 이 숫자 아닌 글자를 모두 지워
// "1000.50" 을 붙여 넣으면 100050 으로 저장됐다(income-sources·retirement-goal·contribution 세 곳).
//   - 쉼표·공백·"원" 같은 표시 문자만 지운다
//   - 소수점이 있으면 값을 그대로 두고 칸 아래 오류 + 저장 요청을 막는다(integer-input, #109 공통 검사 자릿수 0)
//   - 나이·출생연도 칸(수령 개시·종료 나이, 은퇴 나이, 출생연도, 배우자 출생연도)도 같은 정수 규칙 — 쉼표 묶음은 넣지 않는다
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";
import type { IncomeSourceRow, RetirementGoalRow } from "@/lib/pension-data";

let rtl: typeof import("@testing-library/react");
let React: typeof import("react");
let IncomeSourcesSection: typeof import("@/components/pension/income-sources-section").IncomeSourcesSection;
let RetirementGoalSection: typeof import("@/components/pension/retirement-goal-section").RetirementGoalSection;
let ContributionSection: typeof import("@/components/pension/contribution-section").ContributionSection;
let getPensionRules: typeof import("@/lib/pension-rules").getPensionRules;

const realFetch = globalThis.fetch;
type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let handler: (call: Call) => unknown = () => ({});

before(async () => {
  setupDom();
  rtl = await import("@testing-library/react");
  React = await import("react");
  ({ IncomeSourcesSection } = await import("@/components/pension/income-sources-section"));
  ({ RetirementGoalSection } = await import("@/components/pension/retirement-goal-section"));
  ({ ContributionSection } = await import("@/components/pension/contribution-section"));
  ({ getPensionRules } = await import("@/lib/pension-rules"));
});

after(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  rtl.cleanup();
  calls = [];
  handler = () => ({});
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: typeof input === "string" ? input : input.toString(), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    return new Response(JSON.stringify(handler(call)), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});

const writes = () => calls.filter((c) => c.method !== "GET");

/** 라벨 글자로 그 칸(label 안의 input)을 찾는다 */
function inputByLabel(text: string | RegExp): HTMLInputElement {
  const label = rtl.screen.getByText(text).closest("label");
  assert.ok(label, `${text} 라벨`);
  const input = label.querySelector("input");
  assert.ok(input, `${text} 입력 칸`);
  return input as HTMLInputElement;
}

const goal: RetirementGoalRow = {
  targetMonthly: null, retirementAge: 60, birthYear: 1980, spouseBirthYear: null, expectedReturnPct: 4, salaryBracket: null, spouseSalaryBracket: null,
};

// ── 연금 소득원(예상 월 수령액) ─────────────────────────────────────

test("연금 소득원: 월 수령액에 1000.50 을 붙여 넣으면 100050 으로 바꾸지 않고, 칸 아래 오류와 함께 저장을 막는다", async () => {
  rtl.render(React.createElement(IncomeSourcesSection, { sources: [], onChange: () => {}, showSpouse: false }));
  const input = inputByLabel("예상 월 수령액(원, 세전)");
  rtl.fireEvent.change(input, { target: { value: "1000.50" } });

  assert.equal(input.value, "1000.50", "소수점과 그 뒤 숫자를 붙여 쓰지 않는다");
  assert.equal(input.getAttribute("aria-invalid"), "true");
  const error = document.getElementById(input.getAttribute("aria-describedby") ?? "");
  assert.match(error?.textContent ?? "", /예상 월 수령액은\(는\) 정수로 입력해주세요/);
  const button = rtl.screen.getByRole("button", { name: "항목 추가" }) as HTMLButtonElement;
  assert.equal(button.disabled, true);
  rtl.fireEvent.click(button);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(writes().length, 0, "저장 요청을 보내지 않는다");
});

test("연금 소득원: '1,500,000원' 은 표시 문자만 지워 1500000 으로 저장한다", async () => {
  const saved: IncomeSourceRow[] = [];
  handler = (call) => ({ source: { id: "s1", member: "self", source_type: "national_pension", label: null, monthly_amount: call.body?.monthlyAmount, start_age: 65, end_age: null } });
  rtl.render(React.createElement(IncomeSourcesSection, { sources: [], onChange: (next: IncomeSourceRow[]) => saved.push(...next), showSpouse: false }));
  const input = inputByLabel("예상 월 수령액(원, 세전)");
  rtl.fireEvent.change(input, { target: { value: "1,500,000원" } });
  assert.equal(input.value, "1,500,000");
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "항목 추가" }));
  await rtl.waitFor(() => assert.equal(writes().length, 1));
  assert.equal(writes()[0].body?.monthlyAmount, 1_500_000);
});

// ── 은퇴 목표(목표 월 생활비) ─────────────────────────────────────

function renderGoal(onGoalChange: (g: RetirementGoalRow) => void = () => {}) {
  rtl.render(
    React.createElement(RetirementGoalSection, {
      year: 2026, rules: getPensionRules(2026), goal, onGoalChange, sources: [], accounts: [],
      spousePresence: { goalFields: false, spouseAccountCount: 0, spouseSourceCount: 0, any: false },
      spouseOpen: false, onSpouseOpenChange: () => {},
    })
  );
}

test("은퇴 목표: 목표 월 생활비에 3000000.5 를 넣으면 값을 그대로 두고 오류 — 목표 저장 요청을 보내지 않는다", async () => {
  renderGoal();
  const input = inputByLabel("목표 월 생활비(원)");
  rtl.fireEvent.change(input, { target: { value: "3000000.5" } });
  assert.equal(input.value, "3000000.5");
  assert.match(document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent ?? "", /목표 월 생활비은\(는\) 정수로/);
  const button = rtl.screen.getByRole("button", { name: "목표 저장" }) as HTMLButtonElement;
  assert.equal(button.disabled, true);
  rtl.fireEvent.click(button);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(writes().length, 0);
});

test("은퇴 목표: '3,000,000' 은 정수 3000000 으로 저장한다", async () => {
  handler = (call) => ({ goal: { ...goal, targetMonthly: call.body?.targetMonthly } });
  renderGoal();
  const input = inputByLabel("목표 월 생활비(원)");
  rtl.fireEvent.change(input, { target: { value: "3000000" } });
  assert.equal(input.value, "3,000,000", "숫자만 있으면 천 단위 쉼표를 넣는다");
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "목표 저장" }));
  await rtl.waitFor(() => assert.equal(writes().length, 1));
  assert.equal(writes()[0].body?.targetMonthly, 3_000_000);
});

// ── 세액공제 진행률(계좌별 납입액) ────────────────────────────────

function renderContribution() {
  rtl.render(
    React.createElement(ContributionSection, {
      year: 2026, rules: getPensionRules(2026),
      accounts: [{ id: "acc-1", name: "연금저축", owner_type: "self", account_type: "pension_savings", value: 0, annual_dividend: 0 }],
      contributions: {}, onContributionsChange: () => {}, salaryBracket: "low", spouseSalaryBracket: null, onSalaryBracketChange: () => {},
    })
  );
  return rtl.screen.getByLabelText("연금저축 2026년 납입액") as HTMLInputElement;
}

test("세액공제: 납입액에 1000.50 을 넣으면 100050 으로 저장하지 않고 칸 아래 오류 + 저장 버튼을 막는다", async () => {
  const input = renderContribution();
  rtl.fireEvent.change(input, { target: { value: "1000.50" } });
  assert.equal(input.value, "1000.50");
  assert.equal(input.getAttribute("aria-invalid"), "true");
  assert.match(document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent ?? "", /납입액은\(는\) 정수로 입력해주세요/);
  const button = rtl.screen.getByRole("button", { name: "저장" }) as HTMLButtonElement;
  assert.equal(button.disabled, true);
  rtl.fireEvent.click(button);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(writes().length, 0);
});

test("세액공제: '4,000,000 원' 은 4000000 으로 저장한다", async () => {
  const input = renderContribution();
  rtl.fireEvent.change(input, { target: { value: "4,000,000 원" } });
  assert.equal(input.value, "4,000,000");
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "저장" }));
  await rtl.waitFor(() => assert.equal(writes().length, 1));
  assert.deepEqual(writes()[0].body, { accountId: "acc-1", year: 2026, amount: 4_000_000 });
});

// ── 나이·출생연도 칸(정수, 쉼표 묶음 없음) ────────────────────────

const errorOf = (input: HTMLInputElement) => document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent ?? "";

test("연금 소득원: 수령 개시 나이 65.5·종료 나이 90.5 는 값을 그대로 두고 칸마다 오류 — 저장 요청을 보내지 않는다", async () => {
  rtl.render(React.createElement(IncomeSourcesSection, { sources: [], onChange: () => {}, showSpouse: false }));
  rtl.fireEvent.change(inputByLabel("예상 월 수령액(원, 세전)"), { target: { value: "1000000" } });
  const start = inputByLabel("수령 개시 나이");
  const end = inputByLabel("종료 나이(비우면 종신)");
  rtl.fireEvent.change(start, { target: { value: "65.5" } });
  rtl.fireEvent.change(end, { target: { value: "90.5" } });

  assert.equal(start.value, "65.5", "예전처럼 소수를 그대로 보내지도, 655 로 붙여 쓰지도 않는다");
  assert.equal(end.value, "90.5");
  assert.match(errorOf(start), /수령 개시 나이은\(는\) 정수로 입력해주세요/);
  assert.match(errorOf(end), /종료 나이은\(는\) 정수로 입력해주세요/);
  const button = rtl.screen.getByRole("button", { name: "항목 추가" }) as HTMLButtonElement;
  assert.equal(button.disabled, true);
  rtl.fireEvent.click(button);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(writes().length, 0);
});

test("연금 소득원: 나이는 정수로 저장하고, 비운 종료 나이는 null(종신)", async () => {
  handler = (call) => ({ source: { id: "s1", member: "self", source_type: "national_pension", label: null, monthly_amount: 1_000_000, start_age: call.body?.startAge, end_age: call.body?.endAge } });
  rtl.render(React.createElement(IncomeSourcesSection, { sources: [], onChange: () => {}, showSpouse: false }));
  rtl.fireEvent.change(inputByLabel("예상 월 수령액(원, 세전)"), { target: { value: "1000000" } });
  const start = inputByLabel("수령 개시 나이");
  rtl.fireEvent.change(start, { target: { value: " 63 " } });
  assert.equal(start.value, "63");
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "항목 추가" }));
  await rtl.waitFor(() => assert.equal(writes().length, 1));
  assert.equal(writes()[0].body?.startAge, 63);
  assert.equal(writes()[0].body?.endAge, null);
});

test("은퇴 목표: 은퇴 나이 60.5·출생연도 1980.5·배우자 출생연도 1982.5 는 오류 — 목표 저장 요청을 보내지 않는다", async () => {
  rtl.render(
    React.createElement(RetirementGoalSection, {
      year: 2026, rules: getPensionRules(2026), goal, onGoalChange: () => {}, sources: [], accounts: [],
      spousePresence: { goalFields: false, spouseAccountCount: 0, spouseSourceCount: 0, any: false },
      spouseOpen: true, onSpouseOpenChange: () => {},
    })
  );
  const age = inputByLabel("은퇴 나이");
  const birth = inputByLabel(/^출생연도 \(/);
  const spouseBirth = inputByLabel("배우자 출생연도(선택)");
  rtl.fireEvent.change(age, { target: { value: "60.5" } });
  rtl.fireEvent.change(birth, { target: { value: "1980.5" } });
  rtl.fireEvent.change(spouseBirth, { target: { value: "1982.5" } });

  assert.deepEqual([age.value, birth.value, spouseBirth.value], ["60.5", "1980.5", "1982.5"]);
  assert.match(errorOf(age), /은퇴 나이은\(는\) 정수로/);
  assert.match(errorOf(birth), /출생연도은\(는\) 정수로/);
  assert.match(errorOf(spouseBirth), /배우자 출생연도은\(는\) 정수로/);
  const button = rtl.screen.getByRole("button", { name: "목표 저장" }) as HTMLButtonElement;
  assert.equal(button.disabled, true);
  rtl.fireEvent.click(button);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(writes().length, 0);
});

test("은퇴 목표: 출생연도는 쉼표 없이 '1985' 그대로 보이고 정수로 저장한다", async () => {
  handler = (call) => ({ goal: { ...goal, ...call.body } });
  renderGoal();
  const age = inputByLabel("은퇴 나이");
  const birth = inputByLabel(/^출생연도 \(/);
  rtl.fireEvent.change(age, { target: { value: "62" } });
  rtl.fireEvent.change(birth, { target: { value: "1985" } });
  assert.equal(birth.value, "1985", "쉼표 묶음(1,985)을 넣지 않는다");
  rtl.fireEvent.click(rtl.screen.getByRole("button", { name: "목표 저장" }));
  await rtl.waitFor(() => assert.equal(writes().length, 1));
  assert.equal(writes()[0].body?.retirementAge, 62);
  assert.equal(writes()[0].body?.birthYear, 1985);
});
