"use client";

import { useConfirmDialog } from "@/components/dashboard/confirm-dialog";
import { EmojiLine, EmojiList } from "@/components/ui/info-tip";
import { useState } from "react";
import type { IncomeSourceRow } from "@/lib/pension-data";
import {
  FAMILY_MEMBER_LABELS,
  INCOME_SOURCE_LABELS,
  type FamilyMember,
  type IncomeSourceType,
} from "@/lib/pension-planning";
import { formatKRWFull } from "@/lib/utils";
import { IntegerFieldError, formatIntegerInput, integerFieldError, parseIntegerInput } from "@/components/portfolio/integer-input";
import { Field, SectionCard, inputClass, primaryButtonClass, secondaryButtonClass, sendJson } from "./ui";

type FormState = {
  member: FamilyMember;
  sourceType: IncomeSourceType;
  label: string;
  monthlyAmount: string;
  startAge: string;
  endAge: string;
};

const EMPTY_FORM: FormState = {
  member: "self",
  sourceType: "national_pension",
  label: "",
  monthlyAmount: "",
  startAge: "65",
  endAge: "",
};

interface Props {
  sources: IncomeSourceRow[];
  onChange: (sources: IncomeSourceRow[]) => void;
  /** false면 배우자 목록 블록을 그리지 않는다(배우자 데이터가 없고 배우자 정보를 추가하지 않은 경우). 구성원 선택지는 그대로 둔다 */
  showSpouse: boolean;
}

export function IncomeSourcesSection({ sources, onChange, showSpouse }: Props) {
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const { confirm, dialog } = useConfirmDialog();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState("");

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));

  // 월 수령액은 원 단위 정수 — "1000.50" 을 붙여 넣으면 값을 그대로 두고 칸 아래 오류로 저장을 막는다
  const monthlyAmountError = integerFieldError("예상 월 수령액", form.monthlyAmount);
  // 나이도 정수 — "65.5" 를 넣으면 값을 그대로 두고 칸 아래 오류로 저장을 막는다(쉼표 묶음 없음)
  const startAgeError = integerFieldError("수령 개시 나이", form.startAge);
  const endAgeError = integerFieldError("종료 나이", form.endAge);
  const hasFieldError = monthlyAmountError !== null || startAgeError !== null || endAgeError !== null;

  const submit = async () => {
    if (hasFieldError) return;
    const monthlyAmount = parseIntegerInput(form.monthlyAmount);
    const startAge = parseIntegerInput(form.startAge);
    const endAge = parseIntegerInput(form.endAge);
    const body = {
      member: form.member,
      sourceType: form.sourceType,
      label: form.label,
      monthlyAmount,
      startAge,
      endAge,
    };
    if (!monthlyAmount) {
      setError("월 수령액을 입력해 주세요.");
      return;
    }
    setIsSaving(true);
    setError("");
    try {
      if (editingId) {
        const data = await sendJson<{ source: IncomeSourceRow }>(`/api/pension/income-sources/${editingId}`, "PATCH", body);
        onChange(sources.map((s) => (s.id === editingId ? data.source : s)));
      } else {
        const data = await sendJson<{ source: IncomeSourceRow }>("/api/pension/income-sources", "POST", body);
        onChange([...sources, data.source]);
      }
      setForm(EMPTY_FORM);
      setEditingId(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setIsSaving(false);
    }
  };

  const edit = (source: IncomeSourceRow) => {
    setEditingId(source.id);
    setForm({
      member: source.member,
      sourceType: source.source_type,
      label: source.label ?? "",
      monthlyAmount: formatIntegerInput(String(source.monthly_amount)),
      startAge: String(source.start_age),
      endAge: source.end_age === null ? "" : String(source.end_age),
    });
  };

  const remove = async (id: string) => {
    const ok = await confirm({ title: "이 항목을 삭제할까요?", body: "연금 소득원 목록과 은퇴 현금흐름 계산에서 빠집니다.", confirmLabel: "항목 삭제" });
    if (!ok) return;
    try {
      await sendJson(`/api/pension/income-sources/${id}`, "DELETE");
      onChange(sources.filter((s) => s.id !== id));
      if (editingId === id) {
        setEditingId(null);
        setForm(EMPTY_FORM);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <SectionCard
      title="국민연금·퇴직연금·연금보험"
      description="국민연금공단 '내 연금 알아보기'와 금융감독원 통합연금포털의 조회값을 옮겨 적으세요."
    >
      <EmojiList className="text-xs text-zinc-500 dark:text-zinc-400">
        <EmojiLine emoji="🔎">
          조회처:{" "}
          <a href="https://www.nps.or.kr" target="_blank" rel="noreferrer" className="text-indigo-500 underline dark:text-indigo-300">
            국민연금공단
          </a>{" "}
          ·{" "}
          <a href="https://100lifeplan.fss.or.kr" target="_blank" rel="noreferrer" className="text-indigo-500 underline dark:text-indigo-300">
            통합연금포털
          </a>
        </EmojiLine>
        <EmojiLine emoji="⚠️">앱에 등록한 DC·IRP·연금저축 계좌는 따로 계산하니 여기에 중복해 적지 마세요.</EmojiLine>
      </EmojiList>
      {((showSpouse ? ["self", "spouse"] : ["self"]) as FamilyMember[]).map((member) => {
        const items = sources.filter((s) => s.member === member);
        return (
          <div key={member} className="space-y-1">
            <p className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">{FAMILY_MEMBER_LABELS[member]}</p>
            {items.length === 0 ? (
              <p className="text-xs text-zinc-500 dark:text-zinc-400">입력한 항목이 없습니다.</p>
            ) : (
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {items.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div>
                      <p className="text-sm font-medium">
                        {INCOME_SOURCE_LABELS[s.source_type]}
                        {s.label && <span className="text-zinc-500 dark:text-zinc-400"> · {s.label}</span>}
                      </p>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        월 {formatKRWFull(s.monthly_amount)} · {s.start_age}세부터
                        {s.end_age === null ? " 종신" : ` ${s.end_age}세까지`}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <button onClick={() => edit(s)} className={secondaryButtonClass}>
                        수정
                      </button>
                      <button onClick={() => remove(s.id)} className={secondaryButtonClass}>
                        삭제
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Field label="가족 구성원">
          <select value={form.member} onChange={(e) => set("member", e.target.value as FamilyMember)} className={inputClass}>
            <option value="self">본인</option>
            <option value="spouse">배우자</option>
          </select>
        </Field>
        <Field label="종류">
          <select value={form.sourceType} onChange={(e) => set("sourceType", e.target.value as IncomeSourceType)} className={inputClass}>
            {(Object.keys(INCOME_SOURCE_LABELS) as IncomeSourceType[]).map((t) => (
              <option key={t} value={t}>
                {INCOME_SOURCE_LABELS[t]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="메모(선택)">
          <input value={form.label} onChange={(e) => set("label", e.target.value)} placeholder="예: 회사 DB" className={inputClass} />
        </Field>
        <div>
          <Field label="예상 월 수령액(원, 세전)">
            <input
              inputMode="numeric"
              value={form.monthlyAmount}
              onChange={(e) => set("monthlyAmount", formatIntegerInput(e.target.value))}
              aria-invalid={monthlyAmountError ? true : undefined}
              aria-describedby={monthlyAmountError ? "income-monthly-amount-error" : undefined}
              className={inputClass}
            />
          </Field>
          <IntegerFieldError id="income-monthly-amount-error" error={monthlyAmountError} />
        </div>
        <div>
          <Field label="수령 개시 나이">
            <input
              inputMode="numeric"
              value={form.startAge}
              onChange={(e) => set("startAge", formatIntegerInput(e.target.value, { grouping: false }))}
              aria-invalid={startAgeError ? true : undefined}
              aria-describedby={startAgeError ? "income-start-age-error" : undefined}
              className={inputClass}
            />
          </Field>
          <IntegerFieldError id="income-start-age-error" error={startAgeError} />
        </div>
        <div>
          <Field label="종료 나이(비우면 종신)">
            <input
              inputMode="numeric"
              value={form.endAge}
              onChange={(e) => set("endAge", formatIntegerInput(e.target.value, { grouping: false }))}
              aria-invalid={endAgeError ? true : undefined}
              aria-describedby={endAgeError ? "income-end-age-error" : undefined}
              className={inputClass}
            />
          </Field>
          <IntegerFieldError id="income-end-age-error" error={endAgeError} />
        </div>
      </div>
      {error && <p role="alert" className="text-xs leading-relaxed text-danger">{error}</p>}
      <div className="flex gap-2">
        <button onClick={submit} disabled={isSaving || hasFieldError} className={primaryButtonClass}>
          {isSaving ? "저장 중..." : editingId ? "수정 저장" : "항목 추가"}
        </button>
        {editingId && (
          <button
            onClick={() => {
              setEditingId(null);
              setForm(EMPTY_FORM);
            }}
            className={secondaryButtonClass}
          >
            취소
          </button>
        )}
      </div>
      {dialog}
    </SectionCard>
  );
}
