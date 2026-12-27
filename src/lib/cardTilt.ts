import { shouldReduceMotion } from "./spring";

const MAX_TILT = 8;
const HOVER_SCALE = 1.02;
const PERSPECTIVE = 900;
const SMOOTHING = 14;

const cardVars = [
  "--mouse-x",
  "--mouse-y",
  "--glare-opacity",
  "--spotlight-opacity",
] as const;

/**
 * Delegated 3D tilt + two-layer glare for every .script-card, including cards
 * rendered later by filtering or pagination. One rAF loop, GPU-only transforms,
 * and CSS variables for the light layers. Disabled on touch and reduced motion.
 */
export function installCardTilt(): () => void {
  if (typeof window === "undefined") return () => {};
  if (shouldReduceMotion()) return () => {};
  if (!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) return () => {};

  let hoverCard: HTMLElement | null = null;
  let paintCard: HTMLElement | null = null;
  let raf = 0;
  let last = 0;

  let curRx = 0;
  let curRy = 0;
  let curScale = 1;
  let curMx = 50;
  let curMy = 50;
  let curGlare = 0;
  let curSpot = 0;

  let targetRx = 0;
  let targetRy = 0;
  let targetScale = 1;
  let targetMx = 50;
  let targetMy = 50;
  let targetGlare = 0;
  let targetSpot = 0;

  const paint = () => {
    if (!paintCard) return;
    const style = paintCard.style;
    style.setProperty("--mouse-x", `${curMx.toFixed(2)}%`);
    style.setProperty("--mouse-y", `${curMy.toFixed(2)}%`);
    style.setProperty("--glare-opacity", curGlare.toFixed(3));
    style.setProperty("--spotlight-opacity", curSpot.toFixed(3));
    style.transform =
      `perspective(${PERSPECTIVE}px) translate3d(0, -2px, 0) ` +
      `rotateX(${curRx.toFixed(3)}deg) rotateY(${curRy.toFixed(3)}deg) ` +
      `scale3d(${curScale.toFixed(4)}, ${curScale.toFixed(4)}, ${curScale.toFixed(4)})`;
  };

  const clearCard = (card: HTMLElement) => {
    card.classList.remove("is-tilting");
    card.style.transform = "";
    for (const name of cardVars) card.style.removeProperty(name);
  };

  const resetState = () => {
    curRx = targetRx = 0;
    curRy = targetRy = 0;
    curScale = targetScale = 1;
    curMx = targetMx = 50;
    curMy = targetMy = 50;
    curGlare = targetGlare = 0;
    curSpot = targetSpot = 0;
  };

  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    last = 0;
  };

  const tick = (now: number) => {
    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
    last = now;
    const k = 1 - Math.exp(-dt * SMOOTHING);

    curRx += (targetRx - curRx) * k;
    curRy += (targetRy - curRy) * k;
    curScale += (targetScale - curScale) * k;
    curMx += (targetMx - curMx) * k;
    curMy += (targetMy - curMy) * k;
    curGlare += (targetGlare - curGlare) * k;
    curSpot += (targetSpot - curSpot) * k;

    paint();

    const settled =
      Math.abs(targetRx - curRx) < 0.03 &&
      Math.abs(targetRy - curRy) < 0.03 &&
      Math.abs(targetScale - curScale) < 0.0002 &&
      Math.abs(targetMx - curMx) < 0.05 &&
      Math.abs(targetMy - curMy) < 0.05 &&
      Math.abs(targetGlare - curGlare) < 0.002 &&
      Math.abs(targetSpot - curSpot) < 0.002;

    if (settled) {
      curRx = targetRx;
      curRy = targetRy;
      curScale = targetScale;
      curMx = targetMx;
      curMy = targetMy;
      curGlare = targetGlare;
      curSpot = targetSpot;
      paint();

      raf = 0;
      last = 0;

      if (!hoverCard && paintCard) {
        clearCard(paintCard);
        paintCard = null;
      }
      return;
    }

    raf = requestAnimationFrame(tick);
  };

  const start = () => {
    if (!raf && paintCard) raf = requestAnimationFrame(tick);
  };

  const setHover = (card: HTMLElement | null) => {
    if (card === hoverCard) return;

    if (!card) {
      hoverCard = null;
      targetRx = 0;
      targetRy = 0;
      targetScale = 1;
      targetGlare = 0;
      targetSpot = 0;
      start();
      return;
    }

    // Moving directly between cards: drop the old card immediately.
    if (paintCard && paintCard !== card) clearCard(paintCard);

    paintCard = card;
    hoverCard = card;
    resetState();
    card.classList.add("is-tilting");
    paint();
    start();
  };

  const updateTarget = (card: HTMLElement, clientX: number, clientY: number) => {
    const rect = card.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    const px = Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1);
    const py = Math.min(Math.max((clientY - rect.top) / rect.height, 0), 1);

    targetMx = px * 100;
    targetMy = py * 100;
    targetRy = (0.5 - px) * 2 * MAX_TILT;
    targetRx = (py - 0.5) * 2 * MAX_TILT;
    targetScale = HOVER_SCALE;
    targetGlare = 1;
    targetSpot = 1;
  };

  const onPointerMove = (event: PointerEvent) => {
    if (event.pointerType && event.pointerType !== "mouse") return;

    if (shouldReduceMotion()) {
      if (paintCard) {
        clearCard(paintCard);
        paintCard = null;
        hoverCard = null;
      }
      stop();
      return;
    }

    const target = event.target as Element | null;
    const card = target?.closest?.(".script-card") as HTMLElement | null;
    setHover(card ?? null);
    if (card) {
      updateTarget(card, event.clientX, event.clientY);
      start();
    }
  };

  const clearHover = () => setHover(null);

  const onViewportChange = () => {
    // Cards moved under a stationary cursor: do not keep a stale tilt.
    if (hoverCard) clearHover();
  };

  document.addEventListener("pointermove", onPointerMove, { passive: true });
  document.addEventListener("pointercancel", clearHover, { passive: true });
  document.documentElement.addEventListener("mouseleave", clearHover);
  window.addEventListener("scroll", onViewportChange, { passive: true });
  window.addEventListener("resize", onViewportChange, { passive: true });
  document.addEventListener("visibilitychange", onViewportChange);

  return () => {
    stop();
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointercancel", clearHover);
    document.documentElement.removeEventListener("mouseleave", clearHover);
    window.removeEventListener("scroll", onViewportChange);
    window.removeEventListener("resize", onViewportChange);
    document.removeEventListener("visibilitychange", onViewportChange);
    if (paintCard) clearCard(paintCard);
    hoverCard = null;
    paintCard = null;
  };
}
