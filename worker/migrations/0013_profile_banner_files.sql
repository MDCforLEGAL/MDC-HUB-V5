-- Uploaded profile banner images (PNG, JPEG or GIF bytes) served at /banners/:userId.
CREATE TABLE IF NOT EXISTS profile_banners (
  user_id TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  data BLOB NOT NULL,
  updated_at TEXT NOT NULL
);
