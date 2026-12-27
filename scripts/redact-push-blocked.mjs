import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";

// Reads a rejected `git push` log (GH013 push protection) and removes the
// scripts that contain the flagged values from the generated libraries, so the
// workflow can amend its commit and push again without any leaked secret.
const logPath = process.argv[2] ?? "/tmp/push-error.log";
const TARGETS = ["public/data/scripts.json", "data/scripts.json"];

function scriptRanges(text, scripts) {
  const lines = text.split("\n");
  const ranges = [];
  let searchLine = 0;
  for (let index = 0; index < scripts.length; index += 1) {
    const block = JSON.stringify(scripts[index], null, 2)
      .split("\n")
      .map((line) => `    ${line}`);
    let found = -1;
    for (let i = searchLine; i + block.length <= lines.length; i += 1) {
      if (lines[i] !== block[0]) continue;
      let matches = true;
      for (let j = 1; j < block.length; j += 1) {
        if (lines[i + j] !== block[j]) {
          matches = false;
          break;
        }
      }
      if (matches) {
        found = i;
        break;
      }
    }
    if (found === -1) continue;
    ranges.push({ index, start: found + 1, end: found + block.length });
    searchLine = found + block.length;
  }
  return { lines, ranges };
}

function idAtLine(library, text, line) {
  const { lines, ranges } = scriptRanges(text, library.scripts);
  const range = ranges.find((item) => line >= item.start && line <= item.end);
  if (range) return library.scripts[range.index].id;
  // Fallback for unexpected formatting: walk up to the nearest script id.
  for (let i = Math.min(line - 1, lines.length - 1); i >= 0; i -= 1) {
    const match = lines[i].match(/^      "id": "([^"]+)"/);
    if (match) return match[1];
    if (lines[i] === "    {") break;
  }
  return null;
}

function pruneLibrary(library, blockedIds) {
  const scripts = library.scripts.filter((script) => !blockedIds.has(script.id));
  const removed = library.scripts.length - scripts.length;
  if (removed === 0) return 0;
  library.scripts = scripts;
  if (Array.isArray(library.sources)) {
    library.sources = library.sources.map((source) => ({
      ...source,
      count: scripts.filter((script) => script.source === source.id).length,
    }));
  }
  if (Array.isArray(library.categories)) {
    library.categories = library.categories
      .map((category) => ({
        ...category,
        count: scripts.filter(
          (script) => Array.isArray(script.categoryIds) && script.categoryIds.includes(category.id),
        ).length,
      }))
      .filter((category) => category.count > 0);
  }
  return removed;
}

const log = (await readFile(logPath, "utf8")).replace(/\x1b\[[0-9;]*m/g, "");
const locations = [];
for (const match of log.matchAll(/path:\s*([^\s:]+):(\d+)/g)) {
  locations.push({ path: match[1], line: Number(match[2]) });
}
if (locations.length === 0) {
  console.error("No blocked path:line entries found in the push log.");
  process.exit(1);
}

const blockedIds = new Set();
const loaded = new Map();
for (const target of TARGETS) {
  if (!existsSync(target)) continue;
  const text = await readFile(target, "utf8");
  loaded.set(target, { text, library: JSON.parse(text) });
}

for (const location of locations) {
  const entry = loaded.get(location.path);
  if (!entry) continue;
  const id = idAtLine(entry.library, entry.text, location.line);
  if (id) blockedIds.add(id);
  else console.error(`Could not map ${location.path}:${location.line} to a script.`);
}

if (blockedIds.size === 0) {
  console.error("None of the blocked locations map to a generated script.");
  process.exit(1);
}

let totalRemoved = 0;
for (const [target, { library }] of loaded) {
  const removed = pruneLibrary(library, blockedIds);
  if (removed === 0) continue;
  await writeFile(target, `${JSON.stringify(library, null, 2)}\n`);
  totalRemoved += removed;
  console.log(`Removed ${removed} blocked script(s) from ${target}`);
}

if (totalRemoved === 0) {
  console.error("Blocked scripts were not present in the generated libraries.");
  process.exit(1);
}
