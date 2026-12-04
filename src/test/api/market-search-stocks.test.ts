// /api/market/search-stocks — ETF 목록을 믿을 수 없을 때와 시세 제한 시간.
// ETF 목록 캐시가 모듈에 남으므로 market.test.ts 와 다른 파일(다른 프로세스)에서 빈 캐시로 시작한다.
import test, { after, before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

import { createSessionState, readJson } from "@/test/api-helpers";

const session = createSessionState("user-1");
mock.module("@/lib/session", { namedExports: session.namedExports });

type Respond = (init?: RequestInit) => Response | Promise<Response>;
let stubs: { match: string; respond: Respond }[] = [];
let fetchCalls: string[] = [];
const realFetch = globalThis.fetch;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function stub(match: string, respond: Respond) {
  stubs = stubs.filter((item) => item.match !== match);
  stubs.push({ match, respond });
}

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    fetchCalls.push(url);
    const found = stubs.filter((item) => url.includes(item.match)).at(-1);
    if (!found) throw new Error(`준비되지 않은 요청: ${url}`);
    return found.respond(init);
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  fetchCalls = [];
});

const autocomplete = {
  query: "국고채",
  items: [
    { code: "114260", name: "KODEX 국고채3년", typeCode: "KOSPI", nationCode: "KOR", category: "stock" },
    { code: "AAPL", name: "애플", typeCode: "NASDAQ", nationCode: "USA", category: "stock" },
  ],
};

function search(q: string) {
  return import("@/app/api/market/search-stocks/route").then(({ GET }) =>
    GET(new Request(`https://pension.test/api/market/search-stocks?q=${encodeURIComponent(q)}`))
  );
}

test("search-stocks: ETF 목록을 받지 못하면 주식이라 단정하지 않고 kind unknown, 캐시하지 않는다", async () => {
  stub("etfItemList", () => new Response("down", { status: 500 }));
  stub("ac.stock.naver.com/ac", () => json(autocomplete));
  stub("realtime/domestic/stock/114260", () => json({ datas: [{ closePriceRaw: "60000" }] }));

  const response = await search("국고채");
  assert.equal(response.status, 200);
  assert.deepEqual((await readJson<{ items: unknown[] }>(response)).items, [
    { code: "114260", name: "KODEX 국고채3년", market: "KOSPI", kind: "unknown", price: 60_000, category: "" },
  ]);

  fetchCalls = [];
  await search("국고채");
  assert.equal(fetchCalls.filter((url) => url.includes("ac.stock.naver.com")).length, 1, "구분 모름 결과는 캐시하지 않는다");
});

test("search-stocks: ETF 목록 형식이 바뀌어 비어 있어도 kind unknown", async () => {
  stub("etfItemList", () => json({ result: { somethingElse: [] } }));
  const response = await search("국고채");
  const body = await readJson<{ items: { kind: string }[] }>(response);
  assert.deepEqual(body.items.map((item) => item.kind), ["unknown"]);
});

test("search-stocks: ETF 목록을 받으면 다시 etf/stock 으로 구분하고 캐시한다", async () => {
  stub("etfItemList", () =>
    json({ result: { etfItemList: [{ itemcode: "114260", itemname: "KODEX 국고채3년", nowVal: 60_100, quant: 1, amonut: 1 }] } })
  );
  const response = await search("국고채");
  const body = await readJson<{ items: { code: string; kind: string; price: number }[] }>(response);
  assert.deepEqual(body.items.map((item) => [item.code, item.kind, item.price]), [["114260", "etf", 60_100]]);

  fetchCalls = [];
  await search("국고채");
  assert.equal(fetchCalls.length, 0, "구분된 결과는 캐시한다");
});

test("search-stocks: 시세 조회가 3초 안에 끝나지 않으면 price null 이고 진행 중인 요청도 취소된다", async () => {
  stub("ac.stock.naver.com/ac", () =>
    json({ query: "느림", items: [{ code: "000001", name: "느린주식", typeCode: "KOSPI", nationCode: "KOR", category: "stock" }] })
  );
  let pollingSignal: AbortSignal | undefined;
  stub("realtime/domestic/stock/000001", (init) => {
    pollingSignal = init?.signal ?? undefined;
    // 취소될 때까지 응답하지 않는다
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
  });

  const started = Date.now();
  const response = await search("느림");
  const elapsed = Date.now() - started;
  const body = await readJson<{ items: { code: string; kind: string; price: number | null }[] }>(response);
  assert.deepEqual(body.items, [{ code: "000001", name: "느린주식", market: "KOSPI", kind: "stock", price: null, category: "코스피" }]);
  assert.ok(elapsed < 4500, `제한 시간 뒤 바로 응답해야 한다(${elapsed}ms)`);
  assert.ok(pollingSignal?.aborted, "제한 시간이 지나면 내부 시세 요청도 취소돼야 한다");
  // 취소된 뒤에는 다음 조회 방법(basic·sise)으로 넘어가지 않는다
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(!fetchCalls.some((url) => url.includes("/api/stock/000001/basic") || url.includes("sise.naver?code=000001")));
});
