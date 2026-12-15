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
// - 리포트와 함께 계좌별 오늘(KST) 평가 스냅샷을 저장한다(portfolio_value_snapshots). 화면 방문 경로와 같은 함수
//   (recordDailyPortfolioSnapshot → loadValuation)로 계산하고 방금 받은 시세만 덮어쓴다.
//   · 계좌의 보유 중 하나라도 시세를 못 받아 저장된 현재가로 대신했으면 그 계좌는 저장하지 않는다(틀린 값이 기록으로 굳는 것이 빈 날보다 나쁘다).
//   · 스냅샷 저장 실패가 텔레그램 전송을 막지 않고, 전송 실패가 스냅샷 저장을 막지 않는다. 휴장일에도 저장한다(전일 종가 평가).
//   · 받은 시세는 holdings.current_price_dec 에도 저장한다(화면 갱신 경로와 같은 규칙 — src/lib/holding-prices.ts). 그래야 시세 갱신 없이
//     불린 화면 방문 경로(/api/portfolio-returns)가 오래된 저장 현재가로 이 스냅샷을 덮어쓰지 않는다. 저장 실패는 스냅샷·전송을 막지 않는다.
//   · 대상은 REPORT_USER_ID(또는 REPORT_USER_EMAIL) 한 사용자뿐이다.
import { NextResponse, type NextRequest } from "next/server";
import { isCronAuthorized } from "@/lib/cron-auth";
import { sql } from "@/lib/db";
import { sendTelegramMessage } from "@/lib/telegram";
import { recordDailyPortfolioSnapshot } from "@/lib/portfolio-returns";
import { normalizeLivePrice, storeLiveHoldingPrices } from "@/lib/holding-prices";
import { getKisToken, getKisPrice } from "@/lib/kis";
import { fetchNaverWorldQuotes } from "@/lib/naver-world-price";
import { parseMinorUnit, roundToMinorUnit, sumDecimals, toDecimalString, type Dec } from "@/lib/money";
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

type SnapshotOutcome = { accountId: string; status: "saved" | "skipped_stale_price" | "failed"; error?: string };

/** 방금 받은 시세를 보유 현재가로 저장한다. 시세를 못 받은 보유는 건드리지 않는다. 실패해도 던지지 않는다. */
async function savePrices(userId: string, priced: Priced[]): Promise<{ stored: number; error?: string }> {
  const items = priced
    .filter((p) => p.live && p.price)
    .map((p) => ({ id: p.row.id, accountId: p.row.account_id, currencyCode: p.row.currency_code, price: p.price as string }));
  try {
    return { stored: await storeLiveHoldingPrices(userId, items) };
  } catch (err) {
    return { stored: 0, error: (err as Error).message };
  }
}

/** 계좌마다 오늘 스냅샷을 저장한다. 시세를 못 받은 보유가 있는 계좌는 건너뛴다. */
async function saveSnapshots(userId: string, accountIds: string[], priced: Priced[]): Promise<SnapshotOutcome[]> {
  const outcomes: SnapshotOutcome[] = [];
  for (const accountId of accountIds) {
    const items = priced.filter((p) => p.row.account_id === accountId);
    if (items.some((p) => !p.live)) {
      outcomes.push({ accountId, status: "skipped_stale_price" });
      continue;
    }
    const overrides = new Map(items.map((p) => [p.row.id, normalizeLivePrice(p.row.currency_code, p.price as string)]));
    try {
      await recordDailyPortfolioSnapshot(userId, accountId, { priceOverrides: overrides });
      outcomes.push({ accountId, status: "saved" });
    } catch (err) {
      outcomes.push({ accountId, status: "failed", error: (err as Error).message });
    }
  }
  return outcomes;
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

  // 보유 종목(수량 > 0) + 같은 계좌의 원가 + 종목 마스터(조회 코드)
  const rows = (await sql`
    SELECT h.id, h.account_id, pa.name AS account_name, h.code, h.name, h.currency_code,
           h.shares_dec::text AS shares_dec,
           h.current_price_dec::text AS current_price_dec,
           cb.total_cost_dec::text AS total_cost_dec, cb.total_shares_dec::text AS total_shares_dec,
           cb.total_settled_krw::text AS total_settled_krw,
           i.quote_code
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
    return NextResponse.json({ error: "보유 종목 없음" }, { status: 400 });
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

  // 스냅샷 저장(계좌별 격리) → 텔레그램 전송. 둘은 서로의 실패에 영향받지 않는다.
  const priceStore = await savePrices(userId, priced);
  const snapshots = await saveSnapshots(userId, accountIds, priced);
  let telegramError: string | null = null;
  try {
    await sendTelegramMessage(msg, { html: false });
  } catch (err) {
    telegramError = (err as Error).message;
  }
  const body = { success: telegramError === null, holdings: rows.length, accounts: accountIds.length, snapshots, priceStore, telegramError };
  return NextResponse.json(body, { status: telegramError === null ? 200 : 500 });
}

export async function GET(request: NextRequest) {
  try {
    return await handle(request);
  } catch (err) {
    return NextResponse.json({ success: false, error: (err as Error).message }, { status: 500 });
  }
}
