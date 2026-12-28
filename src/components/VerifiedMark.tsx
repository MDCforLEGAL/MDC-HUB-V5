import type { AuthRole } from "../lib/api";
import { cn } from "../lib/cn";
import { useI18n } from "../i18n";
import { BadgeCheck } from "./Icons";

interface VerifiedMarkProps {
  role?: AuthRole;
  verified?: boolean;
  /** Ko-fi supporter: green check next to the name. */
  supporter?: boolean;
  className?: string;
}

/** Red check for admins, blue for verified members, green for Ko-fi supporters. */
export function VerifiedMark({ role, verified, supporter, className }: VerifiedMarkProps) {
  const { t } = useI18n();

  return (
    <>
      {role === "admin" ? (
        <BadgeCheck
          className={cn("verified-mark shrink-0 text-[#d0263a]", className)}
          aria-label={t("card.adminBadge")}
        />
      ) : role === "moderator" ? (
        <BadgeCheck
          className={cn("verified-mark shrink-0 text-[var(--info)]", className)}
          aria-label={t("card.moderatorBadge")}
        />
      ) : verified ? (
        <BadgeCheck
          className={cn("verified-mark shrink-0 text-[var(--accent)]", className)}
          aria-label={t("card.verifiedCommunity")}
        />
      ) : null}
      {supporter && (
        <BadgeCheck
          className={cn("verified-mark shrink-0 text-[#22c55e]", className)}
          aria-label={t("card.kofiBadge")}
        />
      )}
    </>
  );
}
