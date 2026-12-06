import type { ReactNode } from "react";

type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger";

const toneClasses: Record<BadgeTone, string> = {
  neutral: "bg-[var(--dc-wash)] text-[var(--dc-muted)] border-[var(--dc-line)]",
  accent: "bg-[var(--dc-accent-wash)] text-[var(--dc-accent)] border-[var(--dc-accent-line)]",
  success: "bg-[var(--dc-ok-wash)] text-[var(--dc-ok)] border-[var(--dc-ok-line)]",
  warning: "bg-[var(--dc-warning-wash)] text-[var(--dc-warning)] border-[var(--dc-warning-line)]",
  danger: "bg-[var(--dc-danger-wash)] text-[var(--dc-danger)] border-[var(--dc-danger-line)]",
};

interface BadgeProps {
  tone?: BadgeTone;
  dot?: boolean;
  className?: string;
  children: ReactNode;
}

export function Badge({ tone = "neutral", dot = false, className = "", children }: BadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-medium leading-[1.4] ${toneClasses[tone]} ${className}`}
    >
      {dot && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />}
      {children}
    </span>
  );
}
