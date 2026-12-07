import { useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  Compass,
  FileText,
  Folder,
  FolderOpen,
  Globe,
  Home,
  Link2,
  ShieldAlert,
} from "lucide-react";
import { CATEGORY_LABELS, KNOWLEDGE_CATEGORIES } from "@/lib/format";
import type { KnowledgeCategory } from "@/lib/types";

interface FileTreeProps {
  paths: string[];
  files: Record<string, string>;
  selected: string;
  baseHash: string;
}

const CATEGORY_ICONS: Record<KnowledgeCategory, ReactNode> = {
  deployment: <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
  external: <Link2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
  decisions: <Compass className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
  operations: <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
};

export function friendlyCategoryLabel(dir: string): string {
  if (dir in CATEGORY_LABELS) {
    return CATEGORY_LABELS[dir as KnowledgeCategory];
  }
  return dir;
}

export function friendlyDocTitle(path: string, files: Record<string, string>): string {
  if (path === "index.md") return "知识概览";
  if (path.endsWith("/index.md")) {
    const segs = path.slice(0, -"/index.md".length).split("/");
    return friendlyCategoryLabel(segs[segs.length - 1] || "概览");
  }
  const text = files[path];
  if (text) {
    const match = text.match(/^#\s+(.+)$/m);
    if (match?.[1]?.trim()) return match[1].trim();
  }
  const base = path.split("/").pop() || path;
  return base.replace(/\.md$/i, "");
}

function CategorySection({
  dir,
  group,
  files,
  selected,
  baseHash,
}: {
  dir: string;
  group: string[];
  files: Record<string, string>;
  selected: string;
  baseHash: string;
}) {
  const [open, setOpen] = useState(true);
  const indexPath = `${dir}/index.md`;
  const hasIndex = group.includes(indexPath);
  const leaves = group
    .filter((p) => p !== indexPath)
    .sort((a, b) => a.localeCompare(b));
  const isFolderActive = selected === indexPath;
  const isKnownCategory = dir in CATEGORY_ICONS;
  const label = friendlyCategoryLabel(dir);

  return (
    <div className="mt-1">
      <div
        className={`flex items-center gap-0.5 rounded-[8px] transition-colors ${
          isFolderActive
            ? "bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]"
            : "text-[var(--dc-ink-secondary)] hover:bg-[var(--dc-wash)]"
        }`}
      >
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={`${open ? "收起" : "展开"} ${label}`}
          className="inline-flex h-7 w-6 shrink-0 items-center justify-center rounded-[6px] text-[var(--dc-faint)] hover:text-[var(--dc-ink)] cursor-pointer"
        >
          {open ? (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>

        {hasIndex ? (
          <a
            href={`${baseHash}/${encodeURIComponent(indexPath)}`}
            aria-current={isFolderActive ? "page" : undefined}
            title={dir}
            className={`flex min-w-0 flex-1 items-center justify-between gap-2 py-1.5 pr-2 text-[12.5px] no-underline ${
              isFolderActive ? "font-semibold text-[var(--dc-accent)]" : "font-semibold text-inherit"
            }`}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={isFolderActive ? "text-[var(--dc-accent)]" : "text-[var(--dc-muted)]"}>
                {isKnownCategory ? (
                  CATEGORY_ICONS[dir as KnowledgeCategory]
                ) : open ? (
                  <FolderOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Folder className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
              </span>
              <span className="truncate">{label}</span>
            </span>
            <span className="rounded-full bg-[var(--dc-wash)] px-1.5 py-0.2 font-mono text-[10px] font-normal tabular-nums text-[var(--dc-faint)]">
              {leaves.length}
            </span>
          </a>
        ) : (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="flex min-w-0 flex-1 items-center justify-between gap-2 py-1.5 pr-2 text-left text-[12.5px] font-semibold cursor-pointer"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="text-[var(--dc-muted)]">
                {isKnownCategory ? (
                  CATEGORY_ICONS[dir as KnowledgeCategory]
                ) : open ? (
                  <FolderOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Folder className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
              </span>
              <span className="truncate">{label}</span>
            </span>
            <span className="rounded-full bg-[var(--dc-wash)] px-1.5 py-0.2 font-mono text-[10px] font-normal tabular-nums text-[var(--dc-faint)]">
              {leaves.length}
            </span>
          </button>
        )}
      </div>

      {open && leaves.length > 0 && (
        <div className="ml-3 mt-0.5 space-y-0.5 border-l border-[var(--dc-line)] pl-2.5">
          {leaves.map((path) => {
            const active = path === selected;
            const docLabel = friendlyDocTitle(path, files);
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
                <FileText
                  className={`h-3.5 w-3.5 shrink-0 ${
                    active ? "text-[var(--dc-accent)]" : "text-[var(--dc-faint)] group-hover:text-[var(--dc-muted)]"
                  }`}
                  aria-hidden="true"
                />
                <span className="truncate">{docLabel}</span>
              </a>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function FileTree({ paths, files, selected, baseHash }: FileTreeProps) {
  const rootLeaves: string[] = [];
  const grouped = new Map<string, string[]>();

  for (const path of paths) {
    const slash = path.indexOf("/");
    if (slash < 0) {
      rootLeaves.push(path);
    } else {
      const dir = path.slice(0, slash);
      const list = grouped.get(dir) ?? [];
      list.push(path);
      grouped.set(dir, list);
    }
  }

  rootLeaves.sort((a, b) => {
    if (a === "index.md") return -1;
    if (b === "index.md") return 1;
    return a.localeCompare(b);
  });

  const orderedDirs = [
    ...KNOWLEDGE_CATEGORIES.filter((cat) => grouped.has(cat)),
    ...[...grouped.keys()].filter((dir) => !KNOWLEDGE_CATEGORIES.includes(dir as KnowledgeCategory)).sort(),
  ];

  return (
    <div className="flex flex-col gap-0.5">
      {rootLeaves.map((path) => {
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

      {orderedDirs.map((dir) => (
        <CategorySection
          key={dir}
          dir={dir}
          group={grouped.get(dir) ?? []}
          files={files}
          selected={selected}
          baseHash={baseHash}
        />
      ))}
    </div>
  );
}
