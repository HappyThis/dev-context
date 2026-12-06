import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CornerDownLeft, Search } from "lucide-react";

export interface CommandItem {
  id: string;
  label: string;
  subtitle?: string;
  group: string;
  icon?: ReactNode;
  keywords?: string;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  items: CommandItem[];
  placeholder?: string;
}

export function CommandPalette({
  open,
  onClose,
  items,
  placeholder = "快速跳转项目、页面或执行操作…",
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) =>
      `${item.label} ${item.subtitle || ""} ${item.group} ${item.keywords || ""}`.toLowerCase().includes(q),
    );
  }, [items, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((idx) => (filtered.length ? (idx + 1) % filtered.length : 0));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((idx) => (filtered.length ? (idx - 1 + filtered.length) % filtered.length : 0));
      } else if (event.key === "Enter" && filtered[activeIndex]) {
        event.preventDefault();
        const chosen = filtered[activeIndex];
        onClose();
        chosen.onSelect();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, filtered, activeIndex, onClose]);

  if (!open) return null;

  // 按分组整理索引
  const grouped: { group: string; entries: { item: CommandItem; flatIndex: number }[] }[] = [];
  const map = new Map<string, { item: CommandItem; flatIndex: number }[]>();
  filtered.forEach((item, flatIndex) => {
    const bucket = map.get(item.group) ?? [];
    bucket.push({ item, flatIndex });
    if (!map.has(item.group)) {
      map.set(item.group, bucket);
      grouped.push({ group: item.group, entries: bucket });
    }
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-[#0d111a]/40 px-4 pt-[13vh] backdrop-blur-[4px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="快捷命令面板"
        className="dc-modal-in w-full max-w-[540px] overflow-hidden rounded-[16px] border border-[var(--dc-line)] bg-[var(--dc-surface)]/95 shadow-[0_32px_80px_-20px_rgba(15,23,42,0.35)] backdrop-blur-xl"
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--dc-line-subtle)] px-4 py-3.5">
          <Search className="h-4 w-4 shrink-0 text-[var(--dc-faint)]" aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder}
            className="w-full border-0 bg-transparent text-[14px] text-[var(--dc-ink)] outline-none placeholder:text-[var(--dc-faint)]"
          />
          <kbd className="rounded-[5px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--dc-faint)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[380px] overflow-y-auto p-2">
          {grouped.length ? (
            grouped.map((section) => (
              <div key={section.group} className="mb-2 last:mb-0">
                <div className="px-2.5 py-1.5 text-[11px] font-semibold tracking-wide text-[var(--dc-faint)]">
                  {section.group}
                </div>
                {section.entries.map(({ item, flatIndex }) => {
                  const active = flatIndex === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setActiveIndex(flatIndex)}
                      onClick={() => {
                        onClose();
                        item.onSelect();
                      }}
                      className={`flex w-full items-center justify-between gap-3 rounded-[9px] px-2.5 py-2 text-left transition-colors cursor-pointer ${
                        active ? "bg-[var(--dc-wash)] text-[var(--dc-ink)]" : "text-[var(--dc-ink-secondary)]"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        {item.icon && (
                          <span className={active ? "text-[var(--dc-accent)]" : "text-[var(--dc-faint)]"}>
                            {item.icon}
                          </span>
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-[13.5px] font-medium">{item.label}</div>
                          {item.subtitle && (
                            <div className="truncate font-mono text-[11.5px] text-[var(--dc-faint)]">
                              {item.subtitle}
                            </div>
                          )}
                        </div>
                      </div>
                      {active && <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-[var(--dc-faint)]" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            ))
          ) : (
            <p className="py-10 text-center text-[13px] text-[var(--dc-muted)]">没有匹配的快捷项</p>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)] px-4 py-2 text-[11.5px] text-[var(--dc-faint)]">
          <span>↑↓ 选择 · Enter 打开</span>
          <span>DevContext 快捷跳转</span>
        </div>
      </div>
    </div>
  );
}
