-- Admin-granted profile rewards: level, blue check and achievements.
ALTER TABLE users ADD COLUMN granted_level INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN granted_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN granted_achievements TEXT NOT NULL DEFAULT '[]';
