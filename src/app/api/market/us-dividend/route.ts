// 미국 종목 배당 제안값 — Nasdaq → Yahoo 순서(src/lib/us-dividend.ts). 저장하지 않는다.
//
// GET /api/market/us-dividend?symbol=AAPL[&quantity=12.5][&currency=USD][&minorUnit=2]
//   - 로그인한 사용자만(외부 호출을 익명에게 열지 않는다).
//   - symbol 형식이 틀리면 400(외부로 보내지 않는다). quantity·minorUnit 형식이 틀려도 400.
//   - 외부 출처가 모두 실패하면 200 + 빈 목록(서버 로그만 남긴다).
// 응답: { symbol, source, suggestions: [{ source, currency, perShareAmount, exDate, payDate|null, basis:"gross", grossTotal|null }] }
//   grossTotal = 주당 금액 × quantity 를 minorUnit 자리로 반올림(decimal). quantity 가 없거나 행 통화가 currency 와 다르면 null.
// quantity·currency 는 이 서버 안에서만 쓰고 외부로 보내지 않는다.
import { NextResponse } from "next/server";
import { getRequestSession } from "@/lib/session";
import { getUsDividends, grossTotal, normalizeUsSymbol, parseMinorUnitParam, parseQuantity, usEasternToday } from "@/lib/us-dividend";

const CURRENCY_CODE = /^[A-Z]{3}$/;

export async function GET(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const symbol = normalizeUsSymbol(searchParams.get("symbol"));
  if (!symbol) return NextResponse.json({ error: "종목 코드 형식이 아닙니다.", suggestions: [] }, { status: 400 });

  const quantity = parseQuantity(searchParams.get("quantity"));
  if (quantity === "invalid") return NextResponse.json({ error: "수량 형식이 아닙니다.", suggestions: [] }, { status: 400 });
  const minorUnit = parseMinorUnitParam(searchParams.get("minorUnit"));
  if (minorUnit === "invalid") return NextResponse.json({ error: "통화 자릿수 형식이 아닙니다.", suggestions: [] }, { status: 400 });
  const currencyParam = searchParams.get("currency");
  if (currencyParam !== null && !CURRENCY_CODE.test(currencyParam)) {
    return NextResponse.json({ error: "통화 코드 형식이 아닙니다.", suggestions: [] }, { status: 400 });
  }

  // 지급일은 미국 날짜다 — UTC 날짜로 보면 동부 저녁에 내일 지급분이 '이미 받은 배당'에 섞인다
  const today = usEasternToday(new Date());
  const { source, suggestions } = await getUsDividends(symbol, today);

  return NextResponse.json({
    symbol,
    source,
    suggestions: suggestions.map((s) => ({
      ...s,
      grossTotal:
        quantity && (currencyParam === null || currencyParam === s.currency) ? grossTotal(s.perShareAmount, quantity, minorUnit) : null,
    })),
  });
}
