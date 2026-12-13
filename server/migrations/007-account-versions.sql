CREATE TABLE account_versions (
    account uuid PRIMARY KEY REFERENCES accounts ON DELETE CASCADE,
    client text NOT NULL,
    plugin text,
    plugin_known boolean NOT NULL,
    platform text NOT NULL,
    reported_at timestamptz NOT NULL DEFAULT now()
);
