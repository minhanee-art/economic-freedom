// 교착(deadlock, SQLSTATE 40P01) 재시도.
//
// 쓰기 경로는 모두 "보유(holdings) → 원가(cost_basis)" 순서로 행을 잠그고, 여러 종목이면 종목 id 순서로 잠근다.
// 그래도 다른 표(매수 기록·배당 등)와 얽혀 Postgres 가 교착을 끊으면 그 트랜잭션은 통째로 되돌려진다(아무것도 반영되지
// 않음). 그래서 같은 요청을 처음부터 다시 실행해도 안전하다. 몇 번 다시 해도 안 되면 사용자에게 다시 시도하라고 알린다.
import { NextResponse } from "next/server";

export const DEADLOCK_MESSAGE = "다른 요청과 동시에 처리되어 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.";

export function isDeadlock(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "40P01";
}

/** run 을 실행하고, 교착으로 실패하면 잠깐 쉬었다가 처음부터 다시 실행한다(최대 attempts 번). */
export async function withDeadlockRetry<T>(run: () => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!isDeadlock(error) || attempt >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 15 * attempt + Math.floor(Math.random() * 20)));
    }
  }
}

/** 재시도 뒤에도 교착이면 409 로 "다시 시도" 를 알린다(500 으로 내부 오류처럼 보이지 않게). */
export function deadlockResponse(): NextResponse {
  return NextResponse.json({ error: DEADLOCK_MESSAGE }, { status: 409 });
}
