import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "../auth/AuthProvider";
import type { ScriptEntry, ScriptUpdateEntry } from "../data/scripts";
import { communityToEntry } from "../hooks/useScriptLibrary";
import { useI18n } from "../i18n";
import {
  ApiError,
  getStoredToken,
  publishCommunityScript,
  updateCommunityScript,
  type CommunityScript,
  type ScriptSection,
} from "../lib/api";
import { cn } from "../lib/cn";
import { Check, Loader, X } from "./Icons";

interface PublishScriptModalProps {
  onClose: () => void;
  onPublished: (created?: CommunityScript | null, wantAiLink?: boolean) => void;
  onNotify: (message: string) => void;
  /** When set, the modal edits this site-published script instead of creating one. */
  editing?: ScriptEntry | null;
  onUpdated?: (script: ScriptEntry) => void;
  /** Seed values when the publish window opens from the Luau editor. */
  initialCode?: string;
  initialTitle?: string;
  startWithAiLink?: boolean;
}

function nextVersion(updates?: ScriptUpdateEntry[]): string {
  const latest = updates?.[0]?.version?.trim();
  if (!latest) return "1.0";
  const match = latest.match(/^(\d+)(?:\.(\d+))?/);
  if (!match) return latest;
  return `${Number(match[1])}.${Number(match[2] ?? "0") + 1}`;
}

const inputClass = "field";

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function PublishScriptModal({
  onClose,
  onPublished,
  onNotify,
  editing = null,
  onUpdated,
  initialCode,
  initialTitle,
  startWithAiLink = false,
}: PublishScriptModalProps) {
  const { t } = useI18n();
  const { signedIn, signIn, user } = useAuth();
  const isAdmin = user?.role === "admin";
  const isEdit = Boolean(editing);
  const [section, setSection] = useState<ScriptSection>(
    editing ? (editing.official ? "mdc" : "community") : isAdmin ? "mdc" : "community",
  );
  const [title, setTitle] = useState(editing?.title ?? initialTitle ?? "");
  const [game, setGame] = useState(editing?.game ?? "");
  const [description, setDescription] = useState(editing?.summary ?? "");
  const [link, setLink] = useState(editing?.link ?? "");
  const [bannerUrl, setBannerUrl] = useState(editing?.bannerUrl ?? "");
  const [thumbnailUrl, setThumbnailUrl] = useState(editing?.thumbnailUrl ?? "");
  const [premium, setPremium] = useState(Boolean(editing?.premium));
  const [keyless, setKeyless] = useState(editing ? editing.keyless !== false : true);
  const [tags, setTags] = useState(editing?.tags.join(", ") ?? "");
  const [code, setCode] = useState(editing?.code ?? initialCode ?? "");
  const [updateVersion, setUpdateVersion] = useState(() => nextVersion(editing?.updates));
  const [updateNote, setUpdateNote] = useState("");
  const [wantAiLink, setWantAiLink] = useState(startWithAiLink);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    panelRef.current?.focus();
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();

    if (!signedIn) {
      signIn();
      return;
    }

    const token = await getStoredToken();
    if (!token) {
      signIn();
      return;
    }

    if (title.trim().length < 3 || game.trim().length < 2 || code.trim().length < 10) {
      setError(t("publish.required"));
      return;
    }

    const trimmedLink = link.trim();
    if (trimmedLink && !isHttpUrl(trimmedLink)) {
      setError(t("publish.invalidLink"));
      return;
    }

    const trimmedBanner = bannerUrl.trim();
    const trimmedThumbnail = thumbnailUrl.trim();
    if (
      (trimmedBanner && !isHttpUrl(trimmedBanner)) ||
      (trimmedThumbnail && !isHttpUrl(trimmedThumbnail))
    ) {
      setError(t("publish.invalidMedia"));
      return;
    }

    const parsedTags = tags
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean)
      .slice(0, 5);

    setBusy(true);
    setError(null);

    try {
      if (editing) {
        const updated = await updateCommunityScript(token, editing.id, {
          title: title.trim(),
          game: game.trim(),
          description: description.trim(),
          code,
          link: trimmedLink,
          bannerUrl: trimmedBanner,
          thumbnailUrl: trimmedThumbnail,
          premium,
          keyless,
          tags: parsedTags,
          update: updateNote.trim()
            ? { version: updateVersion.trim() || "1.0", note: updateNote.trim() }
            : undefined,
        });
        if (updated) onUpdated?.(communityToEntry(updated));
        onPublished();
        return;
      }

      const created = await publishCommunityScript(token, {
        section,
        title: title.trim(),
        game: game.trim(),
        description: description.trim(),
        code,
        link: trimmedLink,
        bannerUrl: trimmedBanner,
        thumbnailUrl: trimmedThumbnail,
        premium,
        keyless,
        tags: parsedTags,
      });
      onPublished(created, wantAiLink);
    } catch (caught) {
      const message =
        caught instanceof ApiError && caught.message
          ? caught.message
          : t(isEdit ? "edit.failed" : "publish.failed");
      setError(message);
      onNotify(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-overlay fade-in fixed inset-0 z-[75] flex items-end justify-center p-0 sm:items-center sm:p-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="publish-title"
        tabIndex={-1}
        onSubmit={submit}
        className="modal-panel modal-in relative flex max-h-[92svh] w-full max-w-2xl flex-col overflow-hidden outline-none sm:max-h-[88vh]"
      >
        <span
          aria-hidden="true"
          className="absolute inset-x-0 top-0 h-px bg-[var(--accent)]"
        />

        <button
          type="button"
          onClick={onClose}
          aria-label={t("publish.cancel")}
          className="icon-btn absolute right-4 top-4 z-10"
        >
          <X className="h-3.5 w-3.5" />
        </button>

        <div className="code-scroll flex-1 overflow-y-auto p-5 pr-14 sm:p-7 sm:pr-16">
          <p className="section-kicker">
            {t(isEdit ? "edit.kicker" : "publish.kicker")}
          </p>
          <h2
            id="publish-title"
            className="mt-2 font-display text-[1.45rem] font-bold tracking-[-0.04em] text-[var(--ink)] sm:text-[1.7rem]"
          >
            {t(isEdit ? "edit.title" : "publish.title")}
          </h2>
          <p className="mt-2 text-[0.74rem] leading-relaxed text-[var(--muted)]">
            {t(isEdit ? "edit.subtitle" : "publish.subtitle")}
          </p>

          {isEdit && (
            <div className="mt-4 border border-[var(--accent)] bg-[var(--accent-soft)] px-3 py-2.5">
              <p className="text-[0.74rem] font-semibold text-[var(--accent)]">
                {section === "mdc" ? t("publish.sectionMdc") : t("publish.sectionCommunity")}
              </p>
              <p className="mt-0.5 text-[0.66rem] leading-relaxed text-[var(--muted)]">
                {t("edit.sectionNote")}
              </p>
            </div>
          )}

          {isEdit && (
            <div className="mt-4 border border-[var(--line)] bg-[var(--surface-2)] p-3">
              <p className="field-label mb-1.5">{t("edit.sectionLabel")}</p>
              <div className="grid gap-3 sm:grid-cols-[150px_1fr]">
                <label className="block">
                  <span className="field-label mb-1.5">{t("edit.versionLabel")}</span>
                  <input
                    value={updateVersion}
                    onChange={(event) => setUpdateVersion(event.target.value)}
                    placeholder="1.0"
                    maxLength={20}
                    className={inputClass}
                  />
                </label>
                <label className="block">
                  <span className="field-label mb-1.5">{t("edit.noteLabel")}</span>
                  <input
                    value={updateNote}
                    onChange={(event) => setUpdateNote(event.target.value)}
                    placeholder={t("edit.notePlaceholder")}
                    maxLength={600}
                    className={inputClass}
                  />
                </label>
              </div>
              <p className="mt-1.5 font-mono text-[0.55rem] uppercase tracking-[0.06em] text-[var(--faint)]">
                {t("edit.noteHint")}
              </p>
            </div>
          )}

          {!isEdit && (isAdmin ? (
            <div className="mt-4">
              <span className="field-label mb-1.5">
                {t("publish.sectionLabel")}
              </span>
              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setSection("mdc")}
                  aria-pressed={section === "mdc"}
                  className={cn(
                    "border px-3 py-2.5 text-left transition-colors",
                    section === "mdc"
                      ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                      : "border-[var(--line)] bg-[var(--surface-2)] hover:border-[var(--line-strong)]",
                  )}
                >
                  <span
                    className={cn(
                      "block text-[11.5px] font-medium",
                      section === "mdc" ? "text-[var(--accent)]" : "text-[var(--ink-soft)]",
                    )}
                  >
                    {t("publish.sectionMdc")}
                  </span>
                  <span className="mt-0.5 block text-[10px] leading-relaxed text-white/35">
                    {t("publish.sectionMdcDesc")}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setSection("community")}
                  aria-pressed={section === "community"}
                  className={cn(
                    "border px-3 py-2.5 text-left transition-colors",
                    section === "community"
                      ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                      : "border-[var(--line)] bg-[var(--surface-2)] hover:border-[var(--line-strong)]",
                  )}
                >
                  <span
                    className={cn(
                      "block text-[11.5px] font-medium",
                      section === "community" ? "text-[var(--accent)]" : "text-[var(--ink-soft)]",
                    )}
                  >
                    {t("publish.sectionCommunity")}
                  </span>
                  <span className="mt-0.5 block text-[10px] leading-relaxed text-white/35">
                    {t("publish.sectionCommunityDesc")}
                  </span>
                </button>
              </div>
              <p className="mt-1.5 font-mono text-[8px] uppercase tracking-[0.14em] text-white/20">
                {t("publish.sectionHint")}
              </p>
            </div>
          ) : (
            <div className="mt-4 border border-[var(--accent)] bg-[var(--accent-soft)] px-3 py-2.5">
              <p className="text-[0.74rem] font-semibold text-[var(--accent)]">
                {t("publish.sectionCommunity")}
              </p>
              <p className="mt-0.5 text-[0.66rem] leading-relaxed text-[var(--muted)]">
                {t("publish.memberNote")}
              </p>
            </div>
          ))}

          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="field-label mb-1.5">
                {t("publish.game")}
              </span>
              <input
                value={game}
                onChange={(event) => setGame(event.target.value)}
                placeholder={t("publish.gamePlaceholder")}
                maxLength={80}
                className={inputClass}
              />
            </label>
            <label className="block">
              <span className="field-label mb-1.5">
                {t("publish.name")}
              </span>
              <input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={t("publish.namePlaceholder")}
                maxLength={140}
                className={inputClass}
              />
            </label>
          </div>

          <label className="mt-3 block">
            <span className="field-label mb-1.5">
              {t("publish.description")}
            </span>
            <input
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={600}
              className={inputClass}
            />
          </label>

          <label className="mt-3 block">
            <span className="field-label mb-1.5">
              {t("publish.link")}
            </span>
            <input
              value={link}
              onChange={(event) => setLink(event.target.value)}
              placeholder={t("publish.linkPlaceholder")}
              maxLength={400}
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className={inputClass}
            />
          </label>

          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="field-label mb-1.5">
                {t("publish.bannerLabel")}
              </span>
              <input
                value={bannerUrl}
                onChange={(event) => setBannerUrl(event.target.value)}
                placeholder={t("publish.bannerPlaceholder")}
                maxLength={400}
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className={inputClass}
              />
              {isHttpUrl(bannerUrl.trim()) && (
                <span className="publish-media-preview publish-media-preview--banner">
                  <img
                    src={bannerUrl.trim()}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={(event) => {
                      const box = event.currentTarget.parentElement;
                      if (box) box.style.display = "none";
                    }}
                  />
                </span>
              )}
            </label>
            <label className="block">
              <span className="field-label mb-1.5">
                {t("publish.thumbnailLabel")}
              </span>
              <input
                value={thumbnailUrl}
                onChange={(event) => setThumbnailUrl(event.target.value)}
                placeholder={t("publish.thumbnailPlaceholder")}
                maxLength={400}
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className={inputClass}
              />
              {isHttpUrl(thumbnailUrl.trim()) && (
                <span className="publish-media-preview publish-media-preview--thumb">
                  <img
                    src={thumbnailUrl.trim()}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={(event) => {
                      const box = event.currentTarget.parentElement;
                      if (box) box.style.display = "none";
                    }}
                  />
                </span>
              )}
            </label>
          </div>
          <p className="mt-1.5 font-mono text-[0.55rem] uppercase tracking-[0.06em] text-[var(--faint)]">
            {t("publish.mediaHint")}
          </p>

          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div>
              <span className="field-label mb-1.5 block">{t("publish.pricing")}</span>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { value: false, label: t("publish.free") },
                  { value: true, label: t("publish.paid") },
                ].map((option) => (
                  <button
                    key={option.label}
                    type="button"
                    onClick={() => setPremium(option.value)}
                    aria-pressed={premium === option.value}
                    className={cn(
                      "border px-3 py-2 text-[11.5px] font-medium transition-colors",
                      premium === option.value
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                        : "border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink-soft)] hover:border-[var(--line-strong)]",
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <span className="field-label mb-1.5 block">{t("publish.access")}</span>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { value: true, label: t("publish.keyless") },
                  { value: false, label: t("publish.key") },
                ].map((option) => (
                  <button
                    key={option.label}
                    type="button"
                    onClick={() => setKeyless(option.value)}
                    aria-pressed={keyless === option.value}
                    className={cn(
                      "border px-3 py-2 text-[11.5px] font-medium transition-colors",
                      keyless === option.value
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                        : "border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink-soft)] hover:border-[var(--line-strong)]",
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <label className="mt-3 block">
            <span className="field-label mb-1.5">
              {t("publish.tagsField")}
            </span>
            <input
              value={tags}
              onChange={(event) => setTags(event.target.value)}
              placeholder="Auto Farm, ESP, Keyless"
              className={inputClass}
            />
          </label>

          <label className="mt-3 block">
            <span className="field-label mb-1.5">
              {t("publish.codeField")}
            </span>
            <textarea
              value={code}
              onChange={(event) => setCode(event.target.value)}
              rows={9}
              spellCheck={false}
              placeholder={'-- loadstring(game:HttpGet("..."))()'}
              className="field resize-y font-mono"
            />
          </label>

          <p className="mt-2 font-mono text-[0.55rem] uppercase tracking-[0.06em] text-[var(--faint)]">
            {t("publish.hint")}
          </p>
          <p className="mt-1 font-mono text-[0.55rem] uppercase tracking-[0.06em] text-[var(--accent)]">
            {t("publish.verifiedHint", { count: 5 })}
          </p>

          {!isEdit && (
            <button
              type="button"
              onClick={() => setWantAiLink((value) => !value)}
              aria-pressed={wantAiLink}
              className={cn(
                "mt-4 flex w-full items-start gap-2.5 border px-3 py-2.5 text-left transition-colors",
                wantAiLink
                  ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                  : "border-[var(--line)] bg-[var(--surface-2)] hover:border-[var(--line-strong)]",
              )}
            >
              <span
                className={cn(
                  "mt-0.5 grid h-3.5 w-3.5 shrink-0 place-items-center border",
                  wantAiLink
                    ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                    : "border-[var(--line-strong)]",
                )}
              >
                {wantAiLink && <Check className="h-2.5 w-2.5" />}
              </span>
              <span>
                <span className="block text-[11.5px] font-medium text-[var(--ink-soft)]">
                  {t("aiLink.afterPublish")}
                </span>
                <span className="mt-0.5 block text-[10px] leading-relaxed text-[var(--muted)]">
                  {t("aiLink.afterPublishHint")}
                </span>
              </span>
            </button>
          )}

          {error && (
            <p className="mt-3 rounded-lg border border-blood/35 bg-blood-deep/30 px-3 py-2 text-[11px] text-[#ffb3b3]">
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center gap-2 border-t border-[var(--line)] bg-[var(--surface-2)] p-4 sm:px-6">
          <button
            type="submit"
            disabled={busy}
            className="btn btn-primary flex-1 disabled:opacity-50 sm:flex-none"
          >
            {busy && <Loader className="h-4 w-4 animate-spin" />}
            {busy
              ? t(isEdit ? "edit.submitting" : "publish.submitting")
              : t(isEdit ? "edit.submit" : "publish.submit")}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-secondary flex-1 sm:flex-none"
          >
            {t("publish.cancel")}
          </button>
          {!signedIn && (
            <span className="ml-auto hidden text-[10px] text-white/30 sm:block">
              {t("social.signInToVote")}
            </span>
          )}
        </div>
      </form>
    </div>
  );
}
