import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "@/components/AppText";
import { fetchDistributions, saveDividendBatch, type Distribution } from "@/api/records";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { InfoTip } from "@/components/InfoTip";
import { FormError, Notice } from "@/components/Parts";
import { colors, radius, spacing, touchTarget, type } from "@/styles/theme";
import type { Holding } from "@/types";
import { formatKRWFull } from "@/utils/format";
import { todayString } from "@/utils/records";

/** 한 번에 보여 줄 최근 분배금 건수 — 월 분배 ETF 기준 1년치. */
const MAX_ROWS = 12;
/** 웹 자동조회가 남기는 메모와 같은 값 — 어느 쪽에서 가져와도 같은 기록으로 보인다. */
const AUTO_MEMO = "자동조회";

type Row = Distribution & { amount: number; recorded: boolean };

type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "empty" }
  | { status: "error"; message: string }
  | { status: "ready"; holdingId: string; rows: Row[]; checked: Set<string> };

/**
 * 분배금 자동 조회 — 웹 배당 화면의 '분배금 자동조회'와 같은 API(/api/market/etf-dividend → /api/dividends/batch)를 쓴다.
 * 고른 종목의 주당 분배금 이력에 현재 보유 수량을 곱해 미리 보여 주고, 사용자가 고른 건만 저장한다.
 * 웹과 다른 점: 저장 전에 목록을 보여 주고, 이미 기록이 있는 날짜는 기본으로 빼 둔다(직접 적은 세후 금액을 덮어쓰지 않게).
 * 분배금 이력은 국내 상장 ETF만 있다. 개별 주식은 '데이터 없음'으로 끝나므로 아래 직접 입력을 쓴다.
 */
export function DividendAutoFetch({
  holding,
  token,
  accountId,
  recordedDates,
  disabled,
  onSaved,
  onAuthError,
}: {
  holding: Holding | null;
  token: string | null;
  accountId: string | null;
  /** 이 종목에 이미 기록이 있는 날짜(YYYY-MM-DD) */
  recordedDates: Set<string>;
  disabled?: boolean;
  onSaved: (message: string) => Promise<void> | void;
  /** 401·404(계좌 없음)를 화면 공통 처리에 넘긴다. 처리했으면 true. */
  onAuthError: (err: unknown, sentToken: string) => Promise<boolean>;
}) {
  const [state, setState] = useState<State>({ status: "idle" });
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  const shares = holding?.shares ?? 0;
  // 다른 종목을 고르면 이전 종목의 미리보기는 보이지 않는다.
  const view: State = state.status === "ready" && state.holdingId !== holding?.id ? { status: "idle" } : state;

  const load = async () => {
    if (!holding || !token) return;
    setSaveError("");
    setState({ status: "loading" });
    try {
      const today = todayString();
      const list = (await fetchDistributions(token, holding.code))
        // 기준일이 아직 오지 않은 분배금은 '이미 받은 배당'이 아니다.
        .filter((d) => d.date <= today)
        .sort((a, b) => (a.date < b.date ? 1 : -1))
        .slice(0, MAX_ROWS);
      if (list.length === 0) {
        setState({ status: "empty" });
        return;
      }
      const rows = list.map((d) => ({ ...d, amount: Math.round(d.perShareAmount * shares), recorded: recordedDates.has(d.date) }));
      setState({
        status: "ready",
        holdingId: holding.id,
        rows,
        checked: new Set(rows.filter((r) => !r.recorded && r.amount > 0).map((r) => r.date)),
      });
    } catch (err) {
      if (await onAuthError(err, token)) {
        setState({ status: "idle" });
        return;
      }
      setState({ status: "error", message: err instanceof Error ? err.message : "분배금 이력을 불러오지 못했습니다." });
    }
  };

  const toggle = (date: string) => {
    setState((prev) => {
      if (prev.status !== "ready") return prev;
      const checked = new Set(prev.checked);
      if (checked.has(date)) checked.delete(date);
      else checked.add(date);
      return { ...prev, checked };
    });
  };

  const save = async () => {
    if (view.status !== "ready" || !holding || !token || !accountId || isSaving) return;
    const picked = view.rows.filter((r) => view.checked.has(r.date));
    if (picked.length === 0) {
      setSaveError("저장할 분배금을 하나 이상 골라주세요.");
      return;
    }
    setSaveError("");
    setIsSaving(true);
    try {
      const result = await saveDividendBatch(
        token,
        accountId,
        picked.map((r) => ({ holdingId: holding.id, amount: r.amount, date: r.date, memo: AUTO_MEMO }))
      );
      setState({ status: "idle" });
      // skipped: 같은 날 직접 입력한 다른 기록이 있어 서버가 건너뛴 건 — 조용히 넘기지 않고 알린다.
      const skippedText = result.skipped > 0 ? ` 같은 날 직접 적은 기록이 있어 ${result.skipped}건은 건너뛰었습니다 — 목록에서 확인해주세요.` : "";
      await onSaved(
        `${holding.name} 분배금 ${result.inserted + result.updated}건을 저장했습니다(새 기록 ${result.inserted}건, 덮어씀 ${result.updated}건).${skippedText}`
      );
    } catch (err) {
      if (await onAuthError(err, token)) return;
      setSaveError(err instanceof Error ? err.message : "분배금 기록을 저장하지 못했습니다.");
    } finally {
      setIsSaving(false);
    }
  };

  if (!holding) return null;

  return (
    <Card
      title="분배금 자동 조회"
      info={
        <InfoTip label="분배금 자동 조회 설명">
          ETF의 주당 분배금 이력에 지금 보유 수량을 곱한 세전 참고값입니다. 실제 입금액(세후)이나 그때 보유 수량과 다를 수 있습니다. 개별 주식은 조회되지 않습니다.
        </InfoTip>
      }
    >
      {shares > 0 ? (
        <Button
          label={view.status === "ready" ? `${holding.name} 분배금 다시 조회` : `${holding.name} 분배금 조회`}
          variant="secondary"
          busy={view.status === "loading"}
          busyLabel="조회 중"
          disabled={disabled || isSaving}
          onPress={load}
        />
      ) : (
        <Notice>보유 수량이 0주라 금액을 계산할 수 없습니다. 매수 기록을 먼저 남기거나 아래에 직접 적어주세요.</Notice>
      )}
      {view.status === "empty" ? <Notice>이 종목의 분배금 이력이 없습니다. 아래에 직접 적어주세요.</Notice> : null}
      {view.status === "error" ? <FormError>{view.message}</FormError> : null}
      {view.status === "ready" ? (
        <>
          <Text style={[type.caption, styles.tabular]}>{`최근 ${view.rows.length}건 · 보유 ${shares.toLocaleString("ko-KR")}주 기준`}</Text>
          <View style={styles.list}>
            {view.rows.map((row, index) => {
              const checked = view.checked.has(row.date);
              return (
                <Pressable
                  key={row.date}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked }}
                  aria-checked={checked}
                  accessibilityLabel={`${row.date} 분배금 ${formatKRWFull(row.amount)}${row.recorded ? ", 이미 기록 있음" : ""}`}
                  onPress={() => toggle(row.date)}
                  android_ripple={{ color: colors.ripple }}
                  style={({ pressed }) => [styles.row, index > 0 && styles.rowDivider, checked && styles.rowChecked, pressed && !checked && styles.rowPressed]}
                >
                  <View style={[styles.box, checked && styles.boxChecked]}>{checked ? <Text style={styles.check}>✓</Text> : null}</View>
                  <View style={styles.rowMain}>
                    <Text style={[type.body, styles.tabular]}>{row.date}</Text>
                    <Text style={[type.caption, styles.tabular]}>
                      {`주당 ${formatKRWFull(row.perShareAmount)}${row.recorded ? " · 이미 기록 있음(고르면 덮어씀)" : ""}`}
                    </Text>
                  </View>
                  <Text style={type.number}>{formatKRWFull(row.amount)}</Text>
                </Pressable>
              );
            })}
          </View>
          {saveError ? <FormError>{saveError}</FormError> : null}
          <Button
            label={`고른 ${view.checked.size}건 저장`}
            busy={isSaving}
            busyLabel="저장 중"
            disabled={disabled}
            onPress={save}
          />
        </>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  tabular: { fontVariant: ["tabular-nums"] },
  list: {
    overflow: "hidden",
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  row: {
    minHeight: touchTarget + 4,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  rowChecked: { backgroundColor: colors.primarySoft },
  rowPressed: { backgroundColor: colors.surfaceMuted },
  rowMain: { flex: 1, gap: 2 },
  box: {
    width: 20,
    height: 20,
    borderRadius: radius.sm / 2,
    borderWidth: 2,
    borderColor: colors.lineStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  boxChecked: { borderColor: colors.primary, backgroundColor: colors.primary },
  check: { color: colors.onPrimary, fontSize: 13, lineHeight: 16, fontWeight: "700" },
});
