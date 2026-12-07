import { useId } from "react";

interface BrandMarkProps {
  size?: "sm" | "md" | "lg";
  className?: string;
}

// 三端统一品牌标识：语境闭环（Continuous Loop）
export function BrandMark({ size = "md", className = "" }: BrandMarkProps) {
  const uid = useId().replace(/:/g, "");
  const styles =
    size === "lg"
      ? {
          box: "h-[44px] w-[44px] rounded-[12px]",
          icon: "h-[28px] w-[28px]",
        }
      : size === "sm"
        ? {
            box: "h-[24px] w-[24px] rounded-[7px]",
            icon: "h-[15px] w-[15px]",
          }
        : {
            box: "h-[30px] w-[30px] rounded-[8.5px]",
            icon: "h-[19px] w-[19px]",
          };

  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center ${styles.box} ${className}`}
      style={{
        background: "linear-gradient(180deg, #1f2536 0%, #0d1018 100%)",
        boxShadow:
          "inset 0 1px 0 rgba(255,255,255,0.2), inset 0 0 0 1px rgba(255,255,255,0.08), 0 1px 2px rgba(15,23,42,0.18), 0 8px 18px -6px rgba(15,23,42,0.26)",
      }}
    >
      <svg viewBox="22 22 76 76" className={styles.icon} fill="none">
        <defs>
          <linearGradient id={`dc-top-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="100%" stopColor="#DCE4F0" />
          </linearGradient>
          <linearGradient id={`dc-bot-${uid}`} x1="100%" y1="100%" x2="0%" y2="0%">
            <stop offset="0%" stopColor="#A5B4FC" />
            <stop offset="55%" stopColor="#CBD5E1" />
            <stop offset="100%" stopColor="#64748B" />
          </linearGradient>
        </defs>
        <path
          d="M 32 60 C 32 39 48 28 67 28 C 78 28 86 33 90 40 C 83 37 74 37 64 41 C 51 46 44 57 44 71 C 44 76 45 81 47 85 C 38 80 32 71 32 60 Z"
          fill={`url(#dc-top-${uid})`}
        />
        <path
          d="M 88 60 C 88 81 72 92 53 92 C 42 92 34 87 30 80 C 37 83 46 83 56 79 C 69 74 76 63 76 49 C 76 44 75 39 73 35 C 82 40 88 49 88 60 Z"
          fill={`url(#dc-bot-${uid})`}
        />
      </svg>
    </span>
  );
}
