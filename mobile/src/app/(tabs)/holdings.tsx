import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Text } from "@/components/AppText";
import { ApiError } from "@/api/client";
import { refreshForeignPrices, refreshHoldingPrices } from "@/api/prices";
import { AccountSwitcher } from "@/components/AccountSwitcher";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/Button";
import { Card, Rows } from "@/components/Card";
import { ChoiceGroup } from "@/components/Choice";
import { FxSummaryNotes, PnlBreakdownLine } from "@/components/MoneyParts";
import { EmptyHoldings } from "@/components/EmptyHoldings";
import { InfoTip } from "@/components/InfoTip";
import { FormError, ScreenTitle, StatusMessage } from "@/components/Parts";
import { PortfolioStatus } from "@/components/PortfolioStatus";
import { usePortfolioSummary } from "@/hooks/usePortfolioSummary";
import { notifyPortfolioChanged } from "@/storage/account";
import { handleUnauthorized } from "@/storage/session";
import { colors, spacing, type } from "@/styles/theme";
import type { CurrencyInfo, Holding } from "@/types";
import { formatKRWFull, formatPercent, formatSignedKRW, pnlArrow, pnlColor } from "@/utils/format";
import { baseCurrencyOf, formatDecimal, formatMoney, hasForeignHoldings, holdingCurrency, holdingFxNote, isForeignHolding } from "@/utils/money";

type DisplayMode = "base" | "original";

export default function HoldingsScreen() {
  const { summary, session, accounts, selectedAccountId, selectAccount, isLoading, error, refresh } = usePortfolioSummary();
  const holdings = summary?.holdings ?? [];
  const [priceBusy, setPriceBusy] = useState(false);
  const [priceResult, setPriceResult] = useState<{ accountId: string; ok: boolean; text: string } | null>(null);
  // 다른 계좌로 바꾸면 이전 계좌의 새로고침 결과 문구는 보이지 않는다.
  const shownPriceResult = priceResult && priceResult.accountId === selectedAccountId ? priceResult : null;
  // 기본은 원화. '원본 통화'는 종목마다 그 종목의 통화로 보인다(전체를 한 외화로 바꾸지 않는다). 외화 보유가 있을 때만 고를 수 있다.
  const [mode, setMode] = useState<DisplayMode>("base");
  const base = baseCurrencyOf(summary);
  const showToggle = hasForeignHoldings(summary);
  const shownMode: DisplayMode = showToggle ? mode : "base";

  // 웹 홈의 '시세 새로고침'과 같은 API(/api/prices → PATCH /api/holdings)로 이 계좌 종목의 현재가를 갱신한다.
  const refreshPrices = async () => {
    if (priceBusy || !session || !selectedAccountId || holdings.length === 0) return;
    const accountId = selectedAccountId;
    setPriceBusy(true);
    setPriceResult(null);
    try {
      // 원화 보유만 /api/prices → PATCH 로 저장한다. 외화 보유를 이 경로로 보내면 서버가 409 로 거절한다(옛 앱 보호).
      const domestic = holdings.filter((h) => !isForeignHolding(h, base));
      const foreign = holdings.filter((h) => isForeignHolding(h, base));
      const result = domestic.length
        ? await refreshHoldingPrices(
            session.token,
            accountId,
            domestic.map((h) => ({ id: h.id, code: h.code, currentPrice: h.currentPrice }))
          )
        : { prices: {}, failed: [] as string[] };
      // 외화 보유 현재가는 서버가 시세 출처에서 직접 받아 저장한다(플래그가 켜졌을 때만).
      let foreignText = "";
      let foreignLoaded = 0;
      if (foreign.length > 0) {
        if (summary?.foreignWritesEnabled) {
          try {
            const fr = await refreshForeignPrices(session.token, accountId);
            foreignLoaded = fr.updated;
            if (fr.failed.length > 0) foreignText = ` 해외 종목 ${fr.failed.length}개는 시세를 찾지 못했습니다.`;
          } catch (err) {
            if (err instanceof ApiError && err.status === 401) throw err;
            foreignText = " 해외 종목 시세는 불러오지 못했습니다.";
          }
        } else {
          foreignText = " 해외 종목 시세는 아직 새로고침할 수 없습니다.";
        }
      }
      const loaded = Object.keys(result.prices).length + foreignLoaded;
      if (loaded === 0) {
        setPriceResult({ accountId, ok: false, text: `시세를 불러오지 못했습니다. 잠시 뒤 다시 시도해주세요.${foreignText}` });
      } else {
        const failText = result.failed.length > 0 ? ` 종목코드 ${result.failed.join(", ")}는 시세를 찾지 못했습니다.` : "";
        setPriceResult({ accountId, ok: true, text: `${loaded}개 종목의 현재가를 새로 불러왔습니다.${failText}${foreignText}` });
        notifyPortfolioChanged();
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        if (await handleUnauthorized(session.token)) router.replace("/login");
        return;
      }
      setPriceResult({ accountId, ok: false, text: err instanceof Error ? err.message : "시세를 불러오지 못했습니다." });
    } finally {
      setPriceBusy(false);
    }
  };

  return (
    <AppShell refreshing={isLoading} onRefresh={refresh}>
      <ScreenTitle>자산</ScreenTitle>

      <AccountSwitcher accounts={accounts} selectedAccountId={selectedAccountId} onSelect={selectAccount} />

      {/* 종목이 있을 때만 보인다. 종목이 없는 계좌는 아래 빈 상태가 '종목 추가'를 한 번만 보인다(매수 기록은 종목이 생긴 뒤에) */}
      {holdings.length === 0 ? null : (
        <View style={styles.actions}>
          <Button label="매수 기록 추가" style={styles.action} onPress={() => router.push("/record-purchase")} />
          <Button label="종목 추가" variant="secondary" style={styles.action} onPress={() => router.push("/add-holding")} />
        </View>
      )}

      {summary ? null : <PortfolioStatus isLoading={isLoading} error={error} onRetry={refresh} />}
      {summary && holdings.length === 0 ? (
        <EmptyHoldings description="종목을 추가하면 평가금액·비중이 보입니다." />
      ) : null}

      {holdings.length > 0 ? (
        <View style={styles.priceBar}>
          <View style={styles.priceNote}>
            <Text style={type.caption}>현재가는 마지막 시세 기준</Text>
            <InfoTip label="현재가 기준 설명">
              현재가는 마지막으로 불러온 시세입니다. 시세를 한 번도 불러오지 않은 종목은 매수 기록 단가로 평가합니다.
            </InfoTip>
          </View>
          <Button label="시세 새로고침" variant="link" compact busy={priceBusy} busyLabel="불러오는 중" onPress={refreshPrices} />
        </View>
      ) : null}
      {summary ? <FxSummaryNotes summary={summary} /> : null}
      {showToggle ? (
        <ChoiceGroup<DisplayMode>
          label="표시 통화"
          info="원본 통화를 고르면 종목마다 그 종목의 통화(원화 종목은 원화, 해외 종목은 그 나라 통화)로 보입니다. 손익은 원화로 나누어 보입니다."
          options={[
            { value: "base", label: "원화" },
            { value: "original", label: "원본 통화" },
          ]}
          value={shownMode}
          onChange={setMode}
        />
      ) : null}
      {shownPriceResult ? (
        shownPriceResult.ok ? <StatusMessage>{shownPriceResult.text}</StatusMessage> : <FormError>{shownPriceResult.text}</FormError>
      ) : null}

      {holdings.length > 0 ? (
        <Card title={`종목 ${holdings.length}개`}>
          <Rows>
            {holdings.map((holding) => (
              <HoldingRow key={holding.id} holding={holding} base={base} mode={shownMode} currencies={summary?.currencies} />
            ))}
          </Rows>
        </Card>
      ) : null}
    </AppShell>
  );
}

function HoldingRow({ holding, base, mode, currencies }: { holding: Holding; base: string; mode: DisplayMode; currencies: CurrencyInfo[] | undefined }) {
  // 원가가 없거나 손익이 0이면 방향 색·화살표를 쓰지 않는다
  const hasCost = holding.totalCost > 0;
  const color = hasCost ? pnlColor(holding.profitLoss) : colors.inkMuted;
  const arrow = hasCost ? pnlArrow(holding.profitLoss) : "";
  if (!isForeignHolding(holding, base)) {
    return (
      <View style={styles.row}>
        <View style={styles.line}>
          <Text style={[type.body, styles.name]} numberOfLines={2}>
            {holding.name}
          </Text>
          <Text style={[type.number, styles.amount]}>{formatKRWFull(holding.currentValue)}</Text>
        </View>
        <View style={styles.line}>
          <Text style={[type.caption, styles.tabular, styles.meta]}>
            {holding.code} · {holding.category} · 비중 {holding.allocationPct.toFixed(1)}%
          </Text>
          <Text style={[type.label, styles.tabular, styles.amount, { color }]}>
            {hasCost ? `${arrow} ${formatSignedKRW(holding.profitLoss, true)} (${formatPercent(holding.profitLossPct)})`.trim() : "매수 기록 전"}
          </Text>
        </View>
      </View>
    );
  }
  // 외화 보유: 원화 값은 서버가 환산한 값, 원본 통화 값은 서버 Decimal 문자열 그대로 보인다(앱에서 계산하지 않는다).
  const code = holdingCurrency(holding, base);
  // 환율이 없으면 원화 평가·손익·수익률을 알 수 없다 — 0원·0% 로 그리지 않고 '환율 없음'·'손익 알 수 없음'으로 보인다.
  const included = holding.valuationIncluded !== false && holding.fxStatus !== "unavailable";
  const money = (value: string | null | undefined) => (value ? formatMoney(value, code, currencies, base) : "알 수 없음");
  const value =
    mode === "original" ? money(holding.currentValueOriginal) : included ? formatKRWFull(holding.currentValue) : "환율 없음";
  const fxNote = holdingFxNote(holding, base);
  const hasShares = holding.sharesDec != null;
  return (
    <View style={styles.row}>
      <View style={styles.line}>
        <Text style={[type.body, styles.name]} numberOfLines={2}>
          {holding.name}
        </Text>
        <Text style={[type.number, styles.amount]}>{value}</Text>
      </View>
      <View style={styles.line}>
        <Text style={[type.caption, styles.tabular, styles.meta]}>
          {included ? `${holding.code} · ${code} · 비중 ${holding.allocationPct.toFixed(1)}%` : `${holding.code} · ${code} · 원화 합계에서 뺌`}
        </Text>
        <Text style={[type.label, styles.tabular, styles.amount, { color: included ? color : colors.inkMuted }]}>
          {!hasCost && !holding.totalCostOriginal
            ? "매수 기록 전"
            : included
              ? `${arrow} ${formatSignedKRW(holding.profitLoss, true)} (${formatPercent(holding.profitLossPct)})`.trim()
              : "손익 알 수 없음"}
        </Text>
      </View>
      {hasShares ? (
        <Text style={[type.caption, styles.tabular]}>
          {`${formatDecimal(holding.sharesDec!)}주 · 현재가 ${money(holding.currentPriceOriginal)} · 평단 ${money(holding.avgPriceOriginal)}`}
        </Text>
      ) : null}
      {mode === "original" && included ? (
        <Text style={[type.caption, styles.tabular]}>{`원화 ${formatKRWFull(holding.currentValue)}`}</Text>
      ) : null}
      <PnlBreakdownLine pricePnL={holding.pricePnL} fxPnL={holding.fxPnL} feeOtherPnL={holding.feeOtherPnL} />
      {fxNote ? <Text style={[type.caption, styles.tabular]}>{fxNote}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  priceBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  priceNote: { flex: 1, flexDirection: "row", alignItems: "center" },
  action: { flexGrow: 1, flexBasis: 140 },
  row: { gap: spacing.xs, paddingVertical: spacing.md },
  // 이름·설명은 줄어들고(minWidth 0), 금액은 한 줄을 지킨다(flexShrink 0). 줄바꿈(wrap)으로 금액이 밀리지 않게 한다.
  line: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", columnGap: spacing.md },
  // 금액은 평소 한 줄(내용 폭), 글꼴 200%·억 단위 같은 극단에서는 최대 65% 상자 안에서 오른쪽 정렬로 줄바꿈한다. 이름·설명은 최소 35% 를 지킨다.
  name: { flexShrink: 1, minWidth: "35%", fontWeight: "600" },
  meta: { flexShrink: 1, minWidth: "35%" },
  amount: { flexShrink: 0, maxWidth: "65%", textAlign: "right" },
  tabular: { fontVariant: ["tabular-nums"] },
});
