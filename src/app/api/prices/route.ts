import { NextResponse } from "next/server";
import { fetchSinglePrice } from "@/lib/naver-price";
import { sql } from "@/lib/db";
import { foreignWritesEnabled } from "@/lib/foreign-write";
import { fetchNaverWorldQuotes } from "@/lib/naver-world-price";

interface PriceResult {
  prices: Record<string, number>;
  errors: string[];
}

/** 해외 종목 시세(원본 통화). prices(숫자 — 원화로 저장됨)와 따로 둔다. */
type ForeignPrice = { currency: string; price: string; marketStatus: string; localTradedAt: string };

/**
 * 네이버 금융 API를 통해 ETF/주식 현재가를 조회합니다.
 * POST { codes: ["305050", "354500", ...] }
 *
 * 해외 종목(다중 통화 PR5): 기능 플래그(FOREIGN_WRITES_ENABLED)가 켜져 있으면, 종목 마스터(instruments)에 외화 종목
 * 티커로 등록된 코드는 prices 숫자 맵에 넣지 않는다 — 구버전 앱은 prices 값을 원화로 보고 PATCH /api/holdings 로
 * current_price 에 저장한다. 그 코드의 시세는 새 필드 foreign[티커] = { currency, price(Decimal 문자열), … } 로 준다
 * (같은 티커의 외화 종목이 여럿이면 어느 것인지 몰라 주지 않는다). 외화 보유의 현재가 저장은 서버가 직접 한다
 * (POST /api/holdings/foreign-prices). 플래그가 꺼져 있으면 예전과 같다.
 */
export async function POST(request: Request) {
  try {
    const { codes } = (await request.json()) as { codes: string[] };

    if (!codes || !Array.isArray(codes) || codes.length === 0) {
      return NextResponse.json(
        { error: "codes 배열이 필요합니다" },
        { status: 400 }
      );
    }

    // 최대 30개 제한
    const targetCodes = codes.slice(0, 30);
    if (await foreignWritesEnabled()) {
      const foreign = await findForeignTickers(targetCodes);
      if (foreign.size > 0) {
        const result = await fetchNaverPrices(targetCodes.filter((code) => !foreign.has(code)));
        return NextResponse.json({ ...result, foreign: await fetchForeignPrices(foreign) });
      }
    }
    const result = await fetchNaverPrices(targetCodes);

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: (err as Error).message },
      { status: 500 }
    );
  }
}

/** 요청 코드 중 외화 종목 티커 → 그 티커의 (조회 코드, 통화) 목록 */
async function findForeignTickers(codes: string[]): Promise<Map<string, { quoteCode: string; currency: string }[]>> {
  const strings = codes.filter((code): code is string => typeof code === "string");
  const rows = await sql`
    SELECT ticker, quote_code, currency_code FROM instruments
    WHERE ticker = ANY(${strings}::text[]) AND currency_code <> mc_legacy_currency_code()
  `;
  const map = new Map<string, { quoteCode: string; currency: string }[]>();
  for (const row of rows) {
    const list = map.get(String(row.ticker)) ?? [];
    list.push({ quoteCode: String(row.quote_code), currency: String(row.currency_code) });
    map.set(String(row.ticker), list);
  }
  return map;
}

async function fetchForeignPrices(
  foreign: Map<string, { quoteCode: string; currency: string }[]>
): Promise<Record<string, ForeignPrice>> {
  const single = [...foreign.entries()].filter(([, list]) => list.length === 1).map(([ticker, [item]]) => ({ ticker, ...item }));
  if (single.length === 0) return {};
  const { quotes } = await fetchNaverWorldQuotes(single.map((item) => item.quoteCode));
  const out: Record<string, ForeignPrice> = {};
  for (const item of single) {
    const quote = quotes[item.quoteCode];
    if (!quote || quote.currency !== item.currency) continue;
    out[item.ticker] = { currency: quote.currency, price: quote.price, marketStatus: quote.marketStatus, localTradedAt: quote.localTradedAt };
  }
  return out;
}

async function fetchNaverPrices(codes: string[]): Promise<PriceResult> {
  const prices: Record<string, number> = {};
  const errors: string[] = [];

  // 네이버 시세 API (JSON) — 개별 종목 조회
  // polling API: 실시간 호가 데이터 JSON
  const promises = codes.map(async (code) => {
    try {
      const price = await fetchSinglePrice(code);
      if (price !== null) {
        prices[code] = price;
      } else {
        errors.push(`${code}: 가격 조회 실패`);
      }
    } catch {
      errors.push(`${code}: 네트워크 오류`);
    }
  });

  await Promise.all(promises);
  return { prices, errors };
}
