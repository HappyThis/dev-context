import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Check,
  Cloud,
  Copy,
  ExternalLink,
  FolderGit2,
  KeyRound,
  Layers,
  LayoutGrid,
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

function formatHost(backend?: string): string {
  if (!backend) return "127.0.0.1";
  try {
    return new URL(backend).host;
  } catch {
    return backend.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  }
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
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

interface WinCaptionControlsProps {
  isMac: boolean;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onMinimize: () => void;
  onMaximize: () => void;
  onHide: () => void;
}

// Win11 原生规范通顶窗口控制区（仅占右侧，无横贯标题栏、无重复 Logo）
function WinCaptionControls({
  isMac,
  theme,
  onToggleTheme,
  onMinimize,
  onMaximize,
  onHide,
}: WinCaptionControlsProps) {
  return (
    <div className="flex h-[36px] shrink-0 items-stretch">
      <div
        data-tauri-drag-region
        onDoubleClick={onMaximize}
        className="flex-1"
      />
      <div className="flex items-center">
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={theme === "dark" ? "浅色外观" : "深色外观"}
          title={theme === "dark" ? "浅色外观" : "深色外观"}
          className="mr-0.5 inline-flex h-[28px] w-[30px] items-center justify-center rounded-[4px] text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash-hover)] hover:text-[var(--dc-ink)] cursor-default"
        >
          {theme === "dark" ? <Sun className="h-[13px] w-[13px]" /> : <Moon className="h-[13px] w-[13px]" />}
        </button>

        {!isMac && (
          <div className="flex h-full items-stretch">
            <button
              type="button"
              aria-label="最小化"
              title="最小化"
              onClick={onMinimize}
              className="inline-flex h-full w-[42px] items-center justify-center text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash-hover)] hover:text-[var(--dc-ink)] cursor-default"
            >
              <Minus className="h-[12px] w-[12px]" strokeWidth={1.6} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="最大化"
              title="最大化"
              onClick={onMaximize}
              className="inline-flex h-full w-[42px] items-center justify-center text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash-hover)] hover:text-[var(--dc-ink)] cursor-default"
            >
              <Square className="h-[10px] w-[10px]" strokeWidth={1.7} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="隐藏到系统托盘"
              title="隐藏到系统托盘"
              onClick={onHide}
              className="inline-flex h-full w-[44px] items-center justify-center text-[var(--dc-muted)] transition-colors hover:bg-[#c42b1c] hover:text-white cursor-default"
            >
              <X className="h-[12.5px] w-[12.5px]" strokeWidth={1.6} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

interface WinMicaShellProps {
  isDesktop: boolean;
  theme: "light" | "dark";
  children: ReactNode;
}

// Windows 11 原生通顶 Mica 窗体（桌面端背景透明透出系统 Mica；浏览器预览呈现 720x480 原生窗体）
function WinMicaShell({ isDesktop, theme, children }: WinMicaShellProps) {
  const surface = (
    <div
      className={`flex overflow-hidden text-[var(--dc-ink)] ${
        isDesktop
          ? "h-dvh w-screen bg-[var(--dc-win-rail)]"
          : `h-[480px] w-[720px] max-w-full rounded-[8px] border border-[var(--dc-win-border-strong)] shadow-[0_24px_60px_-18px_rgba(0,0,0,0.28)] ${
              theme === "dark" ? "bg-[#202020]" : "bg-[#f0f3f8]"
            }`
      }`}
    >
      {children}
    </div>
  );

  if (isDesktop) return surface;
  return (
    <div
      className={`flex min-h-dvh w-full items-center justify-center p-6 ${
        theme === "dark" ? "bg-[#111318]" : "bg-[#dce3ee]"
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
  const [offlineError, setOfflineError] = useState(false);

  const [passwordMode, setPasswordMode] = useState(false);
  const [pairing, setPairing] = useState<PairingState | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [codeCopied, setCodeCopied] = useState(false);
  const [backendCopied, setBackendCopied] = useState(false);
  const [authError, setAuthError] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);

  const [view, setView] = useState<"home" | "diag">("home");
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);

  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  const [updateMessage, setUpdateMessage] = useState("");
  const [updateBusy, setUpdateBusy] = useState(false);

  // 同步 WebView 透明 Mica 类、主题属性与系统 DWM Mica 材质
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

  const fetchStatus = useCallback(async () => {
    try {
      const next: GatewayStatus = native
        ? await native.invoke<GatewayStatus>("status")
        : await (await fetch("/status", { cache: "no-store" })).json();
      setStatus(next);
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
      setAuthError("无法打开默认浏览器，可改用邮箱登录。");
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
      setView("home");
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

  async function handleUpdateClick() {
    if (!native || updateBusy) return;
    setUpdateBusy(true);
    try {
      if (updateVersion) {
        await native.invoke("install_update", { version: updateVersion });
      } else {
        const found = await native.invoke<string | null>("check_update");
        setUpdateVersion(found);
        setUpdateMessage(found ? `新版本 ${found}` : "已是最新");
      }
    } catch {
      setUpdateMessage("暂无更新");
      setUpdateVersion(null);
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
    ? "本机服务未响应，正在重连…"
    : status?.backend_unavailable
      ? `云端暂不可达，已暂存 ${status.queued} 条`
      : status && status.queued > 0
        ? `同步中：剩余 ${status.queued} 条`
        : "";

  const workspaceUrl = status?.backend
    ? `${status.backend.replace(/\/$/, "")}/user/`
    : "http://127.0.0.1:17865/user/";

  const captionProps: WinCaptionControlsProps = {
    isMac,
    theme,
    onToggleTheme: () => setTheme((t) => (t === "dark" ? "light" : "dark")),
    onMinimize: () => native && void native.invoke("minimize_window"),
    onMaximize: () => native && void native.invoke("toggle_maximize"),
    onHide: () => native && void native.invoke("hide_window"),
  };

  // 启动态
  if (!status && !offlineError) {
    return (
      <WinMicaShell isDesktop={isDesktop} theme={theme}>
        <div className="flex flex-1 flex-col">
          <WinCaptionControls {...captionProps} />
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[var(--dc-muted)]">
            <BrandMark size="md" />
            <div role="status" className="inline-flex items-center gap-2 text-[12.5px]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--dc-accent)]" aria-hidden="true" />
              <span>正在启动…</span>
            </div>
          </div>
        </div>
      </WinMicaShell>
    );
  }

  // 未登录态：极简 WinUI 3 通顶连接页（零废话宣传文案）
  if (!status?.email) {
    return (
      <WinMicaShell isDesktop={isDesktop} theme={theme}>
        <div className="flex flex-1 flex-col">
          {/* 单一融合顶栏：仅右上角窗口控件，左上角唯一品牌标 */}
          <div className="flex h-[36px] shrink-0 items-stretch">
            <div
              data-tauri-drag-region
              onDoubleClick={captionProps.onMaximize}
              className={`flex items-center gap-2 ${isMac ? "pl-[74px]" : "pl-3.5"}`}
            >
              <BrandMark size="sm" />
              <span data-tauri-drag-region className="text-[12.5px] font-semibold text-[var(--dc-ink)]">
                DevContext
              </span>
            </div>
            <div className="flex-1">
              <WinCaptionControls {...captionProps} />
            </div>
          </div>

          <main className="flex flex-1 flex-col items-center justify-center px-6 pb-8">
            <div className="w-full max-w-[336px]">
              <div className="mb-5 flex flex-col items-center">
                <BrandMark size="lg" />
                <h1 id="welcome-name" className="mt-3 text-[18px] font-semibold tracking-[-0.02em] text-[var(--dc-ink)]">
                  DevContext
                </h1>
              </div>

              <section aria-labelledby="welcome-name" className="dc-win-card overflow-hidden">
                {!passwordMode && !pairing && (
                  <div className="p-4">
                    <button
                      id="pair"
                      type="button"
                      disabled={pairingBusy}
                      onClick={() => void startPairing()}
                      className="dc-win-btn-accent inline-flex h-[34px] w-full items-center justify-center gap-2 px-4 text-[13px] font-medium disabled:opacity-60 cursor-pointer"
                    >
                      {pairingBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                      <span>{pairingBusy ? "正在申请授权…" : "连接客户工作台"}</span>
                    </button>
                  </div>
                )}

                {!passwordMode && pairing && (
                  <div className="dc-animate-in space-y-3 p-4">
                    <button
                      type="button"
                      onClick={() => void copyText(pairing.code, setCodeCopied, "已复制设备码")}
                      title="复制设备码"
                      className="flex w-full items-center justify-between rounded-[5px] border border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] px-3.5 py-2.5 transition-colors cursor-pointer"
                    >
                      <output
                        id="device-code"
                        aria-label="设备码"
                        className="dc-selectable font-mono text-[19px] font-semibold tracking-[0.18em] text-[var(--dc-ink)]"
                      >
                        {pairing.code}
                      </output>
                      <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--dc-accent)]">
                        {codeCopied ? <Check className="h-3.5 w-3.5 text-[var(--dc-ok)]" /> : <Copy className="h-3.5 w-3.5" />}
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
                          打开浏览器确认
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
                        <span>重新获取</span>
                      </button>
                    </div>
                  </div>
                )}

                {passwordMode && (
                  <form id="credentials" onSubmit={handleCredentialLogin} className="dc-animate-in space-y-2.5 p-4">
                    <label className="block text-[12px] text-[var(--dc-muted)]">
                      邮箱
                      <input
                        name="email"
                        type="email"
                        autoFocus
                        autoComplete="username"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="name@company.com"
                        className="mt-1 h-[32px] w-full rounded-[4px] border border-[var(--dc-win-border-strong)] bg-[var(--dc-surface)] px-2.5 text-[13px] text-[var(--dc-ink)] focus:border-[var(--dc-accent)]"
                      />
                    </label>
                    <label className="block text-[12px] text-[var(--dc-muted)]">
                      密码
                      <input
                        name="password"
                        type="password"
                        autoComplete="current-password"
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="mt-1 h-[32px] w-full rounded-[4px] border border-[var(--dc-win-border-strong)] bg-[var(--dc-surface)] px-2.5 text-[13px] text-[var(--dc-ink)] focus:border-[var(--dc-accent)]"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={loginBusy}
                      className="dc-win-btn-accent mt-1 inline-flex h-[34px] w-full items-center justify-center gap-1.5 text-[13px] font-medium disabled:opacity-60 cursor-pointer"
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
                    className="border-t border-[var(--dc-danger-line)] bg-[var(--dc-danger-wash)] px-4 py-2 text-[12px] text-[var(--dc-danger)]"
                  >
                    {authError}
                  </div>
                )}

                <button
                  id="method"
                  type="button"
                  aria-expanded={passwordMode}
                  onClick={() => {
                    setPasswordMode((v) => !v);
                    setAuthError("");
                  }}
                  className="flex w-full items-center justify-center gap-1.5 border-t border-[var(--dc-win-border)] px-4 py-2.5 text-[12px] text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] cursor-pointer"
                >
                  <KeyRound className="h-3 w-3" aria-hidden="true" />
                  <span>{passwordMode ? "使用浏览器授权" : "使用邮箱和密码"}</span>
                </button>
              </section>
            </div>
          </main>

          <footer className="flex h-[28px] shrink-0 items-center justify-between px-4 text-[11px] text-[var(--dc-faint)]">
            <span className="inline-flex items-center gap-1.5">
              <span className={`h-1.5 w-1.5 rounded-full ${offlineError ? "bg-amber-500" : "bg-emerald-500"}`} />
              {offlineError ? "服务重连中" : "v0.1.0"}
            </span>
            {isDesktop && (
              <button
                type="button"
                disabled={updateBusy}
                onClick={() => void handleUpdateClick()}
                className="rounded-[4px] px-1.5 py-0.5 text-[11px] text-[var(--dc-muted)] hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] disabled:opacity-50 cursor-default"
              >
                {updateMessage || (updateVersion ? "更新并重启" : "检查更新")}
              </button>
            )}
          </footer>
        </div>
      </WinMicaShell>
    );
  }

  // 已登录态：纯正 Windows 11 通顶 Mica 原生设置应用（左侧真 Mica 通顶直达第 0 像素，右侧 Fluent 2 扁平层板）
  const hostShort = formatHost(status.backend);
  const backendDisplay = status.backend || "默认本地服务";

  return (
    <WinMicaShell isDesktop={isDesktop} theme={theme}>
      {/* 左侧真 Mica 导航栏（从窗口最顶边第 0 像素直通底部，全局唯一品牌标） */}
      <aside className="flex w-[204px] shrink-0 flex-col justify-between">
        <div>
          {/* 通顶拖动品牌区 */}
          <div
            data-tauri-drag-region
            onDoubleClick={captionProps.onMaximize}
            className={`flex h-[48px] items-center gap-2.5 px-3.5 ${isMac ? "pt-6" : ""}`}
          >
            <BrandMark size="sm" />
            <span data-tauri-drag-region className="truncate text-[13px] font-semibold text-[var(--dc-ink)]">
              DevContext
            </span>
          </div>

          {/* Win11 NavigationView 侧边指示条导航 */}
          <nav aria-label="主导航" className="mt-1 space-y-0.5 px-2">
            <button
              type="button"
              onClick={() => setView("home")}
              className={`relative flex h-[34px] w-full items-center justify-between rounded-[5px] px-2.5 text-[13px] transition-colors cursor-default ${
                view === "home"
                  ? "bg-[var(--dc-wash-hover)] font-medium text-[var(--dc-ink)]"
                  : "text-[var(--dc-ink-secondary)] hover:bg-[var(--dc-wash)]"
              }`}
            >
              {view === "home" && (
                <span className="absolute left-0 top-1/2 h-[16px] w-[3px] -translate-y-1/2 rounded-full bg-[var(--dc-accent)]" />
              )}
              <span className="inline-flex items-center gap-2.5">
                <LayoutGrid className="h-[15px] w-[15px] opacity-85" aria-hidden="true" />
                <span>概览</span>
              </span>
              {status.repositories.length > 0 && (
                <span className="font-mono text-[11px] tabular-nums text-[var(--dc-muted)]">
                  {status.repositories.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setView("diag")}
              className={`relative flex h-[34px] w-full items-center justify-between rounded-[5px] px-2.5 text-[13px] transition-colors cursor-default ${
                view === "diag"
                  ? "bg-[var(--dc-wash-hover)] font-medium text-[var(--dc-ink)]"
                  : "text-[var(--dc-ink-secondary)] hover:bg-[var(--dc-wash)]"
              }`}
            >
              {view === "diag" && (
                <span className="absolute left-0 top-1/2 h-[16px] w-[3px] -translate-y-1/2 rounded-full bg-[var(--dc-accent)]" />
              )}
              <span className="inline-flex items-center gap-2.5">
                <Activity className="h-[15px] w-[15px] opacity-85" aria-hidden="true" />
                <span>连接诊断</span>
              </span>
              {hasIssue && <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />}
            </button>
          </nav>
        </div>

        {/* 底部版本 + 简洁账号行 */}
        <div className="space-y-1.5 p-2.5">
          {isDesktop && (
            <div className="flex items-center justify-between px-1.5 text-[11px] text-[var(--dc-faint)]">
              <span>v0.1.0</span>
              <button
                type="button"
                disabled={updateBusy}
                onClick={() => void handleUpdateClick()}
                className="rounded-[4px] px-1.5 py-0.5 text-[11px] text-[var(--dc-muted)] hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] disabled:opacity-50 cursor-default"
              >
                {updateMessage || (updateVersion ? "更新并重启" : "检查更新")}
              </button>
            </div>
          )}

          <div className="dc-win-card flex items-center justify-between gap-1.5 px-2.5 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="relative shrink-0">
                <span
                  className="flex h-[26px] w-[26px] items-center justify-center rounded-full text-[11.5px] font-semibold text-white"
                  style={{ background: "linear-gradient(135deg, #6366f1 0%, #3b82f6 100%)" }}
                >
                  {emailInitial(status.email)}
                </span>
                <span
                  className={`absolute -bottom-0.5 -right-0.5 h-[8px] w-[8px] rounded-full border-[1.5px] border-[var(--dc-surface)] ${
                    hasIssue ? "bg-amber-500" : "bg-emerald-500"
                  }`}
                />
              </div>
              <span id="state" title={status.email} className="truncate text-[12px] font-medium text-[var(--dc-ink)]">
                {status.email}
              </span>
            </div>
            <button
              type="button"
              aria-label="退出登录"
              title="退出登录"
              onClick={() => setLogoutOpen(true)}
              className="inline-flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[4px] text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash-hover)] hover:text-[var(--dc-ink)] cursor-default"
            >
              <LogOut className="h-[13px] w-[13px]" aria-hidden="true" />
            </button>
          </div>
        </div>
      </aside>

      {/* 右侧主区域：顶部窗口控制条 + WinUI 3 圆角内容层板（无多余重复标题栏、无 Web 重投影） */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <WinCaptionControls {...captionProps} />

        <main className="flex min-h-0 flex-1 flex-col overflow-y-auto rounded-tl-[8px] border-l border-t border-[var(--dc-win-border)] bg-[var(--dc-win-layer)] px-5 py-4">
          {view === "home" ? (
            <div className="space-y-4">
              {/* 顶部紧凑操作行（直截了当，无营销口号废话） */}
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <h1 className="text-[18px] font-semibold tracking-[-0.02em] text-[var(--dc-ink)]">概览</h1>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      hasIssue
                        ? "bg-[var(--dc-warning-wash)] text-[var(--dc-warning)]"
                        : "bg-[var(--dc-ok-wash)] text-[var(--dc-ok)]"
                    }`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${hasIssue ? "bg-amber-500" : "bg-emerald-500"}`} />
                    {hasIssue ? "重连中" : "运行中"}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => void handleOpenWorkspace(workspaceUrl)}
                  className="dc-win-btn-accent inline-flex h-[32px] shrink-0 items-center gap-1.5 px-3.5 text-[12.5px] font-medium cursor-pointer"
                >
                  <span>打开工作台</span>
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              {issueBanner && (
                <div
                  role="status"
                  className="flex items-center gap-2 rounded-[6px] border border-[var(--dc-warning-line)] bg-[var(--dc-warning-wash)] px-3 py-2 text-[12px] text-[var(--dc-warning)]"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{issueBanner}</span>
                </div>
              )}

              {/* 两格紧凑原生状态条 */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="dc-win-card flex items-center gap-3 px-3.5 py-2.5">
                  <Cloud
                    className={`h-[16px] w-[16px] shrink-0 ${
                      offlineError || status.backend_unavailable ? "text-[var(--dc-warning)]" : "text-[var(--dc-ok)]"
                    }`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="text-[11px] text-[var(--dc-muted)]">云端</div>
                    <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--dc-ink)]">
                      <span>{offlineError || status.backend_unavailable ? "断开" : "已连接"}</span>
                      <span className="truncate font-mono text-[11px] font-normal text-[var(--dc-faint)]">
                        {hostShort}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="dc-win-card flex items-center gap-3 px-3.5 py-2.5">
                  <Layers className="h-[16px] w-[16px] shrink-0 text-[var(--dc-accent)]" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="text-[11px] text-[var(--dc-muted)]">同步队列</div>
                    <div className="text-[12.5px] font-medium tabular-nums text-[var(--dc-ink)]">
                      {status.queued > 0 ? `${status.queued} 条待传` : "已全部同步"}
                    </div>
                  </div>
                </div>
              </div>

              {/* 同步项目列表（WinUI 3 分组列表，空态极简一行） */}
              <section aria-label="同步项目" className="space-y-1.5">
                <div className="flex items-center justify-between px-0.5 text-[12px] font-medium text-[var(--dc-muted)]">
                  <span>同步项目</span>
                  {status.repositories.length > 0 && (
                    <span className="font-mono text-[11px] tabular-nums text-[var(--dc-faint)]">
                      {status.repositories.length}
                    </span>
                  )}
                </div>

                {status.repositories.length > 0 ? (
                  <div className="dc-win-card divide-y divide-[var(--dc-win-border)] overflow-hidden">
                    {status.repositories.map((repo) => {
                      const { name, hostPath } = repoDisplay(repo.remote);
                      return (
                        <div
                          key={repo.remote}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-[var(--dc-wash)]"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <FolderGit2 className="h-[15px] w-[15px] shrink-0 text-[var(--dc-accent)]" aria-hidden="true" />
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
                  <div className="dc-win-card flex items-center gap-2.5 px-3.5 py-3 text-[12.5px] text-[var(--dc-muted)]">
                    <FolderGit2 className="h-[15px] w-[15px] shrink-0 text-[var(--dc-faint)]" aria-hidden="true" />
                    <span>暂无同步项目</span>
                    <span className="ml-auto text-[11.5px] text-[var(--dc-faint)]">在 Git 仓库使用 Codex 后自动显示</span>
                  </div>
                )}
              </section>
            </div>
          ) : (
            /* 连接诊断（零废话副标题，纯 Win11 设置项列表） */
            <div className="space-y-4">
              <h1 className="text-[18px] font-semibold tracking-[-0.02em] text-[var(--dc-ink)]">连接诊断</h1>

              <div className="dc-win-card divide-y divide-[var(--dc-win-border)] overflow-hidden text-[12.5px]">
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <span className="text-[var(--dc-muted)]">服务端地址</span>
                  <button
                    type="button"
                    onClick={() => void copyText(backendDisplay, setBackendCopied, "已复制服务端地址")}
                    title="复制"
                    className="inline-flex min-w-0 items-center gap-1.5 rounded-[4px] px-1.5 py-0.5 font-mono text-[11.5px] text-[var(--dc-ink)] hover:bg-[var(--dc-wash)] cursor-pointer"
                  >
                    <span className="dc-selectable truncate">{backendDisplay}</span>
                    {backendCopied ? (
                      <Check className="h-3 w-3 shrink-0 text-[var(--dc-ok)]" />
                    ) : (
                      <Copy className="h-3 w-3 shrink-0 text-[var(--dc-faint)]" />
                    )}
                  </button>
                </div>
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <span className="text-[var(--dc-muted)]">云端状态</span>
                  <span className="inline-flex items-center gap-1.5 font-medium text-[var(--dc-ink)]">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        offlineError || status.backend_unavailable ? "bg-amber-500" : "bg-emerald-500"
                      }`}
                    />
                    {offlineError ? "本地未响应" : status.backend_unavailable ? "重连中" : "已连接"}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <span className="text-[var(--dc-muted)]">待上报队列</span>
                  <span className="font-mono tabular-nums text-[var(--dc-ink)]">{status.queued}</span>
                </div>
              </div>

              <section className="space-y-1.5">
                <h2 className="px-0.5 text-[12px] font-medium text-[var(--dc-muted)]">最近同步</h2>
                <div className="dc-win-card overflow-hidden">
                  {status.activity.length > 0 ? (
                    <div className="divide-y divide-[var(--dc-win-border)] text-[12px]">
                      {status.activity.slice(0, 12).map((item, idx) => (
                        <div key={`${item.time}-${idx}`} className="flex items-center justify-between gap-3 px-3.5 py-2">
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
                    <div className="px-3.5 py-4 text-[12px] text-[var(--dc-faint)]">暂无记录</div>
                  )}
                </div>
              </section>
            </div>
          )}
        </main>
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
    </WinMicaShell>
  );
}

export function GatewayApp() {
  return (
    <ToastProvider>
      <GatewayInner />
    </ToastProvider>
  );
}
