// 범주형 차트(막대·파이)의 값 읽기에 쓰는 순수 함수

/** 키보드 이동. 선택이 없으면 앞(→·↓)은 첫 항목, 뒤(←·↑)는 마지막 항목에서 시작한다. 처리하지 않는 키는 undefined, Escape 는 null(선택 해제). */
export function moveBand(current: number | null, key: string, count: number): number | null | undefined {
  if (key === "Escape") return null;
  if (count === 0) return undefined;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowRight" || key === "ArrowDown") return current === null ? 0 : Math.min(count - 1, current + 1);
  if (key === "ArrowLeft" || key === "ArrowUp") return current === null ? count - 1 : Math.max(0, current - 1);
  return undefined;
}

/** [start, start + size) 를 count 칸으로 똑같이 나눴을 때 pos 가 속한 칸. 범위 밖이면 가장자리 칸, 칸이 없으면 null */
export function bandIndex(pos: number, start: number, size: number, count: number): number | null {
  if (count <= 0 || size <= 0) return null;
  const index = Math.floor(((pos - start) / size) * count);
  return Math.min(count - 1, Math.max(0, index));
}
