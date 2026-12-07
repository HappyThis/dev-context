import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, LogOut } from "lucide-react";

export interface AccountMenuItem {
  key: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
}

interface AccountMenuProps {
  email: string;
  emailId?: string;
  items?: AccountMenuItem[];
  onLogout: () => void | Promise<void>;
}

export function AccountMenu({ email, emailId, items = [], onLogout }: AccountMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const initial = email.trim().charAt(0).toUpperCase() || "U";

  return (
    <div ref={rootRef} className="relative border-t border-[var(--dc-line-subtle)] pt-2.5">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="group flex w-full items-center gap-2.5 rounded-[9px] px-2 py-1.5 text-left transition-colors hover:bg-[var(--dc-wash)] cursor-pointer"
      >
        <span
          className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[7px] text-[11.5px] font-semibold text-white"
          style={{
            background: "linear-gradient(180deg, #272f45 0%, #121726 100%)",
            boxShadow: "inset 0 1px 0 rgba(255,255,255,0.22), 0 1px 3px rgba(15,23,42,0.2)",
          }}
        >
          {initial}
        </span>
        <span
          id={emailId}
          title={email}
          className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-[var(--dc-ink)]"
        >
          {email}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[var(--dc-faint)] transition-transform duration-150 group-hover:text-[var(--dc-muted)] ${
            open ? "rotate-180" : ""
          }`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="menu"
          className="dc-animate-in absolute bottom-full left-0 right-0 z-30 mb-1.5 overflow-hidden rounded-[10px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface)] p-1 shadow-[0_14px_32px_-10px_rgba(15,23,42,0.28)]"
        >
          <div className="truncate px-2.5 py-1.5 text-[11px] text-[var(--dc-faint)]" title={email}>
            {email}
          </div>
          <div className="my-1 h-px bg-[var(--dc-line-subtle)]" />
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
              className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-[12.5px] text-[var(--dc-ink-secondary)] transition-colors hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] cursor-pointer"
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
          {items.length > 0 && <div className="my-1 h-px bg-[var(--dc-line-subtle)]" />}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              void onLogout();
            }}
            className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-[12.5px] text-[var(--dc-danger)] transition-colors hover:bg-[var(--dc-danger-wash)] cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>退出登录</span>
          </button>
        </div>
      )}
    </div>
  );
}
