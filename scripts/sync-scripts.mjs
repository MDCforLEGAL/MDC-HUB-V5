import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";

const SCRIPTBLOX = "https://scriptblox.com";
const RSCRIPTS = "https://api.rscripts.net";
const OUTPUT = "public/data/scripts.json";
const CACHE_INPUTS = [OUTPUT, "data/scripts.json"];

// ScriptBlox returns at most 20 scripts per page. Every run refreshes page 1
// of each category (so new releases appear immediately) and walks a rotating
// window of deeper pages, so the whole catalog is covered over time instead of
// stopping at the same first page forever.
const PAGE_SIZE = 20;
const ROTATING_PAGES_PER_CATEGORY = 4;
const MAX_ROTATING_PAGES = 250;
const RSCRIPTS_PAGE_LIMIT = 16;
const RSCRIPTS_ROTATING_PAGES = 2;
const MAX_RSCRIPTS_ROTATING_PAGES = 60;

const MAX_NEW_DETAILS_PER_RUN = 80;
const MAX_NEW_RSCRIPTS_PER_RUN = 40;
const DETAIL_CONCURRENCY = 4;

const MAX_CODE_LENGTH = 250_000;
// Keeps the static library file loadable in a browser while still rotating in
// fresh scripts and removing the oldest entries when the guard is reached.
const MAX_LIBRARY_SCRIPTS = 2000;
const REQUEST_GAP_MS = 120;

const CATEGORIES = [
  {
    id: "trending",
    label: "Trending",
    description: "Son 48 saatte en çok etkileşim alan scriptler",
  },
  {
    id: "new",
    label: "Yeni",
    description: "Kataloğa en son eklenen scriptler",
  },
  {
    id: "popular",
    label: "Popüler",
    description: "En çok görüntülenen scriptler",
  },
  {
    id: "keyless",
    label: "Keyless",
    description: "Key sistemi olmadan çalışan scriptler",
  },
  {
    id: "universal",
    label: "Universal",
    description: "Birden fazla oyunda çalışan scriptler",
  },
  {
    id: "verified",
    label: "Doğrulanmış",
    description: "Kaynak tarafından doğrulanmış scriptler",
  },
  {
    id: "patched",
    label: "Patched",
    description: "Kaynakta patched olarak işaretlenen scriptler",
  },
];

const BROWSER_HEADERS = {
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  accept: "application/json, text/plain, */*",
};

const errors = [];
const detailFailures = [];
let skippedLargeCode = 0;
let redactedScripts = 0;

// Third-party script sources sometimes ship leaked credentials (most often a
// Discord webhook) inside the script code. GitHub push protection rejects the
// generated library when that happens, so strip those values before writing.
const SECRET_PATTERNS = [
  /https?:\/\/(?:[a-z0-9-]+\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[A-Za-z0-9._-]+(?:\?[^\s"'`<>]*)?/gi,
  /https?:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_/-]+/g,
  /https?:\/\/api\.telegram\.org\/bot\d+:[A-Za-z0-9_-]+/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bAQ\.[A-Za-z0-9_-]{20,}/g,
  /\bGOCSPX-[A-Za-z0-9_-]{20,}/g,
  /\bya29\.[A-Za-z0-9_-]{20,}/g,
  /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g,
  /\bSK[0-9a-f]{32}\b/g,
  /\bhf_[A-Za-z0-9]{20,}\b/g,
  /\bgsk_[A-Za-z0-9]{20,}\b/g,
  /\bxai-[A-Za-z0-9_-]{20,}\b/g,
  /\bkey-[0-9a-f]{32}\b/g,
  /\b(?:sk|npm|glpat|pypi)-[A-Za-z0-9_-]{20,}\b/g,
];

function redactSecrets(value) {
  if (typeof value !== "string" || value.length === 0) return value;
  let out = value;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, "[REDACTED]");
  }
  return out;
}

function sanitizeValue(value) {
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = sanitizeValue(item);
    return out;
  }
  return value;
}

function sanitizeScript(script) {
  const next = sanitizeValue(script);
  if (JSON.stringify(next) !== JSON.stringify(script)) redactedScripts += 1;
  return next;
}
let lastRequestAt = 0;
let successfulRequests = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function throttle() {
  const wait = REQUEST_GAP_MS - (Date.now() - lastRequestAt);
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

async function request(url, options = {}, attempt = 0) {
  await throttle();

  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers: { ...BROWSER_HEADERS, ...(options.headers ?? {}) },
      signal: AbortSignal.timeout(25_000),
    });
  } catch (error) {
    if (attempt < 2) {
      await sleep(900 * (attempt + 1));
      return request(url, options, attempt + 1);
    }
    throw error;
  }

  if (response.ok) {
    successfulRequests += 1;
    return response;
  }

  if ((response.status === 429 || response.status >= 500) && attempt < 2) {
    await sleep(1_200 * (attempt + 1));
    return request(url, options, attempt + 1);
  }

  const text = await response.text();
  throw new Error(`${response.status} ${response.statusText} · ${text.slice(0, 180)}`);
}

async function requestJson(url, options = {}) {
  const response = await request(url, options);
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("json")) {
    // Sources sometimes answer with an HTML holding page instead of their API
    // (ScriptBlox serves "Coming Soon" while it is down).
    const text = await response.text();
    const snippet = text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 90);
    throw new Error(`non-JSON response from ${new URL(url).host} (source offline?): ${snippet}`);
  }
  return response.json();
}

async function requestText(url, options = {}) {
  const response = await request(url, options);
  return response.text();
}

function stringValue(value) {
  return typeof value === "string" ? value.trim() : "";
}

function numberValue(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function plainText(value) {
  return stringValue(value)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function trimSummary(value) {
  const text = plainText(value);
  if (!text) return "";
  return text.length > 240 ? `${text.slice(0, 237).trimEnd()}…` : text;
}

function absoluteImage(value, base) {
  const image = stringValue(value);
  if (!image) return undefined;
  if (/^https?:\/\//i.test(image)) return image;
  return `${base}${image.startsWith("/") ? "" : "/"}${image}`;
}

function computeRating(likes, dislikes) {
  if (likes + dislikes < 3) return undefined;
  return Math.max(1, Math.min(5, Math.round((likes / (likes + dislikes)) * 50) / 10));
}

function glyphFor(game, title, tags) {
  const text = `${game} ${title} ${tags.join(" ")}`.toLowerCase();
  if (/(aim|shoot|combat|pvp|gun|silent)/.test(text)) return "crosshair";
  if (/(pet|hatch|egg|paw)/.test(text)) return "paw";
  if (/(car|race|drift|vehicle|speed)/.test(text)) return "car";
  if (/(tower|defense|tycoon|simulator)/.test(text)) return "tower";
  if (/(door|horror|entity|survive)/.test(text)) return "door";
  if (/(ball|soccer|football|basket|sport|goal)/.test(text)) return "ball";
  if (/(royal|crown|dress|beauty|pageant)/.test(text)) return "crown";
  if (/(fruit|anime|blox)/.test(text)) return "fruit";
  return "dice";
}

function normalizeTags(rawTags, { keyless, universal, premium, fallback }) {
  const tags = Array.isArray(rawTags)
    ? rawTags.filter((tag) => typeof tag === "string" && tag.trim()).map((tag) => tag.trim())
    : [];

  if (keyless && !tags.some((tag) => /keyless/i.test(tag))) tags.push("Keyless");
  if (universal && !tags.some((tag) => /universal/i.test(tag))) tags.push("Universal");
  if (premium && !tags.some((tag) => /premium|paid/i.test(tag))) tags.push("Premium");
  if (tags.length === 0) tags.push(...fallback);

  return Array.from(new Set(tags)).slice(0, 3);
}

function scriptbloxCategory(id, page = 1) {
  if (id === "trending" && page === 1) {
    return requestJson(`${SCRIPTBLOX}/api/script/trending`);
  }

  const params = new URLSearchParams({
    page: String(page),
    max: String(PAGE_SIZE),
    mode: "free",
  });

  switch (id) {
    case "trending":
      params.set("sortBy", "updatedAt");
      params.set("order", "desc");
      break;
    case "new":
      params.set("sortBy", "createdAt");
      params.set("order", "desc");
      params.set("patched", "0");
      break;
    case "popular":
      params.set("sortBy", "views");
      params.set("order", "desc");
      params.set("patched", "0");
      break;
    case "keyless":
      params.set("key", "0");
      params.set("sortBy", "views");
      params.set("order", "desc");
      params.set("patched", "0");
      break;
    case "universal":
      params.set("universal", "1");
      params.set("sortBy", "views");
      params.set("order", "desc");
      params.set("patched", "0");
      break;
    case "verified":
      params.set("verified", "1");
      params.set("sortBy", "views");
      params.set("order", "desc");
      params.set("patched", "0");
      break;
    case "patched":
      params.set("patched", "1");
      params.set("sortBy", "updatedAt");
      params.set("order", "desc");
      break;
    default:
      throw new Error(`Unknown ScriptBlox category: ${id}`);
  }

  return requestJson(`${SCRIPTBLOX}/api/script/fetch?${params.toString()}`);
}

const detailCache = new Map();

async function scriptbloxDetail(slug) {
  if (!slug) return null;
  if (detailCache.has(slug)) return detailCache.get(slug);

  try {
    const payload = await requestJson(
      `${SCRIPTBLOX}/api/script/${encodeURIComponent(slug)}`,
    );
    const detail = payload && typeof payload.script === "object" ? payload.script : null;
    detailCache.set(slug, detail);
    return detail;
  } catch (error) {
    detailFailures.push(`${slug}: ${error instanceof Error ? error.message : error}`);
    detailCache.set(slug, null);
    return null;
  }
}

function scriptbloxFields(item, detail, categoryId) {
  const merged = { ...item, ...(detail ?? {}) };
  const slug = stringValue(merged.slug) || stringValue(item.slug);
  const game = merged.game && typeof merged.game === "object" ? merged.game : {};
  const gameName = stringValue(game.name) || "Roblox";
  const keyless = merged.key === false || merged.keyless === true;
  const universal = Boolean(merged.isUniversal);
  const premium =
    merged.scriptType === "paid" || Boolean(merged.isPaid) || merged.stPaid === true;
  const patched = Boolean(merged.isPatched) || categoryId === "patched";
  const likes = numberValue(merged.likeCount ?? merged.likes);
  const dislikes = numberValue(merged.dislikeCount ?? merged.dislikes);
  const tags = normalizeTags(merged.tags, {
    keyless,
    universal,
    premium,
    fallback: premium ? ["Premium"] : ["Script"],
  });
  const updatedAt =
    stringValue(merged.lastBump) ||
    stringValue(merged.lastUpdate) ||
    stringValue(merged.updatedAt) ||
    stringValue(merged.createdAt) ||
    new Date().toISOString();

  return {
    slug,
    gameName,
    gameImage: absoluteImage(game.imageUrl ?? merged.image, SCRIPTBLOX),
    keyless,
    universal,
    premium,
    patched,
    likes,
    dislikes,
    tags,
    updatedAt,
  };
}

function normalizeScriptblox(item, detail, categoryId) {
  const merged = { ...item, ...(detail ?? {}) };
  const fields = scriptbloxFields(item, detail, categoryId);
  if (!fields.slug) return null;

  const code = stringValue(merged.script);
  if (!code) return null;
  if (code.length > MAX_CODE_LENGTH) {
    skippedLargeCode += 1;
    return null;
  }

  const owner = merged.owner && typeof merged.owner === "object" ? merged.owner : {};
  const author = stringValue(owner.username) || "ScriptBlox";
  const title = stringValue(merged.title) || "İsimsiz script";
  const summary =
    trimSummary(merged.features) ||
    trimSummary(merged.description) ||
    `${fields.gameName} için ${author} tarafından ScriptBlox'ta paylaşılan script.`;

  return {
    id: `scriptblox-${stringValue(merged._id) || fields.slug}`,
    slug: fields.slug,
    source: "scriptblox",
    sourceLabel: "ScriptBlox",
    sourceUrl: `${SCRIPTBLOX}/script/${encodeURIComponent(fields.slug)}`,
    title,
    game: fields.gameName,
    gameImage: fields.gameImage,
    author,
    authorVerified: Boolean(owner.verified),
    verified: Boolean(merged.verified),
    status: fields.patched ? "patched" : "working",
    premium: fields.premium,
    keyless: fields.keyless,
    universal: fields.universal,
    tags: fields.tags,
    views: numberValue(merged.views),
    likes: fields.likes,
    dislikes: fields.dislikes,
    rating: computeRating(fields.likes, fields.dislikes),
    summary,
    code,
    createdAt: stringValue(merged.createdAt) || undefined,
    updatedAt: fields.updatedAt,
    categoryIds: [categoryId],
    glyph: glyphFor(fields.gameName, title, fields.tags),
    colors: fields.patched ? ["#B33A3A", "#4A0000"] : ["#00F0FF", "#0066FF"],
  };
}

/** Updates an already cached script from the cheaper list payload. */
function refreshScriptblox(existing, item, categoryId) {
  const fields = scriptbloxFields(item, null, categoryId);
  const title = stringValue(item.title);
  if (title) existing.title = title;
  if (fields.gameName) existing.game = fields.gameName;
  if (fields.gameImage) existing.gameImage = fields.gameImage;
  existing.views = numberValue(item.views);
  existing.verified = Boolean(item.verified);
  existing.premium = fields.premium;
  existing.keyless = fields.keyless;
  existing.universal = fields.universal;
  existing.status = fields.patched ? "patched" : "working";
  existing.tags = normalizeTags(existing.tags, {
    keyless: fields.keyless,
    universal: fields.universal,
    premium: fields.premium,
    fallback: fields.premium ? ["Premium"] : ["Script"],
  });
  existing.updatedAt = fields.updatedAt;
  existing.colors = fields.patched ? ["#B33A3A", "#4A0000"] : ["#00F0FF", "#0066FF"];
  if (!existing.categoryIds.includes(categoryId)) existing.categoryIds.push(categoryId);
}

const RELAXABLE_RSCRIPTS_CATEGORIES = new Set(["keyless", "verified"]);

function rscriptsCategoryParams(id, page = 1) {
  const params = new URLSearchParams({
    page: String(page),
    limit: String(RSCRIPTS_PAGE_LIMIT),
    includeScript: "true",
    freeOnly: "true",
  });

  switch (id) {
    case "trending":
      params.set("sort", "trending");
      break;
    case "new":
      params.set("sort", "newest");
      break;
    case "popular":
      params.set("sort", "most-views");
      break;
    case "keyless":
      params.set("sort", "trending");
      params.set("noKeySystem", "true");
      break;
    case "verified":
      params.set("sort", "most-likes");
      params.set("verifiedOnly", "true");
      break;
    default:
      return null;
  }

  return params;
}

// noKeySystem/verifiedOnly are documented, but Rscripts' filtered list queries
// intermittently answer 500 INTERNAL_ERROR. Keep the plain trending feed as a
// fallback and filter it here so these categories still fill up.
function rscriptsFallbackParams(page = 1) {
  return new URLSearchParams({
    page: String(page),
    limit: String(RSCRIPTS_PAGE_LIMIT),
    includeScript: "true",
    sort: "trending",
  });
}

function matchesRscriptsCategory(item, id) {
  if (item?.isPaid === true) return false;
  if (id === "keyless") return item?.isKeySystem !== true;
  if (id === "verified") return Boolean(item?.creator?.isVerified);
  return true;
}

async function fetchRscriptsList(params, headers) {
  const payload = await requestJson(`${RSCRIPTS}/v1/scripts?${params.toString()}`, { headers });
  return Array.isArray(payload?.data) ? payload.data : [];
}

async function rscriptsCategoryItems(id, params, headers) {
  try {
    return await fetchRscriptsList(params, headers);
  } catch (error) {
    if (!RELAXABLE_RSCRIPTS_CATEGORIES.has(id)) throw error;
    const items = (await fetchRscriptsList(rscriptsFallbackParams(params.get("page") ?? 1), headers)).filter(
      (item) => matchesRscriptsCategory(item, id),
    );
    console.log(
      `Rscripts ${id}: filtered query failed, used locally filtered fallback (${items.length} script(s))`,
    );
    return items;
  }
}

function normalizeRscripts(item, categoryId) {
  if (!item || typeof item !== "object") return null;
  const slug = stringValue(item.slug);
  if (!slug) return null;

  const game = item.game && typeof item.game === "object" ? item.game : {};
  const creator = item.creator && typeof item.creator === "object" ? item.creator : {};
  const gameName = stringValue(game.title) || "Roblox";
  const author = stringValue(creator.username) || "Rscripts";
  const keyless = item.isKeySystem !== true;
  const universal = Boolean(item.isUniversal);
  const premium = Boolean(item.isPaid);
  const patched = Boolean(item.isPatched);
  const likes = numberValue(item.likes);
  const dislikes = numberValue(item.dislikes);
  const tags = normalizeTags([], {
    keyless,
    universal,
    premium,
    fallback: item.isMobileReady ? ["Mobile"] : ["Script"],
  });
  const summary =
    trimSummary(item.description) ||
    `${gameName} için ${author} tarafından Rscripts'te paylaşılan script.`;
  const updatedAt =
    stringValue(item.lastUpdatedAt) ||
    stringValue(item.createdAt) ||
    new Date().toISOString();

  return {
    id: `rscripts-${stringValue(item.id) || slug}`,
    slug,
    source: "rscripts",
    sourceLabel: "Rscripts",
    sourceUrl: `https://rscripts.net/script/${encodeURIComponent(slug)}`,
    title: stringValue(item.title) || "İsimsiz script",
    game: gameName,
    gameImage: absoluteImage(game.thumbnailUrl ?? game.logoUrl, "https://rscripts.net"),
    author,
    authorVerified: Boolean(creator.isVerified),
    verified: Boolean(creator.isVerified),
    status: patched ? "patched" : "working",
    premium,
    keyless,
    universal,
    tags,
    views: numberValue(item.views),
    likes,
    dislikes,
    rating: computeRating(likes, dislikes),
    summary,
    code: stringValue(item.script),
    createdAt: stringValue(item.createdAt) || undefined,
    updatedAt,
    categoryIds: [categoryId],
    glyph: glyphFor(gameName, stringValue(item.title), tags),
    colors: patched ? ["#B33A3A", "#4A0000"] : ["#00F0FF", "#0066FF"],
  };
}

function refreshRscripts(existing, item, categoryId) {
  const game = item.game && typeof item.game === "object" ? item.game : {};
  const creator = item.creator && typeof item.creator === "object" ? item.creator : {};
  const title = stringValue(item.title);
  if (title) existing.title = title;
  if (game.title) existing.game = stringValue(game.title);
  const image = absoluteImage(game.thumbnailUrl ?? game.logoUrl, "https://rscripts.net");
  if (image) existing.gameImage = image;
  existing.views = numberValue(item.views);
  existing.likes = numberValue(item.likes);
  existing.dislikes = numberValue(item.dislikes);
  existing.rating = computeRating(existing.likes, existing.dislikes);
  existing.verified = Boolean(creator.isVerified);
  existing.authorVerified = existing.verified;
  existing.premium = Boolean(item.isPaid);
  existing.keyless = item.isKeySystem !== true;
  existing.universal = Boolean(item.isUniversal);
  existing.status = item.isPatched ? "patched" : "working";
  existing.updatedAt =
    stringValue(item.lastUpdatedAt) ||
    stringValue(item.createdAt) ||
    existing.updatedAt;
  existing.tags = normalizeTags(existing.tags, {
    keyless: existing.keyless,
    universal: existing.universal,
    premium: existing.premium,
    fallback: item.isMobileReady ? ["Mobile"] : ["Script"],
  });
  if (!existing.categoryIds.includes(categoryId)) existing.categoryIds.push(categoryId);
}

async function mapLimit(items, limit, worker) {
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      await worker(current);
    }
  });
  await Promise.all(runners);
}

function rotatingPages(cursor, slug, count, maxPage) {
  const pages = [1];
  if (maxPage <= 1) return pages;

  const span = maxPage - 1;
  const start = 2 + ((cursor * count + slug * 17) % span);
  for (let offset = 0; offset < count; offset += 1) {
    const page = 2 + ((start - 2 + offset) % span);
    if (!pages.includes(page)) pages.push(page);
  }
  return pages;
}

async function readExistingLibrary() {
  for (const path of CACHE_INPUTS) {
    if (!existsSync(path)) continue;
    try {
      const parsed = JSON.parse(await readFile(path, "utf8"));
      if (parsed && Array.isArray(parsed.scripts)) {
        return {
          scripts: parsed.scripts.filter(
            (script) => script && typeof script.id === "string" && typeof script.code === "string",
          ),
          cursor: Number.isFinite(parsed.cursor) ? parsed.cursor : 0,
        };
      }
    } catch (error) {
      console.warn(`Could not read cached library ${path}: ${error instanceof Error ? error.message : error}`);
    }
  }
  return { scripts: [], cursor: 0 };
}

async function main() {
  const cached = await readExistingLibrary();
  const scripts = new Map(cached.scripts.map((script) => [script.id, { ...script }]));
  const cursor = cached.cursor;
  const seenThisRun = new Set();

  const addScript = (script) => {
    const existing = scripts.get(script.id);
    if (!existing) {
      scripts.set(script.id, script);
      return;
    }

    for (const categoryId of script.categoryIds) {
      if (!existing.categoryIds.includes(categoryId)) {
        existing.categoryIds.push(categoryId);
      }
    }

    if (existing.author === existing.sourceLabel && script.author !== script.sourceLabel) {
      existing.author = script.author;
      existing.authorVerified = script.authorVerified;
    }
  };

  const pendingNew = new Map();
  const queueNew = (item, categoryId) => {
    const id = `scriptblox-${stringValue(item?._id) || stringValue(item?.slug)}`;
    if (!id || id === "scriptblox-") return;
    const existing = pendingNew.get(id);
    if (existing) {
      if (!existing.categoryIds.includes(categoryId)) existing.categoryIds.push(categoryId);
      return;
    }
    pendingNew.set(id, { item, categoryIds: [categoryId] });
  };

  for (const [categoryIndex, category] of CATEGORIES.entries()) {
    const pages = rotatingPages(
      cursor,
      categoryIndex,
      ROTATING_PAGES_PER_CATEGORY,
      MAX_ROTATING_PAGES,
    );

    for (const page of pages) {
      try {
        const payload = await scriptbloxCategory(category.id, page);
        const items = Array.isArray(payload?.result?.scripts)
          ? payload.result.scripts
          : [];
        if (items.length === 0) continue;

        for (const item of items.slice(0, PAGE_SIZE)) {
          const slug = stringValue(item?.slug);
          if (!slug) continue;
          const id = `scriptblox-${stringValue(item?._id) || slug}`;
          const existing = scripts.get(id);
          if (existing) {
            seenThisRun.add(id);
            refreshScriptblox(existing, item, category.id);
            continue;
          }
          queueNew(item, category.id);
        }

        if (items.length < PAGE_SIZE) break;
      } catch (error) {
        errors.push(
          `ScriptBlox ${category.id} p${page}: ${error instanceof Error ? error.message : error}`,
        );
        break;
      }
    }

    console.log(`ScriptBlox ${category.id}: scanned pages ${pages.join(",")}`);
  }

  const newCandidates = Array.from(pendingNew.values())
    .filter((entry) => !scripts.has(`scriptblox-${stringValue(entry.item?._id) || stringValue(entry.item?.slug)}`))
    .sort((a, b) => {
      const aNew = a.categoryIds.includes("new") ? 1 : 0;
      const bNew = b.categoryIds.includes("new") ? 1 : 0;
      if (aNew !== bNew) return bNew - aNew;
      const aTime = Date.parse(stringValue(a.item?.createdAt)) || 0;
      const bTime = Date.parse(stringValue(b.item?.createdAt)) || 0;
      return bTime - aTime;
    })
    .slice(0, MAX_NEW_DETAILS_PER_RUN);

  let addedScriptblox = 0;
  await mapLimit(newCandidates, DETAIL_CONCURRENCY, async (entry) => {
    const slug = stringValue(entry.item?.slug);
    if (!slug) return;
    const detail = await scriptbloxDetail(slug);
    const script = normalizeScriptblox(entry.item, detail, entry.categoryIds[0]);
    if (!script) return;
    for (const categoryId of entry.categoryIds) {
      if (!script.categoryIds.includes(categoryId)) script.categoryIds.push(categoryId);
    }
    addScript(script);
    seenThisRun.add(script.id);
    addedScriptblox += 1;
  });
  console.log(`ScriptBlox new scripts added: ${addedScriptblox} (${pendingNew.size} queued)`);

  const rscriptsKey = (process.env.RSCRIPTS_API_KEY ?? "").trim();
  let addedRscripts = 0;
  if (rscriptsKey) {
    const headers = {
      Authorization: `Bearer ${rscriptsKey}`,
      accept: "application/json",
    };

    for (const [categoryIndex, category] of CATEGORIES.entries()) {
      const firstParams = rscriptsCategoryParams(category.id);
      if (!firstParams) continue;

      const pages = rotatingPages(
        cursor,
        categoryIndex + 7,
        RSCRIPTS_ROTATING_PAGES,
        MAX_RSCRIPTS_ROTATING_PAGES,
      );

      try {
        for (const page of pages) {
          const params = rscriptsCategoryParams(category.id, page);
          if (!params) continue;
          const items = await rscriptsCategoryItems(category.id, params, headers);
          if (items.length === 0) continue;

          for (const item of items) {
            if (item?.isPaid === true) continue;
            const slug = stringValue(item?.slug);
            if (!slug) continue;
            const id = `rscripts-${stringValue(item?.id) || slug}`;
            const existing = scripts.get(id);
            if (existing) {
              seenThisRun.add(id);
              refreshRscripts(existing, item, category.id);
              continue;
            }
            if (addedRscripts >= MAX_NEW_RSCRIPTS_PER_RUN) continue;

            let script = normalizeRscripts(item, category.id);
            if (!script) continue;

            if (!script.code && item.rawScript) {
              try {
                script = {
                  ...script,
                  code: stringValue(await requestText(String(item.rawScript))),
                };
              } catch (error) {
                detailFailures.push(
                  `rscripts ${script.slug}: ${error instanceof Error ? error.message : error}`,
                );
              }
            }

            if (!script.code) continue;
            if (script.code.length > MAX_CODE_LENGTH) {
              skippedLargeCode += 1;
              continue;
            }

            addScript(script);
            seenThisRun.add(script.id);
            addedRscripts += 1;
          }
        }
      } catch (error) {
        errors.push(
          `Rscripts ${category.id}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  } else {
    console.log("Rscripts skipped: RSCRIPTS_API_KEY is not set");
  }

  if (scripts.size === 0) {
    if (errors.length > 0) {
      console.error(`Source errors:\n- ${errors.join("\n- ")}`);
    }
    throw new Error("No scripts were collected from any source");
  }

  // Keep rotating fresh entries in while removing only the stalest ScriptBlox
  // rows once the static library guard is reached. Rscripts rows stay.
  if (scripts.size > MAX_LIBRARY_SCRIPTS) {
    const evictable = Array.from(scripts.values())
      .filter((script) => script.source === "scriptblox" && !seenThisRun.has(script.id))
      .sort((a, b) => (Date.parse(a.updatedAt) || 0) - (Date.parse(b.updatedAt) || 0));
    let excess = scripts.size - MAX_LIBRARY_SCRIPTS;
    for (const script of evictable) {
      if (excess <= 0) break;
      scripts.delete(script.id);
      excess -= 1;
    }
  }

  if (successfulRequests === 0 && cached.scripts.length > 0) {
    console.warn("All sources failed; kept the existing library unchanged.");
    if (errors.length > 0) console.warn(`Source errors:\n- ${errors.join("\n- ")}`);
    return;
  }

  const allScripts = Array.from(scripts.values()).map(sanitizeScript);
  const categories = CATEGORIES.map((category) => ({
    ...category,
    count: allScripts.filter((script) => script.categoryIds.includes(category.id)).length,
  })).filter((category) => category.count > 0);

  const sourceDefs = [
    { id: "scriptblox", label: "ScriptBlox", url: "https://scriptblox.com" },
    { id: "rscripts", label: "Rscripts", url: "https://rscripts.net" },
  ];
  const sources = sourceDefs
    .map((source) => ({
      ...source,
      count: allScripts.filter((script) => script.source === source.id).length,
    }))
    .filter((source) => source.count > 0);

  const library = {
    generatedAt: new Date().toISOString(),
    cursor: cursor + 1,
    sources,
    categories,
    scripts: allScripts,
  };

  await mkdir("public/data", { recursive: true });
  await writeFile(OUTPUT, `${JSON.stringify(library, null, 2)}\n`);

  console.log(
    `Wrote ${allScripts.length} scripts (${categories.length} categories, +${addedScriptblox} ScriptBlox, +${addedRscripts} Rscripts) to ${OUTPUT}`,
  );
  if (detailFailures.length > 0) {
    console.warn(`${detailFailures.length} detail request(s) failed; list data used`);
  }
  if (skippedLargeCode > 0) {
    console.warn(`${skippedLargeCode} script(s) skipped because the code was too large`);
  }
  if (redactedScripts > 0) {
    console.warn(`${redactedScripts} script(s) had leaked credentials redacted`);
  }
  if (errors.length > 0) {
    console.warn(`Source warnings:\n- ${errors.join("\n- ")}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
