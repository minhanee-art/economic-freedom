import { StyleSheet, View } from "react-native";
import { Text } from "@/components/AppText";
import { ValueRow } from "@/components/Card";
import { Notice } from "@/components/Parts";
import { colors, spacing, type } from "@/styles/theme";
import type { PortfolioSummary } from "@/types";
import { pnlColor } from "@/utils/format";
import { formatFxDate, formatFxRate, formatKrwOrUnknown, hasForeignHoldings, UNKNOWN_LABEL } from "@/utils/money";

// 다중 통화 표시 조각. 외화 보유가 없는 계좌에서는 아무것도 그리지 않는다(원화만 가진 사용자의 화면은 그대로).

/** 손익 3분할 한 묶음(주가 / 환율 / 수수료·기타). null 은 "알 수 없음"으로, 0 으로 그리지 않는다. */
export function PnlBreakdownRows({
  pricePnL,
  fxPnL,
  feeOtherPnL,
}: {
  pricePnL: number | null | undefined;
  fxPnL: number | null | undefined;
  feeOtherPnL: number | null | undefined;
}) {
  // 수수료·기타는 +면 비용이다 — 손익 방향으로 보이도록 부호를 뒤집어 그린다(값은 서버 값 그대로, 표시만 반대 부호).
  const feeShown = feeOtherPnL == null ? null : -feeOtherPnL;
  return (
    <>
      <ValueRow label="주가 손익" value={formatKrwOrUnknown(pricePnL)} valueColor={toneColor(pricePnL)} />
      <ValueRow label="환율 손익" value={formatKrwOrUnknown(fxPnL)} valueColor={toneColor(fxPnL)} />
      <ValueRow label="수수료·기타" value={formatKrwOrUnknown(feeShown)} valueColor={toneColor(feeShown)} />
    </>
  );
}

function toneColor(value: number | null | undefined): string {
  return value == null ? colors.inkMuted : pnlColor(value);
}

/** 한 줄 3분할(보유 목록 안의 작은 글씨). */
export function PnlBreakdownLine({
  pricePnL,
  fxPnL,
  feeOtherPnL,
}: {
  pricePnL: number | null | undefined;
  fxPnL: number | null | undefined;
  feeOtherPnL: number | null | undefined;
}) {
  const feeShown = feeOtherPnL == null ? null : -feeOtherPnL;
  return (
    <View style={styles.breakdown} accessibilityLabel="손익 나누어 보기">
      <Text style={[type.caption, styles.tabular]}>{`주가 ${formatKrwOrUnknown(pricePnL)}`}</Text>
      <Text style={[type.caption, styles.tabular]}>{`환율 ${formatKrwOrUnknown(fxPnL)}`}</Text>
      <Text style={[type.caption, styles.tabular]}>{`수수료·기타 ${formatKrwOrUnknown(feeShown)}`}</Text>
    </View>
  );
}

/**
 * 계좌 단위 환율 안내: 일부 자산 환율 없음(합계에서 뺐음), 일부 배당 환율 없음, 평가에 쓴 환율과 기준일.
 * 외화 보유가 없으면 그리지 않는다.
 */
export function FxSummaryNotes({ summary, showDividend = false }: { summary: PortfolioSummary; showDividend?: boolean }) {
  if (!hasForeignHoldings(summary) && !(showDividend && summary.dividendIncomplete)) return null;
  const rates = (summary.fxRates ?? []).filter((fx) => fx.currency !== summary.baseCurrency);
  return (
    <View style={styles.notes}>
      {summary.valuationIncomplete ? (
        <Notice tone="caution">
          {summary.excludedHoldingCount
            ? `일부 자산 환율 없음 — 종목 ${summary.excludedHoldingCount}개를 원화 합계에서 뺐습니다.`
            : "일부 자산 환율 없음 — 원화 합계에서 뺀 종목이 있습니다."}
        </Notice>
      ) : null}
      {showDividend && summary.dividendIncomplete ? (
        <Notice tone="caution">일부 배당 환율 없음 — 원화로 바꾸지 못한 외화 배당은 배당 합계에서 뺐습니다.</Notice>
      ) : null}
      {rates.map((fx) => (
        <Text key={fx.currency} style={[type.caption, styles.tabular]}>
          {fxRateLine(fx)}
        </Text>
      ))}
    </View>
  );
}

function fxRateLine(fx: { currency: string; rate: string | null; status: string; asOf: string | null; isStale: boolean }): string {
  if (fx.status === "unavailable" || !fx.rate) return `${fx.currency} 환율 없음`;
  const date = formatFxDate(fx.asOf);
  const base = `환율 ${formatFxRate(fx.rate, fx.currency)}`;
  if (fx.isStale) return date ? `${base} · ${date} 환율 기준` : `${base} · 오래된 환율`;
  return date ? `${base} · ${date} 기준` : base;
}

export { UNKNOWN_LABEL };

const styles = StyleSheet.create({
  breakdown: { flexDirection: "row", flexWrap: "wrap", columnGap: spacing.md },
  notes: { gap: spacing.xs },
  tabular: { fontVariant: ["tabular-nums"] },
});
