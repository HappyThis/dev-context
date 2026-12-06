import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  BookOpen,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Globe,
  KeyRound,
  Laptop,
  Loader2,
  LogOut,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Search,
  ShieldCheck,
  Sparkles,
  User,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import type { CommandItem } from "@/components/CommandPalette";
import { friendlyDocTitle } from "@/components/FileTree";
import { LibraryReader } from "@/components/LibraryReader";
import { Modal } from "@/components/Modal";
import { useToast } from "@/components/Toast";
import { apiFetch } from "@/lib/api";
import { ACCESS_LABELS, projectName, splitProjectName, toDatetimeLocalValue } from "@/lib/format";
import type { AnalysisRun, ChatTurn, KnowledgeFiles, ProjectSummary, SessionAccount } from "@/lib/types";
import { useHashParts } from "../useHashParts";
import { AgentChatPanel } from "./AgentChatPanel";
import { ApprovalView } from "./ApprovalView";

interface CustomerAppProps {
  account: SessionAccount;
  onLogout: () => Promise<void>;
}

const INSTALL_PROMPT =
  "请从 https://github.com/HappyThis/dev-context 获取 DevContext，核对官方 Release；如未发布适合本机的安装包，请按 README 从源码构建 Gateway。用 scripts/install_plugin.py 安装 Codex 插件，启动 Gateway，让我在浏览器核对设备码并授权，然后验证 MCP 与 Hooks。";

export function CustomerApp({ account, onLogout }: CustomerAppProps) {
  const parts = useHashParts();
  const { notify } = useToast();

  useEffect(() => {
    const onboardingKey = `dc.live.onboarded.${account.id}`;
    if (!location.hash && !localStorage.getItem(onboardingKey)) {
      localStorage.setItem(onboardingKey, "1");
      location.hash = "#setup";
    }
  }, [account.id]);

  useEffect(() => {
    document.title = "客户工作台 · DevContext";
  }, []);

  const area = parts[0] || "projects";
  const projectId = area === "project" ? parts[1] || "" : "";
  const isReportTab = area === "project" && parts[2] === "report";

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [projectFilter, setProjectFilter] = useState("");
  const [onlyPending, setOnlyPending] = useState(false);

  const [knowledge, setKnowledge] = useState<KnowledgeFiles>({ head: "", files: {} });
  const [chatTurns, setChatTurns] = useState<ChatTurn[]>([]);
  const [projectLoading, setProjectLoading] = useState(false);
  const [mobilePane, setMobilePane] = useState<"doc" | "chat">("doc");
  const [desktopChatOpen, setDesktopChatOpen] = useState(true);

  // 分析操作下拉（收纳低频「按时间分析」）
  const [analyzeMenuOpen, setAnalyzeMenuOpen] = useState(false);
  const analyzeMenuRef = useRef<HTMLDivElement>(null);

  const [watchingAnalysis, setWatchingAnalysis] = useState(false);
  const [watchingChat, setWatchingChat] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const streamRef = useRef<EventSource | null>(null);
  const currentProjectRef = useRef<string>(projectId);
  currentProjectRef.current = projectId;

  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [pairedSuccess, setPairedSuccess] = useState(false);
  const [pairingBusy, setPairingBusy] = useState(false);

  const [pwOpen, setPwOpen] = useState(false);
  const [pwCurrent, setPwCurrent] = useState("");
  const [pwNew, setPwNew] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState("");

  const [timeOpen, setTimeOpen] = useState(false);
  const [timeFrom, setTimeFrom] = useState("");
  const [timeTo, setTimeTo] = useState("");
  const [timeBusy, setTimeBusy] = useState(false);
  const [timeError, setTimeError] = useState("");

  const loadProjects = useCallback(async () => {
    const list = await apiFetch<ProjectSummary[]>("/projects", "GET", undefined, "customer");
    setProjects(list);
    setProjectsLoaded(true);
    return list;
  }, []);

  useEffect(() => {
    void loadProjects().catch((err) => {
      notify(err instanceof Error ? err.message : "加载项目失败", "error");
    });
  }, [loadProjects, refreshTick, notify]);

  useEffect(() => {
    if (!analyzeMenuOpen) return;
    const onPointer = (e: PointerEvent) => {
      if (analyzeMenuRef.current && !analyzeMenuRef.current.contains(e.target as Node)) {
        setAnalyzeMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [analyzeMenuOpen]);

  const activeProject = useMemo(
    () => projects.find((item) => item.id === projectId) ?? null,
    [projects, projectId],
  );
  const canReview = Boolean(activeProject && ["review", "approve"].includes(activeProject.access));

  const displayedAccess = activeProject?.access ?? null;
  useEffect(() => {
    if (!displayedAccess) return;
    let running = false;
    const check = async () => {
      if (running || document.hidden) return;
      running = true;
      try {
        const list = await apiFetch<ProjectSummary[]>("/projects", "GET", undefined, "customer");
        setProjects(list);
      } catch {
        // 静默忽略后台刷新失败
      } finally {
        running = false;
      }
    };
    const timer = window.setInterval(check, 15000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [displayedAccess]);

  const closeStream = useCallback(() => {
    streamRef.current?.close();
    streamRef.current = null;
    setWatchingAnalysis(false);
    setWatchingChat(false);
  }, []);

  const watchRun = useCallback(
    (runId: string, kind: "analysis" | "chat") => {
      closeStream();
      if (kind === "analysis") setWatchingAnalysis(true);
      else setWatchingChat(true);

      const expectedProject = currentProjectRef.current;
      const source = new EventSource(`/api/runs/${runId}/stream`);
      streamRef.current = source;

      source.addEventListener("access-revoked", () => {
        source.close();
        if (streamRef.current === source) {
          streamRef.current = null;
          setWatchingAnalysis(false);
          setWatchingChat(false);
          setRefreshTick((t) => t + 1);
        }
      });

      source.addEventListener("end", async () => {
        source.close();
        if (streamRef.current !== source) return;
        streamRef.current = null;
        setWatchingAnalysis(false);
        setWatchingChat(false);
        try {
          const run = await apiFetch<AnalysisRun>(`/runs/${runId}`, "GET", undefined, "customer");
          if (currentProjectRef.current !== expectedProject) return;
          setRefreshTick((t) => t + 1);
          if (run.kind === "analysis" && run.status === "ready") {
            location.hash = `#project/${expectedProject}/report/${runId}`;
          } else if (run.status === "failed") {
            notify("处理失败，请重试。", "error");
          } else if (run.status === "incomplete") {
            notify("任务未能完成，请重试。", "error");
          }
        } catch (err) {
          notify(err instanceof Error ? err.message : "读取任务状态失败", "error");
        }
      });
    },
    [closeStream, notify],
  );

  useEffect(() => closeStream, [projectId, closeStream]);

  const loadProjectContent = useCallback(async () => {
    if (!activeProject) return;
    setProjectLoading(true);
    try {
      const [k, chat] = await Promise.all([
        apiFetch<KnowledgeFiles>(`/projects/${activeProject.id}/knowledge`, "GET", undefined, "customer"),
        canReview
          ? apiFetch<ChatTurn[]>(`/projects/${activeProject.id}/chat`, "GET", undefined, "customer")
          : Promise.resolve<ChatTurn[]>([]),
      ]);
      setKnowledge(k);
      setChatTurns(chat);
      const pendingChat = [...chat].reverse().find((t) => ["running", "queued"].includes(t.status));
      if (activeProject.active_run) {
        watchRun(activeProject.active_run, "analysis");
      } else if (pendingChat) {
        watchRun(pendingChat.id, "chat");
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "加载项目内容失败", "error");
    } finally {
      setProjectLoading(false);
    }
  }, [activeProject, canReview, watchRun, notify]);

  useEffect(() => {
    if (area === "project" && activeProject) {
      void loadProjectContent();
    }
  }, [area, activeProject?.id, activeProject?.head, activeProject?.access, refreshTick, loadProjectContent]);

  async function triggerAnalyze() {
    if (!activeProject || watchingAnalysis) return;
    try {
      const run = await apiFetch<{ id: string }>(`/projects/${activeProject.id}/analyze`, "POST", {}, "customer");
      watchRun(run.id, "analysis");
    } catch (err) {
      notify(err instanceof Error ? err.message : "无法发起分析", "error");
    }
  }

  function applyQuickRange(hours: number) {
    const now = new Date();
    const start = new Date(now.getTime() - hours * 3600 * 1000);
    setTimeFrom(toDatetimeLocalValue(start));
    setTimeTo(toDatetimeLocalValue(now));
  }

  async function submitTimeAnalyze(event: FormEvent) {
    event.preventDefault();
    if (!activeProject || timeBusy) return;
    setTimeBusy(true);
    setTimeError("");
    try {
      const run = await apiFetch<{ id: string }>(
        `/projects/${activeProject.id}/analyze`,
        "POST",
        {
          occurred_from: new Date(timeFrom).toISOString(),
          occurred_to: new Date(timeTo).toISOString(),
        },
        "customer",
      );
      setTimeOpen(false);
      notify("已创建时间范围分析", "success");
      watchRun(run.id, "analysis");
    } catch (err) {
      setTimeError(err instanceof Error ? err.message : "发起时间范围分析失败");
    } finally {
      setTimeBusy(false);
    }
  }

  async function handleSendChat(message: string) {
    if (!activeProject) return;
    const run = await apiFetch<{ id: string }>(
      `/projects/${activeProject.id}/chat`,
      "POST",
      {
        baseline: knowledge.head || "",
        path: activeFile,
        message,
      },
      "customer",
    );
    watchRun(run.id, "chat");
  }

  async function handlePairDevice() {
    const code = parts[1];
    if (!code || pairingBusy) return;
    setPairingBusy(true);
    try {
      await apiFetch("/devices/authorize", "POST", { user_code: code }, "customer");
      setPairedSuccess(true);
      notify("本机 Gateway 授权成功", "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "授权失败", "error");
    } finally {
      setPairingBusy(false);
    }
  }

  async function handleChangePassword(event: FormEvent) {
    event.preventDefault();
    if (pwBusy) return;
    setPwBusy(true);
    setPwError("");
    try {
      await apiFetch("/password", "POST", { current: pwCurrent, new: pwNew }, "customer");
      setPwOpen(false);
      setPwCurrent("");
      setPwNew("");
      notify("密码已更新", "success");
    } catch (err) {
      setPwError(err instanceof Error ? err.message : "修改密码失败");
    } finally {
      setPwBusy(false);
    }
  }

  const totalPending = projects.reduce((sum, item) => sum + (item.can_approve ? item.pending : 0), 0);
  const activeFile = area === "project" && !isReportTab ? decodeURIComponent(parts[3] || "index.md") : "index.md";
  const knowledgePaths = useMemo(
    () => [...new Set(["index.md", ...Object.keys(knowledge.files)])].sort(),
    [knowledge.files],
  );

  const filteredProjects = useMemo(() => {
    const q = projectFilter.trim().toLowerCase();
    return projects.filter((p) => {
      if (onlyPending && !(p.can_approve && p.pending > 0)) return false;
      if (q && !projectName(p.remote).toLowerCase().includes(q)) return false;
      return true;
    });
  }, [projects, projectFilter, onlyPending]);

  const commandItems = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = projects.map((p) => {
      const { title, group } = splitProjectName(p.remote);
      return {
        id: `proj-${p.id}`,
        group: "项目知识库",
        label: title,
        subtitle: group || "组织共享知识",
        keywords: p.remote,
        icon: p.remote === "@environment" ? <Globe className="h-4 w-4" /> : <BookOpen className="h-4 w-4" />,
        onSelect: () => {
          location.hash = `#project/${p.id}/${p.pending ? "report" : "knowledge"}`;
        },
      };
    });
    if (activeProject) {
      for (const path of knowledgePaths.filter((p) => p === "index.md" || !p.endsWith("/index.md")).slice(0, 12)) {
        list.push({
          id: `doc-${path}`,
          group: "当前项目文档",
          label: friendlyDocTitle(path, knowledge.files),
          subtitle: path === "index.md" ? undefined : path,
          icon: <BookOpen className="h-4 w-4" />,
          onSelect: () => {
            location.hash = `#project/${activeProject.id}/knowledge/${encodeURIComponent(path)}`;
          },
        });
      }
    }
    list.push(
      {
        id: "nav-setup",
        group: "工具与设置",
        label: "接入指南 · 连接本机 Codex",
        icon: <Laptop className="h-4 w-4" />,
        onSelect: () => {
          location.hash = "#setup";
        },
      },
      {
        id: "act-password",
        group: "工具与设置",
        label: "修改登录密码",
        icon: <KeyRound className="h-4 w-4" />,
        onSelect: () => {
          setPwCurrent("");
          setPwNew("");
          setPwError("");
          setPwOpen(true);
        },
      },
    );
    return list;
  }, [projects, activeProject, knowledgePaths, knowledge.files]);

  const shellTitle =
    area === "setup"
      ? "接入指南"
      : area === "device"
        ? "授权本机 Gateway"
        : area === "account"
          ? "账号设置"
          : area === "project"
            ? activeProject
              ? projectName(activeProject.remote)
              : projectsLoaded
                ? "项目访问受限"
                : "加载中…"
            : "项目知识";

  const showBack = area === "project";
  const selectedNavKey = area === "project" || !area ? "projects" : area;
  const isProjectsHome = area !== "setup" && area !== "device" && area !== "account" && area !== "project";
  const accountInitial = account.email.trim().charAt(0).toUpperCase() || "U";

  // 顶栏右侧主操作区整合（消除两层冗余头栏：项目列表放搜索、项目详情放视图切换 + 立即分析 + 专注阅读）
  const desktopHeaderRight = isProjectsHome && projects.length > 0 ? (
    <div className="relative hidden w-[230px] sm:block">
      <Search
        className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--dc-faint)]"
        aria-hidden="true"
      />
      <input
        type="search"
        placeholder="筛选项目…"
        value={projectFilter}
        onChange={(e) => setProjectFilter(e.target.value)}
        className="h-8 w-full rounded-[8px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] pl-8 pr-2.5 text-[12.5px] text-[var(--dc-ink)] transition-all placeholder:text-[var(--dc-faint)] focus:border-[var(--dc-accent)] focus:bg-[var(--dc-surface)] focus:shadow-[0_0_0_3px_var(--dc-accent-wash)]"
      />
    </div>
  ) : area === "project" && activeProject ? (
    <div className="flex flex-wrap items-center gap-2">
      <nav
        aria-label="项目视图"
        className="inline-flex items-center gap-0.5 rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-wash)] p-0.5"
      >
        <a
          href={`#project/${activeProject.id}/report`}
          aria-current={isReportTab ? "page" : undefined}
          className={`inline-flex items-center gap-1.5 rounded-[7px] px-2.5 py-1 text-[12.5px] no-underline transition-all ${
            isReportTab
              ? "bg-[var(--dc-surface)] font-semibold text-[var(--dc-ink)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
              : "text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
          }`}
        >
          <span>变更审批</span>
          {activeProject.pending > 0 && (
            <span className="rounded-full bg-[var(--dc-accent)] px-1.5 text-[10.5px] font-semibold tabular-nums text-white">
              {activeProject.pending}
            </span>
          )}
        </a>
        <a
          href={`#project/${activeProject.id}/knowledge`}
          aria-current={!isReportTab ? "page" : undefined}
          className={`rounded-[7px] px-2.5 py-1 text-[12.5px] no-underline transition-all ${
            !isReportTab
              ? "bg-[var(--dc-surface)] font-semibold text-[var(--dc-ink)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
              : "text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
          }`}
        >
          项目知识
        </a>
      </nav>

      {canReview && (
        <div ref={analyzeMenuRef} className="relative inline-flex items-stretch">
          <Button
            size="sm"
            variant="primary"
            disabled={watchingAnalysis}
            icon={<Play className="h-3 w-3" aria-hidden="true" />}
            className="rounded-r-none border-r-white/15"
            onClick={() => void triggerAnalyze()}
          >
            立即分析
          </Button>
          <button
            type="button"
            disabled={watchingAnalysis}
            aria-label="更多分析方式"
            aria-expanded={analyzeMenuOpen}
            onClick={() => setAnalyzeMenuOpen((v) => !v)}
            className="inline-flex items-center justify-center rounded-r-[8px] border border-l-0 border-[var(--dc-primary)] bg-[var(--dc-primary)] px-2 text-[var(--dc-surface)] transition-colors hover:bg-[var(--dc-primary-hover)] disabled:opacity-45 cursor-pointer"
          >
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {analyzeMenuOpen && (
            <div className="dc-animate-in absolute right-0 top-[calc(100%+6px)] z-30 w-44 rounded-[10px] border border-[var(--dc-line)] bg-[var(--dc-surface)] p-1 shadow-[0_14px_34px_-10px_rgba(15,23,42,0.2)]">
              <button
                type="button"
                onClick={() => {
                  setAnalyzeMenuOpen(false);
                  applyQuickRange(24);
                  setTimeError("");
                  setTimeOpen(true);
                }}
                className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-2 text-left text-[12.5px] text-[var(--dc-ink)] transition-colors hover:bg-[var(--dc-wash)] cursor-pointer"
              >
                <CalendarClock className="h-3.5 w-3.5 text-[var(--dc-muted)]" aria-hidden="true" />
                <span>按时间范围回顾…</span>
              </button>
            </div>
          )}
        </div>
      )}

      {!isReportTab && canReview && (
        <Button
          size="sm"
          variant="secondary"
          className="hidden lg:inline-flex"
          aria-label={desktopChatOpen ? "专注阅读" : "AI 助手"}
          title={desktopChatOpen ? "收起右侧 AI 助手以专注阅读" : "展开右侧 AI 知识助手"}
          icon={
            desktopChatOpen ? (
              <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
            )
          }
          onClick={() => setDesktopChatOpen((v) => !v)}
        >
          {desktopChatOpen ? "专注阅读" : "AI 助手"}
        </Button>
      )}
    </div>
  ) : null;

  return (
    <AppShell
      productLabel="知识工作台"
      activeKey={selectedNavKey}
      commandItems={commandItems}
      navItems={[
        {
          key: "projects",
          label: "项目知识",
          href: "#projects",
          badge: totalPending || undefined,
          ariaLabel: totalPending ? `项目知识，${totalPending} 条待审批` : "项目知识",
          icon: <BookOpen className="h-[16px] w-[16px]" aria-hidden="true" />,
        },
        {
          key: "setup",
          label: "接入指南",
          href: "#setup",
          icon: <Laptop className="h-[16px] w-[16px]" aria-hidden="true" />,
        },
      ]}
      railFooter={
        <div className="rounded-[11px] border border-[var(--dc-line)] bg-[var(--dc-surface)]/90 p-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center gap-2.5">
            <span
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-[12px] font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]"
              style={{ background: "linear-gradient(135deg, #6366f1 0%, #3b82f6 100%)" }}
            >
              {accountInitial}
            </span>
            <span
              id="identity"
              title={account.email}
              className="min-w-0 flex-1 truncate font-mono text-[11.5px] font-medium text-[var(--dc-ink)]"
            >
              {account.email}
            </span>
          </div>
          <div className="mt-2.5 flex items-center justify-between border-t border-[var(--dc-line-subtle)] pt-2 text-[11.5px]">
            <button
              type="button"
              onClick={() => {
                setPwCurrent("");
                setPwNew("");
                setPwError("");
                setPwOpen(true);
              }}
              className="inline-flex items-center gap-1 rounded-[5px] px-1 py-0.5 text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] cursor-pointer"
            >
              <KeyRound className="h-3 w-3" aria-hidden="true" />
              <span>改密码</span>
            </button>
            <button
              type="button"
              onClick={() => void onLogout()}
              className="inline-flex items-center gap-1 rounded-[5px] px-1 py-0.5 text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-danger-wash)] hover:text-[var(--dc-danger)] cursor-pointer"
            >
              <LogOut className="h-3 w-3" aria-hidden="true" />
              <span>退出</span>
            </button>
          </div>
        </div>
      }
      title={shellTitle}
      backHref={showBack ? "#projects" : null}
      backLabel="返回项目列表"
      headerRight={
        <div className="flex items-center gap-2">
          {desktopHeaderRight}
          <div className="flex items-center gap-1 md:hidden">
            <Button
              size="sm"
              variant="ghost"
              aria-label="修改密码"
              icon={<KeyRound className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => {
                setPwCurrent("");
                setPwNew("");
                setPwError("");
                setPwOpen(true);
              }}
            />
            <Button
              size="sm"
              variant="ghost"
              aria-label="退出登录"
              icon={<LogOut className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => void onLogout()}
            />
          </div>
        </div>
      }
    >
      {/* 1. 接入指南 */}
      {area === "setup" && (
        <div className="dc-animate-in mx-auto max-w-[760px] pt-2">
          <div className="rounded-[16px] border border-[var(--dc-line)] bg-gradient-to-br from-[var(--dc-surface-subtle)] via-[var(--dc-surface)] to-[var(--dc-accent-wash)]/25 p-6 shadow-[0_2px_10px_-6px_rgba(15,23,42,0.08)]">
            <div className="flex items-start gap-3.5">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] border border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]">
                <Laptop className="h-5 w-5" aria-hidden="true" />
              </span>
              <div>
                <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-[var(--dc-ink)]">
                  连接本机 Codex
                </h2>
                <p className="mt-1 text-[13px] text-[var(--dc-muted)]">
                  复制下方提示词发给本机 Codex 完成安装与授权
                </p>
              </div>
            </div>

            <textarea
              id="install-prompt"
              readOnly
              rows={3}
              value={INSTALL_PROMPT}
              onFocus={(e) => e.currentTarget.select()}
              className="mt-4 w-full resize-none rounded-[11px] border border-[var(--dc-line)] bg-[var(--dc-surface)] px-4 py-3 font-mono text-[12.5px] leading-relaxed text-[var(--dc-ink)]"
            />

            <div className="mt-4 flex flex-wrap items-center justify-end gap-2.5">
              <a
                href="http://127.0.0.1:17867/"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-9 items-center gap-1.5 rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--dc-ink)] no-underline transition-colors hover:bg-[var(--dc-surface-subtle)]"
              >
                <span>打开本机应用</span>
                <ExternalLink className="h-3.5 w-3.5 text-[var(--dc-muted)]" aria-hidden="true" />
              </a>
              <Button
                variant="primary"
                icon={copiedPrompt ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(INSTALL_PROMPT);
                    setCopiedPrompt(true);
                    notify("已复制安装提示词", "success");
                    window.setTimeout(() => setCopiedPrompt(false), 2500);
                  } catch {
                    notify("请手动复制文本框中的提示词");
                  }
                }}
              >
                {copiedPrompt ? "已复制" : "复制提示词"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* 2. 设备码授权页 */}
      {area === "device" && (
        <div className="dc-animate-in mx-auto max-w-[440px] pt-8">
          <section className="rounded-[18px] border border-[var(--dc-line)] bg-[var(--dc-surface)] p-7 text-center shadow-[0_16px_40px_-20px_rgba(15,23,42,0.14)]">
            {pairedSuccess ? (
              <>
                <span className="mx-auto mb-3.5 inline-flex h-12 w-12 items-center justify-center rounded-full bg-[var(--dc-ok-wash)] text-[var(--dc-ok)]">
                  <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
                </span>
                <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-[var(--dc-ink)]">设备已授权</h2>
                <p className="mt-1.5 text-[13px] text-[var(--dc-muted)]">
                  授权已完成，可以切回本机应用窗口。
                </p>
              </>
            ) : (
              <>
                <span className="mx-auto mb-3.5 inline-flex h-12 w-12 items-center justify-center rounded-[14px] border border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]">
                  <ShieldCheck className="h-6 w-6" aria-hidden="true" />
                </span>
                <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-[var(--dc-ink)]">确认设备码</h2>
                <div className="mx-auto my-5 w-fit rounded-[12px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-6 py-3 font-mono text-[24px] font-semibold tracking-[0.18em] text-[var(--dc-ink)]">
                  {parts[1]}
                </div>
                <p className="text-[13px] leading-relaxed text-[var(--dc-muted)]">
                  请核对本机应用显示的设备码，确认后将授权该电脑以当前账号同步项目知识。
                </p>
                <Button
                  variant="primary"
                  loading={pairingBusy}
                  className="mt-6 h-10 w-full"
                  onClick={() => void handlePairDevice()}
                >
                  确认授权
                </Button>
              </>
            )}
          </section>
        </div>
      )}

      {/* 3. 兼容旧 #account 路由 */}
      {area === "account" && (
        <div className="dc-animate-in max-w-[540px]">
          <section className="overflow-hidden rounded-[15px] border border-[var(--dc-line)] bg-[var(--dc-surface)]">
            <div className="flex items-center gap-4 border-b border-[var(--dc-line-subtle)] px-6 py-5">
              <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]">
                <User className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <div className="truncate font-mono text-[14.5px] font-semibold text-[var(--dc-ink)]">
                  {account.email}
                </div>
                <p className="mt-0.5 text-[12.5px] text-[var(--dc-muted)]">
                  已开通 {projects.length} 个项目知识库
                </p>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2.5 bg-[var(--dc-surface-subtle)] px-6 py-3.5">
              <Button
                variant="secondary"
                icon={<KeyRound className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => {
                  setPwCurrent("");
                  setPwNew("");
                  setPwError("");
                  setPwOpen(true);
                }}
              >
                修改密码
              </Button>
              <Button
                variant="ghost"
                className="text-[var(--dc-danger)] hover:bg-[var(--dc-danger-wash)] hover:text-[var(--dc-danger)]"
                icon={<LogOut className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => void onLogout()}
              >
                退出登录
              </Button>
            </div>
          </section>
        </div>
      )}

      {/* 4. 现代 Bento 项目知识网格 */}
      {isProjectsHome && (
        <div className="dc-animate-in space-y-5">
          {(totalPending > 0 || projects.length > 0) && (
            <div className={`flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between ${totalPending === 0 ? "sm:hidden" : ""}`}>
              {totalPending > 0 && (
                <div className="inline-flex items-center gap-1 rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-wash)] p-0.5 text-[12.5px]">
                  <button
                    type="button"
                    onClick={() => setOnlyPending(false)}
                    className={`rounded-[7px] px-2.5 py-1 font-medium transition-all cursor-pointer ${
                      !onlyPending
                        ? "bg-[var(--dc-surface)] text-[var(--dc-ink)] shadow-xs"
                        : "text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                    }`}
                  >
                    全部项目
                  </button>
                  <button
                    type="button"
                    onClick={() => setOnlyPending(true)}
                    className={`inline-flex items-center gap-1.5 rounded-[7px] px-2.5 py-1 font-medium transition-all cursor-pointer ${
                      onlyPending
                        ? "bg-[var(--dc-surface)] text-[var(--dc-ink)] shadow-xs"
                        : "text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                    }`}
                  >
                    <span>待我审批</span>
                    <span className="rounded-full bg-[var(--dc-accent)] px-1.5 text-[10.5px] font-semibold tabular-nums text-white">
                      {totalPending}
                    </span>
                  </button>
                </div>
              )}

              {projects.length > 0 && (
                <div className="relative w-full sm:hidden">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--dc-faint)]"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    placeholder="筛选项目…"
                    value={projectFilter}
                    onChange={(e) => setProjectFilter(e.target.value)}
                    className="h-9 w-full rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] pl-8 pr-3 text-[13px] text-[var(--dc-ink)] placeholder:text-[var(--dc-faint)] focus:border-[var(--dc-accent)] focus:bg-[var(--dc-surface)]"
                  />
                </div>
              )}
            </div>
          )}

          {!projectsLoaded ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-[126px] animate-pulse rounded-[14px] bg-[var(--dc-wash)]" />
              ))}
            </div>
          ) : filteredProjects.length ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {filteredProjects.map((p) => {
                const { title, group } = splitProjectName(p.remote);
                const isEnv = p.remote === "@environment";
                const dest = `#project/${p.id}/${p.pending ? "report" : "knowledge"}`;
                return (
                  <a
                    key={p.id}
                    href={dest}
                    aria-label={`${projectName(p.remote)}${p.pending ? `，${p.pending} 条待审批` : ""}`}
                    className={`group relative flex flex-col justify-between overflow-hidden rounded-[14px] border p-5 no-underline transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_12px_28px_-14px_rgba(15,23,42,0.16)] ${
                      p.pending > 0
                        ? "border-[var(--dc-accent-line)] bg-gradient-to-br from-[var(--dc-accent-wash)]/45 via-[var(--dc-surface)] to-[var(--dc-surface)]"
                        : "border-[var(--dc-line)] bg-[var(--dc-surface)] hover:border-[var(--dc-line-strong)]"
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <span
                          className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border transition-colors ${
                            isEnv
                              ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]"
                              : "border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] text-[var(--dc-muted)] group-hover:border-[var(--dc-accent-line)] group-hover:bg-[var(--dc-accent-wash)] group-hover:text-[var(--dc-accent)]"
                          }`}
                        >
                          {isEnv ? <Globe className="h-4 w-4" aria-hidden="true" /> : <BookOpen className="h-4 w-4" aria-hidden="true" />}
                        </span>
                        <ChevronRight
                          className="h-4 w-4 text-[var(--dc-faint)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[var(--dc-ink)]"
                          aria-hidden="true"
                        />
                      </div>

                      <div className="mt-3.5">
                        <h3 className="truncate text-[15px] font-semibold tracking-[-0.015em] text-[var(--dc-ink)] group-hover:text-[var(--dc-accent)]">
                          {title}
                        </h3>
                        <p className="mt-0.5 truncate font-mono text-[11.5px] text-[var(--dc-muted)]">
                          {group || "组织共享知识"}
                        </p>
                      </div>
                    </div>

                    <div className="mt-4 flex items-center justify-between gap-2 pt-2">
                      <Badge tone={p.access === "approve" ? "accent" : p.access === "review" ? "success" : "neutral"}>
                        {ACCESS_LABELS[p.access]}
                      </Badge>
                      {p.pending > 0 && (
                        <Badge tone="accent" dot>
                          {p.pending} 条待审批
                        </Badge>
                      )}
                    </div>
                  </a>
                );
              })}
            </div>
          ) : (
            <div className="rounded-[14px] border border-dashed border-[var(--dc-line-strong)] bg-[var(--dc-surface-subtle)] px-6 py-14 text-center">
              <p className="text-[14.5px] font-semibold text-[var(--dc-ink)]">
                {projects.length ? "没有匹配的项目" : "还没有关联的项目知识库"}
              </p>
              <p className="mt-1 text-[13px] text-[var(--dc-muted)]">
                {projects.length ? "换个关键词试试" : "请先前往「接入指南」在开发电脑上配置本机应用与 Codex 插件。"}
              </p>
            </div>
          )}
        </div>
      )}

      {/* 5. 项目详情（变更审批 / 项目知识） */}
      {area === "project" && (
        <div>
          {!activeProject && projectsLoaded ? (
            <section
              role="status"
              className="rounded-[13px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] p-6"
            >
              <h2 className="text-[15px] font-semibold text-[var(--dc-ink)]">暂无项目访问权限</h2>
              <p className="mt-1 text-[13px] text-[var(--dc-muted)]">
                此项目不存在或当前账号没有访问权限，请联系平台管理员。
              </p>
            </section>
          ) : activeProject ? (
            <div className="space-y-4">
              {watchingAnalysis && (
                <p
                  id="analysis-status"
                  role="status"
                  className="inline-flex items-center gap-2 rounded-[10px] border border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--dc-accent)]"
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
                  <span>正在分析近期开发记录，完成后会自动打开待审批的知识变更。</span>
                </p>
              )}

              {isReportTab ? (
                canReview ? (
                  <ApprovalView
                    project={activeProject}
                    requestedRunId={parts[3] || null}
                    currentFiles={knowledge.files}
                    onApproved={async () => {
                      await loadProjects();
                      setRefreshTick((t) => t + 1);
                    }}
                    onNotify={notify}
                  />
                ) : (
                  <section
                    role="status"
                    className="rounded-[13px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] p-6"
                  >
                    <h2 className="text-[15px] font-semibold text-[var(--dc-ink)]">暂无变更审阅权限</h2>
                    <p className="mt-1 text-[13px] text-[var(--dc-muted)]">
                      查看知识变更与审阅依据需要审阅权限，请联系平台管理员开通。
                    </p>
                  </section>
                )
              ) : (
                <div className="space-y-3.5">
                  {canReview && (
                    <div className="flex rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-wash)] p-1 lg:hidden">
                      <button
                        type="button"
                        onClick={() => setMobilePane("doc")}
                        className={`flex-1 rounded-[6px] py-1.5 text-[12.5px] font-medium cursor-pointer ${
                          mobilePane === "doc"
                            ? "bg-[var(--dc-surface)] text-[var(--dc-ink)] shadow-xs"
                            : "text-[var(--dc-muted)]"
                        }`}
                      >
                        知识文档
                      </button>
                      <button
                        type="button"
                        onClick={() => setMobilePane("chat")}
                        className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-[6px] py-1.5 text-[12.5px] font-medium cursor-pointer ${
                          mobilePane === "chat"
                            ? "bg-[var(--dc-surface)] text-[var(--dc-ink)] shadow-xs"
                            : "text-[var(--dc-muted)]"
                        }`}
                      >
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        AI 知识助手
                      </button>
                    </div>
                  )}

                  {projectLoading && Object.keys(knowledge.files).length === 0 ? (
                    <div className="h-[500px] animate-pulse rounded-[13px] bg-[var(--dc-wash)]" />
                  ) : (
                    <div
                      className={`grid grid-cols-1 items-stretch gap-4 ${
                        canReview && desktopChatOpen ? "lg:grid-cols-[minmax(0,1fr)_316px]" : ""
                      }`}
                    >
                      <div className={canReview && mobilePane === "chat" ? "hidden lg:flex lg:flex-col" : "flex min-w-0 flex-col"}>
                        <LibraryReader
                          paths={knowledgePaths}
                          activePath={activeFile}
                          files={knowledge.files}
                          baseHash={`#project/${activeProject.id}/knowledge`}
                          articleId="preview"
                        />
                      </div>

                      {canReview && (
                        <div
                          className={`${mobilePane === "doc" ? "hidden" : "flex flex-col"} ${
                            desktopChatOpen ? "lg:flex lg:flex-col" : "lg:hidden"
                          } min-w-0`}
                        >
                          <AgentChatPanel
                            projectId={activeProject.id}
                            activeFile={activeFile}
                            activeTitle={friendlyDocTitle(activeFile, knowledge.files)}
                            turns={chatTurns}
                            busy={watchingChat}
                            onSend={handleSendChat}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}

      {/* 按时间回顾分析弹窗 */}
      <Modal
        open={timeOpen}
        title="按时间范围回顾"
        subtitle={activeProject ? projectName(activeProject.remote) : undefined}
        busy={timeBusy}
        onClose={() => setTimeOpen(false)}
        footer={
          <>
            <Button variant="secondary" disabled={timeBusy} onClick={() => setTimeOpen(false)}>
              取消
            </Button>
            <Button type="submit" form="time-analyze-form" variant="primary" loading={timeBusy}>
              开始分析
            </Button>
          </>
        }
      >
        <form id="time-analyze-form" onSubmit={submitTimeAnalyze} className="space-y-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12px] text-[var(--dc-muted)]">快捷范围：</span>
            {[
              { label: "近 24 小时", hours: 24 },
              { label: "近 7 天", hours: 24 * 7 },
              { label: "近 30 天", hours: 24 * 30 },
            ].map((preset) => (
              <button
                key={preset.hours}
                type="button"
                onClick={() => applyQuickRange(preset.hours)}
                className="rounded-[7px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-2.5 py-1 text-[12px] text-[var(--dc-ink-secondary)] transition-colors hover:border-[var(--dc-accent-line)] hover:text-[var(--dc-accent)] cursor-pointer"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
            开始时间（含）
            <input
              type="datetime-local"
              required
              autoFocus
              value={timeFrom}
              onChange={(e) => setTimeFrom(e.target.value)}
              className="mt-1.5 h-10 w-full rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-3 text-[13.5px] font-normal text-[var(--dc-ink)] focus:border-[var(--dc-accent)] focus:bg-[var(--dc-surface)]"
            />
          </label>
          <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
            结束时间（不含）
            <input
              type="datetime-local"
              required
              value={timeTo}
              onChange={(e) => setTimeTo(e.target.value)}
              className="mt-1.5 h-10 w-full rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-3 text-[13.5px] font-normal text-[var(--dc-ink)] focus:border-[var(--dc-accent)] focus:bg-[var(--dc-surface)]"
            />
          </label>
          <p className="text-[12px] text-[var(--dc-muted)]">仅回顾所选时间段，不影响日常分析。</p>
          {timeError && (
            <p role="alert" className="text-[13px] text-[var(--dc-danger)]">
              {timeError}
            </p>
          )}
        </form>
      </Modal>

      {/* 修改密码弹窗 */}
      <Modal
        open={pwOpen}
        title="修改密码"
        busy={pwBusy}
        onClose={() => setPwOpen(false)}
        footer={
          <>
            <Button variant="secondary" disabled={pwBusy} onClick={() => setPwOpen(false)}>
              取消
            </Button>
            <Button type="submit" form="change-password-form" variant="primary" loading={pwBusy}>
              保存新密码
            </Button>
          </>
        }
      >
        <form id="change-password-form" onSubmit={handleChangePassword} className="space-y-4">
          <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
            当前密码
            <input
              type="password"
              required
              autoFocus
              autoComplete="current-password"
              value={pwCurrent}
              onChange={(e) => setPwCurrent(e.target.value)}
              className="mt-1.5 h-10 w-full rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-3 text-[13.5px] font-normal text-[var(--dc-ink)] focus:border-[var(--dc-accent)] focus:bg-[var(--dc-surface)]"
            />
          </label>
          <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
            新密码
            <input
              type="password"
              required
              minLength={8}
              maxLength={512}
              autoComplete="new-password"
              placeholder="至少 8 位"
              value={pwNew}
              onChange={(e) => setPwNew(e.target.value)}
              className="mt-1.5 h-10 w-full rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-3 text-[13.5px] font-normal text-[var(--dc-ink)] focus:border-[var(--dc-accent)] focus:bg-[var(--dc-surface)]"
            />
          </label>
          {pwError && (
            <p role="alert" className="text-[13px] text-[var(--dc-danger)]">
              {pwError}
            </p>
          )}
        </form>
      </Modal>
    </AppShell>
  );
}
