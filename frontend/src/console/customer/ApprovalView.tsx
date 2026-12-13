import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileDiff,
  GitCommitHorizontal,
  History,
  Loader2,
  Lock,
  Quote,
  RefreshCw,
  Sparkles,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { DiffView } from "@/components/DiffView";
import { friendlyCategoryLabel } from "@/components/FileTree";
import { MarkdownView } from "@/components/MarkdownView";
import { apiFetch } from "@/lib/api";
import {
  CHANGE_ACTION_LABELS,
  formatCountdown,
  formatDateTime,
  RUN_STATUS_LABELS,
} from "@/lib/format";
import type {
  AnalysisRun,
  ProjectSummary,
  RunCommitDiff,
  RunListItem,
  SuggestionAction,
} from "@/lib/types";

interface ApprovalViewProps {
  project: ProjectSummary;
  requestedRunId: string | null;
  onApproved: () => Promise<void>;
  onWatchRun: (runId: string, initialStage?: "queued" | "applying") => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

const ACTION_TONE: Record<SuggestionAction, "success" | "accent" | "danger"> = {
  create: "success",
  update: "accent",
  deprecate: "danger",
};

const STATUS_TONE: Record<string, "success" | "accent" | "warning" | "danger" | "neutral"> = {
  ready: "accent",
  applying: "warning",
  published: "success",
  apply_failed: "danger",
  approved: "success",
  cancelled: "neutral",
  running: "warning",
  queued: "warning",
  failed: "danger",
  incomplete: "danger",
  superseded: "neutral",
};

const STATUS_DOT: Record<string, string> = {
  ready: "bg-[var(--dc-accent)]",
  applying: "bg-amber-500",
  published: "bg-emerald-500",
  apply_failed: "bg-rose-500",
  approved: "bg-emerald-500",
  cancelled: "bg-[var(--dc-faint)]",
  running: "bg-amber-500",
  queued: "bg-amber-500",
  failed: "bg-rose-500",
  incomplete: "bg-rose-500",
  superseded: "bg-[var(--dc-faint)]",
};

const STATUS_TEXT: Record<string, string> = {
  ready: "text-[var(--dc-accent)]",
  applying: "text-[var(--dc-warning)]",
  published: "text-[var(--dc-ok)]",
  apply_failed: "text-[var(--dc-danger)]",
  approved: "text-[var(--dc-ok)]",
  cancelled: "text-[var(--dc-faint)]",
  running: "text-[var(--dc-warning)]",
  queued: "text-[var(--dc-warning)]",
  failed: "text-[var(--dc-danger)]",
  incomplete: "text-[var(--dc-danger)]",
  superseded: "text-[var(--dc-faint)]",
};

function formatShortDate(value: string | number | null | undefined): string {
  const full = formatDateTime(value);
  if (!full) return "";
  const currentYear = `${new Date().getFullYear()}/`;
  return full.startsWith(currentYear) ? full.slice(currentYear.length) : full;
}

function renderInlineCode(text: string): ReactNode {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
      return (
        <code
          key={idx}
          className="mx-0.5 rounded-[5px] border border-[var(--dc-line)] bg-[var(--dc-wash)] px-1.5 py-0.2 font-mono text-[0.88em] text-[var(--dc-ink)]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export function ApprovalView({
  project,
  requestedRunId,
  onApproved,
  onWatchRun,
  onNotify,
}: ApprovalViewProps) {
  const [runs, setRuns] = useState<RunListItem[]>([]);
  const [runsLoading, setRunsLoading] = useState(true);
  const [mobileListOpen, setMobileListOpen] = useState(false);

  const [report, setReport] = useState<AnalysisRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [checkedSet, setCheckedSet] = useState<Set<number>>(() => new Set());
  const [expandedSet, setExpandedSet] = useState<Set<number>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const [diffOpen, setDiffOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [commitDiff, setCommitDiff] = useState<RunCommitDiff | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!project.active_grant) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [project.active_grant]);

  useEffect(() => {
    let cancelled = false;
    setRunsLoading(true);
    (async () => {
      try {
        const list = await apiFetch<RunListItem[]>(
          `/projects/${project.id}/runs`,
          "GET",
          undefined,
          "customer",
        );
        if (!cancelled) setRuns(list);
      } catch (err) {
        if (!cancelled) onNotify(err instanceof Error ? err.message : "加载分析记录失败", "error");
      } finally {
        if (!cancelled) setRunsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [project.id, project.current_run, project.in_progress_run?.status, requestedRunId, reloadTick, onNotify]);

  const targetRunId = requestedRunId || runs[0]?.id || project.current_run || null;

  useEffect(() => {
    let cancelled = false;
    setError("");
    setDiffOpen(false);
    setCommitDiff(null);
    if (!targetRunId) {
      setReport(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    (async () => {
      try {
        const data = await apiFetch<AnalysisRun>(
          `/runs/${encodeURIComponent(targetRunId)}`,
          "GET",
          undefined,
          "customer",
        );
        if (cancelled) return;
        if (data.project !== project.id) {
          setReport(null);
        } else {
          setReport(data);
          if (data.decisions) {
            setCheckedSet(new Set(data.decisions.filter((d) => d.approved).map((d) => d.item)));
          } else {
            try {
              const saved = JSON.parse(sessionStorage.getItem(`review.${data.id}`) || "[]") as number[];
              setCheckedSet(new Set(saved));
            } catch {
              setCheckedSet(new Set());
            }
          }
          const autoExpand =
            data.status === "ready" && (data.suggestions?.length ?? 0) <= 3
              ? new Set((data.suggestions || []).map((_, idx) => idx))
              : new Set<number>();
          setExpandedSet(autoExpand);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "加载审批报告失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [targetRunId, project.id, project.in_progress_run?.status, reloadTick]);

  // Poll while report is in `applying` state as a fallback in case SSE wasn't attached
  useEffect(() => {
    if (!report || report.status !== "applying") return;
    const timer = window.setInterval(() => setReloadTick((t) => t + 1), 3000);
    return () => window.clearInterval(timer);
  }, [report?.id, report?.status]);

  const items = report?.suggestions ?? [];
  const lockedByGrant = Boolean(project.active_grant);
  const canSubmit = Boolean(
    project.can_approve &&
      !lockedByGrant &&
      report &&
      report.status === "ready" &&
      report.id === project.current_run,
  );

  const acceptedCount = useMemo(
    () => items.reduce((acc, _item, idx) => acc + (checkedSet.has(idx) ? 1 : 0), 0),
    [items, checkedSet],
  );
  const rejectedCount = items.length - acceptedCount;

  function updateSelection(next: Set<number>) {
    setCheckedSet(next);
    if (report) {
      sessionStorage.setItem(`review.${report.id}`, JSON.stringify([...next].sort((a, b) => a - b)));
    }
  }

  function toggleChoice(index: number) {
    if (!canSubmit) return;
    const next = new Set(checkedSet);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    updateSelection(next);
  }

  function toggleAllChoices() {
    if (!canSubmit) return;
    if (acceptedCount === items.length) updateSelection(new Set());
    else updateSelection(new Set(items.map((_, i) => i)));
  }

  function toggleExpand(index: number) {
    setExpandedSet((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  function toggleExpandAll() {
    if (expandedSet.size === items.length) setExpandedSet(new Set());
    else setExpandedSet(new Set(items.map((_, i) => i)));
  }

  async function handleSubmitDecision() {
    if (!report || !canSubmit || submitting) return;
    setSubmitting(true);
    try {
      const decisions = items.map((_, index) => ({
        item: index,
        approved: checkedSet.has(index),
      }));
      const res = await apiFetch<{ status: string }>(
        `/runs/${report.id}/approve`,
        "POST",
        { decisions },
        "customer",
      );
      sessionStorage.removeItem(`review.${report.id}`);
      if (res.status === "applying") {
        onNotify("已提交审批，正在由应用 Agent 合稿同步入库…", "info");
        onWatchRun(report.id, "applying");
      } else {
        onNotify("审批决定已提交（未采纳条目，已推进游标）", "success");
      }
      await onApproved();
      setReloadTick((t) => t + 1);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "提交审批失败", "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRetryApply() {
    if (!report || retrying || lockedByGrant) return;
    setRetrying(true);
    try {
      await apiFetch(`/runs/${report.id}/retry-apply`, "POST", undefined, "customer");
      onNotify("已重新启动合稿入库…", "info");
      onWatchRun(report.id, "applying");
      await onApproved();
      setReloadTick((t) => t + 1);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "重试入库失败", "error");
    } finally {
      setRetrying(false);
    }
  }

  async function handleCancelRun() {
    if (!report || cancelling) return;
    setCancelling(true);
    try {
      await apiFetch(`/runs/${report.id}/cancel`, "POST", undefined, "customer");
      onNotify("已取消本次审批，知识库写锁已释放", "info");
      await onApproved();
      setReloadTick((t) => t + 1);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "取消审批失败", "error");
    } finally {
      setCancelling(false);
    }
  }

  async function toggleCommitDiff() {
    if (!report || report.status !== "published") return;
    const next = !diffOpen;
    setDiffOpen(next);
    if (next && !commitDiff) {
      setDiffLoading(true);
      try {
        const res = await apiFetch<RunCommitDiff>(
          `/runs/${report.id}/diff`,
          "GET",
          undefined,
          "customer",
        );
        setCommitDiff(res);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : "加载 Git Commit Diff 失败", "error");
      } finally {
        setDiffLoading(false);
      }
    }
  }

  const isNoopReport = Boolean(
    report && items.length === 0 && (report.status === "approved" || report.status === "ready"),
  );
  const coveredCount = report?.event_count ?? 0;

  return (
    <section className="grid grid-cols-1 content-start md:min-h-[420px] md:content-stretch overflow-hidden rounded-[14px] border border-[var(--dc-line)] bg-[var(--dc-surface)] shadow-[0_1px_4px_rgba(15,23,42,0.03)] md:grid-cols-[268px_minmax(0,1fr)]">
      {/* 左栏：分析记录列表 */}
      <aside className="flex flex-col border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)]/75 md:border-b-0 md:border-r">
        <div className="flex items-center justify-between px-3.5 py-3">
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold tracking-wide text-[var(--dc-muted)]">
            <History className="h-3.5 w-3.5 text-[var(--dc-faint)]" aria-hidden="true" />
            <span>分析记录</span>
            {runs.length > 0 && (
              <span className="ml-0.5 font-mono text-[10.5px] font-normal tabular-nums text-[var(--dc-faint)]">
                {runs.length}
              </span>
            )}
          </div>
          <button
            type="button"
            aria-expanded={mobileListOpen}
            onClick={() => setMobileListOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-[12px] text-[var(--dc-muted)] hover:bg-[var(--dc-wash)] md:hidden cursor-pointer"
          >
            <span>{mobileListOpen ? "收起" : "展开"}</span>
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform ${mobileListOpen ? "rotate-180" : ""}`}
              aria-hidden="true"
            />
          </button>
        </div>

        <nav
          aria-label="分析历史记录"
          className={`flex-1 space-y-0.5 px-2 pb-3 ${
            mobileListOpen
              ? "block max-h-[260px] overflow-y-auto"
              : "hidden md:block md:max-h-[640px] md:overflow-y-auto"
          }`}
        >
          {runsLoading && runs.length === 0 ? (
            <div className="space-y-1.5 px-1">
              <div className="h-14 animate-pulse rounded-[9px] bg-[var(--dc-wash)]" />
              <div className="h-14 animate-pulse rounded-[9px] bg-[var(--dc-wash)]" />
            </div>
          ) : runs.length > 0 ? (
            runs.map((run) => {
              const active = report?.id === run.id || (!report && targetRunId === run.id);
              const isNoopItem = run.status === "approved" && run.items === 0;
              const statusLabel = isNoopItem ? "无需入库" : RUN_STATUS_LABELS[run.status] || run.status;
              const dotClass = isNoopItem ? "bg-[var(--dc-faint)]" : STATUS_DOT[run.status] || "bg-[var(--dc-faint)]";
              const textClass = isNoopItem
                ? "text-[var(--dc-muted)]"
                : STATUS_TEXT[run.status] || "text-[var(--dc-muted)]";

              return (
                <a
                  key={run.id}
                  href={`#project/${project.id}/report/${run.id}`}
                  aria-current={active ? "page" : undefined}
                  aria-expanded={mobileListOpen}
            onClick={() => setMobileListOpen(false)}
                  className={`block rounded-[9px] px-3 py-2.5 no-underline transition-all ${
                    active
                      ? "bg-[var(--dc-surface)] shadow-[0_1px_2px_rgba(15,23,42,0.06),0_0_0_1px_var(--dc-line)]"
                      : "hover:bg-[var(--dc-wash)]/70"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={`inline-flex items-center gap-1.5 text-[11.5px] font-medium ${textClass}`}>
                      <span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} />
                      {statusLabel}
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-[var(--dc-faint)]">
                      {formatShortDate(run.created)}
                    </span>
                  </div>
                  <p className="mt-1 truncate text-[12.5px] text-[var(--dc-ink-secondary)]">
                    {run.report_summary || "增量轨迹分析"}
                  </p>
                  {run.items > 0 && (
                    <div className="mt-1 text-[11px] text-[var(--dc-faint)] tabular-nums">
                      {run.items} 条知识建议
                    </div>
                  )}
                </a>
              );
            })
          ) : (
            <div className="px-3 py-8 text-center text-[12.5px] text-[var(--dc-faint)]">
              暂无分析记录
            </div>
          )}
        </nav>
      </aside>

      {/* 右栏：纯业务原子审批卡片 + 两阶段落盘状态 */}
      <div className="flex min-w-0 flex-col">
        {project.active_grant && (
          <div
            role="status"
            className="flex flex-wrap items-center gap-2 border-b border-[var(--dc-warning-line)] bg-[var(--dc-warning-wash)]/80 px-6 py-2.5 text-[12.5px] text-[var(--dc-warning)]"
          >
            <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              当前处于临时写入锁定中（持有人 <span className="font-mono">{project.active_grant.account_email}</span> · 剩余{" "}
              <span className="font-mono font-semibold tabular-nums">
                {formatCountdown(project.active_grant.expires_at, nowMs)}
              </span>
              ），释放后方可发起分析或提交审批。
            </span>
          </div>
        )}

        {loading ? (
          <div className="space-y-4 p-6">
            <div className="h-5 w-44 animate-pulse rounded bg-[var(--dc-wash)]" />
            <div className="h-24 animate-pulse rounded-[11px] bg-[var(--dc-wash)]" />
          </div>
        ) : error ? (
          <div className="p-6">
            <div
              role="alert"
              className="rounded-[12px] border border-[var(--dc-danger-line)] bg-[var(--dc-danger-wash)] p-4 text-[13px] text-[var(--dc-danger)]"
            >
              {error}
            </div>
          </div>
        ) : !report ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-[12px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] text-[var(--dc-muted)]">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </span>
            <p className="mt-3.5 text-[14px] font-semibold text-[var(--dc-ink)]">还没有分析记录</p>
            <p className="mt-1.5 max-w-[360px] text-[12.5px] leading-relaxed text-[var(--dc-muted)]">
              有新增开发轨迹时，点击「立即分析」即可生成待审批的知识建议。
            </p>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--dc-line-subtle)] px-6 py-3.5">
              <div className="flex flex-wrap items-center gap-2.5">
                {isNoopReport ? (
                  <Badge tone="neutral" dot>
                    无需入库
                  </Badge>
                ) : report.status === "published" ? (
                  <Badge tone="success" dot>
                    已发布 · 采纳 {acceptedCount}/{items.length}
                  </Badge>
                ) : report.status === "approved" && items.length > 0 ? (
                  <Badge tone="neutral" dot>
                    已完结 · 采纳 {acceptedCount}/{items.length}
                  </Badge>
                ) : (
                  <Badge tone={STATUS_TONE[report.status] || "neutral"} dot>
                    {RUN_STATUS_LABELS[report.status] || report.status}
                  </Badge>
                )}
                <span
                  className="text-[12px] text-[var(--dc-muted)] tabular-nums"
                >
                  {formatDateTime(report.approved_at || report.created)}
                  {coveredCount > 0 ? ` · ${coveredCount} 条轨迹` : ""}
                </span>
                {report.status === "published" && report.published_head && (
                  <span className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--dc-muted)]">
                    <GitCommitHorizontal className="h-3 w-3" aria-hidden="true" />
                    {report.published_head.slice(0, 7)}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3">
                {report.status === "published" && report.published_head && (
                  <button
                    type="button"
                    onClick={() => void toggleCommitDiff()}
                    className={`inline-flex items-center gap-1 rounded-[7px] border px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                      diffOpen
                        ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]"
                        : "border-[var(--dc-line)] bg-[var(--dc-surface)] text-[var(--dc-ink-secondary)] hover:text-[var(--dc-ink)]"
                    }`}
                  >
                    <FileDiff className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{diffOpen ? "收起 Git Diff" : "查看入库 Git Diff"}</span>
                  </button>
                )}
                {items.length > 1 && report.status !== "superseded" && (
                  <button
                    type="button"
                    onClick={toggleExpandAll}
                    className="text-[12px] font-medium text-[var(--dc-muted)] transition-colors hover:text-[var(--dc-ink)] cursor-pointer"
                  >
                    {expandedSet.size === items.length ? "收起全部" : "展开全部"}
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 space-y-5 p-4 md:px-6 md:py-5">
              {(report.status === "failed" || report.status === "incomplete") && (
                <div role="alert" className="flex items-start gap-3 rounded-xl border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] p-4">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--dc-warning)]" aria-hidden="true" />
                  <div className="min-w-0 space-y-1.5 text-[13px] leading-relaxed">
                    <p className="font-semibold">{report.failure_message || "分析未完成，请稍后重试。"}</p>
                    <p className="text-[var(--dc-muted)]">本次没有修改知识库。问题解决后，可点击「立即分析」处理待分析的轨迹。</p>
                  </div>
                </div>
              )}
              {/* Stage 2 异步入库中提示 */}
              {report.status === "applying" && (
                <div
                  role="status"
                  className="flex items-center gap-3 rounded-[12px] border border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)]/75 px-4 py-3.5 text-[13px] text-[var(--dc-accent)]"
                >
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                  <div>
                    <div className="font-semibold">正在同步入库（正在整理已通过的建议）</div>
                    <p className="mt-0.5 text-[12px] text-[var(--dc-ink-secondary)]">
                      正在将已批准的 {acceptedCount} 条知识合稿落盘为 1 条 Git Commit，并通过 Frontmatter 与锁定校验…
                    </p>
                  </div>
                </div>
              )}

              {/* Stage 2 入库失败卡片（保留勾选决定，支持重试与取消） */}
              {report.status === "apply_failed" && (
                <div
                  role="alert"
                  className="space-y-3 rounded-[12px] border border-[var(--dc-danger-line)] bg-[var(--dc-danger-wash)] p-4"
                >
                  <div className="flex items-start gap-2.5 text-[13px] text-[var(--dc-danger)]">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold">合稿入库失败（你的审批勾选已完整保留）</div>
                      <p className="mt-1 break-words text-[12.5px] leading-relaxed">
                        {report.apply_error || "阶段 2 应用 Agent 未能通过落盘校验，请重试或取消本次审批。"}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pl-6">
                    <Button
                      size="sm"
                      variant="primary"
                      loading={retrying}
                      disabled={lockedByGrant || cancelling}
                      icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                      onClick={() => void handleRetryApply()}
                    >
                      重试入库
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={cancelling}
                      disabled={retrying}
                      icon={<XCircle className="h-3.5 w-3.5" aria-hidden="true" />}
                      onClick={() => void handleCancelRun()}
                    >
                      取消本次审批
                    </Button>
                  </div>
                </div>
              )}

              {/* 入库成功后的应用摘要 & 可展开 Git Commit Diff */}
              {report.status === "published" && report.apply_summary && (
                <div className="rounded-[10px] border border-[var(--dc-ok-line)] bg-[var(--dc-ok-wash)]/65 px-4 py-3 text-[12.5px] text-[var(--dc-ok)]">
                  <div className="flex items-center gap-2 font-medium">
                    <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>入库合稿摘要：{report.apply_summary}</span>
                  </div>
                </div>
              )}

              {diffOpen && (
                <div className="dc-animate-in space-y-3 rounded-[12px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)]/65 p-4">
                  <div className="flex items-center justify-between text-[12.5px] font-semibold text-[var(--dc-ink)]">
                    <span className="inline-flex items-center gap-1.5">
                      <FileDiff className="h-4 w-4 text-[var(--dc-accent)]" aria-hidden="true" />
                      本次入库 Git Commit Diff（{report.published_head?.slice(0, 7)}）
                    </span>
                  </div>
                  {diffLoading ? (
                    <div className="h-24 animate-pulse rounded-[9px] bg-[var(--dc-wash)]" />
                  ) : commitDiff && commitDiff.files.length > 0 ? (
                    <div className="space-y-3">
                      {commitDiff.files.map((file) => (
                        <div
                          key={file.path}
                          className="overflow-hidden rounded-[10px] border border-[var(--dc-line)] bg-[var(--dc-surface)]"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)] px-3.5 py-2 text-[12px]">
                            <span className="font-mono text-[var(--dc-ink)]">{file.path}</span>
                            <div className="flex items-center gap-1.5">
                              {file.is_archive && <Badge tone="neutral">自动归档</Badge>}
                              <Badge
                                tone={
                                  file.change === "added"
                                    ? "success"
                                    : file.change === "deleted"
                                      ? "danger"
                                      : "accent"
                                }
                              >
                                {file.change === "added" ? "新增文件" : file.change === "deleted" ? "移除文件" : "更新文件"}
                              </Badge>
                            </div>
                          </div>
                          <div className="p-3">
                            <DiffView before={file.before} after={file.after} />
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[12.5px] text-[var(--dc-muted)]">本次提交无文件变更记录。</p>
                  )}
                </div>
              )}

              {report.report_summary && (
                <p className="max-w-[74ch] text-[13.5px] leading-[1.75] text-[var(--dc-ink-secondary)]">
                  {renderInlineCode(report.report_summary)}
                </p>
              )}

              {report.status === "superseded" ? (
                <div
                  role="status"
                  className="rounded-[10px] border border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)] px-4 py-3 text-[12.5px] text-[var(--dc-muted)]"
                >
                  此报告已因知识库更新而失效，请在左侧查看最新记录。
                </div>
              ) : report.status === "cancelled" ? (
                <div
                  role="status"
                  className="rounded-[10px] border border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)] px-4 py-3 text-[12.5px] text-[var(--dc-muted)]"
                >
                  本次审批已手动取消，未修改知识库。
                </div>
              ) : isNoopReport ? (
                <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)]/75 px-4 py-3 text-[12.5px] text-[var(--dc-muted)]">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--dc-ok)]" aria-hidden="true" />
                  <span>本次分析未发现需入库的仓库外知识，分析进度已自动更新。</span>
                </div>
              ) : (
                <div className="space-y-3">
                  {items.map((item, idx) => {
                    const checked = checkedSet.has(idx);
                    const expanded = expandedSet.has(idx);
                    const actionTone = ACTION_TONE[item.action] || "accent";
                    const actionLabel = CHANGE_ACTION_LABELS[item.action] || item.action;
                    return (
                      <div
                        key={`${report.id}-${idx}`}
                        className={`overflow-hidden rounded-[12px] border transition-colors ${
                          checked
                            ? "border-[var(--dc-accent-line)] bg-[var(--dc-surface)]"
                            : "border-[var(--dc-line)] bg-[var(--dc-surface)]"
                        }`}
                      >
                        <div className="flex items-start gap-3 px-4 py-3.5">
                          {canSubmit && (
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleChoice(idx)}
                              aria-label={`采纳建议：${item.title}`}
                              className="mt-1 h-4 w-4 shrink-0 accent-[var(--dc-accent)] cursor-pointer"
                            />
                          )}

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge tone={actionTone}>{actionLabel}</Badge>
                                <Badge tone="neutral">{friendlyCategoryLabel(item.category)}</Badge>
                                {!canSubmit && report.decisions && (
                                  <Badge tone={checked ? "success" : "neutral"}>
                                    {checked ? "已通过" : "已拒绝"}
                                  </Badge>
                                )}
                                <h3 className="text-[14px] font-semibold text-[var(--dc-ink)]">
                                  {item.title}
                                </h3>
                              </div>

                              <button
                                type="button"
                                onClick={() => toggleExpand(idx)}
                                className="inline-flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-[12px] font-medium text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] cursor-pointer"
                              >
                                <span>{expanded ? "收起详情" : "查看要点与证据"}</span>
                                {expanded ? (
                                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                              </button>
                            </div>

                            <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--dc-ink-secondary)]">
                              {renderInlineCode(item.summary || item.reason)}
                            </p>
                          </div>
                        </div>

                        {expanded && (
                          <div className="space-y-4 border-t border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)]/45 px-5 py-4">
                            <div>
                              <div className="mb-1.5 text-[11.5px] font-semibold uppercase tracking-wide text-[var(--dc-muted)]">
                                知识要点
                              </div>
                              <div className="rounded-[10px] border border-[var(--dc-line)] bg-[var(--dc-surface)] px-4 py-3 text-[13px]">
                                <MarkdownView text={item.content} />
                              </div>
                            </div>

                            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                              <div className="rounded-[9px] border border-[var(--dc-line-subtle)] bg-[var(--dc-surface)] p-3">
                                <div className="text-[11.5px] font-semibold text-[var(--dc-muted)]">
                                  变更理由
                                </div>
                                <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--dc-ink-secondary)]">
                                  {item.reason}
                                </p>
                              </div>
                              {item.non_code_context && (
                                <div className="rounded-[9px] border border-[var(--dc-line-subtle)] bg-[var(--dc-surface)] p-3">
                                  <div className="text-[11.5px] font-semibold text-[var(--dc-muted)]">
                                    为何仅靠代码无法获知
                                  </div>
                                  <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--dc-ink-secondary)]">
                                    {item.non_code_context}
                                  </p>
                                </div>
                              )}
                            </div>

                            <div className="rounded-[9px] border border-[var(--dc-line-subtle)] bg-[var(--dc-surface)] p-3">
                              <div className="flex items-center justify-between gap-2 text-[11.5px] font-semibold text-[var(--dc-muted)]">
                                <span className="inline-flex items-center gap-1.5">
                                  <Quote className="h-3.5 w-3.5 text-[var(--dc-accent)]" aria-hidden="true" />
                                  原始会话引用证据
                                </span>
                                <span className="font-mono text-[11px] font-normal text-[var(--dc-faint)]">
                                  证据 #{item.evidence_seq}
                                </span>
                              </div>
                              <blockquote className="mt-2 whitespace-pre-wrap break-words border-l-2 border-[var(--dc-accent-line)] pl-3 font-mono text-[12px] leading-relaxed text-[var(--dc-ink-secondary)]">
                                {item.quote}
                              </blockquote>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 底部固定操作栏（仅待审批状态显示，零 64KB 容量心智） */}
            {canSubmit && items.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)]/80 px-6 py-3.5">
                <div className="flex items-center gap-3 text-[12.5px] text-[var(--dc-muted)]">
                  <button
                    type="button"
                    onClick={toggleAllChoices}
                    className="font-medium text-[var(--dc-accent)] hover:underline cursor-pointer"
                  >
                    {acceptedCount === items.length ? "取消全选" : "全选通过"}
                  </button>
                  <span className="tabular-nums">
                    通过 <strong className="font-semibold text-[var(--dc-ink)]">{acceptedCount}</strong> 条 · 拒绝{" "}
                    <strong className="font-semibold text-[var(--dc-ink)]">{rejectedCount}</strong> 条
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={cancelling}
                    disabled={submitting}
                    onClick={() => void handleCancelRun()}
                  >
                    取消审批
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={submitting}
                    disabled={cancelling}
                    onClick={() => void handleSubmitDecision()}
                  >
                    {acceptedCount > 0 ? `确认通过并同步入库（${acceptedCount}）` : "全部拒绝并完结"}
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
