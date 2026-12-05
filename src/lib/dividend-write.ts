// 배당 쓰기 공통 — 마이그레이션 0002(같은 종목·같은 날 여러 건 + 출처별 중복 방지 키) 전후 모두에서 동작하게 한다.
//
// 배포 순서: 이 코드가 먼저 배포되고, 그 뒤에 0002 를 운영 DB 에 적용한다(옛 코드는 0002 뒤에 배당 저장이 실패한다).
// 그 사이(0002 전)에는 dividends 에 source·source_key 컬럼이 없고 UNIQUE (holding_id, date) 가 있으므로, 쓰기 경로는
// 요청마다 컬럼이 있는지 확인해 없으면 예전 방식(ON CONFLICT (holding_id, date))으로 쓴다(withDividendSchema).
// 확인과 쓰기 사이에 0002 가 적용·되돌려지면 쓰기가 "ON CONFLICT 대상 제약 없음(42P10)" 또는 "컬럼 없음(42703)"으로
// 실패한다 — 그때 스키마를 다시 확인해 맞는 방식으로 한 번 다시 실행한다. 0002 적용이 끝나면 뒤 PR 에서 옛 분기를 지운다.
//
// 출처(source)와 중복 방지 키(source_key) — 키가 있는 행은 (holding_id, source, source_key) 가 유일하다:
//   manual    단건 입력(POST /api/dividends). 옵션 없는 POST 는 예전 계약대로 같은 종목·같은 날의 수동·출처 모름 행
//             하나를 덮어쓴다. 같은 날 추가 행은 mode "add" + 클라이언트 요청 키(requestKey → source_key)로만 만든다
//             (같은 요청 키를 다시 보내면 새 행을 만들지 않는다 — 이중 클릭 방지).
//   auto_etf  분배금 자동 조회(POST /api/dividends/batch). 키 = 분배 기준일. 다시 넣으면 그 행을 갱신한다.
//             같은 날 다른 출처(출처 모름·수동·가져오기) 행이 있으면 건드리지 않고 건너뛴다(skipped).
//   import    거래내역 가져오기(POST /api/import). 파일에 거래 식별자(externalId)가 있으면 키 = "id:<식별자>" 로
//             같은 거래를 두 번 넣지 않는다. 식별자가 없으면 키 없이 넣되, 같은 날·같은 금액 배당이나 같은 날의
//             자동 조회·출처 모름 배당이 이미 있으면 넣지 않고 '확인 필요'(needsReview)로 돌려준다.
// source 가 NULL 인 행은 0002 이전에 생긴 행(출처 모름)이다.
// 배당 행을 수정(PATCH)해 날짜·금액이 바뀌면, 기준일로 만든 키(auto_etf)와 어긋나므로 수동(manual, 키 없음)으로 바꾼다.
import { sql } from "@/lib/db";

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

/** 확인한 스키마와 실제 스키마가 어긋나서 난 오류인지(0002 가 그 사이에 적용·되돌려짐) */
function isSchemaRace(error: unknown, ready: boolean): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return ready ? code === "42703" : code === "42P10";
}

/**
 * 0002 적용 여부를 확인해 run(ready)을 실행한다. 확인과 쓰기 사이에 스키마가 바뀌어 실패하면 다시 확인하고,
 * 실제로 바뀌었으면 맞는 방식으로 한 번 더 실행한다.
 */
export async function withDividendSchema<T>(run: (ready: boolean) => Promise<T>): Promise<T> {
  const ready = await dividendSourceKeysReady();
  try {
    return await run(ready);
  } catch (error) {
    if (!isSchemaRace(error, ready)) throw error;
    const now = await dividendSourceKeysReady();
    if (now === ready) throw error;
    return run(now);
  }
}

/** 자동 조회 결과 한 건의 키: 분배 기준일(YYYY-MM-DD). */
export function autoEtfDividendKey(date: string): string {
  return date;
}

/** 가져오기 줄의 거래 식별자로 만든 키. 식별자가 없으면 null(키 없음). */
export function importDividendKey(externalId: string | null): string | null {
  return externalId ? `id:${externalId}` : null;
}

/** 클라이언트 요청 키·거래 식별자 형식: 영문·숫자·._:- 1~100자 */
export function isValidDividendKey(value: unknown): value is string {
  return typeof value === "string" && /^[0-9A-Za-z._:-]{1,100}$/.test(value);
}
