import { useState, type Ref } from "react";
import { AccessibilityInfo, Platform, StyleSheet, View } from "react-native";
import { Text } from "@/components/AppText";
import { fetchUsDividendSuggestions, type UsDividendSuggestion } from "@/api/records";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { InfoTip } from "@/components/InfoTip";
import { FormError, Notice } from "@/components/Parts";
import { colors, radius, spacing, type } from "@/styles/theme";
import type { CurrencyInfo, Holding } from "@/types";
import {
  appliedMessage,
  fillLabel,
  hasUnknownPayDate,
  LatestRequest,
  runSuggestLoad,
  suggestContextKey,
  suggestRowLines,
  unitPriceCurrencies,
} from "@/utils/dividend-suggest";
import { formatMoney } from "@/utils/money";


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
  appliedRef,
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
  /** 채움 안내 영역 — 화면이 채운 뒤 이 위치를 재서 스크롤한다 */
  appliedRef?: Ref<View>;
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
    setApplied(null);
    setState({ status: "loading", key });
    // 순번 확인·인증 오류 처리는 runSuggestLoad(순수 함수, 테스트 대상)가 한다 — 최신 요청의 결과만 여기로 온다.
    await runSuggestLoad(
      requests,
      () => fetchUsDividendSuggestions(token, { symbol: holding.code, currency: currencyCode, minorUnit, quantity }),
      (err) => onAuthError(err, token),
      (outcome) => setState(outcome.status === "idle" ? { status: "idle" } : { ...outcome, key })
    );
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
            {view.rows.map((row, index) => {
              // 날짜는 각자 짧은 한 줄(좁은 화면에서 하이픈 뒤에서 꺾이지 않게) — suggestRowLines
              // 주당 금액도 세전 금액과 같은 통화 표시 함수로(같은 행에 '0.27 USD' 와 '$2.70' 이 섞이지 않게). 소수 자릿수는 넓혀 넘긴다.
              const perShare = formatMoney(row.perShareAmount, row.currency, unitPriceCurrencies(currencies, row.currency, row.perShareAmount), base);
              const lines = suggestRowLines(row, perShare);
              return (
              <View key={`${index}-${row.source}-${row.exDate}-${row.perShareAmount}`} style={[styles.row, index > 0 && styles.rowDivider]}>
                <View style={styles.rowMain}>
                  <Text style={[type.body, styles.tabular, row.payDate ? null : styles.unknown]}>{lines.when}</Text>
                  <Text style={[type.caption, styles.tabular]}>{lines.exDate}</Text>
                  <Text style={[type.caption, styles.tabular]}>{lines.detail}</Text>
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
                    // iOS 는 라이브 영역을 읽지 않는다 — 채움 안내를 직접 읽힌다(Android·웹은 아래 라이브 영역이 읽는다)
                    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(appliedMessage(row.payDate));
                  }}
                />
              </View>
              );
            })}
          </View>
        </>
      ) : null}
      {/* 채움 안내: 라이브 영역은 채우기 전부터 둔다(나중에 붙인 영역은 낭독기가 놓칠 수 있다). 비어 있을 때는 자리를 차지하지 않게 숨긴다. */}
      <View ref={appliedRef} style={appliedRow ? null : styles.hiddenLive}>
        <Text accessibilityLiveRegion="polite" aria-live="polite" style={[type.caption, appliedRow && !appliedRow.payDate ? styles.unknown : null]}>
          {appliedRow ? appliedMessage(appliedRow.payDate) : ""}
        </Text>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  tabular: { fontVariant: ["tabular-nums"] },
  unknown: { color: colors.caution },
  hiddenLive: { position: "absolute", width: 1, height: 1, overflow: "hidden", opacity: 0 },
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
