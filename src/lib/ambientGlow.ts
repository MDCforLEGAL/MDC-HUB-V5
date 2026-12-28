import { shouldReduceMotion } from "./spring";

const SMOOTHING = 8;

/**
 * Soft white-grey glow that follows the pointer in the monochrome glass theme.
 * One fixed element, one rAF loop, only a translate3d transform is updated via
 * CSS variables. Disabled on touch, reduced motion and low graphics mode.
 */
export function installAmbientGlow(): () => void {
  if (typeof window === "undefined") return () => {};
  if (!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) return () => {};

  const root = document.documentElement;
  let targetX = window.innerWidth * 0.5;
  let targetY = window.innerHeight * 0.38;
  let curX = targetX;
  let curY = targetY;
  let raf = 0;
  let last = 0;

  const paint = () => {
    root.style.setProperty("--ambient-x", `${curX.toFixed(1)}px`);
    root.style.setProperty("--ambient-y", `${curY.toFixed(1)}px`);
  };

  const tick = (now: number) => {
    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
    last = now;
    const k = 1 - Math.exp(-dt * SMOOTHING);
    curX += (targetX - curX) * k;
    curY += (targetY - curY) * k;
    paint();

    if (Math.abs(targetX - curX) < 0.4 && Math.abs(targetY - curY) < 0.4) {
      curX = targetX;
      curY = targetY;
      paint();
      raf = 0;
      last = 0;
      return;
    }

    raf = requestAnimationFrame(tick);
  };

  const start = () => {
    if (!raf) raf = requestAnimationFrame(tick);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (event.pointerType && event.pointerType !== "mouse") return;
    if (root.dataset.theme !== "mono") return;
    if (shouldReduceMotion()) return;

    targetX = event.clientX;
    targetY = event.clientY;
    start();
  };

  const onResize = () => {
    if (shouldReduceMotion()) return;
    if (!raf) {
      curX = targetX = Math.min(targetX, window.innerWidth);
      curY = targetY = Math.min(targetY, window.innerHeight);
      paint();
    }
  };

  paint();
  document.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("resize", onResize, { passive: true });

  return () => {
    if (raf) cancelAnimationFrame(raf);
    document.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("resize", onResize);
    root.style.removeProperty("--ambient-x");
    root.style.removeProperty("--ambient-y");
  };
}
