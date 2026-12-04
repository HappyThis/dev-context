ALTER TABLE events ADD COLUMN IF NOT EXISTS occurred_at timestamptz;
CREATE INDEX IF NOT EXISTS events_occurrence ON events(org, occurred_at, seq);

ALTER TABLE runs ADD COLUMN IF NOT EXISTS occurred_from timestamptz;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS occurred_to timestamptz;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS decisions jsonb;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS report_summary text;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS approved_by uuid REFERENCES accounts;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS approved_at timestamptz;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS published_head text;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS agent_config jsonb;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema=current_schema() AND table_name='runs' AND column_name='accepted') THEN
        UPDATE runs r SET decisions=COALESCE((
            SELECT jsonb_agg(jsonb_build_object('item', idx-1, 'approved', r.accepted @> jsonb_build_array(idx-1)) ORDER BY idx)
            FROM jsonb_array_elements(COALESCE(r.suggestions, '[]')) WITH ORDINALITY AS s(item, idx)
        ), '[]'::jsonb) WHERE r.accepted IS NOT NULL;
        UPDATE runs SET status='superseded', finished=coalesce(finished, now())
        WHERE status IN ('queued','running','ready');
        ALTER TABLE runs DROP COLUMN accepted;
    END IF;
END $$;
