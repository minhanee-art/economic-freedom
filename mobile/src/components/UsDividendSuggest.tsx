import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Text } from "@/components/AppText";
import { fetchUsDividendSuggestions, type UsDividendSuggestion } from "@/api/records";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { InfoTip } from "@/components/InfoTip";
import { FormError, Notice } from "@/components/Parts";
import { colors, radius, spacing, type } from "@/styles/theme";
import type { CurrencyInfo, Holding } from "@/types";
import { fillLabel, hasUnknownPayDate, LatestRequest, suggestContextKey } from "@/utils/dividend-suggest";
import { formatMoney } from "@/utils/money";

const SOURCE_LABEL: Record<UsDividendSuggestion["source"], string> = { nasdaq: "Nasdaq", yahoo: "Yahoo" };

type State =
  | { status: "idle" }
  | { status: "loading"; key: string }
  | { status: "empty"; key: string }
  | { status: "error"; key: string; message: string }
  | { status: "ready"; key: string; rows: UsDividendSuggestion[] };

/**
 * 미국 종목 배당 제안 — 웹 배당 화면의 '배당 제안 불러오기'와 같은 API(/api/market/us-dividend)를 쓴다.
 * 분배금 자동 조회(DividendAutoFetch)와 같은 자리·버튼 흐름이지만 저장하지 않는다: 고른 한 건으로 세전 배당금·수령일 칸만 채우고,
 * 사용자가 확인한 뒤 '기록 저장'을 눌러야 저장된다. 지급일을 모르는 출처(Yahoo)면 수령일을 비운다(배당락일로 채우지 않는다).
 */
export function UsDividendSuggest({
  holding,
  token,
  currencyCode,
  minorUnit,
  currencies,
  base,
  disabled,
  onApply,
  onAuthError,
}: {
  holding: Holding;
  token: string | null;
  currencyCode: string;
  minorUnit: number;
  currencies: CurrencyInfo[] | undefined;
  base: string;
  disabled?: boolean;
  /** 고른 제안으로 입력 칸을 채운다(저장하지 않는다) */
  onApply: (row: UsDividendSuggestion & { grossTotal: string }) => void;
  onAuthError: (err: unknown, sentToken: string) => Promise<boolean>;
}) {
  const quantity = holding.sharesDec && !/^0*(\.0*)?$/.test(holding.sharesDec) ? holding.sharesDec : null;
  // 조회 조건(보유·수량·통화·자릿수)이 바뀌면 이전 목록(옛 수량 기준 합계)은 보이지 않는다 — 다시 불러와야 한다.
  const contextKey = suggestContextKey({ holdingId: holding.id, quantity, currency: currencyCode, minorUnit });
  const [state, setState] = useState<State>({ status: "idle" });
  const [applied, setApplied] = useState<{ key: string; row: UsDividendSuggestion } | null>(null);
  // 요청 순번 — 늦게 온 이전 요청의 응답이 지금 종목의 완료된 목록을 덮지 않게 버린다.
  const [requests] = useState(() => new LatestRequest());
  const view: State = state.status !== "idle" && state.key !== contextKey ? { status: "idle" } : state;
  const appliedRow = applied?.key === contextKey ? applied.row : null;
  const money = (v: string) => formatMoney(v, currencyCode, currencies, base);

  const load = async () => {
    if (!token) return;
    const key = contextKey;
    const seq = requests.start();
    setApplied(null);
    setState({ status: "loading", key });
    try {
      const rows = await fetchUsDividendSuggestions(token, { symbol: holding.code, currency: currencyCode, minorUnit, quantity });
      if (!requests.isLatest(seq)) return;
      setState(rows.length > 0 ? { status: "ready", key, rows } : { status: "empty", key });
    } catch (err) {
      if (!requests.isLatest(seq)) return;
      if (await onAuthError(err, token)) {
        setState({ status: "idle" });
        return;
      }
      setState({ status: "error", key, message: err instanceof Error ? err.message : "배당 이력을 불러오지 못했습니다." });
    }
  };

  return (
    <Card
      title="배당 제안"
      info={
        <InfoTip label="배당 제안 설명">
          최근 배당 이력의 주당 배당금에 지금 보유 수량을 곱한 세전 금액입니다. 고르면 입력 칸만 채우고, 확인한 뒤 &apos;기록 저장&apos;을 눌러야 저장됩니다. 세후 금액·실제 입금액은 직접 적어주세요.
        </InfoTip>
      }
    >
      <Button
        label={view.status === "ready" ? "배당 제안 다시 불러오기" : "배당 제안 불러오기"}
        variant="secondary"
        busy={view.status === "loading"}
        busyLabel="불러오는 중"
        disabled={disabled}
        onPress={load}
      />
      {view.status === "empty" ? <Notice>불러올 배당 이력이 없습니다. 아래에 직접 적어주세요.</Notice> : null}
      {view.status === "error" ? <FormError>{view.message}</FormError> : null}
      {view.status === "ready" ? (
        <>
          <Text style={type.caption}>
            {quantity
              ? `보유 ${quantity}주 기준 세전 금액입니다. 그때의 보유 수량과 다를 수 있습니다.`
              : "보유 수량을 알 수 없어 금액을 계산하지 못했습니다. 주당 금액만 참고하세요."}
          </Text>
          {hasUnknownPayDate(view.rows) ? (
            <Notice tone="caution">지급일 미상인 배당은 배당락일만 지났을 뿐 아직 지급되지 않았을 수 있습니다. 실제로 받았는지 확인한 뒤 수령일을 적어주세요.</Notice>
          ) : null}
          <View style={styles.list}>
            {view.rows.map((row, index) => (
              <View key={`${index}-${row.source}-${row.exDate}-${row.perShareAmount}`} style={[styles.row, index > 0 && styles.rowDivider]}>
                <View style={styles.rowMain}>
                  <Text style={[type.body, styles.tabular, row.payDate ? null : styles.unknown]}>
                    {row.payDate ? `지급일 ${row.payDate}` : "지급일 미상"}
                  </Text>
                  <Text style={[type.caption, styles.tabular]}>
                    {`배당락일 ${row.exDate} · 주당 ${row.perShareAmount} ${row.currency} · ${SOURCE_LABEL[row.source]}`}
                  </Text>
                  {row.grossTotal ? <Text style={[type.number, styles.tabular]}>{`세전 ${money(row.grossTotal)}`}</Text> : null}
                </View>
                <Button
                  label="채우기"
                  variant="secondary"
                  compact
                  accessibilityLabel={fillLabel(row)}
                  disabled={disabled || !row.grossTotal}
                  onPress={() => {
                    if (!row.grossTotal) return;
                    setApplied({ key: contextKey, row });
                    onApply({ ...row, grossTotal: row.grossTotal });
                  }}
                />
              </View>
            ))}
          </View>
        </>
      ) : null}
      {appliedRow ? (
        <Notice tone={appliedRow.payDate ? "plain" : "caution"}>
          {appliedRow.payDate
            ? `세전 배당금과 수령일(지급일 ${appliedRow.payDate})을 채웠습니다. 확인한 뒤 '기록 저장'을 눌러주세요.`
            : "세전 배당금을 채웠습니다. 지급일 미상이라 수령일을 비웠습니다 — 실제 지급일을 적어주세요."}
        </Notice>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  tabular: { fontVariant: ["tabular-nums"] },
  unknown: { color: colors.caution },
  list: {
    overflow: "hidden",
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  rowMain: { flex: 1, gap: 2 },
});
