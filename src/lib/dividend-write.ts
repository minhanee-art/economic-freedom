// 배당 쓰기 공통 — 마이그레이션 0002(같은 종목·같은 날 여러 건 + 출처별 중복 방지 키) 전후 모두에서 동작하게 한다.
//
// 배포 순서: 이 코드가 먼저 배포되고, 그 뒤에 0002 를 운영 DB 에 적용한다(옛 코드는 0002 뒤에 배당 저장이 실패한다).
// 그 사이(0002 전)에는 dividends 에 source·source_key 컬럼이 없고 UNIQUE (holding_id, date) 가 있으므로, 쓰기 경로는
// 요청마다 컬럼이 있는지 확인해 없으면 예전 방식(ON CONFLICT (holding_id, date))으로 쓴다. 결과를 캐시하지 않는다 —
// 프로세스가 살아 있는 동안 0002 가 적용되거나 되돌려질 수 있다. 0002 적용이 끝나면 뒤 PR 에서 예전 방식 분기를 지운다.
//
// 중복 방지 키(source, source_key) — (holding_id, source, source_key) 가 유일하다(키가 있는 행만):
//   manual    단건 입력(POST /api/dividends). 키 없음 → 매번 새 행. 수정은 PATCH 로 id 를 지정한다.
//   auto_etf  분배금 자동 조회 결과(POST /api/dividends/batch). 키 = 분배 기준일. 다시 넣으면 같은 행을 갱신한다.
//   import    거래내역 가져오기(POST /api/import). 키 = 날짜|금액|파일 안 같은 (종목·날짜·금액) 의 순번.
//             같은 파일을 다시 가져오면 같은 키라 건너뛴다. 한 파일에 같은 날 배당이 여러 줄이면 각각 들어간다.
// source 가 NULL 인 행은 0002 이전에 생긴 행(출처 모름)이다. 그 행은 예전 규칙대로 "같은 종목·같은 날 배당"으로 본다:
//   자동 조회는 그 행을 갱신하고, 가져오기는 그 날짜를 건너뛴다.
import { sql } from "@/lib/db";
import { toDecimalString } from "@/lib/money";

export const DIVIDEND_SOURCE = {
  manual: "manual",
  autoEtf: "auto_etf",
  import: "import",
} as const;

/** 0002 가 적용되어 dividends.source_key 컬럼이 있는지(요청마다 확인 — 캐시하지 않음). */
export async function dividendSourceKeysReady(): Promise<boolean> {
  const rows = await sql`
    SELECT EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = to_regclass('public.dividends') AND attname = 'source_key' AND attnum > 0 AND NOT attisdropped
    ) AS ready
  `;
  return rows[0]?.ready === true;
}

/** 자동 조회 결과 한 건의 키: 분배 기준일(YYYY-MM-DD). */
export function autoEtfDividendKey(date: string): string {
  return date;
}

/**
 * 가져오기 배당 줄들의 키. 같은 (종목, 날짜, 금액) 이 파일에 여러 번 나오면 순번(0, 1, …)으로 구분한다.
 * 금액은 Decimal 문자열로 정규화한다("4000" 과 4000 이 같은 키).
 */
export function importDividendKeys(rows: { code: string; date: string; amount: unknown }[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const amount = toDecimalString(row.amount as string | number);
    const base = `${row.date}|${amount}`;
    const scope = `${row.code}|${base}`;
    const n = seen.get(scope) ?? 0;
    seen.set(scope, n + 1);
    return `${base}|${n}`;
  });
}
