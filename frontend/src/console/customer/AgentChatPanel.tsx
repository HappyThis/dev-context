import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Loader2, Send, Sparkles } from "lucide-react";
import { Button } from "@/components/Button";
import { MarkdownView } from "@/components/MarkdownView";
import { RUN_STATUS_LABELS } from "@/lib/format";
import type { ChatTurn } from "@/lib/types";

interface AgentChatPanelProps {
  projectId: string;
  activeFile: string;
  activeTitle?: string;
  turns: ChatTurn[];
  busy: boolean;
  onSend: (message: string) => Promise<void>;
}

const QUICK_PROMPTS = [
  "总结这篇文档的关键约束和适用条件",
  "结合近期轨迹，核查这份文档是否需要补充或修订",
];

export function AgentChatPanel({
  projectId,
  activeFile,
  activeTitle,
  turns,
  busy,
  onSend,
}: AgentChatPanelProps) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [optimisticText, setOptimisticText] = useState<string | null>(null);
  const historyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const box = historyRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [turns.length, optimisticText, busy]);

  useEffect(() => {
    if (!busy && !sending) setOptimisticText(null);
  }, [busy, sending, turns.length]);

  async function submitMessage() {
    const text = draft.trim();
    if (!text || sending || busy) return;
    setSending(true);
    setOptimisticText(text);
    setDraft("");
    try {
      await onSend(text);
    } catch {
      setDraft(text);
      setOptimisticText(null);
    } finally {
      setSending(false);
    }
  }

  const isWorking = sending || busy;

  return (
    <section className="flex h-full min-h-[540px] flex-col overflow-hidden rounded-[13px] border border-[var(--dc-line)] bg-[var(--dc-surface)]">
      <header className="flex items-center justify-between border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)]/70 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-[7px] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <h2 className="text-[13px] font-semibold text-[var(--dc-ink)]">AI 知识助手</h2>
        </div>
        {isWorking && (
          <span id="chat-status" role="status" className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--dc-accent)]">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            思考中
          </span>
        )}
      </header>

      <div ref={historyRef} className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 py-4 lg:max-h-[500px]">
        {turns.length === 0 && !optimisticText ? (
          <div className="flex h-full flex-col items-center justify-center py-8 text-center">
            <div className="mb-3 inline-flex h-11 w-11 items-center justify-center rounded-[13px] border border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] text-[var(--dc-accent)]">
              <Sparkles className="h-4.5 w-4.5" aria-hidden="true" />
            </div>
            <p className="text-[13.5px] font-semibold text-[var(--dc-ink)]">针对当前文档提问或修订</p>
            <div className="mt-4 flex w-full flex-col gap-2">
              {QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => setDraft(prompt)}
                  className="rounded-[10px] border border-[var(--dc-line)] bg-[var(--dc-surface-subtle)] px-3 py-2.5 text-left text-[12px] text-[var(--dc-ink-secondary)] transition-all hover:border-[var(--dc-accent-line)] hover:bg-[var(--dc-accent-wash)]/55 hover:text-[var(--dc-accent)] cursor-pointer"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {turns.map((turn) => (
              <div key={turn.id} className="space-y-2.5 border-b border-[var(--dc-line-subtle)] pb-3.5 last:border-b-0 last:pb-0">
                <div className="rounded-[10px] bg-[var(--dc-wash)]/85 px-3 py-2.5">
                  <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-[var(--dc-muted)]">
                    <span className="font-semibold text-[var(--dc-ink)]">你</span>
                    <span className="truncate font-mono">{turn.request.path}</span>
                  </div>
                  <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--dc-ink)]">
                    {turn.request.message}
                  </p>
                </div>

                <div className="px-1">
                  <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--dc-accent)]">
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                    <span>Agent</span>
                  </div>
                  {turn.reply?.message ? (
                    <MarkdownView text={turn.reply.message} className="text-[13px] leading-[1.7]" />
                  ) : (
                    <p className="inline-flex items-center gap-1.5 text-[12.5px] text-[var(--dc-muted)]">
                      {["running", "queued"].includes(turn.status) && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--dc-accent)]" aria-hidden="true" />
                      )}
                      {RUN_STATUS_LABELS[turn.status]}
                    </p>
                  )}
                  {turn.has_report && (
                    <a
                      href={`#project/${projectId}/report/${turn.id}`}
                      className="mt-2 inline-flex items-center gap-1 rounded-[7px] border border-[var(--dc-accent-line)] bg-[var(--dc-accent-wash)] px-2.5 py-1 text-[12px] font-medium text-[var(--dc-accent)] no-underline transition-colors hover:bg-[var(--dc-accent)] hover:text-white"
                    >
                      <span>查看审批报告</span>
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            ))}

            {optimisticText && !turns.some((t) => ["running", "queued"].includes(t.status)) && (
              <div className="dc-animate-in space-y-2">
                <div className="rounded-[10px] bg-[var(--dc-wash)]/85 px-3 py-2.5">
                  <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-[var(--dc-muted)]">
                    <span className="font-semibold text-[var(--dc-ink)]">你</span>
                    <span className="truncate font-mono">{activeFile}</span>
                  </div>
                  <p className="whitespace-pre-wrap text-[13px] text-[var(--dc-ink)]">{optimisticText}</p>
                </div>
                <p className="inline-flex items-center gap-1.5 px-1 text-[12.5px] text-[var(--dc-muted)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--dc-accent)]" aria-hidden="true" />
                  Agent 正在处理消息…
                </p>
              </div>
            )}
          </>
        )}
      </div>

      <div className="border-t border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)] p-3">
        <div className="rounded-[11px] border border-[var(--dc-line)] bg-[var(--dc-surface)] p-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all focus-within:border-[var(--dc-accent)] focus-within:shadow-[0_0_0_3px_var(--dc-accent-wash)]">
          <label htmlFor="message" className="mb-1.5 flex items-center justify-between gap-3 text-[11px] text-[var(--dc-faint)]">
            <span className="min-w-0 flex-1 truncate font-medium text-[var(--dc-muted)]" title={activeFile}>
              {activeTitle || activeFile}
            </span>
            <span className="hidden shrink-0 rounded bg-[var(--dc-wash)] px-1.5 py-0.5 font-mono text-[10px] sm:inline">
              Ctrl+Enter
            </span>
          </label>
          <textarea
            id="message"
            rows={2}
            disabled={isWorking}
            placeholder="询问知识、分析轨迹或提出修改…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                void submitMessage();
              }
            }}
            className="w-full resize-none border-0 bg-transparent p-0 text-[13.5px] leading-relaxed text-[var(--dc-ink)] outline-none placeholder:text-[var(--dc-faint)] disabled:opacity-60"
          />
          <div className="mt-1.5 flex items-center justify-end">
            <Button
              size="sm"
              variant="primary"
              loading={isWorking}
              disabled={!draft.trim()}
              icon={<Send className="h-3 w-3" aria-hidden="true" />}
              onClick={() => void submitMessage()}
            >
              发送
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
