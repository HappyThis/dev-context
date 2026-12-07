import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileCode2,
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
  CHANGE_ACTION_LABELS,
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

type DetailTab = "preview" | "diff" | "evidence";

export function ApprovalView({
  project,
  requestedRunId,
  currentFiles,
  onApproved,
  onNotify,
}: ApprovalViewProps) {
  const [report, setReport] = useState<AnalysisRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [checkedSet, setCheckedSet] = useState<Set<number>>(() => new Set());
  const [expandedSet, setExpandedSet] = useState<Set<number>>(() => new Set());
  const [detailTabs, setDetailTabs] = useState<Record<number, DetailTab>>({});
  const [submitting, setSubmitting] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRuns, setHistoryRuns] = useState<RunListItem[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  const targetRunId = requestedRunId || project.current_run;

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

  async function toggleHistory() {
    const next = !historyOpen;
    setHistoryOpen(next);
    if (next && historyRuns === null) {
      setHistoryLoading(true);
      try {
        const list = await apiFetch<RunListItem[]>(
          `/projects/${project.id}/runs`,
          "GET",
          undefined,
          "customer",
        );
        setHistoryRuns(list);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : "加载历史报告失败", "error");
      } finally {
        setHistoryLoading(false);
      }
    }
  }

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
      setHistoryRuns(null);
      onNotify("审批决定已提交并发布生效", "success");
      await onApproved();
      setReloadTick((t) => t + 1);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "提交审批失败", "error");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-3">
        <div className="h-24 animate-pulse rounded-[13px] bg-[var(--dc-wash)]" />
        <div className="h-40 animate-pulse rounded-[13px] bg-[var(--dc-wash)]" />
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="rounded-[12px] border border-[var(--dc-danger-line)] bg-[var(--dc-danger-wash)] p-5 text-[13.5px] text-[var(--dc-danger)]"
      >
        {error}
      </div>
    );
  }

  const isNoopReport = Boolean(
    report && items.length === 0 && (report.status === "approved" || report.status === "ready"),
  );
  const coveredCount = report ? Math.max(0, report.end_seq - report.start_seq) : 0;

  return (
    <div className="mx-auto max-w-[960px] space-y-4 pb-20">
      {/* 状态与摘要卡片 */}
      <section className="dc-elevated-card px-5 py-4.5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              {report ? (
                isNoopReport ? (
                  <Badge tone="neutral" dot>
                    无需入库
                  </Badge>
                ) : (
                  <Badge tone={STATUS_TONE[report.status] || "neutral"} dot>
                    {RUN_STATUS_LABELS[report.status] || report.status}
                  </Badge>
                )
              ) : (
                <Badge tone="neutral" dot>
                  暂无待审报告
                </Badge>
              )}
              {report && (
                <span className="inline-flex items-center gap-1 font-mono text-[12px] text-[var(--dc-muted)] tabular-nums">
                  <Clock className="h-3.5 w-3.5 text-[var(--dc-faint)]" aria-hidden="true" />
                  {formatDateTime(report.approved_at || report.created)}
                </span>
              )}
              {report && coveredCount > 0 && (
                <span
                  title={`轨迹序列 #${report.start_seq + 1}–#${report.end_seq}`}
                  className="rounded-full bg-[var(--dc-wash)] px-2.5 py-0.5 text-[11.5px] text-[var(--dc-muted)] tabular-nums"
                >
                  覆盖 {coveredCount} 条轨迹
                </span>
              )}
              {report?.status === "approved" && items.length > 0 && (
                <span className="rounded-full bg-[var(--dc-ok-wash)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--dc-ok)] tabular-nums">
                  已采纳 {acceptedCount} / 共 {items.length} 条
                </span>
              )}
            </div>

            {report?.report_summary ? (
              <p className="max-w-[74ch] text-[13.5px] leading-[1.7] text-[var(--dc-ink-secondary)]">
                {report.report_summary}
              </p>
            ) : report?.status === "superseded" ? (
              <p className="text-[13.5px] text-[var(--dc-muted)]">
                此报告已因知识库更新或新分析而失效，请返回「项目知识」重新发起分析。
              </p>
            ) : !report ? (
              <p className="text-[13px] text-[var(--dc-muted)]">
                暂无待审批变更。有新轨迹时点击右上角「立即分析」，或开启「临时授权整理」让本机 Agent 整理已有文档。
              </p>
            ) : null}

            {/* 0 条新知识结论：直接收敛在一张卡片底部，不再拆成空虚线框 + 悬浮审批条 */}
            {isNoopReport && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--dc-line-subtle)] pt-3 text-[12.5px] text-[var(--dc-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5 text-[var(--dc-ok)]" aria-hidden="true" />
                  <span>
                    {canSubmit
                      ? "本次分析未发现需入库的仓库外知识，确认后将推进分析进度。"
                      : "本次分析未发现需入库的仓库外知识，分析进度已自动更新。"}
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
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {items.length > 0 && report?.status !== "superseded" && (
              <Button size="sm" variant="secondary" onClick={toggleExpandAll}>
                {expandedSet.size === items.length ? "收起全部" : "展开全部"}
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              icon={<History className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => void toggleHistory()}
            >
              历史记录
            </Button>
          </div>
        </div>

        {historyOpen && (
          <div className="dc-animate-in mt-3.5 border-t border-[var(--dc-line-subtle)] pt-3.5">
            <div className="mb-2 text-[11.5px] font-semibold tracking-wide text-[var(--dc-faint)]">
              最近分析记录
            </div>
            {historyLoading ? (
              <div className="h-14 animate-pulse rounded-[9px] bg-[var(--dc-wash)]" />
            ) : historyRuns && historyRuns.length ? (
              <div className="max-h-[220px] divide-y divide-[var(--dc-line-subtle)] overflow-y-auto rounded-[10px] border border-[var(--dc-line)] bg-[var(--dc-surface)]">
                {historyRuns.map((run) => {
                  const isCurrent = report?.id === run.id;
                  const isNoopHistory = run.status === "approved" && run.items === 0;
                  return (
                    <a
                      key={run.id}
                      href={`#project/${project.id}/report/${run.id}`}
                      className={`flex flex-col gap-1.5 px-3.5 py-2.5 text-[12.5px] no-underline transition-colors sm:flex-row sm:items-center sm:justify-between sm:gap-3 ${
                        isCurrent
                          ? "bg-[var(--dc-accent-wash)]/70 text-[var(--dc-accent)]"
                          : "text-[var(--dc-ink)] hover:bg-[var(--dc-surface-subtle)]"
                      }`}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <Badge tone={isNoopHistory ? "neutral" : STATUS_TONE[run.status] || "neutral"}>
                          {isNoopHistory ? "无需入库" : RUN_STATUS_LABELS[run.status]}
                        </Badge>
                        <span className="truncate font-medium">
                          {run.report_summary || "增量轨迹分析"}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-3 font-mono text-[11.5px] text-[var(--dc-muted)] tabular-nums">
                        <span>{run.items > 0 ? `${run.items} 条建议` : "无变更"}</span>
                        <span>{formatDateTime(run.created)}</span>
                      </div>
                    </a>
                  );
                })}
              </div>
            ) : (
              <p className="text-[12.5px] text-[var(--dc-muted)]">暂无历史分析记录。</p>
            )}
          </div>
        )}
      </section>

      {/* 纯粹 Yes/No 审批变更卡片 */}
      {report?.status === "superseded" ? (
        <section
          role="status"
          className="rounded-[13px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-5 py-10 text-center"
        >
          <h2 className="text-[15px] font-semibold text-[var(--dc-ink)]">此报告已失效</h2>
          <p className="mt-1 text-[13px] text-[var(--dc-muted)]">
            知识库已更新，请重新点击「立即分析」或打开右上角「历史记录」。
          </p>
        </section>
      ) : (
        <section aria-label="知识变更" className="space-y-3">
          {items.length ? (
            <div className="space-y-3">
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
                    className={`overflow-hidden rounded-[13px] border transition-all duration-150 ${
                      checked && canSubmit
                        ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)]/25 shadow-[0_2px_10px_-4px_rgba(67,83,255,0.16)]"
                        : "border-[var(--dc-line)] bg-[var(--dc-surface)] hover:border-[var(--dc-line-strong)]"
                    }`}
                  >
                    <div className="flex items-start gap-3.5 p-4 sm:px-5">
                      <input
                        id={`choice-${index}`}
                        type="checkbox"
                        aria-label={item.title}
                        checked={checked}
                        disabled={!canSubmit}
                        onChange={() => toggleChoice(index)}
                        className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[var(--dc-accent)] disabled:cursor-not-allowed"
                      />

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label
                            htmlFor={`choice-${index}`}
                            className={`flex min-w-0 flex-wrap items-center gap-2 ${canSubmit ? "cursor-pointer" : ""}`}
                          >
                            <Badge tone={ACTION_TONE[item.action]}>{CHANGE_ACTION_LABELS[item.action]}</Badge>
                            {canSubmit && (
                              <Badge tone={checked ? "success" : "neutral"}>
                                {checked ? "采纳" : "不采纳"}
                              </Badge>
                            )}
                            {report?.status === "approved" && (
                              <Badge tone={checked ? "success" : "neutral"}>
                                {checked ? "已采纳" : "未采纳"}
                              </Badge>
                            )}
                            <span className="text-[14.5px] font-semibold tracking-[-0.01em] text-[var(--dc-ink)]">
                              {item.title}
                            </span>
                          </label>

                          <button
                            type="button"
                            aria-expanded={expanded}
                            onClick={() => toggleExpand(index)}
                            className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--dc-line)] bg-[var(--dc-surface)] px-2.5 py-1 text-[12px] font-medium text-[var(--dc-muted)] transition-colors hover:border-[var(--dc-line-strong)] hover:bg-[var(--dc-surface-subtle)] hover:text-[var(--dc-ink)] cursor-pointer"
                          >
                            <span>{expanded ? "收起详情" : "核对正文与证据"}</span>
                            {expanded ? (
                              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                        </div>

                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <span className="rounded-[6px] bg-[var(--dc-accent-wash)] px-2 py-0.5 text-[11px] font-medium text-[var(--dc-accent)]">
                            {friendlyCategoryLabel(category)}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--dc-wash)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--dc-muted)]">
                            <FileCode2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                            {item.path}
                          </span>
                          <span className="font-mono text-[11px] text-[var(--dc-faint)] tabular-nums">
                            证据 #{item.evidence_seq}
                          </span>
                        </div>

                        <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--dc-ink-secondary)]">
                          {item.reason}
                        </p>

                        {expanded && (
                          <div className="dc-animate-in mt-4 rounded-[11px] border border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)] p-3.5 sm:p-4">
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
                                {item.action === "delete" ? "原文档内容" : "正文预览"}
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
                              <div className="rounded-[10px] border border-[var(--dc-line)] bg-[var(--dc-surface)] px-5 py-4">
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
                                  <div className="rounded-[10px] border border-[var(--dc-accent-line)]/70 bg-[var(--dc-accent-wash)]/50 p-4">
                                    <div className="mb-1 flex items-center gap-1.5 text-[12px] font-semibold text-[var(--dc-accent)]">
                                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                                      为什么无法从代码和本地运行获知
                                    </div>
                                    <p className="text-[13px] leading-relaxed text-[var(--dc-ink-secondary)]">
                                      {item.non_code_context}
                                    </p>
                                  </div>
                                )}
                                <div className="rounded-[10px] border border-[var(--dc-line)] bg-[var(--dc-surface)] p-4">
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
            </div>
          ) : report && !isNoopReport ? (
            <div className="rounded-[13px] border border-dashed border-[var(--dc-line-strong)] bg-[var(--dc-surface-subtle)] px-6 py-10 text-center text-[13.5px] text-[var(--dc-muted)]">
              {RUN_STATUS_LABELS[report.status] || report.status}
            </div>
          ) : null}

          {/* 悬浮毛玻璃审批条（仅当存在待审变更条目时显示） */}
          {canSubmit && items.length > 0 && (
            <div className="dc-dock-in sticky bottom-4 z-20 mx-auto mt-5 flex max-w-[780px] flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[var(--dc-line-strong)]/80 bg-[var(--dc-surface)]/92 px-4 py-3 shadow-[0_14px_38px_-12px_rgba(15,23,42,0.22)] backdrop-blur-md">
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
        </section>
      )}
    </div>
  );
}
