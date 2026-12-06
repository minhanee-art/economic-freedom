import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { setupDom } from "@/test/dom";
import type { HoldingWithPnL } from "@/types";

let render: typeof import("@testing-library/react").render;
let screen: typeof import("@testing-library/react").screen;
let fireEvent: typeof import("@testing-library/react").fireEvent;
let cleanup: typeof import("@testing-library/react").cleanup;
let within: typeof import("@testing-library/react").within;
let RebalanceAlert: typeof import("@/components/portfolio/rebalance-alert").RebalanceAlert;

const realFetch = globalThis.fetch;
const realConfirm = globalThis.confirm;
let fetchUrls: string[] = [];
let deleteCalls: string[] = [];
// POST /api/prices 가짜 응답 — 테스트마다 바꾼다
let pricesBody: unknown = { prices: {}, errors: [] };

before(async () => {
  setupDom();
  const rtl = await import("@testing-library/react");
  render = rtl.render;
  screen = rtl.screen;
  fireEvent = rtl.fireEvent;
  cleanup = rtl.cleanup;
  within = rtl.within;
  ({ RebalanceAlert } = await import("@/components/portfolio/rebalance-alert"));
});

after(() => {
  globalThis.fetch = realFetch;
  globalThis.confirm = realConfirm;
});

beforeEach(() => {
  cleanup();
  localStorage.clear();
  fetchUrls = [];
  deleteCalls = [];
  pricesBody = { prices: {}, errors: [] };
  globalThis.confirm = () => true;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    fetchUrls.push(url);
    if (url.includes("/api/prices")) {
      return new Response(JSON.stringify(pricesBody), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("/api/market/search-stocks")) {
      if (url.includes("q=%EA%B5%AC%EB%B6%84")) {
        // '구분' — 서버가 ETF 목록을 믿을 수 없어 ETF/주식을 가리지 못한 경우
        return new Response(
          JSON.stringify({
            items: [{ code: "114260", name: "KODEX 국고채3년", market: "KOSPI", kind: "unknown", price: 60_000, category: "" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("q=%EC%A0%90%EA%B2%80")) {
        // '점검' — 네이버 검색이 실패한 경우
        return new Response(JSON.stringify({ items: [], error: "종목 검색 서버가 응답하지 않았습니다." }), {
          status: 502,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          items: [
            { code: "360750", name: "TIGER 미국S&P500", market: "KOSPI", kind: "etf", price: 20_000, category: "미국" },
            { code: "005930", name: "삼성전자", market: "KOSPI", kind: "stock", price: 190_000, category: "코스피" },
            { code: "0011T0", name: "채비", market: "KOSDAQ", kind: "stock", price: null, category: "코스닥" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response(JSON.stringify({ candles: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
});

function makeHolding(overrides: Partial<HoldingWithPnL> = {}): HoldingWithPnL {
  return {
    id: "h1",
    user_id: "user-1",
    account_id: "acc-1",
    code: "305050",
    name: "KODEX 200",
    category: "주식",
    sub_category: "국장",
    current_price: 10_000,
    shares: 10,
    target_pct: 40,
    expense_ratio: 0.15,
    created_at: "",
    updated_at: "",
    total_cost: 90_000,
    avg_price: 9_000,
    current_value: 100_000,
    profit_loss: 10_000,
    profit_loss_pct: 11.1,
    actual_pct: 52,
    ...overrides,
  };
}

const categoryData = [
  { name: "주식", target: 40, current: 52 },
  { name: "채권", target: 60, current: 48 },
];

const twoHoldings = [
  makeHolding(),
  makeHolding({
    id: "h2",
    code: "458730",
    name: "TIGER 미국배당",
    category: "채권",
    sub_category: "미국",
    current_price: 12_500,
    shares: 8,
    current_value: 100_000,
    actual_pct: 48,
    target_pct: 60,
    total_cost: 96_000,
    avg_price: 12_000,
    profit_loss: 4_000,
    profit_loss_pct: 4.2,
  }),
];

test("RebalanceAlert: 종목이 없으면 첫 종목 추가 안내를 보여준다", async () => {
  render(<RebalanceAlert holdings={[]} categoryData={[]} />);

  assert.ok(screen.getByText("첫 종목 추가"));
  assert.ok(screen.getByText("종목 추가 권한이 없습니다."));
});

test("RebalanceAlert: 추가 권한이 있으면 빈 계좌에서도 추가 폼을 연다", async () => {
  render(<RebalanceAlert holdings={[]} categoryData={[]} onAddHolding={async () => {}} />);

  assert.ok(screen.getByText("종목 검색 후 추가"));
});

test("RebalanceAlert: 테마별 설정·현재 비중과 초과/부족을 표시한다", async () => {
  render(<RebalanceAlert holdings={twoHoldings} categoryData={categoryData} />);

  assert.ok(screen.getByText("테마별 비중 현황"));
  assert.ok(screen.getByText("주식"));
  assert.ok(screen.getByText("채권"));
  assert.ok(screen.getByText("초과 12.0%p"));
  assert.ok(screen.getByText("부족 12.0%p"));
  assert.equal((screen.getByLabelText("주식 테마 목표 비중") as HTMLInputElement).value, "40.0");
  assert.ok(screen.getByText("52.0%"));
});

test("RebalanceAlert: 진단 뱃지 수와 조정안 문구를 계산한다", async () => {
  render(<RebalanceAlert holdings={twoHoldings} categoryData={categoryData} />);

  const diagnose = screen.getByRole("button", { name: /진단/ });
  assert.match(diagnose.textContent ?? "", /4/, "테마 2건 + 종목 2건");

  fireEvent.click(diagnose);

  assert.ok(await screen.findByText("목표 비중 대비 차이 계산 결과"));
  const summary = screen.getByText(/총 이탈폭/).parentElement?.textContent ?? "";
  assert.match(summary, /주식/);
  assert.match(summary, /채권/);
  assert.match(summary, /12\.0%p 초과/);
  assert.match(summary, /총 이탈폭 24\.0%p/);
});

test("RebalanceAlert: 차이가 기준 이내면 차이가 작다고 알린다", async () => {
  render(
    <RebalanceAlert
      holdings={[makeHolding({ target_pct: 50, actual_pct: 51 })]}
      categoryData={[{ name: "주식", target: 50, current: 51 }]}
    />
  );

  fireEvent.click(screen.getByRole("button", { name: /진단/ }));

  assert.ok(await screen.findByText(/설정한 목표 비중 대비 차이가 작습니다/));
  assert.equal(screen.queryByText("목표 비중 대비 차이 계산 결과"), null);
});

test("RebalanceAlert: 테마 목표 비중을 저장하고 0~100으로 자른다", async () => {
  const calls: [string, number][] = [];
  render(
    <RebalanceAlert
      holdings={twoHoldings}
      categoryData={categoryData}
      onCategoryTargetPctChange={async (category, pct) => {
        calls.push([category, pct]);
      }}
    />
  );

  const input = screen.getByLabelText("주식 테마 목표 비중");
  fireEvent.change(input, { target: { value: "55" } });
  fireEvent.blur(input);
  assert.deepEqual(calls, [["주식", 55]]);

  fireEvent.change(input, { target: { value: "150" } });
  fireEvent.blur(input);
  assert.deepEqual(calls[1], ["주식", 100]);
});

test("RebalanceAlert: 정렬·보기는 버튼 묶음 대신 라벨 있는 선택 상자 4개로 고른다", () => {
  render(<RebalanceAlert holdings={twoHoldings} categoryData={categoryData} />);

  for (const label of ["묶음", "카드 보기", "종목 정렬", "테마 정렬"]) {
    assert.equal(screen.getByLabelText(label).tagName, "SELECT", label);
  }
  // 예전의 정렬 버튼(차이 큰순, 설정↓ …)은 없다
  assert.equal(screen.queryByRole("button", { name: "차이 큰순" }), null);
  assert.equal(screen.queryByRole("button", { name: "수익률순" }), null);
});

test("RebalanceAlert: 묶음을 '전체 종목'으로 바꾸면 테마 묶음 없이 전체 종목을 보여준다", async () => {
  render(<RebalanceAlert holdings={twoHoldings} categoryData={categoryData} />);

  fireEvent.change(screen.getByLabelText("묶음"), { target: { value: "all" } });

  assert.ok(await screen.findByText(/전체 보유종목 2개/));
  assert.ok(screen.getAllByText("KODEX 200").length >= 1);
  assert.ok(screen.getAllByText("TIGER 미국배당").length >= 1);
  // 테마 정렬은 테마별 묶음에서만 보인다
  assert.equal(screen.queryByLabelText("테마 정렬"), null);
});

test("RebalanceAlert: 숨긴 종목·신규 추가는 화면에 떠 있지 않고 섹션 머리의 일반 버튼이다", () => {
  render(<RebalanceAlert holdings={twoHoldings} categoryData={categoryData} onAddHolding={async () => {}} />);
  const add = screen.getByRole("button", { name: "+ 신규 추가" });
  assert.equal(add.closest(".fixed"), null);
  assert.equal(screen.getByRole("button", { name: "숨긴 종목 0" }).closest(".fixed"), null);
});

test("RebalanceAlert: collapsible 이면 접힌 채로 요약만 보이고 펼치기로 연다", () => {
  render(<RebalanceAlert holdings={twoHoldings} categoryData={categoryData} collapsible defaultCollapsed title="보유 종목과 목표 비중" />);

  assert.ok(screen.getByRole("heading", { name: "보유 종목과 목표 비중" }));
  const toggle = screen.getByRole("button", { name: "펼치기" });
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(screen.queryByLabelText("묶음"), null);

  fireEvent.click(toggle);
  assert.equal(screen.getByRole("button", { name: "접기" }).getAttribute("aria-expanded"), "true");
  assert.ok(screen.getByLabelText("묶음"));
});

test("RebalanceAlert: 검색어로 종목을 걸러낸다", async () => {
  render(<RebalanceAlert holdings={twoHoldings} categoryData={categoryData} />);

  const search = screen.getByPlaceholderText("예: 나스닥, TIGER, 360750, 배당");
  fireEvent.change(search, { target: { value: "TIGER" } });

  assert.ok(await screen.findByText(/검색 결과 1개/));
  assert.ok(screen.getByText("검색 초기화"));

  fireEvent.click(screen.getByText("검색 초기화"));
  assert.equal(screen.queryByText(/검색 결과 1개/), null);
});

test("RebalanceAlert: 종목을 숨기면 목록에서 빠지고 개수가 표시된다", async () => {
  render(<RebalanceAlert holdings={twoHoldings} categoryData={categoryData} />);

  // 테마를 펼쳐야 종목 목록과 숨기기 체크박스가 나온다
  fireEvent.click(screen.getAllByRole("button", { name: /개 표시/ })[0]);
  const hideControls = await screen.findAllByText("목록에서 숨기기");
  assert.equal(hideControls.length, 1);

  fireEvent.click(within(hideControls[0].closest("label") as HTMLElement).getByRole("checkbox"));

  assert.ok(await screen.findByRole("button", { name: "숨긴 종목 1" }));
  const stored = JSON.parse(localStorage.getItem("pension-manager:hidden-holding-ids") ?? "[]");
  assert.deepEqual(stored, ["h1"]);

  fireEvent.click(screen.getByRole("button", { name: "숨긴 종목 1" }));
  assert.ok(await screen.findByText("숨긴 종목"));
  fireEvent.click(screen.getByRole("button", { name: "전체 숨김 해제" }));
  assert.ok(await screen.findByRole("button", { name: "숨긴 종목 0" }));
});

test("RebalanceAlert: 보유 0주 종목은 목록에서 삭제할 수 있다", async () => {
  render(
    <RebalanceAlert
      holdings={[
        makeHolding(),
        makeHolding({
          id: "h0",
          code: "069500",
          name: "KODEX 200 TR",
          shares: 0,
          target_pct: 0,
          current_value: 0,
          actual_pct: 0,
          total_cost: 0,
          avg_price: 0,
          profit_loss: 0,
          profit_loss_pct: 0,
        }),
      ]}
      categoryData={categoryData}
      onDeleteHolding={async (id) => {
        deleteCalls.push(id);
      }}
    />
  );

  fireEvent.click(screen.getByRole("button", { name: /1개 표시 · 숨김 1개/ }));
  fireEvent.click(await screen.findByRole("button", { name: /숨김 종목 1개 관리/ }));

  const removeButtons = await screen.findAllByRole("button", { name: "목록에서 삭제" });
  fireEvent.click(removeButtons[0]);
  // 브라우저 confirm() 대신 삭제 대상을 적은 확인 대화상자
  const dialog = await screen.findByRole("alertdialog", { name: /KODEX 200 TR/ });
  assert.equal(document.activeElement?.textContent, "취소", "열리면 취소에 초점");
  fireEvent.click(within(dialog).getByRole("button", { name: "목록에서 삭제" }));

  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(deleteCalls, ["h0"]);
});

test("RebalanceAlert: 보유 중인 종목은 삭제 버튼이 잠긴다", async () => {
  render(
    <RebalanceAlert
      holdings={[makeHolding({ target_pct: 0 })]}
      categoryData={categoryData}
      onDeleteHolding={async () => {}}
    />
  );

  const expandButtons = screen.getAllByRole("button", { name: /개 표시/ });
  fireEvent.click(expandButtons[0]);
  fireEvent.click(await screen.findByRole("button", { name: /숨김 종목 \d+개 관리/ }));

  const locked = await screen.findAllByRole("button", { name: "보유중 삭제불가" });
  assert.ok(locked.length >= 1);
  assert.equal((locked[0] as HTMLButtonElement).disabled, true);
});

test("RebalanceAlert: 검색으로 종목을 찾아 추가한다", async () => {
  const added: unknown[] = [];
  render(
    <RebalanceAlert
      holdings={twoHoldings}
      categoryData={categoryData}
      onAddHolding={async (payload) => {
        added.push(payload);
      }}
    />
  );

  fireEvent.click(screen.getByRole("button", { name: "+ 신규 추가" }));
  assert.ok(await screen.findByText("종목 검색 후 추가"));

  fireEvent.change(screen.getByPlaceholderText("예: 삼성전자, TIGER 미국S&P500, 005930"), {
    target: { value: "TIGER" },
  });

  const result = await screen.findByText("TIGER 미국S&P500", undefined, { timeout: 2000 });
  fireEvent.click(result);

  assert.ok(await screen.findByText("자동 테마 분류"));
  fireEvent.change(screen.getByLabelText("보유수량"), { target: { value: "10" } });
  fireEvent.change(screen.getByLabelText("평균단가"), { target: { value: "19000" } });
  fireEvent.change(screen.getByLabelText("목표 비중 (%)"), { target: { value: "20" } });

  fireEvent.click(screen.getByRole("button", { name: "종목 추가" }));

  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(added.length, 1);
  assert.deepEqual(added[0], {
    code: "360750",
    name: "TIGER 미국S&P500",
    category: (added[0] as { category: string }).category,
    sub_category: (added[0] as { sub_category: string }).sub_category,
    current_price: 20_000,
    target_pct: 20,
    shares: 10,
    avg_price: 19_000,
  });
  assert.ok(fetchUrls.some((url) => url.includes("/api/market/search-stocks?q=TIGER")));
  // ETF 비교용 기존 검색은 종목 추가에서 부르지 않는다
  assert.ok(!fetchUrls.some((url) => url.includes("/api/market/search?")));
});

test("RebalanceAlert: 종목 추가 검색에 ETF와 개별 주식이 구분되어 나오고 개별 주식을 추가한다", async () => {
  const added: unknown[] = [];
  render(
    <RebalanceAlert
      holdings={twoHoldings}
      categoryData={categoryData}
      onAddHolding={async (payload) => {
        added.push(payload);
      }}
    />
  );

  fireEvent.click(screen.getByRole("button", { name: "+ 신규 추가" }));
  fireEvent.change(screen.getByPlaceholderText("예: 삼성전자, TIGER 미국S&P500, 005930"), {
    target: { value: "삼성" },
  });

  const stock = await screen.findByText("삼성전자", undefined, { timeout: 2000 });
  const stockRow = stock.closest("button") as HTMLElement;
  assert.ok(within(stockRow).getByText("주식"));
  const etfRow = screen.getByText("TIGER 미국S&P500").closest("button") as HTMLElement;
  assert.ok(within(etfRow).getByText("ETF"));
  // 현재가가 없는 결과도 깨지지 않고 표시된다
  const noPriceRow = screen.getByText("채비").closest("button") as HTMLElement;
  assert.ok(within(noPriceRow).getByText("현재가 없음"));

  fireEvent.click(stock);
  assert.ok(await screen.findByText("자동 테마 분류"));
  fireEvent.change(screen.getByLabelText("목표 비중 (%)"), { target: { value: "5" } });
  fireEvent.click(screen.getByRole("button", { name: "종목 추가" }));

  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(added[0], {
    code: "005930",
    name: "삼성전자",
    category: "주식",
    sub_category: "국장",
    current_price: 190_000,
    target_pct: 5,
    shares: 0,
    avg_price: 0,
  });
});

async function pickNoPriceStock(added: unknown[]) {
  render(
    <RebalanceAlert
      holdings={twoHoldings}
      categoryData={categoryData}
      onAddHolding={async (payload) => {
        added.push(payload);
      }}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: "+ 신규 추가" }));
  fireEvent.change(screen.getByPlaceholderText("예: 삼성전자, TIGER 미국S&P500, 005930"), {
    target: { value: "채비" },
  });
  fireEvent.click(await screen.findByText("채비", { selector: "button span" }, { timeout: 2000 }));
  assert.ok(await screen.findByText("주식 · 국장"));
  assert.ok(screen.getByText("현재가 없음"));
  fireEvent.change(screen.getByLabelText("보유수량"), { target: { value: "10" } });
  fireEvent.change(screen.getByLabelText("평균단가"), { target: { value: "5000" } });
  fireEvent.change(screen.getByLabelText("목표 비중 (%)"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "종목 추가" }));
  await new Promise((resolve) => setTimeout(resolve, 50));
}

test("RebalanceAlert: 검색 결과에 현재가가 없으면 추가할 때 /api/prices 로 다시 조회해 그 값으로 저장한다", async () => {
  pricesBody = { prices: { "0011T0": 4321 }, errors: [] };
  const added: unknown[] = [];
  await pickNoPriceStock(added);

  assert.equal(added.length, 1);
  assert.equal((added[0] as { current_price: number }).current_price, 4321);
  // 이름에 '채'가 있어도 검색이 개별 주식으로 확인했으므로 주식이다
  assert.equal((added[0] as { category: string }).category, "주식");
  assert.ok(fetchUrls.some((url) => url.includes("/api/prices")));
});

test("RebalanceAlert: 다시 조회해도 현재가가 없으면 0원으로 저장하지 않고 알린다", async () => {
  pricesBody = { prices: {}, errors: ["0011T0: 가격 조회 실패"] };
  const added: unknown[] = [];
  await pickNoPriceStock(added);

  assert.equal(added.length, 0, "현재가 없이 저장하면 안 된다");
  assert.ok(await screen.findByText("현재가를 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요."));
});

test("RebalanceAlert: 서버가 ETF/주식을 구분하지 못한 결과는 '구분 모름'으로 보이고 이름으로 분류한다", async () => {
  const added: unknown[] = [];
  render(
    <RebalanceAlert
      holdings={twoHoldings}
      categoryData={categoryData}
      onAddHolding={async (payload) => {
        added.push(payload);
      }}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: "+ 신규 추가" }));
  fireEvent.change(screen.getByPlaceholderText("예: 삼성전자, TIGER 미국S&P500, 005930"), {
    target: { value: "구분" },
  });
  const result = await screen.findByText("KODEX 국고채3년", undefined, { timeout: 2000 });
  assert.ok(within(result.closest("button") as HTMLElement).getByText("구분 모름"));
  fireEvent.click(result);
  // 주식으로 단정하지 않으므로 이름 키워드(국고채)로 채권이 된다
  assert.ok(await screen.findByText("채권 · 채권"));
  fireEvent.change(screen.getByLabelText("목표 비중 (%)"), { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: "종목 추가" }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal((added[0] as { category: string }).category, "채권");
  assert.equal((added[0] as { current_price: number }).current_price, 60_000);
});

test("RebalanceAlert: 종목 검색이 실패하면 결과 없음 대신 오류를 알린다", async () => {
  render(<RebalanceAlert holdings={twoHoldings} categoryData={categoryData} onAddHolding={async () => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "+ 신규 추가" }));
  fireEvent.change(screen.getByPlaceholderText("예: 삼성전자, TIGER 미국S&P500, 005930"), {
    target: { value: "점검" },
  });
  const alert = await screen.findByText("종목 검색 서버가 응답하지 않았습니다.", undefined, { timeout: 2000 });
  assert.ok(alert);
  assert.equal(screen.queryByText("검색 결과가 없습니다."), null);
});

test("RebalanceAlert: 다른 화면의 '종목 추가'(#holdings)로 들어오면 접힌 섹션을 펼친다", async () => {
  window.location.hash = "#holdings";
  render(<RebalanceAlert holdings={twoHoldings} categoryData={categoryData} collapsible defaultCollapsed title="보유 종목과 목표 비중" />);
  assert.ok(await screen.findByRole("button", { name: "접기" }));
  assert.ok(document.getElementById("holdings"));
  window.location.hash = "";
});

test("RebalanceAlert: 목표 비중이 하나도 없으면 '3%p 이내'라고 하지 않고 설정 안내를 보인다", async () => {
  render(
    <RebalanceAlert
      holdings={[makeHolding({ target_pct: 0, actual_pct: 100 })]}
      categoryData={[{ name: "주식", target: 0, current: 100 }]}
    />
  );
  assert.ok(screen.getByText(/목표 비중이 아직 설정되지 않았습니다/));
  assert.equal(screen.queryByText(/모든 테마가 목표 비중 3%p 이내/), null);
});
