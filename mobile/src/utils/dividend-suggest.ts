// 미국 종목 배당 제안(UsDividendSuggest · record-dividend)의 판정 로직. RN·별칭 import 가 없는 순수 모듈이라
// 웹 저장소의 테스트(src/test/mobile-dividend-suggest.test.ts)가 직접 불러 검사한다 — import 를 추가하지 말 것.

/**
 * 제안으로 채운 칸: 어느 계좌·보유의 값인지와, 칸별로 '제안이 채운 뒤 사용자가 아직 손대지 않았는가'(owned).
 * 값(문자열)으로 비교하지 않는다 — 사용자가 지우고 같은 값을 다시 쳐도 그 칸은 사용자 값이다.
 */
export type SuggestField = "gross" | "date";
export type SuggestFill = { holdingId: string; accountId: string | null; owned: Record<SuggestField, boolean> };

/** 방금 채운 상태: 세전 금액·수령일 모두 제안 값 */
export function newSuggestFill(holdingId: string, accountId: string | null): SuggestFill {
  return { holdingId, accountId, owned: { gross: true, date: true } };
}

/** 사용자가 칸을 편집했다 — 그 칸은 이제 사용자 값이다(한 번이라도 편집하면 다시 제안 값으로 보지 않는다) */
export function markUserEdited(fill: SuggestFill, field: SuggestField): SuggestFill;
export function markUserEdited(fill: SuggestFill | null, field: SuggestField): SuggestFill | null;
export function markUserEdited(fill: SuggestFill | null, field: SuggestField): SuggestFill | null {
  if (!fill || !fill.owned[field]) return fill;
  return { ...fill, owned: { ...fill.owned, [field]: false } };
}

/** 채운 뒤 종목이나 계좌가 바뀌었으면 그 값은 이제 다른 보유의 값이다 */
export function isFillStale(fill: SuggestFill | null, holdingId: string | null, accountId: string | null): boolean {
  return fill !== null && (fill.holdingId !== holdingId || fill.accountId !== accountId);
}

/**
 * 낡은 채움을 지운다: 채운 뒤 손대지 않은 칸만 지우고(세전 금액은 빈칸, 수령일은 기본값 오늘), 사용자가 편집한 칸은 둔다.
 * 기존 화면도 종목을 바꿀 때 사용자가 적은 금액·날짜는 두고 다른 통화 기준인 환율만 지운다 — 그 동작과 맞춘다.
 */
export function resetFilledFields(fill: SuggestFill, current: { gross: string; date: string }, today: string): { gross: string; date: string } {
  return {
    gross: fill.owned.gross ? "" : current.gross,
    date: fill.owned.date ? today : current.date,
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

/** 한 번 조회한 결과: 목록·빈 목록·오류, 또는 인증 문제를 화면 공통 처리에 넘긴 경우(idle) */
export type SuggestLoadOutcome<T> =
  | { status: "ready"; rows: T[] }
  | { status: "empty" }
  | { status: "error"; message: string }
  | { status: "idle" };

/**
 * 제안 조회 흐름. 최신 요청의 결과만 settle 로 넘긴다(늦게 온 이전 요청의 결과는 버린다).
 * onAuthError: 401·404 를 화면 공통 처리에 넘긴다. 처리했으면 true(이때는 idle).
 */
export async function runSuggestLoad<T>(
  requests: LatestRequest,
  fetchRows: () => Promise<T[]>,
  onAuthError: (err: unknown) => Promise<boolean>,
  settle: (outcome: SuggestLoadOutcome<T>) => void
): Promise<void> {
  const seq = requests.start();
  try {
    const rows = await fetchRows();
    if (!requests.isLatest(seq)) return;
    settle(rows.length > 0 ? { status: "ready", rows } : { status: "empty" });
  } catch (err) {
    if (!requests.isLatest(seq)) return;
    const handled = await onAuthError(err);
    // 인증 처리(토큰 확인 등)를 기다리는 사이 새 조회가 시작·완료됐을 수 있다 — 그 목록을 덮지 않게 다시 확인한다
    if (!requests.isLatest(seq)) return;
    if (handled) {
      settle({ status: "idle" });
      return;
    }
    settle({ status: "error", message: err instanceof Error ? err.message : "배당 이력을 불러오지 못했습니다." });
  }
}

const SOURCE_NAME: Record<string, string> = { nasdaq: "Nasdaq", yahoo: "Yahoo" };

/**
 * 제안 행의 글 줄. 날짜는 각자 짧은 한 줄로 둔다 — 다른 정보와 한 줄에 섞으면 좁은 화면에서 줄이 넘쳐
 * '2026-11-' / '16' 처럼 하이픈 뒤에서 꺾일 수 있다.
 */
export function suggestRowLines(row: { source: string; payDate: string | null; exDate: string }, perShareText: string): {
  when: string;
  exDate: string;
  detail: string;
} {
  return {
    when: row.payDate ? `지급일 ${row.payDate}` : "지급일 미상",
    exDate: `배당락일 ${row.exDate}`,
    // perShareText: 금액과 같은 통화 표시 함수(formatMoney + unitPriceCurrencies)로 만든 문자열
    detail: `주당 ${perShareText} · ${SOURCE_NAME[row.source] ?? row.source}`,
  };
}

/** 주당 금액 표시 자릿수 상한(웹 formatUnitPrice 와 같다) */
const UNIT_PRICE_MAX_DECIMALS = 6;

/**
 * 주당 금액을 금액과 같은 통화 표시 함수(formatMoney)로 그리기 위한 통화 정보. formatMoney 는 통화 자릿수(USD 2)로
 * 반올림하므로, 값의 소수가 더 길면(0.267) 그 자릿수까지(최대 6) 넓힌 통화 정보를 넘긴다 — 0.27 로 보이면 합계와 검산이 맞지 않는다.
 */
export function unitPriceCurrencies<C extends { code: string; minorUnit: number }>(currencies: C[] | undefined, code: string, value: string): C[] | undefined {
  if (!currencies) return currencies;
  const dot = value.indexOf(".");
  const frac = dot < 0 ? 0 : value.slice(dot + 1).replace(/0+$/, "").length;
  return currencies.map((c) =>
    c.code === code && frac > c.minorUnit ? { ...c, minorUnit: Math.min(UNIT_PRICE_MAX_DECIMALS, frac) } : c
  );
}

/** 수령일 오류: 비었으면 빈 값 문구, 아니면 형식 검사(validateDate) 결과 */
export function receiptDateError(value: string, validate: (value: string) => string | null): string | null {
  return value.trim() === "" ? "수령일을 입력해 주세요." : validate(value);
}

/** 채운 뒤 스크롤 위치: 대상(채움 안내)의 스크롤 내용 기준 y - 위쪽 여유(12). 안내 아래로 세전 칸·수령일 칸이 이어진다. */
export function fillScrollY(yInContent: number): number {
  return Math.max(0, yInContent - 12);
}

/**
 * 채우기 뒤 스크롤 흐름. 저장해 둔 위치를 쓰지 않는다 — 제안 목록이 열리면 칸이 밀리는데 onLayout 은 위치만 바뀔 때
 * 다시 불리지 않을 수 있다(Expo 웹에서 확인). 채움 안내가 그려진 뒤(nextFrame) 그 자리에서 실제 위치를 재서(measureY:
 * measureLayout, ScrollView 내용 기준) 스크롤한다. 잴 수 없으면 움직이지 않는다. 모션 줄이기면 애니메이션 없이.
 */
export async function scrollAfterFill(deps: {
  nextFrame: () => Promise<void>;
  measureY: () => Promise<number | null>;
  reduceMotion: () => Promise<boolean>;
  scrollTo: (y: number, animated: boolean) => void;
}): Promise<void> {
  await deps.nextFrame();
  const y = await deps.measureY();
  if (y === null) return;
  const reduce = await deps.reduceMotion();
  deps.scrollTo(fillScrollY(y), !reduce);
}

/** 종목이 바뀌면 이전 종목에서 난 수령일 오류(와 종목 오류)는 지운다. 다른 칸 오류는 그대로 둔다. */
export function errorsAfterHoldingChange<E extends { date?: string; holding?: string }>(errors: E): E {
  return { ...errors, date: undefined, holding: undefined };
}

/** 채움 안내 — 화면에 보이는 문장과 낭독 문장이 같다 */
export function appliedMessage(payDate: string | null): string {
  return payDate
    ? `세전 배당금과 수령일(지급일 ${payDate})을 채웠습니다. 확인한 뒤 '기록 저장'을 눌러주세요.`
    : "세전 배당금을 채웠습니다. 지급일 미상이라 수령일을 비웠습니다 — 실제 지급일을 적어주세요.";
}

/**
 * 저장에 성공한 뒤 남길 수령일. 제안이 채운 뒤 사용자가 손대지 않은 날짜는 그 보유의 지급일이라 기본값(오늘)으로 돌린다 —
 * 남기면 다음에 다른 종목을 금액만 넣어 저장할 때 이전 종목의 지급일이 들어간다. 사용자가 직접 넣거나 고친 날짜는 그대로 둔다(기존 동작).
 */
export function dateAfterSave(fill: SuggestFill | null, date: string, today: string): string {
  return fill?.owned.date ? today : date;
}
