import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "@/components/AppText";
import { FieldError } from "@/components/Field";
import { InfoTip } from "@/components/InfoTip";
import { colors, radius, spacing, touchTarget, type } from "@/styles/theme";

export type ChoiceOption<T extends string> = { value: T; label: string };

/**
 * 몇 개 중 하나를 고르는 칩 묶음(라디오). 선택지는 줄바꿈되며 칩 하나의 높이는 터치 최소 44.
 * 네이티브 선택 상자(Picker)는 새 의존성이 필요해 쓰지 않는다 — 선택지가 6개 이하인 곳에만 쓴다.
 */
export function ChoiceGroup<T extends string>({
  label,
  options,
  value,
  onChange,
  info,
  error,
  disabled,
}: {
  label: string;
  options: ChoiceOption<T>[];
  value: T;
  onChange: (next: T) => void;
  info?: string;
  error?: string | null;
  disabled?: boolean;
}) {
  return (
    <View style={styles.field}>
      <View style={styles.labelRow}>
        <Text style={styles.label}>{label}</Text>
        {info ? <InfoTip label={`${label} 설명`}>{info}</InfoTip> : null}
      </View>
      <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {options.map((option) => {
          const active = option.value === value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityLabel={`${label} ${option.label}`}
              accessibilityState={{ selected: active, checked: active, disabled: !!disabled }}
              aria-checked={active}
              disabled={disabled}
              onPress={() => onChange(option.value)}
              android_ripple={{ color: colors.ripple }}
              style={({ pressed }) => [styles.chip, active && styles.chipActive, pressed && !active && styles.chipPressed]}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive, disabled && !active && styles.chipTextDisabled]}>{option.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {error ? <FieldError message={error} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: spacing.sm },
  labelRow: { flexDirection: "row", alignItems: "center" },
  label: { ...type.label, color: colors.ink },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  chip: {
    minHeight: touchTarget,
    justifyContent: "center",
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    overflow: "hidden",
  },
  chipActive: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
  chipPressed: { backgroundColor: colors.surfaceMuted },
  chipText: { fontSize: 15, lineHeight: 20, fontWeight: "500", color: colors.ink },
  chipTextActive: { color: colors.primary, fontWeight: "600" },
  chipTextDisabled: { color: colors.inkMuted },
});
