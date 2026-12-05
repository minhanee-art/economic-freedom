// 외화 보유의 원화 크기 단가 거절(src/lib/foreign-price-guard.ts)·거래 당시 환율 원가(foreign-write.ts costAtTradeFx) 단위 테스트.
import assert from "node:assert/strict";
import test from "node:test";

import {
  BASE_SCALE_PRICE_MAX_RATIO,
  BASE_SCALE_PRICE_MIN_RATIO,
  guardBaseScalePrices,
  judgeBaseScalePrice,
} from "@/lib/foreign-price-guard";
import { costAtTradeFx } from "@/lib/foreign-write";

test("임계값은 0.5~2 배", () => {
  assert.equal(BASE_SCALE_PRICE_MIN_RATIO, "0.5");
  assert.equal(BASE_SCALE_PRICE_MAX_RATIO, "2");
});

test("judge: 원본 통화 단가는 통과, 시세 × 환율 근처(0.5~2배, 경계 포함)는 거절", () => {
  // AAPL $210.5, 환율 1,400 → 기준 294,700
  assert.deepEqual(judgeBaseScalePrice("210.5", "210.5", "1400"), { status: "ok" });
  assert.deepEqual(judgeBaseScalePrice("420", "210.5", "1400"), { status: "ok" }, "원본 통화로 두 배 비싸게 사도 통과");
  assert.deepEqual(judgeBaseScalePrice("294700", "210.5", "1400"), { status: "rejected", reference: "294700" });
  assert.equal(judgeBaseScalePrice("147350", "210.5", "1400").status, "rejected", "하한 경계(0.5배) 포함");
  assert.equal(judgeBaseScalePrice("589400", "210.5", "1400").status, "rejected", "상한 경계(2배) 포함");
  assert.equal(judgeBaseScalePrice("147349.99", "210.5", "1400").status, "ok");
  assert.equal(judgeBaseScalePrice("589400.01", "210.5", "1400").status, "ok");
});

test("judge: 시세·환율을 모르면 판단하지 않는다", () => {
  assert.deepEqual(judgeBaseScalePrice("294700", null, "1400"), { status: "unknown", reason: "no_quote" });
  assert.deepEqual(judgeBaseScalePrice("294700", "210.5", null), { status: "unknown", reason: "no_fx" });
  assert.deepEqual(judgeBaseScalePrice("294700", "0", "1400"), { status: "unknown", reason: "no_quote" });
});

test("guard: 거절하면 이유(기준값·통화)를 돌려주고, 모르면 통과시키며 기록만 남긴다", async () => {
  const logs: string[] = [];
  const deps = {
    quotes: async () => ({ "AAPL.O": { price: "210.5", currency: "USD" }, "MIX.O": { price: "10", currency: "CAD" }, "JP.T": { price: "100", currency: "JPY" } }),
    fxRate: async (c: string) => (c === "USD" ? "1400" : null),
    log: (m: string) => logs.push(m),
  };
  const rejected = await guardBaseScalePrices("TEST", [{ label: "AAPL 단가", price: "294700", currency: "USD", quoteCode: "AAPL.O" }], deps);
  assert.equal(rejected.ok, false);
  if (!rejected.ok) {
    assert.equal(rejected.code, "base_scale_price");
    assert.match(rejected.error, /AAPL 단가.*294700원.*USD 단가로/);
  }
  assert.deepEqual(await guardBaseScalePrices("TEST", [{ label: "AAPL 단가", price: "210.5", currency: "USD", quoteCode: "AAPL.O" }], deps), { ok: true });
  assert.equal(logs.length, 0);
  // 시세 코드 없음 · 시세 통화가 다름 · 환율 없음 → 통과 + 기록
  const unknown = await guardBaseScalePrices(
    "TEST",
    [
      { label: "A", price: "294700", currency: "USD", quoteCode: null },
      { label: "B", price: "14000", currency: "USD", quoteCode: "MIX.O" },
      { label: "C", price: "294700", currency: "JPY", quoteCode: "JP.T" },
    ],
    deps
  );
  assert.deepEqual(unknown, { ok: true });
  assert.equal(logs.length, 3);
  assert.match(logs[0], /no_quote/);
  assert.match(logs[1], /no_quote/);
  assert.match(logs[2], /no_fx/);
});

test("guard: 시세·환율 조회가 던져도 쓰기를 막지 않는다", async () => {
  const result = await guardBaseScalePrices("TEST", [{ label: "A", price: "294700", currency: "USD", quoteCode: "AAPL.O" }], {
    quotes: async () => {
      throw new Error("down");
    },
    fxRate: async () => {
      throw new Error("down");
    },
    log: () => {},
  });
  assert.deepEqual(result, { ok: true });
});

test("costAtTradeFx: 체결금액 × 거래 환율을 기준 통화 자릿수(원)로 한 번 반올림, 환율 모르면 null", () => {
  assert.equal(costAtTradeFx("250", { fxRate: "1268" }), "317000");
  assert.equal(costAtTradeFx("0.01", { fxRate: "1350.5" }), "14"); // 13.505 → 14 (ROUND_HALF_UP)
  assert.equal(costAtTradeFx("123.45", { fxRate: null }), null);
});
