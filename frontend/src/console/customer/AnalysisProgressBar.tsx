import { useEffect, useState } from "react";
import { Check, Loader2, Sparkles } from "lucide-react";
import { formatElapsed } from "@/lib/format";

export interface AnalysisProgressState {
  stage: "queued" | "bootstrap" | "investigating" | "verifying" | "applying";
  sessions?: number;
  events?: number;
  checkedTotal?: number;
  lastTool?: string;
  startedAt: number;
}

const STEPS: { key: AnalysisProgressState["stage"]; label: string }[] = [
  { key: "bootstrap", label: "汇总新增会话" },
  { key: "investigating", label: "查证轨迹与知识" },
  { key: "verifying", label: "产出原子审批单" },
];

const STAGE_ORDER: Record<AnalysisProgressState["stage"], number> = {
  queued: 0,
  bootstrap: 1,
  investigating: 2,
  verifying: 3,
  applying: 3,
};

export function AnalysisProgressBar({ state }: { state: AnalysisProgressState }) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const currentOrder = STAGE_ORDER[state.stage];

  return (
    <section
      role="status"
      aria-live="polite"
      className="dc-animate-in rounded-[13px] border border-[var(--dc-accent-line)] bg-gradient-to-r from-[var(--dc-accent-wash)]/85 via-[var(--dc-surface)] to-[var(--dc-surface-subtle)] px-4 py-3.5 shadow-[0_2px_12px_-6px_rgba(79,70,229,0.22)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-[8px] bg-[var(--dc-accent)] text-white shadow-sm">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          </span>
          <div>
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--dc-ink)]">
              <span>{state.stage === "applying" ? "正在合稿并同步入库" : "正在分析新增开发轨迹"}</span>
              {typeof state.sessions === "number" && (
                <span className="rounded-full bg-[var(--dc-surface)] px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[var(--dc-accent)] shadow-[0_0_0_1px_var(--dc-accent-line)]">
                  {state.sessions} 场会话 · {state.events ?? 0} 条事件
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[12px] text-[var(--dc-muted)]">
              {state.stage === "applying"
                ? "阶段 2 应用 Agent 正在合稿、校验 Frontmatter 并原子提交 Git Commit…"
                : state.stage === "queued"
                  ? "任务已入队，等待分析 Worker 领取…"
                  : state.checkedTotal
                    ? `已核查 ${state.checkedTotal} 条事件原文，正在提炼仓库外原子知识项`
                    : "正在读取第 0 层会话地图与知识大纲…"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 font-mono text-[12px] tabular-nums text-[var(--dc-muted)]">
          <Sparkles className="h-3.5 w-3.5 text-[var(--dc-accent)]" aria-hidden="true" />
          <span>{formatElapsed(state.startedAt, nowMs)}</span>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-3 gap-2">
        {STEPS.map((step, index) => {
          const stepOrder = index + 1;
          const done = currentOrder > stepOrder;
          const active = currentOrder === stepOrder;
          return (
            <div
              key={step.key}
              className={`flex items-center gap-2 rounded-[8px] border px-2.5 py-1.5 text-[12px] transition-all ${
                active
                  ? "border-[var(--dc-accent-line)] bg-[var(--dc-surface)] font-semibold text-[var(--dc-accent)] shadow-[0_1px_3px_rgba(79,70,229,0.1)]"
                  : done
                    ? "border-[var(--dc-ok-line)] bg-[var(--dc-ok-wash)]/70 font-medium text-[var(--dc-ok)]"
                    : "border-[var(--dc-line-subtle)] bg-[var(--dc-surface)]/55 text-[var(--dc-faint)]"
              }`}
            >
              <span
                className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] ${
                  done
                    ? "bg-[var(--dc-ok)] text-white"
                    : active
                      ? "bg-[var(--dc-accent)] text-white"
                      : "bg-[var(--dc-wash)] text-[var(--dc-faint)]"
                }`}
              >
                {done ? <Check className="h-2.5 w-2.5" aria-hidden="true" /> : stepOrder}
              </span>
              <span className="truncate">{step.label}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
