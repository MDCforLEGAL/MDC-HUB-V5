import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { runSpring, shouldReduceMotion } from "../lib/spring";

interface RevealProps {
  children: ReactNode;
  className?: string;
  delay?: number;
  distance?: number;
}

/** Reveals content on scroll with a damped spring (transform + opacity only). */
export function Reveal({ children, className, delay = 0, distance = 18 }: RevealProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;

    let cancelled = false;
    let timer = 0;
    let cancelSpring: (() => void) | undefined;

    const showInstantly = () => {
      node.classList.add("is-visible");
      node.style.opacity = "1";
      node.style.transform = "translate3d(0, 0, 0)";
      node.style.willChange = "auto";
    };

    if (shouldReduceMotion() || typeof IntersectionObserver === "undefined") {
      showInstantly();
      return;
    }

    const reveal = () => {
      if (cancelled) return;
      node.classList.add("is-visible");
      if (shouldReduceMotion()) {
        showInstantly();
        return;
      }

      node.style.opacity = "0";
      node.style.transform = `translate3d(0, ${distance}px, 0)`;

      cancelSpring = runSpring({
        from: 0,
        to: 1,
        stiffness: 180,
        damping: 22,
        onUpdate: (progress) => {
          const y = distance * (1 - progress);
          const opacity = Math.min(1, Math.max(0, progress * 1.35));
          node.style.transform = `translate3d(0, ${y.toFixed(3)}px, 0)`;
          node.style.opacity = opacity.toFixed(3);
        },
        onComplete: () => {
          node.style.transform = "translate3d(0, 0, 0)";
          node.style.opacity = "1";
          node.style.willChange = "auto";
        },
      });
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          observer.unobserve(entry.target);
          if (delay > 0) timer = window.setTimeout(reveal, delay);
          else reveal();
        }
      },
      { threshold: 0.08, rootMargin: "0px 0px -6% 0px" },
    );

    observer.observe(node);

    return () => {
      cancelled = true;
      observer.disconnect();
      window.clearTimeout(timer);
      cancelSpring?.();
    };
  }, [delay, distance]);

  return (
    <div ref={ref} className={cn("reveal", className)}>
      {children}
    </div>
  );
}
