// POST /api/dividends/batch(분배금 자동 조회 일괄 입력) 입력 검증·쓰기 SQL 단위 테스트(옛 INTEGER 컬럼 정리 PR-3b)
import test, { before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

import { createAccountsState, createFakeSql, createSessionState, jsonRequest, legacyColumnWrites, readJson } from "@/test/api-helpers";

const session = createSessionState("user-1");
const db = createFakeSql();
const accounts = createAccountsState();

mock.module("@/lib/session", { namedExports: session.namedExports });
mock.module("@/lib/db", { namedExports: { sql: db.sql } });
mock.module("@/lib/portfolio-accounts", { namedExports: accounts.namedExports });

let batch: typeof import("@/app/api/dividends/batch/route");

const H1 = "11111111-1111-4111-8111-111111111111";

before(async () => {
  batch = await import("@/app/api/dividends/batch/route");
});

beforeEach(() => {
  db.reset();
});

test("저장할 원화 항목의 정수가 아닌 금액·범위 밖 금액은 400 — 예전에는 옛 INTEGER 컬럼 캐스트 오류(500)가 막았다. 아무것도 쓰지 않는다", async () => {
  db.setHandler((query) => (query.includes("FROM holdings") ? [{ id: H1 }] : []));
  for (const amount of [1234.5, 0.1, "12.5", -1, 2_147_483_648]) {
    const response = await batch.POST(jsonRequest("POST", { items: [{ holdingId: H1, amount, date: "2026-11-10", memo: "자동조회" }] }));
    assert.equal(response.status, 400, `amount=${amount}`);
    assert.match((await readJson<{ error: string }>(response)).error, /유효하지 않은 배당 항목/);
  }
  assert.equal(db.find("INSERT INTO dividends").length, 0);
  assert.equal(db.find("UPDATE dividends").length, 0);
});

test("건너뛰는 항목(외화 보유·남의 보유)의 소수 금액은 거절 사유가 아니다 — 원화 항목만 저장하고 200(origin/main 과 같은 응답)", async () => {
  const FOREIGN = "22222222-2222-4222-8222-222222222222";
  // 소유·원화 보유 조회는 원화 보유(H1)만 돌려준다(외화 보유는 SQL 의 currency_code 조건으로 빠진다)
  db.setHandler((query) => (query.includes("FROM holdings") ? [{ id: H1 }] : []));
  const response = await batch.POST(
    jsonRequest("POST", {
      items: [
        { holdingId: H1, amount: 1000, date: "2026-11-10", memo: "자동조회" },
        { holdingId: FOREIGN, amount: 12.5, date: "2026-11-10", memo: "자동조회" },
      ],
    })
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await readJson(response), { inserted: 1, updated: 0, skipped: 0 });
  const writes = db.find("INSERT INTO dividends");
  assert.equal(writes.length, 1, "원화 항목 하나만 쓴다");
  assert.ok(writes[0].values.includes(H1) && writes[0].values.includes("1000"));
  assert.ok(!writes[0].values.includes(FOREIGN));
});

test("정수 금액은 새 컬럼(amount_dec)에만 쓴다 — 0002 전·후 두 경로 모두 옛 amount 를 쓰지 않는다", async () => {
  // 0002 전(가짜 DB 의 스키마 확인 쿼리가 빈 결과): 예전 방식 ON CONFLICT (holding_id, date)
  db.setHandler((query) => (query.includes("FROM holdings") ? [{ id: H1 }] : []));
  const response = await batch.POST(jsonRequest("POST", { items: [{ holdingId: H1, amount: 999, date: "2026-11-10", memo: "자동조회" }] }));
  assert.equal(response.status, 200);
  const writes = [...db.find("INSERT INTO dividends"), ...db.find("UPDATE dividends")];
  assert.ok(writes.length > 0, "쓰기 문장이 있다");
  for (const call of writes) {
    assert.deepEqual(legacyColumnWrites(call.query), [], call.query);
    assert.ok(call.values.includes("999"), "금액은 Decimal 문자열 하나");
  }
});
