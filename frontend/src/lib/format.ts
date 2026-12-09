import type { AccessRole, KnowledgeCategory, RunStatus, SuggestionAction } from "./types";

export function isNonRepoLibrary(item: { remote: string; kind?: string } | null | undefined): boolean {
  if (!item) return false;
  return item.kind === "shared" || item.remote.startsWith("@");
}

export function projectName(remote: string, displayName?: string | null): string {
  const cleaned = (displayName || "").trim();
  if (cleaned) return cleaned;
  return remote === "@environment" ? "开发环境" : remote;
}

export function splitProjectName(
  remote: string,
  displayName?: string | null,
): { title: string; group: string } {
  const cleaned = (displayName || "").trim();
  if (remote.startsWith("@")) {
    return {
      title: cleaned || (remote === "@environment" ? "开发环境" : remote),
      group: remote,
    };
  }
  const display = projectName(remote, displayName);
  const parts = display.split("/");
  const title = parts.pop() || display;
  return { title, group: parts.join("/") };
}

export const ACCESS_LABELS: Record<AccessRole, string> = {
  none: "无访问",
  read: "只读知识",
  approve: "准入审批",
};

export const ACCESS_DESCRIPTIONS: Record<AccessRole, string> = {
  none: "无法打开或检索这个知识库。",
  read: "可浏览已发布知识并通过本机 MCP 检索。",
  approve: "另可发起分析审批、管理锁定/归档，并开启限时 Agent 整理授权。",
};

export const KNOWLEDGE_CATEGORIES: KnowledgeCategory[] = [
  "domain",
  "decisions",
  "external",
  "runtime",
];

export const CATEGORY_LABELS: Record<KnowledgeCategory, string> = {
  domain: "业务与产品口径",
  decisions: "架构与取舍",
  external: "外部依赖与契约",
  runtime: "环境与发布运维",
};

export const CATEGORY_HINTS: Record<KnowledgeCategory, string> = {
  domain: "隐性业务规则、客户特殊约定、合规与产品验收红线",
  decisions: "历史架构决策（ADR）、反直觉代码原因与禁用方案",
  external: "上下游隐性契约、三方限流怪癖与跨仓兼容红线",
  runtime: "部署拓扑、主机域名、发版权限路径与线上运维红线",
};

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  queued: "等待分析",
  running: "分析中",
  ready: "待审批",
  applying: "入库中",
  published: "已发布",
  apply_failed: "入库失败",
  approved: "已完结",
  cancelled: "已取消",
  failed: "分析失败",
  incomplete: "未完成",
  superseded: "已被替代",
};

export const CHANGE_ACTION_LABELS: Record<SuggestionAction, string> = {
  create: "新增",
  update: "变更",
  deprecate: "废弃",
};

export interface ParsedFrontmatter {
  name: string;
  description: string;
  body: string;
  title: string;
  hasFrontmatter: boolean;
}

export function parseFrontmatterClient(raw: string, fallbackPath = ""): ParsedFrontmatter {
  const normalized = (raw || "").replace(/\r\n/g, "\n");
  const fallbackStem = (fallbackPath.split("/").pop() || fallbackPath).replace(/\.md$/i, "");
  if (!normalized.startsWith("---\n")) {
    const h1 = normalized.match(/^#\s+(.+)$/m)?.[1]?.trim() || fallbackStem;
    return { name: fallbackStem, description: "", body: normalized, title: h1, hasFrontmatter: false };
  }
  const lines = normalized.split("\n");
  let endIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === "---") {
      endIdx = i;
      break;
    }
  }
  if (endIdx < 0) {
    const h1 = normalized.match(/^#\s+(.+)$/m)?.[1]?.trim() || fallbackStem;
    return { name: fallbackStem, description: "", body: normalized, title: h1, hasFrontmatter: false };
  }

  const fields: Record<string, string> = {};
  let i = 1;
  while (i < endIdx) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      i += 1;
      continue;
    }
    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) {
      i += 1;
      continue;
    }
    const key = line.slice(0, colonIdx).trim();
    const rest = line.slice(colonIdx + 1).trim();
    if (rest === "|" || rest === ">" || rest === "|-" || rest === ">-") {
      const style = rest[0];
      const block: string[] = [];
      i += 1;
      let indent = -1;
      while (i < endIdx) {
        const sub = lines[i];
        if (!sub.trim()) {
          block.push("");
          i += 1;
          continue;
        }
        const lead = sub.length - sub.trimStart().length;
        if (lead === 0) break;
        if (indent < 0) indent = lead;
        block.push(sub.slice(Math.min(indent, lead)));
        i += 1;
      }
      fields[key] =
        style === ">"
          ? block
              .map((s) => s.trim())
              .filter(Boolean)
              .join(" ")
          : block.join("\n").trim();
    } else {
      let val = rest;
      if (
        (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
        (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
      ) {
        val = val.slice(1, -1);
      }
      fields[key] = val;
      i += 1;
    }
  }

  const body = lines.slice(endIdx + 1).join("\n").replace(/^\n+/, "");
  const h1 = body.match(/^#\s+(.+)$/m)?.[1]?.trim() || fields.name || fallbackStem;
  return {
    name: fields.name || fallbackStem,
    description: fields.description || "",
    body,
    title: h1,
    hasFrontmatter: true,
  };
}

const dateTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const dateTimeSecFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function formatDateTime(input: string | number | Date | null | undefined, withSeconds = false): string {
  if (input === null || input === undefined) return "";
  const date = typeof input === "number" ? new Date(input * 1000) : new Date(input);
  if (Number.isNaN(date.getTime())) return "";
  return (withSeconds ? dateTimeSecFormatter : dateTimeFormatter).format(date);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const unit = Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${Number((bytes / 1024 ** unit).toFixed(1))} ${["B", "KB", "MB", "GB"][unit]}`;
}

export function formatCountdown(expiresAt: string, nowMs: number): string {
  const remainingSec = Math.max(0, Math.floor((new Date(expiresAt).getTime() - nowMs) / 1000));
  const hours = Math.floor(remainingSec / 3600);
  const minutes = Math.floor((remainingSec % 3600) / 60);
  const seconds = remainingSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${pad(minutes)}:${pad(seconds)}`;
}

export function formatElapsed(startedAtMs: number, nowMs: number): string {
  const sec = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return min > 0 ? `${min} 分 ${rem} 秒` : `${rem} 秒`;
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}
