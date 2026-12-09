ALTER TABLE runs ADD COLUMN IF NOT EXISTS apply_summary text;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS apply_error text;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS apply_attempts integer NOT NULL DEFAULT 0;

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
