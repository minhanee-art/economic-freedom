import type { FxSnapshotFields, ValuationTotalsFields } from "@/lib/valuation";
import type { CurrencyField } from "@/lib/currency-format";

// 다중 통화: 환율이 없어 합계에서 뺀 외화 보유·배당이 있을 때만 보이는 간단한 안내(표시는 화면 PR 에서 다듬는다).
export type ValuationNoticeData = {
  /** 환율이 없어 원화 합계에서 뺀 외화 보유 수 */
  excludedHoldingCount: number;
  /** 원화로 환산하지 못해 배당 합계에서 뺀 외화 배당이 있음 */
  dividendIncomplete: boolean;
  /** 손익 분리 합계(서버 계산값). 없으면 분리 표시를 하지 않는다 */
  totals?: ValuationTotalsFields;
  /** 평가에 쓴 외화 환율(기준 시각·상태) */
  fxRates?: FxSnapshotFields[];
  /** 켜진 통화와 소수 자릿수 */
  currencies?: CurrencyField[];
};

export function ValuationNotice({ notice }: { notice?: ValuationNoticeData }) {
  if (!notice || (notice.excludedHoldingCount === 0 && !notice.dividendIncomplete)) return null;
  const parts: string[] = [];
  if (notice.excludedHoldingCount > 0) parts.push(`외화 종목 ${notice.excludedHoldingCount}개는 평가 합계에서 뺐습니다`);
  if (notice.dividendIncomplete) parts.push("일부 외화 배당은 배당 합계에서 뺐습니다");
  return (
    <p role="status" className="border border-hairline bg-surface px-4 py-2.5 text-sm text-ink-mute dark:border-zinc-800">
      일부 자산 환율 없음 — {parts.join(", ")}. 비중 조정·적립 배분 권고는 보류됩니다.
    </p>
  );
}
