import { Stack, router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { deleteIncomeSource, saveIncomeSource, type IncomeSourceInput } from "@/api/pension";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/Button";
import { ChoiceGroup, type ChoiceOption } from "@/components/Choice";
import { TextField } from "@/components/Field";
import { EmojiLine } from "@/components/InfoTip";
import { FormError } from "@/components/Parts";
import { PortfolioStatus } from "@/components/PortfolioStatus";
import { useRetirementPlan } from "@/hooks/useRetirementPlan";
import { notifyPensionChanged } from "@/storage/pension";
import { loadSession } from "@/storage/session";
import type { IncomeSource } from "@/types";
import { confirmDestructive } from "@/utils/confirm";
import { PENSION_MAX_AMOUNT, parseOptionalInt, redirectIfUnauthorized } from "@/utils/pension";

type Member = IncomeSourceInput["member"];
type SourceType = IncomeSourceInput["sourceType"];

const MEMBER_OPTIONS: ChoiceOption<Member>[] = [
  { value: "self", label: "본인" },
  { value: "spouse", label: "배우자" },
];
const TYPE_OPTIONS: ChoiceOption<SourceType>[] = [
  { value: "national_pension", label: "국민연금" },
  { value: "retirement_pension", label: "퇴직연금" },
  { value: "pension_insurance", label: "연금보험" },
];

type Form = { member: Member; sourceType: SourceType; label: string; monthlyAmount: string; startAge: string; endAge: string };
type Errors = Partial<Record<"monthlyAmount" | "startAge" | "endAge", string>>;

const EMPTY_FORM: Form = { member: "self", sourceType: "national_pension", label: "", monthlyAmount: "", startAge: "", endAge: "" };

function toForm(source: IncomeSource): Form {
  return {
    member: source.member === "spouse" ? "spouse" : "self",
    sourceType: TYPE_OPTIONS.some((o) => o.value === source.sourceType) ? (source.sourceType as SourceType) : "national_pension",
    label: source.label ?? "",
    monthlyAmount: String(source.monthlyAmount),
    startAge: String(source.startAge),
    endAge: source.endAge === null ? "" : String(source.endAge),
  };
}

/**
 * 연금 소득원 추가·수정 — 국민연금공단·통합연금포털에서 조회한 예상 수령액을 옮겨 적는다(웹과 같은 /api/pension/income-sources).
 * ?id= 가 있으면 그 항목을 고치고 삭제할 수 있다.
 */
export default function PensionSourceScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { plan, isLoading, error, refresh } = useRetirementPlan();
  const source = id && plan ? plan.sources.find((item) => item.id === id) : undefined;

  return (
    <AppShell refreshing={isLoading} onRefresh={refresh}>
      <Stack.Screen options={{ title: id ? "연금 소득원 수정" : "연금 소득원 추가" }} />
      {!plan ? (
        <PortfolioStatus isLoading={isLoading} error={error} onRetry={refresh} />
      ) : id && !source ? (
        <FormError>이 소득원을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.</FormError>
      ) : (
        <SourceForm key={source?.id ?? "new"} source={source} />
      )}
    </AppShell>
  );
}

function SourceForm({ source }: { source: IncomeSource | undefined }) {
  const [form, setForm] = useState<Form>(source ? toForm(source) : EMPTY_FORM);
  const [errors, setErrors] = useState<Errors>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (key in errors) setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const finish = () => {
    notifyPensionChanged();
    if (router.canGoBack()) router.back();
    else router.replace("/retirement");
  };

  const save = async () => {
    if (busy) return;
    setError("");
    const monthlyAmount = parseOptionalInt(form.monthlyAmount, 0, PENSION_MAX_AMOUNT);
    const startAge = parseOptionalInt(form.startAge, 40, 100);
    const endAge = parseOptionalInt(form.endAge, 40, 120);
    const found: Errors = {};
    if (typeof monthlyAmount !== "number") found.monthlyAmount = form.monthlyAmount.trim() ? "예상 월 수령액은 0 이상의 정수(원)로 입력해주세요." : "예상 월 수령액을 입력해주세요.";
    if (typeof startAge !== "number") found.startAge = form.startAge.trim() ? "수령 개시 나이는 40~100세 사이로 입력해주세요." : "수령 개시 나이를 입력해주세요.";
    if (endAge === undefined || (typeof endAge === "number" && typeof startAge === "number" && endAge < startAge)) {
      found.endAge = "수령 종료 나이는 개시 나이 이상 120세 이하로 입력해주세요.";
    }
    setErrors(found);
    if (Object.keys(found).length > 0 || typeof monthlyAmount !== "number" || typeof startAge !== "number" || endAge === undefined) return;

    const session = await loadSession();
    if (!session) return;
    setBusy("save");
    try {
      await saveIncomeSource(
        session.token,
        {
          member: form.member,
          sourceType: form.sourceType,
          label: form.label.trim() || null,
          monthlyAmount,
          startAge,
          endAge,
          memo: source?.memo ?? null,
        },
        source?.id
      );
      finish();
    } catch (err) {
      if (await redirectIfUnauthorized(err, session.token)) return;
      setError(err instanceof Error ? err.message : "연금 소득원을 저장하지 못했습니다.");
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (busy || !source) return;
    const session = await loadSession();
    if (!session) return;
    setError("");
    setBusy("delete");
    try {
      await deleteIncomeSource(session.token, source.id);
      finish();
    } catch (err) {
      if (await redirectIfUnauthorized(err, session.token)) return;
      setError(err instanceof Error ? err.message : "연금 소득원을 삭제하지 못했습니다.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <EmojiLine emoji="💰" size="sm">국민연금공단·통합연금포털의 예상 수령액을 옮겨 적습니다.</EmojiLine>

      <ChoiceGroup label="받는 사람" options={MEMBER_OPTIONS} value={form.member} onChange={(next) => set("member", next)} />
      <ChoiceGroup label="연금 종류" options={TYPE_OPTIONS} value={form.sourceType} onChange={(next) => set("sourceType", next)} />
      <TextField
        label="이름(선택)"
        maxLength={50}
        placeholder="예: 회사 퇴직연금"
        value={form.label}
        onChangeText={(text) => set("label", text)}
      />
      <TextField
        label="예상 월 수령액(원)"
        info="세금을 떼기 전, 지금 물가 기준 금액을 적습니다."
        inputMode="numeric"
        keyboardType="number-pad"
        placeholder="예: 1200000"
        value={form.monthlyAmount}
        onChangeText={(text) => set("monthlyAmount", text)}
        error={errors.monthlyAmount}
      />
      <TextField
        label="수령 개시 나이"
        inputMode="numeric"
        keyboardType="number-pad"
        maxLength={3}
        placeholder="예: 65"
        value={form.startAge}
        onChangeText={(text) => set("startAge", text)}
        error={errors.startAge}
      />
      <TextField
        label="수령 종료 나이(선택)"
        helper="평생 받는 연금이면 비워 둡니다."
        inputMode="numeric"
        keyboardType="number-pad"
        maxLength={3}
        value={form.endAge}
        onChangeText={(text) => set("endAge", text)}
        error={errors.endAge}
      />

      {error ? <FormError>{error}</FormError> : null}
      <Button label={source ? "수정 저장" : "소득원 추가"} busy={busy === "save"} busyLabel="저장 중" disabled={busy === "delete"} onPress={save} />
      {source ? (
        <Button
          label="이 소득원 삭제"
          variant="secondary"
          busy={busy === "delete"}
          busyLabel="삭제 중"
          disabled={busy === "save"}
          onPress={() =>
            confirmDestructive({
              title: "소득원 삭제",
              message: "이 연금 소득원을 삭제할까요? 은퇴 현금흐름 계산에서 빠집니다.",
              confirmText: "삭제",
              onConfirm: () => void remove(),
            })
          }
        />
      ) : null}
    </>
  );
}
