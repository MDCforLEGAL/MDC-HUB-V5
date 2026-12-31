import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n, type MessageKey } from "../i18n";
import { ArrowRight, X } from "./Icons";

export const TOUR_STORAGE_PREFIX = "mdc-hub.tour.";

interface TourStep {
  selector: string;
  titleKey: MessageKey;
  bodyKey: MessageKey;
}

const STEPS: TourStep[] = [
  {
    selector: ".site-header .header-inner",
    titleKey: "tour.header.title",
    bodyKey: "tour.header.body",
  },
  {
    selector: "#top .hero-copy",
    titleKey: "tour.hero.title",
    bodyKey: "tour.hero.body",
  },
  {
    selector: "#kesfet .explorer-head",
    titleKey: "tour.catalog.title",
    bodyKey: "tour.catalog.body",
  },
  {
    selector: "#kod",
    titleKey: "tour.code.title",
    bodyKey: "tour.code.body",
  },
  {
    selector: "#repolar",
    titleKey: "tour.repos.title",
    bodyKey: "tour.repos.body",
  },
  {
    selector: "#topluluk",
    titleKey: "tour.community.title",
    bodyKey: "tour.community.body",
  },
  {
    selector: ".account-trigger",
    titleKey: "tour.account.title",
    bodyKey: "tour.account.body",
  },
];

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface OnboardingTourProps {
  open: boolean;
  onClose: () => void;
}

function measureTarget(selector: string): HTMLElement | null {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) return null;
  const style = window.getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden") return null;
  return element;
}

export function OnboardingTour({ open, onClose }: OnboardingTourProps) {
  const { t } = useI18n();
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [viewport, setViewport] = useState({
    width: typeof window === "undefined" ? 1024 : window.innerWidth,
    height: typeof window === "undefined" ? 768 : window.innerHeight,
  });
  const [cardHeight, setCardHeight] = useState(230);
  const cardRef = useRef<HTMLDivElement>(null);
  const total = STEPS.length;

  useLayoutEffect(() => {
    if (!open) return;
    const height = cardRef.current?.offsetHeight ?? 0;
    if (height > 0 && Math.abs(height - cardHeight) > 1) setCardHeight(height);
  });

  const close = useCallback(() => {
    onClose();
  }, [onClose]);

  // Always start on the main page so every section exists, and reset to step 1.
  useEffect(() => {
    if (!open) return;
    setIndex(0);
    if (window.location.hash && window.location.hash !== "#/" && window.location.hash !== "#") {
      window.location.hash = "#/";
    }
  }, [open]);

  const target = open ? STEPS[index] : null;

  useEffect(() => {
    if (!open) return;
    const update = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open]);

  useEffect(() => {
    if (!open || !target) return;

    let cancelled = false;
    let attempts = 0;
    let retryTimer = 0;

    const sync = () => {
      if (cancelled) return;
      const element = measureTarget(target.selector);
      if (!element) return;
      const box = element.getBoundingClientRect();
      setRect({ top: box.top, left: box.left, width: box.width, height: box.height });
    };

    const locate = () => {
      if (cancelled) return;
      const element = measureTarget(target.selector);
      if (!element) {
        attempts += 1;
        if (attempts > 30) {
          // The section is not on this page; skip it instead of stalling.
          setIndex((current) => (current + 1 < total ? current + 1 : current));
          return;
        }
        retryTimer = window.setTimeout(locate, 60);
        return;
      }

      const fixedHeader = Boolean(element.closest(".site-header"));
      if (!fixedHeader) {
        element.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      sync();
      window.setTimeout(sync, 380);
    };

    // Keep the highlighted section in view when the page changes size
    // (late images, ads) so the tour never highlights an off-screen spot.
    let lastScroll = 0;
    let resizeTimer = 0;
    const keepInView = () => {
      if (cancelled) return;
      const element = measureTarget(target.selector);
      if (!element) return;
      const box = element.getBoundingClientRect();
      const visible = box.bottom > 8 && box.top < window.innerHeight - 8;
      if (visible) {
        sync();
        return;
      }
      const now = Date.now();
      if (now - lastScroll < 700) return;
      lastScroll = now;
      element.scrollIntoView({ behavior: "smooth", block: "center" });
      sync();
    };
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(keepInView, 120);
    };

    setRect(null);
    locate();

    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
    resizeObserver?.observe(document.body);
    window.addEventListener("scroll", sync, true);
    window.addEventListener("resize", sync);

    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
      window.clearTimeout(resizeTimer);
      resizeObserver?.disconnect();
      window.removeEventListener("scroll", sync, true);
      window.removeEventListener("resize", sync);
    };
  }, [open, target, total]);

  useEffect(() => {
    if (!open) return;
    cardRef.current?.focus({ preventScroll: true });
  }, [open, index]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setIndex((current) => {
          if (current + 1 >= total) {
            close();
            return current;
          }
          return current + 1;
        });
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        setIndex((current) => Math.max(0, current - 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close, open, total]);

  const next = () => {
    if (index + 1 >= total) close();
    else setIndex(index + 1);
  };

  if (!open) return null;

  const step = STEPS[index];
  const isLast = index === total - 1;
  const padding = 6;
  const ring = rect
    ? (() => {
        const height = Math.min(viewport.height - 8, rect.height + padding * 2);
        const top = Math.max(4, Math.min(viewport.height - 8 - height, rect.top - padding));
        const width = Math.min(viewport.width - 8, rect.width + padding * 2);
        const left = Math.max(4, Math.min(viewport.width - 8 - width, rect.left - padding));
        return { left, top, width, height };
      })()
    : null;

  const cardWidth = Math.min(384, viewport.width - 24);
  const estimatedHeight = cardHeight;
  let cardLeft = viewport.width / 2 - cardWidth / 2;
  let cardTop = viewport.height / 2 - estimatedHeight / 2;

  if (ring) {
    cardLeft = ring.left + ring.width / 2 - cardWidth / 2;
    const below = ring.top + ring.height + 14;
    const above = ring.top - 14 - estimatedHeight;
    if (below + estimatedHeight <= viewport.height - 12) cardTop = below;
    else if (above >= 12) cardTop = above;
    else cardTop = Math.max(12, viewport.height - estimatedHeight - 12);
  }

  cardLeft = Math.max(12, Math.min(viewport.width - cardWidth - 12, cardLeft));
  cardTop = Math.max(12, Math.min(viewport.height - estimatedHeight - 12, cardTop));

  return (
    <div className="tour-root" role="presentation">
      <div className="fixed inset-0 z-[108]" aria-hidden="true" onClick={(event) => event.stopPropagation()} />
      {ring && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-[109] border-2 border-[var(--accent)]"
          style={{
            left: ring.left,
            top: ring.top,
            width: ring.width,
            height: ring.height,
            borderRadius: 3,
            boxShadow: "0 0 0 9999px rgba(4, 5, 7, 0.74)",
          }}
        />
      )}

      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        tabIndex={-1}
        className="modal-in fixed z-[112] border border-[var(--line-strong)] bg-[var(--surface)] p-4 shadow-[var(--shadow)] focus:outline-none sm:p-5"
        style={{
          left: cardLeft,
          top: cardTop,
          width: cardWidth,
          maxHeight: Math.max(160, viewport.height - 24),
          overflowY: "auto",
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <span className="section-kicker">{t("tour.kicker")}</span>
          <button
            type="button"
            onClick={close}
            aria-label={t("tour.closeAria")}
            className="grid h-6 w-6 shrink-0 place-items-center text-[var(--faint)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <p className="mt-2 font-mono text-[0.55rem] uppercase tracking-[0.08em] text-[var(--faint)]">
          {t("tour.step", { current: index + 1, total })}
        </p>
        <h2
          id="tour-title"
          className="mt-1 font-display text-[1.1rem] font-bold leading-tight tracking-[-0.03em] text-[var(--ink)]"
        >
          {t(step.titleKey)}
        </h2>
        <p
          id="tour-body"
          className="mt-2 text-[0.72rem] leading-relaxed text-[var(--muted)]"
        >
          {t(step.bodyKey)}
        </p>

        <div className="mt-3 flex gap-1" aria-hidden="true">
          {STEPS.map((_, dot) => (
            <span
              key={dot}
              className={
                dot === index
                  ? "h-1 flex-1 bg-[var(--accent)]"
                  : "h-1 flex-1 bg-[var(--line)]"
              }
            />
          ))}
        </div>

        <div className="mt-4 flex items-center justify-between gap-2">
          <button type="button" onClick={close} className="btn btn-ghost btn-sm">
            {t("tour.skip")}
          </button>
          <div className="flex items-center gap-2">
            {index > 0 && (
              <button
                type="button"
                onClick={() => setIndex(index - 1)}
                className="btn btn-secondary btn-sm"
              >
                {t("tour.back")}
              </button>
            )}
            <button type="button" onClick={next} className="btn btn-primary btn-sm">
              {isLast ? t("tour.finish") : t("tour.next")}
              {!isLast && <ArrowRight className="h-3 w-3" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
