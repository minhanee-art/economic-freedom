import type { DividendRecord, PurchaseRecord } from "@/types";
import { ApiError, apiRequest } from "./client";

/**
 * 거래 기록 API. 계좌를 헤더(X-Portfolio-Account-Id)와 ?accountId= 쿼리에 같은 값으로 함께 보낸다.
 * 서버가 계좌 지정을 읽지 못하면 기록이 첫 계좌에 쌓일 수 있으므로, 쓰기에서도 두 경로를 모두 쓴다.
 * (둘이 다르면 서버가 400을 돌려주고, 소유하지 않은 계좌면 404를 돌려준다.)
 */
function scoped(path: string, accountId: string): string {
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}accountId=${encodeURIComponent(accountId)}`;
}

type PurchaseRow = {
  id: string;
  date: string;
  total_spent: number | string | null;
  currency?: string;
  total_spent_dec?: string | null;
  purchase_items: Array<{
    code: string;
    name: string;
    quantity: number | string | null;
    price_at_purchase: number | string | null;
    cost: number | string | null;
    currency?: string;
    quantity_dec?: string | null;
    price_dec?: string | null;
    amount_dec?: string | null;
    fx_rate?: string | null;
    settled_krw?: string | null;
    fee?: string | null;
  }> | null;
};

type DividendRow = {
  id: string;
  holding_id: string;
  holding_name: string | null;
  holding_code: string | null;
  amount: number | string | null;
  date: string;
  memo: string | null;
  currency?: string;
  amount_dec?: string | null;
  basis?: string | null;
  gross_amount?: string | null;
  net_amount?: string | null;
  pay_fx_rate?: string | null;
  received_krw?: string | null;
  amount_krw?: number | null;
};

export type PurchaseInput = {
  date: string;
  holdingId: string;
  code: string;
  name: string;
  quantity: number;
  price: number;
};

export async function createPurchase(token: string, accountId: string, input: PurchaseInput): Promise<void> {
  await apiRequest(scoped("/api/purchases", accountId), {
    method: "POST",
    token,
    accountId,
    fallbackError: "매수 기록을 저장하지 못했습니다.",
    body: {
      date: input.date,
      items: [
        {
          holdingId: input.holdingId,
          code: input.code,
          name: input.name,
          quantity: input.quantity,
          price: input.price,
          cost: input.quantity * input.price,
        },
      ],
    },
  });
}

/**
 * 외화(해외 종목) 매수 — POST /api/purchases { date, currency, items:[{ holdingId, quantity, price, fxRate?, settledKrw?, fee?, fxSource? }] }.
 * 수량·단가·환율·결제액·수수료는 입력한 Decimal 문자열 그대로 보낸다(앱에서 계산하지 않는다 — 체결금액은 서버가 수량 × 단가로 정한다).
 * 한 기록에 종목 하나만 넣으므로 통화가 섞이지 않는다. currency 는 보유 통화(서버가 구버전 앱과 구분하는 데 쓴다).
 */
export type ForeignPurchaseInput = {
  date: string;
  holdingId: string;
  currency: string;
  quantity: string;
  price: string;
  fxRate?: string | null;
  fxSource?: "user" | "naver_daily" | null;
  settledKrw?: string | null;
  fee?: string | null;
};

export async function createForeignPurchase(token: string, accountId: string, input: ForeignPurchaseInput): Promise<void> {
  const item: Record<string, string> = { holdingId: input.holdingId, quantity: input.quantity, price: input.price };
  if (input.fxRate) {
    item.fxRate = input.fxRate;
    item.fxSource = input.fxSource ?? "user";
  }
  if (input.settledKrw) item.settledKrw = input.settledKrw;
  if (input.fee) item.fee = input.fee;
  await apiRequest(scoped("/api/purchases", accountId), {
    method: "POST",
    token,
    accountId,
    fallbackError: "매수 기록을 저장하지 못했습니다.",
    body: { date: input.date, currency: input.currency, items: [item] },
  });
}

const decOrNull = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

export async function listPurchases(token: string, accountId: string, limit = 10): Promise<PurchaseRecord[]> {
  const data = await apiRequest<{ records?: PurchaseRow[] }>(scoped(`/api/purchases?limit=${limit}`, accountId), {
    token,
    accountId,
    fallbackError: "매수 기록을 불러오지 못했습니다.",
  });
  return (data.records ?? []).map((row) => ({
    id: row.id,
    date: String(row.date).slice(0, 10),
    totalSpent: Number(row.total_spent),
    currency: row.currency,
    totalSpentDec: decOrNull(row.total_spent_dec),
    items: (row.purchase_items ?? []).map((item) => ({
      code: item.code,
      name: item.name,
      quantity: Number(item.quantity),
      price: Number(item.price_at_purchase),
      cost: Number(item.cost),
      currency: item.currency,
      quantityDec: decOrNull(item.quantity_dec),
      priceDec: decOrNull(item.price_dec),
      amountDec: decOrNull(item.amount_dec),
      fxRate: decOrNull(item.fx_rate),
      settledKrw: decOrNull(item.settled_krw),
      fee: decOrNull(item.fee),
    })),
  }));
}

export type DividendInput = { holdingId: string; amount: number; date: string; memo?: string; addRequestKey?: string | null };

export async function createDividend(token: string, accountId: string, input: DividendInput): Promise<void> {
  await apiRequest(scoped("/api/dividends", accountId), {
    method: "POST",
    token,
    accountId,
    fallbackError: "배당 수령 기록을 저장하지 못했습니다.",
    // addRequestKey: 같은 날 기록을 덮어쓰지 않고 새로 추가(mode "add"). 없으면 예전처럼 같은 날 기록을 덮어쓴다.
    body: input.addRequestKey
      ? { holdingId: input.holdingId, amount: input.amount, date: input.date, memo: input.memo || null, mode: "add", requestKey: input.addRequestKey }
      : { holdingId: input.holdingId, amount: input.amount, date: input.date, memo: input.memo || null },
  });
}

/**
 * 세전·세후·지급일 환율로 배당을 저장한다(서버 플래그가 켜졌을 때만) — POST /api/dividends
 * { holdingId, date, currency, grossAmount?, netAmount?, payFxRate?, receivedKrw?, memo?, mode?, requestKey? }.
 * 적지 않은 값은 보내지 않는다(서버도 계산해 채우지 않는다). mode "add" + requestKey 는 같은 날 새 기록으로 추가한다
 * (같은 requestKey 를 다시 보내면 새 행 없이 처음 만든 기록을 돌려준다 — 재시도해도 두 번 들어가지 않는다).
 */
export type DividendBreakdownInput = {
  holdingId: string;
  date: string;
  currency: string;
  grossAmount?: string | null;
  netAmount?: string | null;
  payFxRate?: string | null;
  receivedKrw?: string | null;
  memo?: string;
  addRequestKey?: string | null;
};

export async function createDividendBreakdown(token: string, accountId: string, input: DividendBreakdownInput): Promise<void> {
  const body: Record<string, string> = { holdingId: input.holdingId, date: input.date, currency: input.currency };
  if (input.grossAmount) body.grossAmount = input.grossAmount;
  if (input.netAmount) body.netAmount = input.netAmount;
  if (input.payFxRate) body.payFxRate = input.payFxRate;
  if (input.receivedKrw) body.receivedKrw = input.receivedKrw;
  if (input.memo) body.memo = input.memo;
  if (input.addRequestKey) {
    body.mode = "add";
    body.requestKey = input.addRequestKey;
  }
  await apiRequest(scoped("/api/dividends", accountId), {
    method: "POST",
    token,
    accountId,
    fallbackError: "배당 수령 기록을 저장하지 못했습니다.",
    body,
  });
}

export async function listDividends(token: string, accountId: string): Promise<DividendRecord[]> {
  const rows = await apiRequest<DividendRow[]>(scoped("/api/dividends", accountId), {
    token,
    accountId,
    fallbackError: "배당 수령 기록을 불러오지 못했습니다.",
  });
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    id: row.id,
    holdingId: row.holding_id,
    holdingName: row.holding_name,
    holdingCode: row.holding_code,
    amount: Number(row.amount),
    date: String(row.date).slice(0, 10),
    memo: row.memo,
    currency: row.currency,
    amountDec: decOrNull(row.amount_dec),
    basis: row.basis === "gross" || row.basis === "net" || row.basis === "unknown" ? row.basis : null,
    grossAmount: decOrNull(row.gross_amount),
    netAmount: decOrNull(row.net_amount),
    payFxRate: decOrNull(row.pay_fx_rate),
    receivedKrw: decOrNull(row.received_krw),
    amountKrw: typeof row.amount_krw === "number" ? row.amount_krw : null,
  }));
}

export async function deleteDividend(token: string, accountId: string, id: string): Promise<void> {
  await apiRequest(scoped("/api/dividends", accountId), {
    method: "DELETE",
    token,
    accountId,
    fallbackError: "배당 수령 기록을 삭제하지 못했습니다.",
    body: { id },
  });
}

/** ETF 분배금 이력 한 건: 기준일(YYYY-MM-DD)과 주당 분배금(원). */
export type Distribution = { date: string; perShareAmount: number };

/**
 * 종목코드의 분배금 이력(GET /api/market/etf-dividend). 서버가 네이버 ETF 분배금 이력을 대신 읽어 준다 —
 * 국내 상장 ETF만 있고, 없거나 읽지 못하면 빈 배열이 온다. 계좌와 무관한 조회라 계좌 헤더를 보내지 않는다.
 */
export async function fetchDistributions(token: string, code: string): Promise<Distribution[]> {
  const data = await apiRequest<{ distributions?: Array<{ date?: unknown; perShareAmount?: unknown }> }>(
    `/api/market/etf-dividend?code=${encodeURIComponent(code)}`,
    { token, fallbackError: "분배금 이력을 불러오지 못했습니다." }
  );
  return (Array.isArray(data.distributions) ? data.distributions : [])
    .map((row) => ({ date: String(row.date ?? "").slice(0, 10), perShareAmount: Number(row.perShareAmount) || 0 }))
    .filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.date) && row.perShareAmount > 0);
}

/**
 * 미국 종목 배당 제안 한 건(GET /api/market/us-dividend). 금액은 원본 통화 Decimal 문자열이다.
 * payDate 가 null 이면 출처에 지급일이 없다(지급일 미상) — 배당락일(exDate)로 대신 채우지 않는다.
 * grossTotal = 주당 금액 × 보유 수량(서버가 decimal 로 계산해 통화 자릿수로 반올림한 세전 금액). 수량이 없으면 null.
 */
export type UsDividendSuggestion = {
  source: "nasdaq" | "yahoo";
  currency: string;
  perShareAmount: string;
  exDate: string;
  payDate: string | null;
  grossTotal: string | null;
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const DEC_TEXT = /^\d+(\.\d+)?$/;

/**
 * 미국 종목 배당 제안값을 불러온다. 저장하지 않는다 — 고른 값으로 입력 칸만 채우는 데 쓴다.
 * 출처가 모두 실패하면 빈 배열이 온다. 계좌와 무관한 조회라 계좌 헤더를 보내지 않는다.
 * 수량·통화는 이 앱의 서버에만 보내 합계 계산에 쓰고, 외부 출처로는 심볼만 나간다.
 */
export async function fetchUsDividendSuggestions(
  token: string,
  input: { symbol: string; currency: string; minorUnit: number; quantity: string | null }
): Promise<UsDividendSuggestion[]> {
  const params = [`symbol=${encodeURIComponent(input.symbol)}`, `currency=${encodeURIComponent(input.currency)}`, `minorUnit=${input.minorUnit}`];
  if (input.quantity) params.push(`quantity=${encodeURIComponent(input.quantity)}`);
  const data = await apiRequest<{ suggestions?: Array<Record<string, unknown>> }>(`/api/market/us-dividend?${params.join("&")}`, {
    token,
    fallbackError: "배당 이력을 불러오지 못했습니다.",
  });
  return (Array.isArray(data.suggestions) ? data.suggestions : []).flatMap((row) => {
    const source = row.source === "nasdaq" || row.source === "yahoo" ? row.source : null;
    const exDate = typeof row.exDate === "string" && ISO_DAY.test(row.exDate) ? row.exDate : null;
    const perShareAmount = typeof row.perShareAmount === "string" && DEC_TEXT.test(row.perShareAmount) ? row.perShareAmount : null;
    const currency = typeof row.currency === "string" ? row.currency : "";
    if (!source || !exDate || !perShareAmount || !currency) return [];
    const payDate = typeof row.payDate === "string" && ISO_DAY.test(row.payDate) ? row.payDate : null;
    const grossTotal = typeof row.grossTotal === "string" && DEC_TEXT.test(row.grossTotal) ? row.grossTotal : null;
    return [{ source, currency, perShareAmount, exDate, payDate, grossTotal }];
  });
}

export type DividendBatchItem ={ holdingId: string; amount: number; date: string; memo: string };

/** 여러 배당 기록을 한 번에 저장한다(POST /api/dividends/batch). 같은 종목·날짜는 덮어쓴다. */
export async function saveDividendBatch(
  token: string,
  accountId: string,
  items: DividendBatchItem[]
): Promise<{ inserted: number; updated: number; skipped: number }> {
  const data = await apiRequest<{ inserted?: number; updated?: number; skipped?: number }>(scoped("/api/dividends/batch", accountId), {
    method: "POST",
    token,
    accountId,
    fallbackError: "분배금 기록을 저장하지 못했습니다.",
    body: { items },
  });
  // skipped: 같은 날 다른 출처(직접 입력 등) 배당이 있어 서버가 건너뛴 건수(구버전 서버는 보내지 않는다 → 0)
  return { inserted: Number(data.inserted) || 0, updated: Number(data.updated) || 0, skipped: Number(data.skipped) || 0 };
}

/** 삭제하려는 매수 기록이 서버에 없음(404). 계좌 없음(404)과 구분하기 위한 별도 오류. */
export class PurchaseNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PurchaseNotFoundError";
  }
}

/** 정확히 되돌릴 수 없어 서버가 거절함(409). message는 서버 문구 그대로다. */
export class PurchaseDeleteConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PurchaseDeleteConflictError";
  }
}

const PURCHASE_NOT_FOUND_MESSAGE = "매수 기록을 찾을 수 없습니다.";

export async function deletePurchase(token: string, accountId: string, id: string): Promise<void> {
  try {
    await apiRequest(scoped(`/api/purchases/${encodeURIComponent(id)}`, accountId), {
      method: "DELETE",
      token,
      accountId,
      fallbackError: "매수 기록을 삭제하지 못했습니다.",
    });
  } catch (err) {
    // 서버는 계좌 없음("계좌를 찾을 수 없습니다.")과 기록 없음 모두 404로 답한다. 문구로 구분한다.
    if (err instanceof ApiError && err.status === 404 && err.message === PURCHASE_NOT_FOUND_MESSAGE) {
      throw new PurchaseNotFoundError(err.message);
    }
    if (err instanceof ApiError && err.status === 409) {
      throw new PurchaseDeleteConflictError(err.message);
    }
    throw err;
  }
}
