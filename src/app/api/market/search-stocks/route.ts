import { NextResponse } from "next/server";
import { getETFList } from "@/lib/naver-etf-list";
import { fetchSinglePrice } from "@/lib/naver-price";
import { foreignWritesEnabled } from "@/lib/foreign-write";
import { FOREIGN_NATION_CODES, QUOTE_CODE_PATTERN, toDisplayTicker } from "@/lib/instruments";

/**
 * 국내 상장 종목(ETF + 개별 주식) 검색 — 종목 추가 화면(웹·앱)이 쓴다.
 * GET /api/market/search-stocks?q=삼성전자
 *
 * 출처는 네이버 자동완성(ac.stock.naver.com). 검색어가 이 서버를 거쳐 네이버로 전달된다
 * (기존 /api/market/search 는 ETF 전체 목록을 받아 서버 안에서만 거른다 — ETF 비교 화면용으로 그대로 둔다).
 * 국내(nationCode KOR)만 통과시킨다. 미국·일본 종목과 환율 등 지표는 걸러진다 — 통화 지원 전이라 원화로 저장되면 안 된다.
 * 자동완성 응답에는 ETF/주식 구분과 가격이 없어서, ETF 는 ETF 전체 목록(5분 캐시)과 코드로 대조해 kind·가격을 붙이고,
 * 개별 주식은 /api/prices 와 같은 시세 조회로 가격을 붙인다(조회하지 못하면 price: null).
 * ETF 목록을 받지 못했거나 비어 있으면(형식 변경 등) 주식이라고 단정하지 않고 kind: "unknown" 으로 돌려주며, 그 결과는 캐시하지 않는다.
 * 인증은 src/proxy.ts matcher(/api/market/:path*)가 맡는다.
 *
 * 해외 종목(다중 통화 PR5): 기능 플래그(FOREIGN_WRITES_ENABLED)가 켜져 있고 요청이 include=foreign 을 보낼 때만
 * nationCode 가 FOREIGN_NATION_CODES(src/lib/instruments.ts)인 종목도 돌려준다. 구버전 앱은 include 를 보내지 않으므로
 * 해외 종목을 받지 않는다(받으면 원화 종목으로 추가할 수 있다). 해외 항목은
 *   code = 표시 티커(BRK.B), quoteCode = 네이버 reutersCode(등록 API 에 보낼 값), nationCode, price = null
 * 이다. 가격(원본 통화)·통화는 등록(POST /api/instruments) 때 서버가 확인해 돌려준다 — 원화 숫자로 오인되지 않게
 * 여기서는 price 에 넣지 않는다.
 */

/** unknown: ETF 목록을 믿을 수 없어 ETF/주식을 가리지 못했다 — 화면은 kind 를 서버에 보내지 않고 이름으로 분류한다 */
export type StockSearchKind = "etf" | "stock" | "unknown";

export interface StockSearchItem {
  code: string;
  name: string;
  /** 네이버 typeCode (KOSPI, KOSDAQ, KONEX 등) */
  market: string;
  kind: StockSearchKind;
  /** 현재가(원). 조회하지 못하면 null */
  price: number | null;
  /** 자동 테마 분류에 넘길 힌트 — ETF 는 ETF 목록의 카테고리, 주식은 시장 이름(코스피·코스닥), 구분 모름은 빈 문자열 */
  category: string;
  /** 해외 종목만: 네이버 reutersCode(등록 API 의 quoteCode) */
  quoteCode?: string;
  /** 해외 종목만: 네이버 nationCode */
  nationCode?: string;
}

const MAX_QUERY_LENGTH = 40;
const MAX_RESULTS = 10;
const SEARCH_TIMEOUT_MS = 5000;
const PRICE_DEADLINE_MS = 3000;
const CACHE_TTL_MS = 60 * 1000;
const CACHE_MAX_ENTRIES = 200;
const CODE_PATTERN = /^[0-9A-Za-z]{1,12}$/;

const cache = new Map<string, { at: number; items: StockSearchItem[] }>();

class UpstreamError extends Error {}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const query = (searchParams.get("q") ?? "").trim();

  if (!query) return NextResponse.json({ items: [] });
  if (query.length > MAX_QUERY_LENGTH) {
    return NextResponse.json(
      { items: [], error: `검색어는 ${MAX_QUERY_LENGTH}자 이하로 입력해주세요.` },
      { status: 400 }
    );
  }

  const includeForeign = searchParams.get("include") === "foreign" && (await foreignWritesEnabled());
  const key = `${includeForeign ? "F:" : ""}${query.toLocaleUpperCase("ko-KR")}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return NextResponse.json({ items: hit.items });
  }

  try {
    const [rows, etfs] = await Promise.all([
      fetchNaverAutocomplete(query, includeForeign),
      getETFList().catch(() => [] as Awaited<ReturnType<typeof getETFList>>),
    ]);
    // ETF 목록이 비었으면(받지 못함·형식 변경) 목록에 없다는 사실이 '주식'이라는 뜻이 아니다
    const etfListTrusted = etfs.length > 0;
    const etfByCode = new Map(etfs.map((etf) => [etf.code, etf]));

    const items = await Promise.all(
      rows.map(async (row): Promise<StockSearchItem> => {
        if (row.foreign) {
          return {
            code: row.code,
            name: row.name,
            market: row.market,
            kind: row.foreign.kind,
            price: null,
            category: "",
            quoteCode: row.foreign.quoteCode,
            nationCode: row.foreign.nationCode,
          };
        }
        if (!etfListTrusted) {
          return {
            code: row.code,
            name: row.name,
            market: row.market,
            kind: "unknown",
            price: await fetchPriceWithin(row.code, PRICE_DEADLINE_MS),
            category: "",
          };
        }
        const etf = etfByCode.get(row.code);
        if (etf) {
          return {
            code: row.code,
            name: row.name,
            market: row.market,
            kind: "etf",
            price: etf.price > 0 ? etf.price : null,
            category: etf.category,
          };
        }
        return {
          code: row.code,
          name: row.name,
          market: row.market,
          kind: "stock",
          price: await fetchPriceWithin(row.code, PRICE_DEADLINE_MS),
          category: marketLabel(row.market),
        };
      })
    );

    if (etfListTrusted) rememberResult(key, items);
    return NextResponse.json({ items });
  } catch (err) {
    const message = err instanceof UpstreamError ? err.message : "종목을 검색하지 못했습니다.";
    return NextResponse.json({ items: [], error: message }, { status: 502 });
  }
}

type AutocompleteRow = {
  code: string;
  name: string;
  market: string;
  foreign?: { quoteCode: string; nationCode: string; kind: StockSearchKind };
};

async function fetchNaverAutocomplete(query: string, includeForeign = false): Promise<AutocompleteRow[]> {
  let res: Response;
  try {
    res = await fetch(
      `https://ac.stock.naver.com/ac?q=${encodeURIComponent(query)}&target=stock`,
      {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
        signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      }
    );
  } catch {
    throw new UpstreamError("종목 검색 서버에 연결하지 못했습니다.");
  }
  if (!res.ok) throw new UpstreamError("종목 검색 서버가 응답하지 않았습니다.");

  const data: unknown = await res.json().catch(() => null);
  const items = (data as { items?: unknown } | null)?.items;
  // 응답 형식이 바뀌었으면 빈 결과로 숨기지 않고 오류로 알린다.
  if (!Array.isArray(items)) throw new UpstreamError("종목 검색 응답 형식이 바뀌었습니다.");

  const rows: AutocompleteRow[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (item.category !== undefined && item.category !== "stock") continue;
    if (item.nationCode !== "KOR") {
      // 해외: 켜져 있고 받는 나라일 때만. 그 밖의 나라·지표(null)는 제외
      if (!includeForeign || typeof item.nationCode !== "string" || !FOREIGN_NATION_CODES.includes(item.nationCode)) continue;
      const ticker = toDisplayTicker(item.code);
      const quoteCode = typeof item.reutersCode === "string" ? item.reutersCode.trim() : "";
      const name = typeof item.name === "string" ? item.name.trim() : "";
      const dedupe = `F:${quoteCode}`;
      if (!ticker || !QUOTE_CODE_PATTERN.test(quoteCode) || !name || seen.has(dedupe)) continue;
      seen.add(dedupe);
      // 종목 구분은 url 모양(/worldstock/etf/…)으로만 보인다 — 문서화된 계약이 아니라서 등록 때 basic 의 stockEndType 으로 다시 확인한다
      const url = typeof item.url === "string" ? item.url : "";
      const kind: StockSearchKind = url.startsWith("/worldstock/etf/") ? "etf" : url.startsWith("/worldstock/stock/") ? "stock" : "unknown";
      rows.push({
        code: ticker,
        name,
        market: typeof item.typeCode === "string" ? item.typeCode : "",
        foreign: { quoteCode, nationCode: item.nationCode, kind },
      });
      if (rows.length >= MAX_RESULTS) break;
      continue;
    }
    const code = typeof item.code === "string" ? item.code.trim() : "";
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!CODE_PATTERN.test(code) || !name || seen.has(code)) continue;
    seen.add(code);
    rows.push({ code, name, market: typeof item.typeCode === "string" ? item.typeCode : "" });
    if (rows.length >= MAX_RESULTS) break;
  }
  return rows;
}

async function fetchPriceWithin(code: string, ms: number): Promise<number | null> {
  // 제한 시간이 지나면 기다리기를 그만두고, 아직 진행 중인 네이버 시세 요청도 끊는다
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, ms);
  });
  try {
    const price = await Promise.race([fetchSinglePrice(code, controller.signal).catch(() => null), deadline]);
    return price !== null && Number.isFinite(price) && price > 0 ? price : null;
  } finally {
    clearTimeout(timer);
  }
}

function marketLabel(market: string): string {
  if (market === "KOSPI") return "코스피";
  if (market === "KOSDAQ") return "코스닥";
  return "";
}

function rememberResult(key: string, items: StockSearchItem[]) {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), items });
}
