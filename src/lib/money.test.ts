import assert from "node:assert/strict";
import test from "node:test";

import Decimal from "decimal.js";

import {
  Dec,
  MoneyParseError,
  ROUNDING_MODE,
  convert,
  convertAndRound,
  multiply,
  normalizeQuotedRate,
  parseMinorUnit,
  parseDecimal,
  parseNullableDecimal,
  roundMoney,
  roundToMinorUnit,
  splitPnl,
  sumDecimals,
  sumNullableDecimals,
  toCurrencyInfo,
  toDecimalString,
  toNullableDecimalString,
} from "@/lib/money";

// 테스트용 통화 정보 — 실제 값은 DB currencies 표에서 온다. 이 모듈은 코드를 분기하지 않는다.
const BASE = toCurrencyInfo({ code: "BBB", minor_unit: 0 });
const FOREIGN = toCurrencyInfo({ code: "FFF", minor_unit: "2" });

const s = (value: Parameters<typeof toDecimalString>[0]) => toDecimalString(value);

test("부동소수점 오차 사례: 0.1 + 0.2 는 정확히 0.3", () => {
  assert.notEqual(0.1 + 0.2, 0.3); // JS number 의 오차를 확인
  assert.equal(s(sumDecimals(["0.1", "0.2"])), "0.3");
  assert.equal(s(sumDecimals([0.1, 0.2])), "0.3");
  assert.equal(s(sumDecimals(Array.from({ length: 10 }, () => "0.1"))), "1");
});

test("부동소수점 오차 사례: 1.005 를 2자리로 반올림하면 1.01 (number.toFixed 는 1.00)", () => {
  assert.equal((1.005).toFixed(2), "1.00");
  assert.equal(s(roundToMinorUnit("1.005", 2)), "1.01");
  assert.equal(s(roundMoney(1.005, FOREIGN)), "1.01");
});

test("부동소수점 오차 사례: 1.1 × 3 · 단가 × 소수 수량", () => {
  assert.notEqual(1.1 * 3, 3.3);
  assert.equal(s(multiply("1.1", 3)), "3.3");
  assert.equal(s(multiply("0.12345678", "187.123456")), "23.10165934023168");
});

test("2^53 을 넘는 큰 금액도 문자열이면 정확하다", () => {
  assert.equal(s(parseDecimal("9007199254740993")), "9007199254740993");
  assert.equal(s(sumDecimals(["9007199254740993", "1"])), "9007199254740994");
  assert.equal(s(parseDecimal(BigInt("9007199254740993"))), "9007199254740993");
  assert.throws(() => parseDecimal(2 ** 60), MoneyParseError);
});

test("NUMERIC 문자열 파싱: 끝의 0·부호·앞의 점", () => {
  assert.equal(s(parseDecimal("123.4500")), "123.45");
  assert.equal(s(parseDecimal("-0.50000000")), "-0.5");
  assert.equal(s(parseDecimal(".5")), "0.5");
  assert.equal(s(parseDecimal(" 42 ")), "42");
  assert.equal(s(parseDecimal(1234)), "1234");
});

test("숫자가 아닌 값은 받지 않는다", () => {
  for (const bad of ["", "1,234", "1e3", "abc", "NaN", "Infinity", "--1", "1.2.3"]) {
    assert.throws(() => parseDecimal(bad), MoneyParseError, bad);
  }
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, null, undefined, {}, true]) {
    assert.throws(() => parseDecimal(bad), MoneyParseError, String(bad));
  }
  assert.throws(() => parseDecimal(new Decimal(Number.NaN)), MoneyParseError);
});

test("null 은 null 로 남는다(0 으로 바꾸지 않는다)", () => {
  assert.equal(parseNullableDecimal(null), null);
  assert.equal(parseNullableDecimal(undefined), null);
  assert.equal(toNullableDecimalString(null), null);
  assert.equal(sumNullableDecimals(["1", null, "2"]), null);
  assert.equal(s(sumNullableDecimals(["1", "2"])!), "3");
  assert.throws(() => sumDecimals(["1", null as unknown as string]), MoneyParseError);
});

test("반올림 모드는 한 곳(ROUND_HALF_UP, 0 에서 먼 쪽)에 고정", () => {
  assert.equal(ROUNDING_MODE, Decimal.ROUND_HALF_UP);
  assert.equal(s(roundToMinorUnit("2.5", 0)), "3");
  assert.equal(s(roundToMinorUnit("-2.5", 0)), "-3"); // Math.round(-2.5) 는 -2 — Postgres ROUND 와 같게 -3
  assert.equal(s(roundToMinorUnit("1234.5", 0)), "1235");
  assert.equal(s(roundToMinorUnit("0.125", 2)), "0.13");
  assert.equal(s(roundToMinorUnit("0.135", 2)), "0.14");
});

test("통화 자릿수는 인자로 받고 범위를 검사한다", () => {
  assert.equal(s(roundMoney("1380.5", BASE)), "1381");
  assert.equal(s(roundMoney("12.345", FOREIGN)), "12.35");
  assert.throws(() => roundToMinorUnit("1", -1), RangeError);
  assert.throws(() => roundToMinorUnit("1", 5), RangeError);
  assert.throws(() => roundToMinorUnit("1", 1.5), RangeError);
  assert.throws(() => toCurrencyInfo({ code: "", minor_unit: 0 }), MoneyParseError);
  assert.throws(() => toCurrencyInfo({ code: "XXX", minor_unit: "x" }), MoneyParseError);
});

test("문자열 직렬화: 지수 표기 없음, 자릿수 지정, 음의 0 제거", () => {
  assert.equal(s(parseDecimal("0.00000001")), "0.00000001");
  assert.equal(s(multiply("100000000000000000000", "10")), "1000000000000000000000");
  assert.equal(toDecimalString("1.5", 2), "1.50");
  assert.equal(toDecimalString("1.005", 2), "1.01");
  assert.equal(toDecimalString("-0.001", 2), "0.00");
  assert.equal(toDecimalString("-0"), "0");
});

test("다른 설정의 Decimal 을 받아도 이 모듈의 정밀도로 계산한다", () => {
  const LowPrecision = Decimal.clone({ precision: 5 });
  const value = parseDecimal(new LowPrecision("1.23456789"));
  assert.equal(value.constructor, Dec);
  assert.equal(s(value.times("1000000000")), "1234567890");
});

test("환산: 1 단위 환율을 곱하고 대상 통화 자릿수로 반올림", () => {
  assert.equal(s(convert("12.34", "1380.12345678")), "17030.7234566652");
  assert.equal(s(convertAndRound("12.34", "1380.12345678", BASE)), "17031");
  assert.throws(() => convert("1", "0"), RangeError);
  assert.throws(() => convert("1", "-1"), RangeError);
});

test("100 단위로 고시된 환율을 1 단위로 정규화", () => {
  assert.equal(s(normalizeQuotedRate("822.97", 100)), "8.2297");
  assert.equal(s(normalizeQuotedRate("1324.40", 1)), "1324.4");
  assert.equal(s(normalizeQuotedRate("1", 3)), "0.33333333");
  assert.throws(() => normalizeQuotedRate("1", 0), RangeError);
  assert.throws(() => normalizeQuotedRate("1", "1.5"), RangeError);
});

test("손익 분리: 주가 손익 + 환율 손익 − 비용 = 합계", () => {
  // 10주를 $100 에 매수(C=$1000). 거래 환율 1,300 → Cb 1,300,000. 실제 원화 결제 1,302,000(수수료 2,000).
  // 현재가 $110, 환율 1,400.
  const result = splitPnl({
    quantity: "10",
    currentPrice: "110",
    costInOriginal: "1000",
    costInBaseAtTradeRate: "1300000",
    settledInBase: "1302000",
    currentFxRate: "1400",
    currencyCode: FOREIGN.code,
    baseCurrencyCode: BASE.code,
  });
  assert.deepEqual(result.missing, []);
  assert.equal(s(result.marketValueOriginal), "1100");
  assert.equal(s(result.marketValueBase!), "1540000");
  assert.equal(s(result.pricePnl!), "140000"); // (1100 − 1000) × 1400
  assert.equal(s(result.fxPnl!), "100000"); // 1000 × 1400 − 1,300,000 (수수료가 섞이지 않는다)
  assert.equal(s(result.costsInBase!), "2000"); // 1,302,000 − 1,300,000
  assert.equal(s(result.totalPnl!), "238000"); // 1,540,000 − 1,302,000
  assert.equal(s(result.pricePnl!.plus(result.fxPnl!).minus(result.costsInBase!)), s(result.totalPnl!));
});

test("손익 분리: 소수 수량·센트 단가에서도 오차 없이 합이 맞는다", () => {
  const result = splitPnl({
    quantity: "0.12345678",
    currentPrice: "187.123456",
    costInOriginal: "20.01",
    costInBaseAtTradeRate: "27413.7",
    settledInBase: "27500",
    currentFxRate: "1324.4",
    currencyCode: FOREIGN.code,
    baseCurrencyCode: BASE.code,
  });
  assert.equal(s(result.pricePnl!.plus(result.fxPnl!).minus(result.costsInBase!).minus(result.totalPnl!)), "0");
  assert.equal(s(roundMoney(result.totalPnl!, BASE)), "3096");
});

test("손익 분리: 원화 결제액이 없으면 비용·합계는 없음, 주가·환율 손익은 계산", () => {
  const result = splitPnl({
    quantity: "10",
    currentPrice: "110",
    costInOriginal: "1000",
    costInBaseAtTradeRate: "1300000",
    settledInBase: null,
    currentFxRate: "1400",
    currencyCode: FOREIGN.code,
    baseCurrencyCode: BASE.code,
  });
  assert.deepEqual(result.missing, ["settledInBase"]);
  assert.equal(s(result.pricePnl!), "140000");
  assert.equal(s(result.fxPnl!), "100000");
  assert.equal(result.costsInBase, null);
  assert.equal(result.totalPnl, null);
});

test("손익 분리: 거래 당시 환산 원가가 없으면 환율 손익·비용은 없음(결제액으로 대신하지 않는다)", () => {
  const result = splitPnl({
    quantity: "10",
    currentPrice: "110",
    costInOriginal: "1000",
    settledInBase: "1302000",
    currentFxRate: "1400",
    currencyCode: FOREIGN.code,
    baseCurrencyCode: BASE.code,
  });
  assert.deepEqual(result.missing, ["costInBaseAtTradeRate"]);
  assert.equal(s(result.pricePnl!), "140000");
  assert.equal(result.fxPnl, null);
  assert.equal(result.costsInBase, null);
  assert.equal(s(result.totalPnl!), "238000");
});

test("손익 분리: 환율이 없으면 기준 통화 값은 모두 없음", () => {
  const result = splitPnl({
    quantity: "10",
    currentPrice: "110",
    costInOriginal: "1000",
    costInBaseAtTradeRate: "1300000",
    settledInBase: "1300000",
    currentFxRate: undefined,
    currencyCode: FOREIGN.code,
    baseCurrencyCode: BASE.code,
  });
  assert.deepEqual(result.missing, ["fxRate"]);
  assert.equal(s(result.marketValueOriginal), "1100");
  assert.equal(result.marketValueBase, null);
  assert.equal(result.pricePnl, null);
  assert.equal(result.fxPnl, null);
  assert.equal(s(result.costsInBase!), "0");
  assert.equal(result.totalPnl, null);
});

test("손익 분리: 같은 통화면 환율 손익은 0, 결제액과 원가의 차이는 비용으로 따로 나온다", () => {
  // 원가 100, 실제 결제 101(수수료 1) — 같은 통화이므로 환율 손익 −1 이 아니라 0, 비용 1
  const result = splitPnl({
    quantity: "1",
    currentPrice: "120",
    costInOriginal: "100",
    settledInBase: "101",
    currentFxRate: "1400", // 같은 통화면 쓰지 않는다
    currencyCode: BASE.code,
    baseCurrencyCode: BASE.code,
  });
  assert.deepEqual(result.missing, []);
  assert.equal(s(result.pricePnl!), "20");
  assert.equal(s(result.fxPnl!), "0");
  assert.equal(s(result.costsInBase!), "1");
  assert.equal(s(result.totalPnl!), "19");
});

test("손익 분리: 같은 통화라도 결제액을 모르면 원가로 채우지 않고 미상으로 남긴다", () => {
  const result = splitPnl({
    quantity: "100",
    currentPrice: "12000",
    costInOriginal: "1000000",
    settledInBase: null,
    currentFxRate: null,
    currencyCode: BASE.code,
    baseCurrencyCode: BASE.code,
  });
  assert.deepEqual(result.missing, ["settledInBase"]);
  assert.equal(s(result.pricePnl!), "200000");
  assert.equal(s(result.fxPnl!), "0");
  assert.equal(result.costsInBase, null);
  assert.equal(result.totalPnl, null);
});

test("손익 분리: 0 이하 환율은 오류", () => {
  assert.throws(
    () =>
      splitPnl({
        quantity: "1",
        currentPrice: "1",
        costInOriginal: "1",
        settledInBase: "1",
        currentFxRate: "0",
        currencyCode: FOREIGN.code,
        baseCurrencyCode: BASE.code,
      }),
    RangeError
  );
});

test("minor_unit: 숫자·정수 문자열만 받고 null·빈 문자열·false 는 0 으로 바꾸지 않고 거부", () => {
  assert.equal(parseMinorUnit(2), 2);
  assert.equal(parseMinorUnit("0"), 0);
  assert.equal(parseMinorUnit(" 4 "), 4);
  assert.equal(toCurrencyInfo({ code: "XXX", minor_unit: "2" }).minorUnit, 2);
  for (const bad of [null, undefined, "", " ", false, true, "2.0", "2e0", "-1", "abc", [], {}, 2.5, Number.NaN]) {
    assert.throws(() => parseMinorUnit(bad), (error: unknown) => error instanceof MoneyParseError || error instanceof RangeError, String(bad));
    assert.throws(() => toCurrencyInfo({ code: "XXX", minor_unit: bad }), String(bad));
  }
  assert.throws(() => parseMinorUnit(5), RangeError);
  assert.throws(() => toCurrencyInfo({ code: 123, minor_unit: 0 }), MoneyParseError);
});

test("money.ts 는 통화 코드를 하드코딩하지 않는다", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync("src/lib/money.ts", "utf8");
  assert.doesNotMatch(source, /["'`](KRW|USD|JPY|EUR)["'`]/);
});
