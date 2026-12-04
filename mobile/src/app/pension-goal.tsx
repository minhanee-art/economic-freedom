import { useState } from "react";
import { saveRetirementGoal } from "@/api/pension";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { ChoiceGroup, type ChoiceOption } from "@/components/Choice";
import { TextField } from "@/components/Field";
import { EmojiLine } from "@/components/InfoTip";
import { FormError, Notice, StatusMessage } from "@/components/Parts";
import { PortfolioStatus } from "@/components/PortfolioStatus";
import { useRetirementPlan } from "@/hooks/useRetirementPlan";
import { notifyPensionChanged } from "@/storage/pension";
import { loadSession } from "@/storage/session";
import type { RetirementGoal, RetirementPlan } from "@/types";
import { PENSION_MAX_AMOUNT, parseOptionalInt, parseOptionalNumber, redirectIfUnauthorized } from "@/utils/pension";

type Bracket = "" | "low" | "high";

type Form = {
  targetMonthly: string;
  retirementAge: string;
  birthYear: string;
  expectedReturnPct: string;
  salaryBracket: Bracket;
  spouseBirthYear: string;
  spouseSalaryBracket: Bracket;
};

type Errors = Partial<Record<"targetMonthly" | "retirementAge" | "birthYear" | "expectedReturnPct" | "spouseBirthYear", string>>;

// 구간 이름만 둔다(공제율 숫자는 서버 계산값으로만 보인다). 웹 src/lib/pension-rules.ts 의 구간 설명과 같은 기준.
const BRACKET_OPTIONS: ChoiceOption<Bracket>[] = [
  { value: "", label: "미입력" },
  { value: "low", label: "5,500만원 이하" },
  { value: "high", label: "5,500만원 초과" },
];
const BRACKET_INFO = "세액공제율을 정하는 총급여 구간입니다. 근로소득 없이 종합소득만 있으면 4,500만원 이하일 때 '이하'를 고릅니다. 고르지 않으면 낮은 공제율로 계산합니다.";

const toText = (value: number | null) => (value === null ? "" : String(value));

function toForm(goal: RetirementGoal): Form {
  return {
    targetMonthly: toText(goal.targetMonthly),
    retirementAge: toText(goal.retirementAge),
    birthYear: toText(goal.birthYear),
    expectedReturnPct: toText(goal.expectedReturnPct),
    salaryBracket: goal.salaryBracket ?? "",
    spouseBirthYear: toText(goal.spouseBirthYear),
    spouseSalaryBracket: goal.spouseSalaryBracket ?? "",
  };
}

/** 은퇴 목표 입력 — 웹 연금 설계의 '은퇴 목표'·'본인 총급여 구간'과 같은 항목을 같은 API(PATCH /api/pension/goal)로 저장한다. */
export default function PensionGoalScreen() {
  const { plan, isLoading, error, refresh } = useRetirementPlan();
  return (
    <AppShell refreshing={isLoading} onRefresh={refresh}>
      {plan ? <GoalForm plan={plan} /> : <PortfolioStatus isLoading={isLoading} error={error} onRetry={refresh} />}
    </AppShell>
  );
}

function GoalForm({ plan }: { plan: RetirementPlan }) {
  const { goal } = plan;
  // 사용자가 고치기 전에는 저장된 값을 그대로 보인다.
  const [draft, setDraft] = useState<Form | null>(null);
  const form = draft ?? toForm(goal);
  const hasSpouseData =
    goal.spouseBirthYear !== null ||
    goal.spouseSalaryBracket !== null ||
    plan.accounts.some((a) => a.ownerType === "spouse") ||
    plan.sources.some((s) => s.member === "spouse");
  const [spouseOpened, setSpouseOpened] = useState(false);
  const spouseOpen = hasSpouseData || spouseOpened;
  const [errors, setErrors] = useState<Errors>({});
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setDraft({ ...form, [key]: value });
    setDone("");
    if (key in errors) setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const year = new Date().getFullYear();
  const ageHint = (text: string) => {
    const n = parseOptionalInt(text, year - 110, year);
    return typeof n === "number" ? `올해 ${year - n}세` : "4자리 연도, 예: 1980";
  };

  const save = async () => {
    if (isSaving) return;
    setDone("");
    setError("");
    const targetMonthly = parseOptionalInt(form.targetMonthly, 0, PENSION_MAX_AMOUNT);
    const retirementAge = parseOptionalInt(form.retirementAge, 30, 100);
    const birthYear = parseOptionalInt(form.birthYear, year - 110, year);
    const expectedReturnPct = parseOptionalNumber(form.expectedReturnPct, -10, 20);
    const spouseBirthYear = parseOptionalInt(form.spouseBirthYear, year - 110, year);
    const found: Errors = {};
    if (targetMonthly === undefined) found.targetMonthly = "목표 월 생활비는 0 이상의 정수(원)로 입력해주세요.";
    if (retirementAge === undefined) found.retirementAge = "은퇴 나이는 30~100세 사이로 입력해주세요.";
    if (birthYear === undefined) found.birthYear = "출생연도를 4자리로 입력해주세요.";
    if (expectedReturnPct === undefined) found.expectedReturnPct = "기대수익률은 -10~20% 사이로 입력해주세요.";
    if (spouseOpen && spouseBirthYear === undefined) found.spouseBirthYear = "배우자 출생연도를 4자리로 입력해주세요.";
    setErrors(found);
    if (
      targetMonthly === undefined ||
      retirementAge === undefined ||
      birthYear === undefined ||
      expectedReturnPct === undefined ||
      (spouseOpen && spouseBirthYear === undefined)
    ) {
      return;
    }

    const session = await loadSession();
    if (!session) return;
    setIsSaving(true);
    try {
      const saved = await saveRetirementGoal(session.token, {
        targetMonthly,
        retirementAge,
        birthYear,
        expectedReturnPct,
        salaryBracket: form.salaryBracket || null,
        // 배우자 칸을 열지 않았으면 배우자 항목은 보내지 않는다(서버는 보낸 항목만 바꾼다).
        ...(spouseOpen && spouseBirthYear !== undefined
          ? { spouseBirthYear, spouseSalaryBracket: form.spouseSalaryBracket || null }
          : {}),
      });
      setDraft(toForm(saved));
      setDone("은퇴 목표를 저장했습니다.");
      notifyPensionChanged();
    } catch (err) {
      if (await redirectIfUnauthorized(err, session.token)) return;
      setError(err instanceof Error ? err.message : "은퇴 목표를 저장하지 못했습니다.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <EmojiLine emoji="🌴" size="sm">목표 생활비·은퇴 나이·출생연도를 넣으면 은퇴 현금흐름을 계산합니다.</EmojiLine>

      <TextField
        label="목표 월 생활비(원)"
        inputMode="numeric"
        keyboardType="number-pad"
        placeholder="예: 3000000"
        value={form.targetMonthly}
        onChangeText={(text) => set("targetMonthly", text)}
        error={errors.targetMonthly}
      />
      <TextField
        label="은퇴 나이"
        inputMode="numeric"
        keyboardType="number-pad"
        maxLength={3}
        placeholder="예: 60"
        value={form.retirementAge}
        onChangeText={(text) => set("retirementAge", text)}
        error={errors.retirementAge}
      />
      <TextField
        label="출생연도"
        inputMode="numeric"
        keyboardType="number-pad"
        maxLength={4}
        placeholder="예: 1980"
        helper={ageHint(form.birthYear)}
        value={form.birthYear}
        onChangeText={(text) => set("birthYear", text)}
        error={errors.birthYear}
      />
      <TextField
        label="연 기대수익률(%)"
        info="연금계좌 평가액이 은퇴 때까지 매년 이만큼 늘어난다고 가정합니다. 비워 두면 0%로 계산합니다."
        inputMode="decimal"
        keyboardType="numbers-and-punctuation"
        maxLength={6}
        placeholder="예: 4"
        value={form.expectedReturnPct}
        onChangeText={(text) => set("expectedReturnPct", text)}
        error={errors.expectedReturnPct}
      />
      <ChoiceGroup
        label="본인 총급여 구간"
        info={BRACKET_INFO}
        options={BRACKET_OPTIONS}
        value={form.salaryBracket}
        onChange={(next) => set("salaryBracket", next)}
      />

      {spouseOpen ? (
        <Card title="배우자 정보">
          <TextField
            label="배우자 출생연도"
            inputMode="numeric"
            keyboardType="number-pad"
            maxLength={4}
            helper={ageHint(form.spouseBirthYear)}
            value={form.spouseBirthYear}
            onChangeText={(text) => set("spouseBirthYear", text)}
            error={errors.spouseBirthYear}
          />
          <ChoiceGroup
            label="배우자 총급여 구간"
            info={BRACKET_INFO}
            options={BRACKET_OPTIONS}
            value={form.spouseSalaryBracket}
            onChange={(next) => set("spouseSalaryBracket", next)}
          />
          <Notice>칸을 비우고 저장하면 배우자 출생연도·총급여 구간이 지워집니다.</Notice>
        </Card>
      ) : (
        <Button label="배우자 정보 추가" variant="secondary" compact onPress={() => setSpouseOpened(true)} />
      )}

      {error ? <FormError>{error}</FormError> : null}
      {done ? <StatusMessage>{done}</StatusMessage> : null}
      <Button label="목표 저장" busy={isSaving} busyLabel="저장 중" onPress={save} />
    </>
  );
}
