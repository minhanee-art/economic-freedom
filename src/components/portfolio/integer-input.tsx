"use client";
// 원화 정수 입력 칸(금액·주수·개월 수) 공용 검사 — #109 의 소수 검사(parseDecimalInput / decimalFieldError, 자릿수 0)를 그대로 쓴다.
// 쉼표·공백·"원"·"₩" 같은 표시 문자만 지운다. 소수점이나 그 뒤 숫자·다른 글자는 지우지 않는다 —
// "1000.50" 을 붙여 넣으면 값을 그대로 두고 칸 아래 오류를 보이며 제출을 막는다(예전처럼 100050 으로 붙여 쓰지 않는다).
import { decimalFieldError, parseDecimalInput } from "@/components/portfolio/foreign-inputs";

/** 표시 문자(쉼표·공백·원·₩)만 지운다. 숫자·점·그 밖의 글자는 그대로 둔다. */
export function stripIntegerDisplay(raw: string): string {
  return raw.replace(/[,\s원₩]/g, "");
}

/**
 * 입력 칸 onChange 용: 표시 문자를 지우고, 숫자만 남았으면 천 단위 쉼표를 넣는다("2500000" → "2,500,000").
 * 숫자 말고 다른 글자(소수점 등)가 있으면 고치지 않고 그대로 돌려준다 — 오류는 integerFieldError 가 칸 아래에 보인다.
 * grouping=false 면 쉼표를 넣지 않는다(개월 수처럼 단위가 작은 칸).
 */
export function formatIntegerInput(raw: string, options: { grouping?: boolean } = {}): string {
  const text = stripIntegerDisplay(raw);
  if (!/^\d+$/.test(text)) return text;
  const digits = text.replace(/^0+(?=\d)/, "");
  if (options.grouping === false) return digits;
  return Number(digits).toLocaleString("ko-KR");
}

/** 칸 아래 오류 문구. 비어 있으면 없음(필수 여부는 폼이 본다). 소수점·다른 글자가 있으면 "정수로"/"숫자로" 문구. */
export function integerFieldError(label: string, value: string): string | null {
  return decimalFieldError(label, stripIntegerDisplay(value), 0);
}

/** 목적격 조사: 받침이 있으면 "을", 없으면 "를", 한글이 아니면 "을(를)" */
function objectParticle(word: string): string {
  const code = word.trim().charCodeAt(word.trim().length - 1);
  if (code < 0xac00 || code > 0xd7a3) return "을(를)";
  return (code - 0xac00) % 28 === 0 ? "를" : "을";
}

/**
 * 필수 칸 오류: 비어 있으면 "…을 입력하세요."(0 으로 바꿔 저장하지 않는다), 아니면 integerFieldError.
 * 선택 칸(비우면 '없음')은 이 함수가 아니라 integerFieldError 를 쓴다.
 */
export function requiredIntegerError(label: string, value: string): string | null {
  if (!stripIntegerDisplay(value)) return `${label}${objectParticle(label)} 입력하세요.`;
  return integerFieldError(label, value);
}

/** 제출 직전 검사: [라벨, 값] 중 첫 오류 문구(없으면 null). 오류가 있으면 저장하지 않는다. */
export function firstIntegerError(fields: ReadonlyArray<readonly [label: string, value: string]>): string | null {
  for (const [label, value] of fields) {
    const error = integerFieldError(label, value);
    if (error) return error;
  }
  return null;
}

/**
 * 저장용 정수. 비어 있거나 정수가 아니면 null(0 으로 바꾸지 않는다). 끝의 0 만 있는 소수("1000.00")는
 * 공통 검사와 같이 정수로 본다(1000).
 */
export function parseIntegerInput(value: string): number | null {
  const check = parseDecimalInput(stripIntegerDisplay(value), 0, { allowZero: true });
  return check.ok ? Number(check.value) : null;
}

/** 칸 아래 오류 한 줄(오류가 없으면 아무것도 그리지 않는다). 입력에 aria-describedby={id} 를 건다. */
export function IntegerFieldError({ id, error }: { id: string; error: string | null }) {
  if (!error) return null;
  return (
    <p id={id} className="mt-1 text-xs font-semibold text-caution" role="alert">
      {error}
    </p>
  );
}
