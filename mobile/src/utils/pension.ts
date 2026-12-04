import { router } from "expo-router";
import { ApiError } from "@/api/client";
import { handleUnauthorized } from "@/storage/session";

/** 서버(src/lib/pension-validation.ts)와 같은 금액 상한(100억원). */
export const PENSION_MAX_AMOUNT = 10_000_000_000;

/**
 * 선택 입력칸의 정수 해석. 비어 있으면 null(값 지움), 쉼표·공백은 허용.
 * 정수가 아니거나 범위를 벗어나면 undefined(오류).
 */
export function parseOptionalInt(text: string, min: number, max: number): number | null | undefined {
  const cleaned = text.replace(/[,\s]/g, "");
  if (!cleaned) return null;
  if (!/^-?\d+$/.test(cleaned)) return undefined;
  const n = Number(cleaned);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : undefined;
}

/** 선택 입력칸의 소수 해석(기대수익률). 규칙은 parseOptionalInt 와 같다. */
export function parseOptionalNumber(text: string, min: number, max: number): number | null | undefined {
  const cleaned = text.replace(/[,\s%]/g, "");
  if (!cleaned) return null;
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return undefined;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= min && n <= max ? n : undefined;
}

/** 401 이면 세션을 정리하고 로그인으로 보낸다(이전 토큰의 늦은 401 은 무시). 처리했으면 true. */
export async function redirectIfUnauthorized(err: unknown, sentToken: string): Promise<boolean> {
  if (!(err instanceof ApiError) || err.status !== 401) return false;
  if (await handleUnauthorized(sentToken)) router.replace("/login");
  return true;
}
