import { useEffect, useState, type CSSProperties } from "react";
import { useI18n } from "../i18n";
import { cn } from "../lib/cn";

export const REBRAND_STORAGE_KEY = "reuxs.rebrand.v1";

const OLD_WORD = "MDC HUB";
const NEW_WORD = "ReuXs HUB";
const SPARK_COUNT = 14;

interface RebrandIntroProps {
  onDone: () => void;
}

function prefersFastMode(): boolean {
  if (typeof window === "undefined") return false;
  const reduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const lowGraphics = document.documentElement.dataset.graphics === "low";
  return reduced || lowGraphics;
}

/**
 * One-time rename announcement: "MDC HUB" heats up and explodes, then the new
 * "ReuXs HUB" wordmark slides in from the right with the X as its accent.
 */
export function RebrandIntro({ onDone }: RebrandIntroProps) {
  const { t } = useI18n();
  const [fast] = useState(prefersFastMode);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    const hold = fast ? 1500 : 4700;
    const exit = fast ? 120 : 380;

    const leaveTimer = window.setTimeout(() => setLeaving(true), hold);
    const doneTimer = window.setTimeout(onDone, hold + exit);

    return () => {
      window.clearTimeout(leaveTimer);
      window.clearTimeout(doneTimer);
    };
  }, [fast, onDone]);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={`${OLD_WORD} → ${NEW_WORD}`}
      className={cn("rebrand", leaving && "is-leaving", fast && "is-fast")}
    >
      <div className="rebrand-stage" aria-hidden="true">
        {!fast && (
          <div className="rebrand-old">
            <span className="rebrand-old__word">{OLD_WORD}</span>
            <span className="rebrand-flash" />
            <span className="rebrand-ring" />
            {Array.from({ length: SPARK_COUNT }, (_, index) => (
              <span
                key={index}
                className="rebrand-spark"
                style={{ "--spark": index } as CSSProperties}
              />
            ))}
          </div>
        )}
        <div className="rebrand-new">
          {NEW_WORD.split("").map((char, index) =>
            char === " " ? (
              <span key={index} className="rebrand-space" />
            ) : (
              <span
                key={index}
                className={cn("rebrand-char", char === "X" && "is-x")}
                style={{ "--char": index } as CSSProperties}
              >
                {char}
              </span>
            ),
          )}
        </div>
      </div>
      <p className="rebrand-tagline">{t("intro.tagline")}</p>
    </div>
  );
}
