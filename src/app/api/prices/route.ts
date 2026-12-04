import { NextResponse } from "next/server";
import { fetchSinglePrice } from "@/lib/naver-price";

interface PriceResult {
  prices: Record<string, number>;
  errors: string[];
}

/**
 * 네이버 금융 API를 통해 ETF/주식 현재가를 조회합니다.
 * POST { codes: ["305050", "354500", ...] }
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
    const result = await fetchNaverPrices(targetCodes);

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: (err as Error).message },
      { status: 500 }
    );
  }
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
