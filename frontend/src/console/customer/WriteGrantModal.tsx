import { useEffect, useState } from "react";
import { KeyRound, ShieldAlert, UserCheck } from "lucide-react";
import { Button } from "@/components/Button";
import { Modal } from "@/components/Modal";
import { apiFetch } from "@/lib/api";
import type { WriteGrant, WriteGrantMember } from "@/lib/types";

interface WriteGrantModalProps {
  open: boolean;
  projectId: string;
  projectTitle: string;
  currentAccountId: string;
  onClose: () => void;
  onGranted: (grant: WriteGrant | null) => Promise<void>;
}

const DURATIONS = [
  { minutes: 15, label: "15 分钟" },
  { minutes: 30, label: "30 分钟" },
  { minutes: 60, label: "1 小时" },
  { minutes: 120, label: "2 小时" },
];

export function WriteGrantModal({
  open,
  projectId,
  projectTitle,
  currentAccountId,
  onClose,
  onGranted,
}: WriteGrantModalProps) {
  const [members, setMembers] = useState<WriteGrantMember[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedAccountId, setSelectedAccountId] = useState(currentAccountId);
  const [duration, setDuration] = useState(30);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    setSelectedAccountId(currentAccountId);
    setDuration(30);
    setNote("");
    (async () => {
      try {
        const res = await apiFetch<{ active_grant: WriteGrant | null; members: WriteGrantMember[] }>(
          `/projects/${projectId}/write-grant`,
          "GET",
          undefined,
          "customer",
        );
        if (!cancelled) {
          setMembers(res.members);
          if (res.members.length && !res.members.some((m) => m.id === currentAccountId)) {
            setSelectedAccountId(res.members[0].id);
          }
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "加载授权成员失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, projectId, currentAccountId]);

  async function handleSubmit() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch<{ active_grant: WriteGrant | null }>(
        `/projects/${projectId}/write-grant`,
        "POST",
        {
          account_id: selectedAccountId || currentAccountId,
          duration_minutes: duration,
          note: note.trim(),
        },
        "customer",
      );
      await onGranted(res.active_grant);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "开启临时授权失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title="开启限时 Agent 整理授权"
      subtitle={projectTitle}
      icon={
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]">
          <KeyRound className="h-4 w-4" aria-hidden="true" />
        </span>
      }
      maxWidthClass="max-w-[460px]"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={loading} onClick={() => void handleSubmit()}>
            开启临时授权
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex items-start gap-2.5 rounded-[10px] border border-[var(--dc-warning-line)] bg-[var(--dc-warning-wash)]/75 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--dc-warning)]">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p className="m-0">
            授权有效期内，知识库将进入「临时写入锁定」（暂停分析与审批），被授权人的本机 Agent 可通过 MCP 直接写入、整理或归档（仍受 Frontmatter 规范与防密钥强校验）。到期或撤销后自动解锁。
          </p>
        </div>

        <div>
          <label className="block text-[12.5px] font-semibold text-[var(--dc-ink)]">
            <span className="inline-flex items-center gap-1.5">
              <UserCheck className="h-3.5 w-3.5 text-[var(--dc-muted)]" aria-hidden="true" />
              授权给成员
            </span>
            {loading ? (
              <div className="mt-1.5 h-9 animate-pulse rounded-[8px] bg-[var(--dc-wash)]" />
            ) : (
              <select
                value={selectedAccountId}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                className="mt-1.5 h-9 w-full rounded-[8px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface)] px-3 font-mono text-[12.5px] text-[var(--dc-ink)] focus:border-[var(--dc-accent)]"
              >
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.email}
                    {m.id === currentAccountId ? "（当前账号）" : ""}
                  </option>
                ))}
              </select>
            )}
          </label>
        </div>

        <div>
          <div className="mb-1.5 text-[12.5px] font-semibold text-[var(--dc-ink)]">授权时长</div>
          <div className="grid grid-cols-4 gap-1.5 rounded-[10px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] p-1">
            {DURATIONS.map((item) => {
              const active = duration === item.minutes;
              return (
                <button
                  key={item.minutes}
                  type="button"
                  onClick={() => setDuration(item.minutes)}
                  className={`rounded-[7px] py-1.5 text-[12.5px] font-medium transition-all cursor-pointer ${
                    active
                      ? "bg-[var(--dc-surface)] font-semibold text-[var(--dc-accent)] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
                      : "text-[var(--dc-muted)] hover:text-[var(--dc-ink)]"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        <label className="block text-[12.5px] font-semibold text-[var(--dc-ink)]">
          整理说明（可选）
          <input
            type="text"
            maxLength={200}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="例如：合并部署域名文档、清理旧环境配置"
            className="mt-1.5 h-9 w-full rounded-[8px] border border-[var(--dc-line-strong)] bg-[var(--dc-surface)] px-3 text-[13px] font-normal text-[var(--dc-ink)] placeholder:text-[var(--dc-faint)] focus:border-[var(--dc-accent)]"
          />
        </label>

        {error && (
          <p role="alert" className="text-[12.5px] text-[var(--dc-danger)]">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
