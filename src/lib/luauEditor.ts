/* Luau editor helpers: tokenizer, linter, formatter, minifier, dry run. */

export type LuauTokenType = "ident" | "keyword" | "number" | "string" | "comment" | "op" | "punct";

export interface LuauToken {
  type: LuauTokenType;
  value: string;
  start: number;
  end: number;
  line: number;
  column: number;
}

const KEYWORDS = new Set([
  "and",
  "break",
  "do",
  "else",
  "elseif",
  "end",
  "false",
  "for",
  "function",
  "if",
  "in",
  "local",
  "nil",
  "not",
  "or",
  "repeat",
  "return",
  "then",
  "true",
  "until",
  "while",
  "export",
  "type",
  "continue",
]);

interface LongBracket {
  openLen: number;
  close: string;
  contentStart: number;
}

function matchLongBracket(text: string, index: number): LongBracket | null {
  if (text[index] !== "[") return null;
  let cursor = index + 1;
  while (text[cursor] === "=") cursor += 1;
  if (text[cursor] !== "[") return null;
  const equals = cursor - index - 1;
  return {
    openLen: cursor - index + 1,
    close: `]${"=".repeat(equals)}]`,
    contentStart: cursor + 1,
  };
}

export function tokenizeLuau(code: string): LuauToken[] {
  const tokens: LuauToken[] = [];
  const length = code.length;
  let index = 0;
  let line = 1;
  let lineStart = 0;

  const push = (
    type: LuauTokenType,
    value: string,
    start: number,
    startLine: number,
    startLineStart: number,
  ) => {
    tokens.push({
      type,
      value,
      start,
      end: start + value.length,
      line: startLine,
      column: start - startLineStart + 1,
    });
    for (let i = 0; i < value.length; i += 1) {
      if (value[i] === "\n") {
        line += 1;
        lineStart = start + i + 1;
      }
    }
  };

  while (index < length) {
    const char = code[index];

    if (char === "\n") {
      index += 1;
      line += 1;
      lineStart = index;
      continue;
    }

    if (char === " " || char === "\t" || char === "\r") {
      index += 1;
      continue;
    }

    const start = index;
    const startLine = line;
    const startLineStart = lineStart;

    // Comments (-- line and --[[ long ]]).
    if (char === "-" && code[index + 1] === "-") {
      const long = matchLongBracket(code, index + 2);
      if (long) {
        const close = code.indexOf(long.close, long.contentStart);
        const stop = close === -1 ? length : close + long.close.length;
        push("comment", code.slice(start, stop), start, startLine, startLineStart);
        index = stop;
      } else {
        const newline = code.indexOf("\n", index);
        const stop = newline === -1 ? length : newline;
        push("comment", code.slice(start, stop), start, startLine, startLineStart);
        index = stop;
      }
      continue;
    }

    // Long strings [[ ... ]].
    if (char === "[") {
      const long = matchLongBracket(code, index);
      if (long) {
        const close = code.indexOf(long.close, long.contentStart);
        const stop = close === -1 ? length : close + long.close.length;
        push("string", code.slice(start, stop), start, startLine, startLineStart);
        index = stop;
        continue;
      }
    }

    // Quoted strings.
    if (char === '"' || char === "'") {
      let cursor = index + 1;
      while (cursor < length) {
        const current = code[cursor];
        if (current === "\\") {
          cursor += 2;
          continue;
        }
        if (current === char) {
          cursor += 1;
          break;
        }
        if (current === "\n") break;
        cursor += 1;
      }
      const stop = Math.min(cursor, length);
      push("string", code.slice(start, stop), start, startLine, startLineStart);
      index = stop;
      continue;
    }

    // Numbers.
    if (/[0-9]/.test(char) || (char === "." && /[0-9]/.test(code[index + 1] ?? ""))) {
      const match = /^(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(
        code.slice(index),
      );
      const value = match ? match[0] : char;
      push("number", value, start, startLine, startLineStart);
      index = start + value.length;
      continue;
    }

    // Identifiers and keywords.
    if (/[A-Za-z_]/.test(char)) {
      let cursor = index + 1;
      while (cursor < length && /[A-Za-z0-9_]/.test(code[cursor])) cursor += 1;
      const value = code.slice(index, cursor);
      push(
        KEYWORDS.has(value) ? "keyword" : "ident",
        value,
        start,
        startLine,
        startLineStart,
      );
      index = cursor;
      continue;
    }

    // Multi-character operators.
    const three = code.slice(index, index + 3);
    const two = code.slice(index, index + 2);
    if (three === "...") {
      push("op", three, start, startLine, startLineStart);
      index += 3;
      continue;
    }
    if (
      two === ".." ||
      two === "==" ||
      two === "~=" ||
      two === "<=" ||
      two === ">=" ||
      two === "+=" ||
      two === "-=" ||
      two === "*=" ||
      two === "/=" ||
      two === "%=" ||
      two === "^=" ||
      two === "::" ||
      two === "//"
    ) {
      push("op", two, start, startLine, startLineStart);
      index += 2;
      continue;
    }

    if ("+-*/%^#=<>".includes(char)) {
      push("op", char, start, startLine, startLineStart);
      index += 1;
      continue;
    }

    push("punct", char, start, startLine, startLineStart);
    index += 1;
  }

  return tokens;
}

/* ------------------------------------------------------------------ */
/* Linter                                                              */
/* ------------------------------------------------------------------ */

export interface LuauDiagnostic {
  severity: "error" | "warning";
  code: string;
  line: number;
  column: number;
  params?: Record<string, string | number>;
}

const BRACKET_OPEN: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const BRACKET_CLOSE: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

export function lintLua(code: string): LuauDiagnostic[] {
  if (!code.trim()) return [];
  const tokens = tokenizeLuau(code).filter((token) => token.type !== "comment");
  const diagnostics: LuauDiagnostic[] = [];

  // Bracket balance.
  const brackets: Array<{ char: string; line: number; column: number }> = [];
  for (const token of tokens) {
    if (token.type === "string") {
      const quote = token.value[0];
      if (
        (quote === '"' || quote === "'") &&
        (token.value.length < 2 || token.value[token.value.length - 1] !== quote)
      ) {
        diagnostics.push({
          severity: "error",
          code: "unterminated_string",
          line: token.line,
          column: token.column,
        });
      }
      continue;
    }
    if (token.type !== "punct") continue;
    if (token.value in BRACKET_OPEN) {
      brackets.push({ char: token.value, line: token.line, column: token.column });
    } else if (token.value in BRACKET_CLOSE) {
      const top = brackets[brackets.length - 1];
      if (!top) {
        diagnostics.push({
          severity: "error",
          code: "unexpected_bracket",
          line: token.line,
          column: token.column,
          params: { char: token.value },
        });
      } else if (BRACKET_OPEN[top.char] === token.value) {
        brackets.pop();
      } else {
        diagnostics.push({
          severity: "error",
          code: "unexpected_bracket",
          line: token.line,
          column: token.column,
          params: { char: token.value },
        });
      }
    }
  }
  for (const open of brackets) {
    diagnostics.push({
      severity: "error",
      code: "unclosed_bracket",
      line: open.line,
      column: open.column,
      params: { char: open.char },
    });
  }

  // Block balance (function / if / for / while / do / repeat).
  const blocks: Array<{ kind: string; line: number; column: number }> = [];
  let pendingLoopDo = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.type === "keyword") {
      switch (token.value) {
        case "for":
        case "while":
          blocks.push({ kind: token.value, line: token.line, column: token.column });
          pendingLoopDo += 1;
          break;
        case "do":
          if (pendingLoopDo > 0) pendingLoopDo -= 1;
          else blocks.push({ kind: "do", line: token.line, column: token.column });
          break;
        case "function":
        case "if":
        case "repeat":
          blocks.push({ kind: token.value, line: token.line, column: token.column });
          break;
        case "until": {
          const top = blocks[blocks.length - 1];
          if (top && top.kind === "repeat") {
            blocks.pop();
          } else {
            diagnostics.push({
              severity: "error",
              code: "unexpected_until",
              line: token.line,
              column: token.column,
            });
          }
          break;
        }
        case "end": {
          const top = blocks[blocks.length - 1];
          if (!top) {
            diagnostics.push({
              severity: "error",
              code: "unexpected_end",
              line: token.line,
              column: token.column,
            });
          } else if (top.kind === "repeat") {
            diagnostics.push({
              severity: "error",
              code: "unexpected_end",
              line: token.line,
              column: token.column,
            });
            blocks.pop();
          } else {
            blocks.pop();
          }
          break;
        }
        default:
          break;
      }
      continue;
    }

    if (token.type === "ident") {
      const prev = tokens[i - 1];
      const next = tokens[i + 1];
      const member = prev && (prev.value === "." || prev.value === ":");
      if (member) continue;
      if (next && next.value === "(" && (token.value === "wait" || token.value === "spawn" || token.value === "delay")) {
        diagnostics.push({
          severity: "warning",
          code: `deprecated_${token.value}`,
          line: token.line,
          column: token.column,
        });
      }
    }
  }

  for (const block of blocks.slice(0, 8)) {
    if (block.kind === "repeat") {
      diagnostics.push({
        severity: "error",
        code: "missing_until",
        line: block.line,
        column: block.column,
        params: { line: block.line },
      });
    } else {
      diagnostics.push({
        severity: "error",
        code: "missing_end",
        line: block.line,
        column: block.column,
        params: { opener: block.kind, line: block.line },
      });
    }
  }

  diagnostics.sort((a, b) => a.line - b.line || a.column - b.column);
  return diagnostics;
}

/* ------------------------------------------------------------------ */
/* Formatter                                                           */
/* ------------------------------------------------------------------ */

interface LongState {
  close: string | null;
}

function stripLine(line: string, state: LongState): string {
  let out = "";
  let index = 0;

  while (index < line.length) {
    if (state.close) {
      const end = line.indexOf(state.close, index);
      if (end === -1) {
        index = line.length;
      } else {
        index = end + state.close.length;
        state.close = null;
      }
      out += " ";
      continue;
    }

    const char = line[index];

    if (char === "-" && line[index + 1] === "-") {
      const long = matchLongBracket(line, index + 2);
      if (long) {
        const end = line.indexOf(long.close, long.contentStart);
        if (end === -1) {
          state.close = long.close;
          index = line.length;
        } else {
          index = end + long.close.length;
        }
      } else {
        index = line.length;
      }
      out += " ";
      continue;
    }

    if (char === '"' || char === "'") {
      let cursor = index + 1;
      while (cursor < line.length) {
        if (line[cursor] === "\\") {
          cursor += 2;
          continue;
        }
        if (line[cursor] === char) {
          cursor += 1;
          break;
        }
        cursor += 1;
      }
      index = Math.min(cursor, line.length);
      out += " ";
      continue;
    }

    if (char === "[") {
      const long = matchLongBracket(line, index);
      if (long) {
        const end = line.indexOf(long.close, long.contentStart);
        if (end === -1) {
          state.close = long.close;
          index = line.length;
        } else {
          index = end + long.close.length;
        }
        out += " ";
        continue;
      }
    }

    out += char;
    index += 1;
  }

  return out;
}

function blockDelta(words: string[]): number {
  let delta = 0;
  let pendingDo = 0;
  for (const word of words) {
    if (word === "for" || word === "while") {
      delta += 1;
      pendingDo += 1;
    } else if (word === "do") {
      if (pendingDo > 0) pendingDo -= 1;
      else delta += 1;
    } else if (word === "function" || word === "if" || word === "repeat") {
      delta += 1;
    } else if (word === "end" || word === "until") {
      delta -= 1;
    }
  }
  return delta;
}

export function formatLua(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const state: LongState = { close: null };
  const out: string[] = [];
  let level = 0;
  let blankCount = 0;

  for (const raw of lines) {
    const startedInLong = Boolean(state.close);
    const stripped = stripLine(raw, state);

    if (startedInLong) {
      // Never reindent the body of a long string; it is data.
      out.push(raw.replace(/\s+$/, ""));
      continue;
    }

    const trimmed = raw.replace(/\t/g, "  ").replace(/\s+$/, "").trim();
    if (!trimmed) {
      if (out.length === 0) continue;
      blankCount += 1;
      if (blankCount <= 1) out.push("");
      continue;
    }
    blankCount = 0;

    const words = stripped.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
    const first = words[0] ?? "";
    const dedent = first === "end" || first === "else" || first === "elseif" || first === "until";
    const indentLevel = Math.max(0, level - (dedent ? 1 : 0));
    out.push(`${"  ".repeat(indentLevel)}${trimmed}`);
    level = Math.max(0, level + blockDelta(words));
  }

  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return `${out.join("\n")}\n`;
}

/* ------------------------------------------------------------------ */
/* Minify, loadstring, dry run                                         */
/* ------------------------------------------------------------------ */

export function minifyLua(code: string): string {
  const tokens = tokenizeLuau(code).filter((token) => token.type !== "comment");
  let out = "";
  for (const token of tokens) {
    if (out) {
      const last = out[out.length - 1];
      const first = token.value[0];
      const wordBoundary =
        /[A-Za-z0-9_]/.test(last) && /[A-Za-z0-9_]/.test(first);
      const commentRisk = last === "-" && first === "-";
      const numberDot = /[0-9.]/.test(last) && first === ".";
      if (wordBoundary || commentRisk || numberDot) out += " ";
    }
    out += token.value;
  }
  return out.trim();
}

export function escapeLuaString(source: string): string {
  return source
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
}

/** One-line loadstring wrapper: loadstring("...")() */
export function toLoadstringSingleLine(source: string): string {
  const body = source.replace(/\n+$/, "");
  return `loadstring("${escapeLuaString(body)}")()`;
}

function decodeLuaString(raw: string): string {
  if (raw.startsWith("[")) {
    const long = matchLongBracket(raw, 0);
    if (long) {
      const close = raw.lastIndexOf(long.close);
      const body = close === -1 ? raw.slice(long.contentStart) : raw.slice(long.contentStart, close);
      return body.replace(/^\n/, "");
    }
  }
  const quote = raw[0];
  const inner = raw.length >= 2 && raw.endsWith(quote) ? raw.slice(1, -1) : raw.slice(1);
  return inner.replace(/\\(x[0-9a-fA-F]{2}|[0-9]{1,3}|.)/g, (_match, escape: string) => {
    if (escape.startsWith("x")) return String.fromCharCode(parseInt(escape.slice(1), 16));
    if (/^[0-9]+$/.test(escape)) return String.fromCharCode(parseInt(escape, 10));
    switch (escape) {
      case "n":
        return "\n";
      case "t":
        return "\t";
      case "r":
        return "\r";
      case "a":
        return "\u0007";
      case "b":
        return "\b";
      case "f":
        return "\f";
      case "v":
        return "\v";
      case "\\":
        return "\\";
      case '"':
        return '"';
      case "'":
        return "'";
      case "\n":
        return "\n";
      default:
        return escape;
    }
  });
}

function rawSource(tokens: LuauToken[], code: string): string {
  if (tokens.length === 0) return "";
  return code.slice(tokens[0].start, tokens[tokens.length - 1].end).trim();
}

function evalExpr(tokens: LuauToken[], code: string): string {
  if (tokens.length === 0) return "";

  // Split concatenation ("..") at depth 0.
  const parts: LuauToken[][] = [];
  let current: LuauToken[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (token.type === "punct" && BRACKET_OPEN[token.value]) depth += 1;
    else if (token.type === "punct" && BRACKET_CLOSE[token.value]) depth -= 1;

    if (depth === 0 && token.type === "op" && token.value === "..") {
      parts.push(current);
      current = [];
      continue;
    }
    current.push(token);
  }
  parts.push(current);

  if (parts.length > 1) {
    return parts.map((part) => evalExpr(part, code)).join("");
  }

  if (tokens.length === 2 && tokens[0].value === "-" && tokens[1].type === "number") {
    return `-${tokens[1].value}`;
  }

  if (tokens.length === 1) {
    const token = tokens[0];
    if (token.type === "string") return decodeLuaString(token.value);
    if (token.type === "number") return token.value;
    if (token.value === "true" || token.value === "false" || token.value === "nil") {
      return token.value;
    }
    return token.value;
  }

  return rawSource(tokens, code);
}

export interface DryRunLine {
  level: "print" | "warn";
  text: string;
}

/** Finds print()/warn() calls and simulates their output with literal arguments. */
export function dryRunLua(code: string): DryRunLine[] {
  const tokens = tokenizeLuau(code).filter((token) => token.type !== "comment");
  const output: DryRunLine[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.type !== "ident" || (token.value !== "print" && token.value !== "warn")) continue;
    const prev = tokens[i - 1];
    if (prev && (prev.value === "." || prev.value === ":")) continue;
    if (!tokens[i + 1] || tokens[i + 1].value !== "(") continue;

    let depth = 0;
    let end = -1;
    for (let j = i + 1; j < tokens.length; j += 1) {
      const current = tokens[j];
      if (current.type === "punct" && BRACKET_OPEN[current.value]) depth += 1;
      else if (current.type === "punct" && BRACKET_CLOSE[current.value]) {
        depth -= 1;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end === -1) continue;

    const args: string[] = [];
    let argTokens: LuauToken[] = [];
    let argDepth = 0;
    for (const current of tokens.slice(i + 2, end)) {
      if (current.type === "punct" && BRACKET_OPEN[current.value]) argDepth += 1;
      else if (current.type === "punct" && BRACKET_CLOSE[current.value]) argDepth -= 1;

      if (argDepth === 0 && current.value === ",") {
        args.push(evalExpr(argTokens, code));
        argTokens = [];
        continue;
      }
      argTokens.push(current);
    }
    if (argTokens.length > 0) args.push(evalExpr(argTokens, code));

    output.push({
      level: token.value === "warn" ? "warn" : "print",
      text: args.join(" "),
    });
  }

  return output;
}

/* ------------------------------------------------------------------ */
/* Autocomplete                                                        */
/* ------------------------------------------------------------------ */

export interface LuauCompletion {
  label: string;
  detail: string;
  /** Text to insert; "|" marks the caret position. */
  insert: string;
}

export const LUAU_COMPLETIONS: LuauCompletion[] = [
  { label: "Players", detail: "game service", insert: 'game:GetService("Players")' },
  { label: "RunService", detail: "game service", insert: 'game:GetService("RunService")' },
  { label: "Workspace", detail: "game service", insert: 'game:GetService("Workspace")' },
  { label: "TweenService", detail: "game service", insert: 'game:GetService("TweenService")' },
  { label: "ReplicatedStorage", detail: "game service", insert: 'game:GetService("ReplicatedStorage")' },
  { label: "UserInputService", detail: "game service", insert: 'game:GetService("UserInputService")' },
  { label: "StarterGui", detail: "game service", insert: 'game:GetService("StarterGui")' },
  { label: "Lighting", detail: "game service", insert: 'game:GetService("Lighting")' },
  { label: "HttpService", detail: "game service", insert: 'game:GetService("HttpService")' },
  { label: "ServerStorage", detail: "game service", insert: 'game:GetService("ServerStorage")' },
  { label: "CollectionService", detail: "game service", insert: 'game:GetService("CollectionService")' },
  { label: "game:GetService", detail: "pattern", insert: 'game:GetService("|")' },
  { label: "game:HttpGet", detail: "pattern", insert: 'game:HttpGet("|")' },
  { label: "Instance.new", detail: "pattern", insert: 'Instance.new("|")' },
  { label: "task.wait", detail: "Luau task", insert: "task.wait(|)" },
  { label: "task.spawn", detail: "Luau task", insert: "task.spawn(function()\n  |\nend)" },
  { label: "task.delay", detail: "Luau task", insert: "task.delay(1, function()\n  |\nend)" },
  { label: "loadstring", detail: "pattern", insert: "loadstring(|)()" },
  { label: "print", detail: "pattern", insert: "print(|)" },
  { label: "warn", detail: "pattern", insert: "warn(|)" },
  { label: "local function", detail: "snippet", insert: "local function |()\n  \nend" },
  { label: "for loop", detail: "snippet", insert: "for i = 1, 10 do\n  |\nend" },
  { label: "if then", detail: "snippet", insert: "if | then\n  \nend" },
  { label: "while true", detail: "snippet", insert: "while true do\n  |\nend" },
  { label: "pcall", detail: "snippet", insert: "pcall(function()\n  |\nend)" },
  { label: "continue", detail: "Luau keyword", insert: "continue" },
];

/* ------------------------------------------------------------------ */
/* Default tabs (MDC loader + config templates)                        */
/* ------------------------------------------------------------------ */

export const DEFAULT_LOADER_CODE = `-- MDC HUB · Universal Loader v5
-- discord.gg/6ETYaxeSTU · keyless & up to date

local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local player = Players.LocalPlayer

local MDC = {
    version = "5.0.4",
    game = "Blox Fruits",
    status = "verified",
    features = { "Auto Farm", "ESP", "Speed" },
}

local function fetchModule(id)
    local ok, source = pcall(function()
        return game:HttpGet("https://api.mdchub.dev/v5/" .. id)
    end)
    if not ok then
        warn("[MDC] Connection error · retrying")
        task.wait(1)
        return fetchModule(id)
    end
    return source
end

local function loadScript(id)
    local source = fetchModule(id)
    local chunk = loadstring(source)
    if not chunk then return warn("[MDC] Module could not be verified") end
    return chunk()
end

loadScript("blox-fruits/autofarm")
print(("[MDC] Ready · v%s"):format(MDC.version))`;

export const DEFAULT_CONFIG_CODE = `-- MDC HUB · config / v5
local CONFIG = {
    theme         = "editorial",
    autoUpdate    = true,
    notifications = true,
    safeMode      = true,
    keyless       = true,
}

local MODULES = {
    combat = { enabled = true, fov = 120, smoothness = 0.18 },
    farm   = { enabled = true, radius = 250, autoQuest = true },
    visual = { enabled = false, esp = "boxes", teamCheck = true },
}

local function save(preset)
    writefile("mdc/config.lua", string.format(
        "return %s", preset or CONFIG
    ))
    print("[MDC] Settings saved")
end

save(CONFIG)`;
