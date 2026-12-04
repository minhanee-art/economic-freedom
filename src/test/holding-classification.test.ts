import test from "node:test";
import assert from "node:assert/strict";

import { inferHoldingClassification } from "@/lib/holding-classification";

// 2026-12-04 네이버 종목 검색에서 확인한 실제 국내 개별 주식 이름
test("holding-classification: 개별 주식은 ETF용 키워드에 걸려 채권·원자재로 분류되지 않는다", () => {
  // kind 없이(기존 동작) 이름만 보면 잘못 분류된다 — ETF 이름('국고채', '단기채') 때문에 '채' 단독 키워드가 필요하다
  assert.equal(inferHoldingClassification("채비").category, "채권");
  assert.equal(inferHoldingClassification("S-Oil").category, "원자재");

  assert.deepEqual(inferHoldingClassification("채비", "코스닥", { kind: "stock" }), { category: "주식", subCategory: "국장" });
  assert.deepEqual(inferHoldingClassification("S-Oil", "코스피", { kind: "stock" }), { category: "주식", subCategory: "국장" });
  assert.deepEqual(inferHoldingClassification("삼성전자", "코스피", { kind: "stock" }), { category: "주식", subCategory: "국장" });
  assert.deepEqual(inferHoldingClassification("채비", "", { kind: "stock" }), { category: "주식", subCategory: "기타" });
});

test("holding-classification: 상장 리츠는 개별 종목이어도 리츠로 둔다", () => {
  assert.deepEqual(inferHoldingClassification("SK리츠", "코스피", { kind: "stock" }), { category: "리츠", subCategory: "리츠" });
});

test("holding-classification: ETF 분류는 그대로다", () => {
  assert.equal(inferHoldingClassification("KODEX 국고채3년", "", { kind: "etf" }).category, "채권");
  assert.equal(inferHoldingClassification("WON 전단채플러스액티브").category, "채권");
  assert.equal(inferHoldingClassification("TIGER 원유선물Enhanced(H)").category, "원자재");
  assert.deepEqual(inferHoldingClassification("TIGER 미국S&P500", "미국"), { category: "주식", subCategory: "미국" });
});
