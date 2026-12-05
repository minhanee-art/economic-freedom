// 해외 종목 등록 API — POST /api/instruments { quoteCode: "AAPL.O" }
//
// 검색(/api/market/search-stocks?include=foreign)에서 고른 종목의 조회 코드(quoteCode = 네이버 reutersCode)를 받아
// 서버가 출처에서 다시 확인한 뒤 instruments(공유 종목 마스터)에 등록하고 그 행을 돌려준다(src/lib/instruments.ts).
// 사용자는 조회 코드만 고른다 — 표시 티커·통화·거래소·종목 구분은 출처 응답에서 온다.
// 응답의 id 를 POST /api/holdings { instrument_id } 로 보내 보유를 만든다.
// 기능 플래그(FOREIGN_WRITES_ENABLED)가 꺼져 있으면 404(없는 API 처럼).
import { NextResponse } from "next/server";
import { getRequestSession } from "@/lib/session";
import { foreignWritesEnabled } from "@/lib/foreign-write";
import { InstrumentError, upsertVerifiedInstrument, verifyNaverInstrument } from "@/lib/instruments";

const STATUS: Record<InstrumentError["code"], number> = {
  invalid_code: 400,
  not_found: 404,
  unsupported_nation: 422,
  unsupported_type: 422,
  unsupported_currency: 422,
  currency_mismatch: 409,
  bad_format: 502,
  upstream: 502,
};

export async function POST(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  if (!(await foreignWritesEnabled())) return NextResponse.json({ error: "찾을 수 없습니다." }, { status: 404 });

  const body = (await request.json().catch(() => null)) as { quoteCode?: unknown } | null;
  const quoteCode = typeof body?.quoteCode === "string" ? body.quoteCode.trim() : "";
  if (!quoteCode) return NextResponse.json({ error: "quoteCode 가 필요합니다." }, { status: 400 });

  try {
    const { instrument, quote } = await verifyNaverInstrument(quoteCode);
    const row = await upsertVerifiedInstrument(instrument);
    return NextResponse.json(
      {
        instrument: {
          id: row.id,
          ticker: row.ticker,
          quoteSource: row.quote_source,
          quoteCode: row.quote_code,
          market: row.market,
          nationCode: row.nation_code,
          currency: row.currency_code,
          name: row.name,
          assetType: row.asset_type,
        },
        // 확인할 때 받은 시세(원본 통화 Decimal 문자열). 저장하지 않는다.
        quote: { price: quote.price, currency: quote.currency, marketStatus: quote.marketStatus, localTradedAt: quote.localTradedAt },
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof InstrumentError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: STATUS[error.code] });
    }
    throw error;
  }
}
