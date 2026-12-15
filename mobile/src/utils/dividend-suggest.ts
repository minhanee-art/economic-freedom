// 미국 종목 배당 제안(UsDividendSuggest · record-dividend)의 판정 로직. RN·별칭 import 가 없는 순수 모듈이라
// 웹 저장소의 테스트(src/test/mobile-dividend-suggest.test.ts)가 직접 불러 검사한다 — import 를 추가하지 말 것.

/** 제안으로 채운 값: 어느 계좌·보유의 값인지와 채운 세전 금액·수령일(지급일 미상이면 "") */
export type SuggestFill = { holdingId: string; accountId: string | null; gross: string; date: string };

/** 채운 뒤 종목이나 계좌가 바뀌었으면 그 값은 이제 다른 보유의 값이다 */
export function isFillStale(fill: SuggestFill | null, holdingId: string | null, accountId: string | null): boolean {
  return fill !== null && (fill.holdingId !== holdingId || fill.accountId !== accountId);
}

/**
 * 낡은 채움을 지운다: 채운 그대로인 칸만 지우고(세전 금액은 빈칸, 수령일은 기본값 오늘), 사용자가 고친 칸은 둔다.
 * 기존 화면도 종목을 바꿀 때 사용자가 적은 금액·날짜는 두고 다른 통화 기준인 환율만 지운다 — 그 동작과 맞춘다.
 */
export function resetFilledFields(fill: SuggestFill, current: { gross: string; date: string }, today: string): { gross: string; date: string } {
  return {
    gross: current.gross === fill.gross ? "" : current.gross,
    date: current.date === fill.date ? today : current.date,
  };
}

/** 조회 조건. 이 키가 바뀌면 이전 목록(옛 수량 기준 합계)은 보이지 않고 다시 불러와야 한다. */
export function suggestContextKey(input: { holdingId: string; quantity: string | null; currency: string; minorUnit: number }): string {
  return [input.holdingId, input.quantity ?? "", input.currency, input.minorUnit].join("|");
}

export function hasUnknownPayDate(rows: ReadonlyArray<{ payDate: string | null }>): boolean {
  return rows.some((row) => !row.payDate);
}

/** '채우기' 버튼의 접근성 이름 — 같은 지급일의 정규·추가 배당도 구분되게 금액을 넣는다 */
export function fillLabel(row: { payDate: string | null; exDate: string; perShareAmount: string }): string {
  const when = row.payDate ? `지급일 ${row.payDate}` : `지급일 미상(배당락일 ${row.exDate})`;
  return `${when} 주당 ${row.perShareAmount} 배당으로 칸 채우기`;
}

/** 요청 순번 — 늦게 온 이전 요청의 응답을 버린다 */
export class LatestRequest {
  private seq = 0;
  start(): number {
    this.seq += 1;
    return this.seq;
  }
  isLatest(n: number): boolean {
    return n === this.seq;
  }
}
