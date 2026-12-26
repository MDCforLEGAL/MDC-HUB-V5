-- Optional script link, paid/free choice and key system flag for published scripts.

ALTER TABLE community_scripts ADD COLUMN link TEXT NOT NULL DEFAULT '';
ALTER TABLE community_scripts ADD COLUMN premium INTEGER NOT NULL DEFAULT 0;
ALTER TABLE community_scripts ADD COLUMN keyless INTEGER NOT NULL DEFAULT 1;
