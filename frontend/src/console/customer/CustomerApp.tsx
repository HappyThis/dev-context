import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Activity,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  ExternalLink,
  Globe,
  KeyRound,
  Laptop,
  LogOut,
  Play,
  Search,
  Shield,
  Sparkles,
  User,
  XCircle,
} from "lucide-react";
import { AccountMenu } from "@/components/AccountMenu";
import { AppShell } from "@/components/AppShell";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import type { CommandItem } from "@/components/CommandPalette";
import { LibraryReader } from "@/components/LibraryReader";
import { Modal } from "@/components/Modal";
import { useToast } from "@/components/Toast";
import { apiFetch } from "@/lib/api";
import {
  ACCESS_LABELS,
  formatCountdown,
  isNonRepoLibrary,
  projectName,
  splitProjectName,
} from "@/lib/format";
import type {
  AnalysisRun,
  KnowledgeFiles,
  ProjectSummary,
  SessionAccount,
  WriteGrant,
} from "@/lib/types";
import { useHashParts } from "../useHashParts";
import { AnalysisProgressBar, type AnalysisProgressState } from "./AnalysisProgressBar";
import { ApprovalView } from "./ApprovalView";
import { OrgAdminView } from "./OrgAdminView";
import { WriteGrantModal } from "./WriteGrantModal";

interface CustomerAppProps {
  account: SessionAccount;
  onLogout: () => Promise<void>;
  onRefreshAccount?: () => Promise<void>;
}

type InstallReleases = { client: { version: string } | null; plugin: { version: string } | null; stale: boolean };

function installationGuide(latest: InstallReleases) {
  const repo = "https://github.com/HappyThis/dev-context";
  const client = latest.client?.version;
  const plugin = latest.plugin?.version;
  const missing = [!client && "客户端", !plugin && "插件"].filter(Boolean).join("和");
  const notice = latest.stale ? "无法确认最新版本，请先核对 GitHub 发布记录。"
    : missing ? `${missing}尚未正式发布。以下提示词涉及源码安装，需要本机开发环境。也可等待正式包发布。`
    : `可安装客户端 v${client} 和 Codex 插件 v${plugin}。`;
  const prompt = [
    ...(latest.stale ? [`请先在 ${repo}/releases 核对正式版本，如有新版请使用最新正式包。`] : []),
    client ? `请从 ${repo}/releases/tag/client-v${client} 下载与本机匹配的安装包，安装 DevContext 客户端。`
      : `请按 ${repo} 的 README 从源码构建并安装 DevContext 客户端。`,
    `将 DEVCONTEXT_API 设为 ${location.origin}。如需内部 CA，请使用管理员提供并核验的证书设置 DEVCONTEXT_CA_CERT。启动客户端。`,
    plugin ? `在客户端的「检查更新」中安装 Codex 插件，核对版本 v${plugin}。`
      : `请按 ${repo} 的 README 使用 scripts/install_plugin.py 安装 Codex 插件。`,
    "让我核对设备码、授权并检查 /hooks，提醒我重启 Codex。",
  ].join("\n");
  return { notice, prompt };
}

export function CustomerApp({ account, onLogout, onRefreshAccount }: CustomerAppProps) {
  const parts = useHashParts();
  const { notify } = useToast();
  const isOrgAdmin = account.org_role === "org_admin";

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
  const [knowledgeError, setKnowledgeError] = useState("");
  const [projectLoading, setProjectLoading] = useState(false);

  const [analysisProgress, setAnalysisProgress] = useState<AnalysisProgressState | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const streamRef = useRef<EventSource | null>(null);
  const currentProjectRef = useRef<string>(projectId);
  currentProjectRef.current = projectId;

  const [grantModalOpen, setGrantModalOpen] = useState(false);
  const [revokingGrant, setRevokingGrant] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [guide, setGuide] = useState<ReturnType<typeof installationGuide>>();
  useEffect(() => {
    if (area !== "setup") return;
    let active = true;
    setGuide(undefined);
    apiFetch<InstallReleases>("/releases")
      .then(latest => { if (active) setGuide(installationGuide(latest)); })
      .catch(() => { if (active) setGuide(installationGuide({ client: null, plugin: null, stale: true })); });
    return () => { active = false; };
  }, [area]);
  const [pairedSuccess, setPairedSuccess] = useState(false);
  const [pairingBusy, setPairingBusy] = useState(false);

  const [pwOpen, setPwOpen] = useState(false);
  const [pwCurrent, setPwCurrent] = useState("");
  const [pwNew, setPwNew] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState("");

  const projectRequest = useRef(0);
  const loadProjects = useCallback(async () => {
    const request = ++projectRequest.current;
    const list = await apiFetch<ProjectSummary[]>("/projects", "GET", undefined, "customer");
    if (request === projectRequest.current) {
      setProjects(list);
      setProjectsLoaded(true);
    }
    return list;
  }, []);

  useEffect(() => {
    void loadProjects().catch((err) => {
      notify(err instanceof Error ? err.message : "加载项目失败", "error");
    });
  }, [loadProjects, refreshTick, notify]);

  const activeProject = useMemo(
    () => projects.find((item) => item.id === projectId) ?? null,
    [projects, projectId],
  );
  const isNonRepoProject = isNonRepoLibrary(activeProject);
  const canApprove = Boolean(activeProject?.can_approve);
  const canAnalyzeProject = canApprove && !isNonRepoProject;
  const showReportTab = isReportTab && !isNonRepoProject;
  const activeGrant: WriteGrant | null = activeProject?.active_grant ?? null;

  // Live countdown ticker whenever a temporary write grant is active.
  useEffect(() => {
    if (!activeGrant) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (new Date(activeGrant.expires_at).getTime() <= now) {
        setRefreshTick((t) => t + 1);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeGrant]);

  // Periodic background refresh for access/pending changes.
  const displayedAccess = activeProject?.access ?? null;
  useEffect(() => {
    if (!displayedAccess) return;
    let running = false;
    const check = async () => {
      if (running || document.hidden) return;
      running = true;
      try {
        await loadProjects();
      } catch {
        // ignore silent poll errors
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
  }, [displayedAccess, loadProjects]);

  const closeStream = useCallback(() => {
    streamRef.current?.close();
    streamRef.current = null;
    setAnalysisProgress(null);
  }, []);

  const watchRun = useCallback(
    (runId: string, initialStage: "queued" | "applying" = "queued") => {
      closeStream();
      setAnalysisProgress({ stage: initialStage, startedAt: Date.now() });

      const expectedProject = currentProjectRef.current;
      const source = new EventSource(`/api/runs/${runId}/stream`);
      streamRef.current = source;
      source.onerror = () => {
        if (streamRef.current !== source || source.readyState !== EventSource.CLOSED) return;
        closeStream();
        notify("分析进度连接已中断，请刷新查看最新状态", "error");
        void loadProjects().catch(() => {});
      };

      source.addEventListener("access-revoked", () => {
        source.close();
        if (streamRef.current === source) {
          streamRef.current = null;
          setAnalysisProgress(null);
          setRefreshTick((t) => t + 1);
        }
      });

      source.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data) as Record<string, unknown>;
          const type = String(payload.type || "");
          setAnalysisProgress((prev) => {
            const base: AnalysisProgressState = prev ?? { stage: initialStage, startedAt: Date.now() };
            if (type === "stage.changed") {
              const stage = payload.stage as AnalysisProgressState["stage"];
              return {
                ...base,
                stage: stage || base.stage,
                sessions: typeof payload.sessions === "number" ? payload.sessions : base.sessions,
                events: typeof payload.events === "number" ? payload.events : base.events,
              };
            }
            if (type === "tool.completed") {
              return {
                ...base,
                stage: base.stage === "queued" ? "investigating" : base.stage,
                lastTool: typeof payload.name === "string" ? payload.name : base.lastTool,
                checkedTotal:
                  typeof payload.checked_total === "number"
                    ? payload.checked_total
                    : base.checkedTotal,
              };
            }
            return base;
          });
        } catch {
          // ignore malformed SSE event
        }
      };

      source.addEventListener("end", async () => {
        source.close();
        if (streamRef.current !== source) return;
        streamRef.current = null;
        setAnalysisProgress(null);
        try {
          const run = await apiFetch<AnalysisRun>(`/runs/${runId}`, "GET", undefined, "customer");
          if (currentProjectRef.current !== expectedProject) return;
          if (run.status === "published") {
            await loadProjects();
            notify("知识已合稿并提交入库生效", "success");
            setRefreshTick((t) => t + 1);
            location.hash = `#project/${expectedProject}/report/${run.id}`;
            return;
          }
          if (run.status === "apply_failed") {
            await loadProjects();
            notify("合稿入库失败，请查看原因并重试入库", "error");
            setRefreshTick((t) => t + 1);
            location.hash = `#project/${expectedProject}/report/${run.id}`;
            return;
          }
          if (run.status === "ready" || run.status === "approved") {
            await loadProjects();
            const count = run.suggestions?.length ?? 0;
            notify(
              count > 0 ? `分析完成，生成 ${count} 条待审批的知识建议` : "分析完成，未发现需要新增的仓库外知识",
              "success",
            );
            setRefreshTick((t) => t + 1);
            location.hash = `#project/${expectedProject}/report/${run.id}`;
            return;
          }
          if (run.status === "failed" || run.status === "incomplete") {
            notify(run.failure_message || "分析未完成，请查看本次分析记录", "error");
            location.hash = `#project/${expectedProject}/report/${run.id}`;
          }
          setRefreshTick((t) => t + 1);
        } catch (err) {
          notify(err instanceof Error ? err.message : "读取分析结果失败", "error");
        }
      });
    },
    [closeStream, loadProjects, notify],
  );

  useEffect(() => {
    if (area !== "project" || !projectId || !activeProject) {
      closeStream();
      return;
    }
    let cancelled = false;
    setProjectLoading(true);
    setKnowledgeError("");
    (async () => {
      try {
        const k = await apiFetch<KnowledgeFiles>(
          `/projects/${projectId}/knowledge`,
          "GET",
          undefined,
          "customer",
        );
        if (cancelled) return;
        setKnowledge(k);
        if (activeProject.active_run && !streamRef.current) {
          watchRun(activeProject.active_run, activeProject.in_progress_run?.status === "applying" ? "applying" : "queued");
        }
      } catch (err) {
        if (!cancelled) {
          setKnowledge({ files: {} });
          setKnowledgeError(err instanceof Error ? err.message : "加载知识失败");
        }
      } finally {
        if (!cancelled) setProjectLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [area, projectId, activeProject?.id, activeProject?.head, activeProject?.active_run, refreshTick, closeStream, watchRun, notify]);

  useEffect(() => () => closeStream(), [closeStream, projectId]);

  async function triggerAnalyze() {
    if (!activeProject || analysisProgress) return;
    try {
      const r = await apiFetch<{ id: string }>(
        `/projects/${activeProject.id}/analyze`,
        "POST",
        undefined,
        "customer",
      );
      notify("已启动增量轨迹分析", "info");
      watchRun(r.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : "创建分析任务失败", "error");
    }
  }

  async function handleRevokeGrant() {
    if (!activeProject || revokingGrant) return;
    setRevokingGrant(true);
    try {
      await apiFetch(`/projects/${activeProject.id}/write-grant`, "DELETE", undefined, "customer");
      notify("已立即收回临时整理授权", "success");
      setRefreshTick((t) => t + 1);
    } catch (err) {
      notify(err instanceof Error ? err.message : "收回授权失败", "error");
    } finally {
      setRevokingGrant(false);
    }
  }

  async function handlePairDevice() {
    if (pairingBusy) return;
    setPairingBusy(true);
    try {
      await apiFetch("/devices/authorize", "POST", { user_code: parts[1] }, "customer");
      setPairedSuccess(true);
      notify("已授权本机 Gateway", "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "设备授权失败", "error");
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
      setPwCurrent("");
      setPwNew("");
      setPwOpen(false);
      notify("密码已更新", "success");
    } catch (err) {
      setPwError(err instanceof Error ? err.message : "修改密码失败");
    } finally {
      setPwBusy(false);
    }
  }

  const totalPending = useMemo(
    () => projects.reduce((sum, item) => sum + (item.can_approve ? item.pending : 0), 0),
    [projects],
  );

  const filteredProjects = useMemo(() => {
    const q = projectFilter.trim().toLowerCase();
    return projects.filter((item) => {
      if (onlyPending && !(item.can_approve && item.pending > 0)) return false;
      if (!q) return true;
      return (
        projectName(item.remote, item.display_name).toLowerCase().includes(q) ||
        item.remote.toLowerCase().includes(q)
      );
    });
  }, [projects, projectFilter, onlyPending]);

  const knowledgePaths = useMemo(
    () => Object.keys(knowledge.files).sort(),
    [knowledge.files],
  );
  const activeDocPath = !showReportTab && parts[3] ? decodeURIComponent(parts[3]) : "";

  const commandItems = useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = [
      { id: "nav-projects", label: "前往 知识库", group: "导航", onSelect: () => (location.hash = "#projects") },
      ...(isOrgAdmin
        ? [{ id: "nav-org", label: "前往 组织管理", group: "导航", onSelect: () => (location.hash = "#org") }]
        : []),
      { id: "nav-setup", label: "前往 接入指南", group: "导航", onSelect: () => (location.hash = "#setup") },
      { id: "nav-account", label: "前往 我的账号", group: "导航", onSelect: () => (location.hash = "#account") },
    ];
    for (const p of projects) {
      const { title, group } = splitProjectName(p.remote, p.display_name);
      items.push({
        id: `proj-${p.id}`,
        label: title,
        subtitle: group || undefined,
        group: "知识库",
        keywords: `${p.remote} ${p.display_name || ""}`,
        onSelect: () => {
          location.hash = `#project/${p.id}/${!isNonRepoLibrary(p) && p.pending ? "report" : "knowledge"}`;
        },
      });
    }
    return items;
  }, [projects, isOrgAdmin]);

  const navItems = [
    {
      key: "projects",
      label: "知识库",
      href: "#projects",
      icon: <BookOpen className="h-4 w-4" aria-hidden="true" />,
      badge: totalPending || undefined,
      ariaLabel: totalPending ? `知识库，${totalPending} 条待审批` : "知识库",
    },
    ...(isOrgAdmin
      ? [
          {
            key: "org",
            label: "组织管理",
            href: "#org",
            icon: <Shield className="h-4 w-4" aria-hidden="true" />,
          },
        ]
      : []),
    {
      key: "setup",
      label: "接入指南",
      href: "#setup",
      icon: <Laptop className="h-4 w-4" aria-hidden="true" />,
    },
  ];

  const pageTitle =
    area === "org"
      ? "组织管理"
      : area === "setup"
        ? "接入指南"
        : area === "device"
          ? "授权本机 Gateway"
          : area === "account"
            ? "我的账号"
            : area === "project"
              ? activeProject
                ? projectName(activeProject.remote, activeProject.display_name)
                : projectsLoaded
                  ? "知识库访问受限"
                  : "加载中…"
              : "知识库";

  const activeNavKey = area === "project" || area === "device" ? "projects" : area;
  const pendingEvents = knowledge.pending_events ?? activeProject?.pending_events ?? 0;
  const pendingSessions = knowledge.pending_sessions ?? activeProject?.pending_sessions ?? 0;

  return (
    <AppShell
      productLabel="客户工作台"
      navItems={navItems}
      activeKey={activeNavKey}
      title={pageTitle}
      backHref={area === "project" ? "#projects" : null}
      backLabel="返回知识库列表"
      commandItems={commandItems}
      railFooter={
        <AccountMenu
          email={account.email}
          items={[
            {
              key: "account",
              label: "账号与密码",
              icon: <User className="h-3.5 w-3.5 text-[var(--dc-muted)]" aria-hidden="true" />,
              onSelect: () => {
                location.hash = "#account";
              },
            },
          ]}
          onLogout={onLogout}
        />
      }
    >
      {/* 接入指南 */}
      {area === "setup" && (
        <section className="dc-animate-in mx-auto max-w-[760px] space-y-5">
          <div className="rounded-[14px] border border-[var(--dc-line)] bg-[var(--dc-surface)] p-6 shadow-[0_1px_3px_rgba(15,23,42,0.03)]">
            <div className="flex items-start gap-3">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]">
                <Laptop className="h-5 w-5" aria-hidden="true" />
              </span>
              <div>
                <h2 className="text-[16px] font-semibold text-[var(--dc-ink)]">连接 Codex 与 DevContext</h2>
                <p className="mt-1 text-[13.5px] text-[var(--dc-muted)]">
                  复制下方提示词，粘贴到开发电脑上的 Codex。安装后打开 DevContext 核对设备码，在浏览器中确认授权，再重启 Codex。
                </p>
              </div>
            </div>
            <p role="status" className="mt-4 rounded-lg bg-[var(--dc-accent-wash)] px-3 py-2 text-[13px] leading-relaxed text-[var(--dc-ink-secondary)]">
              {guide?.notice ?? "正在查询客户端和插件的发布状态…"}
            </p>
            <textarea
              aria-label="安装提示词"
              id="install-prompt"
              readOnly
              rows={7}
              value={guide?.prompt ?? ""}
              className="mt-4 w-full rounded-[10px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] p-3.5 font-mono text-[12.5px] leading-relaxed text-[var(--dc-ink-secondary)]"
            />
            <div className="mt-4 flex flex-wrap items-center gap-2.5">
              <Button
                variant="primary"
                disabled={!guide}
                icon={copiedPrompt ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                onClick={async () => {
                  try {
                    if (!guide) return;
                    await navigator.clipboard.writeText(guide.prompt);
                    setCopiedPrompt(true);
                    notify("已复制安装提示词", "success");
                    setTimeout(() => setCopiedPrompt(false), 2000);
                  } catch {
                    notify("请手动复制上方提示词", "info");
                  }
                }}
              >
                {copiedPrompt ? "已复制" : "复制提示词"}
              </Button>
              <a
                href="http://127.0.0.1:17867/"
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-9 items-center gap-1.5 rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface)] px-3.5 text-[13px] font-medium text-[var(--dc-ink-secondary)] no-underline hover:bg-[var(--dc-surface-subtle)]"
              >
                <span>查看本机状态</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
            <p className="mt-4 border-t border-[var(--dc-line-subtle)] pt-3 text-xs leading-relaxed text-[var(--dc-muted)]">
              后续可在桌面客户端的「检查更新」中分别更新客户端和插件。若使用内部证书，请先向管理员获取并核对 CA 证书。
            </p>
          </div>
        </section>
      )}

      {/* 设备授权 */}
      {area === "device" && (
        <section className="dc-animate-in mx-auto max-w-[480px]">
          <div className="rounded-[14px] border border-[var(--dc-line)] bg-[var(--dc-surface)] p-6 text-center shadow-[0_2px_12px_-4px_rgba(15,23,42,0.06)]">
            {pairedSuccess ? (
              <div className="space-y-3 py-4">
                <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-500" aria-hidden="true" />
                <h2 className="text-[16px] font-semibold text-[var(--dc-ink)]">已授权本机 Gateway</h2>
                <p className="text-[13px] text-[var(--dc-muted)]">可以关闭此页面，返回 Gateway 查看采集状态。</p>
              </div>
            ) : (
              <div className="space-y-4">
                <h2 className="text-[16px] font-semibold text-[var(--dc-ink)]">核对并确认设备码</h2>
                <div className="rounded-[12px] border border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)]/70 py-4 font-mono text-[26px] font-bold tracking-[0.2em] text-[var(--dc-accent)]">
                  {parts[1]}
                </div>
                <p className="text-[13px] text-[var(--dc-muted)]">
                  请确认上方设备码与你本机 Gateway 显示一致，确认后这台设备将代表当前账号上报轨迹与检索知识。
                </p>
                <Button variant="primary" loading={pairingBusy} onClick={() => void handlePairDevice()}>
                  确认授权
                </Button>
              </div>
            )}
          </div>
        </section>
      )}

      {/* 我的账号 */}
      {area === "account" && (
        <section className="dc-animate-in mx-auto max-w-[560px]">
          <div className="rounded-[14px] border border-[var(--dc-line)] bg-[var(--dc-surface)] p-6">
            <div className="flex items-center gap-3.5">
              <span
                className="inline-flex h-11 w-11 items-center justify-center rounded-[12px] text-[16px] font-semibold text-white"
                style={{ background: "linear-gradient(135deg, #4f46e5 0%, #2563eb 100%)" }}
              >
                {account.email.trim().charAt(0).toUpperCase() || "U"}
              </span>
              <div>
                <div className="font-mono text-[14.5px] font-semibold text-[var(--dc-ink)]">{account.email}</div>
                <div className="mt-0.5 text-[12.5px] text-[var(--dc-muted)]">
                  {isOrgAdmin ? "组织管理员" : "客户工作台成员"}
                </div>
              </div>
            </div>
            <div className="mt-5 flex flex-wrap gap-2.5 border-t border-[var(--dc-line-subtle)] pt-4">
              <Button variant="secondary" onClick={() => setPwOpen(true)}>
                修改密码
              </Button>
              <Button variant="ghost" icon={<LogOut className="h-3.5 w-3.5" />} onClick={() => void onLogout()}>
                退出登录
              </Button>
            </div>
          </div>
        </section>
      )}

      {/* 组织管理（仅组织管理员可见） */}
      {area === "org" && (
        isOrgAdmin ? (
          <OrgAdminView
            onNotify={notify}
            onLibrariesChanged={async () => {
              await loadProjects();
            }}
            onSelfResigned={async () => {
              if (onRefreshAccount) {
                await onRefreshAccount();
              }
              location.hash = "#projects";
            }}
          />
        ) : (
          <section
            role="status"
            className="rounded-[13px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] p-6 text-center"
          >
            <h2 className="text-[15px] font-semibold text-[var(--dc-ink)]">需要组织管理员权限</h2>
            <p className="mt-1 text-[13px] text-[var(--dc-muted)]">
              当前账号为普通成员，无权访问组织管理页面。
            </p>
          </section>
        )
      )}

      {/* 知识库列表 */}
      {area === "projects" && (
        <div className="dc-animate-in space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative min-w-[220px] flex-1 sm:max-w-[320px]">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--dc-faint)]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                placeholder="筛选知识库…"
                className="h-9 w-full rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface)] pl-8.5 pr-3 text-[13px] text-[var(--dc-ink)] placeholder:text-[var(--dc-faint)] focus:border-[var(--dc-accent)]"
              />
            </div>

            {totalPending > 0 && (
              <button
                type="button"
                onClick={() => setOnlyPending((v) => !v)}
                className={`inline-flex h-9 items-center gap-1.5 rounded-[9px] border px-3 text-[12.5px] font-medium transition-colors cursor-pointer ${
                  onlyPending
                    ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]"
                    : "border-[var(--dc-line)] bg-[var(--dc-surface)] text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>只看待审批（{totalPending}）</span>
              </button>
            )}
          </div>

          {!projectsLoaded ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="h-28 animate-pulse rounded-[14px] bg-[var(--dc-wash)]" />
              <div className="h-28 animate-pulse rounded-[14px] bg-[var(--dc-wash)]" />
            </div>
          ) : filteredProjects.length ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {filteredProjects.map((item) => {
                const { title, group } = splitProjectName(item.remote, item.display_name);
                const isNonRepo = isNonRepoLibrary(item);
                return (
                  <a
                    key={item.id}
                    href={`#project/${item.id}/${!isNonRepo && item.pending ? "report" : "knowledge"}`}
                    aria-label={`${projectName(item.remote, item.display_name)}${item.pending ? `，${item.pending} 条待审批` : ""}`}
                    className="group flex flex-col justify-between gap-3 rounded-[14px] border border-[var(--dc-line)] bg-[var(--dc-surface)] p-4 no-underline transition-all hover:border-[var(--dc-accent-line)] hover:shadow-[0_4px_16px_-8px_rgba(79,70,229,0.2)]"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <span
                          className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] border transition-colors ${
                            isNonRepo
                              ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]"
                              : "border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] text-[var(--dc-muted)] group-hover:border-[var(--dc-accent-line)] group-hover:bg-[var(--dc-accent-wash)] group-hover:text-[var(--dc-accent)]"
                          }`}
                        >
                          {isNonRepo ? <Globe className="h-4.5 w-4.5" /> : <BookOpen className="h-4.5 w-4.5" />}
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-[14.5px] font-semibold text-[var(--dc-ink)] group-hover:text-[var(--dc-accent)]">
                            {title}
                          </div>
                          {group && (
                            <div className="truncate font-mono text-[11.5px] text-[var(--dc-muted)]">{group}</div>
                          )}
                        </div>
                      </div>
                      <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-[var(--dc-faint)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--dc-accent)]" />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--dc-line-subtle)] pt-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {isNonRepo && <Badge tone="neutral">人工维护</Badge>}
                        {isNonRepo && item.default_access === "none" && (
                          <Badge tone="neutral">指定可见</Badge>
                        )}
                        {!isNonRepo && item.pending > 0 && <Badge tone="accent" dot>{item.pending} 条待审批</Badge>}
                        {!isNonRepo && item.in_progress_run?.status === "applying" && (
                          <Badge tone="warning" dot>入库中</Badge>
                        )}
                        {!isNonRepo && item.in_progress_run?.status === "apply_failed" && (
                          <Badge tone="danger" dot>入库失败</Badge>
                        )}
                        {!isNonRepo && item.can_approve && item.pending_events > 0 && (
                          <Badge tone="neutral">
                            {item.pending_sessions} 场会话 · {item.pending_events} 条待分析
                          </Badge>
                        )}
                        {item.active_grant && (
                          <Badge tone="warning" dot>
                            整理授权中
                          </Badge>
                        )}
                        {!item.can_approve && <Badge tone="neutral">{ACCESS_LABELS[item.access]}</Badge>}
                      </div>

                      <div className="flex items-center gap-2 text-[11.5px] tabular-nums text-[var(--dc-muted)]">
                        <span>{item.active_count ?? 0} 篇{isNonRepo ? "文档" : "常用"}</span>
                        {!isNonRepo && (item.archive_count ?? 0) > 0 && (
                          <span className="text-[var(--dc-faint)]">· {item.archive_count} 归档</span>
                        )}
                      </div>
                    </div>
                  </a>
                );
              })}
            </div>
          ) : (
            <div className="rounded-[14px] border border-dashed border-[var(--dc-line-strong)] bg-[var(--dc-surface-subtle)] px-6 py-12 text-center text-[13.5px] text-[var(--dc-muted)]">
              还没有关联项目。请先在「接入指南」配置本机 Gateway 与 Codex 插件。
            </div>
          )}
        </div>
      )}

      {/* 项目详情（纯只读知识页 + Yes/No 审批页） */}
      {area === "project" && (
        <div className="dc-animate-in space-y-4">
          {!activeProject ? (
            projectsLoaded ? (
              <section
                role="status"
                className="rounded-[13px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] p-6 text-center"
              >
                <h2 className="text-[15px] font-semibold text-[var(--dc-ink)]">暂无知识库访问权限</h2>
                <p className="mt-1 text-[13px] text-[var(--dc-muted)]">
                  此知识库不存在或当前账号没有访问权限，请联系组织管理员或平台管理员。
                </p>
              </section>
            ) : (
              <div className="h-64 animate-pulse rounded-[14px] bg-[var(--dc-wash)]" />
            )
          ) : (
            <>
              {/* 极简底划线视图切换条（顶栏完全纯净，动作归属各自页面） */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--dc-line-subtle)]">
                <nav aria-label="项目视图" className="-mb-px flex items-center gap-6">
                  <a
                    href={`#project/${activeProject.id}/knowledge`}
                    aria-current={!showReportTab ? "page" : undefined}
                    className={`relative pb-2.5 text-[13.5px] no-underline transition-colors ${
                      !showReportTab
                        ? "font-semibold text-[var(--dc-ink)] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:rounded-full after:bg-[var(--dc-ink)]"
                        : "font-medium text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                    }`}
                  >
                    知识内容
                  </a>
                  {canAnalyzeProject && (
                    <a
                      href={`#project/${activeProject.id}/report`}
                      aria-current={showReportTab ? "page" : undefined}
                      className={`relative inline-flex items-center gap-1.5 pb-2.5 text-[13.5px] no-underline transition-colors ${
                        showReportTab
                          ? "font-semibold text-[var(--dc-ink)] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:rounded-full after:bg-[var(--dc-ink)]"
                          : "font-medium text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                      }`}
                    >
                      <span>变更审批</span>
                      {activeProject.pending > 0 ? (
                        <span className="rounded-full bg-[var(--dc-accent)] px-1.5 py-0.2 font-mono text-[10.5px] font-semibold tabular-nums text-white">
                          {activeProject.pending}
                        </span>
                      ) : !showReportTab && pendingEvents > 0 ? (
                        <span
                          title={`${pendingEvents} 条新轨迹待分析`}
                          className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--dc-accent)]"
                        />
                      ) : null}
                    </a>
                  )}
                </nav>

                {showReportTab && canAnalyzeProject && (
                  <div className="flex items-center gap-2.5 pb-2">
                    <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--dc-muted)] tabular-nums">
                      <Activity
                        className={`h-3.5 w-3.5 ${pendingEvents > 0 ? "text-[var(--dc-accent)]" : "text-[var(--dc-faint)]"}`}
                        aria-hidden="true"
                      />
                      {pendingEvents > 0 ? (
                        <span>
                          <strong className="font-semibold text-[var(--dc-ink)]">{pendingSessions}</strong> 场会话 ·{" "}
                          <strong className="font-semibold text-[var(--dc-ink)]">{pendingEvents}</strong> 条待分析
                        </span>
                      ) : (
                        <span>暂无新轨迹</span>
                      )}
                    </span>
                    <Button
                      size="sm"
                      variant="primary"
                      title={
                        activeGrant
                          ? "当前处于临时写入锁定中，释放授权后方可发起分析"
                          : activeProject.in_progress_run
                            ? "当前已有未完结的审批流程，完成后方可发起新一轮分析"
                            : pendingEvents === 0
                              ? "当前已分析至最新轨迹，有新会话同步后可再次分析"
                              : "基于最新增量轨迹发起分析"
                      }
                      icon={<Play className="h-3 w-3" aria-hidden="true" />}
                      disabled={
                        pendingEvents === 0 ||
                        Boolean(analysisProgress) ||
                        Boolean(activeGrant) ||
                        Boolean(activeProject.in_progress_run)
                      }
                      loading={Boolean(analysisProgress)}
                      onClick={() => void triggerAnalyze()}
                    >
                      立即分析
                    </Button>
                  </div>
                )}
              </div>

              {/* 实时分析阶段进度条 */}
              {analysisProgress && <AnalysisProgressBar state={analysisProgress} />}

              {/* 主内容区 */}
              {showReportTab ? (
                canApprove ? (
                  <ApprovalView
                    key={activeProject.id}
                    project={activeProject}
                    requestedRunId={parts[3] || null}
                    onApproved={async () => {
                      await loadProjects();
                      setRefreshTick((t) => t + 1);
                    }}
                    onWatchRun={watchRun}
                    onNotify={notify}
                  />
                ) : (
                  <section
                    role="status"
                    className="rounded-[13px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] p-6 text-center"
                  >
                    <h2 className="text-[15px] font-semibold text-[var(--dc-ink)]">需要准入审批权限</h2>
                    <p className="mt-1 text-[13px] text-[var(--dc-muted)]">
                      你的账号只能阅读已发布知识。查看变更报告与审批需要「准入审批」权限。
                    </p>
                  </section>
                )
              ) : projectLoading ? (
                <div className="h-[520px] animate-pulse rounded-[14px] bg-[var(--dc-wash)]" />
              ) : knowledgeError ? (
                <section role="alert" className="flex items-center gap-3 p-5 text-sm">
                  {knowledgeError}
                  <Button size="sm" onClick={() => setRefreshTick(v => v + 1)}>重新加载</Button>
                </section>
              ) : (
                <LibraryReader
                  paths={knowledgePaths}
                  activePath={activeDocPath}
                  files={knowledge.files}
                  activeDocs={knowledge.active_docs}
                  archiveDocs={knowledge.archive_docs}
                  pinnedPaths={knowledge.pinned_paths}
                  isGlobal={isNonRepoProject}
                  canApprove={canApprove}
                  writeLockedReason={
                    activeGrant
                      ? "当前处于临时写入锁定中，释放授权后方可操作"
                      : activeProject.in_progress_run
                        ? "当前存在进行中的审批流程，完成后方可操作"
                        : null
                  }
                  baseHash={`#project/${activeProject.id}/knowledge`}
                  articleId="knowledge-preview"
                  projectId={activeProject.id}
                  onMutated={async () => {
                    await loadProjects();
                    setRefreshTick((t) => t + 1);
                  }}
                  onNotify={notify}
                  headerActions={
                    canApprove ? (
                      activeGrant ? (
                        <div className="inline-flex items-center gap-2 rounded-[7px] border border-[var(--dc-warning-line)] bg-[var(--dc-warning-wash)] px-2.5 py-1 text-[11.5px] text-[var(--dc-warning)]">
                          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" aria-hidden="true" />
                          <span className="font-medium">
                            整理授权 · <span className="font-mono">{activeGrant.account_email}</span>
                          </span>
                          <span className="rounded bg-[var(--dc-surface)]/80 px-1.5 py-0.2 font-mono text-[10.5px] font-semibold tabular-nums">
                            {formatCountdown(activeGrant.expires_at, nowMs)}
                          </span>
                          <button
                            type="button"
                            disabled={revokingGrant}
                            onClick={() => void handleRevokeGrant()}
                            className="inline-flex items-center gap-0.5 rounded-[5px] bg-[var(--dc-surface)]/85 px-1.5 py-0.2 text-[11px] font-semibold text-[var(--dc-danger)] transition-colors hover:bg-[var(--dc-surface)] cursor-pointer"
                          >
                            <XCircle className="h-3 w-3" aria-hidden="true" />
                            <span>收回</span>
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={Boolean(activeProject.in_progress_run)}
                          title={
                            activeProject.in_progress_run
                              ? "当前存在进行中的审批流程，完成后方可申请临时写入"
                              : "开启限时 Agent 整理授权"
                          }
                          onClick={() => setGrantModalOpen(true)}
                          className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--dc-line)] bg-[var(--dc-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--dc-muted)] transition-colors hover:border-[var(--dc-line-strong)] hover:text-[var(--dc-ink)] disabled:opacity-50 cursor-pointer"
                        >
                          <KeyRound className="h-3 w-3" aria-hidden="true" />
                          <span>临时授权整理</span>
                        </button>
                      )
                    ) : activeGrant && activeGrant.account_id === account.id ? (
                      <Badge tone="warning" dot>
                        临时整理权限中（剩余 {formatCountdown(activeGrant.expires_at, nowMs)}）
                      </Badge>
                    ) : null
                  }
                />
              )}

              {/* 限时 Agent 整理授权弹窗 */}
              {canApprove && (
                <WriteGrantModal
                  open={grantModalOpen}
                  projectId={activeProject.id}
                  projectTitle={projectName(activeProject.remote, activeProject.display_name)}
                  currentAccountId={account.id}
                  onClose={() => setGrantModalOpen(false)}
                  onGranted={async () => {
                    notify("已开启限时 Agent 整理授权", "success");
                    setRefreshTick((t) => t + 1);
                  }}
                />
              )}
            </>
          )}
        </div>
      )}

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
            <Button type="submit" form="pw-form" variant="primary" loading={pwBusy}>
              保存密码
            </Button>
          </>
        }
      >
        <form id="pw-form" onSubmit={handleChangePassword} className="space-y-3">
          <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
            当前密码
            <input
              type="password"
              required
              value={pwCurrent}
              onChange={(e) => setPwCurrent(e.target.value)}
              className="mt-1.5 h-9 w-full rounded-[8px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface)] px-3 text-[13px]"
            />
          </label>
          <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
            新密码（至少 8 位）
            <input
              type="password"
              required
              minLength={8}
              value={pwNew}
              onChange={(e) => setPwNew(e.target.value)}
              className="mt-1.5 h-9 w-full rounded-[8px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface)] px-3 text-[13px]"
            />
          </label>
          {pwError && (
            <p role="alert" className="text-[12.5px] text-[var(--dc-danger)]">
              {pwError}
            </p>
          )}
        </form>
      </Modal>
    </AppShell>
  );
}
