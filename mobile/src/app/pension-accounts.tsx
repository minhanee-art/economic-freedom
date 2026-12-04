import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { createAccount, updateAccountType } from "@/api/accounts";
import { saveContribution } from "@/api/pension";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/Button";
import { Card } from "@/components/Card";
import { ChoiceGroup, type ChoiceOption } from "@/components/Choice";
import { TextField } from "@/components/Field";
import { EmojiLine } from "@/components/InfoTip";
import { FormError, StatusMessage } from "@/components/Parts";
import { PortfolioStatus } from "@/components/PortfolioStatus";
import { useRetirementPlan } from "@/hooks/useRetirementPlan";
import { notifyPortfolioChanged } from "@/storage/account";
import { notifyPensionChanged } from "@/storage/pension";
import { loadSession } from "@/storage/session";
import { spacing } from "@/styles/theme";
import type { AccountSummary, RetirementPlan } from "@/types";
import { formatKRWFull } from "@/utils/format";
import { PENSION_MAX_AMOUNT, parseOptionalInt, redirectIfUnauthorized } from "@/utils/pension";

// 웹 src/lib/account-types.ts 와 같은 값·이름·순서
const TYPE_OPTIONS: ChoiceOption<string>[] = [
  { value: "pension_savings", label: "연금저축" },
  { value: "irp", label: "IRP" },
  { value: "dc", label: "DC(확정기여형)" },
  { value: "isa", label: "ISA" },
  { value: "general", label: "일반" },
  { value: "child", label: "자녀" },
];
const OWNER_OPTIONS: ChoiceOption<string>[] = [
  { value: "self", label: "본인" },
  { value: "spouse", label: "배우자" },
  { value: "child", label: "자녀" },
  { value: "other", label: "기타" },
];
const OWNER_LABELS: Record<string, string> = Object.fromEntries(OWNER_OPTIONS.map((o) => [o.value, o.label]));
const TYPE_LABELS: Record<string, string> = Object.fromEntries(TYPE_OPTIONS.map((o) => [o.value, o.label]));
/** 납입액을 적는 계좌(웹 납입 입력과 같은 대상): 연금저축·IRP·DC·ISA */
const CONTRIBUTION_TYPES = new Set(["pension_savings", "irp", "dc", "isa"]);
const ACCOUNT_NAME_MAX = 30;

function without(record: Record<string, string>, key: string): Record<string, string> {
  const next = { ...record };
  delete next[key];
  return next;
}

/**
 * 연금 계좌 등록 — 계좌마다 세제 유형을 지정하고(연금저축·IRP·DC·ISA 여야 세액공제를 계산한다) 올해 납입액을 적는다.
 * 새 계좌도 여기서 만든다. 웹 연금 설계의 '계좌 세제 유형'·'납입액'과 같은 API 를 쓴다.
 */
export default function PensionAccountsScreen() {
  const { plan, isLoading, error, refresh } = useRetirementPlan();
  return (
    <AppShell refreshing={isLoading} onRefresh={refresh}>
      {plan ? <AccountsForm plan={plan} /> : <PortfolioStatus isLoading={isLoading} error={error} onRetry={refresh} />}
    </AppShell>
  );
}

function AccountsForm({ plan }: { plan: RetirementPlan }) {
  const paidByAccount = new Map(plan.contributions.map((item) => [item.accountId, item.amount]));
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // 지금 요청 중인 대상: "type:<id>" | "paid:<id>" | "new"
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [paidErrors, setPaidErrors] = useState<Record<string, string>>({});
  const [newName, setNewName] = useState("");
  const [newNameError, setNewNameError] = useState("");
  const [newOwner, setNewOwner] = useState("self");
  const [newType, setNewType] = useState("pension_savings");

  /** 요청 하나를 실행하고, 성공하면 문구를 남기고 연금·계좌 요약을 다시 불러오게 한다. */
  const run = async (key: string, message: string, fallback: string, action: (token: string) => Promise<void>): Promise<boolean> => {
    if (busy) return false;
    const session = await loadSession();
    if (!session) return false;
    setBusy(key);
    setError("");
    setDone("");
    try {
      await action(session.token);
      setDone(message);
      notifyPensionChanged();
      return true;
    } catch (err) {
      if (await redirectIfUnauthorized(err, session.token)) return false;
      setError(err instanceof Error ? err.message : fallback);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const changeType = (account: AccountSummary, next: string) => {
    if (next === (account.accountType ?? "general")) return;
    void run(`type:${account.id}`, `${account.name} 계좌의 세제 유형을 ${TYPE_LABELS[next]}(으)로 저장했습니다.`, "계좌 유형을 저장하지 못했습니다.", async (token) => {
      await updateAccountType(token, account.id, next);
    });
  };

  const savePaid = async (account: AccountSummary) => {
    const amount = parseOptionalInt(drafts[account.id] ?? "", 0, PENSION_MAX_AMOUNT);
    if (typeof amount !== "number") {
      setPaidErrors((prev) => ({ ...prev, [account.id]: "납입액은 0 이상의 정수(원)로 입력해주세요." }));
      return;
    }
    const ok = await run(`paid:${account.id}`, `${account.name} ${plan.year}년 납입액 ${formatKRWFull(amount)}을 저장했습니다.`, "납입액을 저장하지 못했습니다.", (token) =>
      saveContribution(token, account.id, plan.year, amount)
    );
    if (ok) setDrafts((prev) => without(prev, account.id));
  };

  const addAccount = async () => {
    const name = newName.trim();
    if (!name) {
      setNewNameError("새 계좌 이름을 입력해주세요.");
      return;
    }
    if (plan.accounts.some((a) => a.name === name)) {
      setNewNameError("같은 이름의 계좌가 이미 있습니다.");
      return;
    }
    const ok = await run("new", `${name} 계좌를 추가했습니다.`, "계좌를 추가하지 못했습니다.", async (token) => {
      await createAccount(token, { name, ownerType: newOwner, accountType: newType });
    });
    if (ok) {
      setNewName("");
      // 계좌 목록을 쓰는 다른 탭(홈·자산·배당)의 계좌 선택 칩에도 새 계좌가 보이게 한다.
      notifyPortfolioChanged();
    }
  };

  return (
    <>
      <EmojiLine emoji="🏦" size="sm">연금저축·IRP·DC·ISA로 지정한 계좌의 납입액으로 세액공제를 계산합니다.</EmojiLine>
      {error ? <FormError>{error}</FormError> : null}
      {done ? <StatusMessage>{done}</StatusMessage> : null}

      {plan.accounts.map((account) => {
        const accountType = account.accountType ?? "general";
        const saved = paidByAccount.get(account.id);
        const draft = drafts[account.id];
        return (
          <Card key={account.id} title={account.name} aside={OWNER_LABELS[account.ownerType] ?? "기타"}>
            <ChoiceGroup
              label={`${account.name} 세제 유형`}
              options={TYPE_OPTIONS}
              value={accountType}
              disabled={busy !== null}
              onChange={(next) => changeType(account, next)}
            />
            {CONTRIBUTION_TYPES.has(accountType) ? (
              <View style={styles.paid}>
                <TextField
                  label={`${account.name} ${plan.year}년 납입액(원)`}
                  helper={
                    accountType === "dc"
                      ? "회사 부담금은 빼고 본인이 추가로 넣은 금액만 적습니다."
                      : saved === undefined
                        ? "아직 기록이 없습니다."
                        : `저장된 납입액 ${formatKRWFull(saved)}`
                  }
                  inputMode="numeric"
                  keyboardType="number-pad"
                  placeholder="예: 6000000"
                  value={draft ?? (saved === undefined ? "" : String(saved))}
                  onChangeText={(text) => {
                    setDrafts((prev) => ({ ...prev, [account.id]: text }));
                    setPaidErrors((prev) => without(prev, account.id));
                  }}
                  error={paidErrors[account.id]}
                />
                <Button
                  label="납입액 저장"
                  variant="secondary"
                  compact
                  accessibilityLabel={`${account.name} 납입액 저장`}
                  busy={busy === `paid:${account.id}`}
                  busyLabel="저장 중"
                  disabled={busy !== null}
                  onPress={() => void savePaid(account)}
                />
              </View>
            ) : null}
          </Card>
        );
      })}

      <Card title="새 계좌 추가">
        <TextField
          label="새 계좌 이름"
          maxLength={ACCOUNT_NAME_MAX}
          placeholder="예: 아내 IRP"
          value={newName}
          onChangeText={(text) => {
            setNewName(text);
            setNewNameError("");
          }}
          error={newNameError}
        />
        <ChoiceGroup label="명의" options={OWNER_OPTIONS} value={newOwner} onChange={setNewOwner} />
        <ChoiceGroup label="새 계좌 세제 유형" options={TYPE_OPTIONS} value={newType} onChange={setNewType} />
        <Button label="계좌 추가" busy={busy === "new"} busyLabel="추가 중" disabled={busy !== null} onPress={() => void addAccount()} />
      </Card>
    </>
  );
}

const styles = StyleSheet.create({
  paid: { gap: spacing.sm },
});
