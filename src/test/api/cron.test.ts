import test, { before, mock } from "node:test";
import assert from "node:assert/strict";

import { NextRequest } from "next/server";

import { createFakeSql } from "@/test/api-helpers";

process.env.CRON_SECRET ||= "cron-test-secret";
process.env.REPORT_USER_ID ||= "cron-user-1";

const db = createFakeSql();
const telegramCalls: number[] = [];

mock.module("@/lib/db", { namedExports: { sql: db.sql } });
// cookies()는 요청 컨텍스트가 없으면 던진다 — 계좌 쿠키가 없는 cron 호출을 흉내 낸다.
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => undefined }) } });
mock.module("@/lib/telegram", {
  namedExports: {
    sendTelegramMessage: async () => {
      telegramCalls.push(1);
      return true;
    },
  },
});
mock.module("@/lib/kis", {
  namedExports: {
    getKisToken: async () => "kis-token",
    getKisPrice: async () => ({ price: 10_000, change: 0, changePct: 0 }),
  },
});
mock.module("@/lib/yahoo", {
  namedExports: {
    getYahooPrice: async () => ({ price: 100, change: 0, changePct: 0 }),
  },
});

type CronRoute = {
  name: string;
  GET: (request: Request) => Promise<Response>;
};

const routes: CronRoute[] = [];

before(async () => {
  const names = [
    "dividend-calendar",
    "dividend-news",
    "market-close",
    "portfolio",
    "report",
    "sentiment",
    "technical",
  ];
  for (const name of names) {
    const routeModule = (await import(`@/app/api/cron/${name}/route`)) as { GET: CronRoute["GET"] };
    routes.push({ name, GET: routeModule.GET });
  }
});

function cronRequest(path: string, headers: Record<string, string> = {}): Request {
  // cron 라우트는 request.nextUrl.searchParams를 쓰므로 NextRequest가 필요하다
  return new NextRequest(new URL(path, "https://pension.test"), { headers });
}

test("시크릿이 없으면 모든 cron 라우트가 401", async (t) => {
  assert.equal(routes.length, 7);
  for (const route of routes) {
    await t.test(route.name, async () => {
      const response = await route.GET(cronRequest(`/api/cron/${route.name}`));
      assert.equal(response.status, 401);
    });
  }
});

test("시크릿이 틀리면 401", async (t) => {
  for (const route of routes) {
    await t.test(route.name, async () => {
      const response = await route.GET(
        cronRequest(`/api/cron/${route.name}`, { authorization: "Bearer wrong-secret" })
      );
      assert.equal(response.status, 401);
    });
  }
});

/** 시각을 고정한다(UTC 기준 ISO). report 는 오늘(KST) 날짜로 보낼 리포트를 정하므로 실행한 요일에 결과가 달라지면 안 된다. */
function freezeNow(iso: string) {
  mock.timers.enable({ apis: ["Date"], now: new Date(iso).getTime() });
}

test("Bearer 시크릿이 맞으면 인증을 통과한다", async (t) => {
  // 월요일·1일·5일이 아닌 날(KST 2026-12-08 화)로 고정 — 어느 요일에 돌려도 같은 경로를 탄다
  freezeNow("2026-12-08T03:00:00Z");
  t.after(() => mock.timers.reset());
  for (const route of routes) {
    await t.test(route.name, async () => {
      const response = await route.GET(
        cronRequest(`/api/cron/${route.name}`, {
          authorization: `Bearer ${process.env.CRON_SECRET}`,
        })
      );
      assert.notEqual(response.status, 401, `${route.name}가 401을 돌려줌`);
      assert.notEqual(response.status, 500, `${route.name}가 500으로 실패`);
    });
  }
});

test("쿼리 시크릿(?secret=)은 더 이상 인증으로 인정하지 않는다", async (t) => {
  for (const route of routes) {
    await t.test(route.name, async () => {
      const response = await route.GET(
        cronRequest(`/api/cron/${route.name}?secret=${process.env.CRON_SECRET}&type=all`)
      );
      assert.equal(response.status, 401);
    });
  }
  assert.equal(telegramCalls.length > 0, true, "앞선 Bearer 테스트에서는 전송이 있었어야 한다");
});

test("Bearer 접두어가 없거나 시크릿 앞뒤가 다르면 401", async (t) => {
  const secret = process.env.CRON_SECRET!;
  const report = routes.find((route) => route.name === "report")!;
  for (const authorization of [secret, `bearer ${secret}`, `Bearer ${secret}x`, `Bearer ${secret.slice(1)}`, `Bearer  ${secret}`]) {
    await t.test(JSON.stringify(authorization), async () => {
      const response = await report.GET(cronRequest("/api/cron/report?type=all", { authorization }));
      assert.equal(response.status, 401);
    });
  }
});

test("CRON_SECRET이 공백뿐이면 'Bearer ' 헤더도 거부한다(fail closed)", async () => {
  const saved = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "   ";
  try {
    const report = routes.find((route) => route.name === "report")!;
    for (const authorization of ["Bearer    ", "Bearer ", "Bearer"]) {
      const response = await report.GET(cronRequest("/api/cron/report", { authorization }));
      assert.equal(response.status, 401);
    }
  } finally {
    process.env.CRON_SECRET = saved;
  }
});

// 리포트를 실제로 보내는 날의 경로(주간·월간·알림)는 요일과 무관하게 매번 검증한다.
// 가짜 DB 는 portfolio_accounts 를 비워 두면 안 된다 — 실제 DB 는 계좌 행이 없으면 만들어 돌려준다.
function portfolioHandler(query: string): unknown[] {
  if (/^(SELECT|INSERT)/.test(query) && query.includes("portfolio_accounts")) {
    return [{ id: "acct-1", user_id: "cron-user-1", name: "내 계좌", owner_type: "self", account_type: "pension", display_order: 0 }];
  }
  if (query.includes("FROM profiles")) return [{ id: "cron-user-1", email: "u@example.com", monthly_budget: 500_000 }];
  return [];
}

const dueCases: { name: string; iso: string; expected: string[] }[] = [
  { name: "월요일(주간)", iso: "2026-12-07T03:00:00Z", expected: ["weekly"] },
  { name: "1일(월간)", iso: "2026-12-01T03:00:00Z", expected: ["monthly"] },
  { name: "5일(알림)", iso: "2026-11-05T03:00:00Z", expected: ["reminder"] },
  { name: "1일이면서 월요일(월간+주간)", iso: "2026-06-01T03:00:00Z", expected: ["monthly", "weekly"] },
  { name: "UTC 로는 전날이지만 KST 로 1일(월간)", iso: "2026-11-30T16:00:00Z", expected: ["monthly"] },
  { name: "보낼 리포트가 없는 날", iso: "2026-12-08T03:00:00Z", expected: [] },
];

test("report: 보내는 날의 경로는 요일과 무관하게 매번 검증된다", async (t) => {
  const report = routes.find((route) => route.name === "report")!;
  for (const c of dueCases) {
    await t.test(c.name, async () => {
      freezeNow(c.iso);
      db.setHandler(portfolioHandler);
      telegramCalls.length = 0;
      try {
        const response = await report.GET(
          cronRequest("/api/cron/report", { authorization: `Bearer ${process.env.CRON_SECRET}` })
        );
        const body = (await response.json()) as { sent: string[]; failed?: unknown[] };
        assert.equal(response.status, 200, JSON.stringify(body));
        assert.deepEqual(body.sent, c.expected);
        assert.equal(telegramCalls.length, c.expected.length);
      } finally {
        mock.timers.reset();
        db.reset();
      }
    });
  }
});
