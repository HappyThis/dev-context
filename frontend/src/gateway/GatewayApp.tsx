import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FolderGit2,
  Loader2,
  LogOut,
  Minus,
  Moon,
  RefreshCw,
  Square,
  Sun,
  X,
} from "lucide-react";
import { Badge } from "@/components/Badge";
import { BrandMark } from "@/components/BrandMark";
import { Button } from "@/components/Button";
import { Modal } from "@/components/Modal";
import { ToastProvider, useToast } from "@/components/Toast";
import { formatDateTime } from "@/lib/format";
import type { GatewayStatus } from "@/lib/types";

declare global {
  interface Window {
    __TAURI__?: {
      core: {
        invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
      };
    };
  }
}

const EVENT_LABELS: Record<string, string> = {
  UserPromptSubmit: "用户提问",
  PostToolUse: "工具调用",
  Stop: "回复完成",
  SessionStart: "会话开始",
};

const THEME_STORAGE_KEY = "dc-desktop-theme";

interface PairingState {
  code: string;
  url: string;
  opened?: boolean;
  expiresAt: number;
}

function repoDisplay(remote: string): { name: string; hostPath: string } {
  const cleaned = remote.replace(/^[a-z]+:\/\//i, "").replace(/\/?(?:\.git)?$/, "");
  const parts = cleaned.split(/[/:]/).filter(Boolean);
  const name = parts.pop() || remote;
  return { name, hostPath: parts.join("/") };
}

function formatRelativeSync(unixSec: number): string {
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSec);
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return formatDateTime(unixSec);
}

function emailInitial(email: string): string {
  const ch = email.trim().charAt(0).toUpperCase();
  return ch || "D";
}

function readInitialTheme(): "light" | "dark" {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "dark" || saved === "light") return saved;
  } catch {
    // 忽略受限存储
  }
  return "light";
}

interface WindowChromeBarProps {
  isMac: boolean;
  isDesktop: boolean;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onMinimize: () => void;
  onMaximize: () => void;
  onHide: () => void;
  left?: ReactNode;
  right?: ReactNode;
  bordered?: boolean;
}

function WindowChromeBar({
  isMac,
  isDesktop,
  theme,
  onToggleTheme,
  onMinimize,
  onMaximize,
  onHide,
  left,
  right,
  bordered = false,
}: WindowChromeBarProps) {
  return (
    <header
      className={`flex h-[38px] shrink-0 items-center ${
        bordered
          ? "border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface)]/75 backdrop-blur-md"
          : ""
      }`}
    >
      <div className={`flex items-center gap-2 ${isMac ? "pl-[78px]" : "pl-3.5"}`}>{left}</div>

      <div
        data-tauri-drag-region
        onDoubleClick={onMaximize}
        className="h-full flex-1"
      />

      <div className="flex h-full items-center gap-1.5 pr-2.5">
        {right}

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={theme === "dark" ? "切换浅色" : "切换深色"}
          title={theme === "dark" ? "切换浅色" : "切换深色"}
          className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-[7px] text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] cursor-pointer"
        >
          {theme === "dark" ? (
            <Sun className="h-[13.5px] w-[13.5px]" aria-hidden="true" />
          ) : (
            <Moon className="h-[13.5px] w-[13.5px]" aria-hidden="true" />
          )}
        </button>

        {isDesktop && !isMac && (
          <div className="-mr-2.5 flex h-full items-stretch">
            <button
              type="button"
              aria-label="最小化"
              title="最小化"
              onClick={onMinimize}
              className="inline-flex h-full w-[38px] items-center justify-center text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash-hover)] hover:text-[var(--dc-ink)] cursor-default"
            >
              <Minus className="h-[12px] w-[12px]" strokeWidth={1.6} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="最大化"
              title="最大化"
              onClick={onMaximize}
              className="inline-flex h-full w-[38px] items-center justify-center text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash-hover)] hover:text-[var(--dc-ink)] cursor-default"
            >
              <Square className="h-[10px] w-[10px]" strokeWidth={1.7} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="隐藏到系统托盘"
              title="隐藏到系统托盘"
              onClick={onHide}
              className="inline-flex h-full w-[40px] items-center justify-center text-[var(--dc-muted)] transition-colors hover:bg-[#c42b1c] hover:text-white cursor-default"
            >
              <X className="h-[12.5px] w-[12.5px]" strokeWidth={1.6} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

interface DesktopShellProps {
  isDesktop: boolean;
  isMac: boolean;
  theme: "light" | "dark";
  children: ReactNode;
}

function DesktopShell({ isDesktop, isMac, theme, children }: DesktopShellProps) {
  const ambientBg =
    theme === "dark"
      ? "radial-gradient(ellipse 70% 45% at 50% 0%, rgba(129,140,248,0.06), transparent 70%)"
      : "radial-gradient(ellipse 70% 45% at 50% 0%, rgba(15,23,42,0.028), transparent 72%)";

  const surface = (
    <div
      style={isMac || !isDesktop ? { backgroundImage: ambientBg } : undefined}
      className={`flex flex-col overflow-hidden text-[var(--dc-ink)] ${
        isDesktop
          ? `h-dvh w-screen ${isMac ? "bg-[var(--dc-paper)]" : "bg-[var(--dc-win-rail)]"}`
          : `h-[480px] w-[720px] max-w-full rounded-[12px] border border-[var(--dc-win-border-strong)] bg-[var(--dc-paper)] shadow-[0_24px_60px_-18px_rgba(15,23,42,0.25)]`
      }`}
    >
      {children}
    </div>
  );

  if (isDesktop) return surface;
  return (
    <div
      className={`flex min-h-dvh w-full items-center justify-center p-6 ${
        theme === "dark" ? "bg-[#0d0e12]" : "bg-[#e5e9f0]"
      }`}
    >
      {surface}
    </div>
  );
}

function GatewayInner() {
  const native = window.__TAURI__?.core;
  const isDesktop = Boolean(native);
  const isMac = isDesktop && /Mac/.test(navigator.platform);
  const { notify } = useToast();

  const [theme, setTheme] = useState<"light" | "dark">(readInitialTheme);
  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const lastStatusKeyRef = useRef<string>("");
  const [offlineError, setOfflineError] = useState(false);

  const [passwordMode, setPasswordMode] = useState(false);
  const [pairing, setPairing] = useState<PairingState | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [codeCopied, setCodeCopied] = useState(false);
  const [backendCopied, setBackendCopied] = useState(false);
  const [authError, setAuthError] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [revealPassword, setRevealPassword] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);

  const [view, setView] = useState<"repos" | "activity">("repos");
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);

  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  const [updateMessage, setUpdateMessage] = useState("");
  const [updateBusy, setUpdateBusy] = useState(false);
  const updateResetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    document.body.classList.add("dc-desktop");
    if (isDesktop && !isMac) {
      document.documentElement.classList.add("dc-mica");
      document.body.classList.add("dc-mica");
    }
    document.body.setAttribute("data-theme", theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // 忽略受限存储
    }
    if (native) {
      void native.invoke("set_window_theme", { dark: theme === "dark" }).catch(() => {});
    }
  }, [theme, native, isDesktop, isMac]);

  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      event.preventDefault();
    };
    window.addEventListener("contextmenu", onContextMenu);
    return () => {
      window.removeEventListener("contextmenu", onContextMenu);
      document.documentElement.classList.remove("dc-mica");
      document.body.classList.remove("dc-mica", "dc-desktop");
      document.body.removeAttribute("data-theme");
    };
  }, []);

  useEffect(() => {
    if (!accountMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(event.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAccountMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [accountMenuOpen]);

  const fetchStatus = useCallback(async () => {
    try {
      const next: GatewayStatus = native
        ? await native.invoke<GatewayStatus>("status")
        : await (await fetch("/status", { cache: "no-store" })).json();
      const serialized = JSON.stringify(next);
      if (serialized !== lastStatusKeyRef.current) {
        lastStatusKeyRef.current = serialized;
        setStatus(next);
      }
      setOfflineError(false);
      if (next.email) {
        setPairing(null);
        setPasswordMode(false);
        setAuthError("");
      }
    } catch {
      setOfflineError(true);
    }
  }, [native]);

  useEffect(() => {
    void fetchStatus();
    const timer = window.setInterval(() => void fetchStatus(), 5000);
    return () => window.clearInterval(timer);
  }, [fetchStatus]);

  useEffect(() => {
    if (!pairing) return;
    const remaining = pairing.expiresAt - Date.now();
    if (remaining <= 0) {
      setPairing(null);
      setAuthError("设备码已过期，请重新获取。");
      return;
    }
    const timer = window.setTimeout(() => {
      setPairing(null);
      setAuthError("设备码已过期，请重新获取。");
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [pairing]);

  async function startPairing() {
    if (pairingBusy) return;
    setPairingBusy(true);
    setAuthError("");
    setCodeCopied(false);
    try {
      let device: { url: string; code: string; opened?: boolean };
      if (native) {
        device = await native.invoke("pair_device");
      } else {
        const res = await fetch("/pair", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        if (!res.ok) throw new Error("pairing failed");
        device = await res.json();
      }
      const url = new URL(device.url);
      if (!["http:", "https:"].includes(url.protocol)) throw new Error("invalid url");
      setPairing({
        code: device.code,
        url: url.href,
        opened: device.opened,
        expiresAt: Date.now() + 600_000,
      });
    } catch {
      setAuthError("申请授权失败，请检查网络连接。");
    } finally {
      setPairingBusy(false);
    }
  }

  async function handleReopen() {
    if (!native) return;
    try {
      await native.invoke("reopen_authorization");
      setAuthError("");
    } catch {
      setAuthError("无法打开默认浏览器，可切换账号密码登录。");
    }
  }

  async function handleCredentialLogin(event: FormEvent) {
    event.preventDefault();
    if (loginBusy) return;
    setLoginBusy(true);
    setAuthError("");
    try {
      if (native) {
        await native.invoke("login", { email, password });
      } else {
        const res = await fetch("/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        if (!res.ok) throw new Error("login failed");
      }
      setEmail("");
      setPassword("");
      setRevealPassword(false);
      await fetchStatus();
    } catch {
      setAuthError("登录失败，请核对邮箱与密码。");
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleLogout() {
    if (logoutBusy) return;
    setLogoutBusy(true);
    try {
      if (native) {
        await native.invoke("logout");
      } else {
        const res = await fetch("/logout", { method: "POST" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      }
      setLogoutOpen(false);
      setView("repos");
      if (location.hash) history.replaceState(null, "", location.pathname);
      await fetchStatus();
      notify("已退出当前账号", "success");
    } catch {
      setLogoutOpen(false);
      notify("退出失败，请检查本地服务状态。", "error");
    } finally {
      setLogoutBusy(false);
    }
  }

  async function handleOpenWorkspace(workspaceUrl: string) {
    if (native) {
      try {
        await native.invoke("open_workspace", { url: workspaceUrl });
      } catch {
        notify("无法打开系统默认浏览器", "error");
      }
      return;
    }
    window.open(workspaceUrl, "_blank", "noopener,noreferrer");
  }

  useEffect(() => {
    return () => {
      if (updateResetTimerRef.current !== null) {
        window.clearTimeout(updateResetTimerRef.current);
      }
    };
  }, []);

  async function handleUpdateClick() {
    if (!native || updateBusy) return;
    if (updateResetTimerRef.current !== null) {
      window.clearTimeout(updateResetTimerRef.current);
      updateResetTimerRef.current = null;
    }
    setUpdateBusy(true);
    try {
      if (updateVersion) {
        setUpdateMessage("正在更新…");
        await native.invoke("install_update", { version: updateVersion });
      } else {
        setUpdateMessage("检查中…");
        const found = await native.invoke<string | null>("check_update");
        if (found) {
          setUpdateVersion(found);
          setUpdateMessage(`更新至 ${found}`);
          notify(`发现新版本 ${found}`, "success");
        } else {
          setUpdateVersion(null);
          setUpdateMessage("已是最新");
          notify("当前已是最新版本", "success");
          updateResetTimerRef.current = window.setTimeout(() => {
            setUpdateMessage("");
            updateResetTimerRef.current = null;
          }, 2500);
        }
      }
    } catch {
      setUpdateVersion(null);
      setUpdateMessage("暂无更新");
      notify("暂未发现可用更新");
      updateResetTimerRef.current = window.setTimeout(() => {
        setUpdateMessage("");
        updateResetTimerRef.current = null;
      }, 2500);
    } finally {
      setUpdateBusy(false);
    }
  }

  async function copyText(text: string, onDone: (v: boolean) => void, message: string) {
    try {
      await navigator.clipboard.writeText(text);
      onDone(true);
      notify(message, "success");
      window.setTimeout(() => onDone(false), 1800);
    } catch {
      notify("请手动复制");
    }
  }

  const hasIssue = offlineError || Boolean(status?.backend_unavailable) || (status?.queued ?? 0) > 0;
  const issueBanner = offlineError
    ? "本地后台服务未响应，正在尝试重连…"
    : status?.backend_unavailable
      ? `云端服务暂不可达，已本地暂存 ${status.queued} 条记录`
      : status && status.queued > 0
        ? `正在同步，队列剩余 ${status.queued} 条`
        : "";

  const backendDisplay = status?.backend || "默认本地服务";
  const workspaceUrl = status?.backend
    ? `${status.backend.replace(/\/$/, "")}/user/`
    : "http://127.0.0.1:17865/user/";

  const chromeProps = {
    isMac,
    isDesktop,
    theme,
    onToggleTheme: () => setTheme((t) => (t === "dark" ? "light" : "dark")),
    onMinimize: () => native && void native.invoke("minimize_window"),
    onMaximize: () => native && void native.invoke("toggle_maximize"),
    onHide: () => native && void native.invoke("hide_window"),
  };

  // 启动态
  if (!status && !offlineError) {
    return (
      <DesktopShell isDesktop={isDesktop} isMac={isMac} theme={theme}>
        <WindowChromeBar {...chromeProps} />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[var(--dc-muted)]">
          <BrandMark size="md" className="h-[36px] w-[36px] rounded-[10px]" />
          <div role="status" className="inline-flex items-center gap-2 text-[12.5px]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--dc-accent)]" aria-hidden="true" />
            <span>正在启动本地服务…</span>
          </div>
        </div>
      </DesktopShell>
    );
  }

  // 未登录态：固定顶部视觉锚点，切换授权/密码方式时 Logo 与标题零跳动
  if (!status?.email) {
    return (
      <DesktopShell isDesktop={isDesktop} isMac={isMac} theme={theme}>
        <WindowChromeBar {...chromeProps} />

        <main className="flex flex-1 flex-col items-center px-6 pt-[42px] pb-4">
          <div className="w-full max-w-[356px]">
            <div className="mb-5 flex flex-col items-center text-center">
              <BrandMark size="md" className="h-[38px] w-[38px] rounded-[10.5px]" />
              <h1
                id="welcome-name"
                className="mt-3 text-[18px] font-semibold tracking-[-0.025em] text-[var(--dc-ink)]"
              >
                DevContext
              </h1>
            </div>

            <section aria-labelledby="welcome-name" className="dc-win-card overflow-hidden p-4">
              <div
                role="tablist"
                aria-label="登录方式"
                className="mb-4 grid grid-cols-2 rounded-[8px] bg-[var(--dc-wash)] p-[3px] text-[12px]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={!passwordMode}
                  onClick={() => {
                    setPasswordMode(false);
                    setAuthError("");
                  }}
                  className={`h-[28px] rounded-[6px] font-medium transition-all cursor-pointer ${
                    !passwordMode
                      ? "bg-[var(--dc-surface)] text-[var(--dc-ink)] shadow-[0_1px_2px_rgba(15,23,42,0.08),inset_0_1px_0_var(--dc-specular)]"
                      : "text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                  }`}
                >
                  工作台授权
                </button>
                <button
                  id="method"
                  type="button"
                  role="tab"
                  aria-selected={passwordMode}
                  onClick={() => {
                    setPasswordMode(true);
                    setAuthError("");
                  }}
                  className={`h-[28px] rounded-[6px] font-medium transition-all cursor-pointer ${
                    passwordMode
                      ? "bg-[var(--dc-surface)] text-[var(--dc-ink)] shadow-[0_1px_2px_rgba(15,23,42,0.08),inset_0_1px_0_var(--dc-specular)]"
                      : "text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                  }`}
                >
                  账号密码
                </button>
              </div>

              {!passwordMode && !pairing && (
                <div className="space-y-3.5">
                  <p className="text-[12px] leading-relaxed text-[var(--dc-muted)]">
                    在浏览器中确认本机设备码，无需在本机输入密码。
                  </p>
                  <button
                    id="pair"
                    type="button"
                    disabled={pairingBusy}
                    onClick={() => void startPairing()}
                    className="dc-win-btn-accent inline-flex h-[36px] w-full items-center justify-center gap-2 px-4 text-[13px] font-medium disabled:opacity-60 cursor-pointer"
                  >
                    {pairingBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    <span>{pairingBusy ? "正在生成设备码…" : "前往工作台授权"}</span>
                  </button>
                </div>
              )}

              {!passwordMode && pairing && (
                <div className="dc-animate-in space-y-3">
                  <div className="flex items-center justify-between text-[11.5px] text-[var(--dc-muted)]">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--dc-accent)]" />
                      等待浏览器确认
                    </span>
                    <span>10 分钟内有效</span>
                  </div>

                  <button
                    type="button"
                    onClick={() => void copyText(pairing.code, setCodeCopied, "已复制设备码")}
                    title="点击复制设备码"
                    className="flex w-full items-center justify-between rounded-[8px] border border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] px-3.5 py-2.5 transition-colors cursor-pointer"
                  >
                    <output
                      id="device-code"
                      aria-label="设备码"
                      className="dc-selectable font-mono text-[18px] font-semibold tracking-[0.18em] text-[var(--dc-ink)]"
                    >
                      {pairing.code}
                    </output>
                    <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--dc-accent)]">
                      {codeCopied ? (
                        <Check className="h-3.5 w-3.5 text-[var(--dc-ok)]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>{codeCopied ? "已复制" : "复制"}</span>
                    </span>
                  </button>

                  <div className="grid grid-cols-2 gap-2">
                    {isDesktop ? (
                      <button
                        type="button"
                        onClick={() => void handleReopen()}
                        className="dc-win-btn-accent inline-flex h-[32px] items-center justify-center px-3 text-[12.5px] font-medium cursor-pointer"
                      >
                        打开浏览器
                      </button>
                    ) : (
                      <a
                        id="web-confirm"
                        href={pairing.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="dc-win-btn-accent inline-flex h-[32px] items-center justify-center gap-1 px-3 text-[12.5px] font-medium no-underline"
                      >
                        <span>去浏览器确认</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    )}
                    <button
                      id="renew"
                      type="button"
                      disabled={pairingBusy}
                      onClick={() => void startPairing()}
                      className="dc-win-btn inline-flex h-[32px] items-center justify-center gap-1.5 px-3 text-[12.5px] font-medium disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      <span>刷新设备码</span>
                    </button>
                  </div>
                </div>
              )}

              {passwordMode && (
                <form id="credentials" onSubmit={handleCredentialLogin} className="dc-animate-in space-y-3">
                  <div>
                    <label htmlFor="gw-email" className="block text-[12px] font-medium text-[var(--dc-ink-secondary)]">
                      邮箱
                    </label>
                    <input
                      id="gw-email"
                      name="email"
                      type="email"
                      autoFocus
                      autoComplete="username"
                      required
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        setAuthError("");
                      }}
                      placeholder="name@company.com"
                      className="mt-1 h-[34px] w-full rounded-[7px] border border-[var(--dc-win-border-strong)] bg-[var(--dc-surface)] px-2.5 text-[13px] text-[var(--dc-ink)] shadow-[inset_0_1px_2px_rgba(15,23,42,0.03)] transition-all placeholder:text-[var(--dc-faint)] focus:border-[var(--dc-primary)] focus:shadow-[0_0_0_3px_rgba(18,23,38,0.08)]"
                    />
                  </div>
                  <div>
                    <label htmlFor="gw-password" className="block text-[12px] font-medium text-[var(--dc-ink-secondary)]">
                      密码
                    </label>
                    <div className="relative mt-1">
                      <input
                        id="gw-password"
                        name="password"
                        type={revealPassword ? "text" : "password"}
                        autoComplete="current-password"
                        required
                        placeholder="请输入密码"
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          setAuthError("");
                        }}
                        className="h-[34px] w-full rounded-[7px] border border-[var(--dc-win-border-strong)] bg-[var(--dc-surface)] pl-2.5 pr-9 text-[13px] text-[var(--dc-ink)] shadow-[inset_0_1px_2px_rgba(15,23,42,0.03)] transition-all placeholder:text-[var(--dc-faint)] focus:border-[var(--dc-primary)] focus:shadow-[0_0_0_3px_rgba(18,23,38,0.08)]"
                      />
                      <button
                        type="button"
                        aria-label={revealPassword ? "隐藏密码" : "显示密码"}
                        onClick={() => setRevealPassword((v) => !v)}
                        className="absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-[5px] text-[var(--dc-muted)] hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] cursor-pointer"
                      >
                        {revealPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={loginBusy}
                    className="dc-win-btn-accent inline-flex h-[36px] w-full items-center justify-center gap-1.5 text-[13px] font-medium disabled:opacity-60 cursor-pointer"
                  >
                    {loginBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    <span>{loginBusy ? "登录中…" : "登录"}</span>
                  </button>
                </form>
              )}

              {authError && (
                <div
                  id="auth-error"
                  role="alert"
                  className="mt-3 rounded-[7px] border border-[var(--dc-danger-line)] bg-[var(--dc-danger-wash)] px-3 py-2 text-[12px] text-[var(--dc-danger)]"
                >
                  {authError}
                </div>
              )}
            </section>
          </div>
        </main>

        <footer className="flex h-[32px] shrink-0 items-center justify-between border-t border-[var(--dc-line-subtle)] px-4 text-[11px] text-[var(--dc-faint)]">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <span
              className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                offlineError || status?.backend_unavailable ? "bg-amber-500" : "bg-emerald-500"
              }`}
            />
            <span>{offlineError ? "本地服务重连中" : "v0.1.0"}</span>
          </span>
          {isDesktop && (
            <button
              type="button"
              disabled={updateBusy}
              onClick={() => void handleUpdateClick()}
              className="rounded-[4px] px-1.5 py-0.5 text-[11px] text-[var(--dc-muted)] hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] disabled:opacity-50 cursor-pointer"
            >
              {updateMessage || (updateVersion ? "更新并重启" : "检查更新")}
            </button>
          )}
        </footer>
      </DesktopShell>
    );
  }

  // 已登录态：极简原生 macOS 左右分栏结构（左浅灰导航与账号，右纯白主工作区）
  return (
    <DesktopShell isDesktop={isDesktop} isMac={isMac} theme={theme}>
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 左侧栏：顶部留白给交通灯（零多余 DevContext），上方导航，底部独立账号菜单 */}
        <aside className="flex w-[228px] shrink-0 flex-col border-r border-[var(--dc-line-subtle)] bg-[var(--dc-paper)]">
          <div
            data-tauri-drag-region
            onDoubleClick={chromeProps.onMaximize}
            className="h-[38px] shrink-0"
          />

          <nav aria-label="主导航" className="space-y-1 px-2.5 pt-1">
            <button
              type="button"
              onClick={() => setView("repos")}
              className={`flex h-[34px] w-full items-center justify-between rounded-[8px] px-2.5 text-[13px] transition-colors cursor-pointer ${
                view === "repos"
                  ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-ink)] shadow-[0_1px_2px_rgba(15,23,42,0.06),inset_0_1px_0_var(--dc-specular)]"
                  : "text-[var(--dc-ink-secondary)] hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)]"
              }`}
            >
              <span className="inline-flex items-center gap-2.5">
                <FolderGit2 className="h-[15px] w-[15px] opacity-80" aria-hidden="true" />
                <span>同步仓库</span>
              </span>
              {status.repositories.length > 0 && (
                <span className="text-[11px] tabular-nums text-[var(--dc-muted)]">
                  {status.repositories.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setView("activity")}
              className={`flex h-[34px] w-full items-center justify-between rounded-[8px] px-2.5 text-[13px] transition-colors cursor-pointer ${
                view === "activity"
                  ? "bg-[var(--dc-surface)] font-medium text-[var(--dc-ink)] shadow-[0_1px_2px_rgba(15,23,42,0.06),inset_0_1px_0_var(--dc-specular)]"
                  : "text-[var(--dc-ink-secondary)] hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)]"
              }`}
            >
              <span className="inline-flex items-center gap-2.5">
                <Activity className="h-[15px] w-[15px] opacity-80" aria-hidden="true" />
                <span>运行状态</span>
              </span>
              {hasIssue && <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />}
            </button>
          </nav>

          <div className="flex-1" />

          {/* 底部独立账号区 */}
          <div ref={accountMenuRef} className="relative border-t border-[var(--dc-line-subtle)] p-2.5">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={accountMenuOpen}
              onClick={() => setAccountMenuOpen((v) => !v)}
              className="group flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left transition-colors hover:bg-[var(--dc-wash)] cursor-pointer"
            >
              <span
                className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px] text-[11px] font-semibold text-white"
                style={{
                  background: "linear-gradient(180deg, #272f45 0%, #121726 100%)",
                  boxShadow: "inset 0 1px 0 rgba(255,255,255,0.2)",
                }}
              >
                {emailInitial(status.email)}
              </span>
              <span
                id="state"
                title={status.email}
                className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--dc-ink)]"
              >
                {status.email}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 shrink-0 text-[var(--dc-faint)] transition-transform duration-150 group-hover:text-[var(--dc-muted)] ${
                  accountMenuOpen ? "rotate-180" : ""
                }`}
                aria-hidden="true"
              />
            </button>

            {accountMenuOpen && (
              <div
                role="menu"
                className="dc-animate-in absolute bottom-full left-2.5 right-2.5 z-30 mb-1.5 overflow-hidden rounded-[10px] border border-[var(--dc-win-border-strong)] bg-[var(--dc-surface)] p-1 shadow-[0_12px_28px_-8px_rgba(15,23,42,0.22)]"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    void handleOpenWorkspace(workspaceUrl);
                  }}
                  className="flex w-full items-center justify-between rounded-[7px] px-2.5 py-1.5 text-[12px] font-medium text-[var(--dc-ink)] transition-colors hover:bg-[var(--dc-wash)] cursor-pointer"
                >
                  <span>打开工作台</span>
                  <ArrowUpRight className="h-3.5 w-3.5 text-[var(--dc-muted)]" aria-hidden="true" />
                </button>
                {isDesktop && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={updateBusy}
                    onClick={() => {
                      setAccountMenuOpen(false);
                      void handleUpdateClick();
                    }}
                    className="flex w-full items-center justify-between rounded-[7px] px-2.5 py-1.5 text-[12px] text-[var(--dc-ink-secondary)] transition-colors hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] disabled:opacity-50 cursor-pointer"
                  >
                    <span>{updateMessage || (updateVersion ? "更新并重启" : "检查更新")}</span>
                    <span className="font-mono text-[10.5px] text-[var(--dc-faint)]">v0.1.0</span>
                  </button>
                )}
                <div className="my-1 h-px bg-[var(--dc-line-subtle)]" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    setLogoutOpen(true);
                  }}
                  className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-[12px] text-[var(--dc-danger)] transition-colors hover:bg-[var(--dc-danger-wash)] cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>退出登录</span>
                </button>
              </div>
            )}
          </div>
        </aside>

        {/* 右侧主工作区：纯白清爽画布 */}
        <div className="flex min-w-0 flex-1 flex-col bg-[var(--dc-surface)]">
          <header className="flex h-[48px] shrink-0 items-center border-b border-[var(--dc-line-subtle)] pl-5 pr-3">
            <div className="flex items-center gap-2">
              <h1 className="text-[14.5px] font-semibold tracking-[-0.015em] text-[var(--dc-ink)]">
                {view === "repos" ? "同步仓库" : "运行状态"}
              </h1>
              {view === "repos" && status.repositories.length > 0 && (
                <span className="rounded-full bg-[var(--dc-wash)] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[var(--dc-muted)]">
                  {status.repositories.length}
                </span>
              )}
            </div>

            <div
              data-tauri-drag-region
              onDoubleClick={chromeProps.onMaximize}
              className="h-full flex-1"
            />

            <div className="flex h-full items-center gap-1">
              <button
                type="button"
                onClick={chromeProps.onToggleTheme}
                aria-label={theme === "dark" ? "切换浅色" : "切换深色"}
                title={theme === "dark" ? "切换浅色" : "切换深色"}
                className="inline-flex h-[28px] w-[28px] items-center justify-center rounded-[7px] text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] cursor-pointer"
              >
                {theme === "dark" ? (
                  <Sun className="h-[14px] w-[14px]" aria-hidden="true" />
                ) : (
                  <Moon className="h-[14px] w-[14px]" aria-hidden="true" />
                )}
              </button>

              {isDesktop && !isMac && (
                <div className="-mr-3 flex h-full items-stretch">
                  <button
                    type="button"
                    aria-label="最小化"
                    title="最小化"
                    onClick={chromeProps.onMinimize}
                    className="inline-flex h-full w-[38px] items-center justify-center text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash-hover)] hover:text-[var(--dc-ink)] cursor-default"
                  >
                    <Minus className="h-[12px] w-[12px]" strokeWidth={1.6} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="最大化"
                    title="最大化"
                    onClick={chromeProps.onMaximize}
                    className="inline-flex h-full w-[38px] items-center justify-center text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash-hover)] hover:text-[var(--dc-ink)] cursor-default"
                  >
                    <Square className="h-[10px] w-[10px]" strokeWidth={1.7} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="隐藏到系统托盘"
                    title="隐藏到系统托盘"
                    onClick={chromeProps.onHide}
                    className="inline-flex h-full w-[40px] items-center justify-center text-[var(--dc-muted)] transition-colors hover:bg-[#c42b1c] hover:text-white cursor-default"
                  >
                    <X className="h-[12.5px] w-[12.5px]" strokeWidth={1.6} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          </header>

          <main className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-5">
            {issueBanner && (
              <div
                role="status"
                className="flex shrink-0 items-center gap-2 rounded-[9px] border border-[var(--dc-warning-line)] bg-[var(--dc-warning-wash)] px-3.5 py-2 text-[12px] text-[var(--dc-warning)]"
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{issueBanner}</span>
              </div>
            )}

            <section
              aria-label="同步项目"
              aria-hidden={view !== "repos"}
              className={view === "repos" ? "flex min-h-0 flex-1 flex-col" : "hidden"}
            >
                {status.repositories.length > 0 ? (
                  <div className="min-h-0 flex-1 overflow-y-auto rounded-[10px] border border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)]/55 divide-y divide-[var(--dc-line-subtle)]">
                    {status.repositories.map((repo) => {
                      const { name, hostPath } = repoDisplay(repo.remote);
                      return (
                        <div
                          key={repo.remote}
                          className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-[var(--dc-wash)]"
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border border-[var(--dc-line-subtle)] bg-[var(--dc-surface)] text-[var(--dc-ink-secondary)]">
                              <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </span>
                            <div className="min-w-0">
                              <div className="truncate text-[13px] font-medium text-[var(--dc-ink)]">{name}</div>
                              {hostPath && (
                                <div className="truncate font-mono text-[11px] text-[var(--dc-faint)]" title={repo.remote}>
                                  {hostPath}
                                </div>
                              )}
                            </div>
                          </div>
                          <span
                            className="shrink-0 text-[11.5px] tabular-nums text-[var(--dc-muted)]"
                            title={formatDateTime(repo.time, true)}
                          >
                            {formatRelativeSync(repo.time)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
                    <span className="flex h-11 w-11 items-center justify-center rounded-[12px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] text-[var(--dc-muted)] shadow-[inset_0_1px_0_var(--dc-specular),0_2px_6px_-2px_rgba(15,23,42,0.06)]">
                      <FolderGit2 className="h-[19px] w-[19px]" aria-hidden="true" />
                    </span>
                    <p className="mt-3.5 text-[13.5px] font-medium tracking-[-0.01em] text-[var(--dc-ink)]">
                      暂无已同步仓库
                    </p>
                    <p className="mt-1.5 max-w-[300px] text-[12px] leading-relaxed text-[var(--dc-muted)]">
                      在本地 Git 仓库使用 Codex 开展对话后，会话轨迹将自动同步至此。
                    </p>
                  </div>
                )}
              </section>

            <div
              aria-hidden={view !== "activity"}
              className={view === "activity" ? "flex min-h-0 flex-1 flex-col gap-3.5" : "hidden"}
            >
                <div className="shrink-0 divide-y divide-[var(--dc-line-subtle)] overflow-hidden rounded-[10px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)]/55 text-[12.5px]">
                  <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <span className="text-[var(--dc-muted)]">服务端地址</span>
                    <button
                      type="button"
                      onClick={() => void copyText(backendDisplay, setBackendCopied, "已复制服务端地址")}
                      title="复制"
                      className="inline-flex min-w-0 items-center gap-1.5 rounded-[5px] px-1.5 py-0.5 font-mono text-[11.5px] text-[var(--dc-ink)] hover:bg-[var(--dc-wash)] cursor-pointer"
                    >
                      <span className="dc-selectable truncate">{backendDisplay}</span>
                      {backendCopied ? (
                        <Check className="h-3 w-3 shrink-0 text-[var(--dc-ok)]" />
                      ) : (
                        <Copy className="h-3 w-3 shrink-0 text-[var(--dc-faint)]" />
                      )}
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <span className="text-[var(--dc-muted)]">云端状态</span>
                    <span className="inline-flex items-center gap-1.5 font-medium text-[var(--dc-ink)]">
                      <span
                        className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                          offlineError || status.backend_unavailable ? "bg-amber-500" : "bg-emerald-500"
                        }`}
                      />
                      {offlineError ? "本地未响应" : status.backend_unavailable ? "重连中" : "已连接"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <span className="text-[var(--dc-muted)]">待上报队列</span>
                    <span className="tabular-nums text-[var(--dc-ink)]">{status.queued} 条</span>
                  </div>
                  {isDesktop && (
                    <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                      <span className="text-[var(--dc-muted)]">客户端版本</span>
                      <div className="flex items-center gap-2.5">
                        <span className="font-mono text-[11.5px] text-[var(--dc-muted)]">v0.1.0</span>
                        <button
                          type="button"
                          disabled={updateBusy}
                          onClick={() => void handleUpdateClick()}
                          className="dc-win-btn px-2 py-0.5 text-[11.5px] font-medium disabled:opacity-50 cursor-pointer"
                        >
                          {updateMessage || (updateVersion ? "更新并重启" : "检查更新")}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[10px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)]/55">
                  <div className="shrink-0 border-b border-[var(--dc-line-subtle)] px-4 py-2 text-[11.5px] font-medium text-[var(--dc-muted)]">
                    最近同步活动
                  </div>
                  {status.activity.length > 0 ? (
                    <div className="min-h-0 flex-1 divide-y divide-[var(--dc-line-subtle)] overflow-y-auto text-[12px]">
                      {status.activity.slice(0, 12).map((item, idx) => (
                        <div key={`${item.time}-${idx}`} className="flex items-center justify-between gap-3 px-4 py-2">
                          <span className="text-[var(--dc-ink)]">{EVENT_LABELS[item.kind] || item.kind}</span>
                          <div className="flex items-center gap-2.5">
                            <span className="font-mono text-[11px] tabular-nums text-[var(--dc-faint)]">
                              {formatDateTime(item.time, true)}
                            </span>
                            <Badge tone={item.delivered ? "success" : "warning"}>
                              {item.delivered ? "已送达" : "排队"}
                            </Badge>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="flex flex-1 items-center justify-center text-[12px] text-[var(--dc-faint)]">
                      暂无同步记录
                    </div>
                  )}
                </div>
              </div>
          </main>
        </div>
      </div>

      <Modal
        open={logoutOpen}
        title="退出当前账号"
        maxWidthClass="max-w-[360px]"
        busy={logoutBusy}
        onClose={() => setLogoutOpen(false)}
        footer={
          <>
            <Button size="sm" variant="secondary" disabled={logoutBusy} onClick={() => setLogoutOpen(false)}>
              取消
            </Button>
            <Button size="sm" variant="danger" loading={logoutBusy} onClick={() => void handleLogout()}>
              确认退出
            </Button>
          </>
        }
      >
        <p className="text-[12.5px] leading-relaxed text-[var(--dc-ink-secondary)]">
          退出 <code className="rounded bg-[var(--dc-wash)] px-1 py-0.5 font-mono text-[12px]">{status.email}</code> 后将暂停后台同步。
        </p>
      </Modal>
    </DesktopShell>
  );
}

export function GatewayApp() {
  return (
    <ToastProvider>
      <GatewayInner />
    </ToastProvider>
  );
}
