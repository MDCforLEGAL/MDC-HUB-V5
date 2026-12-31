import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { useI18n, type MessageKey } from "../i18n";
import { cn } from "../lib/cn";
import {
  ApiError,
  fetchAdminUsers,
  getStoredToken,
  setKofiSupporter,
  updateUserGrants,
  updateUserRole,
  type AchievementId,
  type AdminUserSummary,
  type AuthRole,
} from "../lib/api";
import { ACHIEVEMENT_ICONS, levelTitle } from "./AccountPage";
import { UserAvatar } from "./UserAvatar";
import { VerifiedMark } from "./VerifiedMark";
import { ArrowLeft, BadgeCheck, Check, KoFi, Loader, Search, ShieldCheck } from "./Icons";

const ACHIEVEMENT_IDS: AchievementId[] = [
  "first_script",
  "scripts_20",
  "comments_5",
  "comments_25",
  "likes_10",
  "likes_100",
  "critic_10",
  "popular_25",
  "level_5",
  "verified",
];

const LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const PROTECTED_USER_ID = "discord:1213116842521137205";
const PROTECTED_USERNAME = "mudacher";

interface AdminPanelProps {
  onAuth: () => void;
  onNotify: (message: string) => void;
}

export function AdminPanel({ onAuth, onNotify }: AdminPanelProps) {
  const { t } = useI18n();
  const { user, signedIn, status } = useAuth();
  const admin = user?.role === "admin";
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!admin || !signedIn) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        const token = await getStoredToken();
        if (!token) return;

        setLoading(true);
        setFailed(false);
        fetchAdminUsers(token, query, controller.signal)
          .then((rows) => setUsers(rows))
          .catch((error: unknown) => {
            if (error instanceof DOMException && error.name === "AbortError") return;
            setFailed(true);
          })
          .finally(() => {
            if (!controller.signal.aborted) setLoading(false);
          });
      })();
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [admin, signedIn, query]);

  const replaceRow = useCallback((summary: AdminUserSummary) => {
    setUsers((previous) => previous.map((row) => (row.id === summary.id ? summary : row)));
  }, []);

  const changeRole = useCallback(
    async (target: AdminUserSummary, next: AuthRole) => {
      const token = await getStoredToken();
      if (!token || busy || next === target.role) return;

      setBusy(target.id);
      try {
        await updateUserRole(token, target.id, next);
        setUsers((previous) =>
          previous.map((row) => (row.id === target.id ? { ...row, role: next } : row)),
        );
        onNotify(t("admin.roleUpdated", { name: target.displayName }));
      } catch (error) {
        onNotify(
          error instanceof ApiError && error.code === "protected_account"
            ? t("account.roleProtected")
            : t("admin.roleFailed"),
        );
      } finally {
        setBusy(null);
      }
    },
    [busy, onNotify, t],
  );

  const toggleSupporter = useCallback(
    async (target: AdminUserSummary) => {
      const token = await getStoredToken();
      if (!token || busy) return;

      setBusy(target.id);
      try {
        const updated = await setKofiSupporter(token, target.id, !target.supporter);
        setUsers((previous) =>
          previous.map((row) =>
            row.id === target.id ? { ...row, supporter: Boolean(updated.supporter) } : row,
          ),
        );
        onNotify(t("admin.kofiUpdated", { name: target.displayName }));
      } catch {
        onNotify(t("admin.grantFailed"));
      } finally {
        setBusy(null);
      }
    },
    [busy, onNotify, t],
  );

  const patchGrants = useCallback(
    async (
      target: AdminUserSummary,
      input: { level?: number; verified?: boolean; achievements?: AchievementId[] },
    ) => {
      const token = await getStoredToken();
      if (!token || busy) return;

      setBusy(target.id);
      try {
        const updated = await updateUserGrants(token, target.id, input);
        replaceRow(updated);
        onNotify(t("admin.grantUpdated", { name: target.displayName }));
      } catch {
        onNotify(t("admin.grantFailed"));
      } finally {
        setBusy(null);
      }
    },
    [busy, onNotify, replaceRow, t],
  );

  const toggleAchievement = useCallback(
    (target: AdminUserSummary, id: AchievementId) => {
      const granted = target.grantedAchievements.includes(id);
      const next = granted
        ? target.grantedAchievements.filter((item) => item !== id)
        : [...target.grantedAchievements, id];
      void patchGrants(target, { achievements: next });
    },
    [patchGrants],
  );

  const grantAll = useCallback(
    async (target: AdminUserSummary) => {
      const token = await getStoredToken();
      if (!token || busy) return;

      setBusy(target.id);
      try {
        if (!target.supporter) {
          await setKofiSupporter(token, target.id, true);
        }
        const updated = await updateUserGrants(token, target.id, {
          level: 10,
          verified: true,
          achievements: ACHIEVEMENT_IDS,
        });
        replaceRow({ ...updated, supporter: true });
        onNotify(t("admin.grantUpdated", { name: target.displayName }));
      } catch {
        onNotify(t("admin.grantFailed"));
      } finally {
        setBusy(null);
      }
    },
    [busy, onNotify, replaceRow, t],
  );

  const resetGrants = useCallback(
    async (target: AdminUserSummary) => {
      const token = await getStoredToken();
      if (!token || busy) return;

      setBusy(target.id);
      try {
        if (target.supporter) {
          await setKofiSupporter(token, target.id, false);
        }
        const updated = await updateUserGrants(token, target.id, {
          level: 0,
          verified: false,
          achievements: [],
        });
        replaceRow({ ...updated, supporter: false });
        onNotify(t("admin.grantUpdated", { name: target.displayName }));
      } catch {
        onNotify(t("admin.grantFailed"));
      } finally {
        setBusy(null);
      }
    },
    [busy, onNotify, replaceRow, t],
  );

  return (
    <section className="relative px-4 pb-24 pt-28 sm:px-6 sm:pt-32">
      <div className="mx-auto max-w-5xl">
        <a
          href="#/account"
          className="inline-flex items-center gap-1.5 font-mono text-[0.6rem] uppercase tracking-[0.06em] text-[var(--muted)] transition-colors hover:text-[var(--accent)]"
        >
          <ArrowLeft className="h-3 w-3" />
          {t("admin.back")}
        </a>

        <div className="mt-6 flex flex-wrap items-start justify-between gap-4 border border-[var(--accent)] bg-[var(--accent-soft)] p-5">
          <div>
            <p className="field-label text-[var(--accent)]">{t("admin.kicker")}</p>
            <h1 className="mt-1.5 font-display text-[1.6rem] font-bold text-[var(--ink)]">
              {t("admin.title")}
            </h1>
            <p className="mt-1.5 max-w-2xl text-[0.74rem] leading-relaxed text-[var(--muted)]">
              {t("admin.description")}
            </p>
          </div>
          <span className="grid h-11 w-11 shrink-0 place-items-center border border-[var(--accent)] bg-[var(--surface)] text-[var(--accent)]">
            <ShieldCheck className="h-5 w-5" />
          </span>
        </div>

        {status === "loading" && (
          <div className="panel mt-6 flex items-center gap-3 px-5 py-6 text-[0.76rem] text-[var(--muted)]">
            <Loader className="h-4 w-4 animate-spin text-[var(--info)]" />
            {t("profile.loading")}
          </div>
        )}

        {status !== "loading" && !signedIn && (
          <div className="mt-6 border border-[var(--accent)] bg-[var(--accent-soft)] px-5 py-6">
            <h2 className="font-display text-[1.15rem] font-bold text-[var(--ink)]">
              {t("admin.restrictedTitle")}
            </h2>
            <p className="mt-1.5 text-[0.74rem] leading-relaxed text-[var(--muted)]">
              {t("admin.signIn")}
            </p>
            <button type="button" onClick={onAuth} className="btn btn-primary btn-sm mt-4">
              {t("nav.login")}
            </button>
          </div>
        )}

        {status !== "loading" && signedIn && !admin && (
          <div className="mt-6 border border-[var(--accent)] bg-[var(--accent-soft)] px-5 py-6">
            <h2 className="font-display text-[1.15rem] font-bold text-[var(--ink)]">
              {t("admin.restrictedTitle")}
            </h2>
            <p className="mt-1.5 text-[0.74rem] leading-relaxed text-[var(--muted)]">
              {t("admin.restrictedDesc")}
            </p>
            <a href="#/" className="btn btn-secondary btn-sm mt-4">
              {t("profile.back")}
            </a>
          </div>
        )}

        {admin && (
          <div className="mt-5">
            <div className="flex items-center gap-2 border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2">
              <Search className="h-3.5 w-3.5 shrink-0 text-[var(--faint)]" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value.slice(0, 60))}
                placeholder={t("admin.searchPlaceholder")}
                className="w-full bg-transparent text-[0.76rem] text-[var(--ink)] placeholder:text-[var(--faint)] focus:outline-none"
              />
              {loading && <Loader className="h-4 w-4 shrink-0 animate-spin text-white/30" />}
            </div>

            {failed && (
              <p className="mt-3 border border-[var(--accent)] bg-[var(--accent-soft)] px-3 py-2 text-[0.7rem] text-[var(--accent)]">
                {t("admin.grantFailed")}
              </p>
            )}

            <ul className="mt-3 space-y-3">
              {users.length === 0 && !loading ? (
                <li className="py-6 text-center font-mono text-[0.58rem] uppercase tracking-[0.06em] text-[var(--faint)]">
                  {t("admin.noUsers")}
                </li>
              ) : (
                users.map((row) => {
                  const self = row.id === user?.id;
                  const rowBusy = busy === row.id;
                  const protectedRow =
                    row.id === PROTECTED_USER_ID ||
                    row.username.toLowerCase() === PROTECTED_USERNAME;

                  return (
                    <li
                      key={row.id}
                      className="space-y-3.5 border border-[var(--line)] bg-[var(--surface-2)] p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <UserAvatar user={row} className="h-9 w-9 shrink-0" />
                          <div className="min-w-0 flex-1">
                            <p
                              className="flex items-center gap-1.5 truncate text-[0.76rem] font-semibold text-[var(--ink)]"
                              translate="no"
                            >
                              {row.displayName}
                              <VerifiedMark
                                role={row.role}
                                verified={row.verified}
                                supporter={row.supporter}
                                className="h-3.5 w-3.5"
                              />
                            </p>
                            <p className="truncate font-mono text-[0.58rem] text-[var(--faint)]">
                              <span translate="no">@{row.username}</span>
                              {self && (
                                <span className="ml-1.5 border border-[var(--accent)] px-1 py-0.5 text-[0.5rem] uppercase tracking-[0.05em] text-[var(--accent)]">
                                  {t("admin.you")}
                                </span>
                              )}
                            </p>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="border border-[var(--line)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[0.52rem] uppercase tracking-[0.05em] text-[var(--muted)]">
                            {t("admin.levelHint")} · {row.level} · {t(levelTitle(row.level))}
                          </span>
                          {rowBusy && <Loader className="h-3.5 w-3.5 animate-spin text-[var(--muted)]" />}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--line)] pt-3">
                        <span className="mono-label">{t("admin.role")}</span>
                        <select
                          value={row.role}
                          onChange={(event) =>
                            void changeRole(row, event.target.value as AuthRole)
                          }
                          disabled={self || protectedRow || rowBusy}
                          aria-label={t("admin.role")}
                          title={
                            protectedRow
                              ? t("admin.protected")
                              : self
                                ? t("admin.roleSelf")
                                : t("admin.role")
                          }
                          className="field h-8 w-auto min-w-[8.5rem] py-1 text-[0.68rem] disabled:opacity-50"
                          style={{ width: "auto" }}
                        >
                          <option value="member">{t("auth.roleMember")}</option>
                          <option value="moderator">{t("auth.roleModerator")}</option>
                          <option value="admin">{t("auth.roleAdmin")}</option>
                        </select>

                        <button
                          type="button"
                          onClick={() => void toggleSupporter(row)}
                          disabled={rowBusy}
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

                        <button
                          type="button"
                          onClick={() => void patchGrants(row, { verified: !row.grantedVerified })}
                          disabled={rowBusy}
                          aria-pressed={row.verified}
                          title={t("admin.verified")}
                          className={cn(
                            "inline-flex items-center gap-1 border px-2 py-1 font-mono text-[0.52rem] uppercase tracking-[0.05em] transition-colors disabled:opacity-50",
                            row.verified
                              ? "border-[var(--info)] bg-[var(--info-soft)] text-[var(--info)]"
                              : "border-[var(--line)] bg-[var(--surface)] text-[var(--muted)]",
                          )}
                        >
                          <BadgeCheck className="h-3 w-3" />
                          {t("admin.verified")}
                        </button>

                        <span className="mono-label ml-1">{t("admin.level")}</span>
                        <select
                          value={String(row.grantedLevel)}
                          onChange={(event) =>
                            void patchGrants(row, { level: Number(event.target.value) })
                          }
                          disabled={rowBusy}
                          aria-label={t("admin.level")}
                          className="field h-8 w-auto min-w-[7.5rem] py-1 text-[0.68rem] disabled:opacity-50"
                          style={{ width: "auto" }}
                        >
                          <option value="0">{t("admin.levelNatural")}</option>
                          {LEVELS.map((level) => (
                            <option key={level} value={String(level)}>
                              Lv {level} · {t(levelTitle(level))}
                            </option>
                          ))}
                        </select>

                        <div className="ml-auto flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void grantAll(row)}
                            disabled={rowBusy}
                            className="inline-flex items-center gap-1 border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 py-1.5 font-mono text-[0.52rem] uppercase tracking-[0.05em] text-[var(--accent)] transition-colors disabled:opacity-50"
                          >
                            <Check className="h-3 w-3" />
                            {t("admin.grantAll")}
                          </button>
                          <button
                            type="button"
                            onClick={() => void resetGrants(row)}
                            disabled={rowBusy}
                            className="inline-flex items-center gap-1 border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 font-mono text-[0.52rem] uppercase tracking-[0.05em] text-[var(--muted)] transition-colors disabled:opacity-50"
                          >
                            {t("admin.reset")}
                          </button>
                        </div>
                      </div>

                      <div className="border-t border-[var(--line)] pt-3">
                        <p className="mono-label">{t("admin.achievements")}</p>
                        <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-5">
                          {ACHIEVEMENT_IDS.map((id) => {
                            const Icon = ACHIEVEMENT_ICONS[id];
                            const state = row.achievements.find((item) => item.id === id);
                            const granted = row.grantedAchievements.includes(id);
                            const unlocked = Boolean(state?.unlocked);

                            return (
                              <button
                                key={id}
                                type="button"
                                onClick={() => toggleAchievement(row, id)}
                                disabled={rowBusy}
                                aria-pressed={unlocked}
                                title={t(`achievement.${id}.desc` as MessageKey)}
                                className={cn(
                                  "flex min-w-0 items-center gap-1.5 border px-2 py-1.5 text-left text-[10.5px] font-medium transition-colors disabled:opacity-50",
                                  unlocked
                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "border-[var(--line)] bg-[var(--surface)] text-[var(--muted)]",
                                )}
                              >
                                <Icon className="h-3.5 w-3.5 shrink-0" />
                                <span className="truncate">
                                  {t(`achievement.${id}.title` as MessageKey)}
                                </span>
                                {granted && (
                                  <Check
                                    className="ml-auto h-3 w-3 shrink-0"
                                    aria-label={t("admin.granted")}
                                  />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </li>
                  );
                })
              )}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
