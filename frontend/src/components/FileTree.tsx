import { useState } from "react";
import { ChevronDown, ChevronRight, FileText, Folder, FolderOpen, Home } from "lucide-react";

interface FileTreeProps {
  paths: string[];
  files: Record<string, string>;
  selected: string;
  baseHash: string;
}

// 从 Markdown 正文提取首个一级标题，无标题时去掉 .md 扩展名
export function friendlyDocTitle(path: string, files: Record<string, string>): string {
  if (path === "index.md") return "概览";
  if (path.endsWith("/index.md")) {
    const segs = path.slice(0, -"/index.md".length).split("/");
    return segs[segs.length - 1] || "概览";
  }
  const text = files[path];
  if (text) {
    const match = text.match(/^#\s+(.+)$/m);
    if (match?.[1]?.trim()) return match[1].trim();
  }
  const base = path.split("/").pop() || path;
  return base.replace(/\.md$/i, "");
}

interface TreeNode {
  dirs: Map<string, string[]>;
  leaves: string[];
}

function splitLevel(paths: string[], prefix: string): TreeNode {
  const dirs = new Map<string, string[]>();
  const leaves: string[] = [];
  for (const fullPath of paths) {
    const rest = fullPath.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash < 0) {
      // 子目录下的 index.md 由文件夹本身承载，不再重复显示为子文件项
      if (prefix && rest === "index.md") continue;
      leaves.push(fullPath);
    } else {
      const dir = rest.slice(0, slash);
      const list = dirs.get(dir) ?? [];
      list.push(fullPath);
      dirs.set(dir, list);
    }
  }
  leaves.sort((a, b) => {
    if (a === "index.md") return -1;
    if (b === "index.md") return 1;
    return a.localeCompare(b);
  });
  return { dirs, leaves };
}

function FolderBranch({
  name,
  group,
  files,
  selected,
  baseHash,
  prefix,
}: {
  name: string;
  group: string[];
  files: Record<string, string>;
  selected: string;
  baseHash: string;
  prefix: string;
}) {
  const [open, setOpen] = useState(true);
  const indexPath = `${prefix}index.md`;
  const hasIndex = group.includes(indexPath);
  const isFolderActive = selected === indexPath;
  const hasChildren = group.some((p) => p !== indexPath);

  return (
    <div className="mt-0.5">
      <div
        className={`flex items-center gap-0.5 rounded-[7px] transition-colors ${
          isFolderActive
            ? "bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]"
            : "text-[var(--dc-ink-secondary)] hover:bg-[var(--dc-wash)]"
        }`}
      >
        {hasChildren ? (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label={`${open ? "收起" : "展开"} ${name}`}
            className="inline-flex h-7 w-6 shrink-0 items-center justify-center rounded-[6px] text-[var(--dc-faint)] hover:text-[var(--dc-ink)] cursor-pointer"
          >
            {open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
        ) : (
          <span className="w-2 shrink-0" />
        )}

        {hasIndex ? (
          <a
            href={`${baseHash}/${encodeURIComponent(indexPath)}`}
            aria-current={isFolderActive ? "page" : undefined}
            title={name}
            className={`flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pr-2 text-[13px] no-underline ${
              isFolderActive ? "font-semibold text-[var(--dc-accent)]" : "font-medium text-inherit"
            }`}
          >
            {open ? (
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--dc-accent)]" aria-hidden="true" />
            ) : (
              <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" aria-hidden="true" />
            )}
            <span className="truncate">{name}</span>
          </a>
        ) : (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pr-2 text-left text-[13px] font-medium cursor-pointer"
          >
            {open ? (
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--dc-accent)]" aria-hidden="true" />
            ) : (
              <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--dc-muted)]" aria-hidden="true" />
            )}
            <span className="truncate">{name}</span>
          </button>
        )}
      </div>

      {open && hasChildren && (
        <div className="ml-3 mt-0.5 border-l border-[var(--dc-line)] pl-2.5">
          <TreeLevel paths={group} files={files} selected={selected} baseHash={baseHash} prefix={prefix} />
        </div>
      )}
    </div>
  );
}

function TreeLevel({
  paths,
  files,
  selected,
  baseHash,
  prefix,
}: {
  paths: string[];
  files: Record<string, string>;
  selected: string;
  baseHash: string;
  prefix: string;
}) {
  const { dirs, leaves } = splitLevel(paths, prefix);
  return (
    <div className="flex flex-col gap-0.5">
      {leaves.map((path) => {
        const active = path === selected;
        const isRootIndex = path === "index.md";
        const label = friendlyDocTitle(path, files);
        return (
          <a
            key={path}
            href={`${baseHash}/${encodeURIComponent(path)}`}
            aria-current={active ? "page" : undefined}
            title={path}
            className={`group flex items-center gap-2 rounded-[7px] px-2 py-1.5 text-[13px] leading-[1.4] no-underline transition-colors ${
              active
                ? "bg-[var(--dc-accent-wash)] font-semibold text-[var(--dc-accent)]"
                : "text-[var(--dc-ink-secondary)] hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)]"
            }`}
          >
            {isRootIndex ? (
              <Home
                className={`h-3.5 w-3.5 shrink-0 ${active ? "text-[var(--dc-accent)]" : "text-[var(--dc-faint)]"}`}
                aria-hidden="true"
              />
            ) : (
              <FileText
                className={`h-3.5 w-3.5 shrink-0 ${
                  active ? "text-[var(--dc-accent)]" : "text-[var(--dc-faint)] group-hover:text-[var(--dc-muted)]"
                }`}
                aria-hidden="true"
              />
            )}
            <span className="truncate">{label}</span>
          </a>
        );
      })}
      {[...dirs.entries()].map(([dir, group]) => (
        <FolderBranch
          key={prefix + dir}
          name={dir}
          group={group}
          files={files}
          selected={selected}
          baseHash={baseHash}
          prefix={`${prefix}${dir}/`}
        />
      ))}
    </div>
  );
}

export function FileTree({ paths, files, selected, baseHash }: FileTreeProps) {
  return <TreeLevel paths={paths} files={files} selected={selected} baseHash={baseHash} prefix="" />;
}
