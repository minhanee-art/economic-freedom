// 환율 불러오기 API — GET /api/fx/rate?base=USD[&date=YYYY-MM-DD] (인증 필요)
//
// - date 가 있으면 그날의 하나은행 고시(네이버 일별 목록, src/lib/fx.ts findNaverFxRateOnDate)를 돌려주고 fx_rates 에 저장한다.
//   rate_date 는 고시 기준일(한국 날짜)이다. 일별 목록에는 날짜만 있어 고시 시각(quoted_at)은 null 이다 — 시각을 지어내지 않는다.
//   목록의 가장 최신 행은 다음 고시일 행이 생길 때까지 값이 바뀌는 잠정값(provisional)이라 저장하지 않는다(stored = false).
//   저장해 두면 나중에 같은 날의 확정값과 섞이거나(value_mismatch) 잠정값이 확정값처럼 남는다.
// - 그날 고시가 없으면(주말·휴일·이력 밖) 지어내지 않고 404 와 함께 가장 가까운 이전 고시일을 '참고'로만 알려 준다.
//   그 날의 값을 대신 넣지 않는다 — 쓰려면 그 날짜로 다시 불러온다.
// - date 가 없으면 현재 환율(getFxRateWithFallback: 최신 조회 → 실패 시 저장된 마지막 값)을 같은 응답 형태로 돌려준다.
//   현재 환율은 조회할 때 fx_rates 에 저장된다(fx.ts getCurrentFxRate).
// - 통화는 currencies 표의 켜진 통화만 받는다(코드에 통화 이름을 쓰지 않는다).
import { NextResponse } from "next/server";
import { getRequestSession } from "@/lib/session";
import { FxError, findNaverFxRateOnDate, getFxRateWithFallback, saveFxQuote, type FxQuote } from "@/lib/fx";

const CURRENCY_PARAM = /^[A-Z]{3}$/;
const DATE_PARAM = /^\d{4}-\d{2}-\d{2}$/;

type RateBody = {
  base: string;
  quote: string;
  /** 1 단위 기준 환율(Decimal 문자열) */
  rate: string;
  /** 출처 원문 값과 고시 단위 */
  quoted_rate: string;
  quoted_unit: number;
  source: string;
  rate_kind: string;
  /** 고시 기준일(한국 날짜) */
  rate_date: string;
  /** 고시 시각(ISO). 출처가 시각을 주지 않으면 null */
  quoted_at: string | null;
  /** fresh = 방금 조회, stored = 조회 실패로 저장된 마지막 값, historical = 지정한 날짜의 일별 고시 */
  status: "fresh" | "stored" | "historical";
  /** 일별 목록의 최신 행 — 값이 바뀔 수 있는 잠정값 */
  provisional: boolean;
  /** fx_rates 에 저장된 행 id(저장하지 않았으면 null) */
  fx_rate_id: string | null;
  stored: boolean;
  is_stale?: boolean;
};

function body(quote: FxQuote, extra: Pick<RateBody, "status" | "provisional" | "fx_rate_id" | "stored"> & { is_stale?: boolean }): RateBody {
  return {
    base: quote.baseCurrency,
    quote: quote.quoteCurrency,
    rate: quote.rate,
    quoted_rate: quote.quotedRate,
    quoted_unit: quote.quotedUnit,
    source: quote.source,
    rate_kind: quote.rateKind,
    rate_date: quote.rateDate,
    quoted_at: quote.quotedAt,
    ...extra,
  };
}

function fxErrorResponse(error: unknown) {
  if (error instanceof FxError) {
    if (error.code === "unsupported_currency") return NextResponse.json({ error: error.message, code: error.code }, { status: 400 });
    if (error.code === "invalid_date") return NextResponse.json({ error: error.message, code: error.code }, { status: 400 });
    return NextResponse.json({ error: error.message, code: error.code }, { status: 502 });
  }
  throw error;
}

export async function GET(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const base = (searchParams.get("base") ?? "").trim().toUpperCase();
  const date = searchParams.get("date");
  if (!CURRENCY_PARAM.test(base)) return NextResponse.json({ error: "base 는 3자리 통화 코드여야 합니다." }, { status: 400 });
  if (date !== null && !DATE_PARAM.test(date)) return NextResponse.json({ error: "date 는 YYYY-MM-DD 형식이어야 합니다." }, { status: 400 });

  if (date === null) {
    let result;
    try {
      result = await getFxRateWithFallback(base);
    } catch (error) {
      return fxErrorResponse(error);
    }
    if (result.status === "unavailable") {
      if (result.error === "unsupported_currency") {
        return NextResponse.json({ error: `환율을 조회할 수 없는 통화입니다: ${base}`, code: result.error }, { status: 400 });
      }
      return NextResponse.json({ error: "환율을 가져오지 못했고 저장된 값도 없습니다.", code: result.error }, { status: 502 });
    }
    return NextResponse.json(
      body(result.quote, {
        status: result.status,
        provisional: false,
        fx_rate_id: result.quote.fxRateId,
        stored: true,
        is_stale: result.isStale,
      })
    );
  }

  let found;
  try {
    found = await findNaverFxRateOnDate(base, date);
  } catch (error) {
    return fxErrorResponse(error);
  }
  if (found.status === "no_quote") {
    return NextResponse.json(
      {
        error: `${date} 에는 ${base} 고시 환율이 없습니다(주말·휴일 등). 다른 날짜의 값을 대신 넣지 않습니다.`,
        code: "no_quote",
        date,
        // 참고용 — 자동으로 대입하지 않는다. 쓰려면 이 날짜로 다시 불러온다.
        nearest_previous_date: found.nearestPreviousDate,
      },
      { status: 404 }
    );
  }
  const { provisional, ...quote } = found.quote;
  if (provisional) {
    return NextResponse.json(body(quote, { status: "historical", provisional: true, fx_rate_id: null, stored: false }));
  }
  try {
    const saved = await saveFxQuote(quote);
    return NextResponse.json(body(saved, { status: "historical", provisional: false, fx_rate_id: saved.fxRateId, stored: true }));
  } catch (error) {
    return fxErrorResponse(error);
  }
}
