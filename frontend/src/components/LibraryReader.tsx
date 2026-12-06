import { useState } from "react";
import { ChevronDown, ChevronRight, FolderTree } from "lucide-react";
import { Badge } from "./Badge";
import { FileTree, friendlyDocTitle } from "./FileTree";
import { MarkdownView } from "./MarkdownView";

interface LibraryReaderProps {
  paths: string[];
  activePath: string;
  files: Record<string, string>;
  baseHash: string;
  articleId: string;
  emptyText?: string;
}

export function LibraryReader({
  paths,
  activePath,
  files,
  baseHash,
  articleId,
  emptyText = "暂无知识正文。",
}: LibraryReaderProps) {
  const [mobileTreeOpen, setMobileTreeOpen] = useState(false);
  const body = Object.hasOwn(files, activePath) ? files[activePath] || emptyText : emptyText;

  // 统计人类可见的文档数（不含各目录自动生成的 index.md，但保留根目录概览）
  const docCount = paths.filter((p) => p === "index.md" || !p.endsWith("/index.md")).length;
  const parentDirs = activePath.includes("/") ? activePath.split("/").slice(0, -1) : [];
  const leafTitle = friendlyDocTitle(activePath, files);

  return (
    <section className="grid h-full min-h-[540px] grid-cols-1 overflow-hidden rounded-[13px] border border-[var(--dc-line)] bg-[var(--dc-surface)] md:grid-cols-[216px_minmax(0,1fr)]">
      {/* 左侧去文件系统化知识目录 */}
      <div className="border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)]/75 md:border-b-0 md:border-r">
        <div className="flex items-center justify-between px-3.5 py-2.5 md:py-3">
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
          className={`px-2 pb-3 ${
            mobileTreeOpen
              ? "block max-h-[240px] overflow-y-auto"
              : "hidden md:block md:max-h-[640px] md:overflow-y-auto"
          }`}
        >
          <FileTree paths={paths} files={files} selected={activePath} baseHash={baseHash} />
        </nav>
      </div>

      {/* 右侧阅读区 */}
      <div className="flex min-w-0 flex-col bg-[var(--dc-surface)]">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dc-line-subtle)] px-5 py-2.5">
          <div className="flex min-w-0 items-center gap-1 text-[12.5px] text-[var(--dc-muted)]" title={activePath}>
            {parentDirs.map((seg, idx) => (
              <span key={idx} className="inline-flex min-w-0 items-center gap-1">
                {idx > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-[var(--dc-faint)]" aria-hidden="true" />}
                <span className="truncate">{seg}</span>
              </span>
            ))}
            {parentDirs.length > 0 && !activePath.endsWith("/index.md") && (
              <ChevronRight className="h-3 w-3 shrink-0 text-[var(--dc-faint)]" aria-hidden="true" />
            )}
            {(!activePath.endsWith("/index.md") || parentDirs.length === 0) && (
              <span className="truncate font-medium text-[var(--dc-ink)]">{leafTitle}</span>
            )}
          </div>
          <Badge tone="success" dot>
            已发布
          </Badge>
        </header>
        <article id={articleId} className="min-w-0 flex-1 px-5 py-6 md:px-9 md:py-7">
          <div className="max-w-[72ch]">
            <MarkdownView text={body} documents={files} baseHash={baseHash} currentPath={activePath} />
          </div>
        </article>
      </div>
    </section>
  );
}
