import type { Env } from "./env";
import { randomToken, sha256Hex, timingSafeEqual } from "./crypto";
import {
  ACHIEVEMENT_IDS,
  buildProfile,
  clearSecretLoginFailures,
  consumeLoginCode,
  consumeOAuthState,
  createAiEditLink,
  createComment,
  createCommunityScript,
  createLoginCode,
  createOAuthState,
  createSession,
  deleteComment,
  deleteCommunityScript,
  deleteSession,
  findAiEditLinkByTokenHash,
  findCommunityScript,
  findPublicProfile,
  findUserById,
  findUserForKofi,
  setKofiSupporter,
  isProtectedAccount,
  findSessionUser,
  getAdminUserSummary,
  grantsFromRow,
  listComments,
  getLatestAiEditLink,
  listCommunityScripts,
  listScriptUpdatesMap,
  listUsersForAdmin,
  myReactions,
  parseProfileLinks,
  parseTags,
  normalizeRole,
  presenceStats,
  pruneExpired,
  PROTECTED_USER_ID,
  recordSecretLoginFailure,
  renameUser,
  revokeAiEditLinks,
  secretLoginBlocked,
  setCommentHidden,
  setReaction,
  setUserRole,
  socialCounts,
  toPublicAiEditLink,
  toPublicAuthor,
  toPublicCommunityScript,
  toPublicUser,
  touchAiEditLink,
  touchPresence,
  touchSession,
  updateCommunityScript,
  updateUserGrants,
  updateUserProfile,
  upsertDiscordUser,
  userStats,
  saveProfileBanner,
  getProfileBanner,
  deleteProfileBanner,
  setProfileBannerUrl,
  saveProfileAvatar,
  getProfileAvatar,
  setProfileAvatarUrl,
} from "./db";
import type {
  AchievementId,
  AiEditLinkRow,
  CommunityScriptRow,
  ProfileCustomization,
  ProfileLink,
  ScriptSection,
  SessionRow,
  UserRole,
} from "./db";
import { buildAuthorizeUrl, discordConfigured, exchangeDiscordCode, fetchDiscordProfile } from "./discord";
import { firebaseConfigured } from "./firebase";
import { handleFirebaseLogin } from "./firebase-route";
import { githubConfigured } from "./github";
import {
  handleGithubAuthCallback,
  handleGithubAuthStart,
  handleGithubMyRepos,
  handleGithubPublicRepos,
  handleGithubRepoCandidates,
  handleGithubRepoImport,
  handleGithubRepoUpdate,
} from "./github-routes";
import { triggerLibrarySync } from "./sync-trigger";
import {
  apiError,
  applyCors,
  clearCookie,
  json,
  preflight,
  readCookie,
  redirect,
  serializeCookie,
} from "./http";

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SECRET_LOGIN_MIN_LENGTH = 8;
const SESSION_REFRESH_MS = 20 * 24 * 60 * 60 * 1000;
const LOGIN_CODE_TTL_MS = 60 * 1000;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const MAX_BODY_BYTES = 2048;

const BANNER_MAX_BYTES = 1_400_000;
type BannerKind = "png" | "jpeg" | "gif";
const BANNER_CONTENT_TYPES: Record<string, BannerKind> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/gif": "gif",
};
const BANNER_SIGNATURES: Record<BannerKind, number[]> = {
  png: [0x89, 0x50, 0x4e, 0x47],
  jpeg: [0xff, 0xd8, 0xff],
  gif: [0x47, 0x49, 0x46, 0x38],
};

function bannerMatchesSignature(bytes: Uint8Array, kind: BannerKind): boolean {
  const signature = BANNER_SIGNATURES[kind];
  return (
    bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value)
  );
}

const STATE_COOKIE = "mdc_oauth";
const STATE_COOKIE_PATH = "/auth";

function iso(timestamp: number): string {
  return new Date(timestamp).toISOString();
}

function callbackUrl(request: Request, provider: "discord" | "github" = "discord"): string {
  return `${new URL(request.url).origin}/auth/${provider}/callback`;
}

function siteUrl(env: Env): URL | null {
  const value = (env.SITE_REDIRECT_URL ?? "").trim();
  if (!value) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function siteRedirect(env: Env, key: string, value: string): string | null {
  const url = siteUrl(env);
  if (!url) return null;
  url.hash = `${key}=${value}`;
  return url.toString();
}

function redirectToSiteError(env: Env, reason: string, cookie: string): Response {
  const target = siteRedirect(env, "mdc_auth_error", reason);
  if (!target) return new Response("SITE_REDIRECT_URL is not configured on this API.", { status: 500 });
  return redirect(target, { "Set-Cookie": cookie });
}

function adminIds(env: Env): string[] {
  return (env.ADMIN_DISCORD_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

function adminUsernames(env: Env): string[] {
  return (env.ADMIN_USERNAMES ?? "")
    .split(",")
    .map((name) => name.trim().replace(/^@/, "").toLowerCase())
    .filter(Boolean);
}

/** Admins come from the env allowlist (ids or usernames) or a granted role in D1. */
function isAdminIdentity(env: Env, discordId: string, username: string): boolean {
  return (
    adminIds(env).includes(discordId) ||
    adminUsernames(env).includes(username.trim().replace(/^@/, "").toLowerCase())
  );
}

function isStaffRole(role: string | null | undefined): boolean {
  return role === "admin" || role === "moderator";
}


function bearerToken(request: Request): string | null {
  const header = request.headers.get("Authorization");
  if (!header) return null;

  const [scheme, value] = header.split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !value) return null;
  return /^[a-f0-9]{64}$/.test(value) ? value : null;
}

async function handleHealth(request: Request, env: Env): Promise<Response> {
  let database = false;
  try {
    await env.DB.prepare("SELECT 1").first();
    database = true;
  } catch (error) {
    console.error("health_db_failed", error);
  }

  return json(
    {
      ok: true,
      service: "mdc-hub-api",
      database,
      discord: discordConfigured(env),
      google: firebaseConfigured(env),
      github: githubConfigured(env),
      time: new Date().toISOString(),
    },
    200,
    request,
    env,
  );
}

async function handleDiscordStart(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") {
    return apiError("method_not_allowed", 405, request, env);
  }
  if (!discordConfigured(env)) {
    return apiError(
      "auth_not_configured",
      503,
      request,
      env,
      "Discord login is not configured on this API yet.",
    );
  }

  const state = randomToken(24);
  const now = Date.now();
  await createOAuthState(env.DB, state, iso(now), iso(now + OAUTH_STATE_TTL_MS));

  const response = redirect(buildAuthorizeUrl(env, state, callbackUrl(request)));
  response.headers.append(
    "Set-Cookie",
    serializeCookie(STATE_COOKIE, state, {
      maxAge: OAUTH_STATE_TTL_MS / 1000,
      path: STATE_COOKIE_PATH,
      // Workers is HTTPS-only; local `wrangler dev` on http still needs the cookie.
      secure: new URL(request.url).protocol === "https:",
    }),
  );
  return response;
}

async function handleDiscordCallback(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  const providerError = url.searchParams.get("error");
  const cookieState = readCookie(request, STATE_COOKIE) ?? "";
  const clearedCookie = clearCookie(STATE_COOKIE, STATE_COOKIE_PATH);

  if (providerError) {
    return redirectToSiteError(env, "cancelled", clearedCookie);
  }
  if (!state || !cookieState || !timingSafeEqual(state, cookieState)) {
    return redirectToSiteError(env, "state", clearedCookie);
  }

  const now = Date.now();
  if (!(await consumeOAuthState(env.DB, state, iso(now)))) {
    return redirectToSiteError(env, "state", clearedCookie);
  }
  if (!code || !discordConfigured(env)) {
    return redirectToSiteError(env, "config", clearedCookie);
  }

  try {
    const accessToken = await exchangeDiscordCode(env, code, callbackUrl(request));
    const profile = await fetchDiscordProfile(env, accessToken);
    const role = isAdminIdentity(env, profile.id, profile.username) ? "admin" : "member";
    const user = await upsertDiscordUser(env.DB, profile, role, iso(now));

    const loginCode = randomToken(32);
    await createLoginCode(
      env.DB,
      await sha256Hex(loginCode),
      user.id,
      iso(now),
      iso(now + LOGIN_CODE_TTL_MS),
    );

    const target = siteRedirect(env, "mdc_auth", loginCode);
    if (!target) {
      return redirectToSiteError(env, "config", clearedCookie);
    }

    // Cleanup is best effort: expired rows never authenticate anything.
    await pruneExpired(env.DB, iso(now)).catch((error) => console.error("prune_failed", error));

    return redirect(target, { "Set-Cookie": clearedCookie });
  } catch (error) {
    console.error("discord_callback_failed", error);
    return redirectToSiteError(env, "server", clearedCookie);
  }
}

async function handleExchange(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const contentLength = Number(request.headers.get("Content-Length") ?? "0");
  if (contentLength > MAX_BODY_BYTES) {
    return apiError("body_too_large", 413, request, env);
  }

  let payload: unknown;
  try {
    const body = await request.text();
    if (body.length > MAX_BODY_BYTES) {
      return apiError("body_too_large", 413, request, env);
    }
    payload = JSON.parse(body);
  } catch {
    return apiError("invalid_body", 400, request, env);
  }

  const code =
    payload && typeof payload === "object" && typeof (payload as { code?: unknown }).code === "string"
      ? (payload as { code: string }).code.trim()
      : "";
  if (!/^[a-f0-9]{64}$/.test(code)) {
    return apiError("invalid_code", 400, request, env);
  }

  const now = Date.now();
  const userId = await consumeLoginCode(env.DB, await sha256Hex(code), iso(now));
  if (!userId) {
    return apiError("invalid_code", 401, request, env, "This sign-in link is invalid or has expired.");
  }

  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const expiresAt = iso(now + SESSION_TTL_MS);
  await createSession(env.DB, tokenHash, userId, iso(now), expiresAt);

  const session = await findSessionUser(env.DB, tokenHash, iso(now));
  if (!session) {
    return apiError("server_error", 500, request, env);
  }

  return json({ token, expiresAt, user: toPublicUser(session) }, 200, request, env);
}

async function handleMe(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const token = bearerToken(request);
  if (!token) {
    return apiError("unauthorized", 401, request, env, "A valid session token is required.");
  }

  const now = Date.now();
  const tokenHash = await sha256Hex(token);
  const row = await findSessionUser(env.DB, tokenHash, iso(now));
  if (!row) {
    return apiError("unauthorized", 401, request, env, "This session is invalid or expired.");
  }

  // The env allowlist wins even for sessions created before the username was added.
  // Google accounts are promoted through the admin panel instead.
  const adminUsername =
    row.provider === "github" ? (row.github_login ?? row.username) : row.username;
  if (
    row.provider !== "google" &&
    row.role !== "admin" &&
    isAdminIdentity(env, row.provider_id, adminUsername)
  ) {
    const promoted = await setUserRole(env.DB, row.id, "admin");
    if (promoted) row.role = "admin";
  }

  // Sliding session: keep active users signed in without unbounded lifetimes.
  const expiresAt = Date.parse(row.session_expires_at);
  if (Number.isFinite(expiresAt) && expiresAt - now < SESSION_REFRESH_MS) {
    await touchSession(env.DB, tokenHash, iso(now + SESSION_TTL_MS));
  }

  return json({ user: toPublicUser(row) }, 200, request, env);
}

async function handleSecretLogin(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const configured = (env.SECRET_LOGIN_CODE ?? "").trim();
  if (configured.length < SECRET_LOGIN_MIN_LENGTH) {
    return apiError(
      "secret_login_not_configured",
      503,
      request,
      env,
      "Set a SECRET_LOGIN_CODE of at least 8 characters on the API.",
    );
  }

  const payload = await readJsonBody(request);
  if (!payload) {
    return apiError("invalid_body", 400, request, env);
  }

  const code = field(payload, "code", 256);
  if (!code) {
    return apiError("invalid_code", 400, request, env);
  }

  const ip =
    request.headers.get("CF-Connecting-IP") ??
    request.headers.get("X-Forwarded-For") ??
    "unknown";
  const attemptKey = await sha256Hex(`secret-login:${ip.split(",")[0].trim()}`);
  const now = Date.now();

  if (await secretLoginBlocked(env.DB, attemptKey, now)) {
    return apiError(
      "too_many_attempts",
      429,
      request,
      env,
      "Too many attempts. Try again later.",
    );
  }

  const matches = timingSafeEqual(await sha256Hex(code), await sha256Hex(configured));
  if (!matches) {
    await recordSecretLoginFailure(env.DB, attemptKey, now);
    return apiError("invalid_code", 401, request, env);
  }

  const targetId = (env.SECRET_LOGIN_USER_ID ?? PROTECTED_USER_ID).trim();
  const user = await findUserById(env.DB, targetId);
  if (!user || user.role !== "admin") {
    return apiError(
      "secret_login_user_missing",
      503,
      request,
      env,
      "The recovery login account is not available.",
    );
  }

  await clearSecretLoginFailures(env.DB, attemptKey);

  const token = randomToken(32);
  const expiresAt = iso(now + SESSION_TTL_MS);
  await createSession(env.DB, await sha256Hex(token), user.id, iso(now), expiresAt);

  return json({ token, expiresAt, user: toPublicUser(user) }, 200, request, env);
}

async function handleLogout(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const token = bearerToken(request);
  if (token) {
    await deleteSession(env.DB, await sha256Hex(token));
  }

  return json({ ok: true }, 200, request, env);
}

const SCRIPT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,79}$/i;
const AI_LINK_TTL_MS = 12 * 60 * 60 * 1000;
const AI_TOKEN_PATTERN = /^[a-f0-9]{64}$/i;

const AI_SECURITY_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

function aiJson(data: unknown, status: number): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...AI_SECURITY_HEADERS },
  });
}

function aiText(body: string, status: number, contentType = "text/markdown; charset=utf-8"): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": contentType, ...AI_SECURITY_HEADERS },
  });
}
const COMMENT_MAX_LENGTH = 600;
const PROFILE_BIO_MAX = 180;
const PROFILE_LINKS_MAX = 3;
const PROFILE_LINK_LABEL_MAX = 28;
const PROFILE_LINK_URL_MAX = 240;
const PROFILE_BANNER_URL_MAX = 400;
const MAX_JSON_BYTES = 120_000;
const PRESENCE_ACTIVE_MS = 90_000;
const VISITOR_ID_PATTERN = /^[a-zA-Z0-9_-]{16,64}$/;

/* Profile customization catalog. Keep in sync with src/lib/customization.ts. */
const FRAME_LEVELS: Record<string, number> = {
  "": 1,
  ember: 2,
  aurora: 4,
  gold: 6,
  crimson: 8,
};
const FONT_LEVELS: Record<string, number> = {
  "": 1,
  grotesk: 3,
  mono: 4,
  serif: 6,
};
const KOFI_ONLY_FRAME = "kofi";
const KOFI_ONLY_FONT = "kofi";
const ANIMATED_PROFILE_LEVEL = 5;

function frameAllowed(frame: string, level: number, supporter: boolean): boolean {
  if (frame === KOFI_ONLY_FRAME) return supporter;
  const required = FRAME_LEVELS[frame];
  return required !== undefined && level >= required;
}

function fontAllowed(font: string, level: number, supporter: boolean): boolean {
  if (font === KOFI_ONLY_FONT) return supporter;
  const required = FONT_LEVELS[font];
  return required !== undefined && level >= required;
}

function customizationFromUser(user: SessionRow): ProfileCustomization {
  return {
    frame: typeof user.profile_frame === "string" ? user.profile_frame : "",
    font: typeof user.profile_font === "string" ? user.profile_font : "",
    animated: Boolean(user.profile_animated),
    bannerUrl: typeof user.profile_banner_url === "string" ? user.profile_banner_url : "",
  };
}

function isScriptId(value: string | null): value is string {
  return Boolean(value && SCRIPT_ID_PATTERN.test(value));
}

async function readJsonBody(request: Request): Promise<unknown | null> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > MAX_JSON_BYTES) return null;

  const body = await request.text();
  if (body.length > MAX_JSON_BYTES) return null;

  try {
    return JSON.parse(body) as unknown;
  } catch {
    return null;
  }
}

function field(payload: unknown, key: string, max: number): string {
  if (!payload || typeof payload !== "object") return "";
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function scriptTags(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];
  const value = (payload as Record<string, unknown>).tags;
  if (!Array.isArray(value)) return [];

  return Array.from(
    new Set(
      value
        .filter((tag): tag is string => typeof tag === "string")
        .map((tag) => tag.trim().slice(0, 24))
        .filter(Boolean),
    ),
  ).slice(0, 5);
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
  } catch {
    return false;
  }
}

function profileLinks(payload: unknown): ProfileLink[] | null {
  if (!payload || typeof payload !== "object") return null;
  const raw = (payload as { links?: unknown }).links;
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > PROFILE_LINKS_MAX) return null;

  const links: ProfileLink[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;

    const label = field(item, "label", PROFILE_LINK_LABEL_MAX);
    const url = field(item, "url", PROFILE_LINK_URL_MAX);
    if (!url) continue;
    if (!isHttpUrl(url)) return null;

    const hostname = new URL(url).hostname.replace(/^www\./i, "");
    links.push({ label: label || hostname, url });
  }

  return links.slice(0, PROFILE_LINKS_MAX);
}

async function sessionUser(request: Request, env: Env): Promise<SessionRow | null> {
  const token = bearerToken(request);
  if (!token) return null;
  return findSessionUser(env.DB, await sha256Hex(token), iso(Date.now()));
}

async function handlePresence(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const payload = await readJsonBody(request);
  if (!payload || typeof payload !== "object") {
    return apiError("invalid_body", 400, request, env);
  }

  const visitorId = field(payload, "visitorId", 64);
  if (!VISITOR_ID_PATTERN.test(visitorId)) {
    return apiError("invalid_visitor", 400, request, env, "A valid visitor id is required.");
  }

  const user = await sessionUser(request, env);
  await touchPresence(env.DB, visitorId, user?.id ?? null, Date.now());

  return json({ ok: true }, 200, request, env);
}

async function handlePresenceStats(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const stats = await presenceStats(env.DB, Date.now() - PRESENCE_ACTIVE_MS);
  return json({ stats }, 200, request, env);
}

async function handleCommunityList(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const rows = await listCommunityScripts(env.DB);
  const updates = await listScriptUpdatesMap(
    env.DB,
    rows.map((row) => row.id),
  );
  return json(
    {
      scripts: rows.map((row) =>
        toPublicCommunityScript(row, updates.get(row.id) ?? []),
      ),
    },
    200,
    request,
    env,
  );
}

async function handleCommunityCreate(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env, "Sign in to publish a script.");
  }
  const payload = await readJsonBody(request);
  if (!payload) {
    return apiError("invalid_body", 400, request, env);
  }

  const title = field(payload, "title", 140);
  const game = field(payload, "game", 80);
  const description = field(payload, "description", 600);
  const code = field(payload, "code", 80_000);
  const link = field(payload, "link", 400);
  const bannerUrl = field(payload, "bannerUrl", 400);
  const thumbnailUrl = field(payload, "thumbnailUrl", 400);
  const premium = (payload as { premium?: unknown }).premium === true;
  const keyless = (payload as { keyless?: unknown }).keyless !== false;

  if (title.length < 3 || game.length < 2 || code.length < 10) {
    return apiError(
      "invalid_fields",
      400,
      request,
      env,
      "Game, script name and script code are required.",
    );
  }
  if (link && !isHttpUrl(link)) {
    return apiError(
      "invalid_link",
      400,
      request,
      env,
      "Script link must start with http:// or https://.",
    );
  }
  if ((bannerUrl && !isHttpUrl(bannerUrl)) || (thumbnailUrl && !isHttpUrl(thumbnailUrl))) {
    return apiError(
      "invalid_media",
      400,
      request,
      env,
      "Banner and small image links must start with http:// or https://.",
    );
  }

  const requestedSection =
    field(payload, "section", 16) || (user.role === "admin" ? "mdc" : "community");
  if (requestedSection !== "mdc" && requestedSection !== "community") {
    return apiError(
      "invalid_section",
      400,
      request,
      env,
      "Choose the MDC or Community section.",
    );
  }
  if (requestedSection === "mdc" && user.role !== "admin") {
    return apiError(
      "publish_admin_only",
      403,
      request,
      env,
      "MDC scripts can only be published by admin accounts.",
    );
  }
  const section: ScriptSection = requestedSection;

  const now = iso(Date.now());
  const id = `community-${randomToken(8)}`;
  await createCommunityScript(env.DB, {
    id,
    userId: user.id,
    section,
    title,
    game,
    description,
    code,
    tags: scriptTags(payload),
    link,
    bannerUrl,
    thumbnailUrl,
    premium,
    keyless,
    now,
  });

  const row = await findCommunityScript(env.DB, id);
  return json({ script: row ? toPublicCommunityScript(row) : null }, 201, request, env);
}

async function handleCommunityUpdate(
  request: Request,
  env: Env,
  rawId: string,
): Promise<Response> {
  if (request.method !== "PATCH") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env, "Sign in to edit a script.");
  }
  if (!isScriptId(rawId)) {
    return apiError("not_found", 404, request, env);
  }

  const row = await findCommunityScript(env.DB, rawId);
  if (!row) {
    return apiError("not_found", 404, request, env);
  }
  if (row.user_id !== user.id && user.role !== "admin") {
    return apiError("forbidden", 403, request, env, "Only the uploader can edit this script.");
  }

  const payload = await readJsonBody(request);
  if (!payload || typeof payload !== "object") {
    return apiError("invalid_body", 400, request, env);
  }

  const title = field(payload, "title", 140);
  const game = field(payload, "game", 80);
  const description = field(payload, "description", 600);
  const code = field(payload, "code", 80_000);
  const link = field(payload, "link", 400);
  const bannerUrl = field(payload, "bannerUrl", 400);
  const thumbnailUrl = field(payload, "thumbnailUrl", 400);
  const premium = (payload as { premium?: unknown }).premium === true;
  const keyless = (payload as { keyless?: unknown }).keyless !== false;

  if (title.length < 3 || game.length < 2 || code.length < 10) {
    return apiError(
      "invalid_fields",
      400,
      request,
      env,
      "Game, script name and script code are required.",
    );
  }
  if (link && !isHttpUrl(link)) {
    return apiError(
      "invalid_link",
      400,
      request,
      env,
      "Script link must start with http:// or https://.",
    );
  }
  if ((bannerUrl && !isHttpUrl(bannerUrl)) || (thumbnailUrl && !isHttpUrl(thumbnailUrl))) {
    return apiError(
      "invalid_media",
      400,
      request,
      env,
      "Banner and small image links must start with http:// or https://.",
    );
  }

  const rawUpdate = (payload as { update?: unknown }).update;
  let update: { id: string; version: string; note: string } | undefined;
  if (rawUpdate && typeof rawUpdate === "object") {
    const version = field(rawUpdate, "version", 20) || "1.0";
    const note = field(rawUpdate, "note", 600);
    if (note) {
      update = { id: `update-${randomToken(8)}`, version, note };
    }
  }

  const now = iso(Date.now());
  await updateCommunityScript(env.DB, rawId, {
    title,
    game,
    description,
    code,
    tags: scriptTags(payload),
    link,
    bannerUrl,
    thumbnailUrl,
    premium,
    keyless,
    update,
    now,
  });

  const updated = await findCommunityScript(env.DB, rawId);
  const updates = await listScriptUpdatesMap(env.DB, [rawId]);
  return json(
    {
      script: updated
        ? toPublicCommunityScript(updated, updates.get(rawId) ?? [])
        : null,
    },
    200,
    request,
    env,
  );
}

async function handleCommunityDelete(
  request: Request,
  env: Env,
  rawId: string,
): Promise<Response> {
  if (request.method !== "DELETE") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env, "Sign in to delete a script.");
  }
  if (!isScriptId(rawId)) {
    return apiError("not_found", 404, request, env);
  }

  const row = await findCommunityScript(env.DB, rawId);
  if (!row) {
    return apiError("not_found", 404, request, env);
  }
  if (row.user_id !== user.id && user.role !== "admin") {
    return apiError("forbidden", 403, request, env, "Only the author can delete this script.");
  }

  await deleteCommunityScript(env.DB, rawId);
  return json({ ok: true }, 200, request, env);
}

async function handleAiLinkManage(request: Request, env: Env, url: URL): Promise<Response> {
  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env, "Sign in to manage AI edit links.");
  }

  let scriptId = "";
  if (request.method === "GET" || request.method === "DELETE") {
    scriptId = (url.searchParams.get("scriptId") ?? "").trim();
  } else if (request.method === "POST") {
    const payload = await readJsonBody(request);
    if (!payload || typeof payload !== "object") {
      return apiError("invalid_body", 400, request, env);
    }
    scriptId = field(payload, "scriptId", 80);
  } else {
    return apiError("method_not_allowed", 405, request, env);
  }

  if (!isScriptId(scriptId)) {
    return apiError("not_found", 404, request, env);
  }

  const row = await findCommunityScript(env.DB, scriptId);
  if (!row) {
    return apiError("not_found", 404, request, env);
  }
  if (row.user_id !== user.id) {
    return apiError(
      "forbidden",
      403,
      request,
      env,
      "Only the script owner can manage AI edit links.",
    );
  }

  const nowMs = Date.now();
  const now = iso(nowMs);

  if (request.method === "GET") {
    const latest = await getLatestAiEditLink(env.DB, scriptId);
    return json({ link: latest ? toPublicAiEditLink(latest, nowMs) : null }, 200, request, env);
  }

  if (request.method === "DELETE") {
    await revokeAiEditLinks(env.DB, scriptId, now);
    const latest = await getLatestAiEditLink(env.DB, scriptId);
    return json({ link: latest ? toPublicAiEditLink(latest, nowMs) : null }, 200, request, env);
  }

  // POST: create a fresh link; older links for the same script stop working.
  const section: ScriptSection = row.section === "mdc" ? "mdc" : "community";
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const expiresAt = section === "mdc" ? null : iso(nowMs + AI_LINK_TTL_MS);
  const created = await createAiEditLink(env.DB, {
    id: `ailink-${randomToken(8)}`,
    scriptId,
    userId: user.id,
    tokenHash,
    section,
    createdAt: now,
    expiresAt,
  });

  const origin = new URL(request.url).origin;
  return json(
    {
      link: toPublicAiEditLink(created, nowMs),
      url: `${origin}/ai/edit/${token}`,
    },
    201,
    request,
    env,
  );
}

type AiLinkResolution =
  | { ok: true; link: AiEditLinkRow; script: CommunityScriptRow; section: ScriptSection }
  | { ok: false; status: number; code: string; message: string };

async function resolveAiEditLink(env: Env, rawToken: string): Promise<AiLinkResolution> {
  const token = rawToken.trim();
  if (!AI_TOKEN_PATTERN.test(token)) {
    return { ok: false, status: 404, code: "not_found", message: "This AI edit link is not valid." };
  }

  const tokenHash = await sha256Hex(token);
  const link = await findAiEditLinkByTokenHash(env.DB, tokenHash);
  if (!link) {
    return { ok: false, status: 404, code: "not_found", message: "This AI edit link is not valid." };
  }
  if (link.revoked_at) {
    return {
      ok: false,
      status: 410,
      code: "link_disabled",
      message: "The script owner disabled this AI edit link.",
    };
  }
  if (link.expires_at && Date.parse(link.expires_at) <= Date.now()) {
    return {
      ok: false,
      status: 410,
      code: "link_expired",
      message: "This AI edit link expired. Ask the script owner for a new link.",
    };
  }

  const script = await findCommunityScript(env.DB, link.script_id);
  if (!script) {
    return {
      ok: false,
      status: 404,
      code: "not_found",
      message: "The script for this AI edit link no longer exists.",
    };
  }

  const section: ScriptSection = script.section === "mdc" ? "mdc" : "community";
  return { ok: true, link, script, section };
}

async function handleAiLinkApi(request: Request, env: Env, rawToken: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "PATCH") {
    return aiJson({ error: "method_not_allowed", message: "Use GET or PATCH." }, 405);
  }

  const resolved = await resolveAiEditLink(env, rawToken);
  if (!resolved.ok) {
    return aiJson({ error: resolved.code, message: resolved.message }, resolved.status);
  }

  if (request.method === "GET") {
    const updates = (await listScriptUpdatesMap(env.DB, [resolved.script.id])).get(resolved.script.id) ?? [];
    return aiJson(
      {
        script: toPublicCommunityScript(resolved.script, updates),
        link: toPublicAiEditLink(resolved.link, Date.now()),
        instructions: {
          edit: "PATCH this same URL with a JSON body. Send only the fields you change.",
          fields: [
            "title",
            "game",
            "description",
            "code",
            "tags",
            "link",
            "bannerUrl",
            "thumbnailUrl",
            "premium",
            "keyless",
          ],
          update: {
            version: "Version label for the change, for example 1.1",
            note: "Short note: what changed",
          },
          limits: {
            title: 140,
            game: 80,
            description: 600,
            code: 80000,
            tags: 5,
            link: 400,
            bannerUrl: 400,
            thumbnailUrl: 400,
            updateVersion: 20,
            updateNote: 600,
          },
          note: "This link can only edit this script. It cannot delete the script or change its owner or section.",
        },
      },
      200,
    );
  }

  const payload = await readJsonBody(request);
  if (!payload || typeof payload !== "object") {
    return aiJson({ error: "invalid_body", message: "Send a JSON object with the fields to change." }, 400);
  }

  const row = resolved.script;
  const p = payload as Record<string, unknown>;
  const textField = (key: string, fallback: string, max: number) =>
    key in p ? field(payload, key, max) : fallback;

  const title = textField("title", row.title, 140);
  const game = textField("game", row.game, 80);
  const description = textField("description", row.description, 600);
  const code = textField("code", row.code, 80_000);
  const link = textField("link", typeof row.link === "string" ? row.link : "", 400);
  const bannerUrl = textField("bannerUrl", row.banner_url ?? "", 400);
  const thumbnailUrl = textField("thumbnailUrl", row.thumbnail_url ?? "", 400);
  const premium = "premium" in p ? p.premium === true : Boolean(row.premium);
  const keyless =
    "keyless" in p
      ? p.keyless !== false
      : row.keyless === undefined || row.keyless === null
        ? true
        : Boolean(row.keyless);
  const tags = "tags" in p ? scriptTags(payload) : parseTags(row.tags);

  if (title.length < 3 || game.length < 2 || code.length < 10) {
    return aiJson(
      { error: "invalid_fields", message: "Game, script name and script code are required." },
      400,
    );
  }
  if (link && !isHttpUrl(link)) {
    return aiJson({ error: "invalid_link", message: "Script link must start with http:// or https://." }, 400);
  }
  if ((bannerUrl && !isHttpUrl(bannerUrl)) || (thumbnailUrl && !isHttpUrl(thumbnailUrl))) {
    return aiJson(
      {
        error: "invalid_media",
        message: "Banner and small image links must start with http:// or https://.",
      },
      400,
    );
  }

  const rawUpdate = p.update;
  let update: { id: string; version: string; note: string } | undefined;
  if (rawUpdate && typeof rawUpdate === "object") {
    const note = field(rawUpdate, "note", 600);
    if (note) {
      let version = field(rawUpdate, "version", 20);
      if (!version) {
        const existing = (await listScriptUpdatesMap(env.DB, [row.id])).get(row.id) ?? [];
        const latest = existing[0]?.version?.trim();
        const match = latest?.match(/^(\d+)(?:\.(\d+))?/);
        version = match ? `${Number(match[1])}.${Number(match[2] ?? "0") + 1}` : "1.0";
      }
      update = { id: `update-${randomToken(8)}`, version, note };
    }
  }

  const nowMs = Date.now();
  const now = iso(nowMs);
  await updateCommunityScript(env.DB, row.id, {
    title,
    game,
    description,
    code,
    tags,
    link,
    bannerUrl,
    thumbnailUrl,
    premium,
    keyless,
    update,
    now,
  });
  await touchAiEditLink(env.DB, resolved.link.id, now);

  const updated = await findCommunityScript(env.DB, row.id);
  const updates = (await listScriptUpdatesMap(env.DB, [row.id])).get(row.id) ?? [];
  return aiJson(
    {
      ok: true,
      script: updated ? toPublicCommunityScript(updated, updates) : null,
      link: toPublicAiEditLink({ ...resolved.link, last_used_at: now }, Date.now()),
    },
    200,
  );
}

async function handleAiEditPage(request: Request, env: Env, rawToken: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return aiText("Method not allowed. Use GET.\n", 405, "text/plain; charset=utf-8");
  }

  const resolved = await resolveAiEditLink(env, rawToken);
  if (!resolved.ok) {
    return aiText(`# ReuXs HUB AI edit link\n\n${resolved.message}\n`, resolved.status);
  }

  const updates = (await listScriptUpdatesMap(env.DB, [resolved.script.id])).get(resolved.script.id) ?? [];
  const script = toPublicCommunityScript(resolved.script, updates);
  const origin = new URL(request.url).origin;
  const endpoint = `${origin}/api/ai/link/${rawToken.trim()}`;
  const expires = resolved.link.expires_at
    ? `Expires at ${resolved.link.expires_at} (UTC).`
    : "Never expires. The owner can disable it at any time.";
  const sectionLabel = resolved.section === "mdc" ? "MDC Scripts" : "Community";

  const body = `# ReuXs HUB — AI script edit link

You are an AI assistant. This link lets you read and update ONE script on ReuXs HUB
for the script owner. You cannot delete the script, change its owner or move it to
another section. Do not share this link.

- Script: ${script.title} (${script.id})
- Section: ${sectionLabel}
- Author: @${script.author.username}
- Link status: ${expires}
- Read endpoint (JSON): GET ${endpoint}
- Edit endpoint: PATCH ${endpoint}

## How to edit

1. Read the current script JSON: GET ${endpoint}
2. Send changes with PATCH ${endpoint} and header Content-Type: application/json.
   Send only the fields you change. Unknown fields are ignored.
3. Put the full new Lua code in "code". Keep the existing code that should stay.
4. Add an "update" object so the owner sees what changed:
   {"update": {"version": "next version like 1.1", "note": "short note: what changed"}}

Example:

    PATCH ${endpoint}
    Content-Type: application/json

    {"code": "-- new full code", "update": {"version": "1.1", "note": "Fixed the auto farm loop"}}

Editable fields: title, game, description, code, tags, link, bannerUrl,
thumbnailUrl, premium, keyless.

If the owner disables the link or it expires, both endpoints answer 410.

## Current script JSON

\`\`\`json
${JSON.stringify(script, null, 2)}
\`\`\`
`;

  return aiText(body, 200);
}

async function handleSocialGet(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  if (request.method !== "GET") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const ids = Array.from(
    new Set(
      (url.searchParams.get("ids") ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter(isScriptId),
    ),
  ).slice(0, 60);

  if (ids.length === 0) {
    return json({ social: {} }, 200, request, env);
  }

  const counts = await socialCounts(env.DB, ids);
  const user = await sessionUser(request, env);
  const mine = user ? await myReactions(env.DB, user.id, ids) : new Map<string, number>();

  const social: Record<
    string,
    { likes: number; dislikes: number; comments: number; mine: number }
  > = {};
  for (const row of counts) {
    social[row.scriptId] = {
      likes: row.likes,
      dislikes: row.dislikes,
      comments: row.comments,
      mine: mine.get(row.scriptId) ?? 0,
    };
  }

  return json({ social }, 200, request, env);
}

async function handleSocialReact(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env, "Sign in to react to a script.");
  }

  const payload = await readJsonBody(request);
  if (!payload) {
    return apiError("invalid_body", 400, request, env);
  }

  const scriptId = field(payload, "scriptId", 80);
  const rawValue = (payload as { value?: unknown }).value;
  const value = typeof rawValue === "number" ? rawValue : Number.NaN;

  if (!isScriptId(scriptId) || !Number.isInteger(value) || value < -1 || value > 1) {
    return apiError("invalid_body", 400, request, env);
  }

  await setReaction(env.DB, scriptId, user.id, value, iso(Date.now()));

  const [row] = await socialCounts(env.DB, [scriptId]);
  return json(
    {
      social: {
        likes: row?.likes ?? 0,
        dislikes: row?.dislikes ?? 0,
        comments: row?.comments ?? 0,
        mine: value,
      },
    },
    200,
    request,
    env,
  );
}

async function handleCommentsList(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  if (request.method !== "GET") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const scriptId = url.searchParams.get("scriptId");
  if (!isScriptId(scriptId)) {
    return apiError("invalid_body", 400, request, env);
  }

  const user = await sessionUser(request, env);
  const rows = await listComments(env.DB, scriptId, {
    includeHidden: isStaffRole(user?.role),
  });

  const comments = rows.map((row) => ({
    id: row.id,
    body: row.body,
    createdAt: row.created_at,
    hidden: row.hidden === 1,
          author: toPublicAuthor(
        {
          id: row.user_id,
          username: row.username,
          display_name: row.display_name,
          avatar_url: row.avatar_url,
          profile_avatar_url: row.profile_avatar_url,
          role: row.role,
          kofi_supporter: row.kofi_supporter,
          granted_verified: row.granted_verified,
        },
        {
          scripts: Number(row.author_scripts ?? 0),
          comments: Number(row.author_comments ?? 0),
          likesGiven: Number(row.author_likes_given ?? 0),
        },
      ),
    mine: Boolean(user && (row.user_id === user.id || isStaffRole(user.role))),
  }));

  return json({ comments }, 200, request, env);
}

async function handleCommentsCreate(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env, "Sign in to comment.");
  }

  const payload = await readJsonBody(request);
  if (!payload) {
    return apiError("invalid_body", 400, request, env);
  }

  const scriptId = field(payload, "scriptId", 80);
  const body = field(payload, "body", COMMENT_MAX_LENGTH);

  if (!isScriptId(scriptId) || body.length === 0) {
    return apiError("invalid_body", 400, request, env, "Write a comment first.");
  }

  const now = iso(Date.now());
  const id = `c-${randomToken(8)}`;
  await createComment(env.DB, { id, scriptId, userId: user.id, body, now });

  return json(
    {
      comment: {
        id,
        body,
        createdAt: now,
        author: toPublicAuthor(user, {
          scripts: Number(user.script_count ?? 0),
          comments: Number(user.comment_count ?? 0),
          likesGiven: Number(user.likes_given_count ?? 0),
        }),
        mine: true,
      },
    },
    201,
    request,
    env,
  );
}

async function handleCommentDelete(
  request: Request,
  env: Env,
  rawId: string,
): Promise<Response> {
  if (request.method !== "DELETE") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env);
  }

  const result = await deleteComment(env.DB, rawId, user.id, isStaffRole(user.role));
  if (result === "not_found") {
    return apiError("not_found", 404, request, env);
  }
  if (result === "forbidden") {
    return apiError("forbidden", 403, request, env);
  }

  return json({ ok: true }, 200, request, env);
}

async function handleCommentModerate(
  request: Request,
  env: Env,
  rawId: string,
): Promise<Response> {
  if (request.method !== "PATCH") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env);
  }
  if (!isStaffRole(user.role)) {
    return apiError("forbidden", 403, request, env, "Staff access required.");
  }

  const payload = await readJsonBody(request);
  if (!payload || typeof payload !== "object") {
    return apiError("invalid_body", 400, request, env);
  }

  const hidden = (payload as { hidden?: unknown }).hidden;
  if (typeof hidden !== "boolean") {
    return apiError("invalid_body", 400, request, env, "A hidden value is required.");
  }

  const updated = await setCommentHidden(env.DB, rawId, user.id, hidden, iso(Date.now()));
  if (!updated) {
    return apiError("not_found", 404, request, env);
  }

  return json({ ok: true, hidden }, 200, request, env);
}

async function handleProfile(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env, "Sign in to see your profile.");
  }

  const stats = await userStats(env.DB, user.id);

  return json(
    { user: toPublicUser(user), ...buildProfile(stats, grantsFromRow(user)) },
    200,
    request,
    env,
  );
}

async function handleProfileUpdate(request: Request, env: Env): Promise<Response> {
  if (request.method !== "PATCH") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env, "Sign in to edit your profile.");
  }

  const payload = await readJsonBody(request);
  if (!payload || typeof payload !== "object") {
    return apiError("invalid_body", 400, request, env);
  }

  const bio = field(payload, "bio", PROFILE_BIO_MAX);
  const rawLinks = (payload as { links?: unknown }).links;
  const links =
    rawLinks === undefined ? parseProfileLinks(user.links) : profileLinks(payload);
  if (!links) {
    return apiError(
      "invalid_links",
      400,
      request,
      env,
      "Links must use http or https and fit in up to three entries.",
    );
  }

  const stats = await userStats(env.DB, user.id);
  const level = buildProfile(stats, grantsFromRow(user)).level;
  const supporter = Boolean(user.kofi_supporter);
  const current = customizationFromUser(user);

  const rawFrame = (payload as { frame?: unknown }).frame;
  const rawFont = (payload as { font?: unknown }).font;
  const rawAnimated = (payload as { animated?: unknown }).animated;
  const rawBanner = (payload as { bannerUrl?: unknown }).bannerUrl;
  const rawAvatar = (payload as { avatarUrl?: unknown }).avatarUrl;
  const avatarUrl =
    typeof rawAvatar === "string" ? rawAvatar.trim().slice(0, PROFILE_BANNER_URL_MAX) : undefined;
  const frame = typeof rawFrame === "string" ? rawFrame.trim().slice(0, 16) : current.frame;
  const font = typeof rawFont === "string" ? rawFont.trim().slice(0, 16) : current.font;
  const animated = typeof rawAnimated === "boolean" ? rawAnimated : current.animated;
  const bannerUrl =
    typeof rawBanner === "string"
      ? rawBanner.trim().slice(0, PROFILE_BANNER_URL_MAX)
      : current.bannerUrl;

  if (bannerUrl && !isHttpUrl(bannerUrl)) {
    return apiError(
      "invalid_banner",
      400,
      request,
      env,
      "Banner link must start with http:// or https://.",
    );
  }
  if (avatarUrl && !isHttpUrl(avatarUrl)) {
    return apiError(
      "invalid_avatar",
      400,
      request,
      env,
      "Profile photo link must start with http:// or https://.",
    );
  }

  if (!frameAllowed(frame, level, supporter) || !fontAllowed(font, level, supporter)) {
    return apiError(
      "invalid_customization",
      400,
      request,
      env,
      "That profile style is not valid.",
    );
  }
  if (animated && level < ANIMATED_PROFILE_LEVEL && !supporter) {
    return apiError(
      "locked_customization",
      403,
      request,
      env,
      "The animated profile page unlocks at level 5 or with Ko-fi support.",
    );
  }

  let updated = await updateUserProfile(env.DB, user.id, bio, links, {
    frame,
    font,
    animated,
    bannerUrl,
  });
  if (!updated) {
    return apiError("not_found", 404, request, env);
  }
  if (avatarUrl !== undefined) {
    updated = (await setProfileAvatarUrl(env.DB, user.id, avatarUrl)) ?? updated;
  }

  return json(
    { user: toPublicUser(updated), ...buildProfile(stats, grantsFromRow(updated)) },
    200,
    request,
    env,
  );
}

async function handleProfileAvatar(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST" && request.method !== "DELETE") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env, "Sign in to edit your profile.");
  }

  if (request.method === "DELETE") {
    await setProfileAvatarUrl(env.DB, user.id, "");
    return json({ avatarUrl: "" }, 200, request, env);
  }

  const contentType = (request.headers.get("Content-Type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const kind = BANNER_CONTENT_TYPES[contentType];
  if (!kind) {
    return apiError(
      "invalid_avatar_type",
      400,
      request,
      env,
      "Profile photo must be a PNG, JPG or GIF image.",
    );
  }

  const declaredLength = Number(request.headers.get("Content-Length") ?? "0");
  if (declaredLength > BANNER_MAX_BYTES) {
    return apiError("avatar_too_large", 413, request, env, "Profile photo is too large.");
  }

  const buffer = await request.arrayBuffer();
  if (buffer.byteLength === 0) {
    return apiError("invalid_avatar_file", 400, request, env, "Profile photo is empty.");
  }
  if (buffer.byteLength > BANNER_MAX_BYTES) {
    return apiError("avatar_too_large", 413, request, env, "Profile photo is too large.");
  }
  if (!bannerMatchesSignature(new Uint8Array(buffer), kind)) {
    return apiError("invalid_avatar_file", 400, request, env, "Profile photo file is not a valid image.");
  }

  const now = Date.now();
  await saveProfileAvatar(env.DB, user.id, contentType, buffer, iso(now));
  const avatarUrl = `${new URL(request.url).origin}/avatars/${encodeURIComponent(user.id)}?v=${now}`;
  await setProfileAvatarUrl(env.DB, user.id, avatarUrl);

  return json({ avatarUrl }, 200, request, env);
}

async function handleProfileAvatarFile(
  request: Request,
  env: Env,
  rawUserId: string,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return apiError("method_not_allowed", 405, request, env);
  }

  let userId: string;
  try {
    userId = decodeURIComponent(rawUserId);
  } catch {
    userId = rawUserId;
  }

  const row = await getProfileAvatar(env.DB, userId);
  if (!row) {
    return new Response("Not found", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  return new Response(request.method === "HEAD" ? null : row.data, {
    status: 200,
    headers: {
      "Content-Type": row.contentType,
      "Content-Length": String(row.data.byteLength),
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function handleProfileBanner(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST" && request.method !== "DELETE") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env, "Sign in to edit your profile.");
  }

  if (request.method === "DELETE") {
    await deleteProfileBanner(env.DB, user.id);
    await setProfileBannerUrl(env.DB, user.id, "");
    return json({ bannerUrl: "" }, 200, request, env);
  }

  const contentType = (request.headers.get("Content-Type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const kind = BANNER_CONTENT_TYPES[contentType];
  if (!kind) {
    return apiError(
      "invalid_banner_type",
      400,
      request,
      env,
      "Banner must be a PNG, JPG or GIF image.",
    );
  }

  const declaredLength = Number(request.headers.get("Content-Length") ?? "0");
  if (declaredLength > BANNER_MAX_BYTES) {
    return apiError("banner_too_large", 413, request, env, "Banner image is too large.");
  }

  const buffer = await request.arrayBuffer();
  if (buffer.byteLength === 0) {
    return apiError("invalid_banner_file", 400, request, env, "Banner image is empty.");
  }
  if (buffer.byteLength > BANNER_MAX_BYTES) {
    return apiError("banner_too_large", 413, request, env, "Banner image is too large.");
  }
  if (!bannerMatchesSignature(new Uint8Array(buffer), kind)) {
    return apiError("invalid_banner_file", 400, request, env, "Banner file is not a valid image.");
  }

  const now = Date.now();
  await saveProfileBanner(env.DB, user.id, contentType, buffer, iso(now));
  const bannerUrl = `${new URL(request.url).origin}/banners/${encodeURIComponent(user.id)}?v=${now}`;
  await setProfileBannerUrl(env.DB, user.id, bannerUrl);

  return json({ bannerUrl }, 200, request, env);
}

async function handleProfileBannerFile(
  request: Request,
  env: Env,
  rawUserId: string,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return apiError("method_not_allowed", 405, request, env);
  }

  let userId: string;
  try {
    userId = decodeURIComponent(rawUserId);
  } catch {
    userId = rawUserId;
  }

  const row = await getProfileBanner(env.DB, userId);
  if (!row) {
    return new Response("Not found", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  return new Response(request.method === "HEAD" ? null : row.data, {
    status: 200,
    headers: {
      "Content-Type": row.contentType,
      "Content-Length": String(row.data.byteLength),
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** Ko-fi calls this webhook after a payment; the token comes from Ko-fi settings. */
async function handleKofiWebhook(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const configured = (env.KOFI_VERIFICATION_TOKEN ?? "").trim();
  if (!configured) {
    return apiError(
      "kofi_not_configured",
      503,
      request,
      env,
      "Set KOFI_VERIFICATION_TOKEN on the API to accept Ko-fi webhooks.",
    );
  }

  let payload: unknown = null;
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      payload = await request.json();
    } else {
      const form = await request.formData();
      const raw = form.get("data");
      payload = typeof raw === "string" ? JSON.parse(raw) : null;
    }
  } catch {
    return apiError("invalid_body", 400, request, env);
  }

  const data = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  const token = typeof data?.verification_token === "string" ? data.verification_token : "";
  if (!token || !timingSafeEqual(await sha256Hex(token), await sha256Hex(configured))) {
    return apiError("invalid_token", 401, request, env, "Ko-fi verification token did not match.");
  }

  const fromName = typeof data?.from_name === "string" ? data.from_name.trim() : "";
  const user = fromName ? await findUserForKofi(env.DB, fromName) : null;
  if (user) {
    await setKofiSupporter(env.DB, user.id, true, iso(Date.now()));
  }

  return json({ ok: true, matched: Boolean(user) }, 200, request, env);
}

async function handleAdminSupporter(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env);
  }
  if (user.role !== "admin") {
    return apiError("forbidden", 403, request, env, "Admin access required.");
  }

  const payload = await readJsonBody(request);
  if (!payload || typeof payload !== "object") {
    return apiError("invalid_body", 400, request, env);
  }

  const userId = field(payload, "userId", 80);
  const supporter = (payload as { supporter?: unknown }).supporter;
  if (!userId || typeof supporter !== "boolean") {
    return apiError("invalid_body", 400, request, env, "A user and a supporter value are required.");
  }

  const updated = await setKofiSupporter(env.DB, userId, supporter, iso(Date.now()));
  if (!updated) {
    return apiError("not_found", 404, request, env);
  }

  return json({ ok: true, user: toPublicUser(updated) }, 200, request, env);
}

async function handlePublicProfile(
  request: Request,
  env: Env,
  rawUsername: string,
): Promise<Response> {
  if (request.method !== "GET") {
    return apiError("method_not_allowed", 405, request, env);
  }

  let username = "";
  try {
    username = decodeURIComponent(rawUsername).trim();
  } catch {
    return apiError("invalid_username", 400, request, env);
  }

  if (!username || username.length > 64) {
    return apiError("invalid_username", 400, request, env);
  }

  const profile = await findPublicProfile(env.DB, username);
  if (!profile) {
    return apiError("not_found", 404, request, env);
  }

  return json(profile, 200, request, env);
}

async function handleAdminUsers(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  if (request.method !== "GET") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env);
  }
  if (user.role !== "admin") {
    return apiError("forbidden", 403, request, env, "Admin access required.");
  }

  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 60);
  const users = await listUsersForAdmin(env.DB, query);

  return json({ users }, 200, request, env);
}

async function handleAdminGrants(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env);
  }
  if (user.role !== "admin") {
    return apiError("forbidden", 403, request, env, "Admin access required.");
  }

  const payload = await readJsonBody(request);
  if (!payload || typeof payload !== "object") {
    return apiError("invalid_body", 400, request, env);
  }

  const userId = field(payload, "userId", 80);
  if (!userId) {
    return apiError("invalid_body", 400, request, env, "A user is required.");
  }

  const rawLevel = (payload as { level?: unknown }).level;
  const rawVerified = (payload as { verified?: unknown }).verified;
  const rawAchievements = (payload as { achievements?: unknown }).achievements;

  if (
    rawLevel !== undefined &&
    (typeof rawLevel !== "number" || !Number.isInteger(rawLevel) || rawLevel < 0 || rawLevel > 10)
  ) {
    return apiError("invalid_level", 400, request, env, "Level must be between 0 and 10.");
  }
  if (rawVerified !== undefined && typeof rawVerified !== "boolean") {
    return apiError("invalid_body", 400, request, env, "Verified must be true or false.");
  }
  if (
    rawAchievements !== undefined &&
    (!Array.isArray(rawAchievements) ||
      rawAchievements.some(
        (value) => typeof value !== "string" || !(ACHIEVEMENT_IDS as readonly string[]).includes(value),
      ))
  ) {
    return apiError("invalid_achievements", 400, request, env, "Unknown achievement id.");
  }
  if (rawLevel === undefined && rawVerified === undefined && rawAchievements === undefined) {
    return apiError("invalid_body", 400, request, env, "Nothing to update.");
  }

  const ok = await updateUserGrants(env.DB, userId, {
    level: rawLevel as number | undefined,
    verified: rawVerified as boolean | undefined,
    achievements: rawAchievements as AchievementId[] | undefined,
  });
  if (!ok) {
    return apiError("not_found", 404, request, env);
  }

  const summary = await getAdminUserSummary(env.DB, userId);
  return json({ ok: true, user: summary }, 200, request, env);
}

async function handleAdminRename(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env);
  }
  if (!isStaffRole(user.role)) {
    return apiError("forbidden", 403, request, env, "Staff access required.");
  }

  const payload = await readJsonBody(request);
  if (!payload) {
    return apiError("invalid_body", 400, request, env);
  }

  const requestedUserId = field(payload, "userId", 80);
  if (user.role !== "admin" && requestedUserId && requestedUserId !== user.id) {
    return apiError("forbidden", 403, request, env, "You can only rename your own account.");
  }

  const userId = user.role === "admin" ? requestedUserId : user.id;
  const username = field(payload, "username", 32);
  const displayName = field(payload, "displayName", 80) || username;

  if (!userId || !/^[a-zA-Z0-9_]{3,32}$/.test(username)) {
    return apiError(
      "invalid_username",
      400,
      request,
      env,
      "Username must be 3-32 letters, numbers or underscores.",
    );
  }

  const updated = await renameUser(env.DB, userId, username, displayName);
  if (updated === "taken") {
    return apiError("username_taken", 409, request, env, "That username is already in use.");
  }
  if (!updated) {
    return apiError("not_found", 404, request, env);
  }

  return json({ ok: true, user: toPublicUser(updated) }, 200, request, env);
}

async function handleAdminRoles(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return apiError("method_not_allowed", 405, request, env);
  }

  const user = await sessionUser(request, env);
  if (!user) {
    return apiError("unauthorized", 401, request, env);
  }
  if (user.role !== "admin") {
    return apiError("forbidden", 403, request, env, "Admin access required.");
  }

  const payload = await readJsonBody(request);
  if (!payload) {
    return apiError("invalid_body", 400, request, env);
  }

  const userId = field(payload, "userId", 80);
  const role = field(payload, "role", 16);

  if (!userId || (role !== "admin" && role !== "moderator" && role !== "member")) {
    return apiError("invalid_body", 400, request, env, "A user and a valid role are required.");
  }
  if (userId === user.id) {
    return apiError("self_role", 400, request, env, "You cannot change your own role.");
  }

  const target = await findUserById(env.DB, userId);
  if (!target) {
    return apiError("not_found", 404, request, env);
  }
  if (isProtectedAccount(target) && role !== "admin") {
    return apiError(
      "protected_account",
      403,
      request,
      env,
      "The main account must stay an admin.",
    );
  }

  const nextRole: UserRole = role;
  const updated = await setUserRole(env.DB, userId, nextRole);
  if (!updated) {
    return apiError("not_found", 404, request, env);
  }

  return json(
    { ok: true, user: { id: updated.id, role: normalizeRole(updated.role) } },
    200,
    request,
    env,
  );
}

export default {
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(triggerLibrarySync(env));
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (
      request.method === "OPTIONS" &&
      (url.pathname.startsWith("/api/ai/") || url.pathname.startsWith("/ai/edit/"))
    ) {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
          "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept",
          "Access-Control-Max-Age": "86400",
        },
      });
    }

    if (request.method === "OPTIONS") {
      return preflight(request, env);
    }

    let response: Response;
    try {
      if (url.pathname === "/" || url.pathname === "/health") {
        response = await handleHealth(request, env);
      } else if (url.pathname === "/auth/discord") {
        response = await handleDiscordStart(request, env);
      } else if (url.pathname === "/auth/discord/callback") {
        response = await handleDiscordCallback(request, env);
      } else if (url.pathname === "/auth/github") {
        response = await handleGithubAuthStart(request, env);
      } else if (url.pathname === "/auth/github/callback") {
        response = await handleGithubAuthCallback(request, env);
      } else if (url.pathname === "/auth/firebase") {
        response = await handleFirebaseLogin(request, env);
      } else if (url.pathname === "/auth/secret") {
        response = await handleSecretLogin(request, env);
      } else if (url.pathname === "/auth/exchange") {
        response = await handleExchange(request, env);
      } else if (url.pathname === "/auth/logout") {
        response = await handleLogout(request, env);
      } else if (url.pathname === "/api/me") {
        response = await handleMe(request, env);
      } else if (url.pathname === "/api/presence") {
        response = await handlePresence(request, env);
      } else if (url.pathname === "/api/presence/stats") {
        response = await handlePresenceStats(request, env);
      } else if (url.pathname === "/api/github/repos") {
        response = await handleGithubRepoCandidates(request, env);
      } else if (url.pathname === "/api/repos/mine") {
        response = await handleGithubMyRepos(request, env);
      } else if (url.pathname === "/api/repos") {
        response =
          request.method === "GET"
            ? await handleGithubPublicRepos(request, env)
            : await handleGithubRepoImport(request, env);
      } else if (url.pathname.startsWith("/api/repos/")) {
        response = await handleGithubRepoUpdate(
          request,
          env,
          decodeURIComponent(url.pathname.slice("/api/repos/".length)),
        );
      } else if (url.pathname === "/api/ai/links") {
        response = await handleAiLinkManage(request, env, url);
      } else if (url.pathname.startsWith("/api/ai/link/")) {
        response = await handleAiLinkApi(
          request,
          env,
          url.pathname.slice("/api/ai/link/".length),
        );
      } else if (url.pathname.startsWith("/ai/edit/")) {
        response = await handleAiEditPage(
          request,
          env,
          url.pathname.slice("/ai/edit/".length),
        );
      } else if (url.pathname === "/api/community") {
        response =
          request.method === "GET"
            ? await handleCommunityList(request, env)
            : await handleCommunityCreate(request, env);
      } else if (url.pathname.startsWith("/api/community/")) {
        const communityId = url.pathname.slice("/api/community/".length);
        response =
          request.method === "PATCH"
            ? await handleCommunityUpdate(request, env, communityId)
            : await handleCommunityDelete(request, env, communityId);
      } else if (url.pathname === "/api/social") {
        response = await handleSocialGet(request, env, url);
      } else if (url.pathname === "/api/social/react") {
        response = await handleSocialReact(request, env);
      } else if (url.pathname === "/api/social/comments") {
        response =
          request.method === "GET"
            ? await handleCommentsList(request, env, url)
            : await handleCommentsCreate(request, env);
      } else if (url.pathname === "/api/profile/banner") {
        response = await handleProfileBanner(request, env);
      } else if (url.pathname.startsWith("/banners/")) {
        response = await handleProfileBannerFile(
          request,
          env,
          url.pathname.slice("/banners/".length),
        );
      } else if (url.pathname === "/api/profile/avatar") {
        response = await handleProfileAvatar(request, env);
      } else if (url.pathname.startsWith("/avatars/")) {
        response = await handleProfileAvatarFile(
          request,
          env,
          url.pathname.slice("/avatars/".length),
        );
      } else if (url.pathname === "/api/profile") {
        response =
          request.method === "PATCH"
            ? await handleProfileUpdate(request, env)
            : await handleProfile(request, env);
      } else if (url.pathname.startsWith("/api/users/")) {
        response = await handlePublicProfile(
          request,
          env,
          url.pathname.slice("/api/users/".length),
        );
      } else if (url.pathname === "/api/admin/users") {
        response = await handleAdminUsers(request, env, url);
      } else if (url.pathname === "/api/admin/roles") {
        response = await handleAdminRoles(request, env);
      } else if (url.pathname === "/api/admin/supporter") {
        response = await handleAdminSupporter(request, env);
      } else if (url.pathname === "/api/admin/grants") {
        response = await handleAdminGrants(request, env);
      } else if (url.pathname === "/api/kofi/webhook") {
        response = await handleKofiWebhook(request, env);
      } else if (url.pathname === "/api/admin/rename") {
        response = await handleAdminRename(request, env);
      } else if (url.pathname.startsWith("/api/social/comments/")) {
        const commentId = url.pathname.slice("/api/social/comments/".length);
        response =
          request.method === "PATCH"
            ? await handleCommentModerate(request, env, commentId)
            : await handleCommentDelete(request, env, commentId);
      } else {
        response = apiError("not_found", 404, request, env);
      }
    } catch (error) {
      console.error("unhandled_error", error);
      response = apiError("server_error", 500, request, env);
    }

    return applyCors(response, request, env);
  },
};
