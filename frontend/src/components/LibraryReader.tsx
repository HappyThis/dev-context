import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, FolderTree, History, RotateCcw } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { formatBytes, formatDateTime } from "@/lib/format";
import type { KnowledgeRevision } from "@/lib/types";
import { Badge } from "./Badge";
import { FileTree, friendlyCategoryLabel, friendlyDocTitle } from "./FileTree";
import { MarkdownView } from "./MarkdownView";

interface LibraryReaderProps {
  paths: string[];
  activePath: string;
  files: Record<string, string>;
  baseHash: string;
  articleId: string;
  emptyText?: string;
  bytes?: number;
  limit?: number;
  projectId?: string;
}

export function LibraryReader({
  paths,
  activePath,
  files,
  baseHash,
  articleId,
  emptyText = "暂无知识正文。",
  bytes,
  limit,
  projectId,
}: LibraryReaderProps) {
  const [mobileTreeOpen, setMobileTreeOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [revisions, setRevisions] = useState<KnowledgeRevision[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [previewRevision, setPreviewRevision] = useState<{ revision: string; text: string } | null>(null);

  useEffect(() => {
    setHistoryOpen(false);
    setRevisions(null);
    setPreviewRevision(null);
  }, [activePath, projectId]);

  const currentBody = Object.hasOwn(files, activePath) ? files[activePath] || emptyText : emptyText;
  const displayedBody = previewRevision ? previewRevision.text : currentBody;

  const docCount = paths.filter((p) => p !== "index.md" && !p.endsWith("/index.md")).length;
  const parentDirs = activePath.includes("/") ? activePath.split("/").slice(0, -1) : [];
  const leafTitle = friendlyDocTitle(activePath, files);

  const hasCapacity = typeof bytes === "number" && typeof limit === "number" && limit > 0;
  const ratio = hasCapacity ? Math.min(100, Math.round((bytes! / limit!) * 100)) : 0;
  const barTone =
    ratio >= 95 ? "bg-rose-500" : ratio >= 80 ? "bg-amber-500" : "bg-[var(--dc-accent)]";

  async function toggleHistory() {
    if (!projectId) return;
    const next = !historyOpen;
    setHistoryOpen(next);
    if (next && revisions === null) {
      setHistoryLoading(true);
      try {
        const res = await apiFetch<{ revisions: KnowledgeRevision[] }>(
          `/projects/${projectId}/knowledge/history?path=${encodeURIComponent(activePath)}`,
          "GET",
          undefined,
          "customer",
        );
        setRevisions(res.revisions);
      } catch {
        setRevisions([]);
      } finally {
        setHistoryLoading(false);
      }
    }
  }

  async function selectRevision(rev: string) {
    if (!projectId) return;
    try {
      const res = await apiFetch<{ revision: string; text: string }>(
        `/projects/${projectId}/knowledge/history?path=${encodeURIComponent(activePath)}&revision=${encodeURIComponent(rev)}`,
        "GET",
        undefined,
        "customer",
      );
      setPreviewRevision(res);
    } catch {
      // ignore unavailable revision
    }
  }

  return (
    <section className="grid h-full min-h-[560px] grid-cols-1 overflow-hidden rounded-[14px] border border-[var(--dc-line)] bg-[var(--dc-surface)] shadow-[0_1px_4px_rgba(15,23,42,0.03)] md:grid-cols-[248px_minmax(0,1fr)]">
      {/* 左侧固定四分类目录 + 64KB 容量水位 */}
      <div className="flex flex-col border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)]/75 md:border-b-0 md:border-r">
        <div className="flex items-center justify-between px-3.5 py-3">
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold tracking-wide text-[var(--dc-muted)]">
            <FolderTree className="h-3.5 w-3.5 text-[var(--dc-faint)]" aria-hidden="true" />
            <span>知识目录</span>
            <span className="ml-0.5 rounded-full bg-[var(--dc-wash)] px-1.5 py-0.2 font-mono text-[10.5px] font-normal tabular-nums text-[var(--dc-muted)]">
              {docCount}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setMobileTreeOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-[12px] text-[var(--dc-muted)] hover:bg-[var(--dc-wash)] md:hidden cursor-pointer"
          >
            <span>{mobileTreeOpen ? "收起" : "展开"}</span>
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform ${mobileTreeOpen ? "rotate-180" : ""}`}
              aria-hidden="true"
            />
          </button>
        </div>

        <nav
          aria-label="文件目录"
          className={`flex-1 px-2.5 pb-3 ${
            mobileTreeOpen
              ? "block max-h-[260px] overflow-y-auto"
              : "hidden md:block md:max-h-[600px] md:overflow-y-auto"
          }`}
        >
          <FileTree paths={paths} files={files} selected={activePath} baseHash={baseHash} />
        </nav>

        {hasCapacity && (
          <div className="border-t border-[var(--dc-line-subtle)] px-3.5 py-3">
            <div className="flex items-center justify-between text-[11.5px]">
              <span className="font-medium text-[var(--dc-muted)]">知识库容量</span>
              <span className="font-mono text-[11px] tabular-nums text-[var(--dc-ink-secondary)]">
                {formatBytes(bytes!)} / {formatBytes(limit!)}
              </span>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--dc-wash)]">
              <div
                className={`h-full rounded-full transition-all duration-300 ${barTone}`}
                style={{ width: `${ratio}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* 右侧沉浸式只读阅读区 */}
      <div className="flex min-w-0 flex-col bg-[var(--dc-surface)]">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-line-subtle)] px-5 py-3">
          <div className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-[var(--dc-muted)]" title={activePath}>
            {parentDirs.map((seg, idx) => (
              <span key={idx} className="inline-flex min-w-0 items-center gap-1.5">
                {idx > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-[var(--dc-faint)]" aria-hidden="true" />}
                <span className="truncate">{friendlyCategoryLabel(seg)}</span>
              </span>
            ))}
            {parentDirs.length > 0 && !activePath.endsWith("/index.md") && (
              <ChevronRight className="h-3 w-3 shrink-0 text-[var(--dc-faint)]" aria-hidden="true" />
            )}
            {(!activePath.endsWith("/index.md") || parentDirs.length === 0) && (
              <span className="truncate font-semibold text-[var(--dc-ink)]">{leafTitle}</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {previewRevision ? (
              <button
                type="button"
                onClick={() => setPreviewRevision(null)}
                className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--dc-warning-line)] bg-[var(--dc-warning-wash)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-warning)] cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                <span>返回最新版本</span>
              </button>
            ) : (
              <Badge tone="success" dot>
                只读预览
              </Badge>
            )}
            {projectId && Object.hasOwn(files, activePath) && (
              <button
                type="button"
                onClick={() => void toggleHistory()}
                className={`inline-flex items-center gap-1 rounded-[7px] border px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer ${
                  historyOpen
                    ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]"
                    : "border-[var(--dc-line)] bg-[var(--dc-surface)] text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                }`}
              >
                <History className="h-3 w-3" aria-hidden="true" />
                <span>历史版本</span>
              </button>
            )}
          </div>
        </header>

        {historyOpen && (
          <div className="dc-animate-in border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)] px-5 py-3">
            {historyLoading ? (
              <div className="h-10 animate-pulse rounded-[8px] bg-[var(--dc-wash)]" />
            ) : revisions && revisions.length ? (
              <div className="flex flex-wrap gap-1.5">
                {revisions.map((item, idx) => {
                  const selected =
                    (previewRevision && previewRevision.revision === item.revision) ||
                    (!previewRevision && idx === 0);
                  return (
                    <button
                      key={item.revision}
                      type="button"
                      onClick={() =>
                        idx === 0 ? setPreviewRevision(null) : void selectRevision(item.revision)
                      }
                      className={`inline-flex items-center gap-2 rounded-[8px] border px-2.5 py-1.5 text-[11.5px] transition-colors cursor-pointer ${
                        selected
                          ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] font-semibold text-[var(--dc-accent)]"
                          : "border-[var(--dc-line)] bg-[var(--dc-surface)] text-[var(--dc-ink-secondary)] hover:border-[var(--dc-line-strong)]"
                      }`}
                    >
                      <span className="font-mono">{item.revision.slice(0, 7)}</span>
                      <span className="text-[var(--dc-muted)]">{formatDateTime(item.timestamp)}</span>
                      {idx === 0 && <span className="text-[10.5px] text-emerald-600">当前</span>}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-[12px] text-[var(--dc-muted)]">暂无历史版本记录。</p>
            )}
          </div>
        )}

        <article id={articleId} className="min-w-0 flex-1 px-6 py-7 md:px-11 md:py-9">
          <div className="mx-auto max-w-[74ch]">
            <MarkdownView text={displayedBody} documents={files} baseHash={baseHash} currentPath={activePath} />
          </div>
        </article>
      </div>
    </section>
  );
}
