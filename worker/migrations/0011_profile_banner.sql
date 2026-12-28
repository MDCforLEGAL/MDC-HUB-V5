-- Profile header banner URL. Any http(s) image link works; GIF links animate in the browser.

ALTER TABLE users ADD COLUMN profile_banner_url TEXT NOT NULL DEFAULT '';
