import test from "node:test";
import assert from "node:assert/strict";

import { hasBatchim, josa } from "@/lib/josa";

test("받침 있는 글자 뒤는 은·을·이", () => {
  assert.equal(josa("금액", "은/는"), "은");
  assert.equal(josa("개월 수", "은/는"), "는");
  assert.equal(josa("단가", "을/를"), "를");
  assert.equal(josa("월 적립금", "을/를"), "을");
  assert.equal(josa("평균 매수가", "이/가"), "가");
  assert.equal(josa("현재가", "이/가"), "가");
});

test("은퇴 나이 같은 긴 말도 마지막 글자 기준", () => {
  assert.equal(josa("은퇴 나이", "은/는"), "는");
  assert.equal(josa("실제 원화 결제액", "은/는"), "은");
  assert.equal(josa("거래 당시 환율", "은/는"), "은");
});

test("끝의 공백은 무시한다", () => {
  assert.equal(josa("금액 ", "은/는"), "은");
  assert.equal(josa("수량  ", "은/는"), "은");
});

test("한글이 아닌 끝 글자(숫자·영문·괄호)는 받침 없음 쪽", () => {
  assert.equal(hasBatchim("TIGER 미국S&P500"), null);
  assert.equal(josa("TIGER 미국S&P500", "을/를"), "를");
  assert.equal(josa("ETF", "은/는"), "는");
  assert.equal(josa("100", "이/가"), "가");
  assert.equal(josa("(주)", "은/는"), "는");
});

test("빈 문자열은 받침 없음 쪽", () => {
  assert.equal(hasBatchim(""), null);
  assert.equal(josa("", "을/를"), "를");
});
