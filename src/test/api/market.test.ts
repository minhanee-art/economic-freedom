import test, { after, before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

import { createSessionState, jsonRequest, readJson } from "@/test/api-helpers";

const session = createSessionState("user-1");
mock.module("@/lib/session", { namedExports: session.namedExports });

// ── fetch 스텁 ────────────────────────────────
type Respond = (init?: RequestInit) => Response | Promise<Response>;
type Stub = { name: string; match: (url: string) => boolean; respond: Respond };

let stubs: Stub[] = [];
let fetchCalls: string[] = [];
const realFetch = globalThis.fetch;

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
}

function textResponse(body: string, init: ResponseInit = {}): Response {
  return new Response(body, { ...init, headers: { "content-type": "text/plain" } });
}

const naverEtfList = {
  result: {
    etfItemList: [
      { itemcode: "305050", itemname: "KODEX 200", nowVal: 57490, changeVal: 100, changeRate: 0.17, quant: 1_000_000, amonut: 57_490 },
      { itemcode: "458730", itemname: "TIGER US BOND 10Y", nowVal: 14635, changeVal: -35, changeRate: -0.24, quant: 300_000, amonut: 4_391 },
      { itemcode: "319640", itemname: "TIGER GOLD", nowVal: 27810, changeVal: 210, changeRate: 0.76, quant: 500_000, amonut: 13_905 },
    ],
  },
};

const yahooCandles = {
  chart: {
    result: [
      {
        timestamp: [1_762_000_000, 1_762_086_400, 1_762_172_800],
        indicators: {
          quote: [
            {
              open: [57000.4, 57200.6, null],
              high: [57600.2, 57400.9, 58000.1],
              low: [56800.1, 56900.4, 57500.3],
              close: [57490.7, 57100.2, 57900.8],
              volume: [1000.4, 2000.6, 3000.9],
            },
          ],
        },
      },
    ],
    error: null,
  },
};

const googleNewsRss = `<?xml version="1.0"?><rss><channel>
<item><title>ETF 시장 &amp; 자금 유입</title><link>https://news.example.com/a</link><pubDate>Mon, 16 Nov 2026 09:00:00 GMT</pubDate><source>예시뉴스</source></item>
<item><title>두 번째 기사</title><link>https://news.example.com/b</link><pubDate>Sun, 15 Nov 2026 09:00:00 GMT</pubDate><source>예시뉴스</source></item>
</channel></rss>`;

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    fetchCalls.push(url);
    const matches = stubs.filter((item) => item.match(url));
    const stub = matches[matches.length - 1];
    if (!stub) throw new Error(`준비되지 않은 요청: ${url}`);
    return stub.respond(init);
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  fetchCalls = [];
});

function stub(name: string, match: string, respond: Respond) {
  stubs = stubs.filter((item) => item.name !== name);
  stubs.push({ name, match: (url) => url.includes(match), respond });
}

// ── /api/market/search ───────────────────────
test("search: ETF 목록을 거래량 순으로 돌려주고 카테고리를 추론한다", async () => {
  const { GET } = await import("@/app/api/market/search/route");
  stub("naver", "etfItemList", () => jsonResponse(naverEtfList));

  const response = await GET(new Request("https://pension.test/api/market/search"));
  assert.equal(response.status, 200);

  const body = await readJson<{ etfs: { code: string; name: string; category: string }[] }>(response);
  assert.equal(body.etfs.length, 3);
  assert.equal(body.etfs[0].code, "305050");
  assert.equal(body.etfs[0].category, "코스피");
  assert.equal(body.etfs.find((e) => e.code === "458730")?.category, "채권");
  assert.equal(body.etfs.find((e) => e.code === "319640")?.category, "금");
});

test("search: 5분 캐시가 살아 있으면 다시 요청하지 않는다", async () => {
  const { GET } = await import("@/app/api/market/search/route");
  fetchCalls = [];

  await GET(new Request("https://pension.test/api/market/search?q=KODEX"));
  assert.equal(fetchCalls.filter((url) => url.includes("etfItemList")).length, 0, "캐시 사용 기대");
});

test("search: 코드·이름으로 검색하고 정렬한다", async () => {
  const { GET } = await import("@/app/api/market/search/route");

  const byName = await GET(new Request("https://pension.test/api/market/search?q=gold"));
  const byNameBody = await readJson<{ etfs: { code: string }[] }>(byName);
  assert.deepEqual(byNameBody.etfs.map((e) => e.code), ["319640"]);

  const byCode = await GET(new Request("https://pension.test/api/market/search?q=458730"));
  const byCodeBody = await readJson<{ etfs: { code: string }[] }>(byCode);
  assert.deepEqual(byCodeBody.etfs.map((e) => e.code), ["458730"]);

  // 거래대금: 네이버 'amonut'(백만 원) → 원, 거래대금 많은 순 정렬
  const byValue = await GET(new Request("https://pension.test/api/market/search?sort=value"));
  const byValueBody = await readJson<{ etfs: { code: string; tradingValue: number }[] }>(byValue);
  assert.deepEqual(byValueBody.etfs.map((e) => e.code), ["305050", "319640", "458730"]);
  assert.equal(byValueBody.etfs[0].tradingValue, 57_490_000_000);

  const sorted = await GET(new Request("https://pension.test/api/market/search?sort=name"));
  const sortedBody = await readJson<{ etfs: { name: string }[] }>(sorted);
  const names = sortedBody.etfs.map((e) => e.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
});

// ── /api/market/search-stocks ────────────────
// 네이버 자동완성(ac.stock.naver.com) 응답 모양 — 2026-12-04 실제 응답에서 필드만 줄였다.
const naverAutocomplete = {
  query: "삼성",
  items: [
    { code: "005930", name: "삼성전자", typeCode: "KOSPI", reutersCode: "005930", nationCode: "KOR", category: "stock" },
    { code: "458730", name: "TIGER US BOND 10Y", typeCode: "KOSPI", reutersCode: "458730", nationCode: "KOR", category: "stock" },
    { code: "AAPL", name: "애플", typeCode: "NASDAQ", reutersCode: "AAPL.O", nationCode: "USA", category: "stock" },
    { code: "2788", name: "애플인터내셔널", typeCode: "TOKYO", reutersCode: "2788.T", nationCode: "JPN", category: "stock" },
    { code: "USD", name: "미국 USD", typeCode: "exchange", reutersCode: "FX_USDKRW", nationCode: null, category: "marketindicator" },
    { code: "0011T0", name: "채비", typeCode: "KOSDAQ", reutersCode: "0011T0", nationCode: "KOR", category: "stock" },
  ],
};

function stubDomesticPrice(code: string, price: number | null) {
  stub(`polling-${code}`, `realtime/domestic/stock/${code}`, () =>
    price === null ? textResponse("", { status: 500 }) : jsonResponse({ datas: [{ closePriceRaw: String(price) }] })
  );
  stub(`basic-${code}`, `/api/stock/${code}/basic`, () => textResponse("", { status: 500 }));
  stub(`sise-${code}`, `sise.naver?code=${code}`, () => textResponse("<html></html>"));
}

test("search-stocks: 국내 종목만 남기고 ETF 목록과 대조해 kind·가격을 붙인다", async () => {
  const { GET } = await import("@/app/api/market/search-stocks/route");
  stub("naver", "etfItemList", () => jsonResponse(naverEtfList));
  stub("ac", "ac.stock.naver.com/ac", () => jsonResponse(naverAutocomplete));
  stubDomesticPrice("005930", 190_000);
  stubDomesticPrice("0011T0", null);

  const response = await GET(new Request("https://pension.test/api/market/search-stocks?q=%EC%82%BC%EC%84%B1"));
  assert.equal(response.status, 200);
  const body = await readJson<{ items: Record<string, unknown>[] }>(response);
  assert.deepEqual(body.items, [
    { code: "005930", name: "삼성전자", market: "KOSPI", kind: "stock", price: 190_000, category: "코스피" },
    { code: "458730", name: "TIGER US BOND 10Y", market: "KOSPI", kind: "etf", price: 14635, category: "채권" },
    // 시세를 못 받으면 price: null 로 두고 결과는 그대로 보여 준다
    { code: "0011T0", name: "채비", market: "KOSDAQ", kind: "stock", price: null, category: "코스닥" },
  ]);
  // 미국·일본 종목과 지표는 걸러진다
  assert.ok(!body.items.some((item) => ["AAPL", "2788", "USD"].includes(String(item.code))));
  // 검색어는 인코딩해 네이버로 전달된다
  assert.ok(fetchCalls.some((url) => url.startsWith("https://ac.stock.naver.com/ac?q=%EC%82%BC%EC%84%B1&target=stock")));
  // ETF 는 ETF 목록 가격을 쓰므로 시세를 따로 조회하지 않는다
  assert.ok(!fetchCalls.some((url) => url.includes("domestic/stock/458730")));
});

test("search-stocks: 같은 검색어는 짧은 캐시로 다시 요청하지 않는다(대소문자 무시)", async () => {
  const { GET } = await import("@/app/api/market/search-stocks/route");
  stub("ac", "ac.stock.naver.com/ac", () => jsonResponse({ query: "abc", items: [] }));
  await GET(new Request("https://pension.test/api/market/search-stocks?q=kodexcache"));
  fetchCalls = [];
  const response = await GET(new Request("https://pension.test/api/market/search-stocks?q=KODEXCACHE"));
  assert.equal(response.status, 200);
  assert.equal(fetchCalls.filter((url) => url.includes("ac.stock.naver.com")).length, 0, "캐시 사용 기대");
});

test("search-stocks: 빈 검색어는 외부 호출 없이 빈 목록, 너무 긴 검색어는 400", async () => {
  const { GET } = await import("@/app/api/market/search-stocks/route");
  const empty = await GET(new Request("https://pension.test/api/market/search-stocks?q=%20%20"));
  assert.equal(empty.status, 200);
  assert.deepEqual(await readJson(empty), { items: [] });

  const long = await GET(new Request(`https://pension.test/api/market/search-stocks?q=${"가".repeat(41)}`));
  assert.equal(long.status, 400);
  assert.deepEqual((await readJson<{ items: unknown[] }>(long)).items, []);
  assert.equal(fetchCalls.length, 0);
});

test("search-stocks: 결과가 없으면 200 빈 목록", async () => {
  const { GET } = await import("@/app/api/market/search-stocks/route");
  stub("ac", "ac.stock.naver.com/ac", () => jsonResponse({ query: "zzqqxx", items: [] }));
  const response = await GET(new Request("https://pension.test/api/market/search-stocks?q=zzqqxx"));
  assert.equal(response.status, 200);
  assert.deepEqual(await readJson(response), { items: [] });
});

test("search-stocks: 네이버 실패·연결 오류·형식 변경은 502 로 알린다", async () => {
  const { GET } = await import("@/app/api/market/search-stocks/route");
  const cases: [string, () => Response | Promise<Response>][] = [
    ["status500", () => textResponse("down", { status: 500 })],
    ["network", () => Promise.reject(new TypeError("fetch failed"))],
    ["shape", () => jsonResponse({ result: { list: [] } })],
    ["html", () => textResponse("<html>점검 중</html>")],
  ];
  for (const [q, respond] of cases) {
    stub("ac", "ac.stock.naver.com/ac", respond);
    const response = await GET(new Request(`https://pension.test/api/market/search-stocks?q=${q}`));
    assert.equal(response.status, 502, q);
    const body = await readJson<{ items: unknown[]; error: string }>(response);
    assert.deepEqual(body.items, [], q);
    assert.ok(body.error, q);
  }
});

test("search-stocks: 기존 /api/market/search 응답 모양은 그대로다", async () => {
  const { GET } = await import("@/app/api/market/search/route");
  const response = await GET(new Request("https://pension.test/api/market/search?q=KODEX"));
  const body = await readJson<{ etfs: Record<string, unknown>[] }>(response);
  assert.deepEqual(Object.keys(body.etfs[0]).sort(), ["category", "change", "changePct", "code", "name", "price", "tradingValue", "volume"]);
});

// ── /api/market/indices ──────────────────────
test("indices: 야후 응답을 지수 5개로 정리한다", async () => {
  const { GET } = await import("@/app/api/market/indices/route");
  stub("yahoo-index", "finance.yahoo.com/v8/finance/chart", () =>
    jsonResponse({
      chart: {
        result: [
          {
            meta: {
              regularMarketPrice: 2650.12,
              chartPreviousClose: 2640,
              regularMarketChange: 10.12,
              regularMarketChangePercent: 0.38,
            },
          },
        ],
      },
    })
  );

  const response = await GET();
  assert.equal(response.status, 200);

  const body = await readJson<{ indices: { id: string; value: string; change: number; changePct: number }[] }>(response);
  assert.equal(body.indices.length, 5);
  assert.deepEqual(body.indices.map((i) => i.id), ["KOSPI", "KOSDAQ", "SP500", "NASDAQ", "GOLD"]);
  assert.equal(body.indices[0].value, "2,650.12");
  assert.equal(body.indices[0].change, 10.12);
  assert.equal(body.indices[0].changePct, 0.38);
});

test("indices: 야후가 실패하면 값은 --, 변동은 0", async () => {
  const { GET } = await import("@/app/api/market/indices/route");
  stub("yahoo-index", "finance.yahoo.com/v8/finance/chart", () => textResponse("down", { status: 500 }));

  const body = await readJson<{ indices: { value: string; change: number; changePct: number }[] }>(await GET());
  for (const index of body.indices) {
    assert.equal(index.value, "--");
    assert.equal(index.change, 0);
    assert.equal(index.changePct, 0);
  }
});

// ── /api/market/candles ──────────────────────
test("candles: 종목번호가 없으면 400", async () => {
  const { GET } = await import("@/app/api/market/candles/route");
  const response = await GET(new Request("https://pension.test/api/market/candles"));
  assert.equal(response.status, 400);
});

test("candles: 야후 차트를 캔들로 변환하고 null 봉은 버린다", async () => {
  const { GET } = await import("@/app/api/market/candles/route");
  stub("yahoo-chart", "finance.yahoo.com/v8/finance/chart", () => jsonResponse(yahooCandles));

  const response = await GET(new Request("https://pension.test/api/market/candles?code=305050"));
  assert.equal(response.status, 200);

  const body = await readJson<{
    code: string;
    symbol: string;
    period: string;
    candles: { date: string; open: number; close: number; volume: number }[];
  }>(response);

  assert.equal(body.code, "305050");
  assert.equal(body.symbol, "305050.KS");
  assert.equal(body.period, "day");
  assert.equal(body.candles.length, 2, "null 봉 제외");
  assert.equal(body.candles[0].open, 57000);
  assert.equal(body.candles[0].close, 57491);
  assert.equal(body.candles[0].volume, 1000);
  assert.match(body.candles[0].date, /^\d{4}-\d{2}-\d{2}$/);
});

test("candles: 점이 있는 종목번호는 심볼을 그대로 쓴다", async () => {
  const { GET } = await import("@/app/api/market/candles/route");
  stub("yahoo-chart", "finance.yahoo.com/v8/finance/chart", () => jsonResponse(yahooCandles));

  const body = await readJson<{ symbol: string }>(
    await GET(new Request("https://pension.test/api/market/candles?code=005930.KS"))
  );
  assert.equal(body.symbol, "005930.KS");
});

test("candles: 국내 접미사가 빈 응답이면 원본 심볼로 재시도한다", async () => {
  const { GET } = await import("@/app/api/market/candles/route");
  stub("yahoo-chart", "finance.yahoo.com/v8/finance/chart", () => jsonResponse({ chart: { result: [{ timestamp: [] }] } }));

  const empty = await readJson<{ candles: unknown[] }>(
    await GET(new Request("https://pension.test/api/market/candles?code=TSLA"))
  );
  // 모든 후보가 비면 502 응답이지만, 호출 순서는 .KS → .KQ → TSLA
  assert.deepEqual(empty.candles, []);
  const tried = fetchCalls.map((url) => decodeURIComponent(url.split("/chart/")[1]?.split("?")[0] ?? ""));
  assert.deepEqual(tried, ["TSLA.KS", "TSLA.KQ", "TSLA"]);
});

test("candles: 모든 후보 심볼이 실패하면 502", async () => {
  const { GET } = await import("@/app/api/market/candles/route");
  stub("yahoo-chart", "finance.yahoo.com/v8/finance/chart", () => textResponse("down", { status: 500 }));

  const response = await GET(new Request("https://pension.test/api/market/candles?code=305050"));
  assert.equal(response.status, 502);
  const body = await readJson<{ error: string; candles: unknown[] }>(response);
  assert.deepEqual(body.candles, []);
  assert.match(body.error, /차트 데이터/);
});

// ── /api/market/news ─────────────────────────
test("news: RSS에서 제목·링크·출처·날짜를 뽑는다", async () => {
  const { GET } = await import("@/app/api/market/news/route");
  stub("google-news", "news.google.com/rss/search", () => textResponse(googleNewsRss));

  const response = await GET(new Request("https://pension.test/api/market/news?q=%EC%A0%80%EB%B6%84%EB%B0%B0%EB%8B%B9"));
  assert.equal(response.status, 200);

  const body = await readJson<{ news: { title: string; link: string; source: string; date: string }[] }>(response);
  assert.equal(body.news.length, 2);
  assert.equal(body.news[0].title, "ETF 시장 & 자금 유입");
  assert.equal(body.news[0].link, "https://news.example.com/a");
  assert.equal(body.news[0].source, "예시뉴스");
  // 시각은 로컬 시간대에 따라 달라지고, 라우트는 시(hour)를 0으로 채우지 않는다
  assert.match(body.news[0].date, /^11\/16 \d{1,2}:\d{2}$/);
});

type NewsBody = { news: { title: string }[]; error?: string };

async function getNews(query: string) {
  const { GET } = await import("@/app/api/market/news/route");
  const response = await GET(new Request(`https://pension.test/api/market/news?q=${query}`));
  return { status: response.status, body: await readJson<NewsBody>(response) };
}

const rssFailures: [string, Respond][] = [
  ["네트워크 오류", () => Promise.reject(new TypeError("fetch failed"))],
  ["500 응답", () => textResponse("no", { status: 500 })],
  ["중간에 끊긴 XML", () => textResponse(googleNewsRss.slice(0, 120))],
  ["RSS 가 아닌 200 응답", () => textResponse("<html><body>consent</body></html>")],
  ["본문 수신 실패", () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError("terminated")) }))],
];

for (const [label, respond] of rssFailures) {
  test(`news: ${label} — 한 번 재시도하고 200 빈 목록, 서버 로그를 남긴다`, async (t) => {
    const log = t.mock.method(console, "error", () => {});
    stub("google-news", "news.google.com/rss/search", respond);

    const { status, body } = await getNews(encodeURIComponent(label));
    assert.equal(status, 200);
    assert.deepEqual(body, { news: [], error: "조회 실패" });
    assert.equal(fetchCalls.length, 2);
    assert.equal(log.mock.callCount(), 2);
  });
}

test("news: 응답이 없으면 3초 제한 시간 신호로 끊고 200 빈 목록", async (t) => {
  t.mock.method(console, "error", () => {});
  // 실제로 3초를 기다리지 않도록 제한 시간만 줄인다
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timeout = t.mock.method(AbortSignal, "timeout", () => realTimeout(5));
  const signals: (AbortSignal | null | undefined)[] = [];
  const endedBy: ("abort" | "safety")[] = [];
  stub(
    "google-news",
    "news.google.com/rss/search",
    (init) =>
      new Promise<Response>((_, reject) => {
        const signal = init?.signal;
        signals.push(signal);
        // 안전장치: 테스트가 멈추지 않게만 한다. 이쪽으로 끝나면 아래 단언이 실패한다
        const safety = setTimeout(() => {
          endedBy.push("safety");
          reject(new Error("중단 신호가 오지 않았다"));
        }, 2000);
        signal?.addEventListener("abort", () => {
          clearTimeout(safety);
          endedBy.push("abort");
          reject(signal.reason);
        });
      })
  );

  const { status, body } = await getNews("timeout");
  assert.deepEqual(endedBy, ["abort", "abort"]);
  assert.equal(status, 200);
  assert.deepEqual(body, { news: [], error: "조회 실패" });
  assert.deepEqual(timeout.mock.calls.map((c) => c.arguments[0]), [3000, 3000]);
  // fetch 가 받은 것이 그 제한 시간 신호 자체여야 한다
  signals.forEach((signal, i) => assert.equal(signal, timeout.mock.calls[i].result));
});

test("news: 첫 시도만 실패하면 재시도 결과를 돌려준다", async (t) => {
  t.mock.method(console, "error", () => {});
  let attempts = 0;
  stub("google-news", "news.google.com/rss/search", () =>
    ++attempts === 1 ? textResponse("no", { status: 503 }) : textResponse(googleNewsRss)
  );

  const { status, body } = await getNews("retry");
  assert.equal(status, 200);
  assert.equal(body.news.length, 2);
  assert.equal(body.error, undefined);
});

test("news: 계속 실패하면 같은 검색어의 마지막 성공 결과를 돌려준다", async (t) => {
  t.mock.method(console, "error", () => {});
  stub("google-news", "news.google.com/rss/search", () => textResponse(googleNewsRss));
  const first = await getNews("stale");

  stub("google-news", "news.google.com/rss/search", () => textResponse("no", { status: 500 }));
  assert.deepEqual(await getNews("stale"), first);
  assert.deepEqual((await getNews("stale-other")).body, { news: [], error: "조회 실패" });
});

test("news: 닫는 태그에 공백이 있는 '</rss >' 도 정상 RSS 다", async () => {
  stub("google-news", "news.google.com/rss/search", () => textResponse(googleNewsRss.replace("</rss>", "</rss >\n")));

  const { body } = await getNews("closing-space");
  assert.equal(body.news.length, 2);
  assert.equal(fetchCalls.length, 1);
});

test("news: 0건 성공도 마지막 성공이라, 이후 실패에 옛 기사를 되살리지 않는다", async (t) => {
  t.mock.method(console, "error", () => {});
  stub("google-news", "news.google.com/rss/search", () => textResponse(googleNewsRss));
  assert.equal((await getNews("emptied")).body.news.length, 2);

  stub("google-news", "news.google.com/rss/search", () => textResponse("<rss><channel></channel></rss>"));
  assert.deepEqual((await getNews("emptied")).body, { news: [] });

  stub("google-news", "news.google.com/rss/search", () => textResponse("no", { status: 500 }));
  assert.deepEqual((await getNews("emptied")).body, { news: [] });
});

test("news: 마지막 성공 결과는 검색어 50개까지만 둔다", async (t) => {
  t.mock.method(console, "error", () => {});
  stub("google-news", "news.google.com/rss/search", () => textResponse(googleNewsRss));
  for (let i = 0; i <= 50; i++) await getNews(`cap-${i}`);

  stub("google-news", "news.google.com/rss/search", () => textResponse("no", { status: 500 }));
  assert.equal((await getNews("cap-0")).body.news.length, 0);
  assert.equal((await getNews("cap-50")).body.news.length, 2);
});

// ── /api/market/etf-dividend ─────────────────
test("etf-dividend: 코드가 없으면 빈 목록", async () => {
  const { GET } = await import("@/app/api/market/etf-dividend/route");
  const body = await readJson<{ distributions: unknown[] }>(await GET(jsonRequest("GET")));
  assert.deepEqual(body.distributions, []);
  assert.equal(fetchCalls.length, 0);
});

test("etf-dividend: 분배금 이력을 날짜·금액으로 정리한다", async () => {
  const { GET } = await import("@/app/api/market/etf-dividend/route");
  stub("naver-dividend", "dividendHistory/list", () =>
    jsonResponse({
      result: {
        totalCount: 3,
        result: [
          { dividendAmount: 446, exDividendAt: "2026.04.29", dividendYield: 0.3 },
          { dividendAmount: 0, exDividendAt: "2026.01.02" },
          { dividendAmount: 120, exDividendAt: "" },
        ],
      },
    })
  );

  const body = await readJson<{ distributions: { date: string; perShareAmount: number }[] }>(
    await GET(new Request("https://pension.test/api/market/etf-dividend?code=305050"))
  );
  assert.deepEqual(body.distributions, [{ date: "2026-04-29", perShareAmount: 446 }]);
});

test("etf-dividend: 상류가 실패하면 빈 목록", async () => {
  const { GET } = await import("@/app/api/market/etf-dividend/route");
  stub("naver-dividend", "dividendHistory/list", () => textResponse("no", { status: 500 }));

  const body = await readJson<{ distributions: unknown[] }>(await GET(jsonRequest("GET")));
  assert.deepEqual(body.distributions, []);
});
