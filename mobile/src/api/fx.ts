import { ApiError, apiRequest } from "./client";

/**
 * 그날 고시 환율 불러오기 — GET /api/fx/rate?base=<통화>&date=YYYY-MM-DD (서버가 네이버 일별 고시를 읽는다).
 * - found: 그날 고시(rate 는 원본 통화 1 단위 = ? 원, Decimal 문자열). provisional = 아직 바뀔 수 있는 최신 행.
 * - no_quote(404): 그날 고시가 없다(주말·휴일 등). nearestPreviousDate 는 참고로만 보여 준다 — 그 값을 자동으로 넣지 않는다.
 * 계좌와 무관한 조회라 계좌 헤더를 보내지 않는다.
 */
export type FxLookup =
  | { status: "found"; rate: string; rateDate: string; provisional: boolean }
  | { status: "no_quote"; date: string; nearestPreviousDate: string | null };

export async function fetchFxRateOnDate(token: string, currency: string, date: string): Promise<FxLookup> {
  try {
    const data = await apiRequest<{ rate?: unknown; rate_date?: unknown; provisional?: unknown }>(
      `/api/fx/rate?base=${encodeURIComponent(currency)}&date=${encodeURIComponent(date)}`,
      { token, fallbackError: "환율을 불러오지 못했습니다." }
    );
    if (typeof data.rate !== "string" || !data.rate) throw new ApiError("환율을 불러오지 못했습니다.", 502);
    return { status: "found", rate: data.rate, rateDate: String(data.rate_date ?? date), provisional: data.provisional === true };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404 && err.data?.code === "no_quote") {
      const nearest = err.data.nearest_previous_date;
      return { status: "no_quote", date, nearestPreviousDate: typeof nearest === "string" ? nearest : null };
    }
    throw err;
  }
}
