import { useMemo } from "react";
import { diffLines } from "diff";

interface DiffViewProps {
  before: string;
  after: string;
}

interface DiffRow {
  type: "context" | "added" | "removed";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export function DiffView({ before, after }: DiffViewProps) {
  const { rows, addedCount, removedCount } = useMemo(() => {
    const parts = diffLines(before, after);
    const list: DiffRow[] = [];
    let oldNo = 1;
    let newNo = 1;
    let added = 0;
    let removed = 0;

    for (const part of parts) {
      if (part.value === "") continue;
      const lines = part.value.replace(/\n$/, "").split("\n");
      for (const line of lines) {
        if (part.added) {
          added++;
          list.push({ type: "added", oldLine: null, newLine: newNo++, text: line });
        } else if (part.removed) {
          removed++;
          list.push({ type: "removed", oldLine: oldNo++, newLine: null, text: line });
        } else {
          list.push({ type: "context", oldLine: oldNo++, newLine: newNo++, text: line });
        }
      }
    }
    return { rows: list, addedCount: added, removedCount: removed };
  }, [before, after]);

  return (
    <div className="overflow-hidden rounded-[11px] border border-[var(--dc-line)] bg-[var(--dc-surface)]">
      <div className="flex items-center justify-between border-b border-[var(--dc-line-subtle)] bg-[var(--dc-surface-subtle)] px-3.5 py-2 text-[12px] text-[var(--dc-muted)]">
        <span className="font-medium">行级差异对比</span>
        <div className="flex items-center gap-2 font-mono text-[11.5px] tabular-nums">
          <span className="rounded bg-[var(--dc-ok-wash)] px-1.5 py-0.5 font-semibold text-[var(--dc-ok)]">
            +{addedCount}
          </span>
          <span className="rounded bg-[var(--dc-danger-wash)] px-1.5 py-0.5 font-semibold text-[var(--dc-danger)]">
            -{removedCount}
          </span>
        </div>
      </div>
      <div className="py-1 font-mono text-[12.5px] leading-[1.7] md:max-h-[380px] md:overflow-auto">
        {rows.map((row, idx) => {
          const rowStyle =
            row.type === "added"
              ? "bg-[#ecfdf3] border-l-2 border-l-[#16a34a]"
              : row.type === "removed"
                ? "bg-[#fff1f3] border-l-2 border-l-[#e11d48]"
                : "border-l-2 border-l-transparent";
          const sign = row.type === "added" ? "+" : row.type === "removed" ? "-" : " ";
          const signColor =
            row.type === "added"
              ? "text-[#15803d]"
              : row.type === "removed"
                ? "text-[#be123c]"
                : "text-[var(--dc-faint)]";
          return (
            <div
              key={idx}
              className={`grid grid-cols-[30px_18px_minmax(0,1fr)] px-2 sm:grid-cols-[38px_38px_20px_minmax(0,1fr)] ${rowStyle}`}
            >
              <span className="hidden select-none pr-2 text-right text-[11px] text-[var(--dc-faint)] tabular-nums sm:inline">
                {row.oldLine ?? ""}
              </span>
              <span className="select-none pr-2 text-right text-[11px] text-[var(--dc-faint)] tabular-nums">
                {row.newLine ?? row.oldLine ?? ""}
              </span>
              <span className={`select-none text-center font-semibold ${signColor}`}>{sign}</span>
              <span className="whitespace-pre-wrap break-words text-[var(--dc-ink)]">{row.text || " "}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
