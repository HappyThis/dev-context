import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Loader2 } from "lucide-react";

type Variant = "primary" | "accent" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
}

const variantClasses: Record<Variant, string> = {
  primary:
    "bg-[var(--dc-primary)] text-[var(--dc-surface)] border border-[var(--dc-primary)] hover:bg-[var(--dc-primary-hover)] hover:border-[var(--dc-primary-hover)] shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_1px_2px_rgba(15,23,42,0.14)] active:scale-[0.985]",
  accent:
    "bg-[var(--dc-accent)] text-white border border-[var(--dc-accent)] hover:bg-[var(--dc-accent-hover)] hover:border-[var(--dc-accent-hover)] shadow-[inset_0_1px_0_rgba(255,255,255,0.2),0_1px_3px_rgba(67,83,255,0.28)] active:scale-[0.985]",
  secondary:
    "bg-[var(--dc-surface)] text-[var(--dc-ink)] border border-[var(--dc-line)] hover:bg-[var(--dc-surface-subtle)] hover:border-[var(--dc-line-strong)] shadow-[0_1px_2px_rgba(15,23,42,0.03)] active:scale-[0.99]",
  ghost:
    "bg-transparent text-[var(--dc-muted)] border border-transparent hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)]",
  danger:
    "bg-[var(--dc-danger)] text-white border border-[var(--dc-danger)] hover:brightness-95 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_1px_2px_rgba(160,20,50,0.2)] active:scale-[0.985]",
};

const sizeClasses: Record<Size, string> = {
  sm: "min-h-8 px-2.5 py-1 text-[12.5px] rounded-[8px] gap-1.5",
  md: "min-h-9 px-3.5 py-1.5 text-[13px] rounded-[9px] gap-1.5",
};

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  icon,
  disabled,
  className = "",
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center whitespace-nowrap font-medium transition-all duration-150 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed disabled:active:scale-100 ${variantClasses[variant]} ${sizeClasses[size]} ${className}`}
      {...rest}
    >
      {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" /> : icon}
      {children}
    </button>
  );
}
