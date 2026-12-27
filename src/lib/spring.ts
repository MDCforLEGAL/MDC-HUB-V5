export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass?: number;
}

export interface SpringOptions extends SpringConfig {
  from?: number;
  to?: number;
  velocity?: number;
  onUpdate?: (value: number, velocity: number) => void;
  onComplete?: () => void;
}

/** True when motion should be skipped for accessibility or low graphics mode. */
export function shouldReduceMotion(): boolean {
  if (typeof window === "undefined") return true;
  if (document.documentElement.dataset.graphics === "low") return true;
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/**
 * Damped spring integrator driven by requestAnimationFrame.
 * Integrates in small fixed sub-steps so it stays stable at any refresh rate.
 * Returns a cancel function.
 */
export function runSpring({
  from = 0,
  to = 1,
  velocity = 0,
  stiffness,
  damping,
  mass = 1,
  onUpdate,
  onComplete,
}: SpringOptions): () => void {
  let x = from;
  let v = velocity;
  let raf = 0;
  let last = 0;
  let cancelled = false;

  const step = (now: number) => {
    if (cancelled) return;

    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
    last = now;

    const h = 1 / 120;
    let remaining = dt;
    while (remaining > 0) {
      const slice = Math.min(h, remaining);
      const acceleration = (-stiffness * (x - to) - damping * v) / mass;
      v += acceleration * slice;
      x += v * slice;
      remaining -= slice;
    }

    if (Math.abs(x - to) < 0.0008 && Math.abs(v) < 0.02) {
      x = to;
      onUpdate?.(x, 0);
      onComplete?.();
      return;
    }

    onUpdate?.(x, v);
    raf = requestAnimationFrame(step);
  };

  raf = requestAnimationFrame(step);
  return () => {
    cancelled = true;
    cancelAnimationFrame(raf);
  };
}
