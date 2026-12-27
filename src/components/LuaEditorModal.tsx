import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useAuth } from "../auth/AuthProvider";
import { useCopy } from "../hooks/useCopy";
import { useI18n } from "../i18n";
import { cn } from "../lib/cn";
import { highlightLua } from "../lib/highlight";
import { analyzeLua, type LuaDoctorResult } from "../lib/luaDoctor";
import { CodeBlock } from "./CodeBlock";
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Download,
  Loader,
  ShieldCheck,
  Trash,
  X,
  Zap,
} from "./Icons";

interface LuaEditorModalProps {
  onClose: () => void;
  onNotify: (message: string) => void;
}

const MAX_FILE_CHARS = 200_000;

const SAMPLE_CODE = `-- MDC HUB · Lua örneği
local Players = game:GetService("Players")
local player = Players.LocalPlayer

print(("[MDC] Merhaba, %s"):format(player.Name))`;

/** Wraps Lua source in a loadstring call that executes the embedded source. */
export function toLoadstring(source: string, fileName: string): string {
  const body = source.replace(/\n+$/, "");
  let level = 0;
  while (body.includes(`]${"=".repeat(level)}]`)) level += 1;
  const open = `[${"=".repeat(level)}[`;
  const close = `]${"=".repeat(level)}]`;
  const label = fileName.trim() || "script.lua";
  return `-- ${label} · loadstring\nloadstring(${open}\n${body}\n${close})()`;
}

export function LuaEditorModal({ onClose, onNotify }: LuaEditorModalProps) {
  const { t } = useI18n();
  const { signedIn, signIn } = useAuth();
  const { copied, copy } = useCopy(onNotify);
  const [code, setCode] = useState("");
  const [fileName, setFileName] = useState("script.lua");
  const [wrapLoadstring, setWrapLoadstring] = useState(false);
  const [reading, setReading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [doctor, setDoctor] = useState<LuaDoctorResult | null>(null);
  const [doctorFailed, setDoctorFailed] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const highlightRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const lines = useMemo(() => code.split("\n"), [code]);
  const output = useMemo(
    () => (wrapLoadstring ? toLoadstring(code, fileName) : code),
    [code, fileName, wrapLoadstring],
  );

  const updateCode = useCallback((next: string) => {
    setCode(next);
    setDoctor(null);
    setDoctorFailed(false);
  }, []);

  const runDoctor = async () => {
    if (checking || code.trim().length === 0) return;
    setChecking(true);
    setDoctorFailed(false);
    try {
      const result = await analyzeLua(code);
      setDoctor(result);
      if (result.changed) {
        setCode(result.fixed);
        onNotify(t("editor.doctorFixed", { count: result.fixedCount }));
      } else if (result.diagnostics.length === 0) {
        onNotify(t("editor.doctorClean"));
      }
    } catch {
      setDoctor(null);
      setDoctorFailed(true);
      onNotify(t("editor.doctorUnavailable"));
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    panelRef.current?.focus();
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const syncScroll = useCallback(() => {
    const input = textareaRef.current;
    if (!input) return;
    if (highlightRef.current) {
      highlightRef.current.scrollTop = input.scrollTop;
      highlightRef.current.scrollLeft = input.scrollLeft;
    }
    if (gutterRef.current) gutterRef.current.scrollTop = input.scrollTop;
  }, []);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Tab") return;
    event.preventDefault();

    const input = event.currentTarget;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const value = input.value;
    const next = `${value.slice(0, start)}  ${value.slice(end)}`;
    updateCode(next);

    window.requestAnimationFrame(() => {
      input.selectionStart = start + 2;
      input.selectionEnd = start + 2;
    });
  };

  const openFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setReading(true);
    try {
      if (file.size > MAX_FILE_CHARS) {
        onNotify(t("editor.fileTooLarge"));
        return;
      }
      const text = await file.text();
      if (text.length > MAX_FILE_CHARS) {
        onNotify(t("editor.fileTooLarge"));
        return;
      }
      updateCode(text);
      setFileName(file.name || "script.lua");
      window.requestAnimationFrame(() => textareaRef.current?.focus());
    } catch {
      onNotify(t("editor.fileReadFailed"));
    } finally {
      setReading(false);
    }
  };

  const download = () => {
    const base = fileName.replace(/\.[^.]+$/, "").trim() || "script";
    const name = wrapLoadstring ? `${base}-loadstring.lua` : `${base}.lua`;
    const blob = new Blob([output], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    onNotify(t("editor.downloaded"));
  };

  const clear = () => {
    updateCode("");
    setFileName("script.lua");
    onNotify(t("editor.cleared"));
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const overlayClass =
    "modal-overlay fade-in fixed inset-0 z-[85] flex items-end justify-center p-0 sm:items-center sm:p-6";

  if (!signedIn) {
    return (
      <div
        className={overlayClass}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="lua-editor-signin-title"
          tabIndex={-1}
          className="modal-panel modal-in relative w-full max-w-md p-6 outline-none sm:p-7"
        >
          <button
            type="button"
            onClick={onClose}
            aria-label={t("editor.closeAria")}
            className="icon-btn absolute right-4 top-4"
          >
            <X className="h-3.5 w-3.5" />
          </button>
          <span className="grid h-10 w-10 place-items-center border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]">
            <Code2 className="h-4 w-4" />
          </span>
          <h2
            id="lua-editor-signin-title"
            className="mt-4 font-display text-[1.35rem] font-bold leading-tight tracking-[-0.03em] text-[var(--ink)]"
          >
            {t("editor.signInTitle")}
          </h2>
          <p className="mt-2 text-[0.76rem] leading-relaxed text-[var(--muted)]">
            {t("editor.signInBody")}
          </p>
          <button
            type="button"
            onClick={() => signIn()}
            className="btn btn-primary mt-5 w-full"
          >
            {t("editor.signIn")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={overlayClass}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="lua-editor-title"
        tabIndex={-1}
        className="modal-panel modal-in relative flex max-h-[94svh] w-full max-w-4xl flex-col overflow-hidden outline-none"
      >
        <span aria-hidden="true" className="absolute inset-x-0 top-0 h-px bg-[var(--accent)]" />

        <div className="flex items-start justify-between gap-3 border-b border-[var(--line)] px-4 py-3.5 pr-12 sm:px-5">
          <div className="min-w-0">
            <p className="section-kicker">{t("editor.kicker")}</p>
            <h2
              id="lua-editor-title"
              className="mt-1 font-display text-[1.25rem] font-bold leading-tight tracking-[-0.03em] text-[var(--ink)] sm:text-[1.45rem]"
            >
              {t("editor.title")}
            </h2>
            <p className="mt-1 hidden text-[0.7rem] leading-relaxed text-[var(--muted)] sm:block">
              {t("editor.subtitle")}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label={t("editor.closeAria")}
          className="icon-btn absolute right-4 top-4"
        >
          <X className="h-3.5 w-3.5" />
        </button>

        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] bg-[var(--surface-2)] px-4 py-2.5 sm:px-5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".lua,.txt,text/plain"
            className="hidden"
            onChange={(event) => void openFile(event)}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={reading}
            className="btn btn-secondary btn-sm disabled:opacity-50"
          >
            {reading ? <Loader className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3 rotate-180" />}
            {t("editor.openFile")}
          </button>
          <button
            type="button"
            onClick={() => updateCode(SAMPLE_CODE)}
            className="btn btn-secondary btn-sm"
          >
            <Code2 className="h-3 w-3" />
            {t("editor.sample")}
          </button>
          <button
            type="button"
            onClick={clear}
            className="btn btn-secondary btn-sm"
          >
            <Trash className="h-3 w-3" />
            {t("editor.clear")}
          </button>
          <button
            type="button"
            onClick={() => void runDoctor()}
            disabled={checking || code.trim().length === 0}
            className="btn btn-secondary btn-sm disabled:opacity-50"
          >
            {checking ? (
              <Loader className="h-3 w-3 animate-spin" />
            ) : (
              <ShieldCheck className="h-3 w-3" />
            )}
            {checking ? t("editor.doctorChecking") : t("editor.doctor")}
          </button>

          <button
            type="button"
            onClick={() => setWrapLoadstring((value) => !value)}
            aria-pressed={wrapLoadstring}
            className={cn(
              "ml-auto inline-flex items-center gap-1.5 border px-2.5 py-1.5 text-[0.66rem] font-semibold transition-colors",
              wrapLoadstring
                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--line-strong)] hover:text-[var(--ink)]",
            )}
          >
            <Zap className="h-3 w-3" />
            {t("editor.loadstring")}
            <span className="font-mono text-[0.55rem] uppercase tracking-[0.04em] opacity-70">
              {wrapLoadstring ? t("editor.loadstringOn") : t("editor.loadstringOff")}
            </span>
          </button>
        </div>

        <div className="code-scroll flex-1 overflow-y-auto p-4 sm:p-5">
          <div className="lua-editor">
            <div className="lua-editor__bar">
              <span className="flex items-center gap-2">
                <span className="flex gap-1" aria-hidden="true">
                  <span className="h-1.5 w-1.5 bg-[#d0263a]" />
                  <span className="h-1.5 w-1.5 bg-[#3b3e45]" />
                  <span className="h-1.5 w-1.5 bg-[#5c8fc8]" />
                </span>
                {fileName || "script.lua"}
              </span>
              <span className="hidden sm:inline">Lua 5.1</span>
            </div>

            <div className="lua-editor__area">
              <div ref={gutterRef} className="lua-editor__gutter" aria-hidden="true">
                {lines.map((_, index) => (
                  <span key={index}>{index + 1}</span>
                ))}
              </div>
              <div className="lua-editor__main">
                <pre ref={highlightRef} className="lua-editor__highlight" aria-hidden="true">
                  {lines.map((line, index) => (
                    <span key={index} className="lua-editor__line">
                      {line.length > 0 ? highlightLua(line) : " "}
                    </span>
                  ))}
                </pre>
                <textarea
                  ref={textareaRef}
                  value={code}
                  onChange={(event) => updateCode(event.target.value)}
                  onScroll={syncScroll}
                  onKeyDown={handleKeyDown}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="off"
                  wrap="off"
                  aria-label={t("editor.codeAria")}
                  placeholder={t("editor.placeholder")}
                  className="lua-editor__input"
                />
              </div>
            </div>

            <div className="lua-editor__status">
              <span>{t("editor.lines", { count: lines.length })}</span>
              <span>{t("editor.chars", { count: code.length })}</span>
            </div>
          </div>

          {doctor && (
            <div className="mt-4 border border-[var(--line)] bg-[var(--surface)]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] px-3 py-2">
                <p className="field-label">{t("editor.doctorPanelTitle")}</p>
                <span
                  className={cn(
                    "font-mono text-[0.6rem] uppercase tracking-[0.06em]",
                    doctor.errors > 0
                      ? "text-[#ff8f8f]"
                      : doctor.warnings > 0
                        ? "text-[var(--accent)]"
                        : "text-[var(--info)]",
                  )}
                >
                  {doctor.diagnostics.length === 0
                    ? t("editor.doctorClean")
                    : t("editor.doctorIssues", { count: doctor.diagnostics.length })}
                </span>
              </div>
              {doctor.diagnostics.length > 0 && (
                <ul className="max-h-[180px] divide-y divide-[var(--line)] overflow-y-auto">
                  {doctor.diagnostics.map((item, index) => (
                    <li
                      key={`${item.code}-${item.line}-${item.column}-${index}`}
                      className="flex items-start gap-2 px-3 py-2 text-[0.68rem] leading-relaxed"
                    >
                      <AlertTriangle
                        className={cn(
                          "mt-0.5 h-3 w-3 shrink-0",
                          item.severity === "error" ? "text-[#ff8f8f]" : "text-[var(--accent)]",
                        )}
                      />
                      <div className="min-w-0">
                        <p className="text-[var(--ink)]">{item.message}</p>
                        <p className="mt-0.5 font-mono text-[0.58rem] uppercase tracking-[0.05em] text-[var(--muted)]">
                          {t("editor.doctorLine", { line: item.line, column: item.column })} ·{" "}
                          {item.severity === "error"
                            ? t("editor.doctorError")
                            : t("editor.doctorWarning")}{" "}
                          · {item.code}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {doctorFailed && (
            <p className="mt-3 border border-blood/35 bg-blood-deep/25 px-3 py-2 text-[0.68rem] text-[#ffc4c4]/80">
              {t("editor.doctorUnavailable")}
            </p>
          )}

          {wrapLoadstring && (
            <div className="mt-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="field-label">{t("editor.outputTitle")}</p>
                  <p className="mt-0.5 text-[0.64rem] text-[var(--muted)]">
                    {t("editor.outputHint")}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void copy(output, t("editor.copiedLoadstring"))}
                  disabled={output.length === 0}
                  className="inline-flex items-center gap-1.5 border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 py-1.5 text-[0.64rem] font-semibold text-[var(--accent)] transition-colors hover:bg-[var(--accent)] hover:text-black disabled:opacity-40"
                >
                  <Copy className="h-3 w-3" />
                  {t("editor.copyLoadstring")}
                </button>
              </div>
              <div data-keep-dark className="code-window">
                <CodeBlock code={output} className="max-h-[180px]" />
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--line)] bg-[var(--surface-2)] p-4 sm:px-5">
          <button
            type="button"
            onClick={() => void copy(output, t("editor.copied"))}
            disabled={output.length === 0}
            className={cn(
              "btn flex-1 disabled:opacity-40 sm:flex-none",
              copied ? "btn-secondary text-[var(--info)]" : "btn-primary",
            )}
          >
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copied
              ? t("editor.copied")
              : wrapLoadstring
                ? t("editor.copyLoadstring")
                : t("editor.copy")}
          </button>
          <button
            type="button"
            onClick={download}
            disabled={output.length === 0}
            className="btn btn-secondary flex-1 disabled:opacity-40 sm:flex-none"
          >
            <Download className="h-3.5 w-3.5" />
            {t("editor.download")}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-secondary ml-auto"
          >
            {t("editor.cancel")}
          </button>
        </div>
      </div>
    </div>
  );
}
