import { VersionOverview } from "../VersionOverview";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  BookOpen,
  Check,
  Copy,
  GitBranch,
  Globe,
  KeyRound,
  Plus,
  Settings2,
  Shield,
  SlidersHorizontal,
  Trash2,
  UserCheck,
  UserMinus,
  UserPlus,
  UserX,
  Users,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/Button";
import { Modal } from "@/components/Modal";
import { apiFetch } from "@/lib/api";
import { isNonRepoLibrary, projectName, splitProjectName } from "@/lib/format";
import type { AccessRole, AdminLibrary, DefaultAccess, OrgAccount, OrgOverview } from "@/lib/types";
import { AccessModal } from "../admin/AccessModal";

interface OrgAdminViewProps {
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
  onLibrariesChanged: () => Promise<void>;
  onSelfResigned: () => Promise<void>;
}

const CAPACITY_PRESETS_KB = [32, 64, 128, 192, 256];

function bytesToKb(bytes: number | null | undefined): number {
  return Math.round((bytes ?? 65536) / 1024);
}

export function OrgAdminView({
  onNotify,
  onLibrariesChanged,
  onSelfResigned,
}: OrgAdminViewProps) {
  const [tab, setTab] = useState<"libraries" | "members" | "versions">("libraries");
  const [overview, setOverview] = useState<OrgOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // 权限编辑弹窗
  const [editingAccessLib, setEditingAccessLib] = useState<AdminLibrary | null>(null);

  // 新建知识库弹窗（统一入口：不绑定代码仓 vs 绑定 Git 仓库）
  const [createLibOpen, setCreateLibOpen] = useState(false);
  const [createLibMode, setCreateLibMode] = useState<"shared" | "project">("shared");
  const [libDisplayName, setLibDisplayName] = useState("");
  const [libSlug, setLibSlug] = useState("");
  const [libDefaultAccess, setLibDefaultAccess] = useState<DefaultAccess>("read");
  const [libGitRemote, setLibGitRemote] = useState("");
  const [libCustomKb, setLibCustomKb] = useState("");
  const [createLibBusy, setCreateLibBusy] = useState(false);
  const [createLibError, setCreateLibError] = useState("");

  // 编辑单个知识库设置弹窗
  const [settingsLib, setSettingsLib] = useState<AdminLibrary | null>(null);
  const [editDisplayName, setEditDisplayName] = useState("");
  const [editDefaultAccess, setEditDefaultAccess] = useState<DefaultAccess>("read");
  const [editUseOrgDefault, setEditUseOrgDefault] = useState(true);
  const [editLimitKb, setEditLimitKb] = useState(64);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsError, setSettingsError] = useState("");

  // 组织默认容量弹窗
  const [orgCapOpen, setOrgCapOpen] = useState(false);
  const [orgCapKb, setOrgCapKb] = useState(64);
  const [orgCapBusy, setOrgCapBusy] = useState(false);
  const [orgCapError, setOrgCapError] = useState("");

  // 删除自建知识库确认
  const [deletingLib, setDeletingLib] = useState<AdminLibrary | null>(null);
  const [deleteLibBusy, setDeleteLibBusy] = useState(false);

  // 应急收回锁
  const [revokingLibId, setRevokingLibId] = useState<string | null>(null);

  // 添加成员弹窗 & 一次性密码弹窗
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [newMemberEmail, setNewMemberEmail] = useState("");
  const [newMemberPass, setNewMemberPass] = useState("");
  const [addMemberBusy, setAddMemberBusy] = useState(false);
  const [addMemberError, setAddMemberError] = useState("");
  const [secretModal, setSecretModal] = useState<{ title: string; email: string; password: string } | null>(
    null,
  );
  const [secretCopied, setSecretCopied] = useState(false);

  // 成员治理确认弹窗
  const [confirmAction, setConfirmAction] = useState<
    | { kind: "promote"; user: OrgAccount }
    | { kind: "resign"; user: OrgAccount }
    | { kind: "disable"; user: OrgAccount }
    | { kind: "reset-pw"; user: OrgAccount }
    | null
  >(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [enablingUserId, setEnablingUserId] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setError("");
    try {
      const data = await apiFetch<OrgOverview>("/org/overview", "GET", undefined, "customer");
      setOverview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载组织管理数据失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const enabledAdminCount = useMemo(
    () =>
      (overview?.accounts || []).filter((a) => a.enabled && a.org_role === "org_admin").length,
    [overview],
  );

  function openCreateLibModal() {
    setCreateLibMode("shared");
    setLibDisplayName("");
    setLibSlug("");
    setLibDefaultAccess("read");
    setLibGitRemote("");
    setLibCustomKb("");
    setCreateLibError("");
    setCreateLibOpen(true);
  }

  async function handleCreateLibrary(event: FormEvent) {
    event.preventDefault();
    if (createLibBusy) return;
    setCreateLibBusy(true);
    setCreateLibError("");
    try {
      if (createLibMode === "shared") {
        await apiFetch(
          "/org/libraries/shared",
          "POST",
          {
            slug: libSlug.trim(),
            display_name: libDisplayName.trim(),
            default_access: libDefaultAccess,
          },
          "customer",
        );
        onNotify(`已新建知识库「${libDisplayName.trim()}」`, "success");
      } else {
        const parsedKb = libCustomKb.trim() ? Number(libCustomKb.trim()) : null;
        if (parsedKb !== null && (!Number.isFinite(parsedKb) || parsedKb < 32 || parsedKb > 256)) {
          setCreateLibError("容量上限须在 32 ～ 256 KB 之间");
          setCreateLibBusy(false);
          return;
        }
        await apiFetch(
          "/org/libraries/project",
          "POST",
          {
            remote: libGitRemote.trim(),
            byte_limit: parsedKb !== null ? Math.round(parsedKb * 1024) : null,
          },
          "customer",
        );
        onNotify("已预创建绑定代码仓的知识库", "success");
      }
      setCreateLibOpen(false);
      await Promise.all([loadOverview(), onLibrariesChanged()]);
    } catch (err) {
      setCreateLibError(err instanceof Error ? err.message : "创建知识库失败");
    } finally {
      setCreateLibBusy(false);
    }
  }

  function openLibSettings(lib: AdminLibrary) {
    setSettingsLib(lib);
    setEditDisplayName(lib.display_name || projectName(lib.remote, lib.display_name));
    setEditDefaultAccess(lib.default_access || "read");
    setEditUseOrgDefault(lib.byte_limit === null || lib.byte_limit === undefined);
    setEditLimitKb(bytesToKb(lib.byte_limit ?? overview?.org.default_knowledge_bytes));
    setSettingsError("");
  }

  async function handleSaveLibSettings(event: FormEvent) {
    event.preventDefault();
    if (!settingsLib || settingsBusy) return;
    const isNonRepo = isNonRepoLibrary(settingsLib);
    if (!isNonRepo && !editUseOrgDefault && (editLimitKb < 32 || editLimitKb > 256)) {
      setSettingsError("容量上限须在 32 ～ 256 KB 之间");
      return;
    }
    setSettingsBusy(true);
    setSettingsError("");
    try {
      const payload: Record<string, unknown> = {
        default_access: editDefaultAccess,
      };
      if (isNonRepo) {
        payload.display_name = editDisplayName.trim();
      } else if (editUseOrgDefault) {
        payload.clear_byte_limit = true;
      } else {
        payload.byte_limit = Math.round(editLimitKb * 1024);
      }
      await apiFetch(`/org/libraries/${settingsLib.id}`, "PUT", payload, "customer");
      setSettingsLib(null);
      onNotify("知识库设置已更新", "success");
      await Promise.all([loadOverview(), onLibrariesChanged()]);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : "保存设置失败");
    } finally {
      setSettingsBusy(false);
    }
  }

  async function handleSaveOrgCap(event: FormEvent) {
    event.preventDefault();
    if (orgCapBusy) return;
    if (orgCapKb < 32 || orgCapKb > 256) {
      setOrgCapError("组织默认容量须在 32 ～ 256 KB 之间");
      return;
    }
    setOrgCapBusy(true);
    setOrgCapError("");
    try {
      await apiFetch(
        "/org/settings",
        "PUT",
        { default_knowledge_bytes: Math.round(orgCapKb * 1024) },
        "customer",
      );
      setOrgCapOpen(false);
      onNotify(`已将本组织默认项目容量上限更新为 ${orgCapKb} KB`, "success");
      await Promise.all([loadOverview(), onLibrariesChanged()]);
    } catch (err) {
      setOrgCapError(err instanceof Error ? err.message : "更新默认容量失败");
    } finally {
      setOrgCapBusy(false);
    }
  }

  async function handleDeleteLibrary() {
    if (!deletingLib || deleteLibBusy) return;
    setDeleteLibBusy(true);
    try {
      await apiFetch(`/org/libraries/${deletingLib.id}`, "DELETE", undefined, "customer");
      onNotify(`已删除知识库「${projectName(deletingLib.remote, deletingLib.display_name)}」`, "success");
      setDeletingLib(null);
      await Promise.all([loadOverview(), onLibrariesChanged()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "删除知识库失败", "error");
    } finally {
      setDeleteLibBusy(false);
    }
  }

  async function handleEmergencyRevokeGrant(lib: AdminLibrary) {
    if (revokingLibId) return;
    setRevokingLibId(lib.id);
    try {
      await apiFetch(`/org/libraries/${lib.id}/write-grant`, "DELETE", undefined, "customer");
      onNotify(`已收回「${projectName(lib.remote, lib.display_name)}」的临时写入锁`, "success");
      await Promise.all([loadOverview(), onLibrariesChanged()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "收回授权失败", "error");
    } finally {
      setRevokingLibId(null);
    }
  }

  async function handleAddMember(event: FormEvent) {
    event.preventDefault();
    if (!newMemberEmail.trim() || addMemberBusy) return;
    setAddMemberBusy(true);
    setAddMemberError("");
    try {
      const created = await apiFetch<{ email: string; initial_password: string }>(
        "/org/accounts",
        "POST",
        { email: newMemberEmail.trim(), password: newMemberPass || null },
        "customer",
      );
      setAddMemberOpen(false);
      setNewMemberEmail("");
      setNewMemberPass("");
      setSecretModal({
        title: "成员初始密码",
        email: created.email,
        password: created.initial_password,
      });
      setSecretCopied(false);
      await loadOverview();
    } catch (err) {
      setAddMemberError(err instanceof Error ? err.message : "添加成员失败");
    } finally {
      setAddMemberBusy(false);
    }
  }

  async function handleEnableMember(user: OrgAccount) {
    setEnablingUserId(user.id);
    try {
      await apiFetch(`/org/accounts/${user.id}/enabled`, "PUT", { enabled: true }, "customer");
      onNotify(`已启用 ${user.email}`, "success");
      await loadOverview();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "启用失败", "error");
    } finally {
      setEnablingUserId(null);
    }
  }

  async function handleConfirmMemberAction() {
    if (!confirmAction || actionBusy) return;
    setActionBusy(true);
    try {
      const { kind, user } = confirmAction;
      if (kind === "promote") {
        await apiFetch(
          `/org/accounts/${user.id}/org-role`,
          "PUT",
          { org_role: "org_admin" },
          "customer",
        );
        onNotify(`已将 ${user.email} 提拔为组织管理员`, "success");
        setConfirmAction(null);
        await loadOverview();
      } else if (kind === "resign") {
        await apiFetch(
          `/org/accounts/${user.id}/org-role`,
          "PUT",
          { org_role: "member" },
          "customer",
        );
        onNotify("你已退出组织管理员身份", "success");
        setConfirmAction(null);
        await onSelfResigned();
      } else if (kind === "disable") {
        await apiFetch(`/org/accounts/${user.id}/enabled`, "PUT", { enabled: false }, "customer");
        onNotify(`已停用 ${user.email}`, "success");
        setConfirmAction(null);
        await loadOverview();
      } else if (kind === "reset-pw") {
        const res = await apiFetch<{ email: string; initial_password: string }>(
          `/org/accounts/${user.id}/reset-password`,
          "POST",
          undefined,
          "customer",
        );
        setConfirmAction(null);
        setSecretModal({
          title: "重置后的临时密码",
          email: res.email,
          password: res.initial_password,
        });
        setSecretCopied(false);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "操作失败", "error");
    } finally {
      setActionBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-10 w-64 animate-pulse rounded-[10px] bg-[var(--dc-wash)]" />
        <div className="h-64 animate-pulse rounded-[14px] bg-[var(--dc-wash)]" />
      </div>
    );
  }

  if (error || !overview) {
    return (
      <div
        role="alert"
        className="rounded-[13px] border border-[var(--dc-danger-line)] bg-[var(--dc-danger-wash)] p-5 text-[13.5px] text-[var(--dc-danger)]"
      >
        {error || "无法加载组织管理数据"}
      </div>
    );
  }

  const defaultKb = bytesToKb(overview.org.default_knowledge_bytes);

  return (
    <div className="dc-animate-in dc-management space-y-5">
      {/* 极简二级底划线切换条 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--dc-line-subtle)]">
        <nav aria-label="组织管理分区" className="dc-org-tabs -mb-px flex items-center gap-6">
          <button
            type="button"
            aria-label="知识库与权限" onClick={() => setTab("libraries")}
            className={`relative inline-flex items-center gap-1.5 pb-2.5 text-[13.5px] transition-colors cursor-pointer ${
              tab === "libraries"
                ? "font-semibold text-[var(--dc-ink)] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:rounded-full after:bg-[var(--dc-ink)]"
                : "font-medium text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="max-sm:hidden">知识库与权限</span><span className="sm:hidden">知识库</span>
            <span className="rounded-full bg-[var(--dc-wash)] px-1.5 py-0.2 font-mono text-[11px] tabular-nums text-[var(--dc-muted)]">
              {overview.libraries.length}
            </span>
          </button>
          <button
            type="button"
            aria-label="成员与管理员" onClick={() => setTab("members")}
            className={`relative inline-flex items-center gap-1.5 pb-2.5 text-[13.5px] transition-colors cursor-pointer ${
              tab === "members"
                ? "font-semibold text-[var(--dc-ink)] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:rounded-full after:bg-[var(--dc-ink)]"
                : "font-medium text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
            }`}
          >
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="max-sm:hidden">成员与管理员</span><span className="sm:hidden">成员</span>
            <span className="rounded-full bg-[var(--dc-wash)] px-1.5 py-0.2 font-mono text-[11px] tabular-nums text-[var(--dc-muted)]">
              {overview.accounts.length}
            </span>
          </button>
          <button type="button" aria-label="客户端与插件版本" onClick={() => setTab("versions")}
            className={`pb-2.5 text-[13.5px] cursor-pointer ${tab === "versions" ? "border-b-2 border-[var(--dc-ink)] font-semibold" : "text-[var(--dc-muted)]"}`}>
            <span className="max-sm:hidden">客户端与插件版本</span><span className="sm:hidden">版本</span>
          </button>
        </nav>

        <div className="flex flex-wrap items-center gap-2 pb-2">
          {tab === "versions" ? null : tab === "libraries" ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setOrgCapKb(defaultKb);
                  setOrgCapError("");
                  setOrgCapOpen(true);
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-[var(--dc-line)] bg-[var(--dc-surface)] px-2.5 text-[12px] text-[var(--dc-muted)] transition-colors hover:border-[var(--dc-line-strong)] hover:text-[var(--dc-ink)] cursor-pointer"
                title="调整绑定代码仓知识库的默认精炼容量上限（32 KB ～ 256 KB）"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  代码仓默认上限：<strong className="font-mono font-semibold text-[var(--dc-ink)]">{defaultKb} KB</strong>
                </span>
              </button>
              <Button
                size="sm"
                variant="primary"
                icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={openCreateLibModal}
              >
                新建知识库
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="primary"
              icon={<UserPlus className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() => {
                setNewMemberEmail("");
                setNewMemberPass("");
                setAddMemberError("");
                setAddMemberOpen(true);
              }}
            >
              添加成员
            </Button>
          )}
        </div>
      </div>

      {tab === "versions" && <VersionOverview />}
      {/* 分区 1：知识库与权限 */}
      {tab === "libraries" && (
        <div className="overflow-hidden rounded-[13px] border border-[var(--dc-line)] bg-[var(--dc-surface)]">
          {overview.libraries.length ? (
            <div className="overflow-x-auto">
              <table className="dc-responsive-table w-full border-collapse text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)] text-[11.5px] text-[var(--dc-muted)]">
                    <th className="w-[36%] px-5 py-2.5 font-medium">知识库</th>
                    <th className="px-5 py-2.5 font-medium">审批人与状态</th>
                    <th className="w-[220px] px-5 py-2.5 text-right font-medium">管理</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--dc-line-subtle)]">
                  {overview.libraries.map((lib) => {
                    const isNonRepo = isNonRepoLibrary(lib);
                    const { title, group } = splitProjectName(lib.remote, lib.display_name);
                    const reviewerSet = new Set(lib.reviewers);
                    const approvers = overview.accounts.filter((a) => reviewerSet.has(a.id));
                    const blockedCount = Object.values(lib.roles).filter((r) => r === "none").length;
                    const effKb = bytesToKb(lib.effective_limit ?? overview.org.default_knowledge_bytes);

                    return (
                      <tr key={lib.id} className="transition-colors hover:bg-[var(--dc-surface-subtle)]/70">
                        <td className="px-5 py-3.5 align-top">
                          <div className="flex items-start gap-3">
                            <span
                              className={`mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border ${
                                isNonRepo
                                  ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]"
                                  : "border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] text-[var(--dc-muted)]"
                              }`}
                            >
                              {isNonRepo ? (
                                <Globe className="h-4 w-4" aria-hidden="true" />
                              ) : (
                                <BookOpen className="h-4 w-4" aria-hidden="true" />
                              )}
                            </span>
                            <div className="min-w-0">
                              <a
                                href={`#project/${lib.id}/knowledge`}
                                className="block truncate text-[13.5px] font-semibold text-[var(--dc-ink)] no-underline hover:text-[var(--dc-accent)]"
                              >
                                {title}
                              </a>
                              {group && (
                                <div className="truncate font-mono text-[11.5px] text-[var(--dc-muted)]" title={lib.remote}>
                                  {group}
                                </div>
                              )}
                              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                {isNonRepo ? (
                                  <Badge tone="neutral">不绑定代码仓 · 人工维护</Badge>
                                ) : (
                                  <Badge tone="neutral">
                                    上限 {effKb} KB{lib.byte_limit ? "（自定义）" : ""}
                                  </Badge>
                                )}
                                {lib.default_access === "none" && <Badge tone="warning">仅指定成员可见</Badge>}
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="px-5 py-3.5 align-top">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {approvers.length ? (
                              approvers.map((u) => (
                                <span
                                  key={u.id}
                                  className={`inline-flex items-center gap-1.5 rounded-[6px] border px-2 py-0.5 font-mono text-[11.5px] ${
                                    u.enabled
                                      ? "border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] text-[var(--dc-ink-secondary)]"
                                      : "border-[var(--dc-line-subtle)] bg-[var(--dc-wash)]/70 text-[var(--dc-faint)] line-through"
                                  }`}
                                >
                                  <span
                                    className={`h-1.5 w-1.5 rounded-full ${
                                      u.enabled ? "bg-emerald-500" : "bg-[var(--dc-faint)]"
                                    }`}
                                  />
                                  <span>{u.email}</span>
                                </span>
                              ))
                            ) : (
                              <span className="text-[12px] text-[var(--dc-faint)]">默认仅组织管理员可审批</span>
                            )}
                            {blockedCount > 0 && <Badge tone="neutral">禁用 {blockedCount}</Badge>}
                          </div>

                          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11.5px] tabular-nums text-[var(--dc-muted)]">
                            <span>
                              {lib.active_count ?? 0} 篇{isNonRepo ? "文档" : "常用"}
                              {!isNonRepo && (lib.archive_count ?? 0) > 0 ? ` · ${lib.archive_count} 归档` : ""}
                            </span>
                            {!isNonRepo && (lib.pending_events ?? 0) > 0 && (
                              <Badge tone="accent">
                                {lib.pending_sessions ?? 0} 场会话 · {lib.pending_events} 条待分析
                              </Badge>
                            )}
                            {lib.active_grant && (
                              <span className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--dc-warning-line)] bg-[var(--dc-warning-wash)] px-2 py-0.5 text-[11px] text-[var(--dc-warning)]">
                                <span>
                                  整理锁：{lib.active_grant.account_email}
                                </span>
                                <button
                                  type="button"
                                  disabled={revokingLibId === lib.id}
                                  onClick={() => void handleEmergencyRevokeGrant(lib)}
                                  className="inline-flex items-center gap-0.5 rounded bg-[var(--dc-surface)]/90 px-1.5 py-0.2 font-semibold text-[var(--dc-danger)] hover:bg-[var(--dc-surface)] cursor-pointer"
                                >
                                  <XCircle className="h-3 w-3" aria-hidden="true" />
                                  <span>收回</span>
                                </button>
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="px-5 py-3.5 text-right align-top">
                          <div className="inline-flex items-center justify-end gap-1">
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Shield className="h-3.5 w-3.5" aria-hidden="true" />}
                              className="text-[var(--dc-ink-secondary)] hover:text-[var(--dc-accent)]"
                              onClick={() => setEditingAccessLib(lib)}
                            >
                              权限
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Settings2 className="h-3.5 w-3.5" aria-hidden="true" />}
                              className="text-[var(--dc-ink-secondary)] hover:text-[var(--dc-ink)]"
                              onClick={() => openLibSettings(lib)}
                            >
                              设置
                            </Button>
                            {lib.deletable && (
                              <Button
                                size="sm"
                                variant="ghost"
                                aria-label={`删除 ${title}`}
                                icon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                                className="text-[var(--dc-muted)] hover:bg-[var(--dc-danger-wash)] hover:text-[var(--dc-danger)]"
                                onClick={() => setDeletingLib(lib)}
                              />
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="px-5 py-10 text-center text-[13px] text-[var(--dc-muted)]">
              暂无知识库，点击右上角「新建知识库」创建。
            </p>
          )}
        </div>
      )}

      {/* 分区 2：成员与管理员 */}
      {tab === "members" && (
        <div className="space-y-3">
          <div className="overflow-hidden rounded-[13px] border border-[var(--dc-line)] bg-[var(--dc-surface)]">
            <table className="dc-responsive-table w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)] text-[11.5px] text-[var(--dc-muted)]">
                  <th className="w-[38%] px-5 py-2.5 font-medium">成员邮箱</th>
                  <th className="px-5 py-2.5 font-medium">角色与状态</th>
                  <th className="w-[280px] px-5 py-2.5 text-right font-medium">管理操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--dc-line-subtle)]">
                {overview.accounts.map((member) => {
                  const isSelf = member.id === overview.me.id;
                  const isAdmin = member.org_role === "org_admin";
                  return (
                    <tr key={member.id} className="transition-colors hover:bg-[var(--dc-surface-subtle)]/70">
                      <td className="px-5 py-3 font-mono text-[12.5px] text-[var(--dc-ink)]">
                        <span>{member.email}</span>
                        {isSelf && (
                          <span className="ml-2 rounded bg-[var(--dc-wash)] px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-[var(--dc-muted)]">
                            我
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone={isAdmin ? "accent" : "neutral"}>
                            {isAdmin ? "组织管理员" : "普通成员"}
                          </Badge>
                          <Badge tone={member.enabled ? "success" : "neutral"} dot>
                            {member.enabled ? "已启用" : "已停用"}
                          </Badge>
                        </div>
                      </td>
                      <td className="px-5 py-3 text-right">
                        {isSelf ? (
                          enabledAdminCount >= 2 ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<UserMinus className="h-3.5 w-3.5" aria-hidden="true" />}
                              className="text-[var(--dc-muted)] hover:bg-[var(--dc-danger-wash)] hover:text-[var(--dc-danger)]"
                              onClick={() => setConfirmAction({ kind: "resign", user: member })}
                            >
                              退出管理员
                            </Button>
                          ) : (
                            <span className="text-[12px] text-[var(--dc-faint)]">
                              唯一管理员（需先提拔他人）
                            </span>
                          )
                        ) : isAdmin ? (
                          <span className="text-[12px] text-[var(--dc-faint)]">
                            同级管理员（不可互操作）
                          </span>
                        ) : (
                          <div className="inline-flex items-center justify-end gap-1">
                            {member.enabled && (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<Shield className="h-3.5 w-3.5" aria-hidden="true" />}
                                className="text-[var(--dc-accent)] hover:bg-[var(--dc-accent-wash)]"
                                onClick={() => setConfirmAction({ kind: "promote", user: member })}
                              >
                                设为管理员
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<KeyRound className="h-3.5 w-3.5" aria-hidden="true" />}
                              className="text-[var(--dc-ink-secondary)] hover:text-[var(--dc-ink)]"
                              onClick={() => setConfirmAction({ kind: "reset-pw", user: member })}
                            >
                              重置密码
                            </Button>
                            {member.enabled ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<UserX className="h-3.5 w-3.5" aria-hidden="true" />}
                                className="text-[var(--dc-ink-secondary)] hover:bg-[var(--dc-danger-wash)] hover:text-[var(--dc-danger)]"
                                onClick={() => setConfirmAction({ kind: "disable", user: member })}
                              >
                                停用
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="ghost"
                                loading={enablingUserId === member.id}
                                icon={<UserCheck className="h-3.5 w-3.5" aria-hidden="true" />}
                                className="text-[var(--dc-accent)] hover:bg-[var(--dc-accent-wash)]"
                                onClick={() => void handleEnableMember(member)}
                              >
                                启用
                              </Button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="px-1 text-[12px] text-[var(--dc-muted)]">
            可将成员设为管理员。有其他启用的管理员时，你可以退出管理员身份。调整其他管理员的权限请联系平台管理员。
          </p>
        </div>
      )}

      {/* 权限分配弹窗（复用 AccessModal） */}
      <AccessModal
        library={editingAccessLib}
        users={overview.accounts}
        onClose={() => setEditingAccessLib(null)}
        onSaveRoles={async (libraryId, roles: Record<string, AccessRole>) => {
          await apiFetch(`/org/libraries/${libraryId}/access`, "PUT", { roles }, "customer");
        }}
        onSaved={async () => {
          setEditingAccessLib(null);
          onNotify("已更新知识库权限", "success");
          await Promise.all([loadOverview(), onLibrariesChanged()]);
        }}
      />

      {/* 统一「新建知识库」弹窗 */}
      <Modal
        open={createLibOpen}
        title="新建知识库"
        busy={createLibBusy}
        maxWidthClass="max-w-[500px]"
        onClose={() => setCreateLibOpen(false)}
        footer={
          <>
            <Button variant="secondary" disabled={createLibBusy} onClick={() => setCreateLibOpen(false)}>
              取消
            </Button>
            <Button type="submit" form="create-lib-form" variant="primary" loading={createLibBusy}>
              创建知识库
            </Button>
          </>
        }
      >
        <form id="create-lib-form" onSubmit={handleCreateLibrary} className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setCreateLibMode("shared");
                setCreateLibError("");
              }}
              className={`flex flex-col items-start gap-1 rounded-[10px] border p-3 text-left transition-colors cursor-pointer ${
                createLibMode === "shared"
                  ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)]/70"
                  : "border-[var(--dc-line)] hover:bg-[var(--dc-surface-subtle)]"
              }`}
            >
              <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--dc-ink)]">
                <Globe className="h-3.5 w-3.5 text-[var(--dc-accent)]" aria-hidden="true" />
                <span>不绑定代码仓</span>
              </span>
              <span className="text-[11.5px] text-[var(--dc-muted)]">
                人工维护、无容量上限、不跑轨迹分析
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setCreateLibMode("project");
                setCreateLibError("");
              }}
              className={`flex flex-col items-start gap-1 rounded-[10px] border p-3 text-left transition-colors cursor-pointer ${
                createLibMode === "project"
                  ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)]/70"
                  : "border-[var(--dc-line)] hover:bg-[var(--dc-surface-subtle)]"
              }`}
            >
              <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--dc-ink)]">
                <GitBranch className="h-3.5 w-3.5 text-[var(--dc-accent)]" aria-hidden="true" />
                <span>绑定 Git 仓库</span>
              </span>
              <span className="text-[11.5px] text-[var(--dc-muted)]">
                自动关联轨迹采集与增量分析审批
              </span>
            </button>
          </div>

          {createLibMode === "shared" ? (
            <>
              <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
                知识库名称
                <input
                  type="text"
                  autoFocus
                  required
                  maxLength={60}
                  placeholder="例如：运维发布规范、临床合规手册"
                  value={libDisplayName}
                  onChange={(e) => setLibDisplayName(e.target.value)}
                  className="mt-1.5 h-9 w-full rounded-[8px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface)] px-3 text-[13px] font-normal"
                />
              </label>

              <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
                英文标识（用于 Codex MCP 定位）
                <div className="mt-1.5 flex items-center rounded-[8px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface)] px-3">
                  <span className="font-mono text-[13px] text-[var(--dc-muted)]">@</span>
                  <input
                    type="text"
                    required
                    maxLength={60}
                    placeholder="ops-guide"
                    value={libSlug.replace(/^@+/, "")}
                    onChange={(e) => setLibSlug(e.target.value.replace(/^@+/, "").toLowerCase())}
                    className="h-9 w-full bg-transparent pl-0.5 font-mono text-[13px] font-normal focus:outline-none"
                  />
                </div>
                <span className="mt-1 block text-[11.5px] font-normal text-[var(--dc-muted)]">
                  仅限小写字母、数字、连字符或下划线，创建后不可更改。
                </span>
              </label>

              <fieldset className="m-0 border-0 p-0">
                <legend className="mb-1.5 text-[13px] font-semibold text-[var(--dc-ink)]">
                  默认可见性
                </legend>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { value: "read", label: "全组织默认可读", desc: "组织内所有成员默认可读" },
                      { value: "none", label: "仅指定成员可见", desc: "需在权限中逐一授权" },
                    ] as const
                  ).map((opt) => (
                    <label
                      key={opt.value}
                      className={`flex cursor-pointer items-start gap-2 rounded-[8px] border p-2.5 ${
                        libDefaultAccess === opt.value
                          ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)]/60"
                          : "border-[var(--dc-line)]"
                      }`}
                    >
                      <input
                        type="radio"
                        name="create-default-access"
                        checked={libDefaultAccess === opt.value}
                        onChange={() => setLibDefaultAccess(opt.value)}
                        className="mt-0.5 accent-[var(--dc-accent)]"
                      />
                      <span>
                        <b className="block text-[12.5px] font-semibold text-[var(--dc-ink)]">{opt.label}</b>
                        <small className="block text-[11px] text-[var(--dc-muted)]">{opt.desc}</small>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          ) : (
            <>
              <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
                Git 仓库地址（Remote URL）
                <input
                  type="text"
                  required
                  placeholder="https://code.example.com/group/repo.git 或 git@code.example.com:group/repo.git"
                  value={libGitRemote}
                  onChange={(e) => setLibGitRemote(e.target.value)}
                  className="mt-1.5 h-9 w-full rounded-[8px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface)] px-3 font-mono text-[12.5px] font-normal"
                />
                <span className="mt-1 block text-[11.5px] font-normal text-[var(--dc-muted)]">
                  会自动规范化域名与路径，后续本机轨迹上报将无缝命中此知识库。
                </span>
              </label>

              <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
                自定义常用区容量上限（KB，可选）
                <input
                  type="number"
                  min={32}
                  max={256}
                  placeholder={`留空沿用组织默认（${defaultKb} KB）`}
                  value={libCustomKb}
                  onChange={(e) => setLibCustomKb(e.target.value)}
                  className="mt-1.5 h-9 w-full rounded-[8px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface)] px-3 text-[13px] font-normal"
                />
              </label>
            </>
          )}

          {createLibError && (
            <p role="alert" className="text-[12.5px] text-[var(--dc-danger)]">
              {createLibError}
            </p>
          )}
        </form>
      </Modal>

      {/* 单个知识库设置弹窗 */}
      <Modal
        open={settingsLib !== null}
        title="知识库设置"
        subtitle={settingsLib ? projectName(settingsLib.remote, settingsLib.display_name) : undefined}
        busy={settingsBusy}
        onClose={() => setSettingsLib(null)}
        footer={
          <>
            <Button variant="secondary" disabled={settingsBusy} onClick={() => setSettingsLib(null)}>
              取消
            </Button>
            <Button type="submit" form="lib-settings-form" variant="primary" loading={settingsBusy}>
              保存设置
            </Button>
          </>
        }
      >
        {settingsLib && (
          <form id="lib-settings-form" onSubmit={handleSaveLibSettings} className="space-y-4">
            {isNonRepoLibrary(settingsLib) ? (
              <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
                显示名称
                <input
                  type="text"
                  required
                  maxLength={60}
                  value={editDisplayName}
                  onChange={(e) => setEditDisplayName(e.target.value)}
                  className="mt-1.5 h-9 w-full rounded-[8px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface)] px-3 text-[13px] font-normal"
                />
              </label>
            ) : (
              <div className="space-y-2.5">
                <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[var(--dc-ink)]">
                  <input
                    type="checkbox"
                    checked={editUseOrgDefault}
                    onChange={(e) => setEditUseOrgDefault(e.target.checked)}
                    className="h-4 w-4 accent-[var(--dc-accent)]"
                  />
                  <span>沿用组织默认容量上限（当前 {defaultKb} KB）</span>
                </label>

                {!editUseOrgDefault && (
                  <div className="space-y-2 rounded-[9px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] p-3">
                    <div className="flex flex-wrap gap-1.5">
                      {CAPACITY_PRESETS_KB.map((kb) => (
                        <button
                          key={kb}
                          type="button"
                          onClick={() => setEditLimitKb(kb)}
                          className={`rounded-[7px] border px-2.5 py-1 font-mono text-[12px] cursor-pointer ${
                            editLimitKb === kb
                              ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] font-semibold text-[var(--dc-accent)]"
                              : "border-[var(--dc-line)] bg-[var(--dc-surface)] text-[var(--dc-muted)]"
                          }`}
                        >
                          {kb} KB
                        </button>
                      ))}
                    </div>
                    <label className="block text-[12px] text-[var(--dc-muted)]">
                      自定义数值（32 ～ 256 KB）
                      <input
                        type="number"
                        min={32}
                        max={256}
                        value={editLimitKb}
                        onChange={(e) => setEditLimitKb(Number(e.target.value))}
                        className="mt-1 h-8 w-full rounded-[7px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface)] px-2.5 font-mono text-[13px] text-[var(--dc-ink)]"
                      />
                    </label>
                  </div>
                )}
              </div>
            )}

            <fieldset className="m-0 border-0 p-0">
              <legend className="mb-1.5 text-[13px] font-semibold text-[var(--dc-ink)]">
                默认可见性
              </legend>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { value: "read", label: "全组织默认可读" },
                    { value: "none", label: "仅指定成员可见" },
                  ] as const
                ).map((opt) => (
                  <label
                    key={opt.value}
                    className={`flex cursor-pointer items-center gap-2 rounded-[8px] border px-3 py-2 text-[12.5px] ${
                      editDefaultAccess === opt.value
                        ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)]/60 font-semibold text-[var(--dc-ink)]"
                        : "border-[var(--dc-line)] text-[var(--dc-muted)]"
                    }`}
                  >
                    <input
                      type="radio"
                      name="edit-default-access"
                      checked={editDefaultAccess === opt.value}
                      onChange={() => setEditDefaultAccess(opt.value)}
                      className="accent-[var(--dc-accent)]"
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            {settingsError && (
              <p role="alert" className="text-[12.5px] text-[var(--dc-danger)]">
                {settingsError}
              </p>
            )}
          </form>
        )}
      </Modal>

      {/* 组织默认容量上限弹窗 */}
      <Modal
        open={orgCapOpen}
        title="本组织默认项目容量上限"
        subtitle="适用于所有未单独配置上限的绑定代码仓知识库"
        busy={orgCapBusy}
        onClose={() => setOrgCapOpen(false)}
        footer={
          <>
            <Button variant="secondary" disabled={orgCapBusy} onClick={() => setOrgCapOpen(false)}>
              取消
            </Button>
            <Button type="submit" form="org-cap-form" variant="primary" loading={orgCapBusy}>
              保存默认上限
            </Button>
          </>
        }
      >
        <form id="org-cap-form" onSubmit={handleSaveOrgCap} className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {CAPACITY_PRESETS_KB.map((kb) => (
              <button
                key={kb}
                type="button"
                onClick={() => setOrgCapKb(kb)}
                className={`rounded-[8px] border px-3 py-1.5 font-mono text-[12.5px] cursor-pointer ${
                  orgCapKb === kb
                    ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] font-semibold text-[var(--dc-accent)]"
                    : "border-[var(--dc-line)] bg-[var(--dc-surface)] text-[var(--dc-muted)]"
                }`}
              >
                {kb} KB
              </button>
            ))}
          </div>
          <label className="block text-[12.5px] font-medium text-[var(--dc-ink)]">
            自定义上限（KB，允许范围 32 ～ 256 KB）
            <input
              type="number"
              min={32}
              max={256}
              required
              value={orgCapKb}
              onChange={(e) => setOrgCapKb(Number(e.target.value))}
              className="mt-1.5 h-9 w-full rounded-[8px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface)] px-3 font-mono text-[13px]"
            />
          </label>
          <p className="text-[12px] text-[var(--dc-muted)]">
            容量上限仅用于控制绑定代码仓知识库「常用区」的精炼体积，不限制归档区与不绑定代码仓的知识库。
          </p>
          {orgCapError && (
            <p role="alert" className="text-[12.5px] text-[var(--dc-danger)]">
              {orgCapError}
            </p>
          )}
        </form>
      </Modal>

      {/* 删除自建知识库确认 */}
      <Modal
        open={deletingLib !== null}
        title="删除知识库"
        busy={deleteLibBusy}
        icon={
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] bg-[var(--dc-danger-wash)] text-[var(--dc-danger)]">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          </span>
        }
        onClose={() => setDeletingLib(null)}
        footer={
          <>
            <Button variant="secondary" disabled={deleteLibBusy} onClick={() => setDeletingLib(null)}>
              取消
            </Button>
            <Button variant="danger" loading={deleteLibBusy} onClick={() => void handleDeleteLibrary()}>
              确认永久删除
            </Button>
          </>
        }
      >
        <p className="text-[13.5px] leading-relaxed text-[var(--dc-ink-secondary)]">
          确定要永久删除知识库{" "}
          <strong className="font-semibold text-[var(--dc-ink)]">
            {deletingLib ? projectName(deletingLib.remote, deletingLib.display_name) : ""}
          </strong>
          （<span className="font-mono text-[12.5px]">{deletingLib?.remote}</span>）吗？该库下的全部文档、历史版本与权限记录将被清空且无法恢复。
        </p>
      </Modal>

      {/* 添加组织成员弹窗 */}
      <Modal
        open={addMemberOpen}
        title="添加组织成员"
        subtitle={overview.org.name}
        busy={addMemberBusy}
        onClose={() => setAddMemberOpen(false)}
        footer={
          <>
            <Button variant="secondary" disabled={addMemberBusy} onClick={() => setAddMemberOpen(false)}>
              取消
            </Button>
            <Button type="submit" form="add-member-form" variant="primary" loading={addMemberBusy}>
              创建成员
            </Button>
          </>
        }
      >
        <form id="add-member-form" onSubmit={handleAddMember} className="space-y-3.5">
          <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
            成员邮箱
            <input
              type="email"
              required
              autoFocus
              placeholder="developer@company.com"
              value={newMemberEmail}
              onChange={(e) => setNewMemberEmail(e.target.value)}
              className="mt-1.5 h-9 w-full rounded-[8px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface)] px-3 text-[13px] font-normal"
            />
          </label>
          <label className="block text-[13px] font-semibold text-[var(--dc-ink)]">
            初始密码（留空自动生成）
            <input
              type="password"
              minLength={8}
              maxLength={512}
              autoComplete="new-password"
              placeholder="至少 8 位，留空自动生成随机密码"
              value={newMemberPass}
              onChange={(e) => setNewMemberPass(e.target.value)}
              className="mt-1.5 h-9 w-full rounded-[8px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface)] px-3 text-[13px] font-normal"
            />
          </label>
          {addMemberError && (
            <p role="alert" className="text-[12.5px] text-[var(--dc-danger)]">
              {addMemberError}
            </p>
          )}
        </form>
      </Modal>

      {/* 一次性密码展示弹窗 */}
      <Modal
        open={secretModal !== null}
        title={secretModal?.title || "临时密码"}
        subtitle={secretModal?.email}
        onClose={() => setSecretModal(null)}
        footer={
          <>
            <Button
              variant="secondary"
              icon={secretCopied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
              onClick={async () => {
                if (!secretModal) return;
                try {
                  await navigator.clipboard.writeText(secretModal.password);
                  setSecretCopied(true);
                } catch {
                  onNotify("请手动复制输入框中的密码", "info");
                }
              }}
            >
              {secretCopied ? "已复制" : "复制密码"}
            </Button>
            <Button variant="primary" onClick={() => setSecretModal(null)}>
              完成
            </Button>
          </>
        }
      >
        <div className="space-y-2.5">
          <p className="text-[13px] text-[var(--dc-muted)]">
            请将以下一次性密码交给对应成员，关闭弹窗后将无法再次查看：
          </p>
          <input
            type="text"
            readOnly
            value={secretModal?.password || ""}
            onFocus={(e) => e.currentTarget.select()}
            className="h-10 w-full rounded-[9px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface-subtle)] px-3 font-mono text-[13.5px] font-semibold text-[var(--dc-ink)]"
          />
        </div>
      </Modal>

      {/* 成员操作二次确认弹窗 */}
      <Modal
        open={confirmAction !== null}
        title={
          confirmAction?.kind === "promote"
            ? "提拔为组织管理员"
            : confirmAction?.kind === "resign"
              ? "退出组织管理员身份"
              : confirmAction?.kind === "reset-pw"
                ? "重置成员密码"
                : "停用成员账号"
        }
        busy={actionBusy}
        onClose={() => setConfirmAction(null)}
        footer={
          <>
            <Button variant="secondary" disabled={actionBusy} onClick={() => setConfirmAction(null)}>
              取消
            </Button>
            <Button
              variant={
                confirmAction?.kind === "promote" || confirmAction?.kind === "reset-pw"
                  ? "primary"
                  : "danger"
              }
              loading={actionBusy}
              onClick={() => void handleConfirmMemberAction()}
            >
              {confirmAction?.kind === "promote"
                ? "确认提拔"
                : confirmAction?.kind === "resign"
                  ? "确认退出"
                  : confirmAction?.kind === "reset-pw"
                    ? "确认重置"
                    : "确认停用"}
            </Button>
          </>
        }
      >
        {confirmAction && (
          <p className="text-[13.5px] leading-relaxed text-[var(--dc-ink-secondary)]">
            {confirmAction.kind === "promote" && (
              <>
                确定要将 <strong className="font-mono text-[var(--dc-ink)]">{confirmAction.user.email}</strong>{" "}
                设为组织管理员吗？提拔后对方将与你享有同等的组织内管理权限，且彼此不可撤销对方身份。
              </>
            )}
            {confirmAction.kind === "resign" && (
              <>
                确定要退出自己的组织管理员身份吗？退出后你将恢复为普通成员，无法再访问「组织管理」页面。
              </>
            )}
            {confirmAction.kind === "reset-pw" && (
              <>
                确定要重置 <strong className="font-mono text-[var(--dc-ink)]">{confirmAction.user.email}</strong>{" "}
                的登录密码吗？其现有的浏览器和 Gateway 登录会话将立即失效。
              </>
            )}
            {confirmAction.kind === "disable" && (
              <>
                确定要停用 <strong className="font-mono text-[var(--dc-ink)]">{confirmAction.user.email}</strong>{" "}
                吗？停用后该账号的登录会话与生效中的临时写入授权将立即失效。
              </>
            )}
          </p>
        )}
      </Modal>
    </div>
  );
}
