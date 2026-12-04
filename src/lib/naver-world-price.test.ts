// 해외 시세 묶음 조회 단위 테스트 — 네이버 polling 응답을 가짜로 바꿔 확인한다.
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";

import { fetchNaverWorldQuotes, parseWorldQuoteItem, WORLD_QUOTE_BATCH_SIZE } from "@/lib/naver-world-price";

const realFetch = globalThis.fetch;
let route: (url: URL) => Response | Promise<Response> = () => new Response("", { status: 500 });
const requested: string[] = [];

beforeEach(() => {
  requested.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    requested.push(url.pathname);
    return route(url);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** 실제 응답(2026-12-04 조사)에서 필요한 필드만 남긴 모양 */
function item(code: string, overrides: Record<string, unknown> = {}) {
  return {
    reutersCode: code,
    stockName: code,
    closePrice: "346.85",
    closePriceRaw: "346.85",
    currencyType: { code: "USD", text: "US dollar", name: "USD" },
    marketStatus: "CLOSE",
    localTradedAt: "2026-12-03T16:00:00-05:00",
    ...overrides,
  };
}

function polling(items: unknown[]) {
  return json({ pollingInterval: 70000, datas: items, time: "20261204163109" });
}

test("여러 종목을 한 번에 받아 closePriceRaw·통화·시장 상태·체결 시각을 원문 그대로 돌려준다", async () => {
  route = () => polling([item("AAPL.O"), item("SCHD.K", { closePrice: "35.59", closePriceRaw: "35.590", marketStatus: "OPEN" })]);
  const result = await fetchNaverWorldQuotes(["AAPL.O", "SCHD.K"]);
  assert.deepEqual(requested, ["/api/realtime/worldstock/stock/AAPL.O,SCHD.K"]);
  assert.deepEqual(result.errors, {});
  assert.deepEqual(result.quotes["AAPL.O"], {
    reutersCode: "AAPL.O",
    price: "346.85",
    currency: "USD",
    marketStatus: "CLOSE",
    localTradedAt: "2026-12-03T16:00:00-05:00",
  });
  assert.equal(result.quotes["SCHD.K"].price, "35.590"); // 숫자로 바꾸지 않는다
  assert.equal(typeof result.quotes["SCHD.K"].price, "string");
});

test("통화는 응답 값을 그대로 쓴다(USD 고정 아님)", async () => {
  route = () => polling([item("6758.T", { closePrice: "4,247.0", closePriceRaw: "4247.0", currencyType: { code: "JPY" } })]);
  const result = await fetchNaverWorldQuotes(["6758.T"]);
  assert.equal(result.quotes["6758.T"].currency, "JPY");
  assert.equal(result.quotes["6758.T"].price, "4247.0");
});

test("빈 datas·응답에서 빠진 종목은 실패(not_found)", async () => {
  route = () => polling([]);
  assert.deepEqual(await fetchNaverWorldQuotes(["ZZZZQ.O"]), { quotes: {}, errors: { "ZZZZQ.O": "not_found" } });
  route = () => polling([item("AAPL.O")]);
  const mixed = await fetchNaverWorldQuotes(["AAPL.O", "ZZZZQ.O"]);
  assert.deepEqual(Object.keys(mixed.quotes), ["AAPL.O"]);
  assert.deepEqual(mixed.errors, { "ZZZZQ.O": "not_found" });
});

test("형식 변경은 bad_format(쉼표·없는 가격·통화 없음·datas 없음)", async () => {
  route = () =>
    polling([
      item("A.O", { closePriceRaw: "1,234.50" }),
      item("B.O", { closePriceRaw: undefined }),
      item("C.O", { currencyType: undefined }),
      item("D.O", { closePriceRaw: 12.5 }),
      item("E.O", { closePriceRaw: "0" }),
      item("F.O", { localTradedAt: "어제" }),
    ]);
  const result = await fetchNaverWorldQuotes(["A.O", "B.O", "C.O", "D.O", "E.O", "F.O"]);
  assert.deepEqual(result.quotes, {});
  for (const code of ["A.O", "B.O", "C.O", "D.O", "E.O", "F.O"]) assert.equal(result.errors[code], "bad_format", code);

  route = () => json({ result: [] });
  assert.deepEqual((await fetchNaverWorldQuotes(["AAPL.O"])).errors, { "AAPL.O": "bad_format" });
  route = () => new Response("<html>", { status: 200 });
  assert.deepEqual((await fetchNaverWorldQuotes(["AAPL.O"])).errors, { "AAPL.O": "bad_format" });
});

test("HTTP 오류(409 등)·타임아웃·네트워크 오류는 종목별 실패로 돌려주고 던지지 않는다", async () => {
  route = () => json({ code: "StockConflict" }, 409);
  assert.deepEqual((await fetchNaverWorldQuotes(["AAPL.O"])).errors, { "AAPL.O": "http_error" });
  route = () => {
    const error = new Error("timed out");
    error.name = "TimeoutError";
    throw error;
  };
  assert.deepEqual((await fetchNaverWorldQuotes(["AAPL.O"])).errors, { "AAPL.O": "timeout" });
  route = () => {
    throw new TypeError("fetch failed");
  };
  assert.deepEqual((await fetchNaverWorldQuotes(["AAPL.O"])).errors, { "AAPL.O": "network" });
});

test("잘못된 코드는 요청하지 않고, 중복은 한 번만, 많으면 나눠 요청한다", async () => {
  route = (url) => polling(url.pathname.split("/").pop()!.split(",").map((code) => item(code)));
  const bad = await fetchNaverWorldQuotes(["AAPL.O,MSFT.O", "../x", ""]);
  assert.equal(requested.length, 0);
  assert.deepEqual(Object.values(bad.errors), ["invalid_code", "invalid_code", "invalid_code"]);

  const codes = Array.from({ length: WORLD_QUOTE_BATCH_SIZE + 3 }, (_, i) => `T${i}.O`);
  const result = await fetchNaverWorldQuotes([...codes, codes[0]]);
  assert.equal(requested.length, 2);
  assert.equal(Object.keys(result.quotes).length, codes.length);
});

test("localTradedAt 은 시간대 오프셋이 있는 실제 날짜·시각만 받는다", () => {
  for (const ok of ["2026-12-03T16:00:00-05:00", "2026-12-04T10:49:10-05:00", "2026-12-04T15:49:10Z", "2026-12-04T10:49:10.123+09:00"]) {
    assert.ok(parseWorldQuoteItem(item("AAPL.O", { localTradedAt: ok })), ok);
  }
  for (const bad of [
    "2026-12-03T16:00:00", // 오프셋 없음
    "2026-12-03 16:00:00-05:00",
    "2026-12-03",
    "2026-02-30T16:00:00-05:00", // 없는 날짜
    "2026-13-01T16:00:00-05:00",
    "2026-12-03T24:00:00-05:00",
    "2026-12-03T16:60:00-05:00",
    "2026-12-03T16:00:00-0500",
    "2026-12-03T16:00:00-25:00",
    "Thu, 03 Dec 2026 21:00:00 GMT",
    1764795600000,
  ]) {
    assert.equal(parseWorldQuoteItem(item("AAPL.O", { localTradedAt: bad })), null, String(bad));
  }
});

test("묶음 조회에서 오프셋 없는 시각은 bad_format", async () => {
  route = () => polling([item("AAPL.O", { localTradedAt: "2026-12-03T16:00:00" })]);
  assert.deepEqual(await fetchNaverWorldQuotes(["AAPL.O"]), { quotes: {}, errors: { "AAPL.O": "bad_format" } });
});

test("parseWorldQuoteItem 은 형식이 다르면 null", () => {
  assert.equal(parseWorldQuoteItem(null), null);
  assert.equal(parseWorldQuoteItem({}), null);
  assert.equal(parseWorldQuoteItem(item("AAPL.O", { marketStatus: "" })), null);
  assert.equal(parseWorldQuoteItem(item("AAPL.O", { currencyType: { code: "usd" } })), null);
  assert.ok(parseWorldQuoteItem(item("AAPL.O")));
});
