import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, Moon, Search, Sun } from "lucide-react";
import { useTheme } from "@/lib/theme";
import { BrandMark } from "./BrandMark";
import { CommandPalette, type CommandItem } from "./CommandPalette";

export interface NavItem {
  key: string;
  label: string;
  href: string;
  icon: ReactNode;
  badge?: number;
  ariaLabel?: string;
}

interface AppShellProps {
  productLabel: string;
  navItems: NavItem[];
  activeKey: string;
  title: string;
  headingContext?: string;
  backHref?: string | null;
  backLabel?: string;
  headerRight?: ReactNode;
  railFooter?: ReactNode;
  commandItems?: CommandItem[];
  desktopNative?: boolean;
  macTitlebar?: boolean;
  fullBleedMain?: boolean;
  children: ReactNode;
}

export function AppShell({
  productLabel,
  navItems,
  activeKey,
  title,
  headingContext,
  backHref,
  backLabel,
  headerRight,
  railFooter,
  commandItems,
  desktopNative = false,
  macTitlebar = false,
  fullBleedMain = false,
  children,
}: AppShellProps) {
  const [cmdOpen, setCmdOpen] = useState(false);
  const { theme, toggleTheme } = useTheme();

  useEffect(() => {
    if (!commandItems || commandItems.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [commandItems]);

  return (
    <div
      className={`grid min-h-dvh grid-cols-[54px_minmax(0,1fr)] bg-[var(--dc-canvas-outer)] md:grid-cols-[232px_minmax(0,1fr)] ${
        desktopNative ? "h-dvh overflow-hidden" : ""
      }`}
    >
      {/* 轻量现代侧栏（Linear / Notion 式通透灰底，彻底告别厚重黑侧栏） */}
      <aside
        className={`sticky top-0 flex h-dvh flex-col justify-between px-2 py-3.5 md:px-3.5 md:py-4 ${
          macTitlebar ? "md:pt-11" : ""
        }`}
      >
        <div className="space-y-4">
          {/* 品牌标识 */}
          <div className="flex items-center justify-center gap-2.5 px-0 md:justify-start md:px-2">
            <BrandMark />
            <div className="hidden min-w-0 md:block">
              <div className="text-[15px] font-semibold leading-none tracking-[-0.03em] text-[var(--dc-ink)]">
                DevContext
              </div>
              <div className="mt-1 truncate text-[11px] font-medium text-[var(--dc-muted)]">
                {productLabel}
              </div>
            </div>
          </div>

          {/* 快捷命令唤醒按钮（桌面端） */}
          {commandItems && commandItems.length > 0 && (
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              aria-label="打开快捷命令面板"
              className="hidden w-full items-center justify-between gap-2 rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface)]/80 px-2.5 py-1.5 text-[12.5px] text-[var(--dc-muted)] shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all hover:border-[var(--dc-line-strong)] hover:bg-[var(--dc-surface)] hover:text-[var(--dc-ink)] md:flex cursor-pointer"
            >
              <span className="inline-flex items-center gap-2">
                <Search className="h-3.5 w-3.5 text-[var(--dc-faint)]" aria-hidden="true" />
                <span>快速跳转…</span>
              </span>
              <kbd className="rounded-[5px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--dc-faint)]">
                ⌘K
              </kbd>
            </button>
          )}

          {/* 导航列表 */}
          <nav aria-label={`${productLabel}导航`} className="flex flex-col gap-0.5">
            {navItems.map((item) => {
              const active = item.key === activeKey;
              return (
                <a
                  key={item.key}
                  href={item.href}
                  title={item.label}
                  aria-label={item.ariaLabel ?? item.label}
                  aria-current={active ? "page" : undefined}
                  className={`relative flex min-h-[36px] items-center justify-center gap-2.5 rounded-[9px] px-0 py-1.5 text-[13.5px] no-underline transition-all md:justify-start md:px-2.5 ${
                    active
                      ? "bg-[var(--dc-surface)] font-semibold text-[var(--dc-ink)] shadow-[0_1px_2px_rgba(15,23,42,0.06),0_0_0_1px_var(--dc-line)]"
                      : "font-medium text-[var(--dc-muted)] hover:bg-[var(--dc-wash-hover)]/70 hover:text-[var(--dc-ink)]"
                  }`}
                >
                  <span className={`shrink-0 ${active ? "text-[var(--dc-accent)]" : "text-[var(--dc-faint)]"}`}>
                    {item.icon}
                  </span>
                  <span className="hidden truncate md:inline">{item.label}</span>
                  {item.badge ? (
                    <span
                      aria-hidden="true"
                      className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--dc-accent)] px-1 text-[10px] font-semibold tabular-nums text-white md:static md:ml-auto md:h-[18px] md:min-w-[18px] md:px-1.5 md:text-[11px]"
                    >
                      {item.badge}
                    </span>
                  ) : null}
                </a>
              );
            })}
          </nav>
        </div>

        {railFooter && <div className="mt-4 hidden md:block">{railFooter}</div>}
      </aside>

      {/* 右侧浮动圆角主画布（Inset Canvas 现代工作台标志质感） */}
      <div className={`flex min-w-0 flex-col py-0 pr-0 md:py-2 md:pr-2 ${desktopNative ? "min-h-0" : ""}`}>
        <div
          className={`flex min-h-full min-w-0 flex-1 flex-col overflow-hidden bg-[var(--dc-surface)] md:rounded-[15px] md:border md:border-[var(--dc-line)] md:shadow-[0_2px_12px_-4px_rgba(15,23,42,0.06)] ${
            desktopNative ? "min-h-0" : ""
          }`}
        >
          {/* 轻盈磨砂顶栏 */}
          <header
            data-tauri-drag-region={desktopNative ? "" : undefined}
            className="sticky top-0 z-20 flex min-h-[54px] flex-wrap items-center justify-between gap-3 border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface)]/85 px-4 py-2 backdrop-blur-md md:px-6"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <a
                id="detail-back"
                href={backHref || "#"}
                hidden={!backHref}
                aria-label={backLabel || "返回"}
                title={backLabel || "返回"}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border border-[var(--dc-line)] bg-[var(--dc-surface)] text-[var(--dc-muted)] no-underline transition-colors hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)]"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
              <div className="min-w-0">
                <h1
                  id="title"
                  data-tauri-drag-region={desktopNative ? "" : undefined}
                  className="truncate text-[15.5px] font-semibold tracking-[-0.02em] text-[var(--dc-ink)] md:text-[16.5px]"
                  title={title}
                >
                  {title}
                </h1>
                {headingContext && (
                  <p id="heading-context" className="truncate text-[11.5px] text-[var(--dc-muted)]">
                    {headingContext}
                  </p>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2 text-[12.5px]">
              {headerRight}
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={theme === "dark" ? "切换浅色" : "切换深色"}
                title={theme === "dark" ? "切换浅色" : "切换深色"}
                className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] cursor-pointer"
              >
                {theme === "dark" ? (
                  <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            </div>
          </header>

          <main
            id="main"
            className={`min-w-0 flex-1 ${desktopNative ? "overflow-y-auto" : ""} ${
              fullBleedMain ? "p-0" : "mx-auto w-full max-w-[1360px] px-4 py-5 md:px-7 md:py-6"
            }`}
          >
            {children}
          </main>
        </div>
      </div>

      {commandItems && commandItems.length > 0 && (
        <CommandPalette open={cmdOpen} onClose={() => setCmdOpen(false)} items={commandItems} />
      )}
    </div>
  );
}
