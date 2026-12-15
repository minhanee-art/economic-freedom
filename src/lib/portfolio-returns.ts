// 계좌별 포트폴리오 기간 수익률 스냅샷/계산
// 다중 통화(PR4): 현재 평가는 새 NUMERIC 컬럼과 환율로 원화(기준 통화) 환산해 구한다(src/lib/valuation-data.ts).
// - 스냅샷은 기준 통화로 저장한다(currency_code = 기준 통화). 환율이 없어 뺀 외화 보유가 있으면 fx_missing = true.
// - 평가에 쓴 환율은 portfolio_value_snapshot_fx_rates 에 연결한다(같은 날 다시 쓰면 연결을 바꾼다).
// - 같은 날 줄은 "더 늦게 읽은 평가"만 덮어쓴다(낙관적 조건). 평가할 행을 읽기 전에 DB 시각(now())을 잡아 updated_at 에 넣고,
//   기존 줄의 updated_at 이 그보다 이전일 때만 갱신한다. 읽은 뒤에 더 새로 읽은 쓰기가 먼저 끝났으면 이쪽(오래된 읽기)을 버린다.
//   → updated_at 은 "그 값을 계산하려고 읽기 시작한 DB 시각"이다(쓴 시각보다 조금 이르다). 환율 연결 교체도 이긴 쪽만 한다.
// - 현재 평가나 비교 스냅샷이 불완전(fx_missing)하면 그 기간 수익률은 계산하지 않는다(excludedReason = "fx_missing").
import { sql } from "@/lib/db";
import { parseDecimal, parseMinorUnit, roundToMinorUnit, toDecimalString, type Dec } from "@/lib/money";
import { BASE_CURRENCY } from "@/lib/valuation";
import { loadValuation, type FxResolver, type ValuedHolding } from "@/lib/valuation-data";
import { ensureTelegramLinkSchema, toTelegramLinkStatus } from "@/lib/telegram-link";

export type ReturnPeriodKey = "day" | "week" | "month";

export type PortfolioReturnPeriod = {
  key: ReturnPeriodKey;
  label: string;
  targetDate: string;
  snapshotDate: string | null;
  valueChange: number | null;
  netContribution: number | null;
  returnAmount: number | null;
  returnPct: number | null;
  /** fx_missing = 현재 평가 또는 비교 스냅샷에 환율이 없어 뺀 외화 보유가 있어 수익률을 계산하지 않음 */
  excludedReason?: "fx_missing" | null;
};

export type PortfolioReturnSummary = {
  accountId: string;
  accountName: string;
  /** 소유 확인(연결 코드)을 마친 chat_id만. 미확인 chat_id는 null — 리포트 발송 대상이 아니다. */
  telegramChatId: string | null;
  /** 확인된 chat_id 끝 4자리(화면 표시용) */
  telegramChatIdMasked: string | null;
  /** 예전에 직접 입력한 미확인 chat_id가 남아 있어 다시 연결해야 한다 */
  telegramNeedsRelink: boolean;
  asOfDate: string;
  totalValue: number;
  totalCost: number;
  totalPnL: number;
  totalPnLPct: number;
  periods: Record<ReturnPeriodKey, PortfolioReturnPeriod>;
  /** 기존 금액 필드의 통화 */
  baseCurrency?: string;
  /** true = 환율이 없어 원화 합계에서 뺀 외화 보유가 있음(오늘 스냅샷 fx_missing) */
  valuationIncomplete?: boolean;
};

type SnapshotRow = {
  snapshot_date: string;
  total_value: string;
  total_cost: string;
  fx_missing: boolean;
};

type CurrentTotals = {
  totalValue: Dec;
  totalCost: Dec;
  incomplete: boolean;
  fxRateIds: string[];
  /** 평가할 행을 읽기 전에 잡은 DB 시각(now()::text — 마이크로초까지 그대로 돌려보낸다) */
  readAt: string;
  holdings: ValuedHolding[];
};

/**
 * 스냅샷을 쓰기 전에 평가에 들어간 보유를 보고 저장 여부를 정한다. 건너뛸 이유(문자열)를 돌려주면 쓰지 않는다.
 * 크론이 "이번 실행에서 시세를 받아 저장을 확인한 보유로만 평가했는지"를 확인할 때 쓴다.
 */
export type SnapshotGuard = (holdings: readonly ValuedHolding[]) => string | null;

export type DailySnapshotResult = {
  /** saved = 썼다, superseded = 더 늦게 읽은 평가가 이미 있어 버렸다, skipped = guard 가 막았다 */
  status: "saved" | "superseded" | "skipped";
  reason?: string;
  snapshotDate: string;
  totalValue: string;
  totalCost: string;
  fxMissing: boolean;
};

const PERIODS: { key: ReturnPeriodKey; label: string; days: number }[] = [
  { key: "day", label: "일별", days: 1 },
  { key: "week", label: "주간", days: 7 },
  { key: "month", label: "월간", days: 30 },
];

let schemaReady: Promise<void> | null = null;

/**
 * 스냅샷 조회 인덱스를 보장한다. 표 portfolio_value_snapshots 는 scripts/schema/base.sql + 마이그레이션이 만든다
 * (0001 이 total_*_dec·currency_code·fx_missing 을 더했고 0007 이 옛 total_value·total_cost 를 지웠다). 예전의 런타임
 * CREATE TABLE(옛 컬럼 NOT NULL, *_dec 없음)은 어느 마이그레이션 상태와도 맞지 않는 표를 만들어 지웠다.
 */
export async function ensurePortfolioReturnSchema(): Promise<void> {
  schemaReady ??= (async () => {
    await sql`
      CREATE INDEX IF NOT EXISTS idx_portfolio_value_snapshots_lookup
      ON portfolio_value_snapshots(user_id, account_id, snapshot_date DESC)
    `;
  })();
  await schemaReady;
}

export async function getPortfolioReturnSummary(
  userId: string,
  accountId: string,
  options: { fxResolver?: FxResolver } = {}
): Promise<PortfolioReturnSummary> {
  await ensurePortfolioReturnSchema();
  await ensureTelegramLinkSchema();
  const today = toKstDateKey(new Date());
  const [account] = await sql`
    SELECT id, name, telegram_chat_id, telegram_chat_verified_at
    FROM portfolio_accounts
    WHERE id = ${accountId} AND user_id = ${userId}
  `;
  if (!account) throw new Error("계좌를 찾을 수 없습니다.");

  const current = await getCurrentPortfolioTotals(userId, accountId, options.fxResolver);
  await upsertPortfolioSnapshot(userId, accountId, today, current);

  const periodEntries = await Promise.all(
    PERIODS.map(async (period) => {
      const targetDate = addDays(today, -period.days);
      const snapshot = await getSnapshotOnOrBefore(userId, accountId, targetDate);
      return [
        period.key,
        buildPeriodReturn(period.key, period.label, targetDate, current, snapshot),
      ] as const;
    })
  );

  const telegram = toTelegramLinkStatus(account);
  const totalValue = current.totalValue.toNumber();
  const totalCost = current.totalCost.toNumber();
  const totalPnL = current.totalValue.minus(current.totalCost).toNumber();
  const totalPnLPct = totalCost > 0 ? (totalPnL / totalCost) * 100 : 0;

  return {
    accountId,
    accountName: String(account.name),
    telegramChatId: telegram.verifiedChatId,
    telegramChatIdMasked: telegram.chatIdMasked,
    telegramNeedsRelink: telegram.needsRelink,
    asOfDate: today,
    totalValue,
    totalCost,
    totalPnL,
    totalPnLPct,
    periods: Object.fromEntries(periodEntries) as Record<ReturnPeriodKey, PortfolioReturnPeriod>,
    baseCurrency: BASE_CURRENCY.code,
    valuationIncomplete: current.incomplete,
  };
}

/**
 * 오늘(KST) 스냅샷 한 줄을 저장한다 — 화면 방문 경로(getPortfolioReturnSummary)와 같은 평가·반올림·fx_missing·쓰기 조건.
 * 저장된 현재가(holdings.current_price_dec)로만 평가한다(값을 덮어쓸 수단이 없다 — 그래야 뒤이은 화면 조회가 같은 값을 쓴다).
 * guard 가 이유를 돌려주면 쓰지 않는다. 같은 날 다시 불러도 한 줄이다(upsert).
 */
export async function recordDailyPortfolioSnapshot(
  userId: string,
  accountId: string,
  options: { fxResolver?: FxResolver; guard?: SnapshotGuard } = {}
): Promise<DailySnapshotResult> {
  await ensurePortfolioReturnSchema();
  const snapshotDate = toKstDateKey(new Date());
  const current = await getCurrentPortfolioTotals(userId, accountId, options.fxResolver);
  const result = {
    snapshotDate,
    totalValue: current.totalValue.toString(),
    totalCost: current.totalCost.toString(),
    fxMissing: current.incomplete,
  };
  const reason = options.guard?.(current.holdings) ?? null;
  if (reason !== null) return { status: "skipped", reason, ...result };
  const written = await upsertPortfolioSnapshot(userId, accountId, snapshotDate, current);
  return { status: written ? "saved" : "superseded", ...result };
}

export function formatReturnReport(summary: PortfolioReturnSummary): string {
  const lines = [
    `📊 ${summary.accountName} 수익률 리포트`,
    `📅 ${summary.asOfDate}`,
    "━━━━━━━━━━━━━━━━",
    `💎 평가금액: ${formatKRW(summary.totalValue)}`,
    `💰 총 원가: ${formatKRW(summary.totalCost)}`,
    `📈 누적 손익: ${formatSignedKRW(summary.totalPnL)} (${formatSignedPct(summary.totalPnLPct)})`,
    "",
    "기간별 수익률(입출금/추가매수 원가 변동 보정)",
    formatPeriodLine(summary.periods.day),
    formatPeriodLine(summary.periods.week),
    formatPeriodLine(summary.periods.month),
  ];
  return lines.join("\n");
}

function buildPeriodReturn(
  key: ReturnPeriodKey,
  label: string,
  targetDate: string,
  current: CurrentTotals,
  snapshot: SnapshotRow | null
): PortfolioReturnPeriod {
  const empty = {
    key,
    label,
    targetDate,
    snapshotDate: snapshot?.snapshot_date ?? null,
    valueChange: null,
    netContribution: null,
    returnAmount: null,
    returnPct: null,
  };
  if (!snapshot) return { ...empty, excludedReason: null };
  // 불완전한 평가끼리 비교하면 빠진 종목만큼 수익률이 틀어진다 → 계산하지 않는다
  if (current.incomplete || snapshot.fx_missing) return { ...empty, excludedReason: "fx_missing" };

  const previousValue = parseDecimal(snapshot.total_value);
  const previousCost = parseDecimal(snapshot.total_cost);
  const valueChange = current.totalValue.minus(previousValue);
  const netContribution = current.totalCost.minus(previousCost);
  const returnAmount = valueChange.minus(netContribution);
  const previousValueNumber = previousValue.toNumber();
  const returnAmountNumber = returnAmount.toNumber();
  const returnPct = previousValueNumber > 0 ? (returnAmountNumber / previousValueNumber) * 100 : null;

  return {
    key,
    label,
    targetDate,
    snapshotDate: snapshot.snapshot_date,
    valueChange: valueChange.toNumber(),
    netContribution: netContribution.toNumber(),
    returnAmount: returnAmountNumber,
    returnPct,
    excludedReason: null,
  };
}

/** 계좌의 현재 평가(원화 환산). 환율이 없어 뺀 외화 보유가 있으면 incomplete. */
async function getCurrentPortfolioTotals(userId: string, accountId: string, fxResolver?: FxResolver): Promise<CurrentTotals> {
  // 읽기 전에 잡는다 — 이 시각 뒤에 끝난 쓰기는 이번 읽기에 보였을 수도, 안 보였을 수도 있다(그래서 이 시각이 "가장 이른 경우"다).
  const [clock] = await sql`SELECT now()::text AS read_at`;
  const readAt = String(clock.read_at);
  const valuation = await loadValuation(userId, accountId, { fxResolver });
  const fxRateIds = new Set<string>();
  for (const { valuation: v } of valuation.holdings) {
    if (v.included && v.fx.fxRateId) fxRateIds.add(v.fx.fxRateId);
  }
  return {
    totalValue: valuation.totals.marketValueBase,
    totalCost: valuation.totals.costBase,
    incomplete: valuation.totals.incomplete,
    fxRateIds: [...fxRateIds].sort(),
    readAt,
    holdings: valuation.holdings,
  };
}

/** 기준 통화의 currencies.minor_unit (프로세스마다 한 번 읽는다. 표에 없으면 BASE_CURRENCY 설정값) */
let baseMinorUnit: Promise<number> | null = null;
function getBaseMinorUnit(): Promise<number> {
  baseMinorUnit ??= (async () => {
    const [row] = await sql`SELECT minor_unit FROM currencies WHERE code = ${BASE_CURRENCY.code}`;
    return row ? parseMinorUnit(row.minor_unit) : BASE_CURRENCY.minorUnit;
  })().catch((error) => {
    baseMinorUnit = null;
    throw error;
  });
  return baseMinorUnit;
}

/** 썼으면 true, 더 늦게 읽은 평가가 이미 같은 날 줄을 써서 버렸으면 false. */
async function upsertPortfolioSnapshot(
  userId: string,
  accountId: string,
  snapshotDate: string,
  current: CurrentTotals
): Promise<boolean> {
  // 새 컬럼(*_dec)만 쓴다 — 기준 통화의 currencies.minor_unit 자릿수로 money.ts 규칙(ROUND_HALF_UP)에 맞춰 한 번만 반올림한다.
  // 옛 컬럼(total_value·total_cost)은 쓰지 않는다(0006 이 NOT NULL·DEFAULT 를 풀었다 — 0007 에서 지운다).
  const minorUnit = await getBaseMinorUnit();
  const value = { dec: toDecimalString(roundToMinorUnit(current.totalValue, minorUnit)) };
  const cost = { dec: toDecimalString(roundToMinorUnit(current.totalCost, minorUnit)) };
  // 스냅샷 쓰기와 환율 연결 교체를 한 트랜잭션에서, (사용자, 계좌, 날짜) 단위 advisory lock 으로 직렬화한다 —
  // 같은 계좌·날짜의 동시 요청이 서로의 연결을 지우거나 다른 평가의 연결을 남기지 않게.
  // 잠금은 쓰기만 직렬화한다(읽기는 그 전에 끝났다). 그래서 updated_at(= 읽기 시각) 조건으로 오래된 읽기의 쓰기를 버린다:
  //   - 줄을 새로 만들 때는 늘 쓴다. 이미 있으면 기존 updated_at < 이번 readAt 일 때만 갱신한다.
  //   - 환율 연결은 스냅샷 줄의 updated_at 이 이번 readAt 과 같을 때만(= 이번 쓰기가 이겼을 때만) 바꾼다.
  //   - readAt 은 요청마다 새로 잡으므로 같은 요청의 재시도·같은 날 재방문은 더 늦은 시각으로 이긴다.
  //     NOW() 는 트랜잭션 시작 시각이라 잠금을 기다린 시간과 무관하지만, 여기서는 쓰지 않는다(시각은 읽기 전에 따로 잡았다).
  const lockKey = `portfolio_value_snapshot:${userId}:${accountId}:${snapshotDate}`;
  const results = (await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
    sql`
      INSERT INTO portfolio_value_snapshots (user_id, account_id, snapshot_date,
                                             total_value_dec, total_cost_dec, currency_code, fx_missing, updated_at)
      VALUES (${userId}, ${accountId}, ${snapshotDate}, ${value.dec}, ${cost.dec},
              ${BASE_CURRENCY.code}, ${current.incomplete}, ${current.readAt}::timestamptz)
      ON CONFLICT (user_id, account_id, snapshot_date)
      DO UPDATE SET total_value_dec = EXCLUDED.total_value_dec,
                    total_cost_dec = EXCLUDED.total_cost_dec,
                    currency_code = EXCLUDED.currency_code,
                    fx_missing = EXCLUDED.fx_missing,
                    updated_at = EXCLUDED.updated_at
      WHERE portfolio_value_snapshots.updated_at < EXCLUDED.updated_at
      RETURNING id
    `,
    // 평가에 쓴 환율 연결을 이번 평가로 바꾼다(원화만 있으면 연결 없음). 스냅샷은 (사용자, 계좌, 날짜)로 찾는다.
    sql`
      DELETE FROM portfolio_value_snapshot_fx_rates l
      USING portfolio_value_snapshots s
      WHERE l.snapshot_id = s.id
        AND s.user_id = ${userId} AND s.account_id = ${accountId} AND s.snapshot_date = ${snapshotDate}
        AND s.updated_at = ${current.readAt}::timestamptz
        AND NOT (l.fx_rate_id::text = ANY(${current.fxRateIds}::text[]))
    `,
    sql`
      INSERT INTO portfolio_value_snapshot_fx_rates (snapshot_id, fx_rate_id)
      SELECT s.id, r.fx_rate_id
      FROM portfolio_value_snapshots s
      CROSS JOIN unnest(${current.fxRateIds}::uuid[]) AS r(fx_rate_id)
      WHERE s.user_id = ${userId} AND s.account_id = ${accountId} AND s.snapshot_date = ${snapshotDate}
        AND s.updated_at = ${current.readAt}::timestamptz
      ON CONFLICT DO NOTHING
    `,
  ])) as Record<string, unknown>[][];
  return results[1].length > 0;
}

async function getSnapshotOnOrBefore(
  userId: string,
  accountId: string,
  targetDate: string
): Promise<SnapshotRow | null> {
  const [row] = await sql`
    SELECT snapshot_date::text,
           total_value_dec::text AS total_value,
           total_cost_dec::text AS total_cost,
           fx_missing
    FROM portfolio_value_snapshots
    WHERE user_id = ${userId}
      AND account_id = ${accountId}
      AND snapshot_date <= ${targetDate}
    ORDER BY snapshot_date DESC
    LIMIT 1
  `;
  return (row ?? null) as SnapshotRow | null;
}

function formatPeriodLine(period: PortfolioReturnPeriod): string {
  if (period.excludedReason === "fx_missing") {
    return `· ${period.label}: 환율 없는 종목이 있어 계산하지 않음`;
  }
  if (period.returnPct === null || period.returnAmount === null) {
    return `· ${period.label}: 기준 스냅샷 없음`;
  }
  return `· ${period.label}: ${formatSignedPct(period.returnPct)} (${formatSignedKRW(period.returnAmount)})`;
}

function formatSignedPct(value: number): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function formatSignedKRW(value: number): string {
  return `${value >= 0 ? "+" : "-"}${formatKRW(Math.abs(value))}`;
}

function formatKRW(value: number): string {
  return `${Math.round(value).toLocaleString("ko-KR")}원`;
}

function toKstDateKey(date: Date): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(date);
}

function addDays(dateKey: string, days: number): string {
  const date = new Date(`${dateKey}T00:00:00+09:00`);
  date.setDate(date.getDate() + days);
  return toKstDateKey(date);
}
