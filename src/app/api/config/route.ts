// 클라이언트 설정 조회 — GET /api/config (인증 필요)
//
// 웹·앱이 화면을 정할 때 쓰는 서버 상태만 돌려준다(docs/multi-currency-api.md):
//   foreign_writes_enabled  외화 입력(해외 종목 등록·외화 매수·소수 수량·세전/세후 배당)이 열렸는지.
//                           서버 환경변수 FOREIGN_WRITES_ENABLED + 옛 컬럼 NOT NULL 해제 여부(구조 기반, src/lib/foreign-write.ts).
//   base_currency           기존 숫자 금액 필드의 통화
//   currencies              켜진 통화와 소수 자릿수(minor_unit) — 화면은 이 값으로 Intl.NumberFormat 자릿수를 정한다.
import { NextResponse } from "next/server";
import { getRequestSession } from "@/lib/session";
import { loadClientConfig } from "@/lib/read-contract";

export async function GET(request: Request) {
  const session = await getRequestSession(request);
  if (!session) return NextResponse.json({ error: "인증 필요" }, { status: 401 });
  return NextResponse.json(await loadClientConfig());
}
