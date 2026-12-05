// 적립 배분 계산 — 원화 예산 ÷ 원화 환산 단가.
// 다중 통화(PR4): 서버가 넘기는 Holding.current_price 는 기준 통화(원) 환산 단가다(src/lib/valuation-data.ts).
// 수량 소수 자릿수는 보유 통화에 따른다(quantityDecimalsFor — 기준 통화 보유는 정수, 외화 보유는 설정 자릿수).
// 금액(cost·spent·remaining) 곱·합은 money.ts(Decimal)로 계산하고 결과만 number 로 돌려준다.
import Decimal from "decimal.js";
import { Dec, multiply, parseDecimal, sumDecimals } from "@/lib/money";
import { quantityDecimalsFor } from "@/lib/valuation";
import { hasExcludedValuation } from "@/lib/portfolio";
import type { Holding, CostBasis } from "@/types";

/** idealAmount / price 를 보유의 수량 자릿수로 내림. 정수 자릿수는 기존 Math.floor 와 같다. */
function floorQuantity(amount: number, price: number, holding: Holding): number {
  const decimals = quantityDecimalsFor(holding.valuation?.currency_code);
  if (decimals === 0) return Math.floor(amount / price);
  return parseDecimal(amount).dividedBy(parseDecimal(price)).toDecimalPlaces(decimals, Decimal.ROUND_DOWN).toNumber();
}

/** 1주 추가 매수: 비교·차감을 Decimal 로 한다. 살 수 있으면 새 remaining, 아니면 null. */
function tryBuyOne(price: number, remaining: Dec): Dec | null {
  const p = parseDecimal(price);
  return p.lessThanOrEqualTo(remaining) ? remaining.minus(p) : null;
}

export interface BuyPlanItem {
  holding: Holding;
  quantity: number;
  cost: number;
  idealRatio: number;    // 이번 투자에서의 이상적 비중
  currentPct: number;    // 현재 실제 비중
  targetPct: number;     // 목표 비중
  gapPct: number;        // 비중 괴리 (목표 - 현재)
  isPriority: boolean;   // 우선 매수 대상
  minBudget: number;     // 이 비중으로 1주 사려면 필요한 월 투자금액
  cycleMonths: number;   // 몇 개월에 1주인지 (1 = 매달 매수)
  monthsSinceLastBuy: number | null; // 마지막 매수 이후 경과 개월 (기록 없으면 null)
  isCycleDue: boolean;   // 이번 달이 적립 회차인지
  isCycleBuy: boolean;   // 이번 계획에서 적립 회차로 1주 편성됐는지
}

export interface BuyPlanResult {
  items: BuyPlanItem[];
  totalCost: number;
  remaining: number;
  /** fx_missing = 환율 없는 외화 보유가 있어 비중 계산이 틀어지므로 배분하지 않음 */
  withheldReason?: "fx_missing";
}

export interface BuyPlanOptions {
  /** 종목별 마지막 매수일 (YYYY-MM-DD). 적립 주기 도래 판정에 사용 */
  lastPurchaseDates?: Record<string, string>;
  /** 기준일 (기본: 오늘 KST) */
  today?: Date;
}

function kstDateParts(date: Date): { year: number; month: number } {
  const ymd = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
  const [year, month] = ymd.split("-").map(Number);
  return { year, month };
}

/** 마지막 매수일부터 기준일까지 경과한 개월 수 (달력 기준) */
function monthsBetween(from: string, today: Date): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(from);
  if (!m) return null;
  const t = kstDateParts(today);
  const months =
    (t.year - Number(m[1])) * 12 + (t.month - Number(m[2]));
  return Math.max(0, months);
}

export function calculateBuyPlan(
  holdings: Holding[],
  costBases: CostBasis[],
  budget: number,
  options: BuyPlanOptions = {}
): BuyPlanResult {
  const { lastPurchaseDates = {}, today = new Date() } = options;
  if (hasExcludedValuation(holdings)) {
    return { items: [], totalCost: 0, remaining: budget, withheldReason: "fx_missing" };
  }
  if (budget <= 0) {
    return { items: [], totalCost: 0, remaining: budget };
  }

  // 목표 비중이 설정된 종목만 대상
  const targets = holdings.filter((h) => h.target_pct > 0 && h.current_price > 0);
  if (targets.length === 0) {
    return { items: [], totalCost: 0, remaining: budget };
  }

  // 현재 총 평가금액 계산
  const totalCurrentValue = sumDecimals(holdings.map((h) => multiply(h.current_price, h.shares))).toNumber();

  // 현재 비중 계산
  const currentPctMap = new Map<string, number>();
  holdings.forEach((h) => {
    const pct =
      totalCurrentValue > 0
        ? multiply(h.current_price, h.shares).toNumber() / totalCurrentValue * 100
        : 0;
    currentPctMap.set(h.id, pct);
  });

  // 전체 목표비중 합
  const totalTargetPct = targets.reduce((s, h) => s + h.target_pct, 0);

  // 1단계: 이상적 배분으로 기본 수량 계산
  const plan = targets.map((h) => {
    const idealRatio = h.target_pct / totalTargetPct;
    const idealAmount = budget * idealRatio;
    const quantity = floorQuantity(idealAmount, h.current_price, h);
    const cost = multiply(quantity, h.current_price).toNumber();
    const currentPct = currentPctMap.get(h.id) ?? 0;
    const gapPct = h.target_pct - currentPct;
    const minBudget = idealRatio > 0 ? h.current_price / idealRatio : 0;
    const cycleMonths = Math.max(1, Math.ceil(h.current_price / idealAmount));
    const lastBuy = lastPurchaseDates[h.id];
    const monthsSinceLastBuy = lastBuy ? monthsBetween(lastBuy, today) : null;
    // 주기가 2개월 이상이면 매달 1주를 살 수 없으므로 회차로 판정
    const isCycleDue =
      cycleMonths > 1 &&
      quantity === 0 &&
      (monthsSinceLastBuy === null || monthsSinceLastBuy >= cycleMonths);

    return {
      holding: h,
      quantity,
      cost,
      idealRatio,
      currentPct,
      targetPct: h.target_pct,
      gapPct,
      isPriority: gapPct >= 3,
      minBudget,
      cycleMonths,
      monthsSinceLastBuy,
      isCycleDue,
      isCycleBuy: false,
    };
  });

  // 사용한 금액 계산
  const budgetDec = parseDecimal(budget);
  let remaining = budgetDec.minus(sumDecimals(plan.map((p) => p.cost)));
  const buyOne = (item: (typeof plan)[number]): boolean => {
    const next = tryBuyOne(item.holding.current_price, remaining);
    if (next === null) return false;
    remaining = next;
    item.quantity = parseDecimal(item.quantity).plus(1).toNumber();
    item.cost = parseDecimal(item.cost).plus(parseDecimal(item.holding.current_price)).toNumber();
    return true;
  };

  // 1.5단계: 적립 회차가 도래한 종목(1주 가격 > 월 배분)부터 1주씩 우선 배정
  const dueItems = plan
    .filter((p) => p.isCycleDue)
    .sort((a, b) => b.gapPct - a.gapPct);
  for (const item of dueItems) {
    if (buyOne(item)) item.isCycleBuy = true;
  }

  // 2단계: 남은 예산으로 비중 괴리가 큰 종목부터 추가 1주씩 매수
  const sorted = [...plan].sort((a, b) => b.gapPct - a.gapPct);

  let changed = true;
  while (changed && remaining.greaterThan(0)) {
    changed = false;
    for (const item of sorted) {
      // 적립 주기 종목은 회차가 도래한 1주만 산다 (잔여금으로 추가 매수하지 않음)
      if (item.cycleMonths > 1) continue;
      if (buyOne(item)) changed = true;
    }
  }

  // 수량이 0인 종목 제외하지 않고 모두 반환 (UI에서 0주도 표시)
  // 비중 괴리 큰 순서로 정렬
  plan.sort((a, b) => b.gapPct - a.gapPct);

  return {
    items: plan,
    totalCost: budgetDec.minus(remaining).toNumber(),
    remaining: remaining.toNumber(),
  };
}

export interface AnnualPlanItem {
  holding: Holding;
  targetPct: number;
  idealRatio: number;
  annualAmount: number;   // 목표 비중대로 배분된 연간 금액
  price: number;
  quantity: number;       // 연간 주문 수량 (정수)
  cost: number;
  monthsPerShare: number | null; // 몇 개월에 1주인지 (0주면 null)
  minBudget: number;      // 이 비중으로 매달 1주 사려면 필요한 월 예산
}

export interface AnnualPlanResult {
  items: AnnualPlanItem[];
  annualBudget: number;
  totalCost: number;
  leftover: number;
  /** fx_missing = 환율 없는 외화 보유가 있어 배분하지 않음 */
  withheldReason?: "fx_missing";
}

/**
 * 월 투자금액 × 12를 연간 예산으로 보고, 종목별 연간 주문 수량(정수)을 계산한다.
 * 소수점 주문이 불가능하므로 내림 배분 후 남는 금액으로 부족한 종목에 1주씩 추가한다.
 */
export function calculateAnnualPlan(
  holdings: Holding[],
  monthlyBudget: number
): AnnualPlanResult {
  const annualBudget = Math.max(0, monthlyBudget) * 12;
  if (hasExcludedValuation(holdings)) {
    return { items: [], annualBudget, totalCost: 0, leftover: annualBudget, withheldReason: "fx_missing" };
  }
  const targets = holdings.filter((h) => h.target_pct > 0 && h.current_price > 0);
  if (annualBudget <= 0 || targets.length === 0) {
    return { items: [], annualBudget, totalCost: 0, leftover: annualBudget };
  }

  const totalTargetPct = targets.reduce((s, h) => s + Number(h.target_pct), 0);

  const items: AnnualPlanItem[] = targets.map((h) => {
    const idealRatio = Number(h.target_pct) / totalTargetPct;
    const annualAmount = annualBudget * idealRatio;
    const quantity = floorQuantity(annualAmount, h.current_price, h);
    return {
      holding: h,
      targetPct: Number(h.target_pct),
      idealRatio,
      annualAmount,
      price: h.current_price,
      quantity,
      cost: multiply(quantity, h.current_price).toNumber(),
      monthsPerShare: quantity > 0 ? 12 / quantity : null,
      minBudget: idealRatio > 0 ? h.current_price / idealRatio : 0,
    };
  });

  const annualBudgetDec = parseDecimal(annualBudget);
  let leftover = annualBudgetDec.minus(sumDecimals(items.map((i) => i.cost)));

  // 남은 금액으로 배분 대비 부족한 종목부터 1주씩 추가
  let changed = true;
  while (changed && leftover.greaterThan(0)) {
    changed = false;
    const sorted = [...items].sort(
      (a, b) => b.annualAmount - b.cost - (a.annualAmount - a.cost)
    );
    for (const item of sorted) {
      const next = tryBuyOne(item.price, leftover);
      if (next !== null) {
        leftover = next;
        item.quantity = parseDecimal(item.quantity).plus(1).toNumber();
        item.cost = parseDecimal(item.cost).plus(parseDecimal(item.price)).toNumber();
        item.monthsPerShare = 12 / item.quantity;
        changed = true;
      }
    }
  }

  return { items, annualBudget, totalCost: annualBudgetDec.minus(leftover).toNumber(), leftover: leftover.toNumber() };
}
