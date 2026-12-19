// 연금 설계 화면 공용 조각 — 기존 대시보드 카드·입력 스타일을 그대로 따른다.
import type { CSSProperties, ReactNode } from "react";
import { InfoTip } from "@/components/ui/info-tip";
import { Panel } from "@/components/ui/panel";

export const inputClass = "field";

export const primaryButtonClass = "btn btn-primary";

export const secondaryButtonClass = "btn btn-secondary btn-compact";

export function SectionCard({
  id,
  title,
  description,
  children,
}: {
  /** 다른 화면(홈 첫 사용 안내)에서 #id 로 바로 이동할 때 쓰는 앵커 */
  id?: string;
  title: string;
  /** 보충 설명 — 제목 옆 ⓘ 말풍선으로 둔다(인라인 요소만, 1~3문장). */
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Panel id={id} title={title} info={description}>
      {children}
    </Panel>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="field-label">{label}</span>
      {children}
    </label>
  );
}

/** 세금 관련 화면 공통 안내 — "참고용" 표시는 항상 보이고, 계산 가정 같은 세부는 ⓘ 말풍선으로 둔다. */
export function TaxDisclaimer({ extra }: { extra?: ReactNode }) {
  return (
    <p className="border-t border-hairline pt-3 text-xs text-ink-mute">
      <span aria-hidden="true">⚠️ </span>참고용이며 실제 세액과 다를 수 있습니다.
      {extra && <InfoTip label="계산 가정 설명" align="start">{extra}</InfoTip>}
    </p>
  );
}

export function ProgressBar({ pct, tone = "normal" }: { pct: number; tone?: "normal" | "over" }) {
  const width = Math.max(0, Math.min(100, pct));
  return (
    <div className="h-2 overflow-hidden bg-hairline">
      <div
        className={`bar-w h-full transition-colors ${tone === "over" ? "bg-caution" : "bg-brand-ink"}`}
        style={{ "--bar-w": `${width}%` } as CSSProperties}
      />
    </div>
  );
}

/** 지표 한 칸 — 상자를 두르지 않는다(패널 안의 패널 금지). 부모가 격자(grid)로 놓는다. */
export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0 border-t border-hairline pt-2">
      <p className="stat-label">{label}</p>
      <p className="stat-value text-ink">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-ink-mute">{hint}</p>}
    </div>
  );
}

/** 빈 문자열은 null, 숫자로 못 바꾸면 NaN */
export function parseNumberInput(value: string): number | null {
  const cleaned = value.replace(/[,\s원]/g, "");
  if (!cleaned) return null;
  return Number(cleaned);
}

export async function sendJson<T>(url: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? "저장하지 못했습니다.");
  return data as T;
}
