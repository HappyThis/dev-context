import { VersionOverview } from "../VersionOverview";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Building2,
  Check,
  Copy,
  Globe,
  LogOut,
  Moon,
  Plus,
  Search,
  Shield,
  Sun,
  UserCheck,
  UserPlus,
  UserX,
  X,
} from "lucide-react";
import { AccountMenu } from "@/components/AccountMenu";
import { Badge } from "@/components/Badge";
import { BrandMark } from "@/components/BrandMark";
import { Button } from "@/components/Button";
import { LibraryReader } from "@/components/LibraryReader";
import { Modal } from "@/components/Modal";
import { useToast } from "@/components/Toast";
import { apiFetch } from "@/lib/api";
import { useTheme } from "@/lib/theme";
import { isNonRepoLibrary, projectName, splitProjectName } from "@/lib/format";
import type {
  AccountSearchResult,
  AdminLibrary,
  KnowledgeFiles,
  OrgAccount,
  Organization,
  SessionAccount,
} from "@/lib/types";
import { useHashParts } from "../useHashParts";
import { AccessModal } from "./AccessModal";

interface AdminAppProps {
  account: SessionAccount;
  onLogout: () => Promise<void>;
}

export function AdminApp({ account, onLogout }: AdminAppProps) {
  const parts = useHashParts();
  const { notify } = useToast();
  const { theme, toggleTheme } = useTheme();

  const area = parts[0] || "orgs";
  const isLibraryView = area === "library";

  const [versionsOpen, setVersionsOpen] = useState(false);
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [activeOrgId, setActiveOrgId] = useState<string>("");
  const [orgFilter, setOrgFilter] = useState("");
  const [users, setUsers] = useState<OrgAccount[]>([]);
  const [libraries, setLibraries] = useState<AdminLibrary[]>([]);
  const [loadingOrgData, setLoadingOrgData] = useState(true);

  // 顶栏跨组织按邮箱搜人
  const [searchTerm, setSearchTerm] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<AccountSearchResult[] | null>(null);
  const [searchError, setSearchError] = useState("");

  // 知识库只读预览
  const [libraryDoc, setLibraryDoc] = useState<KnowledgeFiles | null>(null);
  const [libraryError, setLibraryError] = useState("");
  const [libraryLoading, setLibraryLoading] = useState(false);

  // 弹窗
  const [newOrgOpen, setNewOrgOpen] = useState(false);
  const [newOrgName, setNewOrgName] = useState("");
  const [newOrgBusy, setNewOrgBusy] = useState(false);
  const [newOrgError, setNewOrgError] = useState("");

  const [newUserOpen, setNewUserOpen] = useState(false);
  const [newUserEmail, setNewUserEmail] = useState("");
  const [newUserPass, setNewUserPass] = useState("");
  const [newUserIsAdmin, setNewUserIsAdmin] = useState(false);
  const [newUserBusy, setNewUserBusy] = useState(false);
  const [newUserError, setNewUserError] = useState("");

  const [secretPassword, setSecretPassword] = useState<string | null>(null);
  const [secretCopied, setSecretCopied] = useState(false);

  const [editingLibrary, setEditingLibrary] = useState<AdminLibrary | null>(null);
  const [confirmDisableUser, setConfirmDisableUser] = useState<OrgAccount | null>(null);
  const [statusBusyId, setStatusBusyId] = useState<string | null>(null);
  const [roleBusyId, setRoleBusyId] = useState<string | null>(null);
  const orgLoadSeqRef = useRef(0);

  const storageKey = `dc.live.org.${account.id}`;

  const loadOrgs = useCallback(async () => {
    const list = await apiFetch<Organization[]>("/orgs", "GET", undefined, "admin");
    setOrgs(list);
    return list;
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await loadOrgs();
        if (cancelled) return;
        const routeOrg = area === "orgs" ? parts[1] : area === "library" ? parts[1] : undefined;
        const stored = sessionStorage.getItem(storageKey) || undefined;
        const candidate = routeOrg || activeOrgId || stored;
        const matched = list.find((o) => o.id === candidate)?.id || list[0]?.id || "";
        if (matched) {
          sessionStorage.setItem(storageKey, matched);
          setActiveOrgId(matched);
        } else {
          setLoadingOrgData(false);
        }
      } catch (err) {
        if (!cancelled) {
          notify(err instanceof Error ? err.message : "加载组织失败", "error");
          setLoadingOrgData(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [area, parts[1], loadOrgs, storageKey, notify]);

  const loadOrgDetails = useCallback(
    async (orgId: string) => {
      const seq = ++orgLoadSeqRef.current;
      if (!orgId) {
        setUsers([]);
        setLibraries([]);
        setLoadingOrgData(false);
        return;
      }
      setLoadingOrgData(true);
      try {
        const [u, libs] = await Promise.all([
          apiFetch<OrgAccount[]>(`/orgs/${orgId}/accounts`, "GET", undefined, "admin"),
          apiFetch<AdminLibrary[]>(`/orgs/${orgId}/libraries`, "GET", undefined, "admin"),
        ]);
        if (seq !== orgLoadSeqRef.current) return;
        setUsers(u);
        setLibraries(libs);
      } catch (err) {
        if (seq !== orgLoadSeqRef.current) return;
        notify(err instanceof Error ? err.message : "加载组织数据失败", "error");
      } finally {
        if (seq === orgLoadSeqRef.current) setLoadingOrgData(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    if (!isLibraryView && activeOrgId) {
      void loadOrgDetails(activeOrgId);
    }
  }, [isLibraryView, activeOrgId, loadOrgDetails]);

  const focusAccountId = area === "orgs" ? parts[2] : undefined;
  useEffect(() => {
    if (!focusAccountId || loadingOrgData) return;
    const row = document.getElementById(`account-${focusAccountId}`);
    if (row) {
      row.scrollIntoView({ block: "nearest", behavior: "smooth" });
      requestAnimationFrame(() => row.focus({ preventScroll: true }));
    }
  }, [focusAccountId, loadingOrgData, users]);

  const libOrgId = isLibraryView ? parts[1] : "";
  const libId = isLibraryView ? parts[2] : "";
  const libEncodedPath = isLibraryView ? parts[3] : "";
  useEffect(() => {
    if (!isLibraryView) return;
    let cancelled = false;
    setLibraryLoading(true);
    setLibraryError("");
    (async () => {
      try {
        if (!libOrgId || !libId) throw new Error("找不到该知识库");
        const data = await apiFetch<KnowledgeFiles>(
          `/orgs/${libOrgId}/libraries/${encodeURIComponent(libId)}/knowledge`,
          "GET",
          undefined,
          "admin",
        );
        if (!cancelled) setLibraryDoc(data);
      } catch (err) {
        if (!cancelled) setLibraryError(err instanceof Error ? err.message : "无法读取知识库");
      } finally {
        if (!cancelled) setLibraryLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isLibraryView, libOrgId, libId]);

  useEffect(() => {
    document.title = "平台管理后台 · DevContext";
  }, []);

  const selectedOrg = orgs.find((o) => o.id === activeOrgId) ?? null;
  const filteredOrgs = useMemo(() => {
    const q = orgFilter.trim().toLowerCase();
    return q ? orgs.filter((o) => o.name.toLowerCase().includes(q)) : orgs;
  }, [orgs, orgFilter]);

  function selectOrg(id: string) {
    setActiveOrgId(id);
    sessionStorage.setItem(storageKey, id);
    location.hash = `#orgs/${id}`;
  }

  async function handleAccountSearch(event: FormEvent) {
    event.preventDefault();
    const q = searchTerm.trim();
    if (!q) {
      setSearchResults(null);
      setSearchError("");
      return;
    }
    setSearching(true);
    setSearchError("");
    try {
      const results = await apiFetch<AccountSearchResult[]>(
        `/accounts/search?q=${encodeURIComponent(q)}`,
        "GET",
        undefined,
        "admin",
      );
      setSearchResults(results);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : "搜索失败");
    } finally {
      setSearching(false);
    }
  }

  async function handleCreateOrg(event: FormEvent) {
    event.preventDefault();
    if (!newOrgName.trim() || newOrgBusy) return;
    setNewOrgBusy(true);
    setNewOrgError("");
    try {
      const created = await apiFetch<Organization>("/orgs", "POST", { name: newOrgName.trim() }, "admin");
      await loadOrgs();
      setActiveOrgId(created.id);
      sessionStorage.setItem(storageKey, created.id);
      history.replaceState(null, "", `#orgs/${created.id}`);
      setNewOrgName("");
      setNewOrgOpen(false);
      notify(`已创建组织「${created.name}」`, "success");
    } catch (err) {
      setNewOrgError(err instanceof Error ? err.message : "创建组织失败");
    } finally {
      setNewOrgBusy(false);
    }
  }

  async function handleCreateUser(event: FormEvent) {
    event.preventDefault();
    if (!activeOrgId || !newUserEmail.trim() || newUserBusy) return;
    setNewUserBusy(true);
    setNewUserError("");
    try {
      const created = await apiFetch<{ email: string; initial_password: string }>(
        `/orgs/${activeOrgId}/accounts`,
        "POST",
        {
          email: newUserEmail.trim(),
          password: newUserPass || null,
          org_role: newUserIsAdmin ? "org_admin" : "member",
        },
        "admin",
      );
      setNewUserEmail("");
      setNewUserPass("");
      setNewUserIsAdmin(false);
      setNewUserOpen(false);
      setSecretPassword(created.initial_password);
      setSecretCopied(false);
      await loadOrgDetails(activeOrgId);
    } catch (err) {
      setNewUserError(err instanceof Error ? err.message : "添加客户失败");
    } finally {
      setNewUserBusy(false);
    }
  }

  async function toggleUserStatus(user: OrgAccount, enabled: boolean) {
    if (!activeOrgId) return;
    setStatusBusyId(user.id);
    try {
      await apiFetch(`/orgs/${activeOrgId}/accounts/${user.id}?enabled=${enabled}`, "PUT", undefined, "admin");
      setConfirmDisableUser(null);
      await loadOrgDetails(activeOrgId);
      notify(enabled ? `已启用 ${user.email}` : `已停用 ${user.email}`, "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "更新状态失败", "error");
    } finally {
      setStatusBusyId(null);
    }
  }

  async function toggleOrgAdmin(user: OrgAccount) {
    if (!activeOrgId) return;
    const nextRole = user.org_role === "org_admin" ? "member" : "org_admin";
    setRoleBusyId(user.id);
    try {
      await apiFetch(
        `/orgs/${activeOrgId}/accounts/${user.id}/org-role`,
        "PUT",
        { org_role: nextRole },
        "admin",
      );
      await loadOrgDetails(activeOrgId);
      notify(
        nextRole === "org_admin"
          ? `已将 ${user.email} 设为组织管理员`
          : `已撤销 ${user.email} 的组织管理员权限`,
        "success",
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : "调整组织角色失败", "error");
    } finally {
      setRoleBusyId(null);
    }
  }

  const libraryPaths = libraryDoc ? Object.keys(libraryDoc.files).sort() : [];
  const activeLibPath = libEncodedPath
    ? decodeURIComponent(libEncodedPath)
    : libraryDoc && Object.hasOwn(libraryDoc.files, "index.md")
      ? "index.md"
      : libraryPaths[0] || "index.md";
  const libraryOrgName = orgs.find((o) => o.id === libOrgId)?.name;
  const enabledCount = users.filter((u) => u.enabled).length;

  return (
    <div className="grid min-h-dvh grid-cols-1 bg-[var(--dc-canvas-outer)] md:grid-cols-[252px_minmax(0,1fr)]">
      {/* 左侧真·组织列表侧栏（彻底取代单菜单空侧栏与组织下拉框） */}
      <aside className="hidden h-dvh flex-col justify-between px-3.5 py-4 md:sticky md:top-0 md:flex">
        <div className="flex min-h-0 flex-1 flex-col">
          {/* 品牌区 */}
          <div className="mb-5 flex items-center gap-2.5 px-2">
            <BrandMark />
            <div className="min-w-0">
              <div className="text-[15px] font-semibold leading-none tracking-[-0.03em] text-[var(--dc-ink)]">
                DevContext
              </div>
              <div className="mt-1 truncate text-[11px] font-medium text-[var(--dc-muted)]">平台管理</div>
            </div>
          </div>

          {/* 组织列表标题与新建 */}
          <div className="mb-2 flex items-center justify-between px-2">
            <span className="text-[11.5px] font-semibold tracking-wide text-[var(--dc-muted)]">
              组织空间（{orgs.length}）
            </span>
            <button
              type="button"
              onClick={() => {
                setNewOrgName("");
                setNewOrgError("");
                setNewOrgOpen(true);
              }}
              aria-label="新建组织"
              title="新建组织"
              className="inline-flex h-6 items-center gap-1 rounded-[7px] border border-[var(--dc-line)] bg-[var(--dc-surface)] px-2 text-[11.5px] font-medium text-[var(--dc-ink-secondary)] shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-colors hover:border-[var(--dc-accent-line)] hover:bg-[var(--dc-accent-wash)] hover:text-[var(--dc-accent)] cursor-pointer"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              <span>新建</span>
            </button>
          </div>

          {orgs.length > 5 && (
            <div className="mb-2 px-1">
              <input
                type="search"
                placeholder="筛选组织…"
                value={orgFilter}
                onChange={(e) => setOrgFilter(e.target.value)}
                className="h-8 w-full rounded-[8px] border border-[var(--dc-line)] bg-[var(--dc-surface)]/80 px-2.5 text-[12px] text-[var(--dc-ink)] placeholder:text-[var(--dc-faint)]"
              />
            </div>
          )}

          {/* 组织切换列表 */}
          <nav aria-label="组织列表" className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-0.5">
            {filteredOrgs.map((org) => {
              const active = !isLibraryView && org.id === activeOrgId;
              return (
                <button
                  key={org.id}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => selectOrg(org.id)}
                  className={`flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left text-[13px] transition-all cursor-pointer ${
                    active
                      ? "bg-[var(--dc-surface)] font-semibold text-[var(--dc-ink)] shadow-[0_1px_2px_rgba(15,23,42,0.06),0_0_0_1px_var(--dc-line)]"
                      : "font-medium text-[var(--dc-muted)] hover:bg-[var(--dc-wash-hover)]/70 hover:text-[var(--dc-ink)]"
                  }`}
                >
                  <Building2
                    className={`h-4 w-4 shrink-0 ${active ? "text-[var(--dc-accent)]" : "text-[var(--dc-faint)]"}`}
                    aria-hidden="true"
                  />
                  <span className="truncate">{org.name}</span>
                </button>
              );
            })}
            {orgs.length === 0 && (
              <p className="px-2.5 py-4 text-[12px] text-[var(--dc-faint)]">暂无组织，点击右上角新建。</p>
            )}
          </nav>
        </div>

        {/* 底部独立管理员账号下拉菜单（与桌面端同源） */}
        <div className="mt-4">
          <AccountMenu email={account.email} emailId="identity" onLogout={onLogout} />
        </div>
      </aside>

      {/* 右侧浮动圆角主画布 */}
      <div className="flex min-w-0 flex-col py-0 pr-0 md:py-2 md:pr-2">
        <div className="flex min-h-full min-w-0 flex-1 flex-col overflow-hidden bg-[var(--dc-surface)] md:rounded-[15px] md:border md:border-[var(--dc-line)] md:shadow-[0_2px_12px_-4px_rgba(15,23,42,0.06)]">
          {/* 轻盈磨砂顶栏 */}
          <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface)]/90 px-4 py-3 backdrop-blur-md md:px-6">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              {isLibraryView ? (
                <a
                  id="detail-back"
                  href="#orgs"
                  aria-label="返回组织与账号"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border border-[var(--dc-line)] text-[var(--dc-muted)] no-underline hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)]"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              ) : (
                <span className="md:hidden">
                  <BrandMark size="sm" />
                </span>
              )}
              <div className="min-w-0">
                <h1 id="title" className="truncate text-[16px] font-semibold tracking-[-0.02em] text-[var(--dc-ink)]">
                  {isLibraryView
                    ? libraryDoc?.remote
                      ? projectName(libraryDoc.remote, libraryDoc.display_name)
                      : "知识库内容"
                    : selectedOrg?.name || "组织与账号"}
                </h1>
                {isLibraryView ? (
                  libraryOrgName && <p className="truncate text-[11.5px] text-[var(--dc-muted)]">{libraryOrgName}</p>
                ) : selectedOrg ? (
                  <p className="text-[11.5px] text-[var(--dc-muted)] tabular-nums">
                    {enabledCount}/{users.length} 位启用成员 · {libraries.length} 个知识库
                  </p>
                ) : null}
              </div>
            </div>

            {/* 顶栏集成：跨组织按邮箱搜人 + 移动端退出 */}
            <div className="flex w-full items-center gap-2 sm:w-auto">
              {!isLibraryView && (
                <form role="search" onSubmit={handleAccountSearch} className="flex min-w-0 flex-1 items-center gap-1.5 sm:flex-initial">
                  <div className="relative min-w-0 flex-1 sm:w-[230px]">
                    <Search
                      className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--dc-faint)]"
                      aria-hidden="true"
                    />
                    <input
                      id="account-email-search"
                      aria-label="按邮箱搜索客户"
                      name="email"
                      type="search"
                      maxLength={254}
                      placeholder="按邮箱跨组织查人…"
                      value={searchTerm}
                      onChange={(e) => {
                        setSearchTerm(e.target.value);
                        if (!e.target.value.trim()) {
                          setSearchResults(null);
                          setSearchError("");
                        }
                      }}
                      className="h-8 w-full rounded-[8px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] pl-8 pr-2.5 text-[12.5px] text-[var(--dc-ink)] transition-all placeholder:text-[var(--dc-faint)] focus:border-[var(--dc-accent)] focus:bg-[var(--dc-surface)] focus:shadow-[0_0_0_3px_var(--dc-accent-wash)]"
                    />
                  </div>
                  <Button type="submit" size="sm" variant="secondary" loading={searching}>
                    搜索
                  </Button>
                </form>
              )}
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={theme === "dark" ? "切换浅色" : "切换深色"}
                title={theme === "dark" ? "切换浅色" : "切换深色"}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[7px] text-[var(--dc-muted)] transition-colors hover:bg-[var(--dc-wash)] hover:text-[var(--dc-ink)] cursor-pointer"
              >
                {theme === "dark" ? (
                  <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
              <Button
                size="sm"
                variant="ghost"
                className="md:hidden"
                aria-label="退出登录"
                icon={<LogOut className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => void onLogout()}
              />
            </div>
          </header>

          {/* 窄屏组织切换条（仅 < md 显示） */}
          {!isLibraryView && (
            <div className="flex items-center gap-2 border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)] px-4 py-2.5 md:hidden">
              <select
                aria-label="切换组织"
                value={activeOrgId}
                onChange={(e) => selectOrg(e.target.value)}
                className="h-8 min-w-0 flex-1 rounded-[7px] border border-[var(--dc-line)] bg-[var(--dc-surface)] px-2.5 text-[13px] font-medium text-[var(--dc-ink)]"
              >
                {orgs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                variant="secondary"
                icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={() => {
                  setNewOrgName("");
                  setNewOrgError("");
                  setNewOrgOpen(true);
                }}
              >
                新建组织
              </Button>
            </div>
          )}

          <main id="main" className="mx-auto w-full max-w-[1200px] flex-1 px-4 py-5 md:px-7 md:py-6">
            {isLibraryView ? (
              <div className="dc-animate-in">
                {libraryLoading ? (
                  <div className="h-[460px] animate-pulse rounded-[13px] bg-[var(--dc-wash)]" />
                ) : libraryError ? (
                  <div role="alert" className="rounded-[12px] border border-[var(--dc-danger-line)] bg-[var(--dc-danger-wash)] p-5 text-[13.5px] text-[var(--dc-danger)]">
                    {libraryError}
                  </div>
                ) : libraryPaths.length ? (
                  <LibraryReader
                    paths={libraryPaths}
                    activePath={activeLibPath === "index.md" ? "" : activeLibPath}
                    files={libraryDoc?.files ?? {}}
                    activeDocs={libraryDoc?.active_docs}
                    archiveDocs={libraryDoc?.archive_docs}
                    isGlobal={libraryDoc?.is_global ?? libraryDoc?.remote === "@environment"}
                    baseHash={`#library/${libOrgId}/${encodeURIComponent(libId)}`}
                    articleId="published-file"
                    emptyText="此文件为空。"
                  />
                ) : (
                  <div className="rounded-[13px] border border-dashed border-[var(--dc-line-strong)] bg-[var(--dc-surface-subtle)] px-6 py-12 text-center text-[13.5px] text-[var(--dc-muted)]">
                    该知识库暂无已发布的文档。
                  </div>
                )}
              </div>
            ) : (
              <div className="dc-animate-in space-y-6">
                {/* 跨组织搜索结果浮出面板（仅搜索时显示） */}
                {(searchResults !== null || searchError) && (
                  <section className="dc-animate-in overflow-hidden rounded-[12px] border border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)]/35">
                    <div className="flex items-center justify-between border-b border-[var(--dc-accent-line)]/50 px-4 py-2 text-[12px]">
                      <span className="font-semibold text-[var(--dc-accent)]">
                        跨组织搜索结果{searchResults ? `（${searchResults.length}）` : ""}
                      </span>
                      <button
                        type="button"
                        aria-label="关闭搜索结果"
                        onClick={() => {
                          setSearchTerm("");
                          setSearchResults(null);
                          setSearchError("");
                        }}
                        className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--dc-muted)] hover:bg-[var(--dc-surface)] hover:text-[var(--dc-ink)] cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    {searchError ? (
                      <p role="alert" className="px-4 py-3 text-[13px] text-[var(--dc-danger)]">
                        {searchError}
                      </p>
                    ) : searchResults && searchResults.length ? (
                      <div role="region" aria-label="客户账号搜索结果" className="overflow-x-auto bg-[var(--dc-surface)]">
                        <table className="w-full border-collapse text-left text-[13px]">
                          <tbody className="divide-y divide-[var(--dc-line-subtle)]">
                            {searchResults.map((item) => (
                              <tr key={item.id} className="hover:bg-[var(--dc-surface-subtle)]">
                                <td className="break-all px-4 py-2.5 font-mono text-[12.5px]">{item.email}</td>
                                <td className="px-4 py-2.5 text-[var(--dc-muted)]">{item.org_name}</td>
                                <td className="px-4 py-2.5">
                                  <Badge tone={item.enabled ? "success" : "neutral"} dot>
                                    {item.enabled ? "已启用" : "已停用"}
                                  </Badge>
                                </td>
                                <td className="whitespace-nowrap px-4 py-2.5 text-right">
                                  <a
                                    href={`#orgs/${encodeURIComponent(item.org_id)}/${encodeURIComponent(item.id)}`}
                                    aria-label={`查看账号 ${item.email}`}
                                    onClick={() => {
                                      setSearchResults(null);
                                      setSearchTerm("");
                                    }}
                                    className="font-medium text-[var(--dc-accent)] no-underline hover:underline"
                                  >
                                    查看账号
                                  </a>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <p role="status" className="bg-[var(--dc-surface)] px-4 py-3 text-[13px] text-[var(--dc-muted)]">
                        没有找到匹配的客户账号。
                      </p>
                    )}
                  </section>
                )}

                {activeOrgId && (
                  <div className="rounded-xl border border-[var(--dc-line)] bg-[var(--dc-surface)] px-5 py-3">
                    <button aria-expanded={versionsOpen} className="flex w-full items-center justify-between text-[14px] font-semibold" onClick={() => setVersionsOpen(v => !v)}>
                      客户端与插件版本
                      <span className="text-xs font-normal text-[var(--dc-muted)]">{versionsOpen ? "收起" : "查看统计"}</span>
                    </button>
                    {versionsOpen && <div className="mt-4"><VersionOverview key={activeOrgId} org={activeOrgId} /></div>}
                  </div>
                )}
                {/* 客户账号管理区 */}
                <section className="space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <h2 className="text-[14.5px] font-semibold tracking-[-0.01em] text-[var(--dc-ink)]">客户账号</h2>
                      <span className="rounded-full bg-[var(--dc-wash)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--dc-muted)]">
                        {users.length}
                      </span>
                    </div>
                    {activeOrgId && (
                      <Button
                        size="sm"
                        variant="primary"
                        icon={<UserPlus className="h-3.5 w-3.5" aria-hidden="true" />}
                        onClick={() => {
                          setNewUserEmail("");
                          setNewUserPass("");
                          setNewUserIsAdmin(false);
                          setNewUserError("");
                          setNewUserOpen(true);
                        }}
                      >
                        添加客户
                      </Button>
                    )}
                  </div>

                  <div className="overflow-hidden rounded-[13px] border border-[var(--dc-line)] bg-[var(--dc-surface)]">
                    {loadingOrgData ? (
                      <div className="space-y-2.5 p-4">
                        <div className="h-10 animate-pulse rounded-[8px] bg-[var(--dc-wash)]" />
                        <div className="h-10 animate-pulse rounded-[8px] bg-[var(--dc-wash)]" />
                      </div>
                    ) : users.length ? (
                      <div className="dc-management md:max-h-[400px] md:overflow-y-auto" role="region" aria-label="客户账号列表">
                        <table className="dc-responsive-table w-full border-collapse text-left text-[13px] md:table-fixed">
                          <thead className="hidden md:table-header-group">
                            <tr className="sticky top-0 z-10 border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)] text-[11.5px] text-[var(--dc-muted)]">
                              <th className="w-[42%] px-5 py-2.5 font-medium">登录邮箱</th>
                              <th className="px-5 py-2.5 font-medium">角色与状态</th>
                              <th className="w-[220px] px-5 py-2.5 text-right font-medium">操作</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--dc-line-subtle)]">
                            {users.map((user) => {
                              const isOrgAdmin = user.org_role === "org_admin";
                              return (
                                <tr
                                  key={user.id}
                                  id={`account-${user.id}`}
                                  tabIndex={-1}
                                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 transition-colors hover:bg-[var(--dc-surface-subtle)] focus:bg-[var(--dc-accent-wash)]/55 focus:outline-none md:table-row md:px-0 md:py-0"
                                >
                                  <td className="min-w-0 flex-1 break-all font-mono text-[12.5px] font-medium text-[var(--dc-ink)] md:px-5 md:py-3 md:font-normal">
                                    {user.email}
                                  </td>
                                  <td className="md:px-5 md:py-3">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      {isOrgAdmin && <Badge tone="accent">组织管理员</Badge>}
                                      <Badge tone={user.enabled ? "success" : "neutral"} dot>
                                        {user.enabled ? "已启用" : "已停用"}
                                      </Badge>
                                    </div>
                                  </td>
                                  <td className="md:px-5 md:py-3 md:text-right">
                                    <div className="inline-flex items-center gap-1">
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        loading={roleBusyId === user.id}
                                        icon={<Shield className="h-3.5 w-3.5" aria-hidden="true" />}
                                        className={
                                          isOrgAdmin
                                            ? "text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                                            : "text-[var(--dc-accent)] hover:bg-[var(--dc-accent-wash)]"
                                        }
                                        onClick={() => void toggleOrgAdmin(user)}
                                      >
                                        {isOrgAdmin ? "撤销管理员" : "设为管理员"}
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        loading={statusBusyId === user.id}
                                        icon={
                                          user.enabled ? (
                                            <UserX className="h-3.5 w-3.5" aria-hidden="true" />
                                          ) : (
                                            <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                                          )
                                        }
                                        className={
                                          user.enabled
                                            ? "text-[var(--dc-ink-secondary)] hover:bg-[var(--dc-danger-wash)] hover:text-[var(--dc-danger)]"
                                            : "text-[var(--dc-accent)] hover:bg-[var(--dc-accent-wash)] hover:text-[var(--dc-accent)]"
                                        }
                                        onClick={() => {
                                          if (user.enabled) setConfirmDisableUser(user);
                                          else void toggleUserStatus(user, true);
                                        }}
                                      >
                                        {user.enabled ? "停用" : "启用"}
                                      </Button>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <p className="px-5 py-9 text-center text-[13px] text-[var(--dc-muted)]">
                        {activeOrgId ? "此组织还没有客户账号，点击右上角「添加客户」创建。" : "请先在左侧新建组织。"}
                      </p>
                    )}
                  </div>
                </section>

                {/* 组织知识库权限管理区 */}
                {activeOrgId && (
                  <section aria-labelledby="reviewers-heading" className="space-y-3">
                    <div className="flex items-center gap-2">
                      <h2 id="reviewers-heading" className="text-[14.5px] font-semibold tracking-[-0.01em] text-[var(--dc-ink)]">
                        组织知识库
                      </h2>
                      <span className="rounded-full bg-[var(--dc-wash)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--dc-muted)]">
                        {libraries.length}
                      </span>
                    </div>

                    <div className="overflow-hidden rounded-[13px] border border-[var(--dc-line)] bg-[var(--dc-surface)]">
                      {loadingOrgData ? (
                        <div className="space-y-2.5 p-4">
                          <div className="h-12 animate-pulse rounded-[8px] bg-[var(--dc-wash)]" />
                          <div className="h-12 animate-pulse rounded-[8px] bg-[var(--dc-wash)]" />
                        </div>
                      ) : libraries.length ? (
                        <div className="dc-management md:max-h-[460px] md:overflow-y-auto" role="region" aria-label="知识库列表">
                          <table className="dc-responsive-table w-full border-collapse text-left text-[13px] md:table-fixed" aria-labelledby="reviewers-heading">
                            <thead className="hidden md:table-header-group">
                              <tr className="sticky top-0 z-10 border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)] text-[11.5px] text-[var(--dc-muted)]">
                                <th className="w-[44%] px-5 py-2.5 font-medium">知识库</th>
                                <th className="px-5 py-2.5 font-medium">审批人与权限</th>
                                <th className="w-[120px] px-5 py-2.5 text-right font-medium">操作</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--dc-line-subtle)]">
                              {libraries.map((lib) => {
                                const { title, group } = splitProjectName(lib.remote, lib.display_name);
                                const isNonRepo = isNonRepoLibrary(lib);
                                const reviewerSet = new Set(lib.reviewers);
                                const approvers = users.filter((u) => reviewerSet.has(u.id));
                                const blockedCount = Object.values(lib.roles).filter((r) => r === "none").length;

                                return (
                                  <tr
                                    key={lib.id}
                                    className="flex flex-col gap-2.5 px-4 py-3.5 transition-colors hover:bg-[var(--dc-surface-subtle)] md:table-row md:px-0 md:py-0"
                                  >
                                    <td className="md:px-5 md:py-3.5">
                                      <a
                                        href={`#library/${activeOrgId}/${lib.id}`}
                                        aria-label={`查看内容 · ${projectName(lib.remote, lib.display_name)}`}
                                        className="group inline-flex max-w-full items-center gap-3 no-underline"
                                      >
                                        <span
                                          className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border transition-colors ${
                                            isNonRepo
                                              ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]"
                                              : "border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] text-[var(--dc-muted)] group-hover:border-[var(--dc-accent-line)] group-hover:bg-[var(--dc-accent-wash)] group-hover:text-[var(--dc-accent)]"
                                          }`}
                                        >
                                          {isNonRepo ? <Globe className="h-4 w-4" aria-hidden="true" /> : <BookOpen className="h-4 w-4" aria-hidden="true" />}
                                        </span>
                                        <span className="min-w-0">
                                          <strong className="block truncate text-[13.5px] font-semibold text-[var(--dc-ink)] group-hover:text-[var(--dc-accent)]">
                                            {title}
                                          </strong>
                                          {group && (
                                            <small className="block truncate font-mono text-[11.5px] text-[var(--dc-muted)]" title={lib.remote}>
                                              {group}
                                            </small>
                                          )}
                                        </span>
                                      </a>
                                    </td>

                                    <td className="md:px-5 md:py-3.5">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        {approvers.length ? (
                                          approvers.map((u) => (
                                            <span
                                              key={u.id}
                                              title={u.enabled ? u.email : `${u.email}（已停用）`}
                                              className={`inline-flex max-w-full items-center gap-1.5 truncate rounded-[6px] border px-2 py-0.5 font-mono text-[11.5px] ${
                                                u.enabled
                                                  ? "border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] text-[var(--dc-ink-secondary)]"
                                                  : "border-[var(--dc-line-subtle)] bg-[var(--dc-wash)]/70 text-[var(--dc-faint)] line-through"
                                              }`}
                                            >
                                              <span
                                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                                  u.enabled ? "bg-emerald-500" : "bg-[var(--dc-faint)]"
                                                }`}
                                                aria-hidden="true"
                                              />
                                              <span className="truncate">{u.email}</span>
                                            </span>
                                          ))
                                        ) : (
                                          <span className="text-[12.5px] text-[var(--dc-faint)]">未指派审批人</span>
                                        )}
                                        {lib.default_access === "none" && <Badge tone="neutral">仅指定可见</Badge>}
                                        {blockedCount > 0 && <Badge tone="neutral">禁用 {blockedCount}</Badge>}
                                        <span className="ml-auto rounded-[6px] bg-[var(--dc-wash)] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-[var(--dc-muted)]">
                                          {lib.active_count ?? 0} 篇{isNonRepo ? "文档" : "常用"}
                                          {!isNonRepo && (lib.archive_count ?? 0) > 0 ? ` · ${lib.archive_count} 归档` : ""}
                                        </span>
                                      </div>
                                    </td>

                                    <td className="md:px-5 md:py-3.5 md:text-right">
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        icon={<Shield className="h-3.5 w-3.5" aria-hidden="true" />}
                                        className="text-[var(--dc-ink-secondary)] hover:text-[var(--dc-accent)]"
                                        aria-label={`管理权限 · ${projectName(lib.remote, lib.display_name)}`}
                                        onClick={() => setEditingLibrary(lib)}
                                      >
                                        管理权限
                                      </Button>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <p className="px-5 py-9 text-center text-[13px] text-[var(--dc-muted)]">此组织还没有知识库。</p>
                      )}
                    </div>
                  </section>
                )}
              </div>
            )}
          </main>
        </div>
      </div>

      {/* 新建组织弹窗 */}
      <Modal
        open={newOrgOpen}
        title="新建组织"
        busy={newOrgBusy}
        onClose={() => setNewOrgOpen(false)}
        footer={
          <>
            <Button variant="secondary" disabled={newOrgBusy} onClick={() => setNewOrgOpen(false)}>
              取消
            </Button>
            <Button type="submit" form="new-org-form" variant="primary" loading={newOrgBusy}>
              创建组织
            </Button>
          </>
        }
      >
        <form id="new-org-form" onSubmit={handleCreateOrg} className="space-y-3">
          <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
            组织名称
            <input
              type="text"
              autoFocus
              required
              maxLength={120}
              placeholder="例如：研发平台部"
              value={newOrgName}
              onChange={(e) => setNewOrgName(e.target.value)}
              className="mt-1.5 h-10 w-full rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-3 text-[13.5px] font-normal text-[var(--dc-ink)] focus:border-[var(--dc-accent)] focus:bg-[var(--dc-surface)]"
            />
          </label>
          <p className="text-[12px] text-[var(--dc-muted)]">
            新建组织时会自动初始化共享开发环境知识库。
          </p>
          {newOrgError && (
            <p role="alert" className="text-[13px] text-[var(--dc-danger)]">
              {newOrgError}
            </p>
          )}
        </form>
      </Modal>

      {/* 添加客户弹窗 */}
      <Modal
        open={newUserOpen}
        title="添加客户"
        subtitle={selectedOrg?.name}
        busy={newUserBusy}
        onClose={() => setNewUserOpen(false)}
        footer={
          <>
            <Button variant="secondary" disabled={newUserBusy} onClick={() => setNewUserOpen(false)}>
              取消
            </Button>
            <Button type="submit" form="new-user-form" variant="primary" loading={newUserBusy}>
              创建账号
            </Button>
          </>
        }
      >
        <form id="new-user-form" onSubmit={handleCreateUser} className="space-y-4">
          <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
            登录邮箱
            <input
              type="email"
              autoFocus
              required
              placeholder="developer@company.com"
              value={newUserEmail}
              onChange={(e) => setNewUserEmail(e.target.value)}
              className="mt-1.5 h-10 w-full rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-3 text-[13.5px] font-normal text-[var(--dc-ink)] focus:border-[var(--dc-accent)] focus:bg-[var(--dc-surface)]"
            />
          </label>
          <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
            初始密码（留空自动生成）
            <input
              type="password"
              minLength={8}
              maxLength={512}
              autoComplete="new-password"
              placeholder="至少 8 位，留空将生成随机密码"
              value={newUserPass}
              onChange={(e) => setNewUserPass(e.target.value)}
              className="mt-1.5 h-10 w-full rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-3 text-[13.5px] font-normal text-[var(--dc-ink)] focus:border-[var(--dc-accent)] focus:bg-[var(--dc-surface)]"
            />
          </label>
          <label className="flex cursor-pointer items-center gap-2 rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-3 py-2.5 text-[13px] text-[var(--dc-ink)]">
            <input
              type="checkbox"
              checked={newUserIsAdmin}
              onChange={(e) => setNewUserIsAdmin(e.target.checked)}
              className="h-4 w-4 accent-[var(--dc-accent)]"
            />
            <span>同时设为组织管理员（可自主管理本组织成员与知识库）</span>
          </label>
          {newUserError && (
            <p role="alert" className="text-[13px] text-[var(--dc-danger)]">
              {newUserError}
            </p>
          )}
        </form>
      </Modal>

      {/* 初始密码弹窗 */}
      <Modal
        open={secretPassword !== null}
        title="初始密码"
        onClose={() => setSecretPassword(null)}
        footer={
          <>
            <Button
              variant="secondary"
              icon={secretCopied ? <Check className="h-3.5 w-3.5 text-[var(--dc-ok)]" /> : <Copy className="h-3.5 w-3.5" />}
              onClick={async () => {
                if (!secretPassword) return;
                try {
                  await navigator.clipboard.writeText(secretPassword);
                  setSecretCopied(true);
                } catch {
                  notify("请手动复制输入框中的密码");
                }
              }}
            >
              {secretCopied ? "已复制" : "复制密码"}
            </Button>
            <Button variant="primary" onClick={() => setSecretPassword(null)}>
              完成
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-[var(--dc-muted)]">复制后安全转交给客户，关闭弹窗后无法再次查看明文密码。</p>
        <input
          type="text"
          readOnly
          aria-label="初始密码"
          value={secretPassword ?? ""}
          onFocus={(e) => e.currentTarget.select()}
          autoFocus
          className="mt-3 h-11 w-full rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-3.5 font-mono text-[14px] text-[var(--dc-ink)]"
        />
      </Modal>

      {/* 停用账号二次确认弹窗 */}
      <Modal
        open={confirmDisableUser !== null}
        title="确认停用账号"
        icon={
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--dc-danger-wash)] text-[var(--dc-danger)]">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          </span>
        }
        busy={statusBusyId !== null}
        onClose={() => setConfirmDisableUser(null)}
        footer={
          <>
            <Button variant="secondary" disabled={statusBusyId !== null} onClick={() => setConfirmDisableUser(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              loading={statusBusyId !== null}
              onClick={() => confirmDisableUser && void toggleUserStatus(confirmDisableUser, false)}
            >
              确认停用
            </Button>
          </>
        }
      >
        <p className="text-[13.5px] leading-relaxed text-[var(--dc-ink-secondary)]">
          停用 <code className="rounded bg-[var(--dc-wash)] px-1.5 py-0.5 font-mono text-[12.5px]">{confirmDisableUser?.email}</code> 后，该账号在客户工作台与本机应用的所有登录会话将立即失效。后续可随时重新启用。
        </p>
      </Modal>

      {/* 知识库权限管理两步弹窗 */}
      <AccessModal
        key={editingLibrary?.id ?? "closed"}
        orgId={activeOrgId}
        library={editingLibrary}
        users={users}
        onClose={() => setEditingLibrary(null)}
        onSaved={async () => {
          setEditingLibrary(null);
          await loadOrgDetails(activeOrgId);
          notify("知识库权限已保存", "success");
        }}
      />
    </div>
  );
}
