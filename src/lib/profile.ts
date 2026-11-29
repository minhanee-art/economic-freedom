// profiles 행 보장 — 가입 중간 실패·예전 계정 등으로 profiles 행이 없는 사용자도 깨지지 않게 한다.
// 이메일의 기준은 users.email 이다. 행이 없으면 users 에서 이메일을 가져와 monthly_budget 0 으로 만든다.
import { sql } from "@/lib/db";

/**
 * 해당 사용자의 profiles 행이 없으면 만든다(이미 있으면 아무것도 하지 않는다).
 * users 행이 없는 userId(삭제된 계정)면 아무 행도 만들지 않는다.
 */
export async function ensureProfile(userId: string): Promise<void> {
  await sql`
    INSERT INTO profiles (id, email, monthly_budget)
    SELECT id, email, 0 FROM users WHERE id = ${userId}
    ON CONFLICT DO NOTHING
  `;
}
