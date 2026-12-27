-- Script banner/small image URLs and level-gated profile customization,
-- plus the Ko-fi supporter flag that unlocks the green check and perks.

ALTER TABLE community_scripts ADD COLUMN banner_url TEXT NOT NULL DEFAULT '';
ALTER TABLE community_scripts ADD COLUMN thumbnail_url TEXT NOT NULL DEFAULT '';

ALTER TABLE users ADD COLUMN profile_frame TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN profile_font TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN profile_animated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN kofi_supporter INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN kofi_since TEXT NOT NULL DEFAULT '';
