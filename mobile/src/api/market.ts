import { apiRequest } from "./client";

/** GET /api/market/search 의 한 줄(필요한 필드만). 서버가 네이버 ETF 전체 목록에서 이름·코드로 거른다. */
export type EtfSearchResult = { code: string; name: string; price: number };

type SearchRow = { code?: unknown; name?: unknown; price?: unknown };

const MAX_RESULTS = 8;

/**
 * ETF 이름·종목코드 검색 — 웹의 종목 추가(rebalance-alert.tsx)와 같은 API·정렬(거래량순)을 쓴다.
 * 이 목록에는 국내 상장 ETF만 있다. 개별 주식 등은 검색되지 않으므로 화면에서 직접 입력을 함께 둔다.
 * 계좌와 무관한 조회라 계좌 헤더를 보내지 않는다.
 */
export async function searchEtfs(token: string, query: string): Promise<EtfSearchResult[]> {
  const q = query.trim();
  if (!q) return [];
  const data = await apiRequest<{ etfs?: SearchRow[] }>(`/api/market/search?q=${encodeURIComponent(q)}&sort=volume`, {
    token,
    fallbackError: "종목을 검색하지 못했습니다.",
  });
  return (Array.isArray(data.etfs) ? data.etfs : [])
    .map((row) => ({ code: String(row.code ?? ""), name: String(row.name ?? ""), price: Number(row.price) || 0 }))
    .filter((row) => row.code && row.name)
    .slice(0, MAX_RESULTS);
}
