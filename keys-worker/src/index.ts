interface Env {
  DB: D1Database;
}

const KEY_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const KEY_PATTERN = /^XKEY-[A-Z2-9]{8}$/;
const KEY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ISSUE_WINDOW_MS = 24 * 60 * 60 * 1000;
const DAILY_LIMIT = 2;
const MAX_BODY_BYTES = 4096;
const ALLOWED_ORIGINS = [
  "https://mdcforlegal.github.io",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
];
const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

function baseHeaders(request: Request): Headers {
  const headers = new Headers(SECURITY_HEADERS);
  const origin = request.headers.get("Origin");
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
  }
  headers.set("Vary", "Origin");
  return headers;
}

function preflight(request: Request): Response {
  const headers = baseHeaders(request);
  headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
  headers.set("Access-Control-Max-Age", "86400");
  return new Response(null, { status: 204, headers });
}

function json(data: unknown, status: number, request: Request): Response {
  const headers = baseHeaders(request);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(data), { status, headers });
}

function apiError(code: string, status: number, request: Request, message?: string): Response {
  return json({ error: code, message: message ?? code }, status, request);
}

function field(payload: unknown, key: string, max: number): string {
  if (!payload || typeof payload !== "object") return "";
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

async function readJsonBody(request: Request): Promise<unknown | null> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > MAX_BODY_BYTES) return null;
  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) return null;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return null;
  }
}

function normalizeKey(value: string): string {
  return value.trim().toUpperCase();
}

function isValidKeyFormat(key: string): boolean {
  return KEY_PATTERN.test(key);
}

function makeKey(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let body = "";
  for (let i = 0; i < 8; i += 1) {
    body += KEY_CHARS[bytes[i] % KEY_CHARS.length];
  }
  return `XKEY-${body}`;
}

function clientIp(request: Request): string {
  const direct = request.headers.get("CF-Connecting-IP");
  if (direct && direct.trim()) return direct.trim();
  const forwarded = request.headers.get("X-Forwarded-For");
  if (forwarded && forwarded.trim()) return forwarded.split(",")[0].trim();
  return "unknown";
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return toHex(new Uint8Array(digest));
}

async function sessionUser(request: Request, env: Env): Promise<{ id: string; role: string } | null> {
  const header = request.headers.get("Authorization");
  if (!header) return null;
  const [scheme, value] = header.split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !value || !/^[a-f0-9]{64}$/.test(value)) return null;
  const row = await env.DB.prepare(
    "SELECT u.id AS id, u.role AS role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?",
  )
    .bind(await sha256Hex(value), new Date().toISOString())
    .first<{ id: string; role: string }>();
  return row ?? null;
}

async function issueKey(request: Request, env: Env, now: number): Promise<Response> {
  const ip = clientIp(request);
  const nowIso = new Date(now).toISOString();
  const cutoffIso = new Date(now - ISSUE_WINDOW_MS).toISOString();

  await env.DB.prepare("DELETE FROM xkey_issues WHERE issued_at < ?").bind(cutoffIso).run();

  const countRow = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM xkey_issues WHERE ip = ? AND issued_at >= ?",
  )
    .bind(ip, cutoffIso)
    .first<{ total: number }>();
  const used = Number(countRow?.total ?? 0);
  if (used >= DAILY_LIMIT) {
    return apiError("daily_limit", 429, request, "Daily limit reached. Try again tomorrow.");
  }

  let key = "";
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const candidate = makeKey();
    const existing = await env.DB.prepare("SELECT 1 AS found FROM xkeys WHERE key = ?")
      .bind(candidate)
      .first();
    if (!existing) {
      key = candidate;
      break;
    }
  }
  if (!key) {
    return apiError("key_failed", 500, request, "Could not make a key. Try again.");
  }

  const expiresAt = new Date(now + KEY_TTL_MS).toISOString();
  await env.DB.prepare("INSERT INTO xkeys (key, created_at, expires_at, revoked) VALUES (?, ?, ?, 0)")
    .bind(key, nowIso, expiresAt)
    .run();
  await env.DB.prepare("INSERT INTO xkey_issues (ip, issued_at) VALUES (?, ?)")
    .bind(ip, nowIso)
    .run();

  return json({ ok: true, key, expiresAt, left: Math.max(0, DAILY_LIMIT - used - 1) }, 201, request);
}

async function checkKey(request: Request, env: Env, url: URL, now: number): Promise<Response> {
  const key = normalizeKey(url.searchParams.get("key") ?? "");
  if (!isValidKeyFormat(key)) {
    return json({ valid: false, reason: "format" }, 200, request);
  }

  const row = await env.DB.prepare("SELECT key, expires_at, revoked FROM xkeys WHERE key = ?")
    .bind(key)
    .first<{ key: string; expires_at: string; revoked: number }>();
  if (!row) {
    return json({ valid: false, reason: "not_found" }, 200, request);
  }
  if (Number(row.revoked) === 1) {
    return json({ valid: false, reason: "revoked" }, 200, request);
  }
  if (Date.parse(row.expires_at) <= now) {
    return json({ valid: false, reason: "expired" }, 200, request);
  }
  return json({ valid: true, expiresAt: row.expires_at }, 200, request);
}

async function listKeys(request: Request, env: Env): Promise<Response> {
  const user = await sessionUser(request, env);
  if (!user) return apiError("unauthorized", 401, request);
  if (user.role !== "admin") return apiError("forbidden", 403, request, "Admin access required.");

  const result = await env.DB.prepare(
    "SELECT key, created_at, expires_at, revoked FROM xkeys ORDER BY created_at DESC LIMIT 200",
  ).all<{ key: string; created_at: string; expires_at: string; revoked: number }>();
  const now = Date.now();
  const keys = (result.results ?? []).map((row) => ({
    key: row.key,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revoked: Number(row.revoked) === 1,
    expired: Date.parse(row.expires_at) <= now,
  }));
  return json({ keys }, 200, request);
}

async function revokeKey(request: Request, env: Env): Promise<Response> {
  const user = await sessionUser(request, env);
  if (!user) return apiError("unauthorized", 401, request);
  if (user.role !== "admin") return apiError("forbidden", 403, request, "Admin access required.");

  const payload = await readJsonBody(request);
  if (!payload || typeof payload !== "object") return apiError("invalid_body", 400, request);
  const key = normalizeKey(field(payload, "key", 32));
  const revoked = (payload as { revoked?: unknown }).revoked;
  if (!key || typeof revoked !== "boolean") {
    return apiError("invalid_body", 400, request, "A key and a revoked value are required.");
  }

  const existing = await env.DB.prepare("SELECT key FROM xkeys WHERE key = ?").bind(key).first();
  if (!existing) return apiError("not_found", 404, request);

  await env.DB.prepare("UPDATE xkeys SET revoked = ? WHERE key = ?")
    .bind(revoked ? 1 : 0, key)
    .run();
  return json({ ok: true, key, revoked }, 200, request);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return preflight(request);

    let response: Response;
    try {
      if (url.pathname === "/" || url.pathname === "/health") {
        response = json({ ok: true, service: "mdc-hub-keys" }, 200, request);
      } else if (url.pathname === "/api/xkeys/issue") {
        response = request.method === "POST"
          ? await issueKey(request, env, Date.now())
          : apiError("method_not_allowed", 405, request);
      } else if (url.pathname === "/api/xkeys/check") {
        response = request.method === "GET"
          ? await checkKey(request, env, url, Date.now())
          : apiError("method_not_allowed", 405, request);
      } else if (url.pathname === "/api/admin/xkeys") {
        response = request.method === "GET"
          ? await listKeys(request, env)
          : apiError("method_not_allowed", 405, request);
      } else if (url.pathname === "/api/admin/xkeys/revoke") {
        response = request.method === "POST"
          ? await revokeKey(request, env)
          : apiError("method_not_allowed", 405, request);
      } else {
        response = apiError("not_found", 404, request);
      }
    } catch (error) {
      console.error("keys_unhandled_error", error);
      response = apiError("server_error", 500, request);
    }
    return response;
  },
};
