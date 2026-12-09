import { useState, type ReactNode } from "react";
import {
  Briefcase,
  ChevronDown,
  ChevronRight,
  Compass,
  FileText,
  Folder,
  FolderOpen,
  Link2,
  Lock,
  Server,
} from "lucide-react";
import { CATEGORY_LABELS, KNOWLEDGE_CATEGORIES, parseFrontmatterClient } from "@/lib/format";
import type { KnowledgeCategory } from "@/lib/types";

interface FileTreeProps {
  paths: string[];
  files: Record<string, string>;
  selected: string;
  baseHash: string;
  pinnedPaths?: Set<string>;
  isGlobal?: boolean;
}

export const CATEGORY_ICONS: Record<KnowledgeCategory, ReactNode> = {
  domain: <Briefcase className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
  decisions: <Compass className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
  external: <Link2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
  runtime: <Server className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
};

export function friendlyCategoryLabel(dir: string): string {
  if (dir in CATEGORY_LABELS) {
    return CATEGORY_LABELS[dir as KnowledgeCategory];
  }
  return dir;
}

export function friendlyDocTitle(path: string, files: Record<string, string>): string {
  const text = files[path];
  if (text) {
    return parseFrontmatterClient(text, path).title;
  }
  const base = path.split("/").pop() || path;
  return base.replace(/\.md$/i, "");
}

function FolderGroup({
  dir,
  leaves,
  files,
  selected,
  baseHash,
  pinnedPaths,
  isGlobal,
}: {
  dir: string;
  leaves: string[];
  files: Record<string, string>;
  selected: string;
  baseHash: string;
  pinnedPaths?: Set<string>;
  isGlobal?: boolean;
}) {
  const [open, setOpen] = useState(true);
  const isKnownCategory = !isGlobal && dir in CATEGORY_ICONS;
  const label = isGlobal ? dir : friendlyCategoryLabel(dir);

  return (
    <div className="mt-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-1 rounded-[8px] px-1.5 py-1.5 text-left text-[12.5px] font-semibold text-[var(--dc-ink-secondary)] transition-colors hover:bg-[var(--dc-wash)] cursor-pointer"
      >
        <span className="inline-flex h-5 w-4 shrink-0 items-center justify-center text-[var(--dc-faint)]">
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </span>
        <span className="text-[var(--dc-muted)]">
          {isKnownCategory ? (
            CATEGORY_ICONS[dir as KnowledgeCategory]
          ) : open ? (
            <FolderOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <Folder className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="rounded-full bg-[var(--dc-wash)] px-1.5 py-0.2 font-mono text-[10px] font-normal tabular-nums text-[var(--dc-faint)]">
          {leaves.length}
        </span>
      </button>

      {open && leaves.length > 0 && (
        <div className="ml-3 mt-0.5 space-y-0.5 border-l border-[var(--dc-line)] pl-2.5">
          {leaves.map((path) => {
            const active = path === selected;
            const docLabel = friendlyDocTitle(path, files);
            const isPinned = Boolean(pinnedPaths?.has(path));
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
                <span className="min-w-0 flex-1 truncate">{docLabel}</span>
                {isPinned && (
                  <span title="锁定常驻（禁止自动归档）" className="shrink-0 text-[var(--dc-accent)]">
                    <Lock className="h-3 w-3" aria-hidden="true" />
                  </span>
                )}
              </a>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function FileTree({ paths, files, selected, baseHash, pinnedPaths, isGlobal }: FileTreeProps) {
  const rootLeaves: string[] = [];
  const groups = new Map<string, string[]>();

  for (const path of [...paths].sort((a, b) => a.localeCompare(b))) {
    const slashIdx = path.lastIndexOf("/");
    if (slashIdx < 0) {
      rootLeaves.push(path);
    } else {
      const dir = path.slice(0, slashIdx);
      const list = groups.get(dir) ?? [];
      list.push(path);
      groups.set(dir, list);
    }
  }

  const orderedDirs = isGlobal
    ? [...groups.keys()].sort((a, b) => a.localeCompare(b))
    : [
        ...KNOWLEDGE_CATEGORIES.filter((c) => groups.has(c)),
        ...[...groups.keys()].filter((d) => !(KNOWLEDGE_CATEGORIES as readonly string[]).includes(d)).sort(),
      ];

  if (rootLeaves.length === 0 && orderedDirs.length === 0) {
    return (
      <div className="px-2 py-6 text-center text-[12px] text-[var(--dc-faint)]">
        暂无知识文档
      </div>
    );
  }

  return (
    <div className="space-y-0.5">
      {rootLeaves.map((path) => {
        const active = path === selected;
        return (
          <a
            key={path}
            href={`${baseHash}/${encodeURIComponent(path)}`}
            aria-current={active ? "page" : undefined}
            title={path}
            className={`group flex items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-[13px] leading-[1.4] no-underline transition-colors ${
              active
                ? "bg-[var(--dc-accent-wash)] font-semibold text-[var(--dc-accent)]"
                : "text-[var(--dc-ink-secondary)] hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)]"
            }`}
          >
            <FileText
              className={`h-3.5 w-3.5 shrink-0 ${
                active ? "text-[var(--dc-accent)]" : "text-[var(--dc-faint)]"
              }`}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 truncate">{friendlyDocTitle(path, files)}</span>
          </a>
        );
      })}

      {orderedDirs.map((dir) => (
        <FolderGroup
          key={dir}
          dir={dir}
          leaves={groups.get(dir) ?? []}
          files={files}
          selected={selected}
          baseHash={baseHash}
          pinnedPaths={pinnedPaths}
          isGlobal={isGlobal}
        />
      ))}
    </div>
  );
}
