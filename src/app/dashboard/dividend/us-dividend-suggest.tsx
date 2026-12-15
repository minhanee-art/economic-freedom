"use client";

// 미국 종목 배당 제안값 — /api/market/us-dividend(Nasdaq → Yahoo)에서 최근 배당을 불러와 보여 주고,
// 사용자가 고른 한 건으로 입력 칸(세전 배당금·날짜)만 미리 채운다. 저장은 하지 않는다 — '배당금 추가'를 눌러야 저장된다.
// 국내 ETF '분배금 자동조회'와 같은 위치·버튼 흐름이지만, 그쪽과 달리 바로 저장하지 않는다.
import { useRef, useState } from "react";
import { formatMoney, formatUnitPrice, type CurrencyField } from "@/lib/currency-format";

export type UsDividendSuggestionRow = {
  source: "nasdaq" | "yahoo";
  currency: string;
  perShareAmount: string;
  exDate: string;
  payDate: string | null;
  basis: "gross";
  grossTotal: string | null;
};

const SOURCE_LABEL: Record<string, string> = { nasdaq: "Nasdaq", yahoo: "Yahoo" };

type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "empty" }
  | { status: "error"; message: string }
  | { status: "ready"; rows: UsDividendSuggestionRow[] };

export function UsDividendSuggest({
  holding,
  minorUnit,
  currencies,
  onApply,
}: {
  holding: { id: string; code: string; currency: string; shares_dec?: string | null };
  minorUnit: number;
  currencies: CurrencyField[];
  /** 고른 제안으로 입력 칸을 채운다(저장하지 않는다) */
  onApply: (row: UsDividendSuggestionRow & { grossTotal: string }) => void;
}) {
  const quantity = holding.shares_dec && Number(holding.shares_dec) > 0 ? holding.shares_dec : null;
  // 조회 조건(보유·수량·통화·자릿수). 이 값이 바뀌면 이전 목록(합계가 옛 수량 기준)은 보이지 않고 다시 불러와야 한다.
  const contextKey = [holding.id, quantity ?? "", holding.currency, minorUnit].join("|");
  const [state, setState] = useState<State & { key?: string }>({ status: "idle" });
  const [applied, setApplied] = useState<{ key: string; row: UsDividendSuggestionRow } | null>(null);
  // 요청 순번 — 늦게 온 이전 요청의 응답은 버린다(지금 종목의 완료된 목록을 덮지 않게)
  const requestSeq = useRef(0);
  const view: State = state.key === contextKey ? state : { status: "idle" };
  const appliedRow = applied?.key === contextKey ? applied.row : null;

  const load = async () => {
    const key = contextKey;
    const seq = ++requestSeq.current;
    const settle = (next: State) => {
      if (seq === requestSeq.current) setState({ ...next, key });
    };
    setState({ status: "loading", key });
    setApplied(null);
    try {
      const params = new URLSearchParams({ symbol: holding.code, currency: holding.currency, minorUnit: String(minorUnit) });
      if (quantity) params.set("quantity", quantity);
      const res = await fetch(`/api/market/us-dividend?${params}`);
      if (!res.ok) throw new Error(res.status === 400 ? "이 종목 코드로는 배당 이력을 찾을 수 없습니다." : `서버 응답 ${res.status}`);
      const body = (await res.json()) as { suggestions?: UsDividendSuggestionRow[] };
      const rows = Array.isArray(body.suggestions) ? body.suggestions : [];
      settle(rows.length ? { status: "ready", rows } : { status: "empty" });
    } catch (err) {
      settle({ status: "error", message: (err as Error).message || "배당 이력을 불러오지 못했습니다." });
    }
  };

  const fmt = (v: string) => formatMoney(v, holding.currency, currencies);

  return (
    <div className="sm:col-span-2 space-y-2 border border-hairline bg-canvas-soft px-3 py-3 dark:border-zinc-800 dark:bg-zinc-800/50" data-testid="us-dividend-suggest">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-ink-mute">
          최근 배당 이력으로 칸을 미리 채울 수 있습니다. 채운 뒤 확인하고 &apos;배당금 추가&apos;를 눌러야 저장됩니다.
        </p>
        <button
          type="button"
          onClick={load}
          disabled={view.status === "loading"}
          className="shrink-0 min-h-11 px-3.5 text-xs font-semibold border border-hairline bg-surface text-ink hover:bg-canvas-soft disabled:opacity-50 transition-colors dark:border-zinc-700"
        >
          {view.status === "loading" ? "불러오는 중..." : view.status === "ready" ? "다시 불러오기" : "배당 제안 불러오기"}
        </button>
      </div>
      {view.status === "empty" && <p className="text-xs text-ink-mute">불러올 배당 이력이 없습니다. 직접 입력해 주세요.</p>}
      {view.status === "error" && <p className="text-xs text-danger">{view.message}</p>}
      {view.status === "ready" && (
        <>
          <p className="text-xs text-ink-mute">
            제안 금액은 출처의 주당 배당금 × {quantity ? `지금 보유 수량 ${quantity}주로` : "지금 보유 수량으로"} 계산한 <strong>세전</strong> 금액입니다.
            세후 금액·실제 입금액은 출처에 없으니 직접 확인해 적어 주세요. 그때의 보유 수량과 다를 수 있습니다.
          </p>
          {view.rows.some((r) => !r.payDate) && (
            <p className="text-xs text-caution">
              지급일 미상인 배당은 배당락일만 지났을 뿐 아직 지급되지 않았을 수 있습니다. 실제로 받았는지 확인한 뒤 지급일을 적어 주세요.
            </p>
          )}
          {!quantity && <p className="text-xs text-caution">보유 수량을 알 수 없어 금액을 계산하지 못했습니다. 주당 금액만 참고하세요.</p>}
          <ul className="divide-y divide-hairline border border-hairline bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
            {view.rows.map((row, index) => (
              <li key={`${index}-${row.source}-${row.exDate}-${row.perShareAmount}`} className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:gap-3">
                {/* 좁은 화면(sm 미만)에서는 글 영역을 한 줄 전체로 쓰고 금액·버튼은 아래 줄로. 날짜 조각은 줄바꿈하지 않는다
                    (브라우저는 '2026-11-16' 의 하이픈 뒤에서 줄을 바꿀 수 있다). */}
                <div className="min-w-0 flex-1 text-xs tabular-nums">
                  <p className="text-ink">
                    {row.payDate ? (
                      <span className="whitespace-nowrap">{`지급일 ${row.payDate}`}</span>
                    ) : (
                      <span className="whitespace-nowrap font-semibold text-caution">지급일 미상</span>
                    )}
                    {" · "}
                    <span className="whitespace-nowrap">{`배당락일 ${row.exDate}`}</span>
                  </p>
                  <p className="text-ink-mute">
                    주당 {formatUnitPrice(row.perShareAmount, holding.currency, currencies)} · {SOURCE_LABEL[row.source] ?? row.source}
                  </p>
                </div>
                <div className="flex items-center justify-between gap-3 sm:justify-end">
                <span className="whitespace-nowrap text-sm font-semibold tabular-nums text-ink">{row.grossTotal ? `세전 ${fmt(row.grossTotal)}` : "—"}</span>
                <button
                  type="button"
                  disabled={!row.grossTotal}
                  aria-label={`${row.payDate ? `지급일 ${row.payDate}` : `지급일 미상(배당락일 ${row.exDate})`} 주당 ${row.perShareAmount} 배당으로 칸 채우기`}
                  onClick={() => {
                    if (!row.grossTotal) return;
                    setApplied({ key: contextKey, row });
                    onApply({ ...row, grossTotal: row.grossTotal });
                  }}
                  className="shrink-0 min-h-11 px-3 text-xs font-semibold border border-hairline bg-surface text-ink hover:bg-canvas-soft disabled:opacity-50 transition-colors dark:border-zinc-700"
                >
                  채우기
                </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {/* 상태 영역은 채우기 전부터 두어야 스크린리더가 나중에 들어온 문장을 읽는다(조건부로 새로 붙이면 놓칠 수 있다) */}
      {/* id·scroll-mt: 채운 뒤 화면이 이 안내로 스크롤한다(고정 헤더 64px 아래로) */}
      <p id="us-dividend-applied" className={appliedRow ? "scroll-mt-24 text-xs text-ink-mute" : "sr-only"} data-testid="us-dividend-applied" role="status">
        {appliedRow
          ? appliedRow.payDate
            ? `세전 배당금과 날짜(지급일 ${appliedRow.payDate})를 채웠습니다. 확인한 뒤 '배당금 추가'를 눌러 주세요.`
            : "세전 배당금을 채웠습니다. 이 출처에는 지급일이 없어(지급일 미상) 날짜 칸을 비웠습니다 — 실제 지급일을 넣어 주세요."
          : ""}
      </p>
    </div>
  );
}
