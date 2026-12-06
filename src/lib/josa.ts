// 조사 고르기 — 앞말의 마지막 글자 받침 유무로 "은/는", "을/를", "이/가" 중 맞는 쪽을 돌려준다.
//
// 사용 규칙
// - 오류·안내 문구에 "은(는)"처럼 둘 다 적지 않는다. 앞말이 바뀌어도 맞게 나오도록 josa() 를 쓴다.
//   예) `${label}${josa(label, "은/는")} 정수로 입력해주세요.` → "은퇴 나이는 …", "금액은 …"
// - 마지막 글자가 한글이 아니면(숫자·영문·괄호·기호) 받침을 알 수 없으므로 받침 없음 쪽("는", "를", "가")을 고른다.
//   읽는 소리가 모호한 이름("TIGER 미국S&P500" 같은 종목명)은 조사를 붙이지 말고 "… 종목을" 처럼 문장을 바꾼다.
// - 끝의 공백은 무시한다.

export type JosaPair = "은/는" | "을/를" | "이/가";

/** [받침 있음, 받침 없음] */
const FORMS: Record<JosaPair, readonly [withBatchim: string, withoutBatchim: string]> = {
  "은/는": ["은", "는"],
  "을/를": ["을", "를"],
  "이/가": ["이", "가"],
};

const HANGUL_START = 0xac00;
const HANGUL_END = 0xd7a3;

/** 한글 음절의 받침 유무. 한글이 아니면 null. */
export function hasBatchim(word: string): boolean | null {
  const trimmed = word.trimEnd();
  if (!trimmed) return null;
  const code = trimmed.charCodeAt(trimmed.length - 1);
  if (code < HANGUL_START || code > HANGUL_END) return null;
  return (code - HANGUL_START) % 28 !== 0;
}

/**
 * 앞말 word 에 맞는 조사를 돌려준다. 조사만 돌려주므로 호출하는 쪽이 앞말 뒤에 붙인다.
 * 한글이 아닌 끝 글자는 받침 없음 쪽(는·를·가)을 쓴다.
 */
export function josa(word: string, pair: JosaPair): string {
  const [withBatchim, withoutBatchim] = FORMS[pair];
  return hasBatchim(word) === true ? withBatchim : withoutBatchim;
}
