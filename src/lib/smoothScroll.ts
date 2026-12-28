import { shouldReduceMotion } from "./spring";

/**
 * Adds spring-damped smoothing to wheel scrolling. Touch devices, reduced
 * motion users and low graphics mode keep their native scroll.
 * Only window scrolling is changed; inner scroll areas stay native.
 */
export function installSmoothScroll(): () => void {
  if (typeof window === "undefined") return () => {};
  if (shouldReduceMotion()) return () => {};
  if (window.matchMedia?.("(pointer: coarse)").matches) return () => {};

  const stiffness = 190;
  const damping = 26;

  let current = window.scrollY;
  let target = current;
  let velocity = 0;
  let raf = 0;
  let last = 0;
  let lastSet = current;

  const maxScroll = () =>
    Math.max(0, document.documentElement.scrollHeight - window.innerHeight);

  const clamp = (value: number) => Math.min(Math.max(value, 0), maxScroll());

  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    velocity = 0;
    last = 0;
  };

  const isScrollableAncestor = (node: Element | null): boolean => {
    let el = node;
    while (el && el !== document.body && el !== document.documentElement) {
      const style = window.getComputedStyle(el);
      const overflowY = style.overflowY;
      if (
        (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") &&
        el.scrollHeight > el.clientHeight + 1
      ) {
        return true;
      }
      el = el.parentElement;
    }
    return false;
  };

  const tick = (now: number) => {
    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
    last = now;
    target = clamp(target);

    const h = 1 / 120;
    let remaining = dt;
    while (remaining > 0) {
      const slice = Math.min(h, remaining);
      velocity += (stiffness * (target - current) - damping * velocity) * slice;
      current += velocity * slice;
      current = clamp(current);
      remaining -= slice;
    }

    if (Math.abs(target - current) < 0.4 && Math.abs(velocity) < 1.5) {
      current = target;
      velocity = 0;
      raf = 0;
      last = 0;
      window.scrollTo({ top: current, behavior: "instant" as ScrollBehavior });
      lastSet = window.scrollY;
      return;
    }

    window.scrollTo({ top: current, behavior: "instant" as ScrollBehavior });
    lastSet = window.scrollY;
    raf = requestAnimationFrame(tick);
  };

  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.defaultPrevented) return;
    if (document.body.style.overflow === "hidden") return;

    const max = maxScroll();
    if (max <= 0) return;
    if (isScrollableAncestor(event.target as Element | null)) return;

    let delta = event.deltaY;
    if (event.deltaMode === 1) delta *= 16;
    else if (event.deltaMode === 2) delta *= window.innerHeight;
    if (Math.abs(delta) < 0.5) return;

    event.preventDefault();

    if (!raf) {
      current = window.scrollY;
      target = current;
      velocity = 0;
      last = 0;
    }

    target = Math.max(0, target + delta);
    if (!raf) raf = requestAnimationFrame(tick);
  };

  const onScroll = () => {
    // External scrolls (scrollbar drag, keyboard, touch) win over smoothing.
    if (!raf || Math.abs(window.scrollY - lastSet) > 2) {
      stop();
      current = window.scrollY;
      target = current;
      lastSet = window.scrollY;
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "].includes(event.key)) {
      stop();
    }
  };

  window.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("touchstart", stop, { passive: true });

  return () => {
    stop();
    window.removeEventListener("wheel", onWheel);
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("touchstart", stop);
  };
}
