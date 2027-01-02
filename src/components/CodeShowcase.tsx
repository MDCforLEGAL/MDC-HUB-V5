import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useCopy } from "../hooks/useCopy";
import { useI18n, type MessageKey } from "../i18n";
import { cn } from "../lib/cn";
import { highlightLua } from "../lib/highlight";
import {
  DEFAULT_CONFIG_CODE,
  DEFAULT_LOADER_CODE,
  LUAU_COMPLETIONS,
  dryRunLua,
  formatLua,
  lintLua,
  toLoadstringSingleLine,
  type LuauCompletion,
  type LuauDiagnostic,
} from "../lib/luauEditor";
import { Reveal } from "./Reveal";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Code2,
  Copy,
  Download,
  Lock,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash,
  X,
  Zap,
} from "./Icons";

interface EditorTab {
  id: string;
  name: string;
  code: string;
}

interface EditorState {
  tabs: EditorTab[];
  activeId: string;
}

export interface EditorSharePayload {
  code: string;
  title: string;
  wantAiLink: boolean;
}

interface CodeShowcaseProps {
  onNotify: (message: string) => void;
  onShare: (payload: EditorSharePayload) => void;
}

interface CompletionMenu {
  items: LuauCompletion[];
  index: number;
  left: number;
  top: number;
  wordStart: number;
  wordEnd: number;
}

interface ConsoleEntry {
  level: "print" | "warn" | "info" | "error";
  text: string;
}

const STORAGE_KEY = "mdc-luau-editor.v1";
const MAX_TABS = 8;
const FONT_SIZE = 12;
const LINE_HEIGHT = 21;
const PAD_X = 14;
const PAD_Y = 12;

function defaultTabs(): EditorTab[] {
  return [
    { id: "loader", name: "loader.lua", code: DEFAULT_LOADER_CODE },
    { id: "config", name: "config.lua", code: DEFAULT_CONFIG_CODE },
  ];
}

function loadEditorState(): EditorState {
  const fallback = (): EditorState => {
    const tabs = defaultTabs();
    return { tabs, activeId: tabs[0].id };
  };

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback();
    const parsed = JSON.parse(raw) as { tabs?: unknown; activeId?: unknown };
    if (!Array.isArray(parsed.tabs)) return fallback();
    const tabs = parsed.tabs
      .filter(
        (item): item is EditorTab =>
          Boolean(item) &&
          typeof (item as EditorTab).id === "string" &&
          typeof (item as EditorTab).name === "string" &&
          typeof (item as EditorTab).code === "string",
      )
      .slice(0, MAX_TABS);
    if (tabs.length === 0) return fallback();
    const activeId =
      typeof parsed.activeId === "string" && tabs.some((tab) => tab.id === parsed.activeId)
        ? parsed.activeId
        : tabs[0].id;
    return { tabs, activeId };
  } catch {
    // Private browsing or corrupt data: fall back to the templates.
    return fallback();
  }
}

function defaultCodeFor(name: string): string {
  return name.toLowerCase() === "config.lua" ? DEFAULT_CONFIG_CODE : DEFAULT_LOADER_CODE;
}

function measureCtx(): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  return canvas.getContext("2d");
}

const features = [
  { icon: ShieldCheck, titleKey: "code.featureSourceTitle", descriptionKey: "code.featureSourceDesc" },
  { icon: Zap, titleKey: "code.featureCopyTitle", descriptionKey: "code.featureCopyDesc" },
  { icon: RefreshCw, titleKey: "code.featureUpdateTitle", descriptionKey: "code.featureUpdateDesc" },
  { icon: Lock, titleKey: "code.featureKeylessTitle", descriptionKey: "code.featureKeylessDesc" },
] as const;

export function CodeShowcase({ onNotify, onShare }: CodeShowcaseProps) {
  const { t } = useI18n();
  const { copied, copy } = useCopy(onNotify);
  const [editor, setEditor] = useState<EditorState>(loadEditorState);
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [completions, setCompletions] = useState<CompletionMenu | null>(null);
  const [outputOpen, setOutputOpen] = useState(false);
  const [outputMode, setOutputMode] = useState<"console" | "minify">("console");
  const [consoleLines, setConsoleLines] = useState<ConsoleEntry[]>([]);
  const [preview, setPreview] = useState("");
  const [issuesOpen, setIssuesOpen] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const highlightRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);

  const activeTab = editor.tabs.find((tab) => tab.id === editor.activeId) ?? editor.tabs[0];
  const code = activeTab.code;
  const lines = useMemo(() => code.split("\n"), [code]);
  const diagnostics = useMemo(() => lintLua(code), [code]);
  const errorCount = useMemo(
    () => diagnostics.filter((item) => item.severity === "error").length,
    [diagnostics],
  );
  const warningCount = diagnostics.length - errorCount;

  const diagnosticsText = useCallback(
    (item: LuauDiagnostic) => t(`luau.lint.${item.code}` as MessageKey, item.params),
    [t],
  );

  // Persist tabs and active tab in localStorage (debounced).
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(editor));
      } catch {
        // Storage can be full or blocked; editing still works for this session.
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [editor]);

  const updateCode = useCallback((next: string) => {
    setEditor((previous) => ({
      ...previous,
      tabs: previous.tabs.map((tab) =>
        tab.id === previous.activeId ? { ...tab, code: next } : tab,
      ),
    }));
  }, []);

  const syncCursor = useCallback(() => {
    const input = textareaRef.current;
    if (!input) return;
    const position = input.selectionStart;
    const before = input.value.slice(0, position);
    const lastNewline = before.lastIndexOf("\n");
    const line = before.split("\n").length;
    const col = position - lastNewline;
    setCursor((previous) =>
      previous.line === line && previous.col === col ? previous : { line, col },
    );
  }, []);

  const syncScroll = useCallback(() => {
    const input = textareaRef.current;
    if (!input) return;
    if (highlightRef.current) {
      highlightRef.current.scrollTop = input.scrollTop;
      highlightRef.current.scrollLeft = input.scrollLeft;
    }
    if (gutterRef.current) gutterRef.current.scrollTop = input.scrollTop;
  }, []);

  // Reset the caret when the active tab changes.
  useEffect(() => {
    setCompletions(null);
    setIssuesOpen(false);
    const frame = window.requestAnimationFrame(() => {
      const input = textareaRef.current;
      if (!input) return;
      input.setSelectionRange(0, 0);
      input.scrollTop = 0;
      input.scrollLeft = 0;
      syncScroll();
      syncCursor();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [editor.activeId, syncCursor, syncScroll]);

  const caretPosition = useCallback((input: HTMLTextAreaElement, position: number) => {
    const before = input.value.slice(0, position);
    const parts = before.split("\n");
    const lineIndex = parts.length - 1;
    const prefix = parts[lineIndex] ?? "";
    if (!ctxRef.current) ctxRef.current = measureCtx();
    const ctx = ctxRef.current;
    let width = 0;
    if (ctx) {
      ctx.font = `${FONT_SIZE}px "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace`;
      width = ctx.measureText(prefix).width;
    } else {
      width = prefix.length * FONT_SIZE * 0.6;
    }
    const maxLeft = Math.max(8, (mainRef.current?.clientWidth ?? 320) - 230);
    const left = Math.max(8, Math.min(PAD_X + width - input.scrollLeft, maxLeft));
    const top = Math.max(4, PAD_Y + (lineIndex + 1) * LINE_HEIGHT - input.scrollTop);
    return { left, top };
  }, []);

  const refreshCompletions = useCallback(
    (force: boolean) => {
      const input = textareaRef.current;
      if (!input) return;
      if (input.selectionStart !== input.selectionEnd) {
        setCompletions(null);
        return;
      }
      const position = input.selectionStart;
      const before = input.value.slice(0, position);
      const match = /([A-Za-z_][A-Za-z0-9_]*)$/.exec(before);
      const query = match?.[1] ?? "";
      if (!force && !query) {
        setCompletions(null);
        return;
      }
      const needle = query.toLowerCase();
      const items = (needle
        ? LUAU_COMPLETIONS.filter((item) => item.label.toLowerCase().startsWith(needle))
        : LUAU_COMPLETIONS
      ).slice(0, 8);
      if (items.length === 0) {
        setCompletions(null);
        return;
      }
      const { left, top } = caretPosition(input, position);
      setCompletions({
        items,
        index: 0,
        left,
        top,
        wordStart: position - query.length,
        wordEnd: position,
      });
    },
    [caretPosition],
  );

  const insertCompletion = useCallback(
    (item: LuauCompletion) => {
      const input = textareaRef.current;
      if (!input || !completions) return;
      const marker = item.insert.indexOf("|");
      const text = item.insert.replace("|", "");
      const caretOffset = marker === -1 ? text.length : marker;
      const value = input.value;
      const next = value.slice(0, completions.wordStart) + text + value.slice(completions.wordEnd);
      updateCode(next);
      setCompletions(null);
      const caret = completions.wordStart + caretOffset;
      window.requestAnimationFrame(() => {
        input.focus();
        input.setSelectionRange(caret, caret);
        syncCursor();
      });
    },
    [completions, syncCursor, updateCode],
  );

  const applyEdit = useCallback(
    (next: string, selectionStart: number, selectionEnd: number) => {
      const input = textareaRef.current;
      updateCode(next);
      window.requestAnimationFrame(() => {
        if (!input) return;
        input.focus();
        input.setSelectionRange(selectionStart, selectionEnd);
        syncCursor();
      });
    },
    [syncCursor, updateCode],
  );

  const indentSelection = useCallback(
    (dedent: boolean) => {
      const input = textareaRef.current;
      if (!input) return;
      const value = input.value;
      const start = input.selectionStart;
      const end = input.selectionEnd;

      if (!dedent && start === end) {
        const next = `${value.slice(0, start)}  ${value.slice(end)}`;
        applyEdit(next, start + 2, start + 2);
        return;
      }

      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      let lineEnd = value.indexOf("\n", end);
      if (lineEnd === -1) lineEnd = value.length;
      const block = value.slice(lineStart, lineEnd);
      const changed = block
        .split("\n")
        .map((line) => (dedent ? line.replace(/^ {1,2}/, "") : `  ${line}`))
        .join("\n");
      const next = value.slice(0, lineStart) + changed + value.slice(lineEnd);
      applyEdit(next, lineStart, lineStart + changed.length);
    },
    [applyEdit],
  );

  const insertNewline = useCallback(() => {
    const input = textareaRef.current;
    if (!input) return;
    const value = input.value;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    const lineBefore = value.slice(lineStart, start);
    let indent = /^[ \t]*/.exec(lineBefore)?.[0] ?? "";
    if (/(?:\bthen|\bdo|\belse|\brepeat|\bfunction\b[^)]*\)|\{)\s*$/.test(lineBefore.trimEnd())) {
      indent += "  ";
    }
    const insertion = `\n${indent}`;
    const next = `${value.slice(0, start)}${insertion}${value.slice(end)}`;
    const caret = start + insertion.length;
    applyEdit(next, caret, caret);
  }, [applyEdit]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (completions) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setCompletions({
          ...completions,
          index: (completions.index + 1) % completions.items.length,
        });
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setCompletions({
          ...completions,
          index: (completions.index - 1 + completions.items.length) % completions.items.length,
        });
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        insertCompletion(completions.items[completions.index]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setCompletions(null);
        return;
      }
    }

    if ((event.ctrlKey || event.metaKey) && (event.key === " " || event.code === "Space")) {
      event.preventDefault();
      refreshCompletions(true);
      return;
    }

    if (event.key === "Tab") {
      event.preventDefault();
      indentSelection(event.shiftKey);
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      insertNewline();
      return;
    }

    if (event.key === "Escape") {
      setCompletions(null);
    }

  };

  const handleChange = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
    updateCode(event.target.value);
    syncCursor();
    refreshCompletions(false);
  };

  const jumpTo = useCallback(
    (line: number, column: number) => {
      const input = textareaRef.current;
      if (!input) return;
      const all = input.value.split("\n");
      let position = 0;
      for (let i = 0; i < line - 1 && i < all.length; i += 1) {
        position += all[i].length + 1;
      }
      position += Math.min(Math.max(column - 1, 0), (all[line - 1] ?? "").length);
      input.focus();
      input.setSelectionRange(position, position);
      syncCursor();
      setIssuesOpen(false);
    },
    [syncCursor],
  );

  /* ---------- Tabs ---------- */

  const selectTab = (id: string) => {
    if (id === editor.activeId) return;
    setEditor((previous) => ({ ...previous, activeId: id }));
  };

  const addTab = () => {
    if (editor.tabs.length >= MAX_TABS) {
      onNotify(t("luau.maxTabs"));
      return;
    }
    setEditor((previous) => {
      const names = new Set(previous.tabs.map((tab) => tab.name));
      let name = "script.lua";
      let counter = 2;
      while (names.has(name)) {
        name = `script${counter}.lua`;
        counter += 1;
      }
      const tab: EditorTab = {
        id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        code: "",
      };
      return { tabs: [...previous.tabs, tab], activeId: tab.id };
    });
  };

  const closeTab = (id: string) => {
    setEditor((previous) => {
      if (previous.tabs.length <= 1) return previous;
      const index = previous.tabs.findIndex((tab) => tab.id === id);
      const tabs = previous.tabs.filter((tab) => tab.id !== id);
      const activeId =
        previous.activeId === id ? tabs[Math.min(index, tabs.length - 1)].id : previous.activeId;
      return { tabs, activeId };
    });
  };

  const renameTab = (tab: EditorTab) => {
    const answer = window.prompt(t("luau.renamePrompt"), tab.name);
    if (answer === null) return;
    let name = answer.trim().slice(0, 40);
    if (!name) return;
    if (!/\.[A-Za-z0-9]+$/.test(name)) name = `${name}.lua`;
    setEditor((previous) => ({
      ...previous,
      tabs: previous.tabs.map((item) => (item.id === tab.id ? { ...item, name } : item)),
    }));
  };

  /* ---------- Toolbar actions ---------- */

  const format = () => {
    if (!code.trim()) {
      onNotify(t("luau.empty"));
      return;
    }
    const formatted = formatLua(code);
    updateCode(formatted);
    window.requestAnimationFrame(() => {
      const input = textareaRef.current;
      if (!input) return;
      input.scrollTop = 0;
      input.scrollLeft = 0;
      syncScroll();
      input.setSelectionRange(0, 0);
      syncCursor();
    });
    onNotify(t("luau.formatted"));
  };

  const showMinify = () => {
    if (!code.trim()) {
      onNotify(t("luau.empty"));
      return;
    }
    setPreview(toLoadstringSingleLine(code));
    setOutputMode("minify");
    setOutputOpen(true);
  };

  const download = () => {
    if (!code.trim()) {
      onNotify(t("luau.empty"));
      return;
    }
    const name = /\.[A-Za-z0-9]+$/.test(activeTab.name) ? activeTab.name : `${activeTab.name}.lua`;
    const blob = new Blob([code], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    onNotify(t("luau.downloaded"));
  };

  const clear = () => {
    updateCode("");
    setCompletions(null);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
    onNotify(t("luau.cleared"));
  };

  const reset = () => {
    updateCode(defaultCodeFor(activeTab.name));
    setCompletions(null);
    window.requestAnimationFrame(() => {
      const input = textareaRef.current;
      if (!input) return;
      input.setSelectionRange(0, 0);
      syncScroll();
      syncCursor();
    });
    onNotify(t("luau.resetDone"));
  };

  const runDryRun = () => {
    setOutputMode("console");
    setOutputOpen(true);
    const entries: ConsoleEntry[] = [];
    const errors = diagnostics.filter((item) => item.severity === "error").length;
    const warnings = diagnostics.length - errors;

    if (!code.trim()) {
      entries.push({ level: "info", text: t("luau.empty") });
      setConsoleLines(entries);
      return;
    }

    entries.push({
      level: errors > 0 ? "error" : "info",
      text:
        errors > 0
          ? t("luau.consoleSyntaxError", { errors, warnings })
          : t("luau.consoleSyntaxOk", { warnings }),
    });

    for (const item of diagnostics.slice(0, 6)) {
      entries.push({
        level: item.severity === "error" ? "error" : "warn",
        text: `${t("luau.jumpLine", { line: item.line, col: item.column })} · ${diagnosticsText(item)}`,
      });
    }

    const run = dryRunLua(code);
    if (run.length === 0) {
      entries.push({ level: "info", text: t("luau.consoleNoOutput") });
    } else {
      for (const line of run) {
        entries.push({ level: line.level, text: line.text });
      }
    }
    setConsoleLines(entries);
  };

  const share = (wantAiLink: boolean) => {
    if (!code.trim()) {
      onNotify(t("luau.empty"));
      return;
    }
    const title = activeTab.name.replace(/\.[^.]+$/, "").trim() || "script";
    onShare({ code, title, wantAiLink });
  };

  const statusColor =
    errorCount > 0 ? "#ff8f8f" : warningCount > 0 ? "#e0a58f" : "#7ea6d8";

  return (
    <section id="kod" className="scroll-mt-28 py-20 sm:py-24">
      <div className="container-page">
        <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-[0.85fr_1.15fr] lg:gap-14 xl:gap-20">
          <Reveal>
            <span className="section-kicker">{t("code.kicker")}</span>

            <h2 className="section-title">
              {t("code.titleLead")}
              <span className="text-accent">{t("code.titleHighlight")}</span>
            </h2>

            <p className="section-lead">{t("code.description")}</p>

            <div className="mt-8 grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2">
              {features.map((feature, index) => (
                <div key={feature.titleKey} className="flex items-start gap-3">
                  <span
                    className={cn(
                      "mt-0.5 grid h-8 w-8 shrink-0 place-items-center border",
                      index % 2 === 0
                        ? "border-[var(--info)] text-[var(--info)]"
                        : "border-[var(--accent)] text-[var(--accent)]",
                    )}
                  >
                    <feature.icon className="h-3.5 w-3.5" />
                  </span>
                  <div>
                    <p className="text-[0.76rem] font-semibold text-[var(--ink)]">
                      {t(feature.titleKey)}
                    </p>
                    <p className="mt-0.5 text-[0.66rem] leading-relaxed text-[var(--muted)]">
                      {t(feature.descriptionKey)}
                    </p>
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-9 flex flex-wrap items-center gap-4">
              <a href="#kesfet" className="btn btn-secondary">
                {t("code.cta")}
                <ArrowRight className="h-3.5 w-3.5" />
              </a>
              <span className="font-mono text-[0.55rem] uppercase tracking-[0.06em] text-[var(--faint)]">
                {t("code.installTime")}
              </span>
            </div>
          </Reveal>

          <Reveal delay={120} className="min-w-0">
            <div data-keep-dark className="code-window min-w-0">
              {/* Window bar */}
              <div className="code-window__bar">
                <div className="flex items-center gap-3">
                  <div className="code-window__dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </div>
                  <span aria-hidden="true" className="h-4 w-px bg-[#292c32]" />
                  <span
                    className="hidden items-center gap-1.5 font-mono text-[0.58rem] text-[#858b94] sm:flex"
                    translate="no"
                  >
                    <span className="text-[#7ea6d8]">~/mdc</span>
                    <span className="text-[#4c5158]">/</span>
                    <span className="truncate text-[#c5cbd4]">{activeTab.name}</span>
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <span className="hidden items-center gap-1.5 border border-[#292c32] px-2 py-1 font-mono text-[0.52rem] uppercase tracking-[0.05em] text-[#8d949e] sm:flex">
                    <Code2 className="h-2.5 w-2.5" />
                    {t("code.lua")}
                  </span>
                  <span className="hidden items-center gap-1.5 font-mono text-[0.52rem] uppercase tracking-[0.05em] text-[#7ea6d8] sm:flex">
                    <span className="h-1 w-1 bg-[#7ea6d8]" />
                    {t("code.engine")}
                  </span>
                </div>
              </div>

              {/* Tabs */}
              <div className="luau-tabs" role="tablist" aria-label={t("luau.tabsAria")}>
                {editor.tabs.map((tab) => {
                  const isActive = tab.id === editor.activeId;
                  return (
                    <div
                      key={tab.id}
                      className={cn("luau-tab", isActive && "luau-tab--active")}
                      role="tab"
                      aria-selected={isActive}
                    >
                      <button
                        type="button"
                        onClick={() => selectTab(tab.id)}
                        onDoubleClick={() => renameTab(tab)}
                        title={t("luau.tabRename", { name: tab.name })}
                        translate="no"
                        className="luau-tab__label"
                      >
                        {tab.name}
                      </button>
                      {editor.tabs.length > 1 && (
                        <button
                          type="button"
                          onClick={() => closeTab(tab.id)}
                          aria-label={t("luau.tabClose", { name: tab.name })}
                          className="luau-tab__close"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
                <button
                  type="button"
                  onClick={addTab}
                  aria-label={t("luau.tabAdd")}
                  title={t("luau.tabAdd")}
                  className="luau-tab__add"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>

              {/* Toolbar */}
              <div className="luau-toolbar">
                <button
                  type="button"
                  onClick={() => void copy(code, t("code.copied"))}
                  disabled={code.length === 0}
                  aria-label={t("code.copyAria")}
                  className={cn(
                    "luau-tool",
                    copied && "luau-tool--active",
                  )}
                >
                  {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copied ? t("code.copied") : t("code.copy")}
                </button>
                <button type="button" onClick={format} className="luau-tool" title={t("luau.formatHint")}>
                  <Code2 className="h-3 w-3" />
                  {t("luau.format")}
                </button>
                <button type="button" onClick={showMinify} className="luau-tool" title={t("luau.minifyHint")}>
                  <Zap className="h-3 w-3" />
                  {t("luau.minify")}
                </button>
                <button type="button" onClick={download} className="luau-tool">
                  <Download className="h-3 w-3" />
                  {t("luau.download")}
                </button>
                <button type="button" onClick={clear} className="luau-tool">
                  <Trash className="h-3 w-3" />
                  {t("luau.clear")}
                </button>
                <button type="button" onClick={reset} className="luau-tool" title={t("luau.resetHint")}>
                  <RefreshCw className="h-3 w-3" />
                  {t("luau.reset")}
                </button>

                <div className="luau-toolbar__right">
                  <button
                    type="button"
                    onClick={() => setOutputOpen((value) => !value)}
                    aria-pressed={outputOpen}
                    className={cn("luau-tool", outputOpen && "luau-tool--active")}
                  >
                    <Terminal className="h-3 w-3" />
                    {t("luau.output")}
                  </button>
                  <button
                    type="button"
                    onClick={() => share(false)}
                    className="luau-tool luau-tool--accent"
                  >
                    <ArrowRight className="h-3 w-3" />
                    {t("luau.share")}
                  </button>
                  <button
                    type="button"
                    onClick={() => share(true)}
                    className="luau-tool luau-tool--accent"
                    title={t("luau.connectAiHint")}
                  >
                    <Sparkles className="h-3 w-3" />
                    {t("luau.connectAi")}
                  </button>
                </div>
              </div>

              {/* Editor */}
              <div className="luau-editor__area">
                <div ref={gutterRef} className="luau-editor__gutter" aria-hidden="true">
                  {lines.map((_, index) => (
                    <span key={index} className={index + 1 === cursor.line ? "is-active" : undefined}>
                      {index + 1}
                    </span>
                  ))}
                </div>
                <div ref={mainRef} className="luau-editor__main">
                  <pre ref={highlightRef} className="luau-editor__highlight" aria-hidden="true" translate="no">
                    {lines.map((line, index) => (
                      <span key={index} className="luau-editor__line">
                        {line.length > 0 ? highlightLua(line) : " "}
                      </span>
                    ))}
                  </pre>
                  <textarea
                    ref={textareaRef}
                    value={code}
                    onChange={handleChange}
                    onScroll={syncScroll}
                    onKeyDown={handleKeyDown}
                    onKeyUp={syncCursor}
                    onClick={syncCursor}
                    onSelect={syncCursor}
                    onBlur={() => setCompletions(null)}
                    spellCheck={false}
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoComplete="off"
                    wrap="off"
                    aria-label={t("editor.codeAria")}
                    placeholder={t("editor.placeholder")}
                    className="luau-editor__input"
                  />

                  {completions && (
                    <div
                      className="luau-autocomplete code-scroll"
                      role="listbox"
                      aria-label={t("luau.autocompleteAria")}
                      style={{ left: completions.left, top: completions.top }}
                    >
                      {completions.items.map((item, index) => (
                        <button
                          key={`${item.label}-${index}`}
                          type="button"
                          role="option"
                          aria-selected={index === completions.index}
                          onMouseDown={(event) => {
                            event.preventDefault();
                            insertCompletion(item);
                          }}
                          onMouseEnter={() =>
                            setCompletions((current) =>
                              current ? { ...current, index } : current,
                            )
                          }
                          className={cn(
                            "luau-autocomplete__item",
                            index === completions.index && "is-active",
                          )}
                        >
                          <span className="truncate">{item.label}</span>
                          <span className="shrink-0 text-[8px] uppercase tracking-[0.04em] text-[#66707c]">
                            {item.detail}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {issuesOpen && (
                    <div className="luau-issues code-scroll" role="status">
                      {diagnostics.length === 0 ? (
                        <p className="luau-issues__empty">{t("luau.noProblems")}</p>
                      ) : (
                        diagnostics.map((item, index) => (
                          <button
                            key={`${item.code}-${item.line}-${item.column}-${index}`}
                            type="button"
                            onClick={() => jumpTo(item.line, item.column)}
                            className="luau-issues__item"
                          >
                            <AlertTriangle
                              className={cn(
                                "mt-0.5 h-2.5 w-2.5 shrink-0",
                                item.severity === "error" ? "text-[#ff8f8f]" : "text-[#e0a58f]",
                              )}
                            />
                            <span className="min-w-0 text-left">
                              <span className="block">{diagnosticsText(item)}</span>
                              <span className="mt-0.5 block font-mono text-[8px] uppercase tracking-[0.05em] text-[#66707c]">
                                {t("luau.jumpLine", { line: item.line, col: item.column })}
                              </span>
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Output / Console drawer */}
              {outputOpen && (
                <div className="luau-output">
                  <div className="luau-output__head">
                    <span className="flex items-center gap-2">
                      <Terminal className="h-3 w-3" />
                      {outputMode === "console" ? t("luau.outputTitle") : t("luau.minifyTitle")}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {outputMode === "console" && (
                        <>
                          <button type="button" onClick={runDryRun} className="luau-tool">
                            <Play className="h-2.5 w-2.5" />
                            {t("luau.dryRun")}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConsoleLines([])}
                            className="luau-tool"
                          >
                            <Trash className="h-2.5 w-2.5" />
                            {t("luau.clearConsole")}
                          </button>
                        </>
                      )}
                      {outputMode === "minify" && (
                        <button
                          type="button"
                          onClick={() => void copy(preview, t("luau.previewCopied"))}
                          disabled={!preview}
                          className="luau-tool luau-tool--active"
                        >
                          <Copy className="h-2.5 w-2.5" />
                          {t("luau.copyPreview")}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setOutputOpen(false)}
                        aria-label={t("luau.closeOutput")}
                        className="luau-tool"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  </div>

                  {outputMode === "console" ? (
                    <div className="luau-output__body code-scroll">
                      {consoleLines.length === 0 ? (
                        <p className="text-[#66707c]">
                          {t("luau.consoleIdle", { key: "Ctrl+Space" })}
                        </p>
                      ) : (
                        consoleLines.map((entry, index) => (
                          <p key={index} className={`luau-console-line is-${entry.level}`}>
                            <span className="luau-console-tag">
                              {entry.level === "print"
                                ? "print"
                                : entry.level === "warn"
                                  ? "warn"
                                  : entry.level === "error"
                                    ? "error"
                                    : "info"}
                            </span>
                            {entry.text}
                          </p>
                        ))
                      )}
                    </div>
                  ) : (
                    <div className="luau-output__body code-scroll">
                      <p className="text-[#9fb6d1]">
                        {t("luau.minifyHintText")}
                      </p>
                      <pre className="mt-1.5 whitespace-pre-wrap break-all text-[#c9d1d9]" translate="no">
                        {preview}
                      </pre>
                    </div>
                  )}
                </div>
              )}

              {/* Status bar */}
              <div className="luau-status">
                <span translate="no">
                  {t("luau.statusBase", { lines: lines.length })}
                </span>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span translate="no">{t("luau.lineCol", { line: cursor.line, col: cursor.col })}</span>
                  <button
                    type="button"
                    onClick={() => setIssuesOpen((value) => !value)}
                    aria-expanded={issuesOpen}
                    title={t("luau.issuesAria")}
                    className="luau-status__issues"
                    style={{ color: statusColor }}
                  >
                    {diagnostics.length === 0 ? (
                      <>
                        <Check className="h-2.5 w-2.5" />
                        {t("luau.noProblems")}
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="h-2.5 w-2.5" />
                        {t("luau.problems", { count: diagnostics.length })}
                      </>
                    )}
                  </button>
                  <span className="flex items-center gap-1.5 text-[#7ea6d8]">
                    <ShieldCheck className="h-2.5 w-2.5" />
                    {t("code.secure")}
                  </span>
                </div>
              </div>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
