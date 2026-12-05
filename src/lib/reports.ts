// 텔레그램 리포트 — 월간(1일)/주간(월요일)/투자알림(5일) 메시지 생성 및 전송
//
// 계좌: 예전에는 계좌를 넘기지 않아 활성 계좌 쿠키를 읽었고, 쿠키가 없는 cron 에서는 첫 계좌만 보고했다.
// 이제 계좌를 명시한다 — loadPortfolios 가 사용자의 모든 계좌를 계좌별로 평가한다.
// 리포트는 종류마다 사용자 한 명당 한 통이다. 계좌가 여럿이면 전체 합계 뒤에 계좌별 구간을 넣고,
// 계좌가 하나면 예전 메시지와 같은 모양이다. 투자 알림의 평가금액은 모든 계좌 합계다.
// 평가: 새 NUMERIC 컬럼과 환율로 원화 환산(src/lib/valuation-data.ts). 금액 합산은 money.ts.
import { sql } from "@/lib/db";
import { getProfile } from "@/lib/queries";
import {
  computeHoldingsWithPnL,
  computeRebalance,
  getCategoryAdvice,
} from "@/lib/portfolio";
import { sumDecimals } from "@/lib/money";
import { getPortfolioAccounts } from "@/lib/portfolio-accounts";
import { emptyValuation, loadValuation, splitByAccount, type FxResolver, type PortfolioValuation } from "@/lib/valuation-data";
import { sendTelegramMessage } from "@/lib/telegram";
import { formatKRWCompact as formatKRW, formatPercent } from "@/lib/utils";
import type {
  Profile,
  HoldingWithPnL,
} from "@/types";

const APP_URL = process.env.APP_URL ?? "https://family-pension-plan.vercel.app";
const WEEKDAY_KR = ["일", "월", "화", "수", "목", "금", "토"];

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** 서버 타임존과 무관하게 KST 기준 시각 */
function kstNow(): Date {
  return new Date(Date.now() + 9 * 60 * 60 * 1000);
}

/** 대상 유저 id — REPORT_USER_ID 우선, 없으면 REPORT_USER_EMAIL로 users 테이블 조회 */
export async function resolveUserId(): Promise<string | null> {
  const directId = process.env.REPORT_USER_ID;
  if (directId) return directId;

  const email = process.env.REPORT_USER_EMAIL;
  if (!email) return null;
  const [row] = await sql`SELECT id FROM users WHERE email = ${email}`;
  return (row?.id as string) ?? null;
}

export interface PortfolioData {
  holdings: HoldingWithPnL[];
  active: HoldingWithPnL[];
  totalValue: number;
  totalCost: number;
  pnl: number;
  pnlPct: number;
  totalDividend: number;
  monthlyBudget: number;
  /** 계좌 id */
  accountId: string;
  /** 계좌 이름(계좌가 여럿일 때 계좌별 구간 제목) */
  accountName: string;
  /** 환율이 없어 원화 합계에서 뺀 외화 보유 수 */
  excludedHoldingCount: number;
  /** 원화로 환산하지 못해 누적 배당에서 뺀 외화 배당이 있음 */
  dividendIncomplete?: boolean;
}

/** 평가 결과(계좌 하나) → 리포트 데이터 (대시보드와 같은 계산) */
export function toPortfolioData(
  valuation: PortfolioValuation,
  meta: { accountId: string; accountName: string; monthlyBudget: number }
): PortfolioData {
  const withPnL = computeHoldingsWithPnL(
    valuation.holdings.map((h) => h.holding),
    valuation.costBases
  );
  const active = withPnL.filter((h) => h.shares > 0 || h.target_pct > 0);
  // 합계는 평가 모듈의 Decimal 합을 그대로 쓰고 여기서만 number 로 바꾼다
  const totalValueDec = valuation.totals.marketValueBase;
  const totalCostDec = valuation.totals.costBase;
  const totalValue = totalValueDec.toNumber();
  const totalCost = totalCostDec.toNumber();
  const pnl = totalValueDec.minus(totalCostDec).toNumber();
  const pnlPct = totalCost > 0 ? (pnl / totalCost) * 100 : 0;
  const totalDividend = valuation.dividendTotal.total.toNumber();

  return {
    holdings: withPnL,
    active,
    totalValue,
    totalCost,
    pnl,
    pnlPct,
    totalDividend,
    monthlyBudget: meta.monthlyBudget,
    accountId: meta.accountId,
    accountName: meta.accountName,
    excludedHoldingCount: valuation.totals.excludedCount,
    dividendIncomplete: valuation.dividendTotal.incomplete,
  };
}

/** 사용자의 모든 계좌를 계좌별로 평가한다(계좌 표시 순서). 계좌가 없으면 빈 배열. */
export async function loadPortfolios(userId: string, options: { fxResolver?: FxResolver } = {}): Promise<PortfolioData[]> {
  // 계좌 목록을 먼저 읽는다(기본 계좌 생성·계좌 없는 옛 행 배정이 끝난 뒤 평가한다 — 예전 getHoldings 순서와 같다)
  const accounts = await getPortfolioAccounts(userId);
  const [profile, valuation] = await Promise.all([
    getProfile(userId),
    loadValuation(userId, null, { dividends: true, fxResolver: options.fxResolver }),
  ]);
  // profiles가 비어 있으면 대시보드와 동일하게 0(미설정)
  const monthlyBudget = (profile as unknown as Profile | null)?.monthly_budget ?? 0;
  const byAccount = splitByAccount(valuation);
  return accounts.map((account) =>
    toPortfolioData(byAccount.get(account.id) ?? emptyValuation(valuation.fx), {
      accountId: account.id,
      accountName: account.name,
      monthlyBudget,
    })
  );
}

// ── 메시지 빌더 ───────────────────────────────────────────

/** 환율이 없어 합계에서 뺀 외화 보유가 있을 때만 붙는 안내(원화만 있으면 예전 메시지와 같다) */
function incompleteLines(d: Pick<PortfolioData, "excludedHoldingCount" | "dividendIncomplete">): string[] {
  const lines: string[] = [];
  if (d.excludedHoldingCount > 0) lines.push(`⚠️ 환율을 가져오지 못한 외화 종목 ${d.excludedHoldingCount}개는 평가금액에서 뺐습니다.`);
  if (d.dividendIncomplete) lines.push(`⚠️ 원화로 환산하지 못한 외화 배당은 누적 배당에서 뺐습니다.`);
  return lines;
}

/** 여러 계좌의 전체 합계(금액 합산은 Decimal) */
export type PortfolioTotals = Pick<
  PortfolioData,
  "totalValue" | "totalCost" | "pnl" | "pnlPct" | "totalDividend" | "monthlyBudget" | "excludedHoldingCount" | "dividendIncomplete"
>;

export function sumPortfolios(list: PortfolioData[]): PortfolioTotals {
  const totalValueDec = sumDecimals(list.map((d) => d.totalValue));
  const totalCostDec = sumDecimals(list.map((d) => d.totalCost));
  const totalCost = totalCostDec.toNumber();
  const pnl = totalValueDec.minus(totalCostDec).toNumber();
  return {
    totalValue: totalValueDec.toNumber(),
    totalCost,
    pnl,
    pnlPct: totalCost > 0 ? (pnl / totalCost) * 100 : 0,
    totalDividend: sumDecimals(list.map((d) => d.totalDividend)).toNumber(),
    monthlyBudget: list[0]?.monthlyBudget ?? 0,
    excludedHoldingCount: list.reduce((count, d) => count + d.excludedHoldingCount, 0),
    dividendIncomplete: list.some((d) => d.dividendIncomplete),
  };
}

function pnlLine(d: Pick<PortfolioData, "pnl" | "pnlPct">, label = "총 손익"): string {
  return `${d.pnl >= 0 ? "📈" : "📉"} ${label}: <b>${formatKRW(d.pnl)}</b> (${formatPercent(d.pnlPct)})`;
}

/** 계좌 하나의 자산군 비중·조정안 줄 */
function rebalanceLines(d: PortfolioData): string[] {
  const lines: string[] = [];
  const { categories, categoryAlerts, holdingAlerts, withheldReason } = computeRebalance(d.active);
  if (withheldReason) {
    // 환율 없는 외화 보유가 비중에서 빠져 있어 비중·조정안이 틀린다 → 보여 주지 않는다
    return ["", `⏸ 환율을 가져오지 못한 종목이 있어 자산군 비중·조정안을 보류합니다.`];
  }
  if (categories.length > 0) {
    lines.push("", `<b>자산군별 비중</b> (현재 / 목표)`);
    for (const c of categories) {
      const sign = c.diff > 0 ? "+" : "";
      const alert =
        c.target > 0 && Math.abs(c.diff) >= 3
          ? c.diff > 0
            ? " 🔴초과"
            : " 🔵부족"
          : "";
      lines.push(
        `• ${esc(c.name)} ${c.current.toFixed(1)}% / ${c.target.toFixed(1)}% (${sign}${c.diff}%p)${alert}`
      );
    }
  }

  if (categoryAlerts.length > 0 || holdingAlerts.length > 0) {
    lines.push("", `<b>⚠️ 목표 비중 기준 조정안</b>`);
    for (const c of categoryAlerts) {
      lines.push(`• ${esc(getCategoryAdvice(c.name, c.diff))}`);
    }
    for (const h of holdingAlerts) {
      const sign = h.diff > 0 ? "+" : "";
      lines.push(
        `• ${esc(h.name)}: 목표 ${h.target_pct}% → 현재 ${h.actual_pct.toFixed(1)}% (${sign}${h.diff}%p)`
      );
    }
  }
  return lines;
}

/** 계좌 하나의 손익 상위 3종목 줄 */
function top3Lines(d: PortfolioData): string[] {
  const top3 = d.holdings
    .filter((h) => h.shares > 0 && h.total_cost > 0)
    .sort((a, b) => b.profit_loss_pct - a.profit_loss_pct)
    .slice(0, 3);
  if (top3.length === 0) return ["", `보유 종목이 없습니다.`];
  const medal = ["🥇", "🥈", "🥉"];
  return [
    "",
    `🏆 <b>손익 상위 ${top3.length}종목</b>`,
    ...top3.map(
      (h, i) => `${medal[i]} ${esc(h.name)}  <b>${formatPercent(h.profit_loss_pct)}</b> (${formatKRW(h.profit_loss)})`
    ),
  ];
}

/** 계좌별 구간 제목 */
function accountHeader(d: PortfolioData): string {
  return `🏦 <b>${esc(d.accountName)}</b>`;
}

/** 월간 리포트 (매월 1일) — 전체 요약 + 자산군 비중 + 리밸런싱. 계좌가 여럿이면 전체 합계 + 계좌별 구간 */
function buildMonthlyMessage(list: PortfolioData[]): string {
  const kst = kstNow();
  const label = `${kst.getUTCFullYear()}년 ${kst.getUTCMonth() + 1}월`;
  const head = [`📊 <b>연금 포트폴리오 월간 리포트</b>`, label, ""];

  if (list.length === 1) {
    const d = list[0];
    return [
      ...head,
      `💰 총 평가금액: <b>${formatKRW(d.totalValue)}</b>`,
      pnlLine(d),
      `💵 누적 배당: ${formatKRW(d.totalDividend)}`,
      `🗓 월 적립금: ${d.monthlyBudget > 0 ? formatKRW(d.monthlyBudget) : "미설정"}`,
      ...incompleteLines(d),
      ...rebalanceLines(d),
    ].join("\n");
  }

  const total = sumPortfolios(list);
  const lines = [
    ...head,
    `💰 총 평가금액(계좌 ${list.length}개 합계): <b>${formatKRW(total.totalValue)}</b>`,
    pnlLine(total),
    `💵 누적 배당: ${formatKRW(total.totalDividend)}`,
    `🗓 월 적립금: ${total.monthlyBudget > 0 ? formatKRW(total.monthlyBudget) : "미설정"}`,
    ...incompleteLines(total),
  ];
  for (const d of list) {
    lines.push(
      "",
      accountHeader(d),
      `💰 평가금액: <b>${formatKRW(d.totalValue)}</b>`,
      pnlLine(d, "손익"),
      `💵 누적 배당: ${formatKRW(d.totalDividend)}`,
      ...incompleteLines(d),
      ...rebalanceLines(d)
    );
  }
  return lines.join("\n");
}

/** 주간 리포트 (매주 월요일) — 간단 요약 + 손익 상위 3종목. 계좌가 여럿이면 전체 합계 + 계좌별 구간 */
function buildWeeklyMessage(list: PortfolioData[]): string {
  const kst = kstNow();
  const label = `${kst.getUTCMonth() + 1}월 ${kst.getUTCDate()}일 (${WEEKDAY_KR[kst.getUTCDay()]})`;
  const head = [`📅 <b>주간 포트폴리오 리포트</b>`, label, ""];

  if (list.length === 1) {
    const d = list[0];
    return [
      ...head,
      `💰 총 평가금액: <b>${formatKRW(d.totalValue)}</b>`,
      pnlLine(d),
      ...incompleteLines(d),
      ...top3Lines(d),
    ].join("\n");
  }

  const total = sumPortfolios(list);
  const lines = [
    ...head,
    `💰 총 평가금액(계좌 ${list.length}개 합계): <b>${formatKRW(total.totalValue)}</b>`,
    pnlLine(total),
    ...incompleteLines(total),
  ];
  for (const d of list) {
    lines.push(
      "",
      accountHeader(d),
      `💰 평가금액: <b>${formatKRW(d.totalValue)}</b>`,
      pnlLine(d, "손익"),
      ...incompleteLines(d),
      ...top3Lines(d)
    );
  }
  return lines.join("\n");
}

/** 투자알림 데이터 — 모든 계좌 합계(계좌가 하나면 그 계좌 값과 같다) */
export type ReminderData = Pick<PortfolioData, "monthlyBudget" | "totalValue" | "excludedHoldingCount"> & { accountCount: number };

export function toReminderData(list: PortfolioData[]): ReminderData {
  const total = sumPortfolios(list);
  return {
    monthlyBudget: total.monthlyBudget,
    totalValue: total.totalValue,
    excludedHoldingCount: total.excludedHoldingCount,
    accountCount: list.length,
  };
}

/** 투자알림 (매월 5일) — 적립 리마인더 */
function buildReminderMessage(d: ReminderData): string {
  const kst = kstNow();
  const label = `${kst.getUTCFullYear()}년 ${kst.getUTCMonth() + 1}월 ${kst.getUTCDate()}일`;

  return [
    `🔔 <b>이번 달 투자 알림</b>`,
    label,
    "",
    `이번 달 적립일입니다.`,
    `💵 월 적립금: <b>${d.monthlyBudget > 0 ? formatKRW(d.monthlyBudget) : "미설정"}</b>`,
    `💰 현재 총 평가금액${d.accountCount > 1 ? `(계좌 ${d.accountCount}개 합계)` : ""}: ${formatKRW(d.totalValue)}`,
    ...incompleteLines(d),
    "",
    `아래 버튼에서 설정한 목표 비중에 따른 적립 배분 계산을 볼 수 있습니다. 👇`,
  ].join("\n");
}

// ── 전송 ──────────────────────────────────────────────────

export type ReportType = "monthly" | "weekly" | "reminder";

export const REPORT_TYPES: ReportType[] = ["monthly", "weekly", "reminder"];

/** 리포트 메시지 텍스트 — 사용자 한 명당 한 통(계좌가 여럿이면 전체 합계 + 계좌별 구간). list 는 비어 있지 않아야 한다. */
export function buildReportMessage(type: ReportType, list: PortfolioData[]): string {
  if (list.length === 0) throw new Error("리포트를 만들 계좌가 없습니다.");
  if (type === "monthly") return buildMonthlyMessage(list);
  if (type === "weekly") return buildWeeklyMessage(list);
  return buildReminderMessage(toReminderData(list));
}

/** 리포트 전송 — 종류마다 한 통. 계좌가 하나도 없으면 보내지 않는다. */
export async function sendReport(type: ReportType, list: PortfolioData[]): Promise<void> {
  if (list.length === 0) return;
  const button =
    type === "reminder"
      ? { buttonUrl: `${APP_URL}/dashboard/buy`, buttonText: "🧮 적립 배분 계산 보기" }
      : { buttonUrl: `${APP_URL}/dashboard`, buttonText: "📊 대시보드 열기" };
  await sendTelegramMessage(buildReportMessage(type, list), button);
}

/** 오늘(KST) 발송해야 할 리포트 종류 — 1일=월간, 월요일=주간, 5일=투자알림 */
export function dueReports(date: Date = kstNow()): ReportType[] {
  const day = date.getUTCDate();
  const weekday = date.getUTCDay(); // 0=일 .. 1=월
  const due: ReportType[] = [];
  if (day === 1) due.push("monthly");
  if (weekday === 1) due.push("weekly");
  if (day === 5) due.push("reminder");
  return due;
}
