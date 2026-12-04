import type { ContributionRecord, IncomeSource, PensionSummary, RetirementGoal, RetirementPlan } from "@/types";
import { getAccounts } from "./accounts";
import { ApiError, apiGet, apiRequest } from "./client";

type ContributionRow = { account_id: string; year: number; amount: number; memo: string | null };
type IncomeSourceRow = {
  id: string;
  member: string;
  source_type: string;
  label: string | null;
  monthly_amount: number;
  start_age: number;
  end_age: number | null;
  memo: string | null;
};

const EMPTY_GOAL: RetirementGoal = {
  targetMonthly: null,
  retirementAge: null,
  birthYear: null,
  spouseBirthYear: null,
  expectedReturnPct: null,
  salaryBracket: null,
  spouseSalaryBracket: null,
};

/**
 * 웹 /dashboard/retirement 가 읽는 서버 API를 그대로 읽는다. 저장은 아래 save*·delete* 함수가 같은 API 로 한다.
 * 연금 API는 사용자 단위이므로 계좌 지정 헤더를 보내지 않는다.
 * 세율·한도는 이 API들이 주지 않는다(src/lib/pension-rules.ts 는 서버 내부) — 그래서 여기서도 가져오지 않는다.
 */
export async function getRetirementPlan(token: string): Promise<RetirementPlan> {
  const year = new Date().getFullYear();
  const [accounts, contributions, goal, sources] = await Promise.all([
    getAccounts(token),
    apiGet<{ year?: number; contributions?: ContributionRow[] }>(`/api/pension/contributions?year=${year}`, token),
    apiGet<{ goal?: RetirementGoal }>("/api/pension/goal", token),
    apiGet<{ sources?: IncomeSourceRow[] }>("/api/pension/income-sources", token),
  ]);

  return {
    year: contributions.year ?? year,
    accounts,
    contributions: (contributions.contributions ?? []).map(
      (row): ContributionRecord => ({
        accountId: row.account_id,
        year: row.year,
        amount: row.amount,
        memo: row.memo,
      })
    ),
    goal: { ...EMPTY_GOAL, ...(goal.goal ?? {}) },
    sources: (sources.sources ?? []).map(toIncomeSource),
  };
}

function toIncomeSource(row: IncomeSourceRow): IncomeSource {
  return {
    id: row.id,
    member: row.member,
    sourceType: row.source_type,
    label: row.label,
    monthlyAmount: row.monthly_amount,
    startAge: row.start_age,
    endAge: row.end_age,
    memo: row.memo,
  };
}

/**
 * 은퇴 목표 저장(PATCH /api/pension/goal). 서버는 보낸 항목만 바꾸고 null 은 값을 지운다 —
 * 화면에 없는 항목(예: 접어 둔 배우자 정보)은 넣지 않는다.
 */
export async function saveRetirementGoal(token: string, patch: Partial<RetirementGoal>): Promise<RetirementGoal> {
  const data = await apiRequest<{ goal?: RetirementGoal }>("/api/pension/goal", {
    method: "PATCH",
    token,
    body: patch,
    fallbackError: "은퇴 목표를 저장하지 못했습니다.",
  });
  return { ...EMPTY_GOAL, ...(data.goal ?? {}) };
}

export type IncomeSourceInput = {
  member: "self" | "spouse";
  sourceType: "national_pension" | "retirement_pension" | "pension_insurance";
  label: string | null;
  monthlyAmount: number;
  startAge: number;
  endAge: number | null;
  /** 수정할 때는 기존 메모를 그대로 돌려보낸다(서버가 본문 전체로 바꿔 쓰므로 빼면 지워진다). */
  memo: string | null;
};

/** 연금 소득원 추가(id 없음) 또는 수정(id 있음). */
export async function saveIncomeSource(token: string, input: IncomeSourceInput, id?: string): Promise<IncomeSource | null> {
  const data = await apiRequest<{ source?: IncomeSourceRow }>(id ? `/api/pension/income-sources/${encodeURIComponent(id)}` : "/api/pension/income-sources", {
    method: id ? "PATCH" : "POST",
    token,
    body: input,
    fallbackError: "연금 소득원을 저장하지 못했습니다.",
  });
  return data.source ? toIncomeSource(data.source) : null;
}

export async function deleteIncomeSource(token: string, id: string): Promise<void> {
  await apiRequest(`/api/pension/income-sources/${encodeURIComponent(id)}`, {
    method: "DELETE",
    token,
    fallbackError: "연금 소득원을 삭제하지 못했습니다.",
  });
}

/** 계좌의 한 해 납입액 저장(PUT /api/pension/contributions). 같은 계좌·연도는 덮어쓴다. */
export async function saveContribution(token: string, accountId: string, year: number, amount: number): Promise<void> {
  await apiRequest("/api/pension/contributions", {
    method: "PUT",
    token,
    body: { accountId, year, amount },
    fallbackError: "납입액을 저장하지 못했습니다.",
  });
}

/**
 * 연금 설계 요약(서버 계산값). 사용자 전체(가족 계좌 합산) 기준이라 계좌 지정 헤더를 보내지 않는다.
 * 서버가 아직 이 API를 배포하지 않아 404가 오면 null 을 돌려준다 — '계좌 없음' 404와 달리
 * 이 요청은 계좌 id 를 보내지 않으므로 계좌 선택은 건드리지 않고 기존 화면만 보이게 한다.
 */
export async function getPensionSummary(token: string): Promise<PensionSummary | null> {
  try {
    return normalizePensionSummary(await apiGet<PensionSummaryResponse>("/api/pension/summary", token));
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** 서버 응답 그대로의 모양. PR #40(명의자별 계산) 이전 서버는 명의자별·제외 계좌 필드를 주지 않는다. */
type PensionSummaryResponse = Omit<PensionSummary, "taxCredit" | "retirement"> & {
  taxCredit:
    | (Omit<NonNullable<PensionSummary["taxCredit"]>, "byOwner" | "excludedAccounts"> &
        Partial<Pick<NonNullable<PensionSummary["taxCredit"]>, "byOwner" | "excludedAccounts">>)
    | null;
  retirement: Omit<PensionSummary["retirement"], "cashflow"> & {
    cashflow:
      | (Omit<NonNullable<PensionSummary["retirement"]["cashflow"]>, "excludedAccounts"> &
          Partial<Pick<NonNullable<PensionSummary["retirement"]["cashflow"]>, "excludedAccounts">>)
      | null;
  };
};

function normalizePensionSummary(raw: PensionSummaryResponse): PensionSummary {
  const { taxCredit, retirement } = raw;
  return {
    ...raw,
    taxCredit: taxCredit
      ? { ...taxCredit, byOwner: taxCredit.byOwner ?? [], excludedAccounts: taxCredit.excludedAccounts ?? [] }
      : null,
    retirement: {
      ...retirement,
      cashflow: retirement.cashflow
        ? { ...retirement.cashflow, excludedAccounts: retirement.cashflow.excludedAccounts ?? [] }
        : null,
    },
  };
}
