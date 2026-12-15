// /api/market/us-dividend — 미국 종목 배당 제안값(Nasdaq → Yahoo). 외부 호출은 모두 스텁이다.
import test, { after, before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

import { createSessionState, readJson } from "@/test/api-helpers";

const session = createSessionState("user-1");
mock.module("@/lib/session", { namedExports: session.namedExports });

type Respond = (init?: RequestInit) => Response | Promise<Response>;
let nasdaq: Respond;
let yahoo: Respond;
let calls: { url: string; init?: RequestInit }[] = [];
const realFetch = globalThis.fetch;
const realError = console.error;
let logged: unknown[][] = [];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

let lib: typeof import("@/lib/us-dividend");
let GET: typeof import("@/app/api/market/us-dividend/route").GET;

before(async () => {
  lib = await import("@/lib/us-dividend");
  ({ GET } = await import("@/app/api/market/us-dividend/route"));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    if (url.startsWith("https://api.nasdaq.com/")) return nasdaq(init);
    if (url.startsWith("https://query1.finance.yahoo.com/")) return yahoo(init);
    throw new Error(`준비되지 않은 요청: ${url}`);
  }) as typeof fetch;
  // 이 라우트가 남긴 로그만 모은다(node 실험 기능 경고 등은 빼고)
  console.error = (...args: unknown[]) => {
    if (String(args[0]).startsWith("[market/us-dividend]")) logged.push(args);
  };
});

after(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

beforeEach(() => {
  lib.clearUsDividendCache();
  calls = [];
  logged = [];
  session.state.userId = "user-1";
  nasdaq = () => {
    throw new Error("nasdaq 스텁 없음");
  };
  yahoo = () => {
    throw new Error("yahoo 스텁 없음");
  };
});

const req = (qs: string) => new Request(`https://pension.test/api/market/us-dividend?${qs}`);
type Body = {
  symbol?: string;
  source: string | null;
  error?: string;
  suggestions: { source: string; currency: string; perShareAmount: string; exDate: string; payDate: string | null; basis: string; grossTotal: string | null }[];
};

const nasdaqAapl = {
  data: {
    dividends: {
      rows: [
        { exOrEffDate: "11/10/2025", type: "Cash", amount: "$0.26", declarationDate: "10/30/2025", recordDate: "11/10/2025", paymentDate: "11/13/2025", currency: "USD" },
        { exOrEffDate: "08/11/2025", type: "Cash", amount: "$0.26", declarationDate: "07/31/2025", recordDate: "08/11/2025", paymentDate: "08/14/2025", currency: "USD" },
        // 깨진 행: 금액·배당락일이 읽히지 않으면 그 행만 버린다
        { exOrEffDate: "05/12/2025", type: "Cash", amount: "0.26 USD", paymentDate: "05/15/2025", currency: "USD" },
        { exOrEffDate: "13/45/2025", type: "Cash", amount: "$0.25", paymentDate: "02/13/2025", currency: "USD" },
        { exOrEffDate: "02/10/2025", type: "Cash", amount: "$1,000.00", paymentDate: "02/13/2025", currency: "USD" },
        { exOrEffDate: "11/08/2024", type: "Cash", amount: "$0.25", paymentDate: "N/A", currency: "USD" },
        // 현금이 아닌 배당은 뺀다
        { exOrEffDate: "08/12/2024", type: "Stock", amount: "$0.25", paymentDate: "08/15/2024", currency: "USD" },
        // 미래 지급분은 아직 받은 배당이 아니다
        { exOrEffDate: "02/09/2099", type: "Cash", amount: "$0.27", paymentDate: "02/12/2099", currency: "USD" },
      ],
    },
  },
  message: null,
};

const yahooSchd = {
  chart: {
    result: [
      {
        meta: { currency: "USD" },
        events: {
          dividends: {
            "1765377000": { amount: 0.278, date: 1765377000 }, // 2025-12-10
            "1742909400": { amount: 0.257, date: 1742909400 }, // 2025-03-25
            bad1: { amount: "0.3", date: 1742909400 },
            bad2: { amount: Number.NaN, date: 1742909400 },
            bad3: { amount: 0.3, date: "2025-01-01" },
          },
        },
      },
    ],
    error: null,
  },
};

test("Nasdaq 정상: 출처·통화·주당 금액·배당락일·지급일, 수량을 곱한 세전 합계(decimal)", async () => {
  nasdaq = () => json(nasdaqAapl);
  const res = await GET(req("symbol=aapl&quantity=12.34567891&currency=USD&minorUnit=2"));
  assert.equal(res.status, 200);
  const body = await readJson<Body>(res);
  assert.equal(body.symbol, "AAPL");
  assert.equal(body.source, "nasdaq");
  assert.deepEqual(body.suggestions[0], {
    source: "nasdaq", currency: "USD", perShareAmount: "0.26", exDate: "2025-11-10", payDate: "2025-11-13", basis: "gross",
    // 0.26 × 12.34567891 = 3.2098765166 → 3.21
    grossTotal: "3.21",
  });
  assert.deepEqual(body.suggestions.map((s) => s.exDate), ["2025-11-10", "2025-08-11", "2024-11-08"]);
  // 지급일 "N/A" 는 null 로(배당락일로 채우지 않는다)
  assert.equal(body.suggestions[2].payDate, null);
  assert.equal(calls.filter((c) => c.url.includes("yahoo")).length, 0, "Nasdaq 에 행이 있으면 Yahoo 를 부르지 않는다");
  // 외부로 가는 주소에는 심볼만 — 수량·통화 같은 사용자 값은 넣지 않는다
  assert.ok(calls.every((c) => !c.url.includes("12.345") && !c.url.includes("quantity")));
  const ua = new Headers(calls[0].init?.headers).get("user-agent") ?? "";
  assert.match(ua, /Mozilla/);
  assert.ok(calls[0].init?.signal, "타임아웃 signal 이 있다");
});

test("부동소수 곱이 아니다: 0.1 × 3 = 0.30, 반올림은 ROUND_HALF_UP 한 번", async () => {
  assert.equal(lib.grossTotal("0.1", "3", 2), "0.30");
  assert.equal(lib.grossTotal("0.245", "1", 2), "0.25");
  assert.equal(lib.grossTotal("0.27", "0.00000001", 2), "0.00");
});

test("Nasdaq rows:null(비나스닥 종목) → Yahoo 로 넘어가고, 지급일은 null(지급일 미상)", async () => {
  nasdaq = () => json({ data: { dividends: { rows: null } }, message: "Dividend History for Non-Nasdaq symbols is not available" });
  yahoo = () => json(yahooSchd);
  const res = await GET(req("symbol=SCHD&quantity=10&currency=USD"));
  assert.equal(res.status, 200);
  const body = await readJson<Body>(res);
  assert.equal(body.source, "yahoo");
  assert.deepEqual(body.suggestions, [
    { source: "yahoo", currency: "USD", perShareAmount: "0.278", exDate: "2025-12-10", payDate: null, basis: "gross", grossTotal: "2.78" },
    { source: "yahoo", currency: "USD", perShareAmount: "0.257", exDate: "2025-03-25", payDate: null, basis: "gross", grossTotal: "2.57" },
  ]);
  assert.ok(calls.some((c) => c.url.includes("query1.finance.yahoo.com/v8/finance/chart/SCHD?") && c.url.includes("events=div")));
});

test("Nasdaq 실패(HTTP 500·타임아웃) → Yahoo", async () => {
  nasdaq = () => json({}, 500);
  yahoo = () => json(yahooSchd);
  const body = await readJson<Body>(await GET(req("symbol=SCHD")));
  assert.equal(body.source, "yahoo");
  assert.equal(body.suggestions[0].grossTotal, null, "수량이 없으면 합계를 만들지 않는다");
  assert.equal(logged.length, 1);
  assert.match(String(logged[0][0]), /nasdaq 조회 실패/);

  lib.clearUsDividendCache();
  logged = [];
  // 응답하지 않는 Nasdaq: 스텁은 스스로 끝나지 않고, fetch 가 받은 signal 이 중단될 때만 끝난다
  let aborted = false;
  nasdaq = (init) =>
    new Promise((_, reject) => {
      const signal = init?.signal;
      assert.ok(signal, "signal 이 있어야 한다");
      signal.addEventListener("abort", () => {
        aborted = true;
        reject(signal.reason);
      });
    });
  const started = Date.now();
  // AbortSignal.timeout 의 타이머는 이벤트 루프를 붙잡지 않으므로, 기다리는 동안 테스트가 붙잡아 둔다
  const keepAlive = setInterval(() => {}, 100);
  const again = await readJson<Body>(await GET(req("symbol=SCHD"))).finally(() => clearInterval(keepAlive));
  assert.equal(aborted, true, "제한 시간에 signal 로 끊는다");
  assert.ok(Date.now() - started < lib.SOURCE_TIMEOUT_MS + 1500, "제한 시간 안팎에 끝난다");
  assert.equal(again.source, "yahoo");
  assert.match(String(logged[0][0]), /nasdaq 조회 실패/);
});

test("둘 다 실패: 500 이 아니라 200 + 빈 목록, 출처별 서버 로그", async () => {
  nasdaq = () => json({}, 503);
  yahoo = () => new Response("<html>blocked</html>", { status: 200 });
  const res = await GET(req("symbol=VOO&quantity=1"));
  assert.equal(res.status, 200);
  const body = await readJson<Body>(res);
  assert.deepEqual(body.suggestions, []);
  assert.equal(body.source, null);
  assert.equal(logged.length, 2);
  assert.match(String(logged[0][0]), /nasdaq/);
  assert.match(String(logged[1][0]), /yahoo/);
});

test("둘 다 행 없음(통화 없는 Yahoo 응답 포함) → 빈 목록", async () => {
  nasdaq = () => json({ data: null, message: "Symbol not exists" });
  yahoo = () => json({ chart: { result: [{ meta: {}, events: { dividends: { a: { amount: 1, date: 1742909400 } } } }] } });
  const body = await readJson<Body>(await GET(req("symbol=ZZZZ")));
  assert.deepEqual(body.suggestions, []);
});

test("짧은 캐시: 같은 심볼을 다시 물으면 외부를 다시 부르지 않는다(수량이 달라도 합계는 새로 계산)", async () => {
  nasdaq = () => json(nasdaqAapl);
  await GET(req("symbol=AAPL&quantity=1"));
  const second = await readJson<Body>(await GET(req("symbol=AAPL&quantity=2")));
  assert.equal(calls.length, 1);
  assert.equal(second.suggestions[0].grossTotal, "0.52");
});

test("형식이 틀린 심볼은 400 이고 외부로 보내지 않는다", async () => {
  for (const bad of ["", "AAPL/../x", "https://evil.example", "A%2FB", "TOOLONGSYMBOL", "1ABC", "AA PL", "AAPL?x=1", "005930"]) {
    const res = await GET(req(`symbol=${encodeURIComponent(bad)}`));
    assert.equal(res.status, 400, bad);
  }
  const missing = await GET(req(""));
  assert.equal(missing.status, 400);
  assert.equal(calls.length, 0);
  // 클래스 주식 표기는 받는다
  assert.equal(lib.normalizeUsSymbol("brk.b"), "BRK.B");
  assert.equal(lib.normalizeUsSymbol("BF-B"), "BF-B");
});

test("수량·자릿수·통화 형식이 틀리면 400", async () => {
  for (const qs of ["quantity=-1", "quantity=0", "quantity=1e3", "quantity=1.123456789", "quantity=abc", "minorUnit=5", "minorUnit=x", "currency=usd"]) {
    const res = await GET(req(`symbol=AAPL&${qs}`));
    assert.equal(res.status, 400, qs);
  }
  assert.equal(calls.length, 0);
});

test("행 통화가 보유 통화와 다르면 합계를 만들지 않는다", async () => {
  nasdaq = () => json(nasdaqAapl);
  const body = await readJson<Body>(await GET(req("symbol=AAPL&quantity=1&currency=EUR")));
  assert.equal(body.suggestions[0].grossTotal, null);
});

test("로그인하지 않으면 401 이고 외부 호출이 없다", async () => {
  session.state.userId = null;
  const res = await GET(req("symbol=AAPL"));
  assert.equal(res.status, 401);
  assert.equal(calls.length, 0);
});

test("깨진 금액·날짜 문자열 파서", () => {
  assert.equal(lib.parseNasdaqAmount("$0.27"), "0.27");
  assert.equal(lib.parseNasdaqAmount("0.27"), "0.27");
  for (const bad of ["", "$", "N/A", "$-0.27", "$0", "$0.00", "$1,000", "0.27USD", "$.5", "1e-3", null, 0.27]) {
    assert.equal(lib.parseNasdaqAmount(bad), null, String(bad));
  }
  assert.equal(lib.parseNasdaqDate("11/13/2025"), "2025-11-13");
  for (const bad of ["N/A", "", "2025-11-13", "02/30/2025", "13/01/2025", "1/2/2025", null]) {
    assert.equal(lib.parseNasdaqDate(bad), null, String(bad));
  }
  assert.deepEqual(lib.parseNasdaqDividends(null), []);
  assert.deepEqual(lib.parseNasdaqDividends({ data: { dividends: { rows: "x" } } }), []);
  assert.deepEqual(lib.parseYahooDividends({ chart: { result: null } }), []);
});

// ── 교차 검토 회귀 ─────────────────────────────────────────────

test("[검토 3] 오늘 판정은 미국 동부 날짜: 2026-12-15 01:00 UTC(동부 12-14 20시)에 지급일 12-15 행은 아직 받은 배당이 아니다", async () => {
  const rows = { data: { dividends: { rows: [
    { exOrEffDate: "12/10/2026", type: "Cash", amount: "$0.30", paymentDate: "12/15/2026", currency: "USD" },
    { exOrEffDate: "11/10/2026", type: "Cash", amount: "$0.29", paymentDate: "11/13/2026", currency: "USD" },
  ] } } };
  nasdaq = () => json(rows);
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T01:00:00Z") });
  try {
    const body = await readJson<Body>(await GET(req("symbol=AAPL")));
    assert.deepEqual(body.suggestions.map((s) => s.payDate), ["2026-11-13"]);
  } finally {
    mock.timers.reset();
  }
  lib.clearUsDividendCache();
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T06:00:00Z") });
  try {
    const body = await readJson<Body>(await GET(req("symbol=AAPL")));
    assert.deepEqual(body.suggestions.map((s) => s.payDate), ["2026-12-15", "2026-11-13"]);
  } finally {
    mock.timers.reset();
  }
  assert.equal(lib.usEasternToday(new Date("2026-12-15T01:00:00Z")), "2026-12-14");
  assert.equal(lib.usEasternToday(new Date("2026-12-15T06:00:00Z")), "2026-12-15");
  // 여름(EDT, UTC-4)
  assert.equal(lib.usEasternToday(new Date("2026-07-01T03:59:00Z")), "2026-06-30");
  assert.equal(lib.usEasternToday(new Date("2026-07-01T04:00:00Z")), "2026-07-01");
});

test("[검토 4] 같은 배당락일의 정규·추가 현금배당은 둘 다 남기고, 완전히 같은 행만 하나로 친다", () => {
  const base = { source: "nasdaq" as const, currency: "USD", exDate: "2026-11-10", payDate: "2026-11-13", basis: "gross" as const };
  const rows = [
    { ...base, perShareAmount: "0.42" },
    { ...base, perShareAmount: "0.03" },
    { ...base, perShareAmount: "0.42" },
  ];
  const picked = lib.selectRecent(rows, "2026-12-31");
  assert.deepEqual(picked.map((r) => r.perShareAmount).sort(), ["0.03", "0.42"]);
  // 지급일이 다르면 다른 행
  const other = lib.selectRecent([{ ...base, perShareAmount: "0.42" }, { ...base, perShareAmount: "0.42", payDate: "2026-11-20" }], "2026-12-31");
  assert.equal(other.length, 2);
});

test("[검토 6] 만료된 캐시에 동시 요청이 와도 외부 조회는 한 번(하나의 Promise 공유)", async () => {
  nasdaq = () => json(nasdaqAapl);
  const t0 = 1_000_000;
  await lib.getUsDividends("AAPL", "2026-12-15", t0);
  assert.equal(calls.length, 1);
  const later = t0 + 11 * 60 * 1000; // 10분 지남
  const [a, b] = await Promise.all([lib.getUsDividends("AAPL", "2026-12-15", later), lib.getUsDividends("AAPL", "2026-12-15", later)]);
  assert.equal(calls.length, 2, "만료 뒤 동시 요청 두 개가 외부 호출 하나를 함께 기다린다");
  assert.equal(a, b);
});
