ALTER TABLE orgs ADD COLUMN IF NOT EXISTS default_knowledge_bytes integer NOT NULL DEFAULT 65536;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orgs_default_knowledge_bytes_check') THEN
        ALTER TABLE orgs ADD CONSTRAINT orgs_default_knowledge_bytes_check
            CHECK (default_knowledge_bytes BETWEEN 32768 AND 262144);
    END IF;
END $$;

ALTER TABLE accounts ADD COLUMN IF NOT EXISTS org_role text NOT NULL DEFAULT 'member';
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'accounts_org_role_check') THEN
        ALTER TABLE accounts ADD CONSTRAINT accounts_org_role_check
            CHECK (org_role IN ('member', 'org_admin'));
    END IF;
END $$;

ALTER TABLE projects ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'project';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS display_name text NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS default_access text NOT NULL DEFAULT 'read';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS byte_limit integer;

UPDATE projects SET kind = 'shared' WHERE remote LIKE '@%' AND kind <> 'shared';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_kind_check') THEN
        ALTER TABLE projects ADD CONSTRAINT projects_kind_check CHECK (kind IN ('project', 'shared'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_default_access_check') THEN
        ALTER TABLE projects ADD CONSTRAINT projects_default_access_check CHECK (default_access IN ('none', 'read'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_byte_limit_check') THEN
        ALTER TABLE projects ADD CONSTRAINT projects_byte_limit_check
            CHECK (byte_limit IS NULL OR byte_limit BETWEEN 32768 AND 262144);
    END IF;
END $$;

ALTER TABLE reviewers DROP CONSTRAINT IF EXISTS reviewers_role_check;
ALTER TABLE reviewers ADD CONSTRAINT reviewers_role_check CHECK (role IN ('none', 'read', 'approve'));
