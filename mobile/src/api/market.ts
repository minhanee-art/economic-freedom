import { apiRequest } from "./client";

/** GET /api/market/search-stocks 의 한 줄(필요한 필드만). 국내 상장 ETF와 개별 주식이 함께 온다. */
export type StockSearchResult = {
  code: string;
  name: string;
  /** unknown: 서버가 ETF 목록을 믿을 수 없어 구분하지 못했다 — 추가할 때 kind 를 보내지 않고 서버가 이름으로 분류한다 */
  kind: "etf" | "stock" | "unknown";
  /** 현재가(원). 서버가 조회하지 못했으면 null. 해외 종목은 항상 null */
  price: number | null;
  /** 해외 종목만: 등록 API(POST /api/instruments)에 보낼 조회 코드. 국내 종목은 없다 */
  quoteCode?: string;
  nationCode?: string;
};

type SearchRow = { code?: unknown; name?: unknown; kind?: unknown; price?: unknown; quoteCode?: unknown; nationCode?: unknown };

const MAX_RESULTS = 8;

/**
 * 국내 종목 검색 — 웹의 종목 추가(rebalance-alert.tsx)와 같은 API(/api/market/search-stocks)를 쓴다.
 * 국내 상장 ETF와 개별 주식만 나온다(해외 종목은 서버가 거른다). 검색어는 서버를 거쳐 네이버 검색으로 전달된다.
 * 계좌와 무관한 조회라 계좌 헤더를 보내지 않는다.
 */
export async function searchStocks(token: string, query: string, options: { includeForeign?: boolean } = {}): Promise<StockSearchResult[]> {
  const q = query.trim();
  if (!q) return [];
  // includeForeign: 서버 플래그가 켜졌을 때만 해외 종목도 받는다(include=foreign). 꺼져 있으면 서버가 무시한다.
  const include = options.includeForeign ? "&include=foreign" : "";
  const data = await apiRequest<{ items?: SearchRow[] }>(`/api/market/search-stocks?q=${encodeURIComponent(q)}${include}`, {
    token,
    fallbackError: "종목을 검색하지 못했습니다.",
  });
  return (Array.isArray(data.items) ? data.items : [])
    .map((row): StockSearchResult => {
      const price = Number(row.price);
      return {
        code: String(row.code ?? ""),
        name: String(row.name ?? ""),
        kind: row.kind === "etf" || row.kind === "stock" ? row.kind : "unknown",
        price: row.price != null && Number.isFinite(price) && price > 0 ? price : null,
        ...(typeof row.quoteCode === "string" && row.quoteCode
          ? { quoteCode: row.quoteCode, nationCode: typeof row.nationCode === "string" ? row.nationCode : undefined }
          : {}),
      };
    })
    .filter((row) => row.code && row.name)
    .slice(0, MAX_RESULTS);
}
