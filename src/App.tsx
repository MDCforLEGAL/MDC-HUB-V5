import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "./auth/AuthProvider";
import { AuthModal, type AuthMode } from "./components/AuthModal";
import { SecretLoginModal } from "./components/SecretLoginModal";
import { CodeShowcase } from "./components/CodeShowcase";
import { Footer } from "./components/Footer";
import { Header } from "./components/Header";
import { Hero } from "./components/Hero";
import { ScriptExplorer } from "./components/ScriptExplorer";
import { PublishScriptModal } from "./components/PublishScriptModal";
import { ScriptModal } from "./components/ScriptModal";
import { AiLinkModal } from "./components/AiLinkModal";
import { Toast } from "./components/Toast";
import type { ScriptEntry } from "./data/scripts";
import { usePresence } from "./hooks/usePresence";
import { useScriptLibrary } from "./hooks/useScriptLibrary";
import { useAccountPage, useAdminPage, useProfileUsername, useSourcePage } from "./hooks/useSourcePage";
import { AccountPage } from "./components/AccountPage";
import { AdminPanel } from "./components/AdminPanel";
import { AdsterraNativeBanner } from "./components/AdsterraNativeBanner";
import { PublicProfilePage } from "./components/PublicProfilePage";
import { LayoutPrompt } from "./components/LayoutPrompt";
import { OnboardingTour, TOUR_STORAGE_PREFIX } from "./components/OnboardingTour";
import { LuaEditorModal } from "./components/LuaEditorModal";
import { IntroSplash } from "./components/IntroSplash";
import { RebrandIntro, REBRAND_STORAGE_KEY } from "./components/RebrandIntro";
import { DiscordFloat } from "./components/DiscordFloat";
import { PerformanceGuard } from "./components/PerformanceGuard";
import { RepoImportModal } from "./components/RepoImportModal";
import { ReposSection } from "./components/ReposSection";
import { useI18n } from "./i18n";
import { applyLayoutMode, type LayoutMode } from "./lib/layout";
import { createAiEditLink, getStoredToken, type ScriptSection } from "./lib/api";

interface ToastState {
  id: number;
  message: string;
}

function hasPendingRebrand(): boolean {
  try {
    return !window.localStorage.getItem(REBRAND_STORAGE_KEY);
  } catch {
    // Private browsing can block storage; still show the announcement once.
    return true;
  }
}

export default function App() {
  const library = useScriptLibrary();
  const presence = usePresence();
  const sourcePage = useSourcePage();
  const accountPage = useAccountPage();
  const adminPage = useAdminPage();
  const profileUsername = useProfileUsername();
  const { user, signedIn, status, error: authError } = useAuth();
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [activeScript, setActiveScript] = useState<ScriptEntry | null>(null);
  const [authMode, setAuthMode] = useState<AuthMode | null>(null);
  const [secretOpen, setSecretOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishSeed, setPublishSeed] = useState<{
    code: string;
    title: string;
    wantAiLink: boolean;
  } | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [layoutMode, setLayoutMode] = useState<LayoutMode | null>(null);
  const [rebrandVisible, setRebrandVisible] = useState(hasPendingRebrand);
  const [introVisible, setIntroVisible] = useState(() => !hasPendingRebrand());
  const [repoImportOpen, setRepoImportOpen] = useState(false);
  const [repoVersion, setRepoVersion] = useState(0);
  const [tourOpen, setTourOpen] = useState(false);
  const [aiLinkModal, setAiLinkModal] = useState<{
    scriptId: string;
    section: ScriptSection;
    initial?: { url: string; expiresAt: string | null };
  } | null>(null);
  const repoPrompted = useRef(false);
  const tourOpening = useRef(false);
  const tourShown = useRef<string | null>(null);

  const openTour = useCallback(() => {
    tourOpening.current = true;
    setTourOpen(true);
  }, []);

  const closeTour = useCallback(() => {
    tourOpening.current = false;
    setTourOpen(false);
  }, []);

  const notify = useCallback((message: string) => {
    setToast({ id: Date.now(), message });
  }, []);

  const chooseLayout = useCallback((mode: LayoutMode) => {
    applyLayoutMode(mode);
    setLayoutMode(mode);
  }, []);

  const closeScript = useCallback(() => setActiveScript(null), []);
  const closeAuth = useCallback(() => setAuthMode(null), []);
  const closeSecret = useCallback(() => setSecretOpen(false), []);
  const closePublish = useCallback(() => {
    setPublishOpen(false);
    setPublishSeed(null);
  }, []);
  const closeEditor = useCallback(() => setEditorOpen(false), []);
  const closeRepoImport = useCallback(() => setRepoImportOpen(false), []);
  const finishIntro = useCallback(() => setIntroVisible(false), []);

  const finishRebrand = useCallback(() => {
    try {
      window.localStorage.setItem(REBRAND_STORAGE_KEY, "1");
    } catch {
      // Private browsing can block storage; continue without persistence.
    }
    setRebrandVisible(false);
  }, []);

  const seenUser = useRef<{ ready: boolean; id: string | null }>({ ready: false, id: null });

  useEffect(() => {
    if (status === "loading") return;

    const id = user?.id ?? null;
    if (!seenUser.current.ready) {
      seenUser.current = { ready: true, id };
      return;
    }
    if (seenUser.current.id === id) return;

    if (id && user) notify(t("toast.welcome", { name: user.displayName }));
    else if (!id) notify(t("toast.signedOut"));

    seenUser.current.id = id;
  }, [status, user, notify, t]);

  useEffect(() => {
    if (authError === "callback") setAuthMode("login");
  }, [authError]);

  // A GitHub sign-in is the moment when importing a repo is most useful, so
  // ask once per browser session instead of nagging on every reload.
  // A newly signed-in member gets a short page tour once per browser.
  useEffect(() => {
    if (!signedIn || !user || introVisible || rebrandVisible || layoutMode === null) return;
    if (tourShown.current === user.id) return;
    tourShown.current = user.id;

    const key = `${TOUR_STORAGE_PREFIX}${user.id}`;
    try {
      if (window.localStorage.getItem(key)) return;
      window.localStorage.setItem(key, "1");
    } catch {
      // Private browsing can block storage; the tour still shows once.
    }

    openTour();
  }, [introVisible, layoutMode, openTour, rebrandVisible, signedIn, user]);

  useEffect(() => {
    if (status !== "loading" && !signedIn && tourOpen) closeTour();
  }, [closeTour, signedIn, status, tourOpen]);

  useEffect(() => {
    if (!signedIn || user?.provider !== "github" || repoPrompted.current) return;
    if (tourOpen || tourOpening.current) return;
    repoPrompted.current = true;

    try {
      const key = `mdc-hub.repo-prompt.${user.id}`;
      if (window.sessionStorage.getItem(key)) return;
      window.sessionStorage.setItem(key, "1");
    } catch {
      // Private browsing can block sessionStorage; the prompt still appears.
    }

    setRepoImportOpen(true);
  }, [signedIn, tourOpen, user]);

  const scrollToResults = useCallback(() => {
    document.getElementById("kesfet")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  // Official site-published scripts live only in the MDC Scripts section.
  const discoverScripts = useMemo(
    () => library.scripts.filter((script) => !script.official),
    [library.scripts],
  );

  const heroResultCount = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return discoverScripts.length;

    return discoverScripts.filter((script) => {
      const haystack = [
        script.game,
        script.title,
        script.author,
        script.category,
        script.sourceLabel ?? "",
        ...script.tags,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    }).length;
  }, [discoverScripts, query]);

  const workingRate = useMemo(() => {
    if (discoverScripts.length === 0) return 0;
    const working = discoverScripts.filter((script) => script.status === "working").length;
    return Math.round((working / discoverScripts.length) * 1000) / 10;
  }, [discoverScripts]);

  const popularSearches = useMemo(() => {
    const gameTerms = library.games.slice(0, 3);
    return Array.from(new Set([...gameTerms, "Auto Farm", "ESP"])).slice(0, 5);
  }, [library.games]);

  // Each section keeps its own feed: official MDC scripts never mix with
  // community uploads.
  const pageScripts = useMemo(() => {
    if (sourcePage === "all") return discoverScripts;
    return library.scripts.filter((script) => script.source === sourcePage);
  }, [discoverScripts, library.scripts, sourcePage]);

  const pageCategories = useMemo(() => {
    const base =
      sourcePage === "all"
        ? library.categories.filter((category) => category.id !== "mdc")
        : library.categories;
    return base
      .map((category) => ({
        ...category,
        count: pageScripts.filter((script) =>
          (script.categoryIds ?? []).includes(category.id),
        ).length,
      }))
      .filter((category) => category.count > 0);
  }, [library.categories, pageScripts, sourcePage]);

  const firstPage = useRef(true);
  useEffect(() => {
    if (firstPage.current) {
      firstPage.current = false;
      return;
    }
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [sourcePage]);

  const overlayOpen = Boolean(
    activeScript ||
      authMode ||
      secretOpen ||
      publishOpen ||
      repoImportOpen ||
      editorOpen ||
      aiLinkModal,
  );

  useEffect(() => {
    if (!overlayOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [overlayOpen]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [accountPage, adminPage, profileUsername]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "l") {
        event.preventDefault();
        setSecretOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="site-shell relative min-h-screen">
      <div className="ambient-glow" aria-hidden="true" />
      <Header
        onAuth={setAuthMode}
        onPublish={() => {
          setPublishSeed(null);
          setPublishOpen(true);
        }}
        onEditor={() => setEditorOpen(true)}
      />

      <main>
        {adminPage ? (
          <AdminPanel onAuth={() => setAuthMode("login")} onNotify={notify} />
        ) : accountPage ? (
          <AccountPage
            onAuth={() => setAuthMode("login")}
            onNotify={notify}
            onStartTour={openTour}
          />
        ) : profileUsername ? (
          <PublicProfilePage username={profileUsername} onNotify={notify} />
        ) : (
          <>
        {sourcePage === "all" && (
          <>
            <Hero
              query={query}
              onQueryChange={setQuery}
              onSubmitSearch={scrollToResults}
              resultCount={heroResultCount}
              scriptCount={discoverScripts.length}
              workingRate={workingRate}
              lastSync={library.generatedAt}
              libraryState={library.state}
              presence={presence.stats}
              presenceState={presence.state}
              popularSearches={popularSearches}
            />
          </>
        )}

        <ScriptExplorer
          page={sourcePage}
          paused={tourOpen}
          scripts={pageScripts}
          categories={pageCategories}
          sources={library.sources}
          libraryState={library.state}
          lastSync={library.generatedAt}
          query={query}
          onQueryChange={setQuery}
          onOpenScript={setActiveScript}
          onNotify={notify}
          onPublish={() => {
            setPublishSeed(null);
            setPublishOpen(true);
          }}
          onEditor={() => setEditorOpen(true)}
        />

        {sourcePage === "all" && (
          <CodeShowcase
            onNotify={notify}
            onShare={(payload) => {
              setPublishSeed(payload);
              setPublishOpen(true);
            }}
          />
        )}

        {sourcePage === "all" && (
          <ReposSection
            refreshKey={repoVersion}
            onImport={() => {
              if (signedIn) setRepoImportOpen(true);
              else setAuthMode("login");
            }}
          />
        )}

        <AdsterraNativeBanner />
          </>
        )}

        <Footer
          onOpenAuth={() => setAuthMode("signup")}
          onSecretLogin={() => setSecretOpen(true)}
        />
      </main>

      {activeScript && (
        <ScriptModal
          script={activeScript}
          onClose={closeScript}
          onNotify={notify}
          onScriptUpdated={(updated) => {
            setActiveScript(updated);
            library.reload();
          }}
        />
      )}

      {authMode && (
        <AuthModal mode={authMode} onModeChange={setAuthMode} onClose={closeAuth} />
      )}

      {secretOpen && <SecretLoginModal onClose={closeSecret} onNotify={notify} />}

      {repoImportOpen && (
        <RepoImportModal
          onClose={closeRepoImport}
          onNotify={notify}
          onChanged={() => setRepoVersion((version) => version + 1)}
        />
      )}

      {editorOpen && (
        <LuaEditorModal onClose={closeEditor} onNotify={notify} />
      )}

      {publishOpen && (
        <PublishScriptModal
          onClose={closePublish}
          onNotify={notify}
          initialCode={publishSeed?.code}
          initialTitle={publishSeed?.title}
          startWithAiLink={publishSeed?.wantAiLink}
          onPublished={(created, wantAiLink) => {
            setPublishOpen(false);
            setPublishSeed(null);
            library.reload();
            notify(t("publish.success"));
            if (created && wantAiLink) {
              void (async () => {
                const token = await getStoredToken();
                if (!token) return;
                try {
                  const result = await createAiEditLink(token, created.id);
                  setAiLinkModal({
                    scriptId: created.id,
                    section: created.section,
                    initial: { url: result.url, expiresAt: result.link.expiresAt },
                  });
                } catch {
                  notify(t("aiLink.failed"));
                }
              })();
            }
          }}
        />
      )}

      {aiLinkModal && (
        <AiLinkModal
          scriptId={aiLinkModal.scriptId}
          section={aiLinkModal.section}
          initial={aiLinkModal.initial}
          onClose={() => setAiLinkModal(null)}
          onNotify={notify}
        />
      )}

      {toast && <Toast key={toast.id} message={toast.message} onClose={() => setToast(null)} />}

      <DiscordFloat />
      <PerformanceGuard onNotify={notify} />

      {tourOpen && <OnboardingTour open={tourOpen} onClose={closeTour} />}

      {layoutMode === null && <LayoutPrompt onChoose={chooseLayout} />}

      {rebrandVisible && <RebrandIntro onDone={finishRebrand} />}
      {!rebrandVisible && introVisible && <IntroSplash onDone={finishIntro} />}
    </div>
  );
}
