import assert from "node:assert/strict";
import test from "node:test";

import { DEADLOCK_MESSAGE, deadlockResponse, isDeadlock, withDeadlockRetry } from "@/lib/db-retry";

const deadlock = () => Object.assign(new Error("deadlock detected"), { code: "40P01" });

test("교착(40P01)이면 처음부터 다시 실행해 성공한 결과를 돌려준다", async () => {
  let calls = 0;
  const result = await withDeadlockRetry(async () => {
    calls++;
    if (calls < 3) throw deadlock();
    return "ok";
  });
  assert.equal(result, "ok");
  assert.equal(calls, 3);
});

test("재시도 횟수를 넘기면 교착 오류를 그대로 던진다(409 로 바꾸는 것은 라우트)", async () => {
  let calls = 0;
  await assert.rejects(withDeadlockRetry(async () => { calls++; throw deadlock(); }, 2), (error) => isDeadlock(error));
  assert.equal(calls, 2);
  const response = deadlockResponse();
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: DEADLOCK_MESSAGE });
});

test("교착이 아닌 오류는 다시 실행하지 않는다", async () => {
  let calls = 0;
  await assert.rejects(withDeadlockRetry(async () => { calls++; throw Object.assign(new Error("x"), { code: "23505" }); }));
  assert.equal(calls, 1);
});
