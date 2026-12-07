import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileDiff,
  FileText,
  History,
  Quote,
  Sparkles,
} from "lucide-react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { DiffView } from "@/components/DiffView";
import { friendlyCategoryLabel } from "@/components/FileTree";
import { MarkdownView } from "@/components/MarkdownView";
import { apiFetch } from "@/lib/api";
import {
  formatBytes,
  formatDateTime,
  RUN_STATUS_LABELS,
  utf8Bytes,
} from "@/lib/format";
import type { AnalysisRun, ProjectSummary, RunListItem, SuggestionAction } from "@/lib/types";

interface ApprovalViewProps {
  project: ProjectSummary;
  requestedRunId: string | null;
  currentFiles: Record<string, string>;
  onApproved: () => Promise<void>;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

const ACTION_SHORT_LABEL: Record<SuggestionAction, string> = {
  add: "新增",
  modify: "修改",
  delete: "删除",
};

const ACTION_TONE: Record<SuggestionAction, "success" | "accent" | "danger"> = {
  add: "success",
  modify: "accent",
  delete: "danger",
};

const STATUS_TONE: Record<string, "success" | "accent" | "warning" | "danger" | "neutral"> = {
  ready: "accent",
  approved: "success",
  running: "warning",
  queued: "warning",
  failed: "danger",
  incomplete: "danger",
  superseded: "neutral",
};

const STATUS_DOT: Record<string, string> = {
  ready: "bg-[var(--dc-accent)]",
  approved: "bg-emerald-500",
  running: "bg-amber-500",
  queued: "bg-amber-500",
  failed: "bg-rose-500",
  incomplete: "bg-rose-500",
  superseded: "bg-[var(--dc-faint)]",
};

const STATUS_TEXT: Record<string, string> = {
  ready: "text-[var(--dc-accent)]",
  approved: "text-[var(--dc-ok)]",
  running: "text-[var(--dc-warning)]",
  queued: "text-[var(--dc-warning)]",
  failed: "text-[var(--dc-danger)]",
  incomplete: "text-[var(--dc-danger)]",
  superseded: "text-[var(--dc-faint)]",
};

type DetailTab = "preview" | "diff" | "evidence";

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
  currentFiles,
  onApproved,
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
  const [detailTabs, setDetailTabs] = useState<Record<number, DetailTab>>({});
  const [submitting, setSubmitting] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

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
  }, [project.id, project.current_run, reloadTick, onNotify]);

  const targetRunId = requestedRunId || project.current_run || runs[0]?.id || null;

  useEffect(() => {
    let cancelled = false;
    setError("");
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
            data.status === "ready" && (data.suggestions?.length ?? 0) === 1 ? new Set([0]) : new Set<number>();
          setExpandedSet(autoExpand);
          setDetailTabs({});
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
  }, [targetRunId, project.id, reloadTick]);

  const items = report?.suggestions ?? [];
  const canSubmit = Boolean(
    project.can_approve && report && report.status === "ready" && report.id === project.current_run,
  );

  const acceptedCount = useMemo(
    () => items.reduce((acc, _item, idx) => acc + (checkedSet.has(idx) ? 1 : 0), 0),
    [items, checkedSet],
  );
  const rejectedCount = items.length - acceptedCount;

  const projectedBytes = useMemo(() => {
    const simulated: Record<string, string> = { ...currentFiles };
    items.forEach((item, idx) => {
      if (!checkedSet.has(idx)) return;
      if (item.action === "delete") delete simulated[item.path];
      else simulated[item.path] = item.markdown;
    });
    return Object.values(simulated).reduce((sum, text) => sum + utf8Bytes(text), 0);
  }, [currentFiles, items, checkedSet]);

  const overCapacity = projectedBytes > project.knowledge_limit;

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
      await apiFetch(`/runs/${report.id}/approve`, "POST", { decisions }, "customer");
      sessionStorage.removeItem(`review.${report.id}`);
      onNotify("审批决定已提交并发布生效", "success");
      await onApproved();
      setReloadTick((t) => t + 1);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "提交审批失败", "error");
    } finally {
      setSubmitting(false);
    }
  }

  const isNoopReport = Boolean(
    report && items.length === 0 && (report.status === "approved" || report.status === "ready"),
  );
  const coveredCount = report ? Math.max(0, report.end_seq - report.start_seq) : 0;

  return (
    <section className="grid min-h-[560px] grid-cols-1 overflow-hidden rounded-[14px] border border-[var(--dc-line)] bg-[var(--dc-surface)] shadow-[0_1px_4px_rgba(15,23,42,0.03)] md:grid-cols-[268px_minmax(0,1fr)]">
      {/* 左栏：轻量分析记录列表（无厚重胶囊堆叠、单行摘要、精简时间） */}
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
                      {run.items} 条建议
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

      {/* 右栏：极简克制的报告详情与审批区 */}
      <div className="flex min-w-0 flex-col">
        {loading ? (
          <div className="space-y-4 p-6">
            <div className="h-5 w-44 animate-pulse rounded bg-[var(--dc-wash)]" />
            <div className="h-20 animate-pulse rounded-[11px] bg-[var(--dc-wash)]" />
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
              本机 Codex 产生新的开发会话后，点击右上角「立即分析」即可提炼仓库外知识提案。
            </p>
          </div>
        ) : (
          <>
            {/* 精简报告顶栏：1 个状态标 + 1 行轻灰元信息，仅在 >1 条建议时显示展开全部 */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--dc-line-subtle)] px-6 py-3.5">
              <div className="flex flex-wrap items-center gap-2.5">
                {isNoopReport ? (
                  <Badge tone="neutral" dot>
                    无需入库
                  </Badge>
                ) : report.status === "approved" && items.length > 0 ? (
                  <Badge tone="success" dot>
                    已采纳 {acceptedCount}/{items.length}
                  </Badge>
                ) : (
                  <Badge tone={STATUS_TONE[report.status] || "neutral"} dot>
                    {RUN_STATUS_LABELS[report.status] || report.status}
                  </Badge>
                )}
                <span
                  title={coveredCount > 0 ? `轨迹序列 #${report.start_seq + 1}–#${report.end_seq}` : undefined}
                  className="text-[12px] text-[var(--dc-muted)] tabular-nums"
                >
                  {formatDateTime(report.approved_at || report.created)}
                  {coveredCount > 0 ? ` · ${coveredCount} 条轨迹` : ""}
                </span>
              </div>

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

            {/* 报告主体 */}
            <div className="flex-1 space-y-5 px-6 py-5">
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
                  此报告已因知识库更新或新一轮分析而失效，请在左侧查看最新记录。
                </div>
              ) : isNoopReport ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)]/75 px-4 py-3 text-[12.5px] text-[var(--dc-muted)]">
                  <span className="inline-flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--dc-ok)]" aria-hidden="true" />
                    <span>
                      {canSubmit
                        ? "本次未发现需入库的仓库外知识，确认后推进分析进度。"
                        : "本次未发现需入库的仓库外知识，分析进度已自动更新。"}
                    </span>
                  </span>
                  {canSubmit && (
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={submitting}
                      onClick={() => void handleSubmitDecision()}
                    >
                      确认已读
                    </Button>
                  )}
                </div>
              ) : items.length > 0 ? (
                <section aria-label="知识变更" className="space-y-3">
                  {items.map((item, index) => {
                    const checked = checkedSet.has(index);
                    const expanded = expandedSet.has(index);
                    const existingDoc = currentFiles[item.path];
                    const hasDiff = item.action === "modify" && typeof existingDoc === "string";
                    const defaultTab: DetailTab = hasDiff ? "diff" : "preview";
                    const activeTab = detailTabs[index] ?? defaultTab;
                    const category = item.path.split("/")[0];

                    return (
                      <article
                        key={`${item.path}-${index}`}
                        className={`overflow-hidden rounded-[12px] border transition-all duration-150 ${
                          checked && canSubmit
                            ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)]/20"
                            : "border-[var(--dc-line)] bg-[var(--dc-surface)] hover:border-[var(--dc-line-strong)]"
                        }`}
                      >
                        <div className="flex items-start gap-3 p-4">
                          {canSubmit && (
                            <input
                              id={`choice-${index}`}
                              type="checkbox"
                              aria-label={item.title}
                              checked={checked}
                              onChange={() => toggleChoice(index)}
                              className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[var(--dc-accent)]"
                            />
                          )}

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <Badge tone={ACTION_TONE[item.action]}>{ACTION_SHORT_LABEL[item.action]}</Badge>
                                {canSubmit ? (
                                  <label
                                    htmlFor={`choice-${index}`}
                                    className="cursor-pointer text-[14px] font-semibold tracking-[-0.01em] text-[var(--dc-ink)]"
                                  >
                                    {item.title}
                                  </label>
                                ) : (
                                  <span className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--dc-ink)]">
                                    {item.title}
                                  </span>
                                )}
                                {report.status === "approved" && (
                                  <span
                                    className={`text-[11.5px] font-medium ${
                                      checked ? "text-[var(--dc-ok)]" : "text-[var(--dc-faint)]"
                                    }`}
                                  >
                                    {checked ? "已采纳" : "未采纳"}
                                  </span>
                                )}
                              </div>

                              <button
                                type="button"
                                aria-expanded={expanded}
                                onClick={() => toggleExpand(index)}
                                className="inline-flex items-center gap-1 rounded-[6px] px-2 py-1 text-[12px] font-medium text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] cursor-pointer"
                              >
                                <span>{expanded ? "收起" : "查看详情"}</span>
                                {expanded ? (
                                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                              </button>
                            </div>

                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--dc-muted)]">
                              <span>{friendlyCategoryLabel(category)}</span>
                              <span className="text-[var(--dc-line-strong)]">·</span>
                              <span className="font-mono text-[var(--dc-faint)]">{item.path}</span>
                            </div>

                            <p className="mt-2 max-w-[74ch] text-[13px] leading-relaxed text-[var(--dc-ink-secondary)]">
                              {renderInlineCode(item.reason)}
                            </p>

                            {expanded && (
                              <div className="dc-animate-in mt-3.5 rounded-[10px] border border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)] p-3.5">
                                <div className="mb-3 inline-flex flex-wrap items-center gap-1 rounded-[8px] border border-[var(--dc-line)] bg-[var(--dc-wash)] p-0.5">
                                  {hasDiff && (
                                    <button
                                      type="button"
                                      onClick={() => setDetailTabs((prev) => ({ ...prev, [index]: "diff" }))}
                                      className={`inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-[12px] font-medium transition-all cursor-pointer ${
                                        activeTab === "diff"
                                          ? "bg-[var(--dc-surface)] text-[var(--dc-ink)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
                                          : "text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                                      }`}
                                    >
                                      <FileDiff className="h-3.5 w-3.5" aria-hidden="true" />
                                      变更对比
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setDetailTabs((prev) => ({ ...prev, [index]: "preview" }))}
                                    className={`inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-[12px] font-medium transition-all cursor-pointer ${
                                      activeTab === "preview"
                                        ? "bg-[var(--dc-surface)] text-[var(--dc-ink)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
                                        : "text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                                    }`}
                                  >
                                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                                    {item.action === "delete" ? "待删除内容" : "正文预览"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setDetailTabs((prev) => ({ ...prev, [index]: "evidence" }))}
                                    className={`inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-[12px] font-medium transition-all cursor-pointer ${
                                      activeTab === "evidence"
                                        ? "bg-[var(--dc-surface)] text-[var(--dc-ink)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
                                        : "text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                                    }`}
                                  >
                                    <Quote className="h-3.5 w-3.5" aria-hidden="true" />
                                    依据与原话
                                  </button>
                                </div>

                                {activeTab === "diff" && hasDiff ? (
                                  <DiffView before={existingDoc} after={item.markdown} />
                                ) : activeTab === "preview" ? (
                                  <div className="rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface)] p-4">
                                    {item.action === "delete" ? (
                                      existingDoc ? (
                                        <MarkdownView text={existingDoc} />
                                      ) : (
                                        <p className="text-[13px] text-[var(--dc-muted)]">
                                          该文档已不在当前活跃知识库中。
                                        </p>
                                      )
                                    ) : (
                                      <MarkdownView text={item.markdown} />
                                    )}
                                  </div>
                                ) : (
                                  <div className="space-y-3">
                                    {item.non_code_context && (
                                      <div className="rounded-[9px] border border-[var(--dc-accent-line)]/70 bg-[var(--dc-accent-wash)]/50 p-3.5">
                                        <div className="mb-1 flex items-center gap-1.5 text-[12px] font-semibold text-[var(--dc-accent)]">
                                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                                          为什么无法从代码和本地运行获知
                                        </div>
                                        <p className="text-[13px] leading-relaxed text-[var(--dc-ink-secondary)]">
                                          {item.non_code_context}
                                        </p>
                                      </div>
                                    )}
                                    <div className="rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface)] p-3.5">
                                      <div className="mb-1.5 flex items-center justify-between text-[12px] text-[var(--dc-muted)]">
                                        <span className="font-semibold text-[var(--dc-ink)]">会话原话</span>
                                        <span className="font-mono text-[11.5px] tabular-nums">
                                          事件 #{item.evidence_seq}
                                        </span>
                                      </div>
                                      <div className="border-l-2 border-[var(--dc-accent)] pl-3">
                                        <MarkdownView text={item.quote} className="text-[13px] leading-relaxed" />
                                      </div>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </section>
              ) : (
                <div className="rounded-[10px] border border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)] px-4 py-3 text-[13px] text-[var(--dc-muted)]">
                  {RUN_STATUS_LABELS[report.status] || report.status}
                </div>
              )}
            </div>

            {/* 底部审批提交栏（仅存在待审变更条目时贴底显示） */}
            {canSubmit && items.length > 0 && (
              <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--dc-line)] bg-[var(--dc-surface)]/95 px-6 py-3 backdrop-blur-md">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span
                    data-tally
                    aria-live="polite"
                    className="text-[13px] font-medium text-[var(--dc-ink-secondary)] tabular-nums"
                  >
                    {acceptedCount > 0
                      ? `采纳 ${acceptedCount} 条 · 拒绝 ${rejectedCount} 条`
                      : `未勾选采纳项（提交将拒绝全部 ${items.length} 条）`}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 font-mono text-[11px] tabular-nums ${
                      overCapacity
                        ? "bg-[var(--dc-danger-wash)] font-semibold text-[var(--dc-danger)]"
                        : "bg-[var(--dc-wash)] text-[var(--dc-muted)]"
                    }`}
                  >
                    预计 {formatBytes(projectedBytes)} / {formatBytes(project.knowledge_limit)}
                  </span>
                  <button
                    type="button"
                    onClick={toggleAllChoices}
                    className="rounded-[6px] px-2 py-0.5 text-[12px] font-medium text-[var(--dc-accent)] transition-colors hover:bg-[var(--dc-accent-wash)] cursor-pointer"
                  >
                    {acceptedCount === items.length ? "清空" : "全选"}
                  </button>
                </div>
                <Button
                  variant={acceptedCount > 0 ? "primary" : "secondary"}
                  loading={submitting}
                  disabled={overCapacity}
                  onClick={() => void handleSubmitDecision()}
                >
                  提交审批
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
