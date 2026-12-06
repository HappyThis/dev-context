interface BrandMarkProps {
  size?: "sm" | "md" | "lg";
  className?: string;
}

// 三端统一品牌标识：蓝紫微立体等轴立方体（Web 管理端 / 客户工作台 / 桌面端同源）
export function BrandMark({ size = "md", className = "" }: BrandMarkProps) {
  const styles =
    size === "lg"
      ? {
          box: "h-[48px] w-[48px] rounded-[13px] shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_12px_28px_-8px_rgba(79,70,229,0.5)]",
          icon: "h-[24px] w-[24px]",
        }
      : size === "sm"
        ? {
            box: "h-[24px] w-[24px] rounded-[7px] shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_4px_10px_-3px_rgba(79,70,229,0.45)]",
            icon: "h-[13px] w-[13px]",
          }
        : {
            box: "h-[28px] w-[28px] rounded-[8px] shadow-[inset_0_1px_0_rgba(255,255,255,0.26),0_6px_14px_-5px_rgba(79,70,229,0.48)]",
            icon: "h-[15px] w-[15px]",
          };

  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center text-white ${styles.box} ${className}`}
      style={{
        background: "linear-gradient(135deg, #6366f1 0%, #4338ca 55%, #1e1b4b 100%)",
      }}
    >
      <svg viewBox="0 0 24 24" className={styles.icon} fill="none">
        <path
          d="M5 7.5L12 4L19 7.5V16.5L12 20L5 16.5V7.5Z"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinejoin="round"
        />
        <path d="M12 12L19 7.5M12 12L5 7.5M12 12V20" stroke="currentColor" strokeWidth="1.9" />
      </svg>
    </span>
  );
}
