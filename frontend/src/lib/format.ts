import type { AccessRole, KnowledgeCategory, RunStatus, SuggestionAction } from "./types";

export function projectName(remote: string): string {
  return remote === "@environment" ? "开发环境" : remote;
}

export function splitProjectName(remote: string): { title: string; group: string } {
  const display = projectName(remote);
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
  approve: "另可发起立即分析、Yes/No 审批发布，并开启限时 Agent 整理授权。",
};

export const KNOWLEDGE_CATEGORIES: KnowledgeCategory[] = [
  "deployment",
  "external",
  "decisions",
  "operations",
];

export const CATEGORY_LABELS: Record<KnowledgeCategory, string> = {
  deployment: "部署与域名",
  external: "外部契约",
  decisions: "设计决策",
  operations: "运维红线",
};

export const CATEGORY_HINTS: Record<KnowledgeCategory, string> = {
  deployment: "部署位置、集群、线上/测试域名与监控入口",
  external: "外部上下游契约、第三方依赖与跨仓兼容红线",
  decisions: "业务口径、合规约束与历史架构取舍原因",
  operations: "生产环境限制、发布审批与权限获取入口",
};

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  queued: "等待处理",
  running: "分析中",
  ready: "待审批",
  approved: "已审批",
  failed: "分析失败",
  incomplete: "未完成",
  superseded: "已被替代",
};

export const CHANGE_ACTION_LABELS: Record<SuggestionAction, string> = {
  add: "新增知识",
  modify: "修改知识",
  delete: "删除旧知识",
};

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
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

export function formatElapsed(startedMs: number, nowMs: number): string {
  const sec = Math.max(0, Math.floor((nowMs - startedMs) / 1000));
  const minutes = Math.floor(sec / 60);
  const seconds = sec % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}
