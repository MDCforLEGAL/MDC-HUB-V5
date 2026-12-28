-- Give the mudacher profile a default banner (pixel-art lake sunset GIF).
UPDATE users
SET profile_banner_url = 'https://mdcforlegal.github.io/MDC-HUB-V5/banners/mudacher.gif'
WHERE username = 'mudacher' AND profile_banner_url = '';
