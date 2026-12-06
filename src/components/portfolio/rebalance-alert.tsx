"use client";
// 리밸런싱 알림 — 테마별 비중 현황 및 개별 종목 조언

import { useConfirmDialog } from "@/components/dashboard/confirm-dialog";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CSSProperties } from "react";
import type { CostBasis, Holding, HoldingWithPnL } from "@/types";
import { formatKRW, formatKRWFull, formatPnlKRW, pnlTextClass, formatTargetGap } from "@/lib/utils";
import { HoldingCard } from "@/components/portfolio/holding-card";
import { CATEGORIES } from "@/lib/constants";
import { inferHoldingClassification } from "@/lib/holding-classification";
import { DialogFrame } from "@/components/dashboard/confirm-dialog";
import { StatusLine } from "@/components/dashboard/status-line";
import { EmojiLine, EmojiList, InfoTip } from "@/components/ui/info-tip";
import Link from "next/link";
import { isForeignValuation, useMoney } from "@/components/portfolio/money";
import { formatUnitPrice } from "@/lib/currency-format";
import { ForeignHoldingForm } from "@/components/portfolio/foreign-holding-form";
import { formatIntegerInput, integerFieldError, IntegerFieldError, parseIntegerInput } from "@/components/portfolio/integer-input";

interface CategoryBalance {
  name: string;
  target: number;
  current: number;
}

export type NewHoldingPayload = {
  code: string;
  name: string;
  category: (typeof CATEGORIES)[number];
  sub_category: string;
  current_price: number;
  target_pct: number;
  shares: number;
  avg_price: number;
};

// GET /api/market/search-stocks 의 한 줄 — 국내 ETF와 개별 주식. 가격을 조회하지 못하면 price 가 null 이다.
type AddHoldingSearchItem = {
  code: string;
  name: string;
  price: number | null;
  category: string;
  /** unknown: 서버가 ETF 목록을 믿을 수 없어 구분하지 못했다 — 이름 키워드로만 분류한다 */
  kind: "etf" | "stock" | "unknown";
  market: string;
  /** 해외 종목만(외화 입력이 열렸을 때): 등록 API 에 보낼 조회 코드 */
  quoteCode?: string;
  nationCode?: string;
};

function toSearchItems(data: unknown): AddHoldingSearchItem[] {
  const rows = (data as { items?: unknown } | null)?.items;
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row: Record<string, unknown>) => {
      const price = Number(row?.price);
      return {
        code: String(row?.code ?? ""),
        name: String(row?.name ?? ""),
        price: row?.price != null && Number.isFinite(price) && price > 0 ? price : null,
        category: String(row?.category ?? ""),
        kind: row?.kind === "etf" || row?.kind === "stock" ? (row.kind as "etf" | "stock") : ("unknown" as const),
        market: String(row?.market ?? ""),
        ...(typeof row?.quoteCode === "string" ? { quoteCode: row.quoteCode, nationCode: String(row?.nationCode ?? "") } : {}),
      };
    })
    .filter((row) => row.code && row.name);
}

function formatSearchPrice(price: number | null): string {
  return price === null ? "현재가 없음" : formatKRWFull(price);
}

type HoldingDetailsPatch = {
  code?: string;
  name?: string;
  shares?: number;
  avg_price?: number;
  category?: string;
  sub_category?: string;
};

interface Props {
  holdings: HoldingWithPnL[];
  categoryData: CategoryBalance[];
  onTargetPctChange?: (holdingId: string, targetPct: number) => Promise<void>;
  onCategoryTargetPctChange?: (category: string, targetPct: number) => Promise<void>;
  onTradeComplete?: (result: { holding: Holding; costBasis: CostBasis | null; foreign?: unknown }) => void;
  onAddHolding?: (payload: NewHoldingPayload) => Promise<void>;
  onDeleteHolding?: (holdingId: string) => Promise<void>;
  onHoldingDetailsChange?: (holdingId: string, patch: HoldingDetailsPatch) => Promise<void>;
  /** 해외 종목을 추가한 뒤(폼이 저장까지 한다) */
  onForeignHoldingAdded?: (name: string) => void;
  savingTargetPctId?: string | null;
  savingCategoryTarget?: string | null;
  /** 섹션 제목(h2) */
  title?: string;
  /** true 면 머리의 '펼치기/접기'로 본문을 접을 수 있다(홈에서 사용) */
  collapsible?: boolean;
  defaultCollapsed?: boolean;
}

const CATEGORY_THRESHOLD = 3;
const HOLDING_THRESHOLD = 5;
const HIDDEN_HOLDING_IDS_STORAGE_KEY = "pension-manager:hidden-holding-ids";

type CategorySort = "diff" | "target-desc" | "target-asc" | "current-desc" | "current-asc" | "name-asc" | "name-desc";
type HoldingSort = "return-desc" | "code-asc" | "name-asc" | "name-desc" | "shares-desc" | "shares-asc";
type HoldingViewMode = "wide" | "grid" | "chart";
type CandlePeriod = "day" | "week" | "month" | "year";

export interface CandlePoint {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const CATEGORY_SORT_OPTIONS: { value: CategorySort; label: string }[] = [
  { value: "diff", label: "목표와 차이 큰 순" },
  { value: "target-desc", label: "목표 비중 높은 순" },
  { value: "target-asc", label: "목표 비중 낮은 순" },
  { value: "current-desc", label: "현재 비중 높은 순" },
  { value: "current-asc", label: "현재 비중 낮은 순" },
  { value: "name-asc", label: "테마명 가나다순" },
  { value: "name-desc", label: "테마명 역순" },
];

const HOLDING_SORT_OPTIONS: { value: HoldingSort; label: string }[] = [
  { value: "return-desc", label: "수익률 높은 순" },
  { value: "code-asc", label: "종목코드 순" },
  { value: "name-asc", label: "종목명 가나다순" },
  { value: "name-desc", label: "종목명 역순" },
  { value: "shares-desc", label: "보유수량 많은 순" },
  { value: "shares-asc", label: "보유수량 적은 순" },
];

const HOLDING_VIEW_OPTIONS: { value: HoldingViewMode; label: string }[] = [
  { value: "wide", label: "상세와 차트" },
  { value: "grid", label: "상세" },
  { value: "chart", label: "간단" },
];

const CANDLE_PERIOD_OPTIONS: { value: CandlePeriod; label: string }[] = [
  { value: "day", label: "일봉" },
  { value: "week", label: "주봉" },
  { value: "month", label: "월봉" },
  { value: "year", label: "년봉" },
];

function normalizeSortText(value: string): string {
  return value.replace(/\s/g, "").toLocaleUpperCase("ko-KR");
}

function inferHoldingCode(name: string): string {
  const normalized = name.replace(/\s/g, "");
  if (
    normalized.includes("TIGER미국S&P500") ||
    normalized.includes("TIGER미국SP500") ||
    normalized.includes("TIGER미국에스앤피500")
  ) {
    return "360750";
  }
  return "";
}

function holdingCodeForSort(holding: HoldingWithPnL): string {
  return holding.code || inferHoldingCode(holding.name) || holding.name;
}

function readStoredHiddenHoldingIds(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const stored = window.localStorage.getItem(HIDDEN_HOLDING_IDS_STORAGE_KEY);
    if (!stored) return [];
    const parsed = JSON.parse(stored) as unknown;
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function compareHoldingBySort(a: HoldingWithPnL, b: HoldingWithPnL, sort: HoldingSort): number {
  if (sort === "code-asc") {
    return normalizeSortText(holdingCodeForSort(a)).localeCompare(
      normalizeSortText(holdingCodeForSort(b)),
      "ko-KR",
      { numeric: true }
    );
  }
  if (sort === "name-asc") {
    return normalizeSortText(a.name).localeCompare(normalizeSortText(b.name), "ko-KR", {
      numeric: true,
    });
  }
  if (sort === "name-desc") {
    return normalizeSortText(b.name).localeCompare(normalizeSortText(a.name), "ko-KR", {
      numeric: true,
    });
  }
  if (sort === "shares-desc") {
    const shareDiff = b.shares - a.shares;
    if (shareDiff !== 0) return shareDiff;
    return normalizeSortText(a.name).localeCompare(normalizeSortText(b.name), "ko-KR", {
      numeric: true,
    });
  }
  if (sort === "shares-asc") {
    const shareDiff = a.shares - b.shares;
    if (shareDiff !== 0) return shareDiff;
    return normalizeSortText(a.name).localeCompare(normalizeSortText(b.name), "ko-KR", {
      numeric: true,
    });
  }
  const returnDiff = b.profit_loss_pct - a.profit_loss_pct;
  if (returnDiff !== 0) return returnDiff;
  return normalizeSortText(a.name).localeCompare(normalizeSortText(b.name), "ko-KR", {
    numeric: true,
  });
}

export function RebalanceAlert({
  holdings,
  categoryData,
  onTargetPctChange,
  onCategoryTargetPctChange,
  onTradeComplete,
  onAddHolding,
  onDeleteHolding,
  onHoldingDetailsChange,
  onForeignHoldingAdded,
  savingTargetPctId,
  savingCategoryTarget,
  title = "테마별 비중 현황",
  collapsible = false,
  defaultCollapsed = false,
}: Props) {
  const [showAdvice, setShowAdvice] = useState(false);
  const [showAddHolding, setShowAddHolding] = useState(false);
  const [groupMode, setGroupMode] = useState<"theme" | "all">("theme");
  const [isCollapsed, setIsCollapsed] = useState(collapsible && defaultCollapsed);

  // 다른 화면의 '종목 추가'(/dashboard#holdings)로 들어오면 접힌 섹션을 펼친다
  useEffect(() => {
    if (!collapsible) return;
    const openIfTargeted = () => {
      if (window.location.hash === "#holdings") setIsCollapsed(false);
    };
    const id = globalThis.setTimeout(openIfTargeted, 0);
    window.addEventListener("hashchange", openIfTargeted);
    return () => {
      globalThis.clearTimeout(id);
      window.removeEventListener("hashchange", openIfTargeted);
    };
  }, [collapsible]);
  const [expandedHiddenCategory, setExpandedHiddenCategory] = useState<string | null>(null);
  const [expandedCategory, setExpandedCategory] = useState<string | null>(null);
  const [manualHiddenHoldingIds, setManualHiddenHoldingIds] = useState<string[]>(readStoredHiddenHoldingIds);
  const [showHiddenHoldings, setShowHiddenHoldings] = useState(false);
  const [categorySort, setCategorySort] = useState<CategorySort>("diff");
  const [holdingSort, setHoldingSort] = useState<HoldingSort>("return-desc");
  const [holdingSearch, setHoldingSearch] = useState("");
  const [holdingViewMode, setHoldingViewMode] = useState<HoldingViewMode>("wide");
  const totalValue = holdings.reduce((sum, h) => sum + h.current_value, 0);

  // 방금 추가한 종목 — 숨김 규칙(보유 0주 또는 목표 0%면 테마의 '숨김 종목'으로)은 그대로 두고,
  // 추가 직후 어디에 있는지 알려 주고 바로 가기를 준다. 국내는 종목코드, 해외는 서버가 돌려준 보유 id 로 찾는다.
  const [justAdded, setJustAdded] = useState<{ id?: string; code?: string; name: string } | null>(null);
  const scrollTargetRef = useRef<{ id: string; category: string } | null>(null);
  const [scrollRequest, setScrollRequest] = useState(0);
  const addHoldingWithNotice = onAddHolding
    ? async (payload: NewHoldingPayload) => {
        await onAddHolding(payload);
        setJustAdded({ code: payload.code, name: payload.name });
      }
    : undefined;
  const foreignAddedWithNotice = (name: string, added?: { id?: string; code?: string }) => {
    setJustAdded({ id: added?.id, code: added?.id ? undefined : added?.code, name });
    onForeignHoldingAdded?.(name);
  };
  const justAddedHolding = justAdded
    ? holdings.find((h) => (justAdded.id ? h.id === justAdded.id : Boolean(justAdded.code) && h.code === justAdded.code)) ?? null
    : null;

  useEffect(() => {
    try {
      window.localStorage.setItem(HIDDEN_HOLDING_IDS_STORAGE_KEY, JSON.stringify(manualHiddenHoldingIds));
    } catch {
      // localStorage 저장 실패는 UI 표시만 유지합니다.
    }
  }, [manualHiddenHoldingIds]);

  const manualHiddenHoldingIdSet = useMemo(
    () => new Set(manualHiddenHoldingIds),
    [manualHiddenHoldingIds]
  );

  const justAddedHidden = justAddedHolding ? isRuleHiddenHolding(justAddedHolding, manualHiddenHoldingIdSet) : false;

  function goToJustAdded() {
    if (!justAddedHolding) return;
    setIsCollapsed(false);
    setGroupMode("theme");
    setExpandedCategory(justAddedHolding.category);
    if (justAddedHidden) setExpandedHiddenCategory(justAddedHolding.category);
    scrollTargetRef.current = { id: justAddedHolding.id, category: justAddedHolding.category };
    setScrollRequest((n) => n + 1);
    setJustAdded(null);
  }

  // 바로 가기: 펼친 뒤 그려진 그 종목(숨김 목록이면 그 카드, 아니면 테마 줄)으로 스크롤한다
  useEffect(() => {
    const scrollTarget = scrollTargetRef.current;
    if (!scrollTarget) return;
    scrollTargetRef.current = null;
    const target =
      Array.from(document.querySelectorAll<HTMLElement>("[data-holding-id]")).find((el) => el.dataset.holdingId === scrollTarget.id) ??
      Array.from(document.querySelectorAll<HTMLElement>("[data-category]")).find((el) => el.dataset.category === scrollTarget.category);
    target?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [scrollRequest]);

  function setHoldingManuallyHidden(holdingId: string, hidden: boolean) {
    setManualHiddenHoldingIds((prev) => {
      if (hidden) {
        return prev.includes(holdingId) ? prev : [...prev, holdingId];
      }
      return prev.filter((id) => id !== holdingId);
    });
  }

  const categoryRows = useMemo(() => {
    const holdingCategoryNames = new Set(holdings.map((h) => h.category));
    return categoryData
      .filter((c) => c.target > 0 || c.current > 0 || holdingCategoryNames.has(c.name))
      .map((c) => ({ ...c, diff: +(c.current - c.target).toFixed(1) }))
      .sort((a, b) => {
        if (categorySort === "target-desc") return b.target - a.target;
        if (categorySort === "target-asc") return a.target - b.target;
        if (categorySort === "current-desc") return b.current - a.current;
        if (categorySort === "current-asc") return a.current - b.current;
        if (categorySort === "name-asc") return normalizeSortText(a.name).localeCompare(normalizeSortText(b.name), "ko-KR", { numeric: true });
        if (categorySort === "name-desc") return normalizeSortText(b.name).localeCompare(normalizeSortText(a.name), "ko-KR", { numeric: true });
        return Math.abs(b.diff) - Math.abs(a.diff);
      });
  }, [categoryData, categorySort, holdings]);

  const targetTotalPct = categoryRows.reduce((sum, c) => sum + c.target, 0);
  const currentTotalPct = categoryRows.reduce((sum, c) => sum + c.current, 0);
  const totalDiffPct = +(currentTotalPct - targetTotalPct).toFixed(1);

  const categoryAlerts = categoryRows.filter(
    (c) => c.target > 0 && Math.abs(c.diff) >= CATEGORY_THRESHOLD
  );

  const holdingAlerts = holdings
    .filter((h) => !manualHiddenHoldingIdSet.has(h.id) && h.target_pct > 0 && Math.abs(h.actual_pct - h.target_pct) >= HOLDING_THRESHOLD)
    .map((h) => ({ ...h, diff: +(h.actual_pct - h.target_pct).toFixed(1) }))
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));

  const normalizedHoldingSearch = normalizeSortText(holdingSearch.trim());
  const searchedHoldings = normalizedHoldingSearch
    ? holdings
        .filter((h) => !manualHiddenHoldingIdSet.has(h.id))
        .filter((h) => {
          const haystack = normalizeSortText(
            [h.code, inferHoldingCode(h.name), h.name, h.category, h.sub_category]
              .filter(Boolean)
              .join(" ")
          );
          return haystack.includes(normalizedHoldingSearch);
        })
        .sort((a, b) => compareHoldingBySort(a, b, holdingSort))
    : [];
  const holdingsOnlyRows = useMemo(
    () => [...holdings]
      .filter((h) => !manualHiddenHoldingIdSet.has(h.id))
      .sort((a, b) => compareHoldingBySort(a, b, holdingSort)),
    [holdings, holdingSort, manualHiddenHoldingIdSet]
  );
  const manualHiddenHoldings = useMemo(
    () => holdings
      .filter((h) => manualHiddenHoldingIdSet.has(h.id))
      .sort((a, b) => compareHoldingBySort(a, b, holdingSort)),
    [holdings, holdingSort, manualHiddenHoldingIdSet]
  );

  const hasAdvice = categoryAlerts.length > 0 || holdingAlerts.length > 0;
  const overCategories = categoryAlerts.filter((c) => c.diff > 0);
  const underCategories = categoryAlerts.filter((c) => c.diff < 0);
  const topOver = overCategories[0];
  const topUnder = underCategories[0];
  const totalDrift = categoryAlerts.reduce((sum, c) => sum + Math.abs(c.diff), 0);

  function renderHoldingVisibilityControl(holding: HoldingWithPnL, isHidden = false) {
    return (
      <label className="flex min-h-11 items-center justify-between gap-3 border border-hairline bg-surface px-3 py-2 text-xs font-semibold text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">
        <span>{isHidden ? "숨김 목록에 있음" : "목록에서 숨기기"}</span>
        <span className="inline-flex items-center gap-2">
          <input
            type="checkbox"
            checked={manualHiddenHoldingIdSet.has(holding.id)}
            onChange={(e) => setHoldingManuallyHidden(holding.id, e.target.checked)}
            className="h-5 w-5 accent-brand"
          />
          <span>{isHidden ? "숨김" : "숨김"}</span>
        </span>
      </label>
    );
  }

  function renderHoldingCollection(items: HoldingWithPnL[], emptyText: string, keyPrefix = "holding") {
    if (items.length === 0) {
      return (
        <p className="border border-zinc-200 bg-white p-3 text-xs font-semibold text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
          {emptyText}
        </p>
      );
    }

    if (holdingViewMode === "chart") {
      return (
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
          {items.map((holding) => (
            <div key={`${keyPrefix}-chart-${holding.id}`} className="space-y-1.5">
              {renderHoldingVisibilityControl(holding)}
              <HoldingMiniChart holding={holding} />
            </div>
          ))}
        </div>
      );
    }

    return (
      <div className={holdingViewMode === "grid" ? "grid grid-cols-1 gap-2 xl:grid-cols-2" : "space-y-2"}>
        {items.map((holding) => {
          const card = (
            <div key={`${keyPrefix}-${holding.id}`} className="space-y-1.5">
              {renderHoldingVisibilityControl(holding)}
              <HoldingCard
                holding={holding}
                portfolioTotalValue={totalValue}
                onTargetPctChange={onTargetPctChange}
                onTradeComplete={onTradeComplete}
                onHoldingDetailsChange={onHoldingDetailsChange}
                isSavingTargetPct={savingTargetPctId === holding.id}
              />
            </div>
          );

          if (holdingViewMode === "wide") {
            return (
              <HoldingWideChartCard key={`${keyPrefix}-${holding.id}`} holding={holding}>
                {card}
              </HoldingWideChartCard>
            );
          }

          return card;
        })}
      </div>
    );
  }

  if (categoryRows.length === 0) {
    return (
      <section id="holdings" aria-label="종목 추가" className="scroll-mt-24 border border-hairline bg-surface p-5 shadow-card dark:border-zinc-800">
        <div className="mb-4 border-b border-zinc-100 pb-4 dark:border-zinc-800">
          <h2 className="text-base font-bold tracking-tight text-ink">첫 종목 추가</h2>
          <EmojiList className="mt-2">
            <EmojiLine emoji="🔍">아직 이 계좌에 종목이 없습니다. 검색해서 추가하세요.</EmojiLine>
            <EmojiLine emoji="⚖️">추가하면 자산군별 비중과 목표와의 차이를 바로 계산합니다.</EmojiLine>
          </EmojiList>
        </div>
        {onAddHolding ? (
          <AddHoldingForm onAddHolding={addHoldingWithNotice ?? onAddHolding} onForeignAdded={foreignAddedWithNotice} />
        ) : (
          <p className="border border-zinc-200 bg-zinc-50 p-3 text-xs font-semibold text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
            종목 추가 권한이 없습니다.
          </p>
        )}
      </section>
    );
  }

  // 목표 비중이 하나도 없으면(설정 합계 0%) 테마 비교 자체가 없다 — "3%p 이내"라고 말하지 않는다
  const headerSummary = categoryAlerts.length > 0
    ? `목표와 3%p 이상 차이 나는 테마 ${categoryAlerts.length}개`
    : targetTotalPct <= 0
      ? "목표 비중이 아직 설정되지 않았습니다"
      : "모든 테마가 목표 비중 3%p 이내";

  return (
    <section id="holdings" aria-labelledby="holdings-weights-title" className="scroll-mt-24 space-y-4 border border-hairline bg-surface p-5 shadow-card dark:border-zinc-800">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <h2 id="holdings-weights-title" className="text-base font-bold tracking-tight text-ink">
            {title}
            <InfoTip label="목표 비중 설명" align="start">
              종목 목표 비중을 더한 값이 테마 목표 비중입니다. 테마 비중을 바꾸면 그 테마 종목들이 같은 비율로 함께 조정됩니다.
            </InfoTip>
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-mute">
            종목 {holdings.length}개 · {headerSummary}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!isCollapsed && (
            <>
              <button
                type="button"
                onClick={() => setShowAddHolding((value) => !value)}
                disabled={!onAddHolding}
                aria-haspopup="dialog"
                className={`inline-flex min-h-10 items-center justify-center gap-1.5 border px-3 py-2 text-sm font-semibold transition-colors border-brand bg-surface text-brand hover:bg-indigo-50 disabled:opacity-50 dark:text-indigo-300 dark:hover:bg-indigo-500/10`}
              >
                + 신규 추가
              </button>
              <button
                type="button"
                onClick={() => setShowHiddenHoldings((value) => !value)}
                aria-pressed={showHiddenHoldings}
                className={`inline-flex min-h-10 items-center justify-center gap-1.5 border px-3 py-2 text-sm font-semibold transition-colors ${
                  showHiddenHoldings
                    ? "border-brand bg-brand text-white"
                    : "border-hairline bg-surface text-ink hover:bg-canvas-soft dark:border-zinc-700"
                }`}
              >
                숨긴 종목 {manualHiddenHoldings.length}
              </button>
              <button
                type="button"
                onClick={() => setShowAdvice((value) => !value)}
                aria-pressed={showAdvice}
                className={`inline-flex min-h-10 items-center justify-center gap-1.5 border px-3 py-2 text-sm font-semibold transition-colors ${
                  showAdvice
                    ? "border-brand bg-brand text-white"
                    : hasAdvice
                    ? "border-caution/30 bg-caution-soft text-caution"
                    : "border-hairline bg-surface text-ink hover:bg-canvas-soft dark:border-zinc-700"
                }`}
              >
                진단
                {hasAdvice && (
                  <span className="tabular-nums">· {categoryAlerts.length + holdingAlerts.length}</span>
                )}
              </button>
            </>
          )}
          {collapsible && (
            <button
              type="button"
              onClick={() => setIsCollapsed((value) => !value)}
              aria-expanded={!isCollapsed}
              aria-controls="holdings-weights-body"
              className={`inline-flex min-h-10 items-center justify-center gap-1.5 border px-3 py-2 text-sm font-semibold transition-colors border-hairline bg-surface text-ink hover:bg-canvas-soft dark:border-zinc-700`}
            >
              {isCollapsed ? "펼치기" : "접기"}
            </button>
          )}
        </div>
      </div>

      {justAddedHolding && (
        <JustAddedNotice
          holding={justAddedHolding}
          name={justAdded?.name ?? justAddedHolding.name}
          hidden={justAddedHidden}
          manuallyHidden={manualHiddenHoldingIdSet.has(justAddedHolding.id)}
          onGo={goToJustAdded}
          onDismiss={() => setJustAdded(null)}
        />
      )}

      {!isCollapsed && (
      <div id="holdings-weights-body" className="space-y-4">
      {showAddHolding && onAddHolding && (
        <DialogFrame
          labelledBy="add-holding-dialog-title"
          onDismiss={() => setShowAddHolding(false)}
          className="max-h-[92vh] overflow-y-auto border-hairline p-4 sm:max-w-2xl dark:border-zinc-800"
        >
            <div className="mb-3 flex items-start justify-between gap-3 border-b border-zinc-100 pb-3 dark:border-zinc-800">
              <div>
                <h2 id="add-holding-dialog-title" className="text-base font-bold tracking-tight text-ink">신규 종목 추가</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowAddHolding(false)}
                className="min-h-11 border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs font-semibold text-zinc-500 transition-colors hover:border-zinc-300 hover:bg-white hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-zinc-600 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
              >
                닫기
              </button>
            </div>
            <AddHoldingForm onAddHolding={addHoldingWithNotice ?? onAddHolding} onForeignAdded={foreignAddedWithNotice} onClose={() => setShowAddHolding(false)} />
        </DialogFrame>
      )}

      {showHiddenHoldings && (
        <section aria-label="숨긴 종목" className="space-y-3 border-y border-hairline py-3 dark:border-zinc-800">
          <div className="flex flex-col gap-2 border-b border-zinc-100 pb-3 dark:border-zinc-800 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-semibold text-ink">
                숨긴 종목 <span className="tabular-nums">{manualHiddenHoldings.length}개</span>
                <InfoTip label="숨긴 종목 설명" align="start">체크로 숨긴 종목입니다. 체크를 해제하면 원래 목록에 다시 표시됩니다.</InfoTip>
              </p>
            </div>
            {manualHiddenHoldings.length > 0 && (
              <button
                type="button"
                onClick={() => setManualHiddenHoldingIds([])}
                className="self-start border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs font-semibold text-zinc-500 transition-colors hover:border-zinc-300 hover:bg-white hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-zinc-600 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
              >
                전체 숨김 해제
              </button>
            )}
          </div>
          {manualHiddenHoldings.length === 0 ? (
            <p className="border border-zinc-200 bg-zinc-50 p-3 text-xs font-semibold text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
              체크해서 숨긴 종목이 없습니다.
            </p>
          ) : (
            <div className="space-y-2">
              {manualHiddenHoldings.map((holding) => (
                <div key={`manual-hidden-${holding.id}`} className="space-y-1.5">
                  {renderHoldingVisibilityControl(holding, true)}
                  <HoldingCard
                    holding={holding}
                    portfolioTotalValue={totalValue}
                    onTargetPctChange={onTargetPctChange}
                    onTradeComplete={onTradeComplete}
                    onHoldingDetailsChange={onHoldingDetailsChange}
                    isSavingTargetPct={savingTargetPctId === holding.id}
                  />
                </div>
              ))}
            </div>
          )}
        </section>
      )}


      <div className="flex flex-col gap-3 border-y border-hairline py-3 dark:border-zinc-800 lg:flex-row lg:items-end">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs font-medium text-zinc-500 dark:text-zinc-400">
          보유종목 검색
          <span className="flex h-10 items-center gap-2 border border-hairline bg-surface px-3 focus-within:border-brand focus-within:ring-1 focus-within:ring-brand dark:border-zinc-700">
            <svg aria-hidden="true" className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-4.35-4.35M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15Z" />
            </svg>
            <input
              type="search"
              value={holdingSearch}
              onChange={(e) => setHoldingSearch(e.target.value)}
              placeholder="예: 나스닥, TIGER, 360750, 배당"
              className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-zinc-500"
            />
          </span>
        </label>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:flex">
          <label className="flex flex-col gap-1 text-xs font-medium text-zinc-500 dark:text-zinc-400">
            묶음
            <select value={groupMode} onChange={(e) => setGroupMode(e.target.value as "theme" | "all")} className="h-10 min-w-0 border border-hairline bg-surface px-2 text-sm font-medium text-ink focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand dark:border-zinc-700">
              <option value="theme">테마별</option>
              <option value="all">전체 종목</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-zinc-500 dark:text-zinc-400">
            카드 보기
            <select value={holdingViewMode} onChange={(e) => setHoldingViewMode(e.target.value as HoldingViewMode)} className="h-10 min-w-0 border border-hairline bg-surface px-2 text-sm font-medium text-ink focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand dark:border-zinc-700">
              {HOLDING_VIEW_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-zinc-500 dark:text-zinc-400">
            종목 정렬
            <select value={holdingSort} onChange={(e) => setHoldingSort(e.target.value as HoldingSort)} className="h-10 min-w-0 border border-hairline bg-surface px-2 text-sm font-medium text-ink focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand dark:border-zinc-700">
              {HOLDING_SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          {groupMode === "theme" && (
            <label className="flex flex-col gap-1 text-xs font-medium text-zinc-500 dark:text-zinc-400">
              테마 정렬
              <select value={categorySort} onChange={(e) => setCategorySort(e.target.value as CategorySort)} className="h-10 min-w-0 border border-hairline bg-surface px-2 text-sm font-medium text-ink focus:border-brand focus:outline-none focus:ring-1 focus:ring-brand dark:border-zinc-700">
                {CATEGORY_SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>

      {normalizedHoldingSearch && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-ink">
              검색 결과 {searchedHoldings.length}개{searchedHoldings.length > 0 ? " · 숨김 종목 포함" : ""}
            </span>
            <button
              type="button"
              onClick={() => setHoldingSearch("")}
              className="min-h-10 px-2 text-xs font-semibold text-brand hover:underline dark:text-indigo-300"
            >
              검색 초기화
            </button>
          </div>
          {renderHoldingCollection(searchedHoldings, "일치하는 보유종목이 없습니다.", "search")}
        </div>
      )}

      <dl className="grid grid-cols-3 divide-x divide-hairline text-xs dark:divide-zinc-800">
        <div className="pr-3">
          <dt className="font-medium text-ink-mute">현재 총 합계 비율</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums text-ink">{currentTotalPct.toFixed(1)}%</dd>
        </div>
        <div className="px-3">
          <dt className="font-medium text-ink-mute">설정 합계</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums text-ink">{targetTotalPct.toFixed(1)}%</dd>
        </div>
        <div className="pl-3">
          <dt className="font-medium text-ink-mute">합계 차이</dt>
          <dd className={`mt-1 text-lg font-semibold tabular-nums ${
            Math.abs(totalDiffPct) >= 0.1 && totalDiffPct > 0 ? "text-caution" : "text-ink"
          }`}>
            {formatTargetGap(totalDiffPct)}
          </dd>
        </div>
      </dl>

      {groupMode === "all" && (
        <section aria-label="전체 종목" className="space-y-3">
          <p className="text-xs text-ink-mute">
            <span className="font-semibold text-ink">전체 종목</span> · 테마 묶음 없이 전체 보유종목 {holdingsOnlyRows.length}개
          </p>
          {renderHoldingCollection(holdingsOnlyRows, "표시할 보유종목이 없습니다.", "all-holdings")}
        </section>
      )}

      {groupMode === "theme" ? (
        <div>
        {categoryRows.map((c) => {
          const isOver = c.diff > 0;
          const isAlert = c.target > 0 && Math.abs(c.diff) >= CATEGORY_THRESHOLD;
          const allCategoryHoldings = holdings.filter((h) => h.category === c.name);
          const categoryHoldings = allCategoryHoldings
            .filter((h) => !isRuleHiddenHolding(h, manualHiddenHoldingIdSet))
            .sort((a, b) => compareHoldingBySort(a, b, holdingSort));
          const hiddenCategoryHoldings = allCategoryHoldings
            .filter((h) => isRuleHiddenHolding(h, manualHiddenHoldingIdSet))
            .sort((a, b) => compareHoldingBySort(a, b, holdingSort));
          const isExpanded = expandedCategory === c.name;
          const isHiddenExpanded = expandedHiddenCategory === c.name;

          return (
            <div
              key={c.name}
              data-category={c.name}
              className="cursor-pointer border-t border-hairline py-3 transition-colors first:border-t-0 hover:bg-canvas-soft dark:border-zinc-800"
              onClick={() => {
                setExpandedCategory(isExpanded ? null : c.name);
                if (isExpanded) setExpandedHiddenCategory(null);
              }}
            >
              <div className="mb-2 flex flex-col gap-3 sm:flex-row sm:items-center">
                <span className="w-14 shrink-0 text-sm font-semibold text-zinc-700 dark:text-zinc-300">{c.name}</span>
                <div className="flex-1 flex flex-wrap items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                  <CategoryTargetEditor
                    key={`${c.name}-${c.target}`}
                    category={c.name}
                    target={c.target}
                    onCategoryTargetPctChange={onCategoryTargetPctChange}
                    isSaving={savingCategoryTarget === c.name}
                  />
                  <span className="text-zinc-500 dark:text-zinc-400">·</span>
                  <span>현재 보유 <b className="text-zinc-700 dark:text-zinc-300 tabular-nums">{c.current.toFixed(1)}%</b></span>
                </div>
                <span
                  className={`text-xs font-semibold tabular-nums ${
                    !isAlert
                      ? "text-zinc-500 dark:text-zinc-400"
                      : isOver
                      ? "text-caution"
                      : "text-ink"
                  }`}
                >
                  {formatTargetGap(c.diff)}
                </span>
              </div>
              <div className="grid gap-1.5">
                <div className="h-2 bg-zinc-200 dark:bg-zinc-800">
                  <div className="bar-w h-full bg-zinc-400 dark:bg-zinc-500" style={{"--bar-w": `${Math.max(0, Math.min(100, c.target))}%` } as CSSProperties} />
                </div>
                <div className="h-2 bg-indigo-100 dark:bg-indigo-950">
                  <div
                    className={`bar-w h-full ${isAlert && isOver ? "bg-caution" : isAlert ? "bg-zinc-500" : "bg-indigo-500 dark:bg-indigo-400"}`}
                    style={{ "--bar-w": `${Math.max(0, Math.min(100, c.current))}%` } as CSSProperties}
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setExpandedCategory(isExpanded ? null : c.name);
                  if (isExpanded) setExpandedHiddenCategory(null);
                }}
                className="mt-3 text-xs font-bold text-indigo-600 transition-colors hover:text-indigo-800 dark:text-indigo-300 dark:hover:text-indigo-200"
              >
                {isExpanded
                  ? "종목 비중 닫기"
                  : `${categoryHoldings.length}개 표시${hiddenCategoryHoldings.length > 0 ? ` · 숨김 ${hiddenCategoryHoldings.length}개` : ""}`}
              </button>

              {isExpanded && (
                <div
                  className="mt-3 space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800"
                  onClick={(e) => e.stopPropagation()}
                >
                  <p className="text-xs font-semibold text-ink-mute">{c.name} 테마 보유종목 · 목표 비중 수정, 매수·매도 기록</p>
                  {renderHoldingCollection(
                    categoryHoldings,
                    "표시 중인 종목이 없습니다. 아래 숨김 종목에서 목표 비중을 올리거나 매수 기록을 하면 표시됩니다.",
                    c.name
                  )}

                  {hiddenCategoryHoldings.length > 0 && (
                    <div className="border-t border-zinc-200 pt-3 dark:border-zinc-800">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedHiddenCategory(isHiddenExpanded ? null : c.name)
                        }
                        className="text-xs font-semibold text-zinc-600 transition-colors hover:text-indigo-600 dark:text-zinc-300 dark:hover:text-indigo-300"
                      >
                        {isHiddenExpanded ? "숨김 종목 닫기" : `숨김 종목 ${hiddenCategoryHoldings.length}개 관리`}
                      </button>
                      {isHiddenExpanded && (
                        <div className="mt-3 space-y-2">
                          <p className="text-xs text-ink-mute">
                            보유 0주 또는 목표 0%인 종목
                            <InfoTip label="숨김 종목 설명" align="start">
                              목표 비중을 올리거나 매수 기록을 하면 일반 목록에 표시됩니다. 보유 0주인 종목은 목록에서 삭제할 수 있습니다.
                            </InfoTip>
                          </p>
                          {hiddenCategoryHoldings.map((h) => (
                            <HiddenHoldingManager
                              key={h.id}
                              holding={h}
                              isManuallyHidden={manualHiddenHoldingIdSet.has(h.id)}
                              onManualHiddenChange={setHoldingManuallyHidden}
                              portfolioTotalValue={totalValue}
                              onTargetPctChange={onTargetPctChange}
                              onTradeComplete={onTradeComplete}
                              onDeleteHolding={onDeleteHolding}
                              onHoldingDetailsChange={onHoldingDetailsChange}
                              isSavingTargetPct={savingTargetPctId === h.id}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        </div>
      ) : null}

      {showAdvice && (
        <div className="border-t border-zinc-100 dark:border-zinc-800 pt-4 space-y-3">
          {hasAdvice ? (
            <div className="border border-caution/30 bg-caution-soft p-4">
              <p className="text-sm font-bold text-caution">
                목표 비중 대비 차이 계산 결과
                <InfoTip label="계산 결과 설명" align="start">
                  설정한 목표 비중과 현재 보유 비중의 차이를 계산한 참고용 값입니다. 호박색 글자는 목표보다 많은 비중(초과), 총 이탈폭은 테마별 차이의 합입니다.
                </InfoTip>
              </p>
              <ul className="mt-2 space-y-1 text-sm leading-6 text-ink">
                {topOver && (
                  <li>
                    <b>{topOver.name}</b>{" "}
                    <span className="tabular-nums">설정 {topOver.target.toFixed(1)}% → 현재 {topOver.current.toFixed(1)}%</span> ·{" "}
                    <b className="text-caution tabular-nums">{topOver.diff.toFixed(1)}%p 초과</b>
                    <span className="tabular-nums text-ink-mute"> · 약 {formatKRW(totalValue * (topOver.diff / 100))}</span>
                  </li>
                )}
                {topUnder && (
                  <li>
                    <b>{topUnder.name}</b>{" "}
                    <span className="tabular-nums">설정 {topUnder.target.toFixed(1)}% → 현재 {topUnder.current.toFixed(1)}%</span> ·{" "}
                    <b className="tabular-nums">{Math.abs(topUnder.diff).toFixed(1)}%p 부족</b>
                    {!topOver && (
                      <>
                        {" · "}
                        <Link href="/dashboard/buy" className="font-semibold text-brand underline-offset-2 hover:underline dark:text-indigo-300">
                          적립 배분 계산
                        </Link>
                      </>
                    )}
                  </li>
                )}
                {!topOver && !topUnder && <li>종목별 비중 차이가 큽니다. 아래 종목별 차이를 확인하세요.</li>}
              </ul>
              <p className="mt-2 text-xs font-semibold tabular-nums text-caution">
                총 이탈폭 {totalDrift.toFixed(1)}%p · 계산값
              </p>
            </div>
          ) : (
            <div className="border border-hairline bg-canvas-soft p-4">
              <EmojiLine as="p" emoji="⚖️" size="sm" tone="success">
                설정한 목표 비중 대비 차이가 작습니다(테마 {CATEGORY_THRESHOLD}%p·종목 {HOLDING_THRESHOLD}%p 이내).
              </EmojiLine>
            </div>
          )}

          {categoryAlerts.map((c) => (
            <div key={c.name} className="flex gap-2 text-sm">
              <span
                className={`font-semibold shrink-0 ${
                  c.diff > 0 ? "text-caution" : "text-ink"
                }`}
              >
                {c.name}
              </span>
              <span className="text-zinc-500 dark:text-zinc-400">
                <span className="tabular-nums">설정 {c.target.toFixed(1)}% → 현재 보유 {c.current.toFixed(1)}%</span> · {formatTargetGap(c.diff)}
              </span>
            </div>
          ))}

          {holdingAlerts.length > 0 && (
            <div className="mt-1 space-y-1.5">
              <p className="text-xs text-zinc-500 dark:text-zinc-400">종목별</p>
              {holdingAlerts.map((h) => (
                <div
                  key={h.id}
                  className="text-sm text-zinc-600 dark:text-zinc-400"
                >
                  {h.name}: 설정 {h.target_pct.toFixed(1)}% → 현재 보유 {h.actual_pct.toFixed(1)}%{" "}
                  <span
                    className={`font-medium ${
                      h.diff > 0 ? "text-caution" : "text-ink"
                    }`}
                  >
                    {formatTargetGap(h.diff)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      </div>
      )}
    </section>
  );
}

function HoldingMiniChart({ holding }: { holding: HoldingWithPnL }) {
  const code = holding.code || inferHoldingCode(holding.name) || "미등록";
  const targetWidth = Math.max(0, Math.min(100, holding.target_pct));
  const currentWidth = Math.max(0, Math.min(100, holding.actual_pct));
  const diff = holding.actual_pct - holding.target_pct;
  const isOver = diff > 0;
  const hasDiff = holding.target_pct > 0 && Math.abs(diff) >= 0.1;
  const hasPnL = holding.total_cost > 0;

  return (
    <div className="border border-zinc-200 bg-white p-3 shadow-card dark:border-zinc-800 dark:bg-zinc-900">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="inline-flex border border-indigo-100 bg-indigo-50 px-2 py-0.5 text-xs font-semibold tabular-nums text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-200">
            {code}
          </p>
          <p className="mt-1 truncate text-sm font-semibold text-zinc-950 dark:text-white">{holding.name}</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{formatKRWFull(holding.current_value)}</p>
          <p className="text-xs font-semibold tabular-nums text-zinc-500 dark:text-zinc-400">{holding.shares.toLocaleString()}주</p>
        </div>
      </div>

      <div className="space-y-2">
        <div>
          <div className="mb-1 flex justify-between text-xs font-bold text-zinc-500 dark:text-zinc-400">
            <span>설정</span>
            <span className="tabular-nums">{holding.target_pct.toFixed(1)}%</span>
          </div>
          <div className="h-2 bg-zinc-200 dark:bg-zinc-800">
            <div className="bar-w h-full bg-zinc-500" style={{"--bar-w": `${targetWidth}%` } as CSSProperties} />
          </div>
        </div>
        <div>
          <div className="mb-1 flex justify-between text-xs font-bold text-indigo-600 dark:text-indigo-300">
            <span>현재</span>
            <span className="tabular-nums">{holding.actual_pct.toFixed(1)}%</span>
          </div>
          <div className="h-2 bg-indigo-100 dark:bg-indigo-950">
            <div className={`bar-w h-full ${hasDiff && isOver ? "bg-caution" : "bg-indigo-500 dark:bg-indigo-400"}`} style={{"--bar-w": `${currentWidth}%` } as CSSProperties} />
          </div>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-1 text-center text-xs font-bold tabular-nums sm:grid-cols-4">
        <span className="border border-zinc-100 bg-zinc-50 px-1.5 py-1 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
          평균단가 {formatKRWFull(Math.round(holding.avg_price || 0))}
        </span>
        <span className={`border px-1.5 py-1 ${!hasPnL ? "border-zinc-100 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400" : `border-hairline bg-surface ${pnlTextClass(holding.profit_loss_pct)}`}`}>
          수익률 {hasPnL ? `${holding.profit_loss_pct >= 0 ? "+" : ""}${holding.profit_loss_pct.toFixed(1)}%` : "-"}
        </span>
        <span className={`border px-1.5 py-1 ${!hasPnL ? "border-zinc-100 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400" : `border-hairline bg-surface ${pnlTextClass(holding.profit_loss)}`}`}>
          {hasPnL ? formatPnlKRW(holding.profit_loss) : "-"}
        </span>
        <span className={`border px-1.5 py-1 ${hasDiff ? isOver ? "border-caution/30 bg-caution-soft text-caution" : "border-hairline bg-surface text-ink" : "border-zinc-100 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400"}`}>
          {hasDiff ? formatTargetGap(diff) : `차이 ${Math.abs(diff).toFixed(1)}%p`}
        </span>
      </div>
    </div>
  );
}

function HoldingWideChartCard({
  holding,
  children,
}: {
  holding: HoldingWithPnL;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-2 lg:grid-cols-[minmax(0,1fr)_340px]">
      <HoldingCandlePanel holding={holding} className="order-1 lg:order-2" />
      <div className="order-2 min-w-0 lg:order-1">{children}</div>
    </div>
  );
}

export function HoldingCandlePanel({ holding, className = "" }: { holding: HoldingWithPnL; className?: string }) {
  const [period, setPeriod] = useState<CandlePeriod>("day");
  const [remoteCandles, setRemoteCandles] = useState<CandlePoint[]>([]);
  const [chartError, setChartError] = useState("");
  const code = holding.code || inferHoldingCode(holding.name);
  // 외화 보유: 시세 차트는 원본 통화 가격이라 평단·현재가도 원본 통화 값으로 맞추고, 가격 표시는 그 통화로 한다
  const fv = isForeignValuation(holding.valuation) ? holding.valuation : null;
  const avgBase = fv ? Number(fv.avg_price_original ?? 0) : holding.avg_price;
  const curBase = fv ? Number(fv.current_price_original) : holding.current_price;
  const startPrice = avgBase > 0 ? avgBase : curBase;
  const endPrice = curBase > 0 ? curBase : startPrice;
  const fmtPrice = (v: number) => (fv ? formatUnitPrice(String(v), fv.currency_code) : formatKRWFull(Math.round(v)));

  useEffect(() => {
    if (!code) {
      return;
    }

    const controller = new AbortController();

    fetch(`/api/market/candles?code=${encodeURIComponent(code)}&period=${period}`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error ?? "차트 조회 실패");
        setRemoteCandles(Array.isArray(data?.candles) ? data.candles : []);
        setChartError("");
      })
      .catch((err) => {
        if ((err as Error).name === "AbortError") return;
        setRemoteCandles([]);
        setChartError((err as Error).message);
      })
      .finally(() => undefined);

    return () => controller.abort();
  }, [code, period]);

  const candles = remoteCandles.length > 0
    ? remoteCandles
    : buildFallbackCandles(startPrice, endPrice, holding.shares);
  const firstClose = candles[0]?.close ?? startPrice;
  const lastCandle = candles[candles.length - 1];
  const lastClose = lastCandle?.close ?? endPrice;
  const changePct = firstClose > 0 ? ((lastClose - firstClose) / firstClose) * 100 : 0;
  const isPositive = lastClose >= firstClose;
  const high = Math.max(...candles.map((c) => c.high));
  const low = Math.min(...candles.map((c) => c.low));
  const mid = (high + low) / 2;
  const range = Math.max(1, high - low);
  const chartBottom = 166;
  const chartHeight = chartBottom - 34;
  const y = (price: number) => chartBottom - ((price - low) / range) * chartHeight;
  const avgY = y(startPrice);
  const currentY = y(lastClose);
  const maxVolume = Math.max(...candles.map((c) => c.volume), 1);
  const periodLabel = CANDLE_PERIOD_OPTIONS.find((option) => option.value === period)?.label ?? "일봉";
  const visibleChartError = code ? chartError : "종목번호 미등록";
  const usingFallback = remoteCandles.length === 0 && Boolean(code);
  const chartCaption = visibleChartError
    ? `${visibleChartError} · 보유 데이터 기준 대체 차트를 표시 중입니다.`
    : usingFallback
      ? "시세 데이터가 없어 보유 데이터 기준 대체 차트를 표시 중입니다."
      : `외부 시세 기준 ${periodLabel} 차트입니다. 평단선은 내 보유 평균단가입니다.`;

  return (
    <aside className={`overflow-hidden border border-zinc-200 bg-white shadow-card dark:border-zinc-800 dark:bg-zinc-900 ${className}`}>
      <div className="border-b border-zinc-100 bg-canvas-soft px-3 py-2.5 dark:border-zinc-800">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">{periodLabel} 캔들</p>
            <p className="mt-1 truncate text-sm font-semibold text-zinc-950 dark:text-white">
              {code || "미등록"} · {holding.name}
            </p>
          </div>
          <span
            className={`shrink-0 border px-2 py-1 text-xs font-semibold tabular-nums ${
              isPositive
                ? "border-hairline bg-surface text-gain"
                : "border-hairline bg-surface text-loss"
            }`}
          >
            {isPositive ? "+" : ""}{changePct.toFixed(1)}%
          </span>
        </div>
        <div className="mt-2 flex flex-wrap gap-1">
          {CANDLE_PERIOD_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => {
                setPeriod(option.value);
                setRemoteCandles([]);
                setChartError("");
              }}
              className={`border px-2 py-1 text-xs font-semibold transition-colors ${
                period === option.value
                  ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950"
                  : "border-zinc-200 bg-white text-zinc-500 hover:border-indigo-200 hover:text-indigo-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="p-3">
        <svg
          viewBox="0 0 320 228"
          role="img"
          aria-label={`${holding.name} ${periodLabel} 상세 캔들 그래프`}
          className="h-56 w-full text-zinc-200 dark:text-zinc-800"
        >
          <defs>
            <linearGradient id={`candle-bg-${holding.id}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--color-indigo-tint)" stopOpacity="0.75" />
              <stop offset="100%" stopColor="var(--color-white)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <rect x="0" y="0" width="320" height="228" fill={`url(#candle-bg-${holding.id})`} />
          {[high, mid, low].map((price) => (
            <g key={price}>
              <line x1="48" x2="304" y1={y(price)} y2={y(price)} stroke="currentColor" strokeDasharray="4 5" />
              <text x="4" y={y(price) + 4} fill="var(--color-zinc-500)" fontSize="10" fontWeight="700">
                {Math.round(price).toLocaleString()}
              </text>
            </g>
          ))}
          <line x1="48" x2="304" y1={avgY} y2={avgY} stroke="var(--color-slate-500)" strokeDasharray="3 4" strokeWidth="1.5" />
          <text x="244" y={avgY - 5} fill="var(--color-slate-500)" fontSize="10" fontWeight="800">평단</text>
          <line x1="48" x2="304" y1={currentY} y2={currentY} stroke={isPositive ? "#059669" : "#dc2626"} strokeDasharray="5 3" strokeWidth="1.5" />
          <text x="244" y={currentY + 12} fill={isPositive ? "#059669" : "#dc2626"} fontSize="10" fontWeight="800">종가</text>
          {candles.map((candle, index) => {
            const x = candles.length > 1 ? 60 + index * (232 / (candles.length - 1)) : 176;
            const bodyWidth = Math.max(5, Math.min(14, 180 / candles.length));
            const top = y(Math.max(candle.open, candle.close));
            const bottom = y(Math.min(candle.open, candle.close));
            const bodyHeight = Math.max(4, bottom - top);
            const up = candle.close >= candle.open;
            const color = up ? "#10b981" : "#ef4444";
            const volumeHeight = (candle.volume / maxVolume) * 30;
            return (
              <g key={`${candle.date}-${index}`}>
                <rect x={x - bodyWidth / 2} y={210 - volumeHeight} width={bodyWidth} height={volumeHeight} fill={color} opacity="0.22" />
                <line x1={x} x2={x} y1={y(candle.high)} y2={y(candle.low)} stroke={color} strokeWidth="2" strokeLinecap="round" />
                <rect x={x - bodyWidth / 2} y={top} width={bodyWidth} height={bodyHeight} fill={color} rx="1.5" />
                <line x1={x - bodyWidth / 2} x2={x + bodyWidth / 2} y1={y(candle.open)} y2={y(candle.open)} stroke="var(--color-white)" strokeOpacity="0.45" />
              </g>
            );
          })}
          <line x1="48" x2="304" y1="212" y2="212" stroke="currentColor" />
          <text x="48" y="225" fill="var(--color-zinc-500)" fontSize="10" fontWeight="700">{formatCandleDate(candles[0]?.date)}</text>
          <text x="258" y="225" fill="var(--color-zinc-500)" fontSize="10" fontWeight="700">{formatCandleDate(lastCandle?.date)}</text>
        </svg>

        <div className="mt-2 grid grid-cols-2 gap-1.5 text-xs font-bold tabular-nums">
          <span className="border border-zinc-100 bg-zinc-50 px-2 py-1.5 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
            시가 {fmtPrice(lastCandle.open)}
          </span>
          <span className="border border-zinc-100 bg-zinc-50 px-2 py-1.5 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
            종가 {fmtPrice(lastCandle.close)}
          </span>
          <span className="border border-zinc-100 bg-zinc-50 px-2 py-1.5 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
            고가 {fmtPrice(high)}
          </span>
          <span className="border border-zinc-100 bg-zinc-50 px-2 py-1.5 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
            저가 {fmtPrice(low)}
          </span>
        </div>
        <p className="mt-2 text-xs font-semibold leading-4 text-zinc-500 dark:text-zinc-400">
          {chartCaption}
        </p>
      </div>
    </aside>
  );
}

export function buildFallbackCandles(startPrice: number, endPrice: number, shares: number): CandlePoint[] {
  const safeStart = Math.max(1, startPrice || endPrice || 1);
  const safeEnd = Math.max(1, endPrice || safeStart);
  const changePct = safeStart > 0 ? ((safeEnd - safeStart) / safeStart) * 100 : 0;
  const volatility = Math.min(0.07, Math.max(0.018, Math.abs(changePct) / 180));
  const pattern = [0, 0.42, -0.25, 0.62, 0.16, -0.38, 0.54, -0.08, 0.72, 0.24, -0.18, 0];
  const closes = pattern.map((offset, index) => {
    const progress = index / (pattern.length - 1);
    const trendPrice = safeStart + (safeEnd - safeStart) * progress;
    return Math.max(1, trendPrice * (1 + offset * volatility));
  });
  closes[0] = safeStart;
  closes[closes.length - 1] = safeEnd;

  return closes.map((close, index) => {
    const open = index === 0 ? safeStart : closes[index - 1];
    const wick = Math.max(open, close) * (volatility * (0.32 + (index % 4) * 0.08));
    return {
      date: index === 0 ? "매입" : index === closes.length - 1 ? "현재" : `${index + 1}`,
      open,
      close,
      high: Math.max(open, close) + wick,
      low: Math.max(1, Math.min(open, close) - wick * 0.82),
      volume: shares * (0.72 + ((index * 7) % 9) / 10),
    };
  });
}

function formatCandleDate(date?: string): string {
  if (!date) return "-";
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date.slice(5).replace("-", "/");
  return date;
}

function CategoryTargetEditor({
  category,
  target,
  onCategoryTargetPctChange,
  isSaving = false,
}: {
  category: string;
  target: number;
  onCategoryTargetPctChange?: (category: string, targetPct: number) => Promise<void>;
  isSaving?: boolean;
}) {
  const [input, setInput] = useState(target.toFixed(1));
  const parsedInput = Number(input);
  const hasChange = Number.isFinite(parsedInput) && parsedInput !== target;

  async function save() {
    if (!onCategoryTargetPctChange) return;
    const nextTarget = Number(input);
    if (!Number.isFinite(nextTarget)) return;
    const clampedTarget = Math.max(0, Math.min(100, nextTarget));
    setInput(clampedTarget.toFixed(1));
    if (clampedTarget === target) return;
    await onCategoryTargetPctChange(category, clampedTarget);
  }

  return (
    <span className="inline-flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
      <span>설정</span>
      <input
        type="number"
        inputMode="decimal"
        min="0"
        max="100"
        step="0.5"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        disabled={!onCategoryTargetPctChange || isSaving}
        aria-label={`${category} 테마 목표 비중`}
        className="h-8 w-20 border border-zinc-200 bg-white px-2 text-right text-xs font-bold tabular-nums text-zinc-700 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
      />
      <span>%</span>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={save}
        disabled={!onCategoryTargetPctChange || !hasChange || isSaving}
        className="h-8 border border-indigo-100 bg-indigo-50 px-2 text-xs font-bold text-indigo-600 transition-colors hover:bg-indigo-100 disabled:border-zinc-200 disabled:bg-zinc-100 disabled:text-zinc-500 dark:border-indigo-500/20 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25 dark:disabled:border-zinc-700 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-400"
      >
        {isSaving ? "저장중" : "저장"}
      </button>
    </span>
  );
}

/**
 * 테마 목록의 기본 숨김 규칙: 보유 0주이거나 목표 비중 0%이거나 직접 숨긴 종목은 테마의 '숨김 종목 n개 관리'로 모은다
 * (더 이상 사지 않는 종목 정리용 — 걸린 조건을 모두 풀어야 일반 목록으로 돌아온다: 목표 비중 올리기·매수 기록·숨김 해제).
 */
function isRuleHiddenHolding(h: HoldingWithPnL, manualHidden: ReadonlySet<string>): boolean {
  return h.shares <= 0 || h.target_pct <= 0 || manualHidden.has(h.id);
}

/**
 * 방금 추가한 종목의 안내 문구. 숨김 목록이면 걸린 이유와, 일반 목록에 나오려면 해야 할 일을 이유마다 모두 적는다 —
 * 숨김 조건(isRuleHiddenHolding)은 "하나라도 걸리면 숨김"이라, 이유가 여럿이면 전부 풀어야 일반 목록에 나온다
 * (목표 0% → 목표 비중 올리기, 보유 0주 → 매수 기록, 직접 숨김 → 숨김 해제; 여러 개면 "…하고 …해야").
 */
export function justAddedNoticeMessage(
  name: string,
  holding: Pick<HoldingWithPnL, "category" | "target_pct" | "shares">,
  manuallyHidden: boolean
): string {
  const steps = [
    holding.target_pct <= 0 ? { reason: "목표 비중 0%", and: "목표 비중을 올리고", last: "목표 비중을 올려야" } : null,
    holding.shares <= 0 ? { reason: "보유 0주", and: "매수 기록을 하고", last: "매수 기록을 해야" } : null,
    manuallyHidden ? { reason: "직접 숨김", and: "숨김을 해제하고", last: "숨김을 해제해야" } : null,
  ].filter((step) => step !== null);
  if (steps.length === 0) return `${name}: ${holding.category} 테마 목록에 추가했습니다.`;
  const reasons = steps.map((step) => step.reason).join("·");
  const particle = manuallyHidden ? "이라" : "라"; // "직접 숨김이라" / "보유 0주라"
  const todo = [...steps.slice(0, -1).map((step) => step.and), steps[steps.length - 1].last].join(" ");
  return `${name}: ${reasons}${particle} ${holding.category} 테마의 숨김 목록에 있습니다. ${todo} 일반 목록에 표시됩니다.`;
}

/** 방금 추가한 종목의 위치 안내 + 바로 가기. 숨김 목록이면 이유와 해야 할 일을 적는다(justAddedNoticeMessage). */
function JustAddedNotice({
  holding,
  name,
  hidden,
  manuallyHidden,
  onGo,
  onDismiss,
}: {
  holding: HoldingWithPnL;
  name: string;
  hidden: boolean;
  manuallyHidden: boolean;
  onGo: () => void;
  onDismiss: () => void;
}) {
  const message = justAddedNoticeMessage(name, holding, manuallyHidden);
  return (
    <div role="status" data-testid="just-added-notice" className="flex flex-wrap items-center justify-between gap-2 border border-hairline bg-canvas-soft px-3 py-2 text-xs text-ink dark:border-zinc-800">
      <span className="min-w-0 flex-1 leading-relaxed">{message}</span>
      <span className="flex shrink-0 gap-1.5">
        <button
          type="button"
          onClick={onGo}
          className="min-h-9 border border-brand bg-surface px-3 font-semibold text-brand transition-colors hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-500/10"
        >
          {hidden ? "숨김 목록에서 보기" : "목록에서 보기"}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="추가 안내 닫기"
          className="min-h-9 border border-hairline bg-surface px-3 font-semibold text-ink-mute transition-colors hover:bg-canvas-soft dark:border-zinc-700"
        >
          닫기
        </button>
      </span>
    </div>
  );
}

function HiddenHoldingManager({
  holding,
  isManuallyHidden,
  onManualHiddenChange,
  portfolioTotalValue,
  onTargetPctChange,
  onTradeComplete,
  onDeleteHolding,
  onHoldingDetailsChange,
  isSavingTargetPct,
}: {
  holding: HoldingWithPnL;
  isManuallyHidden?: boolean;
  onManualHiddenChange?: (holdingId: string, hidden: boolean) => void;
  portfolioTotalValue: number;
  onTargetPctChange?: (holdingId: string, targetPct: number) => Promise<void>;
  onTradeComplete?: (result: { holding: Holding; costBasis: CostBasis | null; foreign?: unknown }) => void;
  onDeleteHolding?: (holdingId: string) => Promise<void>;
  onHoldingDetailsChange?: (holdingId: string, patch: HoldingDetailsPatch) => Promise<void>;
  isSavingTargetPct?: boolean;
}) {
  const [isDeleting, setIsDeleting] = useState(false);
  const { confirm, dialog } = useConfirmDialog();
  const [status, setStatus] = useState("");
  const hiddenReasons = [
    isManuallyHidden ? "직접 숨김" : null,
    holding.shares <= 0 ? "보유수량 0주" : null,
    holding.target_pct <= 0 ? "목표 비중 0%" : null,
  ].filter(Boolean).join(" · ");

  async function deleteHolding() {
    if (!onDeleteHolding || holding.shares > 0) return;
    const ok = await confirm({ title: `"${holding.name}"을(를) 종목 목록에서 삭제할까요?`, confirmLabel: "목록에서 삭제" });
    if (!ok) return;
    setIsDeleting(true);
    setStatus("");
    try {
      await onDeleteHolding(holding.id);
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <div data-holding-id={holding.id} className="space-y-2 border border-zinc-200 bg-white p-2 dark:border-zinc-800 dark:bg-zinc-950/60">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs">
        <span className="font-bold text-zinc-500 dark:text-zinc-400">
          숨김 사유: {hiddenReasons}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {isManuallyHidden && (
            <button
              type="button"
              onClick={() => onManualHiddenChange?.(holding.id, false)}
              className="border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 font-semibold text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-white hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              숨김 해제
            </button>
          )}
          <button
            type="button"
            onClick={deleteHolding}
            disabled={!onDeleteHolding || holding.shares > 0 || isDeleting}
            className="border border-danger-line bg-danger-soft px-2.5 py-1.5 font-semibold text-danger transition-colors hover:bg-danger-soft disabled:border-zinc-200 disabled:bg-zinc-100 disabled:text-zinc-500 dark:disabled:border-zinc-700 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-400"
          >
            {isDeleting ? "삭제 중" : holding.shares > 0 ? "보유중 삭제불가" : "목록에서 삭제"}
          </button>
        </div>
      </div>
      <HoldingCard
        holding={holding}
        portfolioTotalValue={portfolioTotalValue}
        onTargetPctChange={onTargetPctChange}
        onTradeComplete={onTradeComplete}
        onHoldingDetailsChange={onHoldingDetailsChange}
        isSavingTargetPct={isSavingTargetPct}
      />
      {status && <StatusLine ok={false} message={status} />}
      {dialog}
    </div>
  );
}

function AddHoldingForm({
  onAddHolding,
  onForeignAdded,
  onClose,
}: {
  onAddHolding: (payload: NewHoldingPayload) => Promise<void>;
  onForeignAdded?: (name: string, added?: { id?: string; code?: string }) => void;
  onClose?: () => void;
}) {
  const { foreignWritesEnabled } = useMoney();
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<AddHoldingSearchItem[]>([]);
  const [selectedEtf, setSelectedEtf] = useState<AddHoldingSearchItem | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [targetPct, setTargetPct] = useState("");
  const [shares, setShares] = useState("");
  const [avgPrice, setAvgPrice] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [status, setStatus] = useState("");

  const parsedTargetPct = Number(targetPct);
  // 정수 칸: 소수점 등이 있으면 값을 고치지 않고 칸 아래 오류 + 제출을 막는다(1000.50 → 100050 으로 붙여 쓰지 않는다)
  const sharesError = integerFieldError("보유수량", shares);
  const avgPriceError = integerFieldError("평균단가", avgPrice);
  const parsedShares = parseIntegerInput(shares) ?? 0;
  const parsedAvgPrice = parseIntegerInput(avgPrice) ?? 0;
  const totalCost = parsedShares * parsedAvgPrice;
  const selectedClassification = selectedEtf
    ? inferHoldingClassification(
        selectedEtf.name,
        selectedEtf.category,
        selectedEtf.kind === "unknown" ? {} : { kind: selectedEtf.kind }
      )
    : { category: "주식" as (typeof CATEGORIES)[number], subCategory: "기타" };
  const selectedCategory = selectedClassification.category;
  const canSubmit =
    Boolean(selectedEtf) &&
    Number.isFinite(parsedTargetPct) &&
    parsedTargetPct >= 0 &&
    parsedTargetPct <= 100 &&
    !sharesError &&
    !avgPriceError &&
    Number.isInteger(parsedShares) &&
    parsedShares >= 0 &&
    (parsedShares === 0 || parsedAvgPrice > 0) &&
    !isAdding;

  useEffect(() => {
    const query = searchQuery.trim();
    if (query.length < 1) {
      setSearchResults([]);
      setSearchError("");
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setIsSearching(true);
      // 외화 입력이 열렸을 때만 해외 종목도 검색한다(서버도 플래그를 다시 확인한다)
      const params = new URLSearchParams(foreignWritesEnabled ? { q: query, include: "foreign" } : { q: query });
      fetch(`/api/market/search-stocks?${params}`, { signal: controller.signal })
        .then(async (res) => {
          const data = await res.json().catch(() => null);
          setSearchResults(toSearchItems(data).slice(0, 8));
          setSearchError(res.ok ? "" : String(data?.error ?? "종목을 검색하지 못했습니다."));
        })
        .catch((err) => {
          if ((err as Error).name !== "AbortError") {
            setSearchResults([]);
            setSearchError("종목을 검색하지 못했습니다.");
          }
        })
        .finally(() => setIsSearching(false));
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, foreignWritesEnabled]);

  async function submit() {
    if (isAdding) return;
    // 버튼을 미리 막지 않고, 누르면 무엇이 빠졌는지 알려 준다
    if (!selectedEtf) { setStatus("먼저 종목을 검색해 목록에서 고르세요."); return; }
    if (!canSubmit) {
      setStatus(
        sharesError ?? avgPriceError ??
        (!Number.isFinite(parsedTargetPct) || parsedTargetPct < 0 || parsedTargetPct > 100
          ? "목표 비중은 0~100 사이로 입력해 주세요."
          : "보유수량이 있으면 평균단가를 입력해 주세요.")
      );
      return;
    }
    setIsAdding(true);
    setStatus("");
    try {
      // 검색 결과에 현재가가 없으면 한 번 더 조회한다. 그래도 없으면 0원으로 저장하지 않는다(전액 손실처럼 보이므로).
      const currentPrice = selectedEtf.price ?? (await fetchCurrentPrice(selectedEtf.code));
      if (currentPrice === null) {
        setStatus("현재가를 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
        return;
      }
      await onAddHolding({
        code: selectedEtf.code,
        name: selectedEtf.name,
        category: selectedCategory,
        sub_category: selectedClassification.subCategory,
        current_price: Math.max(0, Math.round(currentPrice)),
        target_pct: parsedTargetPct,
        shares: parsedShares,
        avg_price: parsedAvgPrice,
      });
      setSelectedEtf(null);
      setSearchQuery("");
      setSearchResults([]);
      setTargetPct("");
      setShares("");
      setAvgPrice("");
      setStatus("종목을 추가했습니다.");
      onClose?.();
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setIsAdding(false);
    }
  }

  return (
    <div>
      <div className="mb-3">
        <p className="text-sm font-semibold text-ink">
          종목 검색 후 추가
          <InfoTip label="종목 추가 설명" align="start">
            {foreignWritesEnabled ? "국내 상장 ETF·개별 주식과 해외 종목을 검색합니다." : "국내 상장 ETF와 개별 주식을 검색합니다(해외 종목은 아직 지원하지 않습니다)."} 종목코드·종목명·현재가는 검색 결과에서 가져옵니다. 직접 넣는 값은 보유수량, 평균단가, 목표 비중뿐입니다.
          </InfoTip>
        </p>
      </div>

      <div className="space-y-2">
        <Field label="종목 검색">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setSelectedEtf(null);
            }}
            placeholder="예: 삼성전자, TIGER 미국S&P500, 005930"
            className="h-10 w-full border border-zinc-200 bg-white px-3 text-sm font-semibold focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
        </Field>

        {searchQuery && !selectedEtf && (
          <div className="max-h-56 overflow-y-auto border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
            {isSearching ? (
              <p className="p-3 text-xs font-semibold text-zinc-500 dark:text-zinc-400">검색 중...</p>
            ) : searchError ? (
              <StatusLine className="m-2" ok={false} message={searchError} />
            ) : searchResults.length === 0 ? (
              <p className="p-3 text-xs font-semibold text-zinc-500 dark:text-zinc-400">검색 결과가 없습니다.</p>
            ) : (
              searchResults.map((etf) => (
                <button
                  key={etf.code}
                  type="button"
                  onClick={() => {
                    setSelectedEtf(etf);
                    setSearchQuery(`${etf.code} ${etf.name}`);
                    setSearchResults([]);
                  }}
                  className="flex w-full items-start justify-between gap-3 border-b border-zinc-100 px-3 py-2 text-left transition-colors hover:bg-indigo-50 dark:border-zinc-800 dark:hover:bg-indigo-500/10"
                >
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold tabular-nums text-indigo-600 dark:text-indigo-300">{etf.code}</span>
                    <span className="mt-0.5 block text-sm font-bold text-zinc-900 dark:text-zinc-100">{etf.name}</span>
                    <span className="mt-0.5 block text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                      <KindBadge kind={etf.kind} /> {etf.category || "기타"}
                    </span>
                  </span>
                  <span className="shrink-0 text-right text-xs font-semibold tabular-nums text-zinc-700 dark:text-zinc-200">
                    {etf.quoteCode ? `해외 · ${etf.market}` : formatSearchPrice(etf.price)}
                  </span>
                </button>
              ))
            )}
          </div>
        )}

        {selectedEtf?.quoteCode && (
          <ForeignHoldingForm
            key={selectedEtf.quoteCode}
            quoteCode={selectedEtf.quoteCode}
            displayName={selectedEtf.name}
            onAdded={(name, added) => {
              setSelectedEtf(null);
              setSearchQuery("");
              onForeignAdded?.(name, added);
              onClose?.();
            }}
          />
        )}

        {selectedEtf && !selectedEtf.quoteCode && (
          <div className="grid gap-2 border border-zinc-200 bg-white p-3 text-xs dark:border-zinc-800 dark:bg-zinc-950 sm:grid-cols-3">
            <div>
              <p className="font-bold text-zinc-500 dark:text-zinc-400">종목코드</p>
              <p className="mt-1 font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{selectedEtf.code}</p>
            </div>
            <div>
              <p className="font-bold text-zinc-500 dark:text-zinc-400">종목명</p>
              <p className="mt-1 font-semibold text-zinc-900 dark:text-zinc-100">
                <KindBadge kind={selectedEtf.kind} /> {selectedEtf.name}
              </p>
            </div>
            <div>
              <p className="font-bold text-zinc-500 dark:text-zinc-400">현재가</p>
              <p className="mt-1 font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{formatSearchPrice(selectedEtf.price)}</p>
            </div>
            <div className="sm:col-span-3">
              <p className="font-bold text-zinc-500 dark:text-zinc-400">자동 테마 분류</p>
              <p className="mt-1 font-semibold text-zinc-900 dark:text-zinc-100">
                {selectedClassification.category} · {selectedClassification.subCategory}
              </p>
            </div>
          </div>
        )}
      </div>

      {!selectedEtf?.quoteCode && (<>
      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Field label="보유수량" after={<IntegerFieldError id="add-holding-shares-error" error={sharesError} />}>
          <input
            type="text"
            inputMode="numeric"
            value={shares}
            onFocus={(e) => {
              if (e.currentTarget.value === "0") setShares("");
            }}
            onChange={(e) => setShares(formatIntegerInput(e.target.value))}
            placeholder="0"
            aria-invalid={sharesError ? true : undefined}
            aria-describedby={sharesError ? "add-holding-shares-error" : undefined}
            className="h-9 w-full border border-zinc-200 bg-white px-2 text-right text-sm font-bold tabular-nums focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
        </Field>
        <Field label="평균단가" after={<IntegerFieldError id="add-holding-avg-price-error" error={avgPriceError} />}>
          <input
            type="text"
            inputMode="numeric"
            value={avgPrice}
            onFocus={(e) => {
              if (e.currentTarget.value === "0") setAvgPrice("");
            }}
            onChange={(e) => setAvgPrice(formatIntegerInput(e.target.value))}
            placeholder="0"
            aria-invalid={avgPriceError ? true : undefined}
            aria-describedby={avgPriceError ? "add-holding-avg-price-error" : undefined}
            className="h-9 w-full border border-zinc-200 bg-white px-2 text-right text-sm font-bold tabular-nums focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
        </Field>
        <Field label="목표 비중 (%)">
          <input
            type="number"
            inputMode="decimal"
            min="0"
            max="100"
            step="0.5"
            value={targetPct}
            onFocus={(e) => {
              if (e.currentTarget.value === "0" || e.currentTarget.value === "0.0") setTargetPct("");
            }}
            onChange={(e) => setTargetPct(e.target.value)}
            placeholder="0"
            className="h-9 w-full border border-zinc-200 bg-white px-2 text-right text-sm font-bold tabular-nums focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
        </Field>
      </div>

      <div className="mt-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
        초기 보유원가: <span className="font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{parsedShares.toLocaleString()}주 × {formatKRWFull(parsedAvgPrice)} = {formatKRWFull(totalCost)}</span>
      </div>
      <button
        type="button"
        onClick={submit}
        disabled={isAdding}
        className="mt-3 h-11 w-full border border-indigo-600 bg-indigo-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-indigo-700 disabled:cursor-wait disabled:opacity-70"
      >
        {isAdding ? "추가 중" : "종목 추가"}
      </button>
      {status && (
        <StatusLine className="mt-2" ok={status.includes("추가했습니다")} message={status} />
      )}
      </>)}
    </div>
  );
}

// POST /api/prices 로 한 종목 현재가를 조회한다. 못 받으면 null.
async function fetchCurrentPrice(code: string): Promise<number | null> {
  try {
    const res = await fetch("/api/prices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codes: [code] }),
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as { prices?: Record<string, unknown> } | null;
    const price = Number(data?.prices?.[code]);
    return Number.isFinite(price) && price > 0 ? price : null;
  } catch {
    return null;
  }
}

function KindBadge({ kind }: { kind: AddHoldingSearchItem["kind"] }) {
  return (
    <span className="inline-block border border-zinc-300 px-1 text-xs font-bold leading-4 text-zinc-600 dark:border-zinc-600 dark:text-zinc-300">
      {kind === "etf" ? "ETF" : kind === "stock" ? "주식" : "구분 모름"}
    </span>
  );
}

/** 라벨 + 입력. after(칸 아래 오류 등)는 라벨 밖에 둔다 — 라벨 이름에 오류 문구가 섞이지 않게 */
function Field({ label, children, after }: { label: string; children: ReactNode; after?: ReactNode }) {
  const field = (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold text-zinc-500 dark:text-zinc-400">{label}</span>
      {children}
    </label>
  );
  return after ? <div>{field}{after}</div> : field;
}
