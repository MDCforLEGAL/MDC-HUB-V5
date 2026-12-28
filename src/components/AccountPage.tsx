import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { useI18n, type MessageKey } from "../i18n";
import { cn } from "../lib/cn";
import { timeAgo } from "../lib/format";
import {
  ApiError,
  fetchAdminUsers,
  fetchProfile,
  getStoredToken,
  removeProfileBanner,
  renameAccount,
  setKofiSupporter,
  updateProfile,
  updateUserRole,
  uploadProfileAvatar,
  uploadProfileBanner,
  PROFILE_AVATAR_MAX_BYTES,
  PROFILE_AVATAR_TYPES,
  PROFILE_BANNER_MAX_BYTES,
  PROFILE_BANNER_TYPES,
  type AchievementId,
  type AchievementState,
  type AdminUserSummary,
  type AuthRole,
  type Profile,
  type ProfileFontId,
  type ProfileFrameId,
  type ProfileLink,
} from "../lib/api";
import {
  PROFILE_FONTS,
  PROFILE_FRAMES,
  animatedUnlocked,
  fontUnlocked,
  frameUnlocked,
  resolveCustomization,
} from "../lib/customization";
import { KOFI_URL } from "../lib/links";
import {
  ArrowRight,
  BadgeCheck,
  Check,
  KoFi,
  Link2,
  Loader,
  Lock,
  MessageCircle,
  Pencil,
  Plus,
  Search,
  Share2,
  ShieldCheck,
  Sparkles,
  Star,
  Users,
  X,
  Zap,
} from "./Icons";
import { UserAvatar } from "./UserAvatar";
import { VerifiedMark } from "./VerifiedMark";

const LEVEL_TITLES: MessageKey[] = [
  "level.1",
  "level.2",
  "level.3",
  "level.4",
  "level.5",
  "level.6",
  "level.7",
  "level.8",
  "level.9",
  "level.10",
];

export const ACHIEVEMENT_ICONS: Record<AchievementId, typeof Star> = {
  first_script: Star,
  scripts_20: Sparkles,
  comments_5: MessageCircle,
  comments_25: MessageCircle,
  likes_10: Check,
  likes_100: Zap,
  critic_10: ShieldCheck,
  popular_25: Users,
  level_5: Zap,
  verified: BadgeCheck,
};

export function levelTitle(level: number): MessageKey {
  const index = Math.min(Math.max(level, 1), LEVEL_TITLES.length) - 1;
  return LEVEL_TITLES[index];
}

function Bar({ value }: { value: number }) {
  return (
    <div className="h-1.5 w-full overflow-hidden bg-[var(--line)]">
      <div
        className="h-full bg-[var(--info)] transition-[width] duration-500"
        style={{ width: `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%` }}
      />
    </div>
  );
}

interface AccountPageProps {
  onAuth: () => void;
  onNotify: (message: string) => void;
}

export function AccountPage({ onAuth, onNotify }: AccountPageProps) {
  const { t, locale } = useI18n();
  const { user, signedIn, status, signIn, refresh } = useAuth();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftUsername, setDraftUsername] = useState("");
  const [draftDisplayName, setDraftDisplayName] = useState("");
  const [draftBio, setDraftBio] = useState("");
  const [draftBannerUrl, setDraftBannerUrl] = useState("");
  const [draftBannerFile, setDraftBannerFile] = useState<File | null>(null);
  const [draftAvatarUrl, setDraftAvatarUrl] = useState("");
  const [draftAvatarFile, setDraftAvatarFile] = useState<File | null>(null);
  const [draftAvatarLink, setDraftAvatarLink] = useState("");
  const [avatarDirty, setAvatarDirty] = useState(false);
  const [avatarMenuOpen, setAvatarMenuOpen] = useState(false);
  const [avatarLinkOpen, setAvatarLinkOpen] = useState(false);
  const [draftLinks, setDraftLinks] = useState<ProfileLink[]>([]);
  const [draftFrame, setDraftFrame] = useState<ProfileFrameId>("");
  const [draftFont, setDraftFont] = useState<ProfileFontId>("");
  const [draftAnimated, setDraftAnimated] = useState(false);
  const [saving, setSaving] = useState(false);
  const [unlockQueue, setUnlockQueue] = useState<AchievementState[]>([]);

  const load = useCallback(async () => {
    const token = await getStoredToken();
    if (!token) return;

    setLoading(true);
    setFailed(false);
    try {
      setProfile(await fetchProfile(token));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!signedIn) {
      setProfile(null);
      setEditing(false);
      return;
    }
    void load();
  }, [signedIn, load]);

  useEffect(() => {
    if (!profile) return;

    const storageKey = `mdc-hub.achievements.${profile.user.id}`;
    const unlocked = profile.achievements.filter((item) => item.unlocked).map((item) => item.id);
    let seen: string[] | null = null;

    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          seen = parsed.filter((id): id is string => typeof id === "string");
        }
      }
    } catch {
      // Storage can be unavailable; only the in-page badge animation remains.
    }

    if (seen === null) {
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(unlocked));
      } catch {
        // Nothing else to do.
      }
      return;
    }

    const fresh = new Set(unlocked.filter((id) => !seen?.includes(id)));
    if (fresh.size > 0) {
      setUnlockQueue((previous) => [
        ...previous,
        ...profile.achievements.filter(
          (item) => fresh.has(item.id) && !previous.some((queued) => queued.id === item.id),
        ),
      ]);
    }

    try {
      window.localStorage.setItem(storageKey, JSON.stringify(unlocked));
    } catch {
      // Nothing else to do.
    }
  }, [profile]);

  useEffect(() => {
    if (unlockQueue.length === 0) return;
    const timer = window.setTimeout(() => setUnlockQueue((queue) => queue.slice(1)), 5200);
    return () => window.clearTimeout(timer);
  }, [unlockQueue]);

  const admin = user?.role === "admin";
  const canEditName =
    profile?.user.role === "admin" || profile?.user.role === "moderator";
  const [adminUsers, setAdminUsers] = useState<AdminUserSummary[]>([]);
  const [adminQuery, setAdminQuery] = useState("");
  const [adminLoading, setAdminLoading] = useState(false);
  const [roleBusy, setRoleBusy] = useState<string | null>(null);
  const [supporterBusy, setSupporterBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!admin) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        const token = await getStoredToken();
        if (!token) return;

        setAdminLoading(true);
        fetchAdminUsers(token, adminQuery, controller.signal)
          .then((rows) => setAdminUsers(rows))
          .catch(() => {
            // Keep the previous list when the API is offline.
          })
          .finally(() => setAdminLoading(false));
      })();
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [admin, adminQuery]);

  const changeRole = useCallback(
    async (target: AdminUserSummary, next: AuthRole) => {
      const token = await getStoredToken();
      if (!token || roleBusy || next === target.role) return;

      setRoleBusy(target.id);
      try {
        await updateUserRole(token, target.id, next);
        setAdminUsers((previous) =>
          previous.map((row) => (row.id === target.id ? { ...row, role: next } : row)),
        );
        onNotify(t("account.roleUpdated", { name: target.displayName }));
      } catch (error) {
        onNotify(
          error instanceof ApiError && error.code === "protected_account"
            ? t("account.roleProtected")
            : t("account.roleFailed"),
        );
      } finally {
        setRoleBusy(null);
      }
    },
    [onNotify, roleBusy, t],
  );

  const toggleSupporter = useCallback(
    async (target: AdminUserSummary) => {
      const token = await getStoredToken();
      if (!token || supporterBusy) return;

      setSupporterBusy(target.id);
      try {
        const updated = await setKofiSupporter(token, target.id, !target.supporter);
        setAdminUsers((previous) =>
          previous.map((row) =>
            row.id === target.id ? { ...row, supporter: Boolean(updated.supporter) } : row,
          ),
        );
        onNotify(t("account.kofiUpdated", { name: target.displayName }));
      } catch {
        onNotify(t("account.roleFailed"));
      } finally {
        setSupporterBusy(null);
      }
    },
    [onNotify, supporterBusy, t],
  );

  const startEditing = useCallback(() => {
    if (!profile) return;
    const resolved = resolveCustomization(
      profile.user.customization,
      profile.level,
      Boolean(profile.user.supporter),
    );
    setDraftUsername(profile.user.username);
    setDraftDisplayName(profile.user.displayName);
    setDraftBio(profile.user.bio ?? "");
    setDraftBannerUrl((previous) => {
      if (previous.startsWith("blob:")) URL.revokeObjectURL(previous);
      return profile.user.customization?.bannerUrl ?? "";
    });
    setDraftBannerFile(null);
    setDraftAvatarUrl((previous) => {
      if (previous.startsWith("blob:")) URL.revokeObjectURL(previous);
      return profile.user.avatarUrl ?? "";
    });
    setDraftAvatarFile(null);
    setDraftAvatarLink("");
    setAvatarDirty(false);
    setAvatarMenuOpen(false);
    setAvatarLinkOpen(false);
    setDraftLinks(
      profile.user.links?.length
        ? profile.user.links.map((link) => ({ ...link }))
        : [{ label: "", url: "" }],
    );
    setDraftFrame(resolved.frame);
    setDraftFont(resolved.font);
    setDraftAnimated(resolved.animated);
    setEditing(true);
  }, [profile]);

  const shareProfile = useCallback(async () => {
    if (!profile) return;

    const url = new URL(window.location.href);
    url.hash = `#/u/${encodeURIComponent(profile.user.username)}`;
    const text = t("profile.shareText", { name: profile.user.displayName });

    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: profile.user.displayName, text, url: url.toString() });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    }

    try {
      await navigator.clipboard.writeText(url.toString());
      onNotify(t("profile.linkCopied"));
    } catch {
      onNotify(t("profile.shareFailed"));
    }
  }, [onNotify, profile, t]);

  const pickBannerFile = useCallback(
    (file: File | null) => {
      if (!file) return;
      if (!PROFILE_BANNER_TYPES.includes(file.type)) {
        onNotify(t("profile.bannerInvalidType"));
        return;
      }
      if (file.size > PROFILE_BANNER_MAX_BYTES) {
        onNotify(t("profile.bannerTooLarge"));
        return;
      }
      setDraftBannerUrl((previous) => {
        if (previous.startsWith("blob:")) URL.revokeObjectURL(previous);
        return URL.createObjectURL(file);
      });
      setDraftBannerFile(file);
    },
    [onNotify, t],
  );

  const clearDraftBanner = useCallback(() => {
    setDraftBannerUrl((previous) => {
      if (previous.startsWith("blob:")) URL.revokeObjectURL(previous);
      return "";
    });
    setDraftBannerFile(null);
  }, []);

  const pickAvatarFile = useCallback(
    (file: File | null) => {
      if (!file) return;
      if (!PROFILE_AVATAR_TYPES.includes(file.type)) {
        onNotify(t("profile.avatarInvalidType"));
        return;
      }
      if (file.size > PROFILE_AVATAR_MAX_BYTES) {
        onNotify(t("profile.avatarTooLarge"));
        return;
      }
      setDraftAvatarUrl((previous) => {
        if (previous.startsWith("blob:")) URL.revokeObjectURL(previous);
        return URL.createObjectURL(file);
      });
      setDraftAvatarFile(file);
      setAvatarDirty(true);
      setAvatarMenuOpen(false);
      setAvatarLinkOpen(false);
    },
    [onNotify, t],
  );

  const changeAvatarLink = useCallback((value: string) => {
    setDraftAvatarLink(value);
    const trimmed = value.trim();
    let valid = false;
    try {
      const url = new URL(trimmed);
      valid = (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
    } catch {
      valid = false;
    }
    setDraftAvatarFile(null);
    if (valid) {
      setDraftAvatarUrl(trimmed);
      setAvatarDirty(true);
    } else if (!trimmed) {
      setDraftAvatarUrl(profile?.user.avatarUrl ?? "");
      setAvatarDirty(false);
    }
  }, [profile]);

  const updateDraftLink = (index: number, key: "label" | "url", value: string) => {
    setDraftLinks((previous) =>
      previous.map((link, linkIndex) =>
        linkIndex === index ? { ...link, [key]: value } : link,
      ),
    );
  };

  const saveProfile = useCallback(async () => {
    if (!profile || saving) return;
    const token = await getStoredToken();
    if (!token) return;

    const canEditName =
      profile.user.role === "admin" || profile.user.role === "moderator";
    const nextUsername = draftUsername.trim();
    const nextDisplayName = draftDisplayName.trim();

    if (canEditName) {
      if (!/^[a-zA-Z0-9_]{3,32}$/.test(nextUsername)) {
        onNotify(t("profile.invalidUsername"));
        return;
      }
      if (nextDisplayName.length < 2) {
        onNotify(t("profile.nameTooShort"));
        return;
      }
    }

    const savedBannerUrl = profile.user.customization?.bannerUrl ?? "";

    if (avatarDirty && !draftAvatarFile) {
      try {
        const url = new URL(draftAvatarLink.trim());
        if (url.protocol !== "http:" && url.protocol !== "https:") {
          onNotify(t("profile.invalidAvatar"));
          return;
        }
      } catch {
        onNotify(t("profile.invalidAvatar"));
        return;
      }
    }

    const links = draftLinks
      .map((link) => ({ label: link.label.trim(), url: link.url.trim() }))
      .filter((link) => link.url.length > 0);

    for (const link of links) {
      try {
        const url = new URL(link.url);
        if (url.protocol !== "http:" && url.protocol !== "https:") {
          onNotify(t("profile.invalidLink"));
          return;
        }
      } catch {
        onNotify(t("profile.invalidLink"));
        return;
      }
    }

    setSaving(true);
    try {
      if (
        canEditName &&
        (nextUsername !== profile.user.username ||
          nextDisplayName !== profile.user.displayName)
      ) {
        await renameAccount(token, profile.user.id, nextUsername, nextDisplayName);
      }

      let nextBannerUrl = draftBannerUrl.trim();
      if (draftBannerFile) {
        nextBannerUrl = await uploadProfileBanner(token, draftBannerFile);
      } else if (!nextBannerUrl && savedBannerUrl) {
        await removeProfileBanner(token);
      }

      let nextAvatarUrl: string | undefined;
      if (avatarDirty) {
        nextAvatarUrl = draftAvatarFile
          ? await uploadProfileAvatar(token, draftAvatarFile)
          : draftAvatarLink.trim();
      }

      const next = await updateProfile(token, {
        bio: draftBio.trim(),
        links,
        frame: draftFrame,
        font: draftFont,
        animated: draftAnimated,
        bannerUrl: nextBannerUrl,
        avatarUrl: nextAvatarUrl,
      });
      setProfile(next);
      setEditing(false);
      setDraftBannerFile(null);
      setDraftAvatarFile(null);
      setDraftAvatarLink("");
      setAvatarDirty(false);
      setAvatarMenuOpen(false);
      setAvatarLinkOpen(false);
      setDraftAvatarUrl((previous) => {
        if (previous.startsWith("blob:")) URL.revokeObjectURL(previous);
        return next.user.avatarUrl ?? "";
      });
      setDraftBannerUrl((previous) => {
        if (previous.startsWith("blob:")) URL.revokeObjectURL(previous);
        return next.user.customization?.bannerUrl ?? "";
      });
      if (canEditName) await refresh();
      onNotify(t("profile.saved"));
    } catch (error) {
      onNotify(
        error instanceof ApiError && error.code === "username_taken"
          ? t("profile.usernameTaken")
          : error instanceof ApiError && error.code === "invalid_username"
            ? t("profile.invalidUsername")
            : error instanceof ApiError && error.code === "banner_too_large"
              ? t("profile.bannerTooLarge")
              : error instanceof ApiError &&
                  (error.code === "invalid_banner_type" || error.code === "invalid_banner_file")
                ? t("profile.bannerInvalidType")
                : error instanceof ApiError &&
                    (error.code === "invalid_avatar_type" || error.code === "invalid_avatar_file")
                  ? t("profile.avatarInvalidType")
                  : error instanceof ApiError && error.code === "avatar_too_large"
                    ? t("profile.avatarTooLarge")
                    : error instanceof ApiError && error.code === "invalid_avatar"
                      ? t("profile.invalidAvatar")
                      : t("profile.saveFailed"),
      );
    } finally {
      setSaving(false);
    }
  }, [
    avatarDirty,
    draftAnimated,
    draftAvatarFile,
    draftAvatarLink,
    draftBannerFile,
    draftBannerUrl,
    draftBio,
    draftDisplayName,
    draftFont,
    draftFrame,
    draftLinks,
    draftUsername,
    onNotify,
    profile,
    refresh,
    saving,
    t,
  ]);

  const supporter = Boolean(profile?.user.supporter);
  const custom = profile
    ? resolveCustomization(profile.user.customization, profile.level, supporter)
    : { frame: "" as ProfileFrameId, font: "" as ProfileFontId, animated: false, bannerUrl: "" };
  const stats = profile?.stats;
  const profileLinks = profile?.user.links ?? [];
  const unlockToast = unlockQueue[0] ?? null;
  const UnlockIcon = unlockToast ? ACHIEVEMENT_ICONS[unlockToast.id] : Star;
  const verificationRows = useMemo(() => {
    if (!profile) return [];
    const requirements = profile.verification.requirements;
    return [
      { key: "account.verifyScripts" as MessageKey, data: requirements.scripts },
      { key: "account.verifyComments" as MessageKey, data: requirements.comments },
      { key: "account.verifyLikes" as MessageKey, data: requirements.likesGiven },
    ];
  }, [profile]);

  if (!signedIn) {
    return (
      <section className="relative px-4 pb-24 pt-32 sm:px-6 sm:pt-36">
        <div className="panel mx-auto max-w-xl p-7 text-center sm:p-10">
          <span className="mx-auto grid h-11 w-11 place-items-center border border-[var(--accent)] text-[var(--accent)]">
            <ShieldCheck className="h-5 w-5" />
          </span>
          <p className="mt-5 section-kicker">{t("account.kicker")}</p>
          <h1 className="mt-2 font-display text-[1.7rem] font-bold leading-tight tracking-[-0.04em] text-[var(--ink)] sm:text-[2.1rem]">
            {t("account.signedOutTitle")}
          </h1>
          <p className="mx-auto mt-3 max-w-sm text-[0.78rem] leading-relaxed text-[var(--muted)]">
            {t("account.signedOutBody")}
          </p>
          <button
            type="button"
            onClick={status === "loading" ? undefined : onAuth}
            disabled={status === "loading"}
            className="btn btn-primary mt-6 disabled:opacity-60"
          >
            {status === "loading" ? (
              <Loader className="h-4 w-4 animate-spin" />
            ) : (
              <ArrowRight className="h-4 w-4" />
            )}
            {t("account.signIn")}
          </button>
          <button
            type="button"
            onClick={() => {
              if (status !== "loading") signIn();
            }}
            className="mt-2 block w-full text-[0.66rem] text-[var(--faint)] transition-colors hover:text-[var(--accent)]"
          >
            {t("auth.discordCta")}
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="relative px-4 pb-24 pt-28 sm:px-6 sm:pt-32">
      <div className="mx-auto max-w-5xl">
        <span className="section-kicker">{t("account.kicker")}</span>
        <h1 className="section-title">
          {t("account.titleLead")}
          <span className="text-accent">{t("account.titleHighlight")}</span>
        </h1>
        <p className="section-lead">{t("account.description")}</p>

        {loading && !profile && (
          <div className="panel mt-10 flex items-center gap-3 px-5 py-6 text-[0.76rem] text-[var(--muted)]">
            <Loader className="h-4 w-4 animate-spin text-[var(--info)]" />
            {t("account.loading")}
          </div>
        )}

        {failed && !profile && (
          <div className="mt-10 border border-[var(--accent)] bg-[var(--accent-soft)] px-5 py-6">
            <p className="text-[0.76rem] text-[var(--accent)]">{t("account.loadFailed")}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="btn btn-secondary btn-sm mt-3"
            >
              {t("auth.retry")}
            </button>
          </div>
        )}

        {profile && (
          <>
            <div
              className={cn(
                "profile-panel mt-8",
                custom.frame && `profile-panel--frame-${custom.frame}`,
                custom.animated && "profile-panel--animated",
              )}
            >
              <div className="profile-hero">
              {(editing ? draftBannerUrl : custom.bannerUrl) && (
                <div className="profile-banner">
                  <img
                    src={editing ? draftBannerUrl : custom.bannerUrl}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                  />
                </div>
              )}
              <div
                className={cn(
                  "flex flex-col gap-5 p-5 sm:flex-row sm:items-center sm:p-7",
                  (editing ? draftBannerUrl : custom.bannerUrl) && "profile-hero__body--banner",
                )}
              >
                <span
                  className={cn(
                    "profile-avatar",
                    custom.frame && `profile-avatar--${custom.frame}`,
                  )}
                >
                  <UserAvatar
                    user={{
                      ...profile.user,
                      avatarUrl:
                        editing && avatarDirty ? draftAvatarUrl : profile.user.avatarUrl,
                    }}
                    className="h-16 w-16 text-[20px]"
                  />
                  {editing && (
                    <>
                      <button
                        type="button"
                        aria-label={t("profile.avatarEdit")}
                        title={t("profile.avatarEdit")}
                        aria-expanded={avatarMenuOpen}
                        onClick={() => setAvatarMenuOpen((value) => !value)}
                        className="profile-avatar__edit"
                      >
                        <Pencil className="h-2.5 w-2.5" />
                      </button>
                      {avatarMenuOpen && (
                        <div
                          role="menu"
                          aria-label={t("profile.avatarEdit")}
                          className="profile-avatar__menu"
                        >
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setAvatarLinkOpen(true);
                              setAvatarMenuOpen(false);
                              setDraftAvatarLink(
                                avatarDirty && draftAvatarUrl.startsWith("http")
                                  ? draftAvatarUrl
                                  : "",
                              );
                            }}
                            className="profile-avatar__menu-item"
                          >
                            <Link2 className="h-3 w-3" />
                            {t("profile.avatarLink")}
                          </button>
                          <label className="profile-avatar__menu-item cursor-pointer">
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/gif"
                              className="hidden"
                              onChange={(event) => {
                                pickAvatarFile(event.target.files?.[0] ?? null);
                                event.target.value = "";
                              }}
                            />
                            <Plus className="h-3 w-3" />
                            {t("profile.avatarDevice")}
                          </label>
                        </div>
                      )}
                    </>
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2
                      className={cn(
                        "truncate font-display text-[1.45rem] font-bold tracking-[-0.04em] text-[var(--ink)] sm:text-[1.7rem]",
                        custom.font && `profile-font--${custom.font}`,
                      )}
                    >
                      <span translate="no">{profile.user.displayName}</span>
                    </h2>
                    <VerifiedMark
                      role={profile.user.role}
                      verified={profile.verification.met}
                      supporter={supporter}
                      className="h-5 w-5"
                    />
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[0.62rem] text-[var(--muted)]">
                    <span translate="no">@{profile.user.username}</span> · {t("account.joined", {
                      time: timeAgo(profile.user.createdAt, locale),
                    })}
                  </p>
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    <span
                      className={cn(
                        "border px-2 py-0.5 font-mono text-[0.55rem] uppercase tracking-[0.06em]",
                        profile.user.role === "admin"
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                          : profile.user.role === "moderator"
                            ? "border-[var(--info)] bg-[var(--info-soft)] text-[var(--info)]"
                            : "border-[var(--line)] bg-[var(--surface-2)] text-[var(--muted)]",
                      )}
                    >
                      {profile.user.role === "admin"
                        ? t("auth.roleAdmin")
                        : profile.user.role === "moderator"
                          ? t("auth.roleModerator")
                          : t("auth.roleMember")}
                    </span>
                    <span className="border border-[var(--info)] bg-[var(--info-soft)] px-2 py-0.5 font-mono text-[0.55rem] uppercase tracking-[0.06em] text-[var(--info)]">
                      {t("account.level", { level: profile.level })}
                    </span>
                    <span className="border border-[var(--line)] bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[0.55rem] uppercase tracking-[0.06em] text-[var(--muted)]">
                      {t("account.xp", { xp: profile.xp })}
                    </span>
                    {supporter && (
                      <span className="profile-kofi-badge">
                        <KoFi className="h-3 w-3" />
                        {t("profile.kofiSupporter")}
                      </span>
                    )}
                  </div>
                  {!editing && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void shareProfile()}
                        className="btn btn-secondary btn-sm text-[var(--accent)]"
                      >
                        <Share2 className="h-3 w-3" />
                        {t("profile.share")}
                      </button>
                      <button
                        type="button"
                        onClick={startEditing}
                        className="btn btn-secondary btn-sm"
                      >
                        <Pencil className="h-3 w-3" />
                        {t("profile.edit")}
                      </button>
                      {!supporter && (
                        <a
                          href={KOFI_URL}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-secondary btn-sm text-[#22c55e]"
                        >
                          <KoFi className="h-3 w-3" />
                          {t("profile.supportKofi")}
                        </a>
                      )}
                    </div>
                  )}
                </div>
                <div className="w-full sm:w-56">
                  <div className="flex items-center justify-between font-mono text-[0.55rem] uppercase tracking-[0.06em] text-[var(--faint)]">
                    <span>{t(levelTitle(profile.level))}</span>
                    <span className="text-[var(--accent)]">
                      {t("account.level", { level: profile.level })}
                    </span>
                  </div>
                  <div className="mt-2">
                    <Bar value={profile.levelProgress} />
                  </div>
                  <p className="mt-2 font-mono text-[0.58rem] text-[var(--faint)]">
                    {profile.nextLevelXp === null
                      ? t("account.maxLevel")
                      : t("account.nextLevel", {
                          xp: Math.max(0, profile.nextLevelXp - profile.xp),
                          level: profile.level + 1,
                        })}
                  </p>
                </div>
              </div>

              </div>

              <div className="border-t border-white/[0.07] px-5 py-4 sm:px-7">
                {editing ? (
                  <div className="space-y-3">
                    {avatarLinkOpen && (
                      <div>
                        <label className="field-label">
                          {t("profile.avatarLinkLabel")}
                        </label>
                        <input
                          value={draftAvatarLink}
                          onChange={(event) => changeAvatarLink(event.target.value.slice(0, 400))}
                          placeholder={t("profile.avatarLinkPlaceholder")}
                          inputMode="url"
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          className="field mt-1.5"
                        />
                        <p className="mt-1 text-[0.6rem] text-[var(--faint)]">
                          {t("profile.avatarHint")}
                        </p>
                      </div>
                    )}
                    {canEditName && (
                      <div>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div>
                            <label className="field-label">
                              {t("profile.displayNameLabel")}
                            </label>
                            <input
                              value={draftDisplayName}
                              onChange={(event) =>
                                setDraftDisplayName(event.target.value.slice(0, 80))
                              }
                              maxLength={80}
                              className="field mt-1.5"
                            />
                          </div>
                          <div>
                            <label className="field-label">
                              {t("profile.usernameLabel")}
                            </label>
                            <input
                              value={draftUsername}
                              onChange={(event) =>
                                setDraftUsername(event.target.value.slice(0, 32))
                              }
                              maxLength={32}
                              autoCapitalize="none"
                              autoCorrect="off"
                              spellCheck={false}
                              className="field mt-1.5 font-mono"
                            />
                          </div>
                        </div>
                        <p className="mt-1 text-[0.6rem] text-[var(--faint)]">
                          {t("profile.nameHint")}
                        </p>
                      </div>
                    )}
                    <div>
                      <label className="field-label">
                        {t("profile.bioLabel")}
                      </label>
                      <textarea
                        value={draftBio}
                        onChange={(event) => setDraftBio(event.target.value.slice(0, 180))}
                        rows={3}
                        maxLength={180}
                        placeholder={t("profile.bioPlaceholder")}
                        className="field mt-1.5 min-h-[86px] resize-y"
                      />
                      <p className="mt-1 text-right font-mono text-[0.55rem] text-[var(--faint)]">
                        {draftBio.length}/180
                      </p>
                    </div>
                    <div>
                      <label className="field-label">
                        {t("profile.bannerLabel")}
                      </label>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <label className="btn btn-secondary btn-sm cursor-pointer">
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/gif"
                            className="hidden"
                            onChange={(event) => {
                              pickBannerFile(event.target.files?.[0] ?? null);
                              event.target.value = "";
                            }}
                          />
                          {t("profile.bannerChoose")}
                        </label>
                        {draftBannerUrl && (
                          <button
                            type="button"
                            onClick={clearDraftBanner}
                            className="btn btn-secondary btn-sm"
                          >
                            {t("profile.bannerRemove")}
                          </button>
                        )}
                      </div>
                      <p className="mt-1 text-[0.6rem] text-[var(--faint)]">
                        {t("profile.bannerHint")}
                      </p>
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="field-label">
                          {t("profile.linksTitle")}
                        </p>
                        {draftLinks.length < 3 && (
                          <button
                            type="button"
                            onClick={() =>
                              setDraftLinks((previous) => [...previous, { label: "", url: "" }])
                            }
                            className="inline-flex items-center gap-1 text-[0.62rem] font-semibold text-[var(--accent)] transition-colors hover:text-[var(--accent-strong)]"
                          >
                            <Plus className="h-3 w-3" />
                            {t("profile.addLink")}
                          </button>
                        )}
                      </div>
                      <div className="mt-2 space-y-2">
                        {draftLinks.map((link, index) => (
                          <div
                            key={index}
                            className="grid gap-2 sm:grid-cols-[0.8fr_1.4fr_auto]"
                          >
                            <input
                              value={link.label}
                              onChange={(event) =>
                                updateDraftLink(index, "label", event.target.value.slice(0, 28))
                              }
                              placeholder={t("profile.linkLabel")}
                              aria-label={t("profile.linkLabel")}
                              className="field"
                            />
                            <input
                              value={link.url}
                              onChange={(event) =>
                                updateDraftLink(index, "url", event.target.value.slice(0, 240))
                              }
                              placeholder="https://"
                              aria-label={t("profile.linkUrl")}
                              inputMode="url"
                              className="field"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setDraftLinks((previous) =>
                                  previous.filter((_, linkIndex) => linkIndex !== index),
                                )
                              }
                              aria-label={t("profile.removeLink")}
                              className="icon-btn h-9 w-9 hover:border-[var(--accent)] hover:text-[var(--accent)]"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="border-t border-[var(--line)] pt-3">
                      <p className="field-label">{t("profile.customizeTitle")}</p>
                      <p className="mt-1 text-[0.62rem] leading-relaxed text-[var(--faint)]">
                        {t("profile.customizeHint")}
                      </p>

                      <p className="mt-3 font-mono text-[0.55rem] uppercase tracking-[0.06em] text-[var(--muted)]">
                        {t("profile.frameLabel")}
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-2">
                        {PROFILE_FRAMES.map((option) => {
                          const unlocked = frameUnlocked(option, profile.level, supporter);
                          const active = draftFrame === option.id;
                          return (
                            <button
                              key={option.id || "none"}
                              type="button"
                              disabled={!unlocked}
                              aria-pressed={active}
                              onClick={() => setDraftFrame(option.id)}
                              title={
                                unlocked
                                  ? undefined
                                  : option.kofiOnly
                                    ? t("profile.kofiOnly")
                                    : t("profile.levelRequired", { level: option.level })
                              }
                              className={cn(
                                "profile-option",
                                active && "is-active",
                                !unlocked && "is-locked",
                                option.kofiOnly && "is-kofi",
                              )}
                            >
                              {t(option.labelKey)}
                              {!unlocked && <Lock className="h-2.5 w-2.5" />}
                            </button>
                          );
                        })}
                      </div>

                      <p className="mt-3 font-mono text-[0.55rem] uppercase tracking-[0.06em] text-[var(--muted)]">
                        {t("profile.fontLabel")}
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-2">
                        {PROFILE_FONTS.map((option) => {
                          const unlocked = fontUnlocked(option, profile.level, supporter);
                          const active = draftFont === option.id;
                          return (
                            <button
                              key={option.id || "default"}
                              type="button"
                              disabled={!unlocked}
                              aria-pressed={active}
                              onClick={() => setDraftFont(option.id)}
                              title={
                                unlocked
                                  ? undefined
                                  : option.kofiOnly
                                    ? t("profile.kofiOnly")
                                    : t("profile.levelRequired", { level: option.level })
                              }
                              className={cn(
                                "profile-option",
                                active && "is-active",
                                !unlocked && "is-locked",
                                option.kofiOnly && "is-kofi",
                                option.id && `profile-font--${option.id}`,
                              )}
                            >
                              {t(option.labelKey)}
                              {!unlocked && <Lock className="h-2.5 w-2.5" />}
                            </button>
                          );
                        })}
                      </div>

                      <p className="mt-3 font-mono text-[0.55rem] uppercase tracking-[0.06em] text-[var(--muted)]">
                        {t("profile.animatedLabel")}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={!animatedUnlocked(profile.level, supporter)}
                          aria-pressed={draftAnimated}
                          onClick={() => setDraftAnimated((value) => !value)}
                          className={cn(
                            "profile-option",
                            draftAnimated && "is-active",
                            !animatedUnlocked(profile.level, supporter) && "is-locked",
                          )}
                        >
                          {draftAnimated ? t("profile.animatedOn") : t("profile.animatedOff")}
                          {!animatedUnlocked(profile.level, supporter) && (
                            <Lock className="h-2.5 w-2.5" />
                          )}
                        </button>
                        <span className="text-[0.6rem] text-[var(--faint)]">
                          {animatedUnlocked(profile.level, supporter)
                            ? supporter
                              ? t("profile.kofiPerk")
                              : t("profile.levelRequired", { level: 5 })
                            : t("profile.levelRequired", { level: 5 })}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void saveProfile()}
                        disabled={saving}
                        className="btn btn-primary btn-sm disabled:opacity-50"
                      >
                        {saving ? <Loader className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                        {saving ? t("profile.saving") : t("profile.save")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(false);
                          setAvatarMenuOpen(false);
                          setAvatarLinkOpen(false);
                        }}
                        disabled={saving}
                        className="btn btn-secondary btn-sm disabled:opacity-50"
                      >
                        {t("profile.cancel")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p className="field-label text-[var(--accent)]">
                      {t("profile.about")}
                    </p>
                    <p
                      className={cn(
                        "mt-2 whitespace-pre-wrap text-[0.78rem] leading-relaxed text-[var(--ink-soft)]",
                        custom.font && `profile-font--${custom.font}`,
                      )}
                    >
                      {profile.user.bio?.trim() || t("profile.bioEmpty")}
                    </p>
                    {profileLinks.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {profileLinks.map((link) => (
                          <a
                            key={`${link.label}-${link.url}`}
                            href={link.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 border border-[var(--line)] bg-[var(--surface-2)] px-2.5 py-1.5 text-[0.62rem] text-[var(--muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
                          >
                            <Link2 className="h-3 w-3" />
                            {link.label || link.url}
                          </a>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="grid grid-cols-2 gap-px border-t border-[var(--line)] bg-[var(--line)] sm:grid-cols-5">
                {[
                  { label: "account.statScripts", value: stats?.scripts ?? 0 },
                  { label: "account.statComments", value: stats?.comments ?? 0 },
                  { label: "account.statLikes", value: stats?.likesGiven ?? 0 },
                  { label: "account.statDislikes", value: stats?.dislikesGiven ?? 0 },
                  { label: "account.statLikesReceived", value: stats?.likesReceived ?? 0 },
                ].map((item) => (
                  <div key={item.label} className="bg-[var(--surface)] px-4 py-4">
                    <p className="font-mono text-[0.55rem] uppercase tracking-[0.06em] text-[var(--faint)]">
                      {t(item.label as MessageKey)}
                    </p>
                    <p className="mt-1 font-display text-[1.35rem] font-bold text-[var(--ink)]">
                      {item.value}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <div className="panel p-5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="field-label text-[var(--accent)]">
                      {t("card.verifiedCommunity")}
                    </p>
                    <h3 className="mt-2 font-display text-[1.15rem] font-bold text-[var(--ink)]">
                      {t("account.verifyTitle")}
                    </h3>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 border px-2 py-0.5 font-mono text-[0.55rem] uppercase tracking-[0.05em]",
                      profile.verification.met
                        ? "border-[var(--info)] bg-[var(--info-soft)] text-[var(--info)]"
                        : "border-[var(--line)] bg-[var(--surface-2)] text-[var(--faint)]",
                    )}
                  >
                    {profile.verification.met
                      ? t("account.verifyMet")
                      : t("account.verifyPending")}
                  </span>
                </div>
                <p className="mt-2 text-[0.7rem] leading-relaxed text-[var(--muted)]">
                  {t("account.verifyDescription")}
                </p>

                <div className="mt-4 space-y-3.5">
                  {verificationRows.map((row) => {
                    const ratio = row.data.current / row.data.required;
                    const done = row.data.current >= row.data.required;
                    return (
                      <div key={row.key}>
                        <div className="flex items-center justify-between text-[0.7rem]">
                          <span className="flex items-center gap-1.5 text-[var(--ink-soft)]">
                            {done ? (
                              <Check className="h-3 w-3 text-[var(--info)]" strokeWidth={2.6} />
                            ) : (
                              <Lock className="h-3 w-3 text-[var(--faint)]" />
                            )}
                            {t(row.key)}
                          </span>
                          <span
                            className={cn(
                              "font-mono text-[0.58rem]",
                              done ? "text-[var(--info)]" : "text-[var(--faint)]",
                            )}
                          >
                            {t("account.progress", {
                              current: Math.min(row.data.current, row.data.required),
                              target: row.data.required,
                            })}
                          </span>
                        </div>
                        <div className="mt-1.5">
                          <Bar value={ratio} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="panel p-5">
                <h3 className="font-display text-[1.15rem] font-bold text-[var(--ink)]">
                  {t("account.achievementsTitle")}
                </h3>
                <p className="mt-1.5 text-[0.7rem] text-[var(--muted)]">
                  {t("account.achievementsDescription")}
                </p>

                <div className="mt-4 grid gap-2 sm:grid-cols-2">
                  {profile.achievements.map((achievement, index) => {
                    const Icon = ACHIEVEMENT_ICONS[achievement.id] ?? Star;
                    return (
                      <div
                        key={achievement.id}
                        className={cn(
                          "rounded-xl border p-3 transition-colors",
                          achievement.unlocked
                            ? "achievement-card--unlocked border-[var(--accent)] bg-[var(--accent-soft)]"
                            : "border-[var(--line)] bg-[var(--surface-2)]",
                        )}
                        style={
                          achievement.unlocked
                            ? { animationDelay: `${Math.min(index * 45, 360)}ms` }
                            : undefined
                        }
                      >
                        <div className="flex items-start gap-2">
                          <span
                            className={cn(
                              "grid h-7 w-7 shrink-0 place-items-center rounded-lg border",
                              achievement.unlocked
                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-[var(--line)] bg-[var(--surface)] text-[var(--faint)]",
                            )}
                          >
                            <Icon className="h-3.5 w-3.5" />
                          </span>
                          <div className="min-w-0">
                            <p
                              className={cn(
                                "truncate text-[11.5px] font-medium",
                                achievement.unlocked ? "text-[var(--ink)]" : "text-[var(--muted)]",
                              )}
                            >
                              {t(`achievement.${achievement.id}.title` as MessageKey)}
                            </p>
                            <p className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-white/30">
                              {t(`achievement.${achievement.id}.desc` as MessageKey)}
                            </p>
                          </div>
                        </div>
                        <div className="mt-2 flex items-center justify-between font-mono text-[8px] uppercase tracking-[0.12em]">
                          <span className={achievement.unlocked ? "text-[var(--accent)]" : "text-[var(--faint)]"}>
                            {achievement.unlocked ? t("account.unlocked") : t("account.locked")}
                          </span>
                          <span className="text-white/25">
                            {Math.min(achievement.progress, achievement.target)}/
                            {achievement.target}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {admin && (
              <div className="mt-4 border border-[var(--accent)] bg-[var(--accent-soft)] p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-[1.15rem] font-bold text-[var(--ink)]">
                      {t("account.adminTitle")}
                    </h3>
                    <p className="mt-1 text-[0.7rem] text-[var(--muted)]">
                      {t("account.adminDescription")}
                    </p>
                  </div>
                  {adminLoading && <Loader className="h-4 w-4 animate-spin text-white/30" />}
                </div>

                <div className="mt-3.5 flex items-center gap-2 border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2">
                  <Search className="h-3.5 w-3.5 shrink-0 text-[var(--faint)]" />
                  <input
                    value={adminQuery}
                    onChange={(event) => setAdminQuery(event.target.value.slice(0, 60))}
                    placeholder={t("account.searchPlaceholder")}
                    className="w-full bg-transparent text-[0.76rem] text-[var(--ink)] placeholder:text-[var(--faint)] focus:outline-none"
                  />
                </div>

                <ul className="mt-3 space-y-2">
                  {adminUsers.length === 0 ? (
                    <li className="py-3 text-center font-mono text-[0.58rem] uppercase tracking-[0.06em] text-[var(--faint)]">
                      {t("account.noUsers")}
                    </li>
                  ) : (
                    adminUsers.map((row) => {
                      const self = row.id === profile.user.id;
                      const busyRow = roleBusy === row.id;
                      const protectedRow =
                        row.id === "discord:1213116842521137205" ||
                        row.username.toLowerCase() === "mudacher";
                      return (
                        <li
                          key={row.id}
                          className="flex flex-col gap-3 border border-[var(--line)] bg-[var(--surface-2)] px-3 py-3 sm:flex-row sm:items-center"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <UserAvatar user={row} className="h-8 w-8 shrink-0" />
                            <div className="min-w-0 flex-1">
                              <p className="flex items-center gap-1.5 truncate text-[0.72rem] font-semibold text-[var(--ink)]" translate="no">
                                {row.displayName}
                                <VerifiedMark
                                  role={row.role}
                                  verified={row.verified}
                                  supporter={row.supporter}
                                  className="h-3 w-3"
                                />
                              </p>
                              <p className="truncate font-mono text-[0.55rem] text-[var(--faint)]">
                                <span translate="no">@{row.username}</span> · {t("account.level", { level: row.level })}
                              </p>
                              {protectedRow && (
                                <p className="mt-1 font-mono text-[0.5rem] uppercase tracking-[0.05em] text-[var(--accent)]">
                                  {t("account.roleProtected")}
                                </p>
                              )}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-3 sm:justify-end sm:border-0 sm:pt-0">
                            <span
                              className={cn(
                                "border px-2 py-0.5 font-mono text-[0.52rem] uppercase tracking-[0.05em]",
                                row.role === "admin"
                                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                  : row.role === "moderator"
                                    ? "border-[var(--info)] bg-[var(--info-soft)] text-[var(--info)]"
                                    : "border-[var(--line)] bg-[var(--surface)] text-[var(--muted)]",
                              )}
                            >
                              {row.role === "admin"
                                ? t("auth.roleAdmin")
                                : row.role === "moderator"
                                  ? t("auth.roleModerator")
                                  : t("auth.roleMember")}
                            </span>
                            <button
                              type="button"
                              onClick={() => void toggleSupporter(row)}
                              disabled={supporterBusy === row.id}
                              aria-pressed={row.supporter}
                              title={t("account.kofiToggle")}
                              className={cn(
                                "inline-flex items-center gap-1 border px-2 py-1 font-mono text-[0.52rem] uppercase tracking-[0.05em] transition-colors disabled:opacity-50",
                                row.supporter
                                  ? "border-[#22c55e] bg-[#22c55e]/10 text-[#22c55e]"
                                  : "border-[var(--line)] bg-[var(--surface)] text-[var(--muted)]",
                              )}
                            >
                              <KoFi className="h-3 w-3" />
                              Ko-fi
                            </button>
                            {busyRow ? (
                              <Loader className="h-3.5 w-3.5 animate-spin text-[var(--muted)]" />
                            ) : (
                              <select
                                value={row.role}
                                onChange={(event) =>
                                  void changeRole(row, event.target.value as AuthRole)
                                }
                                disabled={self || protectedRow}
                                aria-label={t("account.roleLabel")}
                                title={
                                  protectedRow
                                    ? t("account.roleProtected")
                                    : self
                                      ? t("account.roleSelf")
                                      : t("account.roleLabel")
                                }
                                className="field h-8 w-auto min-w-[8.5rem] py-1 text-[0.68rem] disabled:opacity-50"
                              >
                                <option value="member">{t("auth.roleMember")}</option>
                                <option value="moderator">{t("auth.roleModerator")}</option>
                                <option value="admin">{t("auth.roleAdmin")}</option>
                              </select>
                            )}
                          </div>
                        </li>
                      );
                    })
                  )}
                </ul>
              </div>
            )}
          </>
        )}
      </div>

      {unlockToast && (
        <div
          role="status"
          aria-live="polite"
          className="achievement-toast toast-card fixed left-1/2 top-24 z-[95] w-[calc(100%-2rem)] max-w-xs -translate-x-1/2 border-l-[var(--accent)] p-3.5"
        >
          <div className="flex items-start gap-3">
            <span className="achievement-toast__icon grid h-10 w-10 shrink-0 place-items-center border border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]">
              <UnlockIcon className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="field-label text-[var(--accent)]">
                {t("account.achievementUnlocked")}
              </p>
              <p className="mt-1 truncate text-[0.8rem] font-semibold text-[var(--ink)]">
                {t(`achievement.${unlockToast.id}.title` as MessageKey)}
              </p>
              <p className="mt-0.5 line-clamp-2 text-[0.66rem] leading-snug text-[var(--muted)]">
                {t(`achievement.${unlockToast.id}.desc` as MessageKey)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setUnlockQueue((queue) => queue.slice(1))}
              aria-label={t("toast.dismiss")}
              className="grid h-6 w-6 shrink-0 place-items-center text-[var(--faint)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          <span aria-hidden="true" className="achievement-toast__bar mt-3 block h-px w-full bg-[var(--accent)]" />
        </div>
      )}
    </section>
  );
}
