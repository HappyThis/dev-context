export type ConsoleScope = "admin" | "customer";

export type AccessRole = "none" | "read" | "review" | "approve";

export interface SessionAccount {
  id: string;
  email: string;
  org: string | null;
}

export interface Organization {
  id: string;
  name: string;
}

export interface OrgAccount {
  id: string;
  email: string;
  enabled: boolean;
}

export interface AccountSearchResult {
  id: string;
  email: string;
  enabled: boolean;
  org_id: string;
  org_name: string;
}

export interface AdminLibrary {
  id: string;
  remote: string;
  reviewers: string[];
  roles: Record<string, AccessRole>;
}

export interface ProjectSummary {
  id: string;
  remote: string;
  access: AccessRole;
  current_run: string | null;
  head: string;
  can_approve: boolean;
  active_run: string | null;
  pending: number;
}

export interface KnowledgeFiles {
  head?: string;
  remote?: string;
  files: Record<string, string>;
}

export type SuggestionAction = "add" | "delete" | "archive" | "modify";

export interface Suggestion {
  action: SuggestionAction;
  path: string;
  title: string;
  reason: string;
  non_code_context: string | null;
  markdown: string;
  evidence_seq: number | null;
  quote: string;
}

export interface ItemDecision {
  item: number;
  approved: boolean;
}

export type RunStatus =
  | "queued"
  | "running"
  | "ready"
  | "approved"
  | "completed"
  | "failed"
  | "incomplete"
  | "superseded";

export interface AnalysisRun {
  id: string;
  project: string;
  kind: "analysis" | "chat";
  status: RunStatus;
  baseline: string;
  start_seq: number;
  end_seq: number;
  occurred_from: string | null;
  occurred_to: string | null;
  report_summary: string | null;
  suggestions: Suggestion[] | null;
  decisions: ItemDecision[] | null;
  approved_by: string | null;
  approved_at: string | null;
  published_head: string | null;
  created: string;
  started: string | null;
  finished: string | null;
}

export interface RunListItem {
  id: string;
  kind: "analysis" | "chat";
  status: RunStatus;
  created: string;
  occurred_from: string | null;
  occurred_to: string | null;
  start_seq: number;
  end_seq: number;
  report_summary: string | null;
  items: number;
  published_head: string | null;
}

export interface ChatTurn {
  id: string;
  request: { path: string; message: string };
  reply: { message: string } | null;
  status: RunStatus;
  has_report: boolean;
}

export interface GatewayRepoStat {
  remote: string;
  sessions: number;
  bytes: number;
  time: number;
}

export interface GatewayActivity {
  kind: string;
  time: number;
  delivered: boolean;
}

export interface GatewayStatus {
  email: string | null;
  backend?: string;
  backend_unavailable: boolean;
  queued: number;
  repositories: GatewayRepoStat[];
  activity: GatewayActivity[];
}
