// 연금 입력(은퇴 목표·소득원·계좌 유형·납입액)을 저장한 뒤 호출한다. 연금 요약을 읽는 화면(홈·연금 탭)이 다시 불러온다.
const listeners = new Set<() => void>();

export function subscribePensionChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyPensionChanged(): void {
  listeners.forEach((listener) => listener());
}
