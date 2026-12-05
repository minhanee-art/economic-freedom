// 동등성 검증 수집기(다중 통화 PR4) — TREE 의 코드로 복원 DB(EQUIV_DB_URL)를 읽어 주요 응답을 JSON 으로 OUT 에 쓴다.
// scripts/verify-read-switch/run.sh 가 기준 코드·새 코드 트리마다 실행한다. 출력에는 실제 데이터가 들어 있으니 저장소 밖에 두고 끝나면 지운다.
import { mock } from "node:test";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const TREE = process.env.TREE!;
const OUT = process.env.OUT!;
const u = (p: string) => pathToFileURL(`${TREE}/${p}`).href;
const req = createRequire(`${TREE}/package.json`);

process.env.JWT_SECRET ||= "equiv-only-secret";
process.env.TELEGRAM_BOT_TOKEN = "x";
process.env.TELEGRAM_CHAT_ID = "1";
// 외부 조회(환율·시세)를 막아 두 트리가 같은 입력(저장된 fx_rates)으로 평가하게 한다.
globalThis.fetch = (async () => {
  throw new Error("equiv: offline");
}) as typeof fetch;

const { createPgTestDb } = await import(u("src/test/pg-sql.ts"));
const db = await createPgTestDb(process.env.EQUIV_DB_URL!);

const state = { userId: null as string | null, accountCookie: undefined as string | undefined, messages: [] as string[] };

mock.module(u("src/lib/db.ts"), { namedExports: { sql: db.sql } });
mock.module(u("src/lib/session.ts"), {
  namedExports: {
    getSession: async () => (state.userId ? { userId: state.userId } : null),
    getBearerSession: async () => null,
    getRequestSession: async () => (state.userId ? { userId: state.userId, source: "cookie" as const } : null),
  },
});
mock.module(pathToFileURL(req.resolve("next/headers")).href, {
  namedExports: {
    cookies: async () => ({
      get: (name: string) => (name === "portfolio-account-id" && state.accountCookie ? { name, value: state.accountCookie } : undefined),
    }),
    headers: async () => new Headers(),
  },
});
mock.module(u("src/lib/telegram.ts"), {
  namedExports: {
    sendTelegramMessage: async (text: string) => {
      state.messages.push(text);
    },
  },
});
const stub = (name: string) => Object.assign(() => null, { displayName: name });
mock.module(u("src/app/dashboard/dashboard-client.tsx"), { namedExports: { DashboardClient: stub("DashboardClient") } });
mock.module(u("src/app/dashboard/pnl/pnl-client.tsx"), { namedExports: { PnLClient: stub("PnLClient") } });
mock.module(u("src/app/dashboard/buy/buy-client.tsx"), { namedExports: { BuyClient: stub("BuyClient") } });
mock.module(u("src/components/onboarding/first-run-guide.tsx"), {
  namedExports: { FirstRunGuide: stub("FirstRunGuide"), FirstRunComplete: stub("FirstRunComplete") },
});
mock.module(u("src/components/portfolio/no-holdings-state.tsx"), { namedExports: { NoHoldingsState: stub("NoHoldingsState") } });

const holdingsRoute = await import(u("src/app/api/holdings/route.ts"));
const purchasesRoute = await import(u("src/app/api/purchases/route.ts"));
const childHoldingsRoute = await import(u("src/app/api/children/[id]/holdings/route.ts"));
const dividendsRoute = await import(u("src/app/api/dividends/route.ts"));
const mobileRoute = await import(u("src/app/api/mobile/portfolio-summary/route.ts"));
const returnsRoute = await import(u("src/app/api/portfolio-returns/route.ts"));
const pensionRoute = await import(u("src/app/api/pension/summary/route.ts"));
const dashboardPage = (await import(u("src/app/dashboard/page.tsx"))).default;
const pnlPage = (await import(u("src/app/dashboard/pnl/page.tsx"))).default;
const buyPage = (await import(u("src/app/dashboard/buy/page.tsx"))).default;
const reports = await import(u("src/lib/reports.ts"));

/** React 요소 → { type, props } (props 안의 요소는 type 이름만) */
function element(el: unknown): unknown {
  if (!el || typeof el !== "object" || !("props" in (el as object))) return el;
  const e = el as { type: { displayName?: string; name?: string } | string; props: Record<string, unknown> };
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(e.props)) {
    props[key] = value && typeof value === "object" && "$$typeof" in (value as object) ? { element: elementName(value) } : value;
  }
  return { type: typeof e.type === "string" ? e.type : e.type.displayName ?? e.type.name, props };
}
function elementName(el: unknown) {
  const t = (el as { type: { displayName?: string; name?: string } | string }).type;
  return typeof t === "string" ? t : t.displayName ?? t.name;
}

async function json(res: Response) {
  return { status: res.status, body: JSON.parse(JSON.stringify(await res.json())) };
}

const users = (await db.pool.query("SELECT id::text FROM users ORDER BY id")).rows.map((r: { id: string }) => r.id);
const result: Record<string, unknown> = {};
for (const userId of users) {
  state.userId = userId;
  state.accountCookie = undefined;
  const accounts = (
    await db.pool.query("SELECT id::text FROM portfolio_accounts WHERE user_id = $1 ORDER BY display_order, created_at", [userId])
  ).rows.map((r: { id: string }) => r.id);
  const perAccount: Record<string, unknown> = {};
  for (const accountId of accounts) {
    const q = `?accountId=${accountId}`;
    state.accountCookie = accountId;
    perAccount[accountId] = {
      holdings: await json(await holdingsRoute.GET(new Request(`https://e.test/api/holdings${q}`))),
      dividends: await json(await dividendsRoute.GET(new Request(`https://e.test/api/dividends${q}`))),
      purchases: await json(await purchasesRoute.GET(new Request(`https://e.test/api/purchases${q}&limit=100`))),
      mobileSummary: await json(await mobileRoute.GET(new Request(`https://e.test/api/mobile/portfolio-summary${q}`))),
      portfolioReturns: await json(await returnsRoute.GET(new Request(`https://e.test/api/portfolio-returns${q}`))),
      dashboardPage: JSON.parse(JSON.stringify(element(await dashboardPage()))),
      pnlPage: JSON.parse(JSON.stringify(element(await pnlPage()))),
      buyPage: JSON.parse(JSON.stringify(element(await buyPage()))),
    };
  }
  state.accountCookie = undefined;
  const pension = await json(await pensionRoute.GET(new Request("https://e.test/api/pension/summary")));
  const children = (await db.pool.query("SELECT id::text FROM children WHERE user_id = $1 ORDER BY created_at, id", [userId])).rows;
  const childHoldings: Record<string, unknown> = {};
  for (const { id } of children as { id: string }[]) {
    childHoldings[id] = await json(
      await childHoldingsRoute.GET(new Request(`https://e.test/api/children/${id}/holdings`), { params: Promise.resolve({ id }) })
    );
  }

  // 리포트: messages = 사용자에게 실제로 보내는 메시지(쿠키 없음), perAccount = 계좌마다 그 계좌 하나로 만든 메시지.
  //  - 기준 코드: 활성 계좌 쿠키를 계좌마다 바꿔 loadPortfolio → sendReport (예전 코드는 쿠키 계좌 하나만 보고했다)
  //  - 새 코드: loadPortfolios 결과를 계좌 하나씩 buildReportMessage
  const types = ["monthly", "weekly", "reminder"] as const;
  const messages: Record<string, string[]> = {};
  const perAccountMessages: Record<string, string[]> = {};
  const isNew = typeof reports.loadPortfolios === "function";
  const data = isNew ? await reports.loadPortfolios(userId) : await reports.loadPortfolio(userId);
  for (const type of types) {
    state.messages = [];
    await reports.sendReport(type, data);
    messages[type] = [...state.messages];
    perAccountMessages[type] = [];
  }
  if (isNew) {
    for (const type of types) perAccountMessages[type] = data.map((d: unknown) => reports.buildReportMessage(type, [d]));
  } else {
    for (const accountId of accounts) {
      state.accountCookie = accountId;
      const one = await reports.loadPortfolio(userId);
      for (const type of types) {
        state.messages = [];
        await reports.sendReport(type, one);
        perAccountMessages[type].push(...state.messages);
      }
    }
    state.accountCookie = undefined;
  }
  result[userId] = { accounts: perAccount, pension, childHoldings, reports: { accountCount: accounts.length, messages, perAccountMessages } };
}
writeFileSync(OUT, JSON.stringify(result));
await db.pool.end();
console.log(`users=${users.length}`);
