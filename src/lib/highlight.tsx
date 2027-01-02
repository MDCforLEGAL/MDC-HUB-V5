import type { ReactNode } from "react";

const KEYWORDS = new Set([
  "and",
  "break",
  "continue",
  "do",
  "else",
  "elseif",
  "end",
  "export",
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
  "type",
  "until",
  "while",
]);

const BUILTINS = new Set([
  "game",
  "workspace",
  "Workspace",
  "script",
  "shared",
  "self",
  "task",
  "print",
  "warn",
  "error",
  "pcall",
  "xpcall",
  "require",
  "typeof",
  "loadstring",
  "getgenv",
  "getrenv",
  "getrawmetatable",
  "setclipboard",
  "writefile",
  "readfile",
  "isfile",
  "isfolder",
  "makefolder",
  "identifyexecutor",
  "request",
  "Players",
  "RunService",
  "TweenService",
  "ReplicatedStorage",
  "ReplicatedFirst",
  "ServerStorage",
  "ServerScriptService",
  "StarterGui",
  "StarterPlayer",
  "UserInputService",
  "Lighting",
  "HttpService",
  "SoundService",
  "TextService",
  "CollectionService",
  "Debris",
  "MarketplaceService",
  "TeleportService",
  "VirtualUser",
  "Camera",
  "CFrame",
  "Vector2",
  "Vector3",
  "Color3",
  "UDim",
  "UDim2",
  "TweenInfo",
  "Region3",
  "Ray",
  "Rect",
  "NumberRange",
  "BrickColor",
  "Enum",
  "Instance",
  "math",
  "table",
  "string",
  "os",
  "coroutine",
  "utf8",
  "bit32",
  "buffer",
  "debug",
  "tick",
  "time",
  "elapsedTime",
  "wait",
  "spawn",
  "delay",
  "select",
  "tonumber",
  "tostring",
  "assert",
  "rawget",
  "rawset",
  "setmetatable",
  "getmetatable",
  "next",
  "unpack",
  "ipairs",
  "pairs",
]);

const STYLES = {
  comment: "text-[#7b828c] italic",
  string: "text-[#d8b4b4]",
  number: "text-[#e0a58f]",
  keyword: "text-[#7ea6d8]",
  builtin: "text-[#b8c7d8]",
  fn: "text-[#e2e8f0]",
  constant: "text-[#e08d9a]",
  punct: "text-[#8b949e]",
  plain: "text-[#c9d1d9]",
} as const;

export function highlightLua(line: string): ReactNode[] {
  const pattern =
    /(--.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?)\b)|([A-Za-z_]\w*)|(\s+)|([^\sA-Za-z0-9_])/g;

  const nodes: ReactNode[] = [];
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(line)) !== null) {
    const [raw, comment, str, num, ident] = match;
    const key = `${match.index}-${raw}`;

    if (comment) {
      nodes.push(
        <span key={key} className={STYLES.comment}>
          {comment}
        </span>,
      );
      break;
    }

    if (str) {
      nodes.push(
        <span key={key} className={STYLES.string}>
          {str}
        </span>,
      );
      continue;
    }

    if (num) {
      nodes.push(
        <span key={key} className={STYLES.number}>
          {num}
        </span>,
      );
      continue;
    }

    if (ident) {
      const before = line.slice(0, match.index);
      const prevChar = before.trimEnd().slice(-1);
      const isMember = prevChar === "." || prevChar === ":";

      if (isMember) {
        nodes.push(
          <span key={key} className={STYLES.fn}>
            {ident}
          </span>,
        );
        continue;
      }

      if (KEYWORDS.has(ident)) {
        nodes.push(
          <span key={key} className={STYLES.keyword}>
            {ident}
          </span>,
        );
        continue;
      }

      if (BUILTINS.has(ident)) {
        nodes.push(
          <span key={key} className={STYLES.builtin}>
            {ident}
          </span>,
        );
        continue;
      }

      const after = line.slice(pattern.lastIndex).trimStart();

      if (after.startsWith("(")) {
        nodes.push(
          <span key={key} className={STYLES.fn}>
            {ident}
          </span>,
        );
        continue;
      }

      if (/^[A-Z][A-Z0-9_]+$/.test(ident)) {
        nodes.push(
          <span key={key} className={STYLES.constant}>
            {ident}
          </span>,
        );
        continue;
      }

      nodes.push(
        <span key={key} className={STYLES.plain}>
          {ident}
        </span>,
      );
      continue;
    }

    if (raw.trim() === "") {
      nodes.push(raw);
      continue;
    }

    nodes.push(
      <span key={key} className={STYLES.punct}>
        {raw}
      </span>,
    );
  }

  return nodes.length > 0 ? nodes : [" "];
}
