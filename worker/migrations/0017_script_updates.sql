-- Versioned update notes for scripts published from the site.

CREATE TABLE IF NOT EXISTS script_updates (
  id TEXT PRIMARY KEY,
  script_id TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS script_updates_script_idx
  ON script_updates (script_id, created_at DESC);
