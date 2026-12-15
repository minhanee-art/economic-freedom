// 매일 16:10 KST (평일) 포트폴리오 수익률 트래킹 → 텔레그램 전송
//
// 다중 통화(PR4)
// - 시장을 종목코드 모양(숫자면 국내)으로 짐작하지 않는다. 보유의 통화(holdings.currency_code)와 종목 마스터(instruments)로 정한다.
//   · 기준 통화(원화) 보유: KIS 국내 시세(instruments.quote_code, 없으면 종목코드)
//   · 외화 보유: instruments.quote_code 로 네이버 해외 시세(응답 통화가 보유 통화와 같을 때만)
//   · 시세를 못 받으면 저장된 현재가(current_price_dec)를 쓰고 그 사실을 메시지에 표시한다.
// - 환율은 하드코딩하지 않고 환율 모듈(getFxRateWithFallback)로 구한다. 환율이 없는 외화 보유는 원화 합계에서 뺀다.
// - 계좌별로 나눠 보고한다(원가 JOIN 에 account_id 포함). ?accountId=<id> 로 한 계좌만 보낼 수 있다.
// - 금액 계산·합산은 money.ts / valuation.ts(Decimal).
// - 리포트와 함께 계좌별 오늘(KST) 평가 스냅샷을 저장한다(portfolio_value_snapshots). "저장된 현재가"로만 쓴다:
//   1) 받은 시세를 holdings.current_price_dec 에 먼저 저장한다(화면 갱신 경로와 같은 규칙 — src/lib/holding-prices.ts).
//      UPDATE … RETURNING 으로 실제로 저장된 보유를 확인한다. 시세를 조회한 종목(보유 code·instrument 연결·quote_code)이 저장 시점에도
//      같은 보유만 저장한다 — 조회 도중 종목코드가 바뀐 보유는 저장되지 않아 그 계좌 스냅샷도 건너뛴다(price_not_stored).
//   2) 화면 방문 경로와 완전히 같은 함수(recordDailyPortfolioSnapshot → loadValuation, 값 덮어쓰기 없음)로 계좌마다 평가한다.
//      평가에 들어간 보유(수량 > 0)가 모두 "이번 실행에서 시세를 받아 저장을 확인한 보유"일 때만 쓴다. 그래야 뒤이은 화면 조회가
//      같은 날 줄을 다시 써도 같은 값이다. 하나라도 아니면(시세 못 받음·외화 입력 플래그 꺼짐·UPDATE 실패·조회 도중 추가된 보유)
//      그 계좌는 건너뛰고 이유를 응답에 남긴다(틀린 값이 기록으로 굳는 것이 빈 날보다 나쁘다).
//      저장 뒤 평가 전에 화면의 시세 갱신이 끼어들어 현재가가 바뀐 경우는 허용한다(그 값도 실시간 시세이고, 저장된 값으로 평가했으니
//      화면 조회와 어긋나지 않는다). 몇 개였는지만 응답에 남긴다(priceChangedAfterStore).
//   · 알려진 한계(고치지 않음): 화면 조회(/api/portfolio-returns)가 이 크론의 현재가 저장 "전"에 옛 현재가를 읽고, 크론의 스냅샷
//     저장 "뒤"에 쓰면 그날 줄은 옛 현재가 기준 값이 된다(스냅샷 upsert 는 화면·크론 모두 무조건 갱신, advisory lock 은 쓰기만
//     직렬화한다). 평일 16:00 크론과 같은 순간의 화면 조회에서만 생기고, 그날 화면을 다시 열면 저장된 새 현재가로 다시 계산돼 고쳐진다.
//   · 대상은 사용자의 모든 포트폴리오 계좌다(?accountId= 면 그 계좌). 보유가 없는 계좌 중 전량 매도·보유 삭제로 비게 된 계좌는
//     화면 경로와 같은 0원 스냅샷을 쓴다(그래야 기간 수익률의 비교 기준이 매도 전 스냅샷으로 남지 않는다). 종목이 한 번도 없던
//     계좌(보유 행이 하나도 없고, 의미 있는 스냅샷 — 평가액·원가가 0 이 아니거나 fx_missing — 도 없는 계좌)는 0원 줄을 쓰지 않고
//     건너뛴다(skipped / never_held, 실패가 아니라 HTTP 상태는 그대로). 이미 저장된 0원 행은 지우지 않는다.
//     알려진 한계: 스냅샷이 한 번도 남기 전에(또는 유일한 0이 아닌 줄이 같은 날 0원으로 덮인 뒤) 보유 행이 지워진 계좌도 기록으로
//     구분할 수 없어 never_held 로 건너뛴다. 남은 매도 전 기록이 없으므로 기간 수익률이 틀려지지는 않고 '기준 스냅샷 없음'이 된다.
//     모두 비면 "보유 종목 없음"(400).
//   · 계좌별 평가·저장은 병렬이다 — 계좌마다 다른 줄·다른 잠금 키이고, 환율은 위에서 이미 조회해 캐시·진행 중 요청 공유가 된다.
//   · 스냅샷 저장 실패가 텔레그램 전송을 막지 않고, 전송 실패가 스냅샷 저장을 막지 않는다. 휴장일에도 저장한다(전일 종가 평가).
//   · 스냅샷 준비(계좌 목록 조회 포함)부터 저장까지의 예외는 격리한다 — 그날 스냅샷은 쓰지 않고 이유를 남기며 리포트는 보낸다.
//   · 시세 저장이나 스냅샷 준비·저장이 예외로 실패하거나 전송이 실패하면 500(Vercel 로그에 보이게). 의도적으로 건너뛴 것은 실패가 아니다.
//   · 대상은 REPORT_USER_ID(또는 REPORT_USER_EMAIL) 한 사용자뿐이다.
import { NextResponse, type NextRequest } from "next/server";
import { isCronAuthorized } from "@/lib/cron-auth";
import { sql } from "@/lib/db";
import { sendTelegramMessage } from "@/lib/telegram";
import { recordDailyPortfolioSnapshot } from "@/lib/portfolio-returns";
import { storeLiveHoldingPrices } from "@/lib/holding-prices";
import { getKisToken, getKisPrice } from "@/lib/kis";
import { fetchNaverWorldQuotes } from "@/lib/naver-world-price";
import { parseDecimal, parseMinorUnit, roundToMinorUnit, sumDecimals, toDecimalString, type Dec } from "@/lib/money";
import { BASE_CURRENCY, valueHolding, type HoldingValuation } from "@/lib/valuation";
import { resolveFxSnapshots } from "@/lib/valuation-data";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolveUserId(): Promise<string | null> {
  const directId = process.env.REPORT_USER_ID;
  if (directId) return directId;
  const email = process.env.REPORT_USER_EMAIL;
  if (!email) return null;
  const [row] = await sql`SELECT id FROM users WHERE email = ${email}`;
  return (row?.id as string) ?? null;
}

type Row = {
  id: string;
  account_id: string;
  account_name: string;
  code: string;
  name: string;
  currency_code: string;
  shares_dec: string | null;
  current_price_dec: string | null;
  total_cost_dec: string | null;
  total_shares_dec: string | null;
  total_settled_krw: string | null;
  quote_code: string | null;
  instrument_id: string | null;
};

type Priced = { row: Row; price: string | null; live: boolean };

/** 기준 통화 보유 시세(KIS). 키가 없거나 실패하면 null */
async function fetchBasePrices(rows: Row[]): Promise<Map<string, string>> {
  const prices = new Map<string, string>();
  const appkey = process.env.KIS_APP_KEY ?? "";
  const appsecret = process.env.KIS_APP_SECRET ?? "";
  if (rows.length === 0 || !appkey) return prices;
  try {
    const token = await getKisToken(appkey, appsecret);
    const results = await Promise.all(rows.map((r) => getKisPrice(r.quote_code ?? r.code, token, appkey, appsecret)));
    rows.forEach((r, i) => {
      const result = results[i];
      if (result && Number.isFinite(result.price) && result.price > 0) prices.set(r.id, String(result.price));
    });
  } catch {
    // 저장된 현재가로 대신한다
  }
  return prices;
}

/** 외화 보유 시세(네이버 해외). 응답 통화가 보유 통화와 다르면 쓰지 않는다. */
async function fetchForeignPrices(rows: Row[]): Promise<Map<string, string>> {
  const prices = new Map<string, string>();
  const withCode = rows.filter((r) => r.quote_code);
  if (withCode.length === 0) return prices;
  const { quotes } = await fetchNaverWorldQuotes(withCode.map((r) => r.quote_code as string));
  for (const r of withCode) {
    const quote = quotes[r.quote_code as string];
    if (quote && quote.currency === r.currency_code) prices.set(r.id, quote.price);
  }
  return prices;
}

function formatBase(value: Dec): string {
  return `${roundToMinorUnit(value, BASE_CURRENCY.minorUnit).toNumber().toLocaleString()}원`;
}

/** 원본 통화 금액 표시 — 자릿수는 currencies.minor_unit(모르면 반올림하지 않음) */
function formatOriginal(value: Dec, currency: string, minorUnits: Map<string, number>): string {
  if (currency === BASE_CURRENCY.code) return formatBase(value);
  const unit = minorUnits.get(currency);
  return `${unit === undefined ? toDecimalString(value) : toDecimalString(value, unit)} ${currency}`;
}

async function loadMinorUnits(): Promise<Map<string, number>> {
  const rows = (await sql`SELECT code, minor_unit FROM currencies`) as { code: string; minor_unit: unknown }[];
  return new Map(rows.map((r) => [r.code, parseMinorUnit(r.minor_unit)]));
}

function pnlPct(v: HoldingValuation): number | null {
  if (!v.included || v.costBase === null || v.pnlBase === null || !v.costBase.greaterThan(0)) return null;
  return v.pnlBase.dividedBy(v.costBase).times(100).toNumber();
}

type SnapshotOutcome = {
  accountId: string;
  /** saved = 썼다, skipped = 의도적으로 건너뜀, failed = 예외 */
  status: "saved" | "skipped" | "failed";
  /**
   * skipped 이유: holding_changed(시세 조회 뒤 생긴·바뀐 보유) | price_not_received(시세 못 받음) | price_not_stored(현재가 저장 안 됨)
   * | never_held(종목이 한 번도 없던 계좌 — 0원 스냅샷을 쓰지 않는다)
   */
  reason?: string;
  error?: string;
  /** 저장 뒤 평가 전에 다른 갱신으로 현재가가 바뀐 보유 수(허용) */
  priceChangedAfterStore?: number;
};

type PriceStore = { stored: number; error?: string };

/** 방금 받은 시세를 보유 현재가로 저장하고, 실제로 저장된 보유(id → 저장된 단가)를 돌려준다. 실패해도 던지지 않는다. */
async function savePrices(userId: string, priced: Priced[]): Promise<{ result: PriceStore; storedPrices: Map<string, string> }> {
  const items = priced
    .filter((p) => p.live && p.price)
    .map((p) => ({
      id: p.row.id,
      accountId: p.row.account_id,
      currencyCode: p.row.currency_code,
      price: p.price as string,
      // 시세를 조회할 때 쓴 종목 식별값 — 저장 시점에도 같아야 저장된다(holding-prices.ts)
      code: p.row.code,
      instrumentId: p.row.instrument_id,
      quoteCode: p.row.quote_code,
    }));
  try {
    const storedPrices = await storeLiveHoldingPrices(userId, items);
    return { result: { stored: storedPrices.size }, storedPrices };
  } catch (err) {
    return { result: { stored: 0, error: (err as Error).message }, storedPrices: new Map() };
  }
}

/**
 * 계좌마다 오늘 스냅샷을 저장한다(병렬, 계좌별 격리). 평가에 들어간 보유(수량 > 0)가 모두 이번 실행에서 시세를 받아 저장을 확인한
 * 보유일 때만 쓴다. neverHeld 계좌는 저장 시점의 보유(guard 의 holdings)도 비어 있을 때만 건너뛴다 — 그 사이 보유가 생겼으면
 * 아래 기존 규칙(조회하지 않은 보유 = holding_changed)을 따른다.
 */
async function saveSnapshots(
  userId: string,
  accountIds: string[],
  neverHeld: ReadonlySet<string>,
  priced: Priced[],
  storedPrices: ReadonlyMap<string, string>
): Promise<SnapshotOutcome[]> {
  const queried = new Set(priced.map((p) => p.row.id));
  const live = new Set(priced.filter((p) => p.live).map((p) => p.row.id));
  return Promise.all(
    accountIds.map(async (accountId): Promise<SnapshotOutcome> => {
      let priceChangedAfterStore = 0;
      try {
        const result = await recordDailyPortfolioSnapshot(userId, accountId, {
          guard: (holdings) => {
            if (holdings.length === 0 && neverHeld.has(accountId)) return "never_held";
            const ids = holdings.filter((h) => h.valuation.shares.greaterThan(0)).map((h) => String(h.holding.id));
            if (ids.some((id) => !queried.has(id))) return "holding_changed";
            if (ids.some((id) => !live.has(id))) return "price_not_received";
            if (ids.some((id) => !storedPrices.has(id))) return "price_not_stored";
            priceChangedAfterStore = holdings.filter((h) => {
              const stored = storedPrices.get(String(h.holding.id));
              return stored !== undefined && h.valuation.shares.greaterThan(0) && !parseDecimal(stored).equals(h.valuation.currentPrice);
            }).length;
            return null;
          },
        });
        return {
          accountId,
          status: result.status,
          ...(result.reason ? { reason: result.reason } : {}),
          ...(priceChangedAfterStore > 0 ? { priceChangedAfterStore } : {}),
        };
      } catch (err) {
        return { accountId, status: "failed", error: (err as Error).message };
      }
    })
  );
}

async function handle(request: NextRequest) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const userId = await resolveUserId();
  if (!userId) {
    return NextResponse.json({ error: "REPORT_USER_ID 또는 REPORT_USER_EMAIL 필요" }, { status: 400 });
  }
  const accountFilter = request.nextUrl.searchParams.get("accountId");
  if (accountFilter !== null && !UUID.test(accountFilter)) {
    return NextResponse.json({ error: "accountId 형식이 올바르지 않습니다." }, { status: 400 });
  }

  // 스냅샷 대상 = 사용자의 포트폴리오 계좌 전체(또는 지정 계좌). 보유가 없어도 대상이지만, 종목이 한 번도 없던 계좌(never_held)는
  // 저장 단계에서 건너뛴다: holdings 행이 없고 의미 있는 스냅샷(평가액·원가 ≠ 0 또는 fx_missing)도 없는 계좌. 보유는 삭제·초기화로
  // 행째 지워지므로 holdings 만 보지 않고 스냅샷 기록(오늘 줄 포함)도 본다. 같은 조회에 합쳐 실패 격리(snapshotError)가 그대로 적용된다.
  // 이 조회는 스냅샷 전용이라 실패해도 리포트는 보낸다(그날 스냅샷은 쓰지 않고 snapshotError 로 남긴다 → 500).
  let snapshotAccountIds: string[] | null = null;
  const neverHeld = new Set<string>();
  let snapshotError: string | null = null;
  try {
    const accountRows = (await sql`
      SELECT pa.id,
             (NOT EXISTS (SELECT 1 FROM holdings h WHERE h.user_id = pa.user_id AND h.account_id = pa.id)
              AND NOT EXISTS (
                SELECT 1 FROM portfolio_value_snapshots s
                WHERE s.user_id = pa.user_id AND s.account_id = pa.id
                  AND (COALESCE(s.total_value_dec, 0) <> 0 OR COALESCE(s.total_cost_dec, 0) <> 0 OR s.fx_missing)
              )) AS never_held
      FROM portfolio_accounts pa
      WHERE pa.user_id = ${userId} AND (${accountFilter}::uuid IS NULL OR pa.id = ${accountFilter}::uuid)
      ORDER BY pa.display_order ASC, pa.created_at ASC
    `) as unknown as { id: string; never_held: boolean }[];
    snapshotAccountIds = accountRows.map((a) => String(a.id));
    for (const a of accountRows) if (a.never_held === true) neverHeld.add(String(a.id));
  } catch (err) {
    snapshotError = `계좌 목록 조회 실패: ${(err as Error).message}`;
  }
  if (accountFilter !== null && snapshotAccountIds !== null && snapshotAccountIds.length === 0) {
    return NextResponse.json({ error: "계좌를 찾을 수 없습니다." }, { status: 400 });
  }

  // 보유 종목(수량 > 0) + 같은 계좌의 원가 + 종목 마스터(조회 코드)
  const rows = (await sql`
    SELECT h.id, h.account_id, pa.name AS account_name, h.code, h.name, h.currency_code,
           h.shares_dec::text AS shares_dec,
           h.current_price_dec::text AS current_price_dec,
           cb.total_cost_dec::text AS total_cost_dec, cb.total_shares_dec::text AS total_shares_dec,
           cb.total_settled_krw::text AS total_settled_krw,
           i.quote_code, h.instrument_id
    FROM holdings h
    JOIN portfolio_accounts pa ON pa.id = h.account_id AND pa.user_id = h.user_id
    LEFT JOIN cost_basis cb ON cb.holding_id = h.id AND cb.user_id = h.user_id AND cb.account_id = h.account_id
    LEFT JOIN instruments i ON i.id = h.instrument_id
    WHERE h.user_id = ${userId}
      AND (${accountFilter}::uuid IS NULL OR h.account_id = ${accountFilter}::uuid)
      AND h.shares_dec > 0
    ORDER BY pa.display_order ASC, pa.created_at ASC, h.target_pct DESC
  `) as unknown as Row[];

  if (!rows.length) {
    // 보내지는 않지만 0원 스냅샷은 쓴다(화면 경로와 같다 — 전량 매도 뒤 비교 기준이 매도 전 스냅샷이 되지 않게). 한 번도 보유가 없던 계좌만 뺀다.
    const snapshots = snapshotAccountIds === null ? [] : await saveSnapshots(userId, snapshotAccountIds, neverHeld, [], new Map());
    const failed = snapshotError !== null || snapshots.some((o) => o.status === "failed");
    return NextResponse.json({ error: "보유 종목 없음", snapshots, snapshotError }, { status: failed ? 500 : 400 });
  }

  const baseRows = rows.filter((r) => r.currency_code === BASE_CURRENCY.code);
  const foreignRows = rows.filter((r) => r.currency_code !== BASE_CURRENCY.code);
  const [minorUnits, basePrices, foreignPrices, fxMap] = await Promise.all([
    loadMinorUnits(),
    fetchBasePrices(baseRows),
    fetchForeignPrices(foreignRows),
    resolveFxSnapshots(foreignRows.map((r) => r.currency_code)),
  ]);
  const priced: Priced[] = rows.map((row) => {
    const live = basePrices.get(row.id) ?? foreignPrices.get(row.id) ?? null;
    return { row, price: live ?? row.current_price_dec, live: live !== null };
  });

  const today = new Date().toLocaleDateString("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  });

  let msg = `📊 포트폴리오 리포트\n📅 ${today}\n━━━━━━━━━━━━━━━━\n\n`;
  const all: HoldingValuation[] = [];
  let best: { name: string; pct: number } | null = null;
  let worst: { name: string; pct: number } | null = null;
  let staleCount = 0;

  const accountIds = [...new Set(rows.map((r) => r.account_id))];
  for (const accountId of accountIds) {
    const items = priced.filter((p) => p.row.account_id === accountId);
    const lines: string[] = [];
    const accountValuations: HoldingValuation[] = [];
    for (const { row, price, live } of items) {
      const v = valueHolding(
        {
          currencyCode: row.currency_code,
          shares: row.shares_dec,
          currentPrice: price,
          costOriginal: row.total_cost_dec,
          costShares: row.total_shares_dec,
          settledBase: row.total_settled_krw,
        },
        fxMap.get(row.currency_code)
      );
      accountValuations.push(v);
      if (!live) staleCount += 1;
      const pct = pnlPct(v);
      if (pct !== null) {
        if (!best || pct > best.pct) best = { name: row.name, pct };
        if (!worst || pct < worst.pct) worst = { name: row.name, pct };
      }
      const emoji = pct === null ? "▫️" : pct >= 0 ? "📈" : "📉";
      const pctText = pct === null ? "" : ` (${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%)`;
      const stale = live ? "" : " [저장된 현재가]";
      const qty = toDecimalString(v.shares);
      const original = `${formatOriginal(v.currentPrice, row.currency_code, minorUnits)} ×${qty} = ${formatOriginal(v.marketValueOriginal, row.currency_code, minorUnits)}`;
      const converted = v.isBaseCurrency
        ? ""
        : v.included
          ? ` ≈ ${formatBase(v.marketValueBase as Dec)}`
          : " (환율 없음 — 합계 제외)";
      lines.push(`${emoji} ${row.name}: ${original}${converted}${pctText}${stale}`);
    }
    all.push(...accountValuations);
    const name = items[0]?.row.account_name ?? "";
    msg += `🏦 ${name}\n${lines.join("\n")}\n\n`;
  }

  // 총 요약 (원화 환산, 환율 없는 외화 보유 제외)
  const included = all.filter((v) => v.included);
  const totalCost = sumDecimals(included.map((v) => v.costBase as Dec));
  const totalValue = sumDecimals(included.map((v) => v.marketValueBase as Dec));
  if (totalCost.greaterThan(0)) {
    const totalPct = totalValue.minus(totalCost).dividedBy(totalCost).times(100).toNumber();
    const totalPctSign = totalPct >= 0 ? "+" : "";
    msg += `━━━━━━━━━━━━━━━━\n`;
    msg += `💰 총 투자: ${formatBase(totalCost)}\n`;
    msg += `💎 현재 평가: ${formatBase(totalValue)}\n`;
    msg += `📊 총 수익률: ${totalPctSign}${totalPct.toFixed(1)}%\n\n`;
    if (best) msg += `🏆 Best: ${best.name} (${best.pct >= 0 ? "+" : ""}${best.pct.toFixed(1)}%)\n`;
    if (worst && best && worst.name !== best.name) {
      msg += `😢 Worst: ${worst.name} (${worst.pct >= 0 ? "+" : ""}${worst.pct.toFixed(1)}%)`;
    }
  }
  const excluded = all.length - included.length;
  if (excluded > 0) msg += `\n⚠️ 환율을 가져오지 못한 외화 종목 ${excluded}개는 합계에서 뺐습니다.`;
  if (staleCount > 0) msg += `\nℹ️ 시세를 받지 못한 ${staleCount}개 종목은 저장된 현재가로 계산했습니다.`;
  const fxNotes = [...fxMap.values()]
    .filter((fx) => fx.status !== "unavailable" && fx.rate)
    .map((fx) => `${fx.currency} ${toDecimalString(fx.rate as string)}원 (${fx.status === "fresh" ? "최신" : "저장값"}, ${fx.asOf})`);
  if (fxNotes.length > 0) msg += `\n💱 환율: ${fxNotes.join(", ")}`;

  // 현재가 저장 → 스냅샷 저장(계좌별 격리) → 텔레그램 전송. 저장 실패가 전송을 막지 않고, 전송 실패가 저장을 막지 않는다.
  const { result: priceStore, storedPrices } = await savePrices(userId, priced);
  const snapshots = snapshotAccountIds === null ? [] : await saveSnapshots(userId, snapshotAccountIds, neverHeld, priced, storedPrices);
  let telegramError: string | null = null;
  try {
    await sendTelegramMessage(msg, { html: false });
  } catch (err) {
    telegramError = (err as Error).message;
  }
  const failed =
    telegramError !== null || priceStore.error !== undefined || snapshotError !== null || snapshots.some((o) => o.status === "failed");
  const body = { success: !failed, holdings: rows.length, accounts: accountIds.length, snapshots, snapshotError, priceStore, telegramError };
  return NextResponse.json(body, { status: failed ? 500 : 200 });
}

export async function GET(request: NextRequest) {
  try {
    return await handle(request);
  } catch (err) {
    return NextResponse.json({ success: false, error: (err as Error).message }, { status: 500 });
  }
}
