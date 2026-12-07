export type ConsoleScope = "admin" | "customer";

export type AccessRole = "none" | "read" | "approve";

export type KnowledgeCategory = "deployment" | "external" | "decisions" | "operations";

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
  bytes: number;
  limit: number;
}

export interface WriteGrant {
  id: string;
  project: string;
  account_id: string;
  account_email: string;
  granted_by_id: string;
  granted_by_email: string;
  note: string;
  created: string;
  expires_at: string;
}

export interface WriteGrantMember {
  id: string;
  email: string;
  access: AccessRole;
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
  pending_events: number;
  pending_sessions: number;
  knowledge_bytes: number;
  knowledge_limit: number;
  active_grant: WriteGrant | null;
}

export interface KnowledgeFiles {
  head?: string;
  remote?: string;
  files: Record<string, string>;
  bytes?: number;
  limit?: number;
  categories?: KnowledgeCategory[];
  pending_events?: number;
  pending_sessions?: number;
  active_grant?: WriteGrant | null;
}

export interface KnowledgeRevision {
  revision: string;
  timestamp: number;
  subject: string;
}

export type SuggestionAction = "add" | "modify" | "delete";

export interface Suggestion {
  action: SuggestionAction;
  path: string;
  title: string;
  reason: string;
  non_code_context: string | null;
  markdown: string;
  evidence_seq: number;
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
  | "failed"
  | "incomplete"
  | "superseded";

export interface AnalysisRun {
  id: string;
  project: string;
  kind: "analysis";
  status: RunStatus;
  baseline: string;
  start_seq: number;
  end_seq: number;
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
  kind: "analysis";
  status: RunStatus;
  created: string;
  start_seq: number;
  end_seq: number;
  report_summary: string | null;
  items: number;
  published_head: string | null;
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
