-- Simplify RBAC to none / read (default, absent row) / approve and add temporary write grants.
DELETE FROM reviewers WHERE role = 'review';

DO $$
DECLARE
    constraint_name text;
BEGIN
    FOR constraint_name IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'reviewers'::regclass AND contype = 'c'
    LOOP
        EXECUTE format('ALTER TABLE reviewers DROP CONSTRAINT %I', constraint_name);
    END LOOP;
    ALTER TABLE reviewers ADD CONSTRAINT reviewers_role_check CHECK (role IN ('none', 'approve'));
END $$;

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
CREATE INDEX IF NOT EXISTS knowledge_write_grants_lookup
    ON knowledge_write_grants(project, account, expires_at DESC);

-- Supersede legacy chat runs or pending reports with deprecated archive actions.
UPDATE runs
SET status = 'superseded', finished = coalesce(finished, now())
WHERE status IN ('queued', 'running', 'ready')
  AND (
      kind = 'chat'
      OR EXISTS (
          SELECT 1
          FROM jsonb_array_elements(coalesce(suggestions, '[]'::jsonb)) AS s
          WHERE s->>'action' = 'archive'
      )
  );
