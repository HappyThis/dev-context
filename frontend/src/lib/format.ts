import type { AccessRole, RunStatus, SuggestionAction } from "./types";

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
  review: "审阅变更",
  approve: "审批发布",
};

export const ACCESS_DESCRIPTIONS: Record<AccessRole, string> = {
  none: "无法打开或检索这个知识库。",
  read: "可阅读和检索已发布文档。",
  review: "另可发起分析、使用项目 Agent、查看变更和依据。",
  approve: "另可提交审批决定、发布知识变更。",
};

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  queued: "等待处理",
  running: "处理中",
  ready: "待审批",
  approved: "已审批",
  completed: "已完成",
  failed: "处理失败",
  incomplete: "未完成",
  superseded: "已被替代",
};

export const CHANGE_ACTION_LABELS: Record<SuggestionAction, string> = {
  add: "新增知识",
  modify: "修改知识",
  archive: "归档知识",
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

export function toDatetimeLocalValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
