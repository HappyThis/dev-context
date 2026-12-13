export type ConsoleScope = "admin" | "customer";

export type AccessRole = "none" | "read" | "approve";

export type OrgRole = "member" | "org_admin";

export type LibraryKind = "project" | "shared";

export type DefaultAccess = "none" | "read";

export type KnowledgeCategory = "domain" | "decisions" | "external" | "runtime";

export interface SessionAccount {
  id: string;
  email: string;
  org: string | null;
  org_role?: OrgRole | null;
}

export interface Organization {
  id: string;
  name: string;
  default_knowledge_bytes?: number;
}

export interface OrgAccount {
  id: string;
  email: string;
  enabled: boolean;
  org_role?: OrgRole;
}

export interface AccountSearchResult {
  id: string;
  email: string;
  enabled: boolean;
  org_role?: OrgRole;
  org_id: string;
  org_name: string;
}

export interface AdminLibrary {
  id: string;
  remote: string;
  kind?: LibraryKind;
  display_name?: string;
  default_access?: DefaultAccess;
  byte_limit?: number | null;
  effective_limit?: number | null;
  reviewers: string[];
  roles: Record<string, AccessRole>;
  bytes: number;
  limit: number | null;
  active_count?: number;
  archive_count?: number;
  pending_events?: number;
  pending_sessions?: number;
  active_grant?: WriteGrant | null;
  deletable?: boolean;
}

export interface OrgOverview {
  org: {
    id: string;
    name: string;
    default_knowledge_bytes: number;
  };
  me: {
    id: string;
    email: string;
    org_role: OrgRole;
  };
  limits: {
    min_bytes: number;
    max_bytes: number;
  };
  accounts: OrgAccount[];
  libraries: AdminLibrary[];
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

export interface InProgressRun {
  id: string;
  status: RunStatus;
}

export interface ActiveDocItem {
  path: string;
  name: string;
  description: string;
  title: string;
  category: string;
  bytes: number;
  pinned?: boolean;
}

export interface ArchiveDocItem {
  path: string;
  active_path: string;
  name: string;
  title: string;
  description: string;
  category: string;
  bytes: number;
  archived_at: string | null;
  reason: string;
  snippet?: string;
}

export interface ProjectSummary {
  id: string;
  remote: string;
  kind?: LibraryKind;
  display_name?: string;
  default_access?: DefaultAccess;
  byte_limit?: number | null;
  access: AccessRole;
  current_run: string | null;
  head: string;
  can_approve: boolean;
  active_run: string | null;
  in_progress_run: InProgressRun | null;
  pending: number;
  pending_events: number;
  pending_sessions: number;
  active_count: number;
  archive_count: number;
  knowledge_bytes: number;
  knowledge_limit: number | null;
  active_grant: WriteGrant | null;
}

export interface KnowledgeFiles {
  head?: string;
  remote?: string;
  kind?: LibraryKind;
  display_name?: string;
  default_access?: DefaultAccess;
  byte_limit?: number | null;
  is_global?: boolean;
  files: Record<string, string>;
  active_docs?: ActiveDocItem[];
  archive_docs?: ArchiveDocItem[];
  pinned_paths?: string[];
  bytes?: number;
  limit?: number | null;
  categories?: KnowledgeCategory[];
  pending_events?: number;
  pending_sessions?: number;
  active_grant?: WriteGrant | null;
  in_progress_run?: InProgressRun | null;
}

export interface KnowledgeRevision {
  revision: string;
  timestamp: number;
  subject: string;
}

export type SuggestionAction = "create" | "update" | "deprecate";

export interface Suggestion {
  action: SuggestionAction;
  category: KnowledgeCategory;
  title: string;
  summary: string;
  content: string;
  reason: string;
  non_code_context: string | null;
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
  | "applying"
  | "published"
  | "apply_failed"
  | "approved"
  | "cancelled"
  | "failed"
  | "incomplete"
  | "superseded";

export interface AnalysisRun {
  event_count: number;
  failure_message?: string;
  id: string;
  project: string;
  kind: "analysis";
  status: RunStatus;
  baseline: string;
  start_seq: number;
  end_seq: number;
  report_summary: string | null;
  apply_summary?: string | null;
  apply_error?: string | null;
  apply_attempts?: number;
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
  apply_summary?: string | null;
  apply_error?: string | null;
  apply_attempts?: number;
  items: number;
  published_head: string | null;
}

export interface RunCommitDiffFile {
  path: string;
  change: "added" | "modified" | "deleted";
  is_archive: boolean;
  before: string;
  after: string;
}

export interface RunCommitDiff {
  run_id: string;
  status: RunStatus;
  published_head: string;
  apply_summary: string;
  files: RunCommitDiffFile[];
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
