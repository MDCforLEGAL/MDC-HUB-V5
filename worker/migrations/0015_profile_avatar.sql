-- Custom profile photo link (empty = use the sign-in provider photo) and uploaded avatar files.
ALTER TABLE users ADD COLUMN profile_avatar_url TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS profile_avatars (
  user_id TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  data BLOB NOT NULL,
  updated_at TEXT NOT NULL
);
