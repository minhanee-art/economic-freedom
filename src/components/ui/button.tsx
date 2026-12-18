// 공통 버튼 — 모양은 globals.css 의 btn 유틸리티가 정한다(DESIGN.md 'Component Tokens').
// 링크를 버튼 모양으로 쓸 때는 buttonClass() 를 className 에 넣는다: <Link className={buttonClass({ variant: "secondary" })}>
import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export type ButtonVariant = "primary" | "secondary" | "danger" | "danger-outline" | "ghost";

const VARIANT: Record<ButtonVariant, string> = {
  primary: "btn-primary",
  secondary: "btn-secondary",
  danger: "btn-danger",
  "danger-outline": "btn-danger-outline",
  ghost: "btn-ghost",
};

interface ButtonStyle {
  /** 기본 secondary. 한 화면에 채운 주 버튼(primary)은 하나가 원칙 */
  variant?: ButtonVariant;
  /** 줄 안에 여러 개 놓는 버튼(수정·삭제): 좌우 여백만 좁힌다. 높이는 44px 그대로 */
  compact?: boolean;
  /** 폭을 부모에 맞춘다(폰의 폼 제출 버튼) */
  block?: boolean;
}

export function buttonClass({ variant = "secondary", compact, block }: ButtonStyle = {}, className?: string): string {
  return cn("btn", VARIANT[variant], compact && "btn-compact", block && "w-full", className);
}

export function Button({
  variant,
  compact,
  block,
  className,
  type = "button",
  ...rest
}: ButtonStyle & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} className={buttonClass({ variant, compact, block }, className)} {...rest} />;
}
