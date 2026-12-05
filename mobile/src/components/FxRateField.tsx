import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ApiError } from "@/api/client";
import { fetchFxRateOnDate } from "@/api/fx";
import { Button } from "@/components/Button";
import { TextField } from "@/components/Field";
import { FormError, Notice } from "@/components/Parts";
import { spacing } from "@/styles/theme";
import { validateDate } from "@/utils/records";

export type FxSource = "user" | "naver_daily";

/**
 * 거래(지급) 당시 환율 입력칸 + '그날 고시 불러오기'.
 * - 불러오면 그날 고시 값을 칸에 넣고 출처를 naver_daily 로 둔다. 사용자가 고치면 출처는 user.
 * - 그날 고시가 없으면(404) 가장 가까운 이전 고시일을 참고로만 보여 주고 칸에는 아무것도 넣지 않는다(자동 입력 금지).
 * - 불러온 뒤 날짜·통화가 바뀌면 화면(부모)이 불러온 값과 출처를 지운다(clearLoadedFx). 이 칸은 날짜·통화마다 key 로 새로 그려져
 *   이전 날짜의 안내 문구도 남지 않는다. 직접 적은 값의 출처는 user(서버 fx_source 값).
 * - 선택 입력이다. 비워 두면 서버는 환율 손익을 '알 수 없음'으로 둔다.
 */
export function FxRateField({
  label,
  currency,
  date,
  token,
  value,
  source,
  onChange,
  error,
  onAuthError,
}: {
  label: string;
  currency: string;
  date: string;
  token: string | null;
  value: string;
  source: FxSource;
  onChange: (next: string, source: FxSource) => void;
  error?: string | null;
  onAuthError: (err: unknown, sentToken: string) => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "plain" | "caution"; text: string } | null>(null);
  const [loadError, setLoadError] = useState("");
  // 날짜·통화가 바뀌면 이 칸은 key 로 새로 그려진다. 그 전에 보낸 요청의 응답이 늦게 와도 새 날짜 칸에 넣지 않는다.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = async () => {
    if (!token || busy) return;
    setNote(null);
    setLoadError("");
    const dateError = validateDate(date);
    if (dateError) {
      setLoadError(`날짜를 먼저 확인해주세요. ${dateError}`);
      return;
    }
    setBusy(true);
    try {
      const result = await fetchFxRateOnDate(token, currency, date.trim());
      if (!alive.current) return;
      if (result.status === "found") {
        onChange(result.rate, "naver_daily");
        setNote({
          tone: result.provisional ? "caution" : "plain",
          text: result.provisional
            ? `${result.rateDate} 고시 값을 넣었습니다. 오늘 고시는 바뀔 수 있습니다.`
            : `${result.rateDate} 고시 값을 넣었습니다.`,
        });
      } else {
        // 앞서 불러온(다른 날짜의) 고시 값이 칸에 남아 그 날짜 값처럼 저장되지 않게 지운다. 직접 적은 값은 그대로 둔다.
        if (source === "naver_daily") onChange("", "user");
        setNote({
          tone: "caution",
          text: result.nearestPreviousDate
            ? `${result.date}에는 고시 환율이 없습니다(주말·휴일 등). 가장 가까운 이전 고시일은 ${result.nearestPreviousDate}입니다 — 참고만 하고 자동으로 넣지 않습니다.`
            : `${result.date}에는 고시 환율이 없습니다(주말·휴일 등). 다른 날짜의 값을 대신 넣지 않습니다.`,
        });
      }
    } catch (err) {
      if (!alive.current || (await onAuthError(err, token))) return;
      setLoadError(err instanceof ApiError || err instanceof Error ? err.message : "환율을 불러오지 못했습니다.");
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <View style={styles.wrap}>
      <TextField
        label={label}
        info={`${currency} 1 단위가 몇 원이었는지 적습니다. 모르면 비워 두세요 — 환율 손익이 '알 수 없음'으로 보입니다.`}
        inputMode="decimal"
        keyboardType="decimal-pad"
        placeholder="선택, 예: 1385.2"
        value={value}
        onChangeText={(text) => {
          setNote(null);
          onChange(text, "user");
        }}
        error={error}
        helper={value && source === "naver_daily" ? "출처: 그날 고시(불러옴)" : undefined}
      />
      <Button label="그날 고시 불러오기" variant="secondary" compact busy={busy} busyLabel="불러오는 중" onPress={load} />
      {note ? <Notice tone={note.tone}>{note.text}</Notice> : null}
      {loadError ? <FormError>{loadError}</FormError> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.sm },
});
