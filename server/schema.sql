CREATE TABLE IF NOT EXISTS orgs(id uuid PRIMARY KEY, name text UNIQUE NOT NULL, default_knowledge_bytes integer NOT NULL DEFAULT 65536 CHECK (default_knowledge_bytes BETWEEN 32768 AND 262144));
CREATE TABLE IF NOT EXISTS accounts(id uuid PRIMARY KEY, org uuid REFERENCES orgs, email text UNIQUE NOT NULL, password text NOT NULL, enabled boolean DEFAULT true NOT NULL, org_role text NOT NULL DEFAULT 'member' CHECK (org_role IN ('member','org_admin')));
CREATE TABLE IF NOT EXISTS sessions(token text PRIMARY KEY, account uuid NOT NULL REFERENCES accounts, expires timestamptz NOT NULL, kind text NOT NULL DEFAULT 'web' CHECK (kind IN ('web','device')));
CREATE TABLE IF NOT EXISTS projects(id uuid PRIMARY KEY, org uuid NOT NULL REFERENCES orgs, remote text NOT NULL, kind text NOT NULL DEFAULT 'project' CHECK (kind IN ('project','shared')), display_name text NOT NULL DEFAULT '', default_access text NOT NULL DEFAULT 'read' CHECK (default_access IN ('none','read')), byte_limit integer CHECK (byte_limit IS NULL OR byte_limit BETWEEN 32768 AND 262144), head text NOT NULL DEFAULT '', cursor bigint NOT NULL DEFAULT 0, generation integer NOT NULL DEFAULT 0, current_run uuid, UNIQUE(org,remote));
CREATE TABLE IF NOT EXISTS events(seq bigserial PRIMARY KEY, org uuid NOT NULL REFERENCES orgs, session_id text NOT NULL, event_id text NOT NULL, kind text NOT NULL, body jsonb NOT NULL, roots jsonb NOT NULL, occurred_at timestamptz, received timestamptz DEFAULT now() NOT NULL, UNIQUE(org,session_id,event_id));
CREATE TABLE IF NOT EXISTS event_projects(seq bigint REFERENCES events, project uuid REFERENCES projects, PRIMARY KEY(seq,project));
CREATE INDEX IF NOT EXISTS event_projects_lookup ON event_projects(project,seq);
CREATE TABLE IF NOT EXISTS runs(
    id uuid PRIMARY KEY, project uuid NOT NULL REFERENCES projects, generation integer NOT NULL,
    baseline text NOT NULL, start_seq bigint NOT NULL, end_seq bigint NOT NULL,
    occurred_from timestamptz, occurred_to timestamptz,
    status text NOT NULL, kind text NOT NULL DEFAULT 'analysis', actor uuid REFERENCES accounts,
    request jsonb, reply jsonb, report_summary text, suggestions jsonb, decisions jsonb,
    approved_by uuid REFERENCES accounts, approved_at timestamptz, published_head text,
    skill_sha256 text, agent_config jsonb,
    apply_summary text, apply_error text, apply_attempts integer NOT NULL DEFAULT 0,
    created timestamptz DEFAULT now() NOT NULL, started timestamptz, finished timestamptz
);
CREATE TABLE IF NOT EXISTS run_events(seq bigserial PRIMARY KEY, run uuid NOT NULL REFERENCES runs, body jsonb NOT NULL, created timestamptz DEFAULT now() NOT NULL);
CREATE INDEX IF NOT EXISTS runs_project ON runs(project,created DESC);
CREATE TABLE IF NOT EXISTS reviewers(project uuid REFERENCES projects ON DELETE CASCADE, account uuid REFERENCES accounts ON DELETE CASCADE, role text NOT NULL DEFAULT 'approve' CHECK (role IN ('none','read','approve')), PRIMARY KEY(project,account));
CREATE TABLE IF NOT EXISTS knowledge_write_grants(
    id uuid PRIMARY KEY,
    project uuid NOT NULL REFERENCES projects,
    account uuid NOT NULL REFERENCES accounts,
    granted_by uuid NOT NULL REFERENCES accounts,
    note text NOT NULL DEFAULT '',
    created timestamptz DEFAULT now() NOT NULL,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS knowledge_write_grants_lookup ON knowledge_write_grants(project, account, expires_at DESC);
CREATE TABLE IF NOT EXISTS knowledge_pins(
    project uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
    path text NOT NULL,
    pinned_by uuid REFERENCES accounts,
    pinned_at timestamptz DEFAULT now() NOT NULL,
    PRIMARY KEY(project, path)
);
CREATE TABLE IF NOT EXISTS knowledge_archives(
    project uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
    path text NOT NULL,
    archived_by uuid REFERENCES accounts,
    archived_at timestamptz DEFAULT now() NOT NULL,
    reason text NOT NULL DEFAULT '',
    PRIMARY KEY(project, path)
);
CREATE TABLE IF NOT EXISTS device_codes(device_hash text PRIMARY KEY,user_code text UNIQUE NOT NULL,expires timestamptz NOT NULL,account uuid REFERENCES accounts);
CREATE TABLE IF NOT EXISTS schema_migrations(version text PRIMARY KEY);
