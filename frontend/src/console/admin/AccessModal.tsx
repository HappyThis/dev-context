import { useMemo, useState } from "react";
import { BookOpen, Search } from "lucide-react";
import { Button } from "@/components/Button";
import { Modal } from "@/components/Modal";
import { apiFetch } from "@/lib/api";
import { ACCESS_DESCRIPTIONS, ACCESS_LABELS, projectName } from "@/lib/format";
import type { AccessRole, AdminLibrary, OrgAccount } from "@/lib/types";

interface AccessModalProps {
  orgId?: string;
  library: AdminLibrary | null;
  users: OrgAccount[];
  onClose: () => void;
  onSaved: () => Promise<void>;
  onSaveRoles?: (libraryId: string, roles: Record<string, AccessRole>) => Promise<void>;
}

const ROLE_ORDER: AccessRole[] = ["none", "read", "approve"];
const PAGE_SIZE = 8;

export function AccessModal({ orgId, library, users, onClose, onSaved, onSaveRoles }: AccessModalProps) {
  const [step, setStep] = useState<"pick" | "role">("pick");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [role, setRole] = useState<AccessRole | "">("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users.filter((u) => u.email.toLowerCase().includes(q));
  }, [users, query]);

  if (!library) return null;

  const defaultRole: AccessRole = library.default_access || "read";
  const roleOf = (id: string): AccessRole => library.roles[id] || defaultRole;
  const isEditableMember = (u: OrgAccount) => u.enabled && u.org_role !== "org_admin";
  const start = page * PAGE_SIZE;
  const pageItems = matches.slice(start, start + PAGE_SIZE);
  const pageEnabledIds = pageItems.filter(isEditableMember).map((u) => u.id);
  const allPageEnabledSelected =
    pageEnabledIds.length > 0 && pageEnabledIds.every((id) => selectedIds.has(id));
  const selectedUsers = users.filter((u) => selectedIds.has(u.id));
  const commonCurrentRole = useMemo<AccessRole | "">(() => {
    if (selectedIds.size === 0) return "";
    const distinct = new Set([...selectedIds].map((id) => roleOf(id)));
    return distinct.size === 1 ? [...distinct][0] : "";
  }, [selectedIds, library]);
  const hasRealChange =
    role !== "" && [...selectedIds].some((id) => roleOf(id) !== role);

  function toggleMember(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function togglePageAll() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allPageEnabledSelected) {
        for (const id of pageEnabledIds) next.delete(id);
      } else {
        for (const id of pageEnabledIds) next.add(id);
      }
      return next;
    });
  }

  async function handleSave() {
    if (!library || !role || !hasRealChange || saving) return;
    const roles: Record<string, AccessRole> = {};
    for (const id of selectedIds) {
      if (roleOf(id) !== role) roles[id] = role;
    }
    setSaving(true);
    setError("");
    try {
      if (onSaveRoles) {
        await onSaveRoles(library.id, roles);
      } else {
        await apiFetch(`/orgs/${orgId}/projects/${library.id}/access`, "PUT", { roles }, "admin");
      }
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存权限失败");
      setSaving(false);
    }
  }

  return (
    <Modal
      open={Boolean(library)}
      title={step === "pick" ? "选择成员" : "设置成员权限"}
      subtitle={`${projectName(library.remote, library.display_name)} · 默认策略：${
        defaultRole === "none" ? "仅指定成员可见" : "全组织默认可读"
      }`}
      icon={
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]">
          <BookOpen className="h-4 w-4" aria-hidden="true" />
        </span>
      }
      maxWidthClass="max-w-[500px]"
      busy={saving}
      onClose={onClose}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-[12.5px] text-[var(--dc-muted)] tabular-nums" role="status">
            已选 {selectedIds.size} 人
          </span>
          <div className="flex items-center gap-2">
            {step === "pick" ? (
              <>
                <Button variant="secondary" onClick={onClose} disabled={saving}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  disabled={selectedIds.size === 0}
                  onClick={() => {
                    setStep("role");
                    setRole(commonCurrentRole);
                    setError("");
                  }}
                >
                  下一步：设置权限
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="secondary"
                  disabled={saving}
                  onClick={() => {
                    setStep("pick");
                    setError("");
                  }}
                >
                  返回选人
                </Button>
                <Button
                  variant="primary"
                  loading={saving}
                  disabled={!hasRealChange}
                  onClick={handleSave}
                >
                  保存权限
                </Button>
              </>
            )}
          </div>
        </div>
      }
    >
      {step === "pick" ? (
        <div>
          <label className="block text-[12.5px] font-semibold text-[var(--dc-ink)]">
            搜索成员
            <div className="relative mt-1.5">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--dc-faint)]"
                aria-hidden="true"
              />
              <input
                type="search"
                autoFocus
                autoComplete="off"
                placeholder="输入邮箱或部分邮箱"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(0);
                }}
                className="h-9 w-full rounded-[8px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface)] pl-8 pr-3 text-[13px] font-normal text-[var(--dc-ink)] placeholder:text-[var(--dc-faint)] focus:border-[var(--dc-accent)]"
              />
            </div>
          </label>

          <div className="mt-3.5 overflow-hidden rounded-[9px] border border-[var(--dc-line)]">
            <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 bg-[var(--dc-surface-subtle)] px-3 py-2 text-[11.5px] font-medium text-[var(--dc-muted)]">
              <input
                type="checkbox"
                aria-label="全选当前页启用成员"
                title="全选当前页启用成员"
                checked={allPageEnabledSelected}
                disabled={pageEnabledIds.length === 0}
                onChange={togglePageAll}
                className="h-4 w-4 cursor-pointer accent-[var(--dc-accent)] disabled:cursor-not-allowed"
              />
              <span>成员邮箱</span>
              <span>当前权限</span>
            </div>
            <div className="max-h-[290px] divide-y divide-[var(--dc-line)] overflow-y-auto">
              {pageItems.length ? (
                pageItems.map((user) => {
                  const isOrgAdmin = user.org_role === "org_admin";
                  const editable = isEditableMember(user);
                  const checked = selectedIds.has(user.id);
                  return (
                    <label
                      key={user.id}
                      title={
                        isOrgAdmin
                          ? "组织管理员默认拥有本组织全部知识库的准入审批权限"
                          : user.enabled
                            ? undefined
                            : "该账号已停用，启用后才可调整权限"
                      }
                      className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 px-3 py-2.5 transition-colors ${
                        editable ? "cursor-pointer hover:bg-[var(--dc-surface-subtle)]" : "cursor-not-allowed opacity-65"
                      } ${checked ? "bg-[var(--dc-accent-wash)]/70" : ""}`}
                    >
                      <input
                        type="checkbox"
                        aria-label={user.email}
                        checked={checked}
                        disabled={!editable}
                        onChange={() => toggleMember(user.id)}
                        className="h-4 w-4 accent-[var(--dc-accent)]"
                      />
                      <span className="truncate font-mono text-[12.5px] text-[var(--dc-ink)]" title={user.email}>
                        {user.email}
                      </span>
                      <span
                        className={`text-[12px] ${
                          isOrgAdmin ? "font-medium text-[var(--dc-accent)]" : "text-[var(--dc-muted)]"
                        }`}
                      >
                        {!user.enabled
                          ? "已停用"
                          : isOrgAdmin
                            ? "组织管理员（全权限）"
                            : ACCESS_LABELS[roleOf(user.id)]}
                      </span>
                    </label>
                  );
                })
              ) : (
                <p className="px-4 py-6 text-center text-[13px] text-[var(--dc-muted)]">
                  {users.length ? "没有匹配的成员" : "请先添加客户账号。"}
                </p>
              )}
            </div>
          </div>

          <div className="mt-2.5 flex items-center justify-between text-[12px] text-[var(--dc-muted)]">
            <span role="status" className="tabular-nums">
              {matches.length > PAGE_SIZE
                ? `${start + 1}–${Math.min(start + PAGE_SIZE, matches.length)} / ${matches.length} 人`
                : `共 ${matches.length} 人`}
            </span>
            {matches.length > PAGE_SIZE && (
              <div className="flex items-center gap-1.5">
                <Button size="sm" variant="secondary" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                  上一页
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={start + PAGE_SIZE >= matches.length}
                  onClick={() => setPage((p) => p + 1)}
                >
                  下一页
                </Button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div>
            <h3 className="text-[12.5px] font-semibold text-[var(--dc-ink)]">
              已选成员（{selectedUsers.length}）
            </h3>
            <ul className="selected-members mt-2 flex max-h-[88px] flex-wrap gap-1.5 overflow-y-auto p-0 list-none">
              {selectedUsers.map((user) => (
                <li
                  key={user.id}
                  className="max-w-full truncate rounded-[6px] bg-[var(--dc-wash)] px-2 py-1 font-mono text-[12px] text-[var(--dc-ink-secondary)]"
                >
                  {user.email}
                </li>
              ))}
            </ul>
          </div>

          <fieldset className="m-0 border-0 p-0">
            <legend className="mb-2 text-[12.5px] font-semibold text-[var(--dc-ink)]">设置权限</legend>
            <div className="space-y-1.5">
              {ROLE_ORDER.map((key) => {
                const checked = role === key;
                return (
                  <label
                    key={key}
                    className={`flex cursor-pointer items-start gap-2.5 rounded-[9px] border px-3 py-2.5 transition-colors ${
                      checked
                        ? "border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)]/75"
                        : "border-[var(--dc-line)] hover:bg-[var(--dc-surface-subtle)]"
                    }`}
                  >
                    <input
                      type="radio"
                      name="role"
                      value={key}
                      checked={checked}
                      onChange={() => setRole(key)}
                      className="mt-0.5 h-4 w-4 accent-[var(--dc-accent)]"
                    />
                    <span>
                      <b className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--dc-ink)]">
                        <span>{ACCESS_LABELS[key]}</span>
                        {commonCurrentRole === key && (
                          <span className="rounded bg-[var(--dc-wash)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--dc-muted)]">
                            当前
                          </span>
                        )}
                      </b>
                      <small className="mt-0.5 block text-[12px] text-[var(--dc-muted)]">
                        {ACCESS_DESCRIPTIONS[key]}
                      </small>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        </div>
      )}

      {error && (
        <p role="alert" className="mt-3 text-[13px] text-[var(--dc-danger)]">
          {error}
        </p>
      )}
    </Modal>
  );
}
