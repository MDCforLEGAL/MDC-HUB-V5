import { useCallback, useEffect, useRef, useState } from "react";
import { useCopy } from "../hooks/useCopy";
import { useI18n } from "../i18n";
import {
  ApiError,
  createAiEditLink,
  disableAiEditLink,
  fetchAiEditLink,
  getStoredToken,
  type AiEditLink,
  type ScriptSection,
} from "../lib/api";
import { cn } from "../lib/cn";
import { Check, Clock, Copy, Loader, X } from "./Icons";

interface AiLinkModalProps {
  scriptId: string;
  section: ScriptSection;
  /** Link that was just created (shown once) before the status refresh completes. */
  initial?: { url: string; expiresAt: string | null } | null;
  onClose: () => void;
  onNotify: (message: string) => void;
}

export function AiLinkModal({
  scriptId,
  section,
  initial = null,
  onClose,
  onNotify,
}: AiLinkModalProps) {
  const { t, locale } = useI18n();
  const panelRef = useRef<HTMLDivElement>(null);
  const { copied, copy } = useCopy(onNotify);
  const [link, setLink] = useState<AiEditLink | null>(null);
  const [url, setUrl] = useState<string | null>(initial?.url ?? null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    panelRef.current?.focus();
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const token = await getStoredToken();
        if (!token) {
          if (active) setLoading(false);
          return;
        }
        const current = await fetchAiEditLink(token, scriptId);
        if (active) setLink(current);
      } catch {
        // Status is best effort; creating a new link still works.
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [scriptId]);

  const formatDate = useCallback(
    (value: string) => {
      try {
        return new Intl.DateTimeFormat(locale === "tr" ? "tr-TR" : "en-US", {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(new Date(value));
      } catch {
        return value;
      }
    },
    [locale],
  );

  const create = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const token = await getStoredToken();
      if (!token) {
        setError(t("social.signInToVote"));
        return;
      }
      const result = await createAiEditLink(token, scriptId);
      setLink(result.link);
      setUrl(result.url);
      onNotify(t("aiLink.created"));
    } catch (caught) {
      const message =
        caught instanceof ApiError && caught.message ? caught.message : t("aiLink.failed");
      setError(message);
      onNotify(message);
    } finally {
      setBusy(false);
    }
  }, [busy, onNotify, scriptId, t]);

  const disable = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const token = await getStoredToken();
      if (!token) {
        setError(t("social.signInToVote"));
        return;
      }
      const updated = await disableAiEditLink(token, scriptId);
      setLink(updated);
      setUrl(null);
      onNotify(t("aiLink.disabled"));
    } catch (caught) {
      const message =
        caught instanceof ApiError && caught.message ? caught.message : t("aiLink.failed");
      setError(message);
      onNotify(message);
    } finally {
      setBusy(false);
    }
  }, [busy, onNotify, scriptId, t]);

  const active = Boolean(link?.active);
  const statusText = link
    ? link.active
      ? t("aiLink.statusActive")
      : link.revokedAt
        ? t("aiLink.statusDisabled")
        : t("aiLink.statusExpired")
    : t("aiLink.statusNone");

  return (
    <div
      className="modal-overlay fade-in fixed inset-0 z-[75] flex items-end justify-center p-0 sm:items-center sm:p-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-link-title"
        tabIndex={-1}
        className="modal-panel modal-in relative flex max-h-[92svh] w-full max-w-xl flex-col overflow-hidden outline-none sm:max-h-[88vh]"
      >
        <span aria-hidden="true" className="absolute inset-x-0 top-0 h-px bg-[var(--accent)]" />

        <button
          type="button"
          onClick={onClose}
          aria-label={t("aiLink.close")}
          className="icon-btn absolute right-4 top-4 z-10"
        >
          <X className="h-3.5 w-3.5" />
        </button>

        <div className="code-scroll flex-1 overflow-y-auto p-5 pr-14 sm:p-7 sm:pr-16">
          <p className="section-kicker">{t("modal.aiLink")}</p>
          <h2
            id="ai-link-title"
            className="mt-2 font-display text-[1.45rem] font-bold tracking-[-0.04em] text-[var(--ink)] sm:text-[1.7rem]"
          >
            {t("aiLink.title")}
          </h2>
          <p className="mt-2 text-[0.74rem] leading-relaxed text-[var(--muted)]">
            {t("aiLink.subtitle")}
          </p>

          <div className="mt-4 border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2.5 text-[0.68rem] leading-relaxed text-[var(--muted)]">
            {section === "mdc" ? t("aiLink.mdcNote") : t("aiLink.communityNote")}
          </div>

          {url && (
            <div className="mt-4">
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={url}
                  aria-label={t("aiLink.title")}
                  onFocus={(event) => event.currentTarget.select()}
                  className="field min-w-0 flex-1 font-mono text-[10px]"
                  style={{ width: "auto" }}
                />
                <button
                  type="button"
                  onClick={() => void copy(url)}
                  className={cn(
                    "btn btn-sm shrink-0",
                    copied ? "btn-secondary text-[var(--info)]" : "btn-primary",
                  )}
                >
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? t("aiLink.copied") : t("aiLink.copy")}
                </button>
              </div>
              <p className="mt-2 font-mono text-[0.55rem] uppercase tracking-[0.06em] text-[var(--accent)]">
                {t("aiLink.showOnce")}
              </p>
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span
              className={cn(
                "inline-flex items-center gap-1.5 border px-2 py-1 font-mono text-[0.58rem] uppercase tracking-[0.06em]",
                active
                  ? "border-[var(--info)] bg-[var(--info-soft)] text-[var(--info)]"
                  : "border-[var(--line)] bg-[var(--surface-2)] text-[var(--faint)]",
              )}
            >
              <Clock className="h-3 w-3" />
              {statusText}
            </span>
            {link?.active && (
              <span className="text-[0.66rem] text-[var(--muted)]">
                {link.permanent
                  ? t("aiLink.neverExpires")
                  : t("aiLink.expiresAt", {
                      time: link.expiresAt ? formatDate(link.expiresAt) : "",
                    })}
              </span>
            )}
          </div>

          {error && (
            <p className="mt-3 rounded-lg border border-blood/35 bg-blood-deep/30 px-3 py-2 text-[11px] text-[#ffb3b3]">
              {error}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--line)] bg-[var(--surface-2)] p-4 sm:px-6">
          <button
            type="button"
            onClick={() => void create()}
            disabled={busy || loading}
            className="btn btn-primary flex-1 disabled:opacity-50 sm:flex-none"
          >
            {busy && <Loader className="h-4 w-4 animate-spin" />}
            {link?.active ? t("aiLink.createNew") : t("aiLink.create")}
          </button>
          {active && (
            <button
              type="button"
              onClick={() => void disable()}
              disabled={busy}
              className="btn btn-secondary flex-1 disabled:opacity-50 sm:flex-none"
            >
              {t("aiLink.disable")}
            </button>
          )}
          <button type="button" onClick={onClose} className="btn btn-secondary ml-auto">
            {t("aiLink.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
