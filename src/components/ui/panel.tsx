// 공통 패널·화면 머리·지표 — 모양은 globals.css 의 panel / page-title / stat-* 유틸리티가 정한다.
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { InfoTip } from "@/components/ui/info-tip";

/** 화면 제목 줄: h1 + (선택) ⓘ 설명 + (선택) 오른쪽 행동. 화면마다 한 번만 쓴다. */
export function PageHeader({
  title,
  info,
  actions,
  children,
}: {
  title: string;
  /** 제목 옆 ⓘ 말풍선(1~3문장) */
  info?: ReactNode;
  actions?: ReactNode;
  /** 제목 아래 한 줄 상태·설명 */
  children?: ReactNode;
}) {
  return (
    <header className="space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h1 className="page-title">
          {title}
          {info && <InfoTip label={`${title} 설명`} align="start">{info}</InfoTip>}
        </h1>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}

/** 패널: 제목(h2)·ⓘ·오른쪽 행동을 머리에 두고 본문을 담는다. 패널 안에 패널을 넣지 않는다. */
export function Panel({
  id,
  title,
  info,
  action,
  flush = false,
  className,
  children,
}: {
  id?: string;
  title?: string;
  info?: ReactNode;
  action?: ReactNode;
  /** 본문 좌우 여백을 없앤다(목록 줄·표가 패널 끝까지 닿게). 머리에는 여백이 남는다 */
  flush?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const head = title ? (
    <div className={cn("flex flex-wrap items-center justify-between gap-x-3 gap-y-1", flush && "panel-pad pb-0 sm:pb-0")}>
      <h2 className="panel-title">
        {title}
        {info && <InfoTip label={`${title} 설명`} align="start">{info}</InfoTip>}
      </h2>
      {action}
    </div>
  ) : null;
  return (
    <section id={id} className={cn("panel scroll-mt-24", !flush && "panel-pad space-y-4", flush && "space-y-2", className)}>
      {head}
      {children}
    </section>
  );
}

/** 지표 격자: 폰 2열, 넓은 화면은 cols 열. 칸마다 상자를 두르지 않는다. */
export function StatGrid({ cols = 4, className, children }: { cols?: 2 | 3 | 4; className?: string; children: ReactNode }) {
  const wide = cols === 2 ? "" : cols === 3 ? "sm:grid-cols-3" : "sm:grid-cols-4";
  return <dl className={cn("grid grid-cols-2 gap-x-4 gap-y-4", wide, className)}>{children}</dl>;
}

export function Stat({
  label,
  value,
  hint,
  valueClassName,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  /** 손익 색(pnlTextClass)·보조 색을 줄 때 */
  valueClassName?: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="stat-label">{label}</dt>
      <dd className={cn("stat-value", valueClassName ?? "text-ink")}>{value}</dd>
      {hint && <dd className="mt-0.5 text-xs text-ink-mute tabular-nums">{hint}</dd>}
    </div>
  );
}
