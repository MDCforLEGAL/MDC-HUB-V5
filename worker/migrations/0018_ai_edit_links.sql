-- Expiring capability links that let an AI edit one script for its owner.

CREATE TABLE IF NOT EXISTS ai_edit_links (
  id TEXT PRIMARY KEY,
  script_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  section TEXT NOT NULL DEFAULT 'community',
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  last_used_at TEXT
);

CREATE INDEX IF NOT EXISTS ai_edit_links_script_idx
  ON ai_edit_links (script_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ai_edit_links_user_idx
  ON ai_edit_links (user_id);
