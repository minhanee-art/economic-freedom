// 텔레그램 리포트 메시지 — 사용자 한 명당 종류마다 한 통. 계좌가 하나면 예전 모양 그대로,
// 여럿이면 전체 합계 뒤에 계좌별 구간.
import assert from "node:assert/strict";
import test, { before, beforeEach, mock } from "node:test";

import type { HoldingWithPnL } from "@/types";
import type { PortfolioData } from "@/lib/reports";

const sent: { text: string; opts: unknown }[] = [];
mock.module("@/lib/telegram", {
  namedExports: {
    sendTelegramMessage: async (text: string, opts: unknown) => {
      sent.push({ text, opts });
    },
  },
});

let reports: typeof import("@/lib/reports");
before(async () => {
  reports = await import("@/lib/reports");
});
beforeEach(() => {
  sent.length = 0;
});

function kst() {
  return new Date(Date.now() + 9 * 60 * 60 * 1000);
}

function holding(id: string, name: string, category: string, value: number, cost: number, target: number, actual: number): HoldingWithPnL {
  return {
    id, user_id: "u", account_id: "a", code: id, name, category, sub_category: "", current_price: value, shares: 1,
    target_pct: target, expense_ratio: 0, created_at: "", updated_at: "",
    total_cost: cost, avg_price: cost, current_value: value, profit_loss: value - cost,
    profit_loss_pct: cost > 0 ? ((value - cost) / cost) * 100 : 0, actual_pct: actual,
  };
}

function data(accountId: string, accountName: string, holdings: HoldingWithPnL[], dividend: number, excluded = 0): PortfolioData {
  const totalValue = holdings.reduce((s, h) => s + h.current_value, 0);
  const totalCost = holdings.reduce((s, h) => s + h.total_cost, 0);
  const pnl = totalValue - totalCost;
  return {
    holdings, active: holdings, totalValue, totalCost, pnl, pnlPct: totalCost > 0 ? (pnl / totalCost) * 100 : 0,
    totalDividend: dividend, monthlyBudget: 500_000, accountId, accountName, excludedHoldingCount: excluded,
  };
}

const pension = data("a1", "연금 & 저축", [
  holding("h1", "KODEX 200", "주식", 600_000, 500_000, 50, 60),
  holding("h2", "국채 ETF", "채권", 400_000, 400_000, 50, 40),
], 12_000);
const general = data("a2", "일반", [holding("h3", "SCHD", "주식", 300_000, 250_000, 100, 100)], 3_000, 1);

test("계좌 하나: 월간은 예전 모양 그대로(계좌 이름·계좌 구간 없음)", () => {
  const k = kst();
  assert.equal(
    reports.buildReportMessage("monthly", [pension]),
    [
      `📊 <b>연금 포트폴리오 월간 리포트</b>`,
      `${k.getUTCFullYear()}년 ${k.getUTCMonth() + 1}월`,
      "",
      `💰 총 평가금액: <b>100만</b>`,
      `📈 총 손익: <b>10만</b> (+11.11%)`,
      `💵 누적 배당: 1.2만`,
      `🗓 월 적립금: 50만`,
      "",
      `<b>자산군별 비중</b> (현재 / 목표)`,
      `• 주식 60.0% / 50.0% (+10%p) 🔴초과`,
      `• 채권 40.0% / 50.0% (-10%p) 🔵부족`,
      "",
      `<b>⚠️ 목표 비중 기준 조정안</b>`,
      `• 주식 비중이 설정한 목표 비중보다 높습니다 (계산 결과)`,
      `• 채권 비중이 설정한 목표 비중보다 낮습니다 (계산 결과)`,
      `• KODEX 200: 목표 50% → 현재 60.0% (+10%p)`,
      `• 국채 ETF: 목표 50% → 현재 40.0% (-10%p)`,
    ].join("\n")
  );
});

test("계좌 하나: 주간·투자알림도 계좌 표시 없이 예전 모양", () => {
  const weekly = reports.buildReportMessage("weekly", [pension]).split("\n");
  assert.deepEqual(weekly.slice(2, 5), ["", `💰 총 평가금액: <b>100만</b>`, `📈 총 손익: <b>10만</b> (+11.11%)`]);
  assert.equal(weekly.some((line) => line.includes("🏦")), false);
  const reminder = reports.buildReportMessage("reminder", [pension]);
  assert.match(reminder, /💰 현재 총 평가금액: 100만/);
});

test("계좌 여럿: 한 통 안에 전체 합계와 계좌별 구간", () => {
  const text = reports.buildReportMessage("monthly", [pension, general]);
  const lines = text.split("\n");
  assert.equal(lines[1].includes("·"), false, "제목 줄에 계좌 이름을 붙이지 않는다");
  assert.ok(lines.includes(`💰 총 평가금액(계좌 2개 합계): <b>130만</b>`));
  assert.ok(lines.includes(`📈 총 손익: <b>15만</b> (+13.04%)`));
  assert.ok(lines.includes(`💵 누적 배당: 1.5만`));
  assert.ok(lines.includes(`⚠️ 환율을 가져오지 못한 외화 종목 1개는 평가금액에서 뺐습니다.`));
  const first = lines.indexOf(`🏦 <b>연금 &amp; 저축</b>`);
  const second = lines.indexOf(`🏦 <b>일반</b>`);
  assert.ok(first > 0 && second > first, "계좌 표시 순서대로 구간");
  assert.equal(lines[first + 1], `💰 평가금액: <b>100만</b>`);
  assert.equal(lines[second + 1], `💰 평가금액: <b>30만</b>`);
  // 자산군 비중은 계좌마다(계좌를 섞어 목표 비중을 더하지 않는다)
  assert.equal(lines.filter((line) => line.startsWith("<b>자산군별 비중</b>")).length, 2);

  const weekly = reports.buildReportMessage("weekly", [pension, general]).split("\n");
  assert.ok(weekly.includes(`💰 총 평가금액(계좌 2개 합계): <b>130만</b>`));
  assert.equal(weekly.filter((line) => line.startsWith("🏆")).length, 2);
  assert.match(reports.buildReportMessage("reminder", [pension, general]), /현재 총 평가금액\(계좌 2개 합계\): 130만/);
});

test("sendReport: 계좌 수와 관계없이 종류마다 한 통, 계좌가 없으면 보내지 않는다", async () => {
  for (const type of reports.REPORT_TYPES) await reports.sendReport(type, [pension, general]);
  assert.equal(sent.length, 3);
  await reports.sendReport("monthly", []);
  assert.equal(sent.length, 3);
});

test("배당만 불완전해도 경고, 환율 없는 보유가 있으면 비중·조정안 보류", () => {
  const dividendOnly = { ...pension, dividendIncomplete: true };
  assert.match(reports.buildReportMessage("monthly", [dividendOnly]), /⚠️ 원화로 환산하지 못한 외화 배당은 누적 배당에서 뺐습니다\./);
  assert.match(reports.buildReportMessage("weekly", [dividendOnly, general]), /외화 배당은 누적 배당에서 뺐습니다/);
  const excluded = holding("hx", "SCHD", "주식", 0, 0, 30, 0);
  excluded.valuation = {
    currency_code: "USD", shares_dec: "1", current_price_original: "100", avg_price_original: "90", market_value_original: "100",
    total_cost_original: "90", market_value_krw: null, cost_krw: null, price_pnl_krw: null, fx_pnl_krw: null, fee_other_krw: null, cost_at_trade_fx_krw: null, cost_krw_basis: null,
    fx_rate: null, fx_status: "unavailable", fx_as_of: null, fx_is_stale: false, valuation_included: false,
  };
  const withExcluded = { ...pension, holdings: [...pension.holdings, excluded], active: [...pension.active, excluded], excludedHoldingCount: 1 };
  const text = reports.buildReportMessage("monthly", [withExcluded]);
  assert.match(text, /⏸ 환율을 가져오지 못한 종목이 있어 자산군 비중·조정안을 보류합니다\./);
  assert.doesNotMatch(text, /자산군별 비중|조정안<\/b>/);
});
