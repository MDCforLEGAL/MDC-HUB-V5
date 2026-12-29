import { cn } from "../lib/cn";

interface LogoProps {
  className?: string;
}

export function Logo({ className }: LogoProps) {
  return (
    <a href="#top" className={cn("brand", className)} aria-label="ReuXs HUB" translate="no">
      <span className="brand-mark" aria-hidden="true">
        X
      </span>
      <span className="brand-copy">
        <span className="brand-name">
          ReuXs <b>HUB</b>
        </span>
      </span>
    </a>
  );
}
