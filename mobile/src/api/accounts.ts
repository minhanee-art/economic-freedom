import type { AccountSummary } from "@/types";
import { apiGet, apiRequest } from "./client";

type AccountRow = { id: string; name: string; owner_type: string; account_type?: string };

/** GET /api/accounts — 로그인 사용자의 계좌 목록. 서버가 정한 순서를 그대로 쓴다. */
export async function getAccounts(token: string): Promise<AccountSummary[]> {
  const body = await apiGet<{ accounts?: AccountRow[] }>("/api/accounts", token);
  return (body.accounts ?? []).map(toAccount);
}

function toAccount(item: AccountRow): AccountSummary {
  return { id: item.id, name: item.name, ownerType: item.owner_type, accountType: item.account_type };
}

export type NewAccountInput = { name: string; ownerType: string; accountType: string };

/** 계좌 추가(POST /api/accounts). 이름은 사용자 안에서 겹칠 수 없다 — 겹치면 서버 문구(400)를 그대로 던진다. */
export async function createAccount(token: string, input: NewAccountInput): Promise<AccountSummary> {
  const data = await apiRequest<{ account: AccountRow }>("/api/accounts", {
    method: "POST",
    token,
    body: input,
    fallbackError: "계좌를 추가하지 못했습니다.",
  });
  return toAccount(data.account);
}

/** 계좌의 세제 유형 변경(PATCH /api/accounts/:id). */
export async function updateAccountType(token: string, accountId: string, accountType: string): Promise<AccountSummary> {
  const data = await apiRequest<{ account: AccountRow }>(`/api/accounts/${encodeURIComponent(accountId)}`, {
    method: "PATCH",
    token,
    body: { accountType },
    fallbackError: "계좌 유형을 저장하지 못했습니다.",
  });
  return toAccount(data.account);
}
