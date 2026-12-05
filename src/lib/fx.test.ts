// 환율 모듈 단위 테스트 — 네이버 응답과 DB 를 가짜로 바꿔 파싱·정규화·캐시·실패 처리·일별 고시 찾기를 확인한다.
// 실제 Postgres 저장(정규화 CHECK)은 src/test/fx-rates.db.test.ts 에서 따로 확인한다.
import assert from "node:assert/strict";
import test, { after, afterEach, before, beforeEach, mock } from "node:test";

import { createFakeSql } from "@/test/api-helpers";

type StoredRow = Record<string, unknown> | null;
const state = {
  currencies: new Set<string>(),
  insertFails: false,
  nextId: 0,
  stored: null as StoredRow,
};

const fake = createFakeSql((query, values) => {
  if (query.includes("FROM currencies WHERE code =")) return state.currencies.has(String(values[0])) ? [{ ok: 1 }] : [];
  if (query.includes("FROM currencies")) {
    return [...state.currencies].filter((c) => c !== values[0]).sort().map((code) => ({ code, minor_unit: 2 }));
  }
  if (query.startsWith("INSERT INTO fx_rates")) {
    if (state.insertFails) throw new Error("db down");
    const [base, quote, rate, quotedRate, quotedUnit, , , rateDate, quotedAt] = values as string[];
    return [
      {
        id: `fx-${++state.nextId}`,
        base_currency: base,
        quote_currency: quote,
        rate,
        quoted_rate: quotedRate,
        quoted_unit: quotedUnit,
        rate_date: rateDate,
        // Postgres 쪽 to_char(... AT TIME ZONE 'UTC') 와 같은 모양
        quoted_at: quotedAt === null ? null : new Date(quotedAt).toISOString().replace(/\.\d{3}Z$/, "Z"),
      },
    ];
  }
  if (query.includes("FROM fx_rates") && query.includes("ORDER BY rate_date DESC")) {
    if (state.insertFails && state.stored === null) throw new Error("db down");
    return state.stored ? [state.stored] : [];
  }
  return [];
});
mock.module("@/lib/db", { namedExports: { sql: fake.sql } });

let fx: typeof import("@/lib/fx");
before(async () => {
  fx = await import("@/lib/fx");
});

// ── 가짜 fetch ───────────────────────────────────────
type Route = (url: URL) => Response | Promise<Response>;
const realFetch = globalThis.fetch;
let route: Route = () => new Response("no route", { status: 500 });
const requested: string[] = [];

beforeEach(() => {
  state.currencies = new Set(["KRW", "USD", "JPY"]);
  state.insertFails = false;
  state.nextId = 0;
  state.stored = null;
  fake.reset();
  requested.length = 0;
  fx.clearFxCache();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requested.push(url.pathname + url.search);
    if (init?.signal?.aborted) throw init.signal.reason;
    return route(url);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});
after(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** 실제 응답(2026-12-05 확인)에서 필요한 필드만 남긴 모양 */
function currentBody(overrides: Record<string, unknown> = {}, currency = "USD") {
  return {
    exchangeInfo: {
      stockExchangeType: { code: "HANA", nameKor: "하나은행" },
      reutersCode: `FX_${currency}KRW`,
      symbolCode: currency,
      name: `미국 ${currency}`,
      fullName: null,
      description: "하나은행 고시회차",
      localTradedAt: "2026-12-04T16:28:33+09:00",
      closePrice: "1,324.40",
      marketStatus: "OPEN",
      priceDataType: "NOTICE_ROUND",
      unit: "KRW",
      degreeCount: 413,
      ...overrides,
    },
  };
}
const jpyBody = () =>
  currentBody({ name: "일본 JPY", fullName: "일본 JPY 100", closePrice: "821.09" }, "JPY");

function historyRow(date: string, closePrice: string) {
  return { localTradedAt: date, closePrice, cashBuyValue: "1,347.57", cashSellValue: "1,301.23" };
}

/** 2026-12-04(금)부터 거꾸로 평일만 n 개 — 주말은 목록에 없다(실제 응답과 같음) */
function weekdayRows(n: number, from = "2026-12-04", skip: string[] = []): ReturnType<typeof historyRow>[] {
  const rows = [];
  let t = Date.parse(`${from}T00:00:00Z`);
  while (rows.length < n) {
    const d = new Date(t);
    const date = d.toISOString().slice(0, 10);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6 && !skip.includes(date)) {
      rows.push(historyRow(date, `1,${String(300 + (rows.length % 99)).padStart(3, "0")}.00`));
    }
    t -= 86400000;
  }
  return rows;
}

const NOW = Date.parse("2026-12-05T01:00:00+09:00"); // 토요일 새벽(KST)

// ── 파싱·정규화 ──────────────────────────────────────

test("쉼표 숫자를 Decimal 로 읽고, 형식이 다르면 거부한다", () => {
  assert.equal(fx.parseGroupedNumber("1,324.40").toFixed(), "1324.4");
  assert.equal(fx.parseGroupedNumber("821.09").toFixed(), "821.09");
  assert.equal(fx.parseGroupedNumber("1,234,567").toFixed(), "1234567");
  for (const bad of ["1,32.4", "1e3", "-1,324.40", "", " ", "1,324.", null, 1324.4, "₩1,324"]) {
    assert.throws(() => fx.parseGroupedNumber(bad), /쉼표 숫자 형식/, String(bad));
  }
});

test("USD 현재 환율: 쉼표 문자열 → 정규화 rate, 고시 시각·출처·기준 종류", () => {
  const quote = fx.parseNaverCurrentFx(currentBody(), "USD");
  assert.deepEqual(quote, {
    baseCurrency: "USD",
    quoteCurrency: "KRW",
    rate: "1324.40000000",
    quotedRate: "1324.4",
    quotedUnit: 1,
    rateKind: "base_rate",
    source: "naver_hana",
    rateDate: "2026-12-04",
    quotedAt: "2026-12-04T16:28:33+09:00",
  });
});

test("100 단위 고시(응답 fullName '일본 JPY 100')는 1 단위로 나눈다", () => {
  const quote = fx.parseNaverCurrentFx(jpyBody(), "JPY");
  assert.equal(quote.quotedUnit, 100);
  assert.equal(quote.quotedRate, "821.09");
  assert.equal(quote.rate, "8.21090000");
});

test("응답에 단위 표기가 없고 설정에도 없으면 '단위 미확인'으로 거절한다", () => {
  const body = currentBody({ name: "일본 JPY", fullName: null, closePrice: "821.09" }, "JPY");
  assert.throws(() => fx.parseNaverCurrentFx(body, "JPY"), (e: unknown) => e instanceof fx.FxError && e.code === "unit_unverified");
  // 설정에 넣으면 받는다(통화 분기 없이 설정 값만 바뀜)
  assert.equal(fx.parseNaverCurrentFx(body, "JPY", { JPY: 100 }).rate, "8.21090000");
  // 응답과 설정이 다르면 거절
  assert.throws(
    () => fx.parseNaverCurrentFx(jpyBody(), "JPY", { JPY: 1 }),
    (e: unknown) => e instanceof fx.FxError && e.code === "unit_unverified"
  );
});

test("단위 표기: fullName·name 이 서로 다른 단위면 거절, 한쪽만 적힌 것은 받는다", () => {
  assert.equal(fx.parseNaverCurrentFx(jpyBody(), "JPY").quotedUnit, 100); // name "일본 JPY", fullName "일본 JPY 100"
  const conflict = currentBody({ name: "일본 JPY 1", fullName: "일본 JPY 100", closePrice: "821.09" }, "JPY");
  assert.throws(() => fx.parseNaverCurrentFx(conflict, "JPY"), (e: unknown) => e instanceof fx.FxError && e.code === "unit_unverified");
  const both = currentBody({ name: "일본 JPY 100", fullName: "일본 JPY 100", closePrice: "821.09" }, "JPY");
  assert.equal(fx.parseNaverCurrentFx(both, "JPY").quotedUnit, 100);
});

test("단위 표기: 잘못된 표기(0·숫자 아님·지원하지 않는 단위·코드 없음)는 설정값으로 떨어지지 않고 거절", () => {
  for (const fullName of ["미국 USD 0", "미국 USD 100달러", "미국 USD 1.5", "미국 USD 1000", "미국 USD -1", "미국 달러", 100]) {
    assert.throws(
      () => fx.parseNaverCurrentFx(currentBody({ fullName }), "USD"), // USD 는 설정에 1 이 있어도
      (e: unknown) => e instanceof fx.FxError && e.code === "unit_unverified",
      String(fullName)
    );
  }
  assert.throws(
    () => fx.parseNaverCurrentFx(currentBody({ name: "미국 USD 0" }), "USD"),
    (e: unknown) => e instanceof fx.FxError && e.code === "unit_unverified"
  );
  // 표기 없음(null·"<…> USD")은 설정값 1 로 받는다
  assert.equal(fx.parseNaverCurrentFx(currentBody({ fullName: null, name: "미국 USD" }), "USD").quotedUnit, 1);
  assert.equal(fx.parseNaverCurrentFx(currentBody({ fullName: "미국 USD", name: null }), "USD").quotedUnit, 1);
  // 명시적 1 표기도 받는다
  assert.equal(fx.parseNaverCurrentFx(currentBody({ fullName: "미국 USD 1" }), "USD").quotedUnit, 1);
});

test("readUnitNotation 은 표기 없음과 잘못된 표기를 구분한다", () => {
  assert.deepEqual(fx.readUnitNotation("JPY", null), { kind: "absent" });
  assert.deepEqual(fx.readUnitNotation("JPY", undefined), { kind: "absent" });
  assert.deepEqual(fx.readUnitNotation("JPY", "일본 JPY"), { kind: "none" });
  assert.deepEqual(fx.readUnitNotation("JPY", "일본 JPY 100"), { kind: "unit", unit: 100 });
  assert.equal(fx.readUnitNotation("JPY", "일본 JPY 0").kind, "invalid");
  assert.equal(fx.readUnitNotation("JPY", "일본 JPY 백").kind, "invalid");
  assert.equal(fx.readUnitNotation("JPY", "일본 JPY 10").kind, "invalid");
  assert.equal(fx.readUnitNotation("JPY", "일본 엔").kind, "invalid");
  assert.equal(fx.readUnitNotation("JPY", "일본 JPYX 100").kind, "invalid");
});

test("형식 변경(출처·코드·단위·시각·값)은 bad_format", () => {
  const cases: Record<string, unknown>[] = [
    { stockExchangeType: { code: "SHB" } },
    { reutersCode: "FX_EURKRW" },
    { unit: "USD" },
    { localTradedAt: "2026-12-04 16:28:33" },
    { localTradedAt: "2026-12-04T16:28:33" }, // 시간대 없음
    { localTradedAt: "2026-02-30T16:28:33+09:00" }, // 없는 날짜
    { localTradedAt: "2026-12-04T25:00:00+09:00" },
    { localTradedAt: undefined },
    { closePrice: 1324.4 },
    { closePrice: "1.324,40" },
    { closePrice: "0.00" },
  ];
  for (const override of cases) {
    assert.throws(
      () => fx.parseNaverCurrentFx(currentBody(override), "USD"),
      (e: unknown) => e instanceof fx.FxError && e.code === "bad_format",
      JSON.stringify(override)
    );
  }
  assert.throws(() => fx.parseNaverCurrentFx({ result: {} }, "USD"), (e: unknown) => e instanceof fx.FxError && e.code === "bad_format");
});

test("고시 기준일은 한국 날짜로 정한다", () => {
  const quote = fx.parseNaverCurrentFx(currentBody({ localTradedAt: "2026-12-04T15:30:00Z" }), "USD");
  assert.equal(quote.rateDate, "2026-12-05");
});

// ── 현재 환율 조회·캐시 ─────────────────────────────

test("현재 환율: 저장하고 캐시한다(수 분 안에는 다시 부르지 않음)", async () => {
  route = () => json(currentBody());
  let now = NOW;
  const first = await fx.getCurrentFxRate("USD", { now: () => now });
  assert.equal(first.cached, false);
  assert.equal(first.fxRateId, "fx-1");
  assert.equal(requested.length, 1);
  assert.match(requested[0], /^\/marketindex\/exchange\/FX_USDKRW$/);
  const insert = fake.calls.find((c) => c.query.startsWith("INSERT INTO fx_rates"));
  assert.deepEqual(insert?.values, ["USD", "KRW", "1324.40000000", "1324.4", 1, "base_rate", "naver_hana", "2026-12-04", "2026-12-04T16:28:33+09:00"]);

  now += fx.FX_CACHE_TTL_MS - 1;
  const second = await fx.getCurrentFxRate("USD", { now: () => now });
  assert.equal(second.cached, true);
  assert.equal(requested.length, 1);

  now += 2;
  await fx.getCurrentFxRate("USD", { now: () => now });
  assert.equal(requested.length, 2);
});

test("실패는 캐시하지 않는다(409·HTTP 오류·빈 응답·저장 실패 뒤 다시 조회)", async () => {
  const failures: Array<[() => Response, string]> = [
    [() => json({ code: "StockConflict", message: "FX_USDKRW 환율 정보가 존재하지 않습니다." }, 409), "not_found"],
    [() => new Response("oops", { status: 502 }), "http_error"],
    [() => new Response("<html>", { status: 200 }), "bad_format"],
    [() => json({}), "bad_format"],
  ];
  for (const [make, code] of failures) {
    fx.clearFxCache();
    requested.length = 0;
    route = make;
    await assert.rejects(fx.getCurrentFxRate("USD", { now: () => NOW }), (e: unknown) => e instanceof fx.FxError && e.code === code);
    route = () => json(currentBody());
    const ok = await fx.getCurrentFxRate("USD", { now: () => NOW });
    assert.equal(ok.cached, false, code);
    assert.equal(requested.length, 2, code);
  }

  // 저장 실패도 캐시하지 않는다
  fx.clearFxCache();
  requested.length = 0;
  state.insertFails = true;
  await assert.rejects(fx.getCurrentFxRate("USD", { now: () => NOW }), /db down/);
  state.insertFails = false;
  assert.equal((await fx.getCurrentFxRate("USD", { now: () => NOW })).cached, false);
  assert.equal(requested.length, 2);
});

test("타임아웃은 timeout 으로 실패하고 캐시하지 않는다", async () => {
  route = (url) =>
    new Promise<Response>((_resolve, reject) => {
      void url;
      const error = new Error("timed out");
      error.name = "TimeoutError";
      setTimeout(() => reject(error), 1);
    });
  await assert.rejects(fx.getCurrentFxRate("USD", { now: () => NOW }), (e: unknown) => e instanceof fx.FxError && e.code === "timeout");
  route = () => json(currentBody());
  assert.equal((await fx.getCurrentFxRate("USD", { now: () => NOW })).cached, false);
});

test("동시 캐시 미스는 네이버 요청 하나를 공유한다(역순 완료여도 한 번)", async () => {
  const pending: Array<() => void> = [];
  route = () => new Promise<Response>((resolve) => pending.push(() => resolve(json(currentBody()))));
  const a = fx.getCurrentFxRate("USD", { now: () => NOW });
  const b = fx.getCurrentFxRate("USD", { now: () => NOW });
  while (pending.length === 0) await new Promise((r) => setTimeout(r, 1));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(pending.length, 1);
  pending[0]();
  const [ra, rb] = await Promise.all([b, a]);
  assert.equal(ra.fxRateId, rb.fxRateId);
  assert.equal(requested.length, 1);
  assert.equal(fake.calls.filter((c) => c.query.startsWith("INSERT INTO fx_rates")).length, 1);
});

test("늦게 끝난 요청이 더 오래된 고시로 캐시를 덮어쓰지 않는다", async () => {
  const pending: Array<(body: unknown) => void> = [];
  route = () => new Promise<Response>((resolve) => pending.push((body) => resolve(json(body))));
  const older = fx.getCurrentFxRate("USD", { now: () => NOW });
  while (pending.length < 1) await new Promise((r) => setTimeout(r, 1));
  // 진행 중 요청 목록만 비워 두 번째 요청이 따로 나가게 한다(캐시 만료 직후 겹친 상황)
  fx.clearFxCache();
  const newer = fx.getCurrentFxRate("USD", { now: () => NOW });
  while (pending.length < 2) await new Promise((r) => setTimeout(r, 1));
  // 새 고시가 먼저, 옛 고시가 나중에 끝난다
  pending[1](currentBody({ localTradedAt: "2026-12-04T16:30:00+09:00", closePrice: "1,325.00" }));
  assert.equal((await newer).quotedRate, "1325");
  pending[0](currentBody({ localTradedAt: "2026-12-04T16:20:00+09:00", closePrice: "1,320.00" }));
  assert.equal((await older).quotedRate, "1320"); // 그 호출자는 자기 결과를 받지만
  const cached = await fx.getCurrentFxRate("USD", { now: () => NOW });
  assert.equal(cached.cached, true);
  assert.equal(cached.quotedRate, "1325"); // 캐시는 더 최신 고시를 유지
});

test("한 호출자가 기다리기를 그만둬도 공유 요청은 다른 호출자에게 끝까지 간다", async () => {
  let release: () => void = () => {};
  route = () => new Promise<Response>((resolve) => (release = () => resolve(json(currentBody()))));
  const controller = new AbortController();
  const aborted = fx.getCurrentFxRate("USD", { now: () => NOW, signal: controller.signal });
  const other = fx.getCurrentFxRate("USD", { now: () => NOW });
  while (requested.length === 0) await new Promise((r) => setTimeout(r, 1));
  controller.abort(new Error("caller gave up"));
  await assert.rejects(aborted, /caller gave up/);
  release();
  assert.equal((await other).cached, false);
});

test("캐시 적중 때도 currencies 활성 여부를 확인한다(꺼진 통화는 캐시가 있어도 거절)", async () => {
  route = () => json(currentBody());
  await fx.getCurrentFxRate("USD", { now: () => NOW });
  assert.equal((await fx.getCurrentFxRate("USD", { now: () => NOW })).cached, true);
  state.currencies.delete("USD");
  await assert.rejects(fx.getCurrentFxRate("USD", { now: () => NOW }), (e: unknown) => e instanceof fx.FxError && e.code === "unsupported_currency");
  state.currencies.add("USD");
  assert.equal((await fx.getCurrentFxRate("USD", { now: () => NOW })).cached, true);
  assert.equal(requested.length, 1);
});

test("네트워크 오류는 network", async () => {
  route = () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(fx.getCurrentFxRate("USD", { now: () => NOW }), (e: unknown) => e instanceof fx.FxError && e.code === "network");
});

test("currencies 표에 없는 통화·잘못된 코드는 네이버를 부르지 않고 거절한다", async () => {
  route = () => json(currentBody());
  for (const code of ["EUR", "usd", "KRW", "US", "USD/../x"]) {
    await assert.rejects(fx.getCurrentFxRate(code), (e: unknown) => e instanceof fx.FxError && e.code === "unsupported_currency", code);
  }
  assert.equal(requested.length, 0);
});

test("통화 목록은 currencies 표에서 읽고 대상 통화(KRW)는 뺀다", async () => {
  const list = await fx.listFxCurrencies();
  assert.deepEqual(list, [
    { code: "JPY", minorUnit: 2 },
    { code: "USD", minorUnit: 2 },
  ]);
});

// ── 실패 처리 정책 ──────────────────────────────────

test("정상 조회: fresh, 기준 시각 = 고시 시각", async () => {
  route = () => json(currentBody());
  const result = await fx.getFxRateWithFallback("USD", { now: () => NOW });
  assert.equal(result.status, "fresh");
  if (result.status !== "fresh") return;
  assert.equal(result.asOf, "2026-12-04T07:28:33Z"); // 저장된 행의 고시 시각(UTC 표기)
  assert.equal(result.isStale, false);
  assert.equal(result.quote.fxRateId, "fx-1");
});

test("조회 실패 → 저장된 마지막 값과 기준 시각(오래됨 표시), 저장값도 없으면 환율 없음", async () => {
  route = () => json({ code: "StockConflict" }, 409);
  let result = await fx.getFxRateWithFallback("USD", { now: () => NOW });
  assert.deepEqual(result, { status: "unavailable", error: "not_found" });

  state.stored = {
    id: "fx-old",
    rate: "1321.00000000",
    quoted_rate: "1321.00000000",
    quoted_unit: 1,
    rate_date: "2026-12-01",
    quoted_at: "2026-12-01T07:00:00Z",
  };
  result = await fx.getFxRateWithFallback("USD", { now: () => NOW });
  assert.equal(result.status, "stored");
  if (result.status !== "stored") return;
  assert.equal(result.error, "not_found");
  assert.equal(result.asOf, "2026-12-01T07:00:00Z");
  assert.equal(result.quote.rate, "1321.00000000");
  assert.equal(result.quote.fxRateId, "fx-old");
  assert.equal(result.isStale, true); // 3일 이상 지남

  // 기준 시각이 상수 안쪽이면 오래됨 아님
  const recent = await fx.getFxRateWithFallback("USD", { now: () => Date.parse("2026-12-01T08:00:00Z") });
  assert.equal(recent.status === "stored" && recent.isStale, false);
});

test("오래됨 판정은 FX_STALE_AFTER_HOURS 하나로 정한다", () => {
  const quotedAt = "2026-12-04T16:00:00+09:00";
  const basis = Date.parse(quotedAt);
  const limit = fx.FX_STALE_AFTER_HOURS * 3600 * 1000;
  assert.equal(fx.isFxStale({ quotedAt, rateDate: "2026-12-04" }, basis + limit), false);
  assert.equal(fx.isFxStale({ quotedAt, rateDate: "2026-12-04" }, basis + limit + 1), true);
  // 날짜만 있으면 그날 0시(KST) 기준
  assert.equal(fx.isFxStale({ quotedAt: null, rateDate: "2026-12-04" }, Date.parse("2026-12-04T00:00:00+09:00") + limit + 1), true);
});

test("currencies 표에 없는 통화는 저장값도 보지 않고 환율 없음", async () => {
  state.stored = { id: "x", rate: "1", quoted_rate: null, quoted_unit: 1, rate_date: "2026-12-01", quoted_at: null };
  const result = await fx.getFxRateWithFallback("EUR", { now: () => NOW });
  assert.deepEqual(result, { status: "unavailable", error: "unsupported_currency" });
});

// ── 과거 일자 고시 ─────────────────────────────────

function historyRoute(rows: ReturnType<typeof historyRow>[], current = currentBody()): Route {
  return (url) => {
    if (!url.pathname.endsWith("/prices")) return json(current);
    const page = Number(url.searchParams.get("page"));
    const size = Number(url.searchParams.get("pageSize"));
    if (size > 60) return new Response("getExchangeClosingPrices.pageSize: must be less than or equal to 60", { status: 400 });
    return json(rows.slice((page - 1) * size, page * size));
  };
}
const pageRequests = () => requested.filter((r) => r.includes("/prices"));

test("평일 날짜의 고시를 찾는다(1쪽)", async () => {
  route = historyRoute(weekdayRows(300));
  const result = await fx.findNaverFxRateOnDate("USD", "2026-12-03", { now: () => NOW });
  assert.equal(result.status, "found");
  if (result.status !== "found") return;
  assert.equal(result.quote.rateDate, "2026-12-03");
  assert.equal(result.quote.quotedAt, null); // 날짜만 있으므로 시각을 지어내지 않는다
  assert.equal(result.quote.source, "naver_hana");
  assert.equal(result.quote.provisional, false);
  assert.equal(pageRequests().length, 1);
  assert.match(pageRequests()[0], /page=1&pageSize=60$/);
  // 불러오기용 — fx_rates 에 일별 값을 저장하지 않는다(현재 환율 1건만 저장)
  const inserts = fake.calls.filter((c) => c.query.startsWith("INSERT INTO fx_rates"));
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].values[7], "2026-12-04");
});

test("주말·휴일은 가까운 날로 채우지 않고 '그날 고시 없음' — 가장 가까운 이전 고시일은 참고로만 알려 준다", async () => {
  route = historyRoute(weekdayRows(300, "2026-12-04", ["2026-10-09"]));
  assert.deepEqual(await fx.findNaverFxRateOnDate("USD", "2026-11-29", { now: () => NOW }), { status: "no_quote", date: "2026-11-29", nearestPreviousDate: "2026-11-27" });
  assert.deepEqual(await fx.findNaverFxRateOnDate("USD", "2026-11-28", { now: () => NOW }), { status: "no_quote", date: "2026-11-28", nearestPreviousDate: "2026-11-27" });
  // 평일 휴일(목록에 없는 날)
  assert.deepEqual(await fx.findNaverFxRateOnDate("USD", "2026-10-09", { now: () => NOW }), { status: "no_quote", date: "2026-10-09", nearestPreviousDate: "2026-10-08" });
  // 오늘(토) 아직 고시 없음
  assert.deepEqual(await fx.findNaverFxRateOnDate("USD", "2026-12-05", { now: () => NOW }), { status: "no_quote", date: "2026-12-05", nearestPreviousDate: "2026-12-04" });
});

test("먼 날짜는 평일 수로 페이지를 어림해 몇 쪽만 본다", async () => {
  route = historyRoute(weekdayRows(1500));
  const target = weekdayRows(1500)[900].localTradedAt;
  const result = await fx.findNaverFxRateOnDate("USD", target, { now: () => NOW });
  assert.equal(result.status, "found");
  assert.ok(pageRequests().length <= 2, `요청 ${pageRequests().length}쪽`);
});

test("휴일이 많아 어림이 빗나가도 앞쪽 페이지로 옮겨 찾는다", async () => {
  // 1쪽 경계 근처에 휴일 70일을 빼 두면 어림 페이지가 실제보다 뒤가 된다
  const holidays = weekdayRows(70, "2026-11-30");
  const rows = weekdayRows(400, "2026-12-04", holidays.map((h) => h.localTradedAt));
  route = historyRoute(rows);
  const target = rows[100].localTradedAt;
  const result = await fx.findNaverFxRateOnDate("USD", target, { now: () => NOW });
  assert.equal(result.status, "found");
  assert.ok(pageRequests().length >= 2);
});

test("이력 시작 이전 날짜는 no_quote — 빈 페이지를 만나면 반으로 나눠 상한 안에서 끝낸다", async () => {
  const rows = weekdayRows(130);
  route = historyRoute(rows);
  // 이력(130행) 시작보다 훨씬 앞: 어림 페이지가 비어 있다
  assert.equal((await fx.findNaverFxRateOnDate("USD", "2020-01-02", { now: () => NOW })).status, "no_quote");
  assert.ok(pageRequests().length <= fx.FX_HISTORY_MAX_PAGES);
  // 이력이 아예 없는 통화(1쪽부터 빈 배열)
  requested.length = 0;
  route = historyRoute([]);
  assert.equal((await fx.findNaverFxRateOnDate("USD", "2026-12-03", { now: () => NOW })).status, "no_quote");
  assert.equal(pageRequests().length, 1);
});

test("두 페이지 경계 사이의 빈 날은 no_quote", async () => {
  // 1쪽 마지막 행과 2쪽 첫 행 사이에 휴일을 둔다
  const base = weekdayRows(200);
  const gap = base[60].localTradedAt;
  const rows = base.filter((r) => r.localTradedAt !== gap);
  route = historyRoute(rows);
  assert.deepEqual(await fx.findNaverFxRateOnDate("USD", gap, { now: () => NOW }), { status: "no_quote", date: gap, nearestPreviousDate: base[61].localTradedAt });
});

test("페이지 상한을 넘으면 page_limit 오류", async () => {
  // 매 쪽이 꽉 찬 최신 행만 돌려줘 계속 뒤쪽으로 옮겨 가게 해 상한에 닿게 한다
  const full = weekdayRows(60);
  route = (url) => (url.pathname.endsWith("/prices") ? json(full) : json(currentBody()));
  await assert.rejects(
    fx.findNaverFxRateOnDate("USD", "2010-01-04", { now: () => NOW }),
    (e: unknown) => e instanceof fx.FxError && e.code === "page_limit"
  );
  assert.equal(pageRequests().length, fx.FX_HISTORY_MAX_PAGES);
});

test("일별 고시도 단위를 적용하고, 가장 최신 행은 확정값이 아니라고 표시한다", async () => {
  state.currencies.add("JPY");
  route = historyRoute([historyRow("2026-12-04", "821.09"), historyRow("2026-12-03", "821.49")], jpyBody());
  const friday = Date.parse("2026-12-04T15:00:00+09:00");
  const result = await fx.findNaverFxRateOnDate("JPY", "2026-12-04", { now: () => friday });
  assert.equal(result.status, "found");
  if (result.status !== "found") return;
  assert.equal(result.quote.quotedUnit, 100);
  assert.equal(result.quote.rate, "8.21090000");
  assert.equal(result.quote.provisional, true);
  // 그 전날 행은 확정값
  const thursday = await fx.findNaverFxRateOnDate("JPY", "2026-12-03", { now: () => friday });
  assert.equal(thursday.status === "found" && thursday.quote.provisional, false);
});

test("일별 고시 형식 변경·잘못된 날짜", async () => {
  assert.throws(() => fx.parseNaverFxHistoryPage({ list: [] }), (e: unknown) => e instanceof fx.FxError && e.code === "bad_format");
  assert.throws(() => fx.parseNaverFxHistoryPage([historyRow("2026.12.04", "1,324.40")]), /날짜 형식/);
  assert.throws(() => fx.parseNaverFxHistoryPage([historyRow("2026-12-04", "N/A")]), /값 형식/);
  assert.throws(() => fx.parseNaverFxHistoryPage([historyRow("2026-12-03", "1"), historyRow("2026-12-04", "1")]), /내림차순/);
  route = historyRoute(weekdayRows(10));
  for (const bad of ["2026-02-30", "20261204", "2027-01-01"]) {
    await assert.rejects(fx.findNaverFxRateOnDate("USD", bad, { now: () => NOW }), (e: unknown) => e instanceof fx.FxError && e.code === "invalid_date", bad);
  }
});

test("평일 수 세기", () => {
  assert.equal(fx.countWeekdaysAfter("2026-12-04", "2026-12-04"), 0);
  assert.equal(fx.countWeekdaysAfter("2026-12-03", "2026-12-05"), 1); // 금 하루
  assert.equal(fx.countWeekdaysAfter("2026-11-27", "2026-12-04"), 5);
});
