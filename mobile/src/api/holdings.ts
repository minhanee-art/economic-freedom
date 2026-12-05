import { apiRequest } from "./client";

/** 종목코드 규칙 — 서버(POST·PATCH /api/holdings)와 같다. */
export const HOLDING_CODE_PATTERN = /^[0-9A-Za-z]{1,12}$/;
export const HOLDING_NAME_MAX = 100;

export type HoldingInput = { name: string; code: string };

/** 입력을 다듬고 검증한다. 문제가 있으면 사용자에게 보일 문구를, 없으면 다듬은 값을 돌려준다. */
export function normalizeHoldingInput(input: HoldingInput): { ok: true; value: HoldingInput } | { ok: false; error: string } {
  const name = input.name.trim();
  const code = input.code.replace(/\s+/g, "");
  if (!name) return { ok: false, error: "종목명을 입력해주세요." };
  if (name.length > HOLDING_NAME_MAX) return { ok: false, error: `종목명은 ${HOLDING_NAME_MAX}자 이하로 입력해주세요.` };
  if (!code) return { ok: false, error: "종목코드를 입력해주세요." };
  if (!HOLDING_CODE_PATTERN.test(code)) return { ok: false, error: "종목코드는 숫자와 영문 12자 이하로 입력해주세요." };
  return { ok: true, value: { name, code } };
}

/**
 * 현재 계좌에 종목을 0주로 추가한다(POST /api/holdings, Bearer). 분류는 서버가 종목명(과 kind)으로 추론한다.
 * 계좌는 헤더와 ?accountId= 쿼리에 같은 값으로 함께 보낸다(api/records.ts 와 같은 이유).
 */
export async function createHolding(
  token: string,
  accountId: string,
  input: HoldingInput,
  options: { kind?: "etf" | "stock" } = {}
): Promise<{ id: string }> {
  const data = await apiRequest<{ id?: string; holding?: { id?: string } }>(
    `/api/holdings?accountId=${encodeURIComponent(accountId)}`,
    {
      method: "POST",
      token,
      accountId,
      fallbackError: "종목을 추가하지 못했습니다.",
      // kind: "stock" — 검색에서 개별 주식으로 고른 종목. 서버가 이름 키워드로 채권·원자재로 잘못 분류하지 않게 한다.
      body: options.kind === "stock" ? { code: input.code, name: input.name, kind: "stock" } : { code: input.code, name: input.name },
    }
  );
  return { id: String(data.holding?.id ?? data.id ?? "") };
}

/**
 * 해외 종목 추가(서버 플래그가 켜졌을 때만):
 *   1) POST /api/instruments { quoteCode } — 서버가 출처에서 다시 확인해 종목 마스터에 등록(티커·통화는 서버가 정한다)
 *   2) POST /api/holdings { instrument_id } — 0주로 보유를 만든다(현재가는 서버가 시세 출처에서 받는다)
 * 수량·단가는 이어서 매수 기록(외화)으로 남긴다.
 */
export async function createForeignHolding(
  token: string,
  accountId: string,
  quoteCode: string,
  options: { name?: string } = {}
): Promise<{ id: string; ticker: string; name: string; currency: string }> {
  const registered = await apiRequest<{ instrument?: { id?: string; ticker?: string; name?: string; currency?: string } }>("/api/instruments", {
    method: "POST",
    token,
    fallbackError: "해외 종목을 확인하지 못했습니다.",
    body: { quoteCode },
  });
  const instrument = registered.instrument;
  if (!instrument?.id) throw new Error("해외 종목을 확인하지 못했습니다.");
  const data = await apiRequest<{ id?: string; holding?: { id?: string } }>(`/api/holdings?accountId=${encodeURIComponent(accountId)}`, {
    method: "POST",
    token,
    accountId,
    fallbackError: "종목을 추가하지 못했습니다.",
    // name: 사용자가 고친 종목명(없으면 서버가 종목 마스터 이름을 쓴다). 티커·통화는 보내지 않는다.
    body: options.name ? { instrument_id: instrument.id, name: options.name } : { instrument_id: instrument.id },
  });
  return {
    id: String(data.holding?.id ?? data.id ?? ""),
    ticker: String(instrument.ticker ?? ""),
    name: options.name ?? String(instrument.name ?? ""),
    currency: String(instrument.currency ?? ""),
  };
}
