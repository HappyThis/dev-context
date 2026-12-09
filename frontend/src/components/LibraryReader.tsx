import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderTree,
  History,
  Lock,
  RotateCcw,
  Search,
  Sparkles,
  Unlock,
} from "lucide-react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { apiFetch } from "@/lib/api";
import {
  CATEGORY_HINTS,
  CATEGORY_LABELS,
  formatDateTime,
  KNOWLEDGE_CATEGORIES,
  parseFrontmatterClient,
} from "@/lib/format";
import type {
  ActiveDocItem,
  ArchiveDocItem,
  KnowledgeCategory,
  KnowledgeRevision,
} from "@/lib/types";
import { CATEGORY_ICONS, FileTree, friendlyCategoryLabel } from "./FileTree";
import { MarkdownView } from "./MarkdownView";

interface LibraryReaderProps {
  paths: string[];
  activePath: string;
  files: Record<string, string>;
  activeDocs?: ActiveDocItem[];
  archiveDocs?: ArchiveDocItem[];
  pinnedPaths?: string[];
  isGlobal?: boolean;
  canApprove?: boolean;
  writeLockedReason?: string | null;
  baseHash: string;
  articleId: string;
  emptyText?: string;
  projectId?: string;
  headerActions?: ReactNode;
  onMutated?: () => Promise<void>;
  onNotify?: (message: string, tone?: "info" | "success" | "error") => void;
}

export function LibraryReader({
  paths,
  activePath,
  files,
  activeDocs,
  archiveDocs = [],
  pinnedPaths = [],
  isGlobal = false,
  canApprove = false,
  writeLockedReason = null,
  baseHash,
  articleId,
  emptyText = "暂无知识正文。",
  projectId,
  headerActions,
  onMutated,
  onNotify,
}: LibraryReaderProps) {
  const isViewingArchivePath = !isGlobal && activePath.startsWith("archive/");
  const [zone, setZone] = useState<"active" | "archive">(isViewingArchivePath ? "archive" : "active");
  const [mobileTreeOpen, setMobileTreeOpen] = useState(false);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [revisions, setRevisions] = useState<KnowledgeRevision[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [previewRevision, setPreviewRevision] = useState<{ revision: string; text: string } | null>(null);

  const [pinBusy, setPinBusy] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);

  // Archive search state
  const [archiveQuery, setArchiveQuery] = useState("");
  const [archiveCategory, setArchiveCategory] = useState<KnowledgeCategory | "">("");
  const [archiveResults, setArchiveResults] = useState<ArchiveDocItem[]>(archiveDocs);
  const [archiveSearching, setArchiveSearching] = useState(false);

  useEffect(() => {
    setZone(isViewingArchivePath ? "archive" : "active");
  }, [isViewingArchivePath]);

  useEffect(() => {
    setArchiveResults(archiveDocs);
  }, [archiveDocs]);

  useEffect(() => {
    setHistoryOpen(false);
    setRevisions(null);
    setPreviewRevision(null);
  }, [activePath, projectId]);

  // Debounced archive search
  useEffect(() => {
    if (isGlobal || zone !== "archive" || !projectId) return;
    if (!archiveQuery.trim() && !archiveCategory) {
      setArchiveResults(archiveDocs);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setArchiveSearching(true);
      try {
        const params = new URLSearchParams();
        if (archiveQuery.trim()) params.set("q", archiveQuery.trim());
        if (archiveCategory) params.set("category", archiveCategory);
        const res = await apiFetch<{ results: ArchiveDocItem[] }>(
          `/projects/${projectId}/archive/search?${params.toString()}`,
          "GET",
          undefined,
          "customer",
        );
        if (!cancelled) setArchiveResults(res.results);
      } catch {
        // fallback to local list
      } finally {
        if (!cancelled) setArchiveSearching(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [archiveQuery, archiveCategory, zone, isGlobal, projectId, archiveDocs]);

  const pinnedSet = useMemo(() => new Set(pinnedPaths), [pinnedPaths]);

  const resolvedActiveDocs: ActiveDocItem[] = useMemo(() => {
    if (activeDocs && activeDocs.length > 0) return activeDocs;
    return paths
      .filter((p) => !p.startsWith("archive/") && p !== "index.md" && !p.endsWith("/index.md"))
      .map((path) => {
        const parsed = parseFrontmatterClient(files[path] || "", path);
        const category = path.includes("/") ? path.split("/")[0] : "";
        return {
          path,
          name: parsed.name,
          description: parsed.description,
          title: parsed.title,
          category,
          bytes: (files[path] || "").length,
          pinned: pinnedSet.has(path),
        };
      });
  }, [activeDocs, paths, files, pinnedSet]);

  const activePathList = useMemo(() => resolvedActiveDocs.map((d) => d.path), [resolvedActiveDocs]);
  const hasSelectedDoc = Boolean(activePath && Object.hasOwn(files, activePath));
  const rawDocText = previewRevision ? previewRevision.text : hasSelectedDoc ? files[activePath] || emptyText : "";
  const parsedDoc = useMemo(
    () => (hasSelectedDoc || previewRevision ? parseFrontmatterClient(rawDocText, activePath) : null),
    [rawDocText, activePath, hasSelectedDoc, previewRevision],
  );

  const currentArchiveInfo = useMemo(
    () => archiveDocs.find((item) => item.path === activePath) ?? null,
    [archiveDocs, activePath],
  );
  const isCurrentPinned = !isGlobal && !isViewingArchivePath && pinnedSet.has(activePath);

  async function toggleHistory() {
    if (!projectId || !hasSelectedDoc) return;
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

  async function handleTogglePin() {
    if (!projectId || !canApprove || isGlobal || !hasSelectedDoc || pinBusy) return;
    setPinBusy(true);
    try {
      await apiFetch(
        `/projects/${projectId}/pins`,
        "PUT",
        { path: activePath, pinned: !isCurrentPinned },
        "customer",
      );
      onNotify?.(!isCurrentPinned ? "已设为锁定常驻，应用 Agent 不会自动归档该文档" : "已取消锁定常驻", "success");
      await onMutated?.();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "更新锁定状态失败", "error");
    } finally {
      setPinBusy(false);
    }
  }

  async function handleArchiveDoc() {
    if (!projectId || !canApprove || isGlobal || !hasSelectedDoc || archiveBusy) return;
    setArchiveBusy(true);
    try {
      await apiFetch(
        `/projects/${projectId}/archive`,
        "POST",
        { path: activePath, reason: "人工归档" },
        "customer",
      );
      onNotify?.("已移入归档知识区（随时可检索与恢复）", "success");
      location.hash = baseHash;
      await onMutated?.();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "归档失败", "error");
    } finally {
      setArchiveBusy(false);
    }
  }

  async function handleRestoreDoc(targetArchivePath: string) {
    if (!projectId || !canApprove || isGlobal || archiveBusy) return;
    setArchiveBusy(true);
    try {
      const res = await apiFetch<{ path: string }>(
        `/projects/${projectId}/restore`,
        "POST",
        { path: targetArchivePath },
        "customer",
      );
      onNotify?.("已恢复至常用知识区", "success");
      location.hash = `${baseHash}/${encodeURIComponent(res.path)}`;
      await onMutated?.();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : "恢复归档失败", "error");
    } finally {
      setArchiveBusy(false);
    }
  }

  const parentDirs = hasSelectedDoc
    ? (isViewingArchivePath ? activePath.replace(/^archive\//, "") : activePath)
        .split("/")
        .slice(0, -1)
    : [];

  return (
    <section className="grid h-full min-h-[560px] grid-cols-1 overflow-hidden rounded-[14px] border border-[var(--dc-line)] bg-[var(--dc-surface)] shadow-[0_1px_4px_rgba(15,23,42,0.03)] md:grid-cols-[260px_minmax(0,1fr)]">
      {/* 左侧栏：常用/归档区切换 + 目录树（彻底隐藏 64KB 进度条） */}
      <div className="flex flex-col border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)]/75 md:border-b-0 md:border-r">
        {!isGlobal ? (
          <div className="border-b border-[var(--dc-line-subtle)] p-2.5">
            <div className="grid grid-cols-2 gap-1 rounded-[9px] bg-[var(--dc-wash)] p-1">
              <button
                type="button"
                onClick={() => {
                  setZone("active");
                  if (isViewingArchivePath) location.hash = baseHash;
                }}
                className={`flex items-center justify-center gap-1.5 rounded-[7px] py-1.5 text-[12px] font-medium transition-colors cursor-pointer ${
                  zone === "active"
                    ? "bg-[var(--dc-surface)] font-semibold text-[var(--dc-ink)] shadow-[0_1px_2px_rgba(15,23,42,0.06)]"
                    : "text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                }`}
              >
                <span>常用知识</span>
                <span className="font-mono text-[10.5px] tabular-nums text-[var(--dc-faint)]">
                  {resolvedActiveDocs.length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setZone("archive");
                  if (!isViewingArchivePath && hasSelectedDoc) location.hash = baseHash;
                }}
                className={`flex items-center justify-center gap-1.5 rounded-[7px] py-1.5 text-[12px] font-medium transition-colors cursor-pointer ${
                  zone === "archive"
                    ? "bg-[var(--dc-surface)] font-semibold text-[var(--dc-ink)] shadow-[0_1px_2px_rgba(15,23,42,0.06)]"
                    : "text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                }`}
              >
                <span>归档知识</span>
                <span className="font-mono text-[10.5px] tabular-nums text-[var(--dc-faint)]">
                  {archiveDocs.length}
                </span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between px-3.5 py-3">
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold tracking-wide text-[var(--dc-muted)]">
              <FolderTree className="h-3.5 w-3.5 text-[var(--dc-faint)]" aria-hidden="true" />
              <span>共享文档</span>
              <span className="ml-0.5 rounded-full bg-[var(--dc-wash)] px-1.5 py-0.2 font-mono text-[10.5px] font-normal tabular-nums text-[var(--dc-muted)]">
                {resolvedActiveDocs.length}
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
        )}

        {zone === "active" || isGlobal ? (
          <nav
            aria-label="知识目录"
            className={`flex-1 px-2.5 py-2.5 ${
              mobileTreeOpen
                ? "block max-h-[260px] overflow-y-auto"
                : "hidden md:block md:max-h-[620px] md:overflow-y-auto"
            }`}
          >
            {hasSelectedDoc && (
              <a
                href={baseHash}
                className="mb-2 flex items-center gap-1.5 rounded-[7px] px-2 py-1.5 text-[12px] font-medium text-[var(--dc-muted)] no-underline transition-colors hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)]"
              >
                <Sparkles className="h-3.5 w-3.5 text-[var(--dc-faint)]" aria-hidden="true" />
                <span>全部知识卡片</span>
              </a>
            )}
            <FileTree
              paths={activePathList}
              files={files}
              selected={hasSelectedDoc ? activePath : ""}
              baseHash={baseHash}
              pinnedPaths={pinnedSet}
              isGlobal={isGlobal}
            />
          </nav>
        ) : (
          <div className="flex flex-1 flex-col overflow-hidden px-2.5 py-2.5">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--dc-faint)]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={archiveQuery}
                onChange={(e) => setArchiveQuery(e.target.value)}
                placeholder="检索归档知识…"
                className="h-8 w-full rounded-[8px] border border-[var(--dc-line)] bg-[var(--dc-surface)] pl-8 pr-2.5 text-[12px] text-[var(--dc-ink)] placeholder:text-[var(--dc-faint)] focus:border-[var(--dc-accent)]"
              />
            </div>

            <div className="mt-2 flex flex-wrap gap-1">
              <button
                type="button"
                onClick={() => setArchiveCategory("")}
                className={`rounded-[6px] px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                  archiveCategory === ""
                    ? "bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]"
                    : "text-[var(--dc-muted)] hover:bg-[var(--dc-wash)]"
                }`}
              >
                全部
              </button>
              {KNOWLEDGE_CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setArchiveCategory(cat)}
                  className={`rounded-[6px] px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                    archiveCategory === cat
                      ? "bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]"
                      : "text-[var(--dc-muted)] hover:bg-[var(--dc-wash)]"
                  }`}
                >
                  {CATEGORY_LABELS[cat]}
                </button>
              ))}
            </div>

            <div className="mt-2.5 flex-1 space-y-1 overflow-y-auto">
              {archiveSearching ? (
                <div className="space-y-1.5">
                  <div className="h-12 animate-pulse rounded-[8px] bg-[var(--dc-wash)]" />
                  <div className="h-12 animate-pulse rounded-[8px] bg-[var(--dc-wash)]" />
                </div>
              ) : archiveResults.length > 0 ? (
                archiveResults.map((item) => {
                  const active = activePath === item.path;
                  return (
                    <a
                      key={item.path}
                      href={`${baseHash}/${encodeURIComponent(item.path)}`}
                      className={`block rounded-[8px] px-2.5 py-2 no-underline transition-colors ${
                        active
                          ? "bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]"
                          : "hover:bg-[var(--dc-wash)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12.5px] font-semibold text-[var(--dc-ink)]">
                          {item.title}
                        </span>
                      </div>
                      {item.description && (
                        <p className="mt-0.5 line-clamp-2 text-[11.5px] text-[var(--dc-muted)]">
                          {item.description}
                        </p>
                      )}
                      {item.reason && (
                        <div className="mt-1 truncate text-[10.5px] text-[var(--dc-faint)]">
                          归档原因：{item.reason}
                        </div>
                      )}
                    </a>
                  );
                })
              ) : (
                <div className="px-2 py-8 text-center text-[12px] text-[var(--dc-faint)]">
                  {archiveQuery || archiveCategory ? "未检索到匹配的归档文档" : "暂无归档文档"}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 右侧阅读区 */}
      <div className="flex min-w-0 flex-col bg-[var(--dc-surface)]">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-line-subtle)] px-5 py-3">
          <div className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-[var(--dc-muted)]" title={activePath || undefined}>
            {hasSelectedDoc && parsedDoc ? (
              <>
                {isViewingArchivePath && (
                  <>
                    <Badge tone="neutral">归档</Badge>
                    <ChevronRight className="h-3 w-3 shrink-0 text-[var(--dc-faint)]" aria-hidden="true" />
                  </>
                )}
                {parentDirs.map((seg, idx) => (
                  <span key={idx} className="inline-flex min-w-0 items-center gap-1.5">
                    {idx > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-[var(--dc-faint)]" aria-hidden="true" />}
                    <span className="truncate">{isGlobal ? seg : friendlyCategoryLabel(seg)}</span>
                  </span>
                ))}
                {parentDirs.length > 0 && (
                  <ChevronRight className="h-3 w-3 shrink-0 text-[var(--dc-faint)]" aria-hidden="true" />
                )}
                <span className="truncate font-semibold text-[var(--dc-ink)]">{parsedDoc.title}</span>
              </>
            ) : (
              <span className="font-semibold text-[var(--dc-ink)]">
                {isGlobal ? "全组织共享知识" : zone === "archive" ? "归档知识" : "常用知识"}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {previewRevision && (
              <button
                type="button"
                onClick={() => setPreviewRevision(null)}
                className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--dc-warning-line)] bg-[var(--dc-warning-wash)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-warning)] cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                <span>返回最新版本</span>
              </button>
            )}

            {/* 单篇常用文档操作：锁定常驻 & 手动归档 */}
            {!isGlobal && hasSelectedDoc && !isViewingArchivePath && canApprove && (
              <>
                <button
                  type="button"
                  disabled={pinBusy}
                  onClick={() => void handleTogglePin()}
                  title={isCurrentPinned ? "已锁定常驻：点击取消锁定" : "锁定常驻：禁止应用 Agent 自动移入归档区"}
                  className={`inline-flex items-center gap-1 rounded-[7px] border px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                    isCurrentPinned
                      ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]"
                      : "border-[var(--dc-line)] bg-[var(--dc-surface)] text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                  }`}
                >
                  {isCurrentPinned ? (
                    <Lock className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <Unlock className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span>{isCurrentPinned ? "已锁定常驻" : "锁定常驻"}</span>
                </button>
                <button
                  type="button"
                  disabled={archiveBusy || Boolean(writeLockedReason)}
                  title={writeLockedReason || "移入归档知识区（随时可检索与恢复）"}
                  onClick={() => void handleArchiveDoc()}
                  className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--dc-line)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-muted)] transition-colors hover:text-[var(--dc-ink)] disabled:opacity-50 cursor-pointer"
                >
                  <Archive className="h-3 w-3" aria-hidden="true" />
                  <span>归档</span>
                </button>
              </>
            )}

            {/* 单篇归档文档操作：恢复至常用 */}
            {!isGlobal && hasSelectedDoc && isViewingArchivePath && canApprove && (
              <Button
                size="sm"
                variant="primary"
                loading={archiveBusy}
                disabled={Boolean(writeLockedReason)}
                title={writeLockedReason || "恢复到常用知识区"}
                icon={<ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => void handleRestoreDoc(activePath)}
              >
                恢复至常用
              </Button>
            )}

            {headerActions}

            {projectId && hasSelectedDoc && (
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

        <article id={articleId} className="min-w-0 flex-1 px-6 py-7 md:px-10 md:py-8">
          {hasSelectedDoc && parsedDoc ? (
            <div className="mx-auto max-w-[780px] space-y-6">
              {/* Frontmatter 优雅顶部信息块（正文隐藏原始 --- YAML） */}
              <div className="rounded-[12px] border border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)]/75 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-[6px] border border-[var(--dc-line)] bg-[var(--dc-surface)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--dc-ink-secondary)]">
                    {parsedDoc.name}
                  </span>
                  {isCurrentPinned && (
                    <Badge tone="accent" dot>
                      锁定常驻
                    </Badge>
                  )}
                  {isViewingArchivePath && (
                    <Badge tone="neutral">
                      已归档{currentArchiveInfo?.archived_at ? ` · ${formatDateTime(currentArchiveInfo.archived_at)}` : ""}
                    </Badge>
                  )}
                  <span className="ml-auto font-mono text-[11px] text-[var(--dc-faint)]">{activePath}</span>
                </div>
                {parsedDoc.description && (
                  <p className="mt-2.5 text-[13px] leading-relaxed text-[var(--dc-ink-secondary)]">
                    {parsedDoc.description}
                  </p>
                )}
                {isViewingArchivePath && currentArchiveInfo?.reason && (
                  <p className="mt-2 border-t border-[var(--dc-line-subtle)] pt-2 text-[12px] text-[var(--dc-muted)]">
                    归档原因：{currentArchiveInfo.reason}
                  </p>
                )}
              </div>

              <MarkdownView text={parsedDoc.body || emptyText} />
            </div>
          ) : zone === "archive" && !isGlobal ? (
            <div className="mx-auto max-w-[820px] space-y-5">
              <div>
                <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-[var(--dc-ink)]">
                  归档知识区
                </h2>
                <p className="mt-1 text-[13px] text-[var(--dc-muted)]">
                  存放依然正确但当前低频的知识文档，不占用开局上下文，支持 Codex 按需检索与一键恢复至常用区。
                </p>
              </div>
              {archiveResults.length > 0 ? (
                <div className="space-y-2.5">
                  {archiveResults.map((item) => (
                    <div
                      key={item.path}
                      className="flex flex-wrap items-start justify-between gap-3 rounded-[12px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)]/55 p-4"
                    >
                      <a
                        href={`${baseHash}/${encodeURIComponent(item.path)}`}
                        className="min-w-0 flex-1 no-underline"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-semibold text-[var(--dc-ink)] hover:text-[var(--dc-accent)]">
                            {item.title}
                          </span>
                          <Badge tone="neutral">{friendlyCategoryLabel(item.category)}</Badge>
                          <span className="font-mono text-[11px] text-[var(--dc-faint)]">{item.name}</span>
                        </div>
                        {item.description && (
                          <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--dc-ink-secondary)]">
                            {item.description}
                          </p>
                        )}
                        <div className="mt-2 flex flex-wrap items-center gap-3 text-[11.5px] text-[var(--dc-muted)]">
                          {item.reason && <span>归档原因：{item.reason}</span>}
                          {item.archived_at && <span>归档于 {formatDateTime(item.archived_at)}</span>}
                        </div>
                      </a>
                      {canApprove && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={archiveBusy || Boolean(writeLockedReason)}
                          title={writeLockedReason || "恢复至常用知识区"}
                          icon={<ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => void handleRestoreDoc(item.path)}
                        >
                          恢复至常用
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-[12px] border border-dashed border-[var(--dc-line-strong)] bg-[var(--dc-surface-subtle)]/50 px-6 py-12 text-center text-[13px] text-[var(--dc-muted)]">
                  暂无归档文档。
                </div>
              )}
            </div>
          ) : isGlobal ? (
            <div className="mx-auto max-w-[820px] space-y-5">
              <div>
                <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-[var(--dc-ink)]">
                  全组织共享知识
                </h2>
                <p className="mt-1 text-[13px] text-[var(--dc-muted)]">
                  由团队人工通过「临时授权整理」维护，全组织会话开局自动同步描述清单。
                </p>
              </div>
              {resolvedActiveDocs.length > 0 ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {resolvedActiveDocs.map((doc) => (
                    <a
                      key={doc.path}
                      href={`${baseHash}/${encodeURIComponent(doc.path)}`}
                      className="group flex flex-col justify-between rounded-[12px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)]/55 p-4 no-underline transition-all hover:border-[var(--dc-accent-line)] hover:bg-[var(--dc-surface)]"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[13.5px] font-semibold text-[var(--dc-ink)] group-hover:text-[var(--dc-accent)]">
                            {doc.title}
                          </span>
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--dc-faint)] group-hover:text-[var(--dc-accent)]" />
                        </div>
                        {doc.description && (
                          <p className="mt-1.5 line-clamp-2 text-[12px] leading-relaxed text-[var(--dc-muted)]">
                            {doc.description}
                          </p>
                        )}
                      </div>
                      <div className="mt-3 font-mono text-[11px] text-[var(--dc-faint)]">{doc.path}</div>
                    </a>
                  ))}
                </div>
              ) : (
                <div className="rounded-[12px] border border-dashed border-[var(--dc-line-strong)] bg-[var(--dc-surface-subtle)]/50 px-6 py-12 text-center text-[13px] text-[var(--dc-muted)]">
                  当前尚未收录全组织共享知识。审批人可在右上角开启「临时授权整理」由 Codex 规范写入。
                </div>
              )}
            </div>
          ) : (
            <div className="mx-auto max-w-[820px] space-y-6">
              <div>
                <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-[var(--dc-ink)]">
                  常用知识
                </h2>
                <p className="mt-1 text-[13px] text-[var(--dc-muted)]">
                  {resolvedActiveDocs.length > 0
                    ? `共 ${resolvedActiveDocs.length} 篇常用知识，每次会话开局自动向 Codex 注入描述清单。`
                    : "当前尚未收录常用知识。本机 Codex 产生开发会话后，可在「变更审批」中分析并入库。"}
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                {KNOWLEDGE_CATEGORIES.map((category) => {
                  const docs = resolvedActiveDocs.filter((d) => d.category === category);
                  return (
                    <div
                      key={category}
                      className="flex flex-col rounded-[12px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)]/55 p-4"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-[var(--dc-ink)]">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border border-[var(--dc-line-subtle)] bg-[var(--dc-surface)] text-[var(--dc-muted)]">
                            {CATEGORY_ICONS[category]}
                          </span>
                          <div className="text-[13.5px] font-semibold">{CATEGORY_LABELS[category]}</div>
                        </div>
                        <span className="font-mono text-[11px] tabular-nums text-[var(--dc-faint)]">
                          {docs.length}
                        </span>
                      </div>
                      <p className="mt-2 text-[12px] text-[var(--dc-muted)]">{CATEGORY_HINTS[category]}</p>

                      {docs.length > 0 ? (
                        <ul className="mt-3 space-y-1.5 border-t border-[var(--dc-line-subtle)] pt-2.5">
                          {docs.map((doc) => (
                            <li key={doc.path}>
                              <a
                                href={`${baseHash}/${encodeURIComponent(doc.path)}`}
                                className="group block rounded-[8px] px-2.5 py-2 no-underline transition-colors hover:bg-[var(--dc-surface)]"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="inline-flex min-w-0 items-center gap-1.5 text-[12.5px] font-semibold text-[var(--dc-ink)] group-hover:text-[var(--dc-accent)]">
                                    <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--dc-faint)] group-hover:text-[var(--dc-accent)]" />
                                    <span className="truncate">{doc.title}</span>
                                    {doc.pinned && <Lock className="h-3 w-3 shrink-0 text-[var(--dc-accent)]" />}
                                  </span>
                                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--dc-faint)] opacity-0 transition-opacity group-hover:opacity-100" />
                                </div>
                                {doc.description && (
                                  <p className="mt-1 line-clamp-2 pl-5 text-[11.5px] leading-relaxed text-[var(--dc-muted)]">
                                    {doc.description}
                                  </p>
                                )}
                              </a>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <div className="mt-3 border-t border-[var(--dc-line-subtle)] pt-2.5 text-[12px] text-[var(--dc-faint)]">
                          暂无收录
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </article>
      </div>
    </section>
  );
}
