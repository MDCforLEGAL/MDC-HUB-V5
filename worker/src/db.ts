export type UserRole = "admin" | "moderator" | "member";

/** The owner account can never be demoted from admin. */
export const PROTECTED_USERNAME = "mudacher";
export const PROTECTED_USER_ID = "discord:1213116842521137205";

export function isProtectedAccount(row: Pick<UserRow, "id" | "username">): boolean {
  return row.id === PROTECTED_USER_ID || row.username.toLowerCase() === PROTECTED_USERNAME;
}

export function normalizeRole(value: string | null | undefined): UserRole {
  if (value === "admin") return "admin";
  if (value === "moderator") return "moderator";
  return "member";
}

export interface UserRow {
  id: string;
  provider: string;
  provider_id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  role: string;
  bio?: string | null;
  links?: string | null;
  profile_frame?: string | null;
  profile_font?: string | null;
  profile_animated?: number | null;
  profile_banner_url?: string | null;
  profile_avatar_url?: string | null;
  kofi_supporter?: number | null;
  kofi_since?: string | null;
  granted_level?: number | null;
  granted_verified?: number | null;
  granted_achievements?: string | null;
  github_login?: string | null;
  created_at: string;
  last_login_at: string;
}

export interface VerificationStats {
  scripts: number;
  comments: number;
  likesGiven: number;
}

export interface UserStats extends VerificationStats {
  dislikesGiven: number;
  likesReceived: number;
}

/** Blue check: 20 published scripts, 5 comments and 5 likes given. */
export const VERIFICATION_REQUIREMENTS = {
  scripts: 20,
  comments: 5,
  likesGiven: 5,
} as const;

export interface ProfileLink {
  label: string;
  url: string;
}

export interface ProfileCustomization {
  frame: string;
  font: string;
  animated: boolean;
  bannerUrl: string;
}

export interface PublicUser {
  id: string;
  provider: "discord" | "google" | "github";
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: UserRole;
  createdAt: string;
  verified: boolean;
  supporter: boolean;
  bio: string;
  links: ProfileLink[];
  customization: ProfileCustomization;
  githubLogin?: string;
  scripts: number;
  comments: number;
  likesGiven: number;
}

/** Parses the JSON link list stored on a user row. Invalid entries are ignored. */
export function parseProfileLinks(value: string | null | undefined): ProfileLink[] {
  if (!value) return [];

  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];

    return parsed
      .filter(
        (item): item is { label?: unknown; url?: unknown } =>
          typeof item === "object" && item !== null,
      )
      .map((item) => ({
        label: typeof item.label === "string" ? item.label.trim().slice(0, 28) : "",
        url: typeof item.url === "string" ? item.url.trim().slice(0, 240) : "",
      }))
      .filter((item) => item.url.length > 0)
      .slice(0, 3);
  } catch {
    return [];
  }
}

export function isVerifiedAuthor(stats: VerificationStats): boolean {
  return (
    stats.scripts >= VERIFICATION_REQUIREMENTS.scripts &&
    stats.comments >= VERIFICATION_REQUIREMENTS.comments &&
    stats.likesGiven >= VERIFICATION_REQUIREMENTS.likesGiven
  );
}

/** Uses the custom profile photo when set, otherwise the sign-in provider photo. */
export function effectiveAvatarUrl(row: {
  avatar_url: string | null;
  profile_avatar_url?: string | null;
}): string | null {
  return typeof row.profile_avatar_url === "string" && row.profile_avatar_url
    ? row.profile_avatar_url
    : row.avatar_url;
}

export function toPublicUser(
  row: UserRow & {
    script_count?: number;
    comment_count?: number;
    likes_given_count?: number;
  },
): PublicUser {
  const stats: VerificationStats = {
    scripts: Number(row.script_count ?? 0),
    comments: Number(row.comment_count ?? 0),
    likesGiven: Number(row.likes_given_count ?? 0),
  };

  return {
    id: row.id,
    provider:
      row.provider === "google" || row.provider === "github" ? row.provider : "discord",
    username: row.username,
    displayName: row.display_name || row.username,
    avatarUrl: effectiveAvatarUrl(row),
    role: normalizeRole(row.role),
    createdAt: row.created_at,
    verified: Boolean(row.granted_verified) || isVerifiedAuthor(stats),
    supporter: Boolean(row.kofi_supporter),
    bio: typeof row.bio === "string" ? row.bio.slice(0, 180) : "",
    links: parseProfileLinks(row.links),
    customization: {
      frame: typeof row.profile_frame === "string" ? row.profile_frame : "",
      font: typeof row.profile_font === "string" ? row.profile_font : "",
      animated: Boolean(row.profile_animated),
      bannerUrl: typeof row.profile_banner_url === "string" ? row.profile_banner_url : "",
    },
    githubLogin: row.github_login ?? undefined,
    ...stats,
  };
}

export interface OAuthIdentity {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
}

export type DiscordIdentity = OAuthIdentity;

export async function upsertDiscordUser(
  db: D1Database,
  identity: DiscordIdentity,
  role: UserRole,
  now: string,
): Promise<UserRow> {
  const row = await db
    .prepare(
      `INSERT INTO users
         (id, provider, provider_id, username, display_name, avatar_url, role, created_at, last_login_at)
       VALUES (?, 'discord', ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         username = excluded.username,
         display_name = excluded.display_name,
         avatar_url = excluded.avatar_url,
         last_login_at = excluded.last_login_at,
         role = CASE WHEN excluded.role = 'admin' THEN 'admin' ELSE users.role END
       RETURNING *`,
    )
    .bind(
      `discord:${identity.id}`,
      identity.id,
      identity.username,
      identity.displayName,
      identity.avatarUrl,
      role,
      now,
      now,
    )
    .first<UserRow>();

  if (!row) throw new Error("user_upsert_failed");
  return row;
}

/** Keeps a provider account's original username, or finds a free one. */
export async function uniqueOAuthUsername(
  db: D1Database,
  provider: string,
  providerId: string,
  preferred: string,
): Promise<string> {
  const existing = await db
    .prepare("SELECT username FROM users WHERE provider = ? AND provider_id = ?")
    .bind(provider, providerId)
    .first<{ username: string }>();
  if (existing?.username) return existing.username;

  const base =
    preferred
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, "")
      .slice(0, 24) || `${provider}_${providerId.slice(0, 8)}`;

  for (let index = 0; index < 30; index += 1) {
    const candidate = index === 0 ? base : `${base}${index}`;
    const taken = await db
      .prepare("SELECT 1 AS found FROM users WHERE lower(username) = lower(?) LIMIT 1")
      .bind(candidate)
      .first<{ found: number }>();
    if (!taken) return candidate;
  }

  return `${base}_${Date.now().toString(36).slice(-4)}`;
}

export async function upsertOAuthUser(
  db: D1Database,
  provider: string,
  identity: OAuthIdentity,
  role: UserRole,
  now: string,
): Promise<UserRow> {
  const row = await db
    .prepare(
      `INSERT INTO users
         (id, provider, provider_id, username, display_name, avatar_url, role, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         username = excluded.username,
         display_name = excluded.display_name,
         avatar_url = excluded.avatar_url,
         last_login_at = excluded.last_login_at,
         role = CASE WHEN excluded.role = 'admin' THEN 'admin' ELSE users.role END
       RETURNING *`,
    )
    .bind(
      `${provider}:${identity.id}`,
      provider,
      identity.id,
      identity.username,
      identity.displayName,
      identity.avatarUrl,
      role,
      now,
      now,
    )
    .first<UserRow>();

  if (!row) throw new Error("user_upsert_failed");
  return row;
}

export async function updateUserProfile(
  db: D1Database,
  userId: string,
  bio: string,
  links: ProfileLink[],
  customization: ProfileCustomization,
): Promise<UserRow | null> {
  return (
    (await db
      .prepare(
        `UPDATE users
            SET bio = ?, links = ?, profile_frame = ?, profile_font = ?, profile_animated = ?, profile_banner_url = ?
          WHERE id = ?
        RETURNING *`,
      )
      .bind(
        bio,
        JSON.stringify(links),
        customization.frame,
        customization.font,
        customization.animated ? 1 : 0,
        customization.bannerUrl,
        userId,
      )
      .first<UserRow>()) ?? null
  );
}

/** Stores an uploaded profile banner image (PNG, JPEG or GIF bytes) for a member. */
export async function saveProfileBanner(
  db: D1Database,
  userId: string,
  contentType: string,
  data: ArrayBuffer,
  now: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO profile_banners (user_id, content_type, data, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         content_type = excluded.content_type,
         data = excluded.data,
         updated_at = excluded.updated_at`,
    )
    .bind(userId, contentType, data, now)
    .run();
}

export async function getProfileBanner(
  db: D1Database,
  userId: string,
): Promise<{ contentType: string; data: ArrayBuffer } | null> {
  const row = await db
    .prepare("SELECT content_type, data FROM profile_banners WHERE user_id = ?")
    .bind(userId)
    .first<{ content_type: string; data: ArrayBuffer | ArrayBufferView | number[] }>();
  if (!row) return null;

  let data: ArrayBuffer;
  if (row.data instanceof ArrayBuffer) {
    data = row.data;
  } else if (ArrayBuffer.isView(row.data)) {
    const view = new Uint8Array(row.data.buffer, row.data.byteOffset, row.data.byteLength);
    data = view.slice().buffer;
  } else {
    data = new Uint8Array(row.data as number[]).buffer;
  }
  return { contentType: row.content_type, data };
}

export async function deleteProfileBanner(db: D1Database, userId: string): Promise<void> {
  await db.prepare("DELETE FROM profile_banners WHERE user_id = ?").bind(userId).run();
}

/** Stores an uploaded profile photo image (PNG, JPEG or GIF bytes) for a member. */
export async function saveProfileAvatar(
  db: D1Database,
  userId: string,
  contentType: string,
  data: ArrayBuffer,
  now: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO profile_avatars (user_id, content_type, data, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         content_type = excluded.content_type,
         data = excluded.data,
         updated_at = excluded.updated_at`,
    )
    .bind(userId, contentType, data, now)
    .run();
}

export async function getProfileAvatar(
  db: D1Database,
  userId: string,
): Promise<{ contentType: string; data: ArrayBuffer } | null> {
  const row = await db
    .prepare("SELECT content_type, data FROM profile_avatars WHERE user_id = ?")
    .bind(userId)
    .first<{ content_type: string; data: ArrayBuffer | ArrayBufferView | number[] }>();
  if (!row) return null;

  let data: ArrayBuffer;
  if (row.data instanceof ArrayBuffer) {
    data = row.data;
  } else if (ArrayBuffer.isView(row.data)) {
    const view = new Uint8Array(row.data.buffer, row.data.byteOffset, row.data.byteLength);
    data = view.slice().buffer;
  } else {
    data = new Uint8Array(row.data as number[]).buffer;
  }
  return { contentType: row.content_type, data };
}

/** Sets or clears the custom profile photo link without touching other profile fields. */
export async function setProfileAvatarUrl(
  db: D1Database,
  userId: string,
  avatarUrl: string,
): Promise<UserRow | null> {
  return (
    (await db
      .prepare("UPDATE users SET profile_avatar_url = ? WHERE id = ? RETURNING *")
      .bind(avatarUrl, userId)
      .first<UserRow>()) ?? null
  );
}

/** Sets or clears the profile banner URL without touching the other profile fields. */
export async function setProfileBannerUrl(
  db: D1Database,
  userId: string,
  bannerUrl: string,
): Promise<UserRow | null> {
  return (
    (await db
      .prepare("UPDATE users SET profile_banner_url = ? WHERE id = ? RETURNING *")
      .bind(bannerUrl, userId)
      .first<UserRow>()) ?? null
  );
}

/** Marks or clears the Ko-fi supporter flag that unlocks the green check. */
export async function setKofiSupporter(
  db: D1Database,
  userId: string,
  supporter: boolean,
  now: string,
): Promise<UserRow | null> {
  return (
    (await db
      .prepare(
        `UPDATE users
            SET kofi_supporter = ?,
                kofi_since = CASE WHEN ? = 1 THEN (CASE WHEN kofi_since = '' THEN ? ELSE kofi_since END) ELSE '' END
          WHERE id = ?
        RETURNING *`,
      )
      .bind(supporter ? 1 : 0, supporter ? 1 : 0, now, userId)
      .first<UserRow>()) ?? null
  );
}

/** Finds the member a Ko-fi payment refers to by username or display name. */
export async function findUserForKofi(
  db: D1Database,
  fromName: string,
): Promise<UserRow | null> {
  return (
    (await db
      .prepare(
        `SELECT * FROM users
          WHERE lower(username) = lower(?)
             OR lower(coalesce(display_name, '')) = lower(?)
          LIMIT 1`,
      )
      .bind(fromName, fromName)
      .first<UserRow>()) ?? null
  );
}

export async function createOAuthState(
  db: D1Database,
  state: string,
  now: string,
  expiresAt: string,
): Promise<void> {
  await db
    .prepare("INSERT INTO oauth_states (state, created_at, expires_at) VALUES (?, ?, ?)")
    .bind(state, now, expiresAt)
    .run();
}

/** Atomically removes and validates a state value, so it can only be used once. */
export async function consumeOAuthState(
  db: D1Database,
  state: string,
  now: string,
): Promise<boolean> {
  const row = await db
    .prepare("DELETE FROM oauth_states WHERE state = ? AND expires_at > ? RETURNING state")
    .bind(state, now)
    .first<{ state: string }>();

  return Boolean(row);
}

export async function createLoginCode(
  db: D1Database,
  codeHash: string,
  userId: string,
  now: string,
  expiresAt: string,
): Promise<void> {
  await db
    .prepare("INSERT INTO login_codes (code_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(codeHash, userId, now, expiresAt)
    .run();
}

/** Atomically consumes a one-time login code and returns its user id. */
export async function consumeLoginCode(
  db: D1Database,
  codeHash: string,
  now: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      "DELETE FROM login_codes WHERE code_hash = ? AND expires_at > ? RETURNING user_id",
    )
    .bind(codeHash, now)
    .first<{ user_id: string }>();

  return row?.user_id ?? null;
}

export async function createSession(
  db: D1Database,
  tokenHash: string,
  userId: string,
  now: string,
  expiresAt: string,
): Promise<void> {
  await db
    .prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(tokenHash, userId, now, expiresAt)
    .run();
}

export interface SessionRow extends UserRow {
  session_expires_at: string;
  script_count?: number;
  comment_count?: number;
  likes_given_count?: number;
}

export async function findSessionUser(
  db: D1Database,
  tokenHash: string,
  now: string,
): Promise<SessionRow | null> {
  const row = await db
    .prepare(
      `SELECT u.*, s.expires_at AS session_expires_at,
              (SELECT COUNT(*) FROM community_scripts c
                WHERE c.user_id = u.id AND c.hidden = 0) AS script_count,
              (SELECT COUNT(*) FROM script_comments cm
                WHERE cm.user_id = u.id AND cm.hidden = 0) AS comment_count,
              (SELECT COUNT(*) FROM script_reactions rl
                WHERE rl.user_id = u.id AND rl.value = 1) AS likes_given_count
         FROM sessions s
         JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .bind(tokenHash, now)
    .first<SessionRow>();

  return row ?? null;
}

export async function touchSession(
  db: D1Database,
  tokenHash: string,
  expiresAt: string,
): Promise<void> {
  await db.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?").bind(expiresAt, tokenHash).run();
}

export async function deleteSession(db: D1Database, tokenHash: string): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
}

export async function pruneExpired(db: D1Database, now: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    db.prepare("DELETE FROM login_codes WHERE expires_at <= ?").bind(now),
    db.prepare("DELETE FROM oauth_states WHERE expires_at <= ?").bind(now),
  ]);
}

/* ------------------------------------------------------------------ */
/* Live presence counters                                              */
/* ------------------------------------------------------------------ */

export interface PresenceSnapshot {
  registeredActive: number;
  guestActive: number;
  offline: number;
  totalVisitors: number;
}

/** Upserts one anonymous visitor heartbeat. The first-seen timestamp is kept. */
export async function touchPresence(
  db: D1Database,
  visitorId: string,
  userId: string | null,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO presence (visitor_id, user_id, first_seen, last_seen)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(visitor_id) DO UPDATE SET
         user_id = excluded.user_id,
         last_seen = excluded.last_seen`,
    )
    .bind(visitorId, userId, now, now)
    .run();
}

/** Counts active registered members, active guests, offline members and all visitors. */
export async function presenceStats(
  db: D1Database,
  activeSince: number,
): Promise<PresenceSnapshot> {
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(DISTINCT user_id) FROM presence
           WHERE user_id IS NOT NULL AND last_seen >= ?) AS registered_active,
         (SELECT COUNT(*) FROM presence
           WHERE user_id IS NULL AND last_seen >= ?) AS guest_active,
         (SELECT COUNT(*) FROM users) AS total_registered,
         (SELECT COUNT(*) FROM presence) AS total_visitors`,
    )
    .bind(activeSince, activeSince)
    .first<{
      registered_active: number;
      guest_active: number;
      total_registered: number;
      total_visitors: number;
    }>();

  const registeredActive = Number(row?.registered_active ?? 0);
  const totalRegistered = Number(row?.total_registered ?? 0);

  return {
    registeredActive,
    guestActive: Number(row?.guest_active ?? 0),
    offline: Math.max(0, totalRegistered - registeredActive),
    totalVisitors: Number(row?.total_visitors ?? 0),
  };
}

/* ------------------------------------------------------------------ */
/* Community scripts, reactions and comments                           */
/* ------------------------------------------------------------------ */

export interface PublicAuthor {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: UserRole;
  verified: boolean;
  supporter: boolean;
  scripts: number;
  comments: number;
  likesGiven: number;
}

export interface CommunityScriptRow {
  id: string;
  section: string;
  user_id: string;
  title: string;
  game: string;
  description: string;
  code: string;
  tags: string;
  link: string;
  premium: number;
  keyless: number;
  banner_url?: string;
  thumbnail_url?: string;
  kofi_supporter?: number;
  granted_verified?: number;
  created_at: string;
  updated_at: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  profile_avatar_url?: string | null;
  role: string;
  likes: number;
  dislikes: number;
  comments: number;
  author_scripts: number;
  author_comments: number;
  author_likes_given: number;
}

export type ScriptSection = "mdc" | "community";

export interface ScriptUpdate {
  id: string;
  version: string;
  note: string;
  createdAt: string;
}

export interface PublicCommunityScript {
  id: string;
  section: ScriptSection;
  title: string;
  game: string;
  description: string;
  code: string;
  tags: string[];
  link: string;
  bannerUrl: string;
  thumbnailUrl: string;
  premium: boolean;
  keyless: boolean;
  createdAt: string;
  updatedAt: string;
  author: PublicAuthor;
  likes: number;
  dislikes: number;
  comments: number;
  updates: ScriptUpdate[];
}

export function parseTags(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((tag): tag is string => typeof tag === "string").slice(0, 5);
  } catch {
    return [];
  }
}

export function toPublicAuthor(
  row: {
    id: string;
    username: string;
    display_name: string | null;
    avatar_url: string | null;
    profile_avatar_url?: string | null;
    role: string;
    kofi_supporter?: number | null;
    granted_verified?: number | null;
  },
  stats: VerificationStats = { scripts: 0, comments: 0, likesGiven: 0 },
): PublicAuthor {
  const counts: VerificationStats = {
    scripts: Number(stats.scripts ?? 0),
    comments: Number(stats.comments ?? 0),
    likesGiven: Number(stats.likesGiven ?? 0),
  };

  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name || row.username,
    avatarUrl: effectiveAvatarUrl(row),
    role: normalizeRole(row.role),
    verified: Boolean(row.granted_verified) || isVerifiedAuthor(counts),
    supporter: Boolean(row.kofi_supporter),
    ...counts,
  };
}

function parseSection(value: string): ScriptSection {
  return value === "mdc" ? "mdc" : "community";
}

export function toPublicCommunityScript(
  row: CommunityScriptRow,
  updates: ScriptUpdate[] = [],
): PublicCommunityScript {
  return {
    id: row.id,
    section: parseSection(row.section),
    title: row.title,
    game: row.game,
    description: row.description,
    code: row.code,
    tags: parseTags(row.tags),
    link: typeof row.link === "string" ? row.link : "",
    bannerUrl: typeof row.banner_url === "string" ? row.banner_url : "",
    thumbnailUrl: typeof row.thumbnail_url === "string" ? row.thumbnail_url : "",
    premium: Boolean(row.premium),
    keyless: row.keyless === undefined || row.keyless === null ? true : Boolean(row.keyless),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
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
    likes: Number(row.likes ?? 0),
    dislikes: Number(row.dislikes ?? 0),
    comments: Number(row.comments ?? 0),
    updates,
  };
}

const COMMUNITY_SELECT = `
  SELECT s.id, s.user_id, s.section, s.title, s.game, s.description, s.code, s.tags,
         s.link, s.premium, s.keyless, s.banner_url, s.thumbnail_url, s.created_at, s.updated_at,
         u.username, u.display_name, u.avatar_url, u.profile_avatar_url, u.role, u.kofi_supporter, u.granted_verified,
         (SELECT COUNT(*) FROM script_reactions r
           WHERE r.script_id = s.id AND r.value = 1) AS likes,
         (SELECT COUNT(*) FROM script_reactions r
           WHERE r.script_id = s.id AND r.value = -1) AS dislikes,
         (SELECT COUNT(*) FROM script_comments c
           WHERE c.script_id = s.id AND c.hidden = 0) AS comments,
         (SELECT COUNT(*) FROM community_scripts mine
           WHERE mine.user_id = s.user_id AND mine.hidden = 0) AS author_scripts,
         (SELECT COUNT(*) FROM script_comments author_comment
           WHERE author_comment.user_id = s.user_id AND author_comment.hidden = 0) AS author_comments,
         (SELECT COUNT(*) FROM script_reactions author_like
           WHERE author_like.user_id = s.user_id AND author_like.value = 1) AS author_likes_given
    FROM community_scripts s
    JOIN users u ON u.id = s.user_id
   WHERE s.hidden = 0`;

export interface NewCommunityScript {
  id: string;
  userId: string;
  section: ScriptSection;
  title: string;
  game: string;
  description: string;
  code: string;
  tags: string[];
  link: string;
  bannerUrl: string;
  thumbnailUrl: string;
  premium: boolean;
  keyless: boolean;
  now: string;
}

export async function createCommunityScript(
  db: D1Database,
  script: NewCommunityScript,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO community_scripts
         (id, user_id, section, title, game, description, code, tags, link, banner_url, thumbnail_url, premium, keyless, hidden, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .bind(
      script.id,
      script.userId,
      script.section,
      script.title,
      script.game,
      script.description,
      script.code,
      JSON.stringify(script.tags),
      script.link,
      script.bannerUrl,
      script.thumbnailUrl,
      script.premium ? 1 : 0,
      script.keyless ? 1 : 0,
      script.now,
      script.now,
    )
    .run();
}

export async function listCommunityScripts(
  db: D1Database,
): Promise<CommunityScriptRow[]> {
  const result = await db
    .prepare(`${COMMUNITY_SELECT} ORDER BY s.created_at DESC`)
    .all<CommunityScriptRow>();

  return result.results ?? [];
}

export async function findCommunityScript(
  db: D1Database,
  id: string,
): Promise<CommunityScriptRow | null> {
  return (
    (await db
      .prepare(`${COMMUNITY_SELECT} AND s.id = ?`)
      .bind(id)
      .first<CommunityScriptRow>()) ?? null
  );
}

export interface AiEditLinkRow {
  id: string;
  script_id: string;
  user_id: string;
  token_hash: string;
  section: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
}

export interface PublicAiEditLink {
  id: string;
  scriptId: string;
  permanent: boolean;
  active: boolean;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export function toPublicAiEditLink(row: AiEditLinkRow, nowMs: number): PublicAiEditLink {
  const expired = Boolean(row.expires_at && Date.parse(row.expires_at) <= nowMs);
  return {
    id: row.id,
    scriptId: row.script_id,
    permanent: !row.expires_at,
    active: !row.revoked_at && !expired,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

const AI_EDIT_LINK_SELECT = `
  SELECT id, script_id, user_id, token_hash, section, created_at, expires_at, revoked_at, last_used_at
    FROM ai_edit_links`;

export async function createAiEditLink(
  db: D1Database,
  input: {
    id: string;
    scriptId: string;
    userId: string;
    tokenHash: string;
    section: ScriptSection;
    createdAt: string;
    expiresAt: string | null;
  },
): Promise<AiEditLinkRow> {
  await db.batch([
    db
      .prepare("UPDATE ai_edit_links SET revoked_at = ? WHERE script_id = ? AND revoked_at IS NULL")
      .bind(input.createdAt, input.scriptId),
    db
      .prepare(
        `INSERT INTO ai_edit_links
           (id, script_id, user_id, token_hash, section, created_at, expires_at, revoked_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
      )
      .bind(
        input.id,
        input.scriptId,
        input.userId,
        input.tokenHash,
        input.section,
        input.createdAt,
        input.expiresAt,
      ),
  ]);

  return {
    id: input.id,
    script_id: input.scriptId,
    user_id: input.userId,
    token_hash: input.tokenHash,
    section: input.section,
    created_at: input.createdAt,
    expires_at: input.expiresAt,
    revoked_at: null,
    last_used_at: null,
  };
}

export async function getLatestAiEditLink(
  db: D1Database,
  scriptId: string,
): Promise<AiEditLinkRow | null> {
  return (
    (await db
      .prepare(`${AI_EDIT_LINK_SELECT} WHERE script_id = ? ORDER BY created_at DESC LIMIT 1`)
      .bind(scriptId)
      .first<AiEditLinkRow>()) ?? null
  );
}

export async function findAiEditLinkByTokenHash(
  db: D1Database,
  tokenHash: string,
): Promise<AiEditLinkRow | null> {
  return (
    (await db
      .prepare(`${AI_EDIT_LINK_SELECT} WHERE token_hash = ? LIMIT 1`)
      .bind(tokenHash)
      .first<AiEditLinkRow>()) ?? null
  );
}

export async function revokeAiEditLinks(
  db: D1Database,
  scriptId: string,
  now: string,
): Promise<void> {
  await db
    .prepare("UPDATE ai_edit_links SET revoked_at = ? WHERE script_id = ? AND revoked_at IS NULL")
    .bind(now, scriptId)
    .run();
}

export async function touchAiEditLink(db: D1Database, id: string, now: string): Promise<void> {
  await db.prepare("UPDATE ai_edit_links SET last_used_at = ? WHERE id = ?").bind(now, id).run();
}

export interface CommunityScriptUpdateInput {
  title: string;
  game: string;
  description: string;
  code: string;
  tags: string[];
  link: string;
  bannerUrl: string;
  thumbnailUrl: string;
  premium: boolean;
  keyless: boolean;
  update?: { id: string; version: string; note: string };
  now: string;
}

export async function updateCommunityScript(
  db: D1Database,
  id: string,
  script: CommunityScriptUpdateInput,
): Promise<void> {
  const statements = [
    db
      .prepare(
        `UPDATE community_scripts
            SET title = ?, game = ?, description = ?, code = ?, tags = ?, link = ?,
                banner_url = ?, thumbnail_url = ?, premium = ?, keyless = ?, updated_at = ?
          WHERE id = ?`,
      )
      .bind(
        script.title,
        script.game,
        script.description,
        script.code,
        JSON.stringify(script.tags),
        script.link,
        script.bannerUrl,
        script.thumbnailUrl,
        script.premium ? 1 : 0,
        script.keyless ? 1 : 0,
        script.now,
        id,
      ),
  ];

  if (script.update && script.update.note) {
    statements.push(
      db
        .prepare(
          `INSERT INTO script_updates (id, script_id, version, note, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(
          script.update.id,
          id,
          script.update.version,
          script.update.note,
          script.now,
        ),
    );
  }

  await db.batch(statements);
}

export async function listScriptUpdatesMap(
  db: D1Database,
  scriptIds: string[],
): Promise<Map<string, ScriptUpdate[]>> {
  const map = new Map<string, ScriptUpdate[]>();
  if (scriptIds.length === 0) return map;

  const placeholders = scriptIds.map(() => "?").join(", ");
  const result = await db
    .prepare(
      `SELECT id, script_id, version, note, created_at
         FROM script_updates
        WHERE script_id IN (${placeholders})
        ORDER BY created_at DESC`,
    )
    .bind(...scriptIds)
    .all<{
      id: string;
      script_id: string;
      version: string;
      note: string;
      created_at: string;
    }>();

  for (const row of result.results ?? []) {
    const list = map.get(row.script_id) ?? [];
    list.push({
      id: row.id,
      version: row.version,
      note: row.note,
      createdAt: row.created_at,
    });
    map.set(row.script_id, list);
  }

  return map;
}

export async function deleteCommunityScript(db: D1Database, id: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM script_comments WHERE script_id = ?").bind(id),
    db.prepare("DELETE FROM script_reactions WHERE script_id = ?").bind(id),
    db.prepare("DELETE FROM script_updates WHERE script_id = ?").bind(id),
    db.prepare("DELETE FROM ai_edit_links WHERE script_id = ?").bind(id),
    db.prepare("DELETE FROM community_scripts WHERE id = ?").bind(id),
  ]);
}

/* ------------------------------------------------------------------ */
/* Public GitHub repository cards                                      */
/* ------------------------------------------------------------------ */

export interface GithubRepoRow {
  id: string;
  user_id: string;
  full_name: string;
  owner: string;
  name: string;
  description: string;
  html_url: string;
  homepage: string | null;
  language: string | null;
  stars: number;
  forks: number;
  topics: string;
  is_public: number;
  created_at: string;
  updated_at: string;
}

export interface GithubRepo {
  id: string;
  fullName: string;
  owner: string;
  name: string;
  description: string;
  htmlUrl: string;
  homepage: string | null;
  language: string | null;
  stars: number;
  forks: number;
  topics: string[];
  isPublic: boolean;
  createdAt: string;
  updatedAt: string;
}

function parseTopics(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((topic): topic is string => typeof topic === "string").slice(0, 8)
      : [];
  } catch {
    return [];
  }
}

export function toGithubRepo(row: GithubRepoRow): GithubRepo {
  return {
    id: row.id,
    fullName: row.full_name,
    owner: row.owner,
    name: row.name,
    description: row.description,
    htmlUrl: row.html_url,
    homepage: row.homepage,
    language: row.language,
    stars: Number(row.stars ?? 0),
    forks: Number(row.forks ?? 0),
    topics: parseTopics(row.topics),
    isPublic: Boolean(row.is_public),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface NewGithubRepo {
  id: string;
  userId: string;
  fullName: string;
  owner: string;
  name: string;
  description: string;
  htmlUrl: string;
  homepage: string | null;
  language: string | null;
  stars: number;
  forks: number;
  topics: string[];
  now: string;
}

export async function listPublicGithubRepos(
  db: D1Database,
  limit = 60,
): Promise<GithubRepoRow[]> {
  const result = await db
    .prepare(
      `SELECT * FROM github_repos
        WHERE is_public = 1
        ORDER BY updated_at DESC
        LIMIT ?`,
    )
    .bind(limit)
    .all<GithubRepoRow>();
  return result.results ?? [];
}

export async function listUserGithubRepos(
  db: D1Database,
  userId: string,
): Promise<GithubRepoRow[]> {
  const result = await db
    .prepare("SELECT * FROM github_repos WHERE user_id = ? ORDER BY updated_at DESC")
    .bind(userId)
    .all<GithubRepoRow>();
  return result.results ?? [];
}

export async function upsertGithubRepo(
  db: D1Database,
  repo: NewGithubRepo,
): Promise<GithubRepoRow> {
  const row = await db
    .prepare(
      `INSERT INTO github_repos
         (id, user_id, full_name, owner, name, description, html_url, homepage,
          language, stars, forks, topics, is_public, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(user_id, full_name) DO UPDATE SET
         owner = excluded.owner,
         name = excluded.name,
         description = excluded.description,
         html_url = excluded.html_url,
         homepage = excluded.homepage,
         language = excluded.language,
         stars = excluded.stars,
         forks = excluded.forks,
         topics = excluded.topics,
         updated_at = excluded.updated_at
       RETURNING *`,
    )
    .bind(
      repo.id,
      repo.userId,
      repo.fullName,
      repo.owner,
      repo.name,
      repo.description,
      repo.htmlUrl,
      repo.homepage,
      repo.language,
      repo.stars,
      repo.forks,
      JSON.stringify(repo.topics),
      repo.now,
      repo.now,
    )
    .first<GithubRepoRow>();

  if (!row) throw new Error("github_repo_upsert_failed");
  return row;
}

export async function setGithubRepoPublic(
  db: D1Database,
  id: string,
  userId: string,
  isPublic: boolean,
  now: string,
): Promise<GithubRepoRow | null> {
  return (
    (await db
      .prepare(
        `UPDATE github_repos
            SET is_public = ?, updated_at = ?
          WHERE id = ? AND user_id = ?
          RETURNING *`,
      )
      .bind(isPublic ? 1 : 0, now, id, userId)
      .first<GithubRepoRow>()) ?? null
  );
}

export async function deleteGithubRepo(
  db: D1Database,
  id: string,
  userId: string,
): Promise<boolean> {
  const row = await db
    .prepare("DELETE FROM github_repos WHERE id = ? AND user_id = ? RETURNING id")
    .bind(id, userId)
    .first<{ id: string }>();
  return Boolean(row);
}

export async function setGithubLogin(
  db: D1Database,
  userId: string,
  login: string,
): Promise<void> {
  await db.prepare("UPDATE users SET github_login = ? WHERE id = ?").bind(login, userId).run();
}

export interface SocialCounts {
  scriptId: string;
  likes: number;
  dislikes: number;
  comments: number;
}

export async function socialCounts(
  db: D1Database,
  ids: string[],
): Promise<SocialCounts[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => "?").join(",");

  const [reactionRows, commentRows] = await Promise.all([
    db
      .prepare(
        `SELECT script_id, SUM(CASE WHEN value = 1 THEN 1 ELSE 0 END) AS likes,
                SUM(CASE WHEN value = -1 THEN 1 ELSE 0 END) AS dislikes
           FROM script_reactions
          WHERE script_id IN (${placeholders})
          GROUP BY script_id`,
      )
      .bind(...ids)
      .all<{ script_id: string; likes: number; dislikes: number }>(),
    db
      .prepare(
        `SELECT script_id, COUNT(*) AS total
           FROM script_comments
          WHERE hidden = 0 AND script_id IN (${placeholders})
          GROUP BY script_id`,
      )
      .bind(...ids)
      .all<{ script_id: string; total: number }>(),
  ]);

  const comments = new Map<string, number>();
  for (const row of commentRows.results ?? []) {
    comments.set(row.script_id, Number(row.total ?? 0));
  }

  const merged = new Map<string, SocialCounts>();
  for (const id of ids) {
    merged.set(id, { scriptId: id, likes: 0, dislikes: 0, comments: comments.get(id) ?? 0 });
  }
  for (const row of reactionRows.results ?? []) {
    merged.set(row.script_id, {
      scriptId: row.script_id,
      likes: Number(row.likes ?? 0),
      dislikes: Number(row.dislikes ?? 0),
      comments: comments.get(row.script_id) ?? 0,
    });
  }

  return ids.map((id) => merged.get(id)!).filter(Boolean);
}

/** Reactions of a single user, keyed by script id. */
export async function myReactions(
  db: D1Database,
  userId: string,
  ids: string[],
): Promise<Map<string, number>> {
  const reactions = new Map<string, number>();
  if (ids.length === 0) return reactions;

  const placeholders = ids.map(() => "?").join(",");
  const result = await db
    .prepare(
      `SELECT script_id, value FROM script_reactions
        WHERE user_id = ? AND script_id IN (${placeholders})`,
    )
    .bind(userId, ...ids)
    .all<{ script_id: string; value: number }>();

  for (const row of result.results ?? []) {
    reactions.set(row.script_id, Number(row.value));
  }
  return reactions;
}

/** value is 1 (like), -1 (dislike) or 0 (remove the reaction). */
export async function setReaction(
  db: D1Database,
  scriptId: string,
  userId: string,
  value: number,
  now: string,
): Promise<void> {
  if (value === 0) {
    await db
      .prepare("DELETE FROM script_reactions WHERE script_id = ? AND user_id = ?")
      .bind(scriptId, userId)
      .run();
    return;
  }

  await db
    .prepare(
      `INSERT INTO script_reactions (script_id, user_id, value, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(script_id, user_id) DO UPDATE SET
         value = excluded.value,
         created_at = excluded.created_at`,
    )
    .bind(scriptId, userId, value, now)
    .run();
}

export interface CommentRow {
  id: string;
  script_id: string;
  user_id: string;
  body: string;
  hidden: number;
  created_at: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  profile_avatar_url?: string | null;
  role: string;
  kofi_supporter?: number;
  granted_verified?: number;
  author_scripts: number;
  author_comments: number;
  author_likes_given: number;
}

export async function listComments(
  db: D1Database,
  scriptId: string,
  options: { includeHidden?: boolean; limit?: number } = {},
): Promise<CommentRow[]> {
  const limit = options.limit ?? 100;
  const visibility = options.includeHidden ? "" : "AND c.hidden = 0";
  const result = await db
    .prepare(
      `SELECT c.id, c.script_id, c.user_id, c.body, c.hidden, c.created_at,
              u.username, u.display_name, u.avatar_url, u.profile_avatar_url, u.role, u.kofi_supporter, u.granted_verified,
              (SELECT COUNT(*) FROM community_scripts mine
                WHERE mine.user_id = c.user_id AND mine.hidden = 0) AS author_scripts,
              (SELECT COUNT(*) FROM script_comments mine_comment
                WHERE mine_comment.user_id = c.user_id AND mine_comment.hidden = 0) AS author_comments,
              (SELECT COUNT(*) FROM script_reactions mine_like
                WHERE mine_like.user_id = c.user_id AND mine_like.value = 1) AS author_likes_given
         FROM script_comments c
         JOIN users u ON u.id = c.user_id
        WHERE c.script_id = ? ${visibility}
        ORDER BY c.created_at DESC
        LIMIT ?`,
    )
    .bind(scriptId, limit)
    .all<CommentRow>();

  return result.results ?? [];
}

export async function findComment(
  db: D1Database,
  id: string,
): Promise<CommentRow | null> {
  return (
    (await db
      .prepare(
        `SELECT c.id, c.script_id, c.user_id, c.body, c.hidden, c.created_at,
                u.username, u.display_name, u.avatar_url, u.profile_avatar_url, u.role, u.kofi_supporter, u.granted_verified
           FROM script_comments c
           JOIN users u ON u.id = c.user_id
          WHERE c.id = ?`,
      )
      .bind(id)
      .first<CommentRow>()) ?? null
  );
}

export async function createComment(
  db: D1Database,
  comment: { id: string; scriptId: string; userId: string; body: string; now: string },
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO script_comments (id, script_id, user_id, body, hidden, created_at) VALUES (?, ?, ?, ?, 0, ?)",
    )
    .bind(comment.id, comment.scriptId, comment.userId, comment.body, comment.now)
    .run();
}

export async function deleteComment(
  db: D1Database,
  id: string,
  userId: string,
  isAdmin: boolean,
): Promise<"ok" | "forbidden" | "not_found"> {
  const row = await db
    .prepare("SELECT user_id FROM script_comments WHERE id = ?")
    .bind(id)
    .first<{ user_id: string }>();

  if (!row) return "not_found";
  if (!isAdmin && row.user_id !== userId) return "forbidden";

  await db.prepare("DELETE FROM script_comments WHERE id = ?").bind(id).run();
  return "ok";
}

export async function setCommentHidden(
  db: D1Database,
  id: string,
  adminId: string,
  hidden: boolean,
  now: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE script_comments
          SET hidden = ?, moderated_by = ?, moderated_at = ?
        WHERE id = ?
        RETURNING id`,
    )
    .bind(hidden ? 1 : 0, adminId, now, id)
    .first<{ id: string }>();

  return Boolean(row);
}

/* ------------------------------------------------------------------ */
/* Reputation: levels, achievements and blue check progress            */
/* ------------------------------------------------------------------ */

/** XP needed for levels 1 to 10. */
export const LEVEL_THRESHOLDS = [0, 80, 200, 400, 750, 1300, 2200, 3500, 5500, 8500] as const;

export const ACHIEVEMENT_IDS = [
  "first_script",
  "scripts_20",
  "comments_5",
  "comments_25",
  "likes_10",
  "likes_100",
  "critic_10",
  "popular_25",
  "level_5",
  "verified",
] as const;

export type AchievementId = (typeof ACHIEVEMENT_IDS)[number];

export interface ProfileGrants {
  level: number;
  verified: boolean;
  achievements: AchievementId[];
}

/** Reads the admin-granted rewards stored on a user row. */
export function grantsFromRow(row: {
  granted_level?: number | null;
  granted_verified?: number | null;
  granted_achievements?: string | null;
}): ProfileGrants {
  const rawLevel = Number(row.granted_level ?? 0);
  const level = Number.isFinite(rawLevel) ? Math.min(10, Math.max(0, Math.trunc(rawLevel))) : 0;

  let achievements: AchievementId[] = [];
  if (typeof row.granted_achievements === "string" && row.granted_achievements) {
    try {
      const parsed: unknown = JSON.parse(row.granted_achievements);
      if (Array.isArray(parsed)) {
        achievements = ACHIEVEMENT_IDS.filter((id) => parsed.includes(id));
      }
    } catch {
      achievements = [];
    }
  }

  return { level, verified: Boolean(row.granted_verified), achievements };
}

export interface AchievementState {
  id: AchievementId;
  progress: number;
  target: number;
  unlocked: boolean;
}

export interface RequirementProgress {
  current: number;
  required: number;
}

export interface ReputationProfile {
  stats: UserStats;
  xp: number;
  level: number;
  nextLevelXp: number | null;
  levelProgress: number;
  achievements: AchievementState[];
  verification: {
    met: boolean;
    requirements: {
      scripts: RequirementProgress;
      comments: RequirementProgress;
      likesGiven: RequirementProgress;
    };
  };
}

const USER_STATS_COLUMNS = `
  (SELECT COUNT(*) FROM community_scripts cs
    WHERE cs.user_id = u.id AND cs.hidden = 0) AS stat_scripts,
  (SELECT COUNT(*) FROM script_comments sc
    WHERE sc.user_id = u.id AND sc.hidden = 0) AS stat_comments,
  (SELECT COUNT(*) FROM script_reactions sl
    WHERE sl.user_id = u.id AND sl.value = 1) AS stat_likes_given,
  (SELECT COUNT(*) FROM script_reactions sd
    WHERE sd.user_id = u.id AND sd.value = -1) AS stat_dislikes_given,
  (SELECT COUNT(*) FROM script_reactions sr
    JOIN community_scripts rs ON rs.id = sr.script_id
    WHERE rs.user_id = u.id AND rs.hidden = 0 AND sr.value = 1) AS stat_likes_received`;

interface UserStatsRow {
  stat_scripts: number;
  stat_comments: number;
  stat_likes_given: number;
  stat_dislikes_given: number;
  stat_likes_received: number;
}

function toUserStats(row?: UserStatsRow | null): UserStats {
  return {
    scripts: Number(row?.stat_scripts ?? 0),
    comments: Number(row?.stat_comments ?? 0),
    likesGiven: Number(row?.stat_likes_given ?? 0),
    dislikesGiven: Number(row?.stat_dislikes_given ?? 0),
    likesReceived: Number(row?.stat_likes_received ?? 0),
  };
}

/** Comments, likes, dislikes and uploads all feed the same XP pool. */
export function xpFromStats(stats: UserStats): number {
  return (
    stats.scripts * 60 +
    stats.comments * 15 +
    stats.likesGiven * 5 +
    stats.dislikesGiven +
    stats.likesReceived * 3
  );
}

export function levelFromXp(xp: number): {
  level: number;
  nextLevelXp: number | null;
  levelProgress: number;
} {
  let index = 0;
  for (let cursor = 0; cursor < LEVEL_THRESHOLDS.length; cursor += 1) {
    if (xp >= LEVEL_THRESHOLDS[cursor]) index = cursor;
  }

  const base = LEVEL_THRESHOLDS[index];
  const nextLevelXp =
    index + 1 < LEVEL_THRESHOLDS.length ? LEVEL_THRESHOLDS[index + 1] : null;
  const levelProgress =
    nextLevelXp === null
      ? 1
      : Math.min(1, Math.max(0, (xp - base) / (nextLevelXp - base)));

  return { level: index + 1, nextLevelXp, levelProgress };
}

export function achievementsFor(
  stats: UserStats,
  level: number,
  verified: boolean,
): AchievementState[] {
  const rows: Array<{ id: AchievementId; progress: number; target: number }> = [
    { id: "first_script", progress: stats.scripts, target: 1 },
    { id: "scripts_20", progress: stats.scripts, target: 20 },
    { id: "comments_5", progress: stats.comments, target: 5 },
    { id: "comments_25", progress: stats.comments, target: 25 },
    { id: "likes_10", progress: stats.likesGiven, target: 10 },
    { id: "likes_100", progress: stats.likesGiven, target: 100 },
    { id: "critic_10", progress: stats.dislikesGiven, target: 10 },
    { id: "popular_25", progress: stats.likesReceived, target: 25 },
    { id: "level_5", progress: level, target: 5 },
    { id: "verified", progress: verified ? 1 : 0, target: 1 },
  ];

  return rows.map((row) => ({ ...row, unlocked: row.progress >= row.target }));
}

export function buildProfile(
  stats: UserStats,
  grants: ProfileGrants = { level: 0, verified: false, achievements: [] },
): ReputationProfile {
  const xp = xpFromStats(stats);
  const natural = levelFromXp(xp);
  const grantedLevel = grants.level > natural.level;
  const level = Math.max(natural.level, grants.level);
  const nextLevelXp = grantedLevel
    ? level < LEVEL_THRESHOLDS.length
      ? LEVEL_THRESHOLDS[level]
      : null
    : natural.nextLevelXp;
  const levelProgress = grantedLevel ? 0 : natural.levelProgress;
  const verified = grants.verified || isVerifiedAuthor(stats);

  const achievements = achievementsFor(stats, level, verified).map((achievement) =>
    grants.achievements.includes(achievement.id) && !achievement.unlocked
      ? { ...achievement, progress: achievement.target, unlocked: true }
      : achievement,
  );

  return {
    stats,
    xp,
    level,
    nextLevelXp,
    levelProgress,
    achievements,
    verification: {
      met: verified,
      requirements: {
        scripts: { current: stats.scripts, required: VERIFICATION_REQUIREMENTS.scripts },
        comments: { current: stats.comments, required: VERIFICATION_REQUIREMENTS.comments },
        likesGiven: {
          current: stats.likesGiven,
          required: VERIFICATION_REQUIREMENTS.likesGiven,
        },
      },
    },
  };
}

export async function userStats(db: D1Database, userId: string): Promise<UserStats> {
  const row = await db
    .prepare(`SELECT ${USER_STATS_COLUMNS} FROM users u WHERE u.id = ?`)
    .bind(userId)
    .first<UserStatsRow>();

  return toUserStats(row);
}

export interface PublicProfileData extends ReputationProfile {
  user: PublicUser;
}

/** Looks up a profile by Discord username for the public share page. */
export async function findPublicProfile(
  db: D1Database,
  username: string,
): Promise<PublicProfileData | null> {
  const row = await db
    .prepare(
      `SELECT u.*, ${USER_STATS_COLUMNS}
         FROM users u
        WHERE lower(u.username) = lower(?)
        LIMIT 1`,
    )
    .bind(username)
    .first<UserRow & UserStatsRow>();

  if (!row) return null;

  const stats = toUserStats(row);
  return {
    user: toPublicUser({
      ...row,
      script_count: stats.scripts,
      comment_count: stats.comments,
      likes_given_count: stats.likesGiven,
    }),
    ...buildProfile(stats, grantsFromRow(row)),
  };
}

export interface AdminUserSummary {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: UserRole;
  createdAt: string;
  verified: boolean;
  supporter: boolean;
  level: number;
  xp: number;
  stats: UserStats;
  grantedLevel: number;
  grantedVerified: boolean;
  grantedAchievements: AchievementId[];
  achievements: AchievementState[];
}

function toAdminUserSummary(row: UserRow & UserStatsRow): AdminUserSummary {
  const stats = toUserStats(row);
  const grants = grantsFromRow(row);
  const profile = buildProfile(stats, grants);

  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name || row.username,
    avatarUrl: effectiveAvatarUrl(row),
    role: normalizeRole(row.role),
    createdAt: row.created_at,
    verified: profile.verification.met,
    supporter: Boolean(row.kofi_supporter),
    level: profile.level,
    xp: profile.xp,
    stats,
    grantedLevel: grants.level,
    grantedVerified: grants.verified,
    grantedAchievements: grants.achievements,
    achievements: profile.achievements,
  };
}

export async function listUsersForAdmin(
  db: D1Database,
  query: string,
): Promise<AdminUserSummary[]> {
  const statement = query
    ? db
        .prepare(
          `SELECT u.*, ${USER_STATS_COLUMNS}
             FROM users u
            WHERE lower(u.username) LIKE ? OR lower(coalesce(u.display_name, '')) LIKE ?
            ORDER BY u.created_at DESC
            LIMIT 50`,
        )
        .bind(`%${query.toLowerCase()}%`, `%${query.toLowerCase()}%`)
    : db.prepare(
        `SELECT u.*, ${USER_STATS_COLUMNS}
           FROM users u
          ORDER BY u.created_at DESC
          LIMIT 50`,
      );

  const result = await statement.all<UserRow & UserStatsRow>();

  return (result.results ?? []).map(toAdminUserSummary);
}

export async function getAdminUserSummary(
  db: D1Database,
  userId: string,
): Promise<AdminUserSummary | null> {
  const row = await db
    .prepare(`SELECT u.*, ${USER_STATS_COLUMNS} FROM users u WHERE u.id = ? LIMIT 1`)
    .bind(userId)
    .first<UserRow & UserStatsRow>();

  return row ? toAdminUserSummary(row) : null;
}

export interface UserGrantsInput {
  level?: number;
  verified?: boolean;
  achievements?: AchievementId[];
}

/** Admin override for level, blue check and achievements. */
export async function updateUserGrants(
  db: D1Database,
  userId: string,
  input: UserGrantsInput,
): Promise<boolean> {
  const row = await findUserById(db, userId);
  if (!row) return false;

  const current = grantsFromRow(row);
  const level =
    typeof input.level === "number" ? Math.min(10, Math.max(0, Math.trunc(input.level))) : current.level;
  const verified = typeof input.verified === "boolean" ? input.verified : current.verified;
  const achievements = input.achievements
    ? ACHIEVEMENT_IDS.filter((id) => input.achievements?.includes(id))
    : current.achievements;

  await db
    .prepare(
      "UPDATE users SET granted_level = ?, granted_verified = ?, granted_achievements = ? WHERE id = ?",
    )
    .bind(level, verified ? 1 : 0, JSON.stringify(achievements), userId)
    .run();

  return true;
}

export async function findUserById(db: D1Database, userId: string): Promise<UserRow | null> {
  return (
    (await db.prepare("SELECT * FROM users WHERE id = ?").bind(userId).first<UserRow>()) ?? null
  );
}

const SECRET_LOGIN_MAX_FAILURES = 5;
export const SECRET_LOGIN_WINDOW_MS = 15 * 60 * 1000;

export async function secretLoginBlocked(
  db: D1Database,
  key: string,
  now: number,
): Promise<boolean> {
  const row = await db
    .prepare("SELECT failures, reset_at FROM secret_login_attempts WHERE key = ?")
    .bind(key)
    .first<{ failures: number; reset_at: number }>();

  return Boolean(row && Number(row.reset_at) > now && Number(row.failures) >= SECRET_LOGIN_MAX_FAILURES);
}

export async function recordSecretLoginFailure(
  db: D1Database,
  key: string,
  now: number,
): Promise<void> {
  const resetAt = now + SECRET_LOGIN_WINDOW_MS;
  await db
    .prepare(
      `INSERT INTO secret_login_attempts (key, failures, reset_at)
       VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         failures = CASE WHEN secret_login_attempts.reset_at <= ? THEN 1 ELSE secret_login_attempts.failures + 1 END,
         reset_at = CASE WHEN secret_login_attempts.reset_at <= ? THEN ? ELSE secret_login_attempts.reset_at END`,
    )
    .bind(key, resetAt, now, now, resetAt)
    .run();
}

export async function clearSecretLoginFailures(db: D1Database, key: string): Promise<void> {
  await db.prepare("DELETE FROM secret_login_attempts WHERE key = ?").bind(key).run();
}

export async function setUserRole(
  db: D1Database,
  userId: string,
  role: UserRole,
): Promise<UserRow | null> {
  return (
    (await db
      .prepare("UPDATE users SET role = ? WHERE id = ? RETURNING *")
      .bind(role, userId)
      .first<UserRow>()) ?? null
  );
}

export async function renameUser(
  db: D1Database,
  userId: string,
  username: string,
  displayName: string,
): Promise<UserRow | "taken" | null> {
  const conflict = await db
    .prepare("SELECT 1 AS found FROM users WHERE lower(username) = lower(?) AND id <> ? LIMIT 1")
    .bind(username, userId)
    .first<{ found: number }>();
  if (conflict) return "taken";

  return (
    (await db
      .prepare("UPDATE users SET username = ?, display_name = ? WHERE id = ? RETURNING *")
      .bind(username, displayName, userId)
      .first<UserRow>()) ?? null
  );
}
