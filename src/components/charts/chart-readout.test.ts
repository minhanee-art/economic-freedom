import test from "node:test";
import assert from "node:assert/strict";
import { bandIndex, moveBand } from "./chart-readout";

test("moveBand: 선택이 없을 때 앞 방향은 첫 항목, 뒤 방향은 마지막 항목", () => {
  assert.equal(moveBand(null, "ArrowRight", 4), 0);
  assert.equal(moveBand(null, "ArrowDown", 4), 0);
  assert.equal(moveBand(null, "ArrowLeft", 4), 3);
  assert.equal(moveBand(null, "ArrowUp", 4), 3);
});

test("moveBand: 가장자리에서 멈추고 Home·End·Escape 를 처리한다", () => {
  assert.equal(moveBand(3, "ArrowRight", 4), 3);
  assert.equal(moveBand(0, "ArrowLeft", 4), 0);
  assert.equal(moveBand(1, "ArrowRight", 4), 2);
  assert.equal(moveBand(2, "Home", 4), 0);
  assert.equal(moveBand(1, "End", 4), 3);
  assert.equal(moveBand(2, "Escape", 4), null);
});

test("moveBand: 항목이 없으면 Escape 만 처리하고, 다른 키는 무시한다", () => {
  assert.equal(moveBand(null, "ArrowRight", 0), undefined);
  assert.equal(moveBand(null, "Escape", 0), null);
  assert.equal(moveBand(1, "a", 4), undefined);
  assert.equal(moveBand(1, "Tab", 4), undefined);
});

test("bandIndex: 같은 폭으로 나눈 칸을 고르고 범위 밖은 가장자리 칸", () => {
  assert.equal(bandIndex(10, 10, 100, 4), 0);
  assert.equal(bandIndex(34.9, 10, 100, 4), 0);
  assert.equal(bandIndex(35, 10, 100, 4), 1);
  assert.equal(bandIndex(109.9, 10, 100, 4), 3);
  assert.equal(bandIndex(-50, 10, 100, 4), 0);
  assert.equal(bandIndex(500, 10, 100, 4), 3);
  assert.equal(bandIndex(5, 0, 100, 0), null);
  assert.equal(bandIndex(5, 0, 0, 3), null);
});
