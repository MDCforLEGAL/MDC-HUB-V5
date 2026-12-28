-- Point the mudacher profile banner at the GIF stored in the Pages site.
-- Replaces the empty value and the old imagepaste.org URL that served HTML.
UPDATE users
SET profile_banner_url = 'https://mdcforlegal.github.io/MDC-HUB-V5/banners/mudacher.gif'
WHERE username = 'mudacher'
  AND (
    profile_banner_url = ''
    OR profile_banner_url = 'https://mdcforlegal.github.io/MDC-HUB-V5/banners/mudacher.gif'
    OR profile_banner_url LIKE 'https://imagepaste.org/%'
  );
