"use client";

import { createContext, type ReactNode, useContext } from "react";
import { useTranslations } from "use-intl";
import { LearnerCaption, LearnerLink } from "./themed-page-builder";

interface BadgeLinks {
  url: string | null;
  reportUrl: string | null;
}

const BadgeContext = createContext<BadgeLinks>({ url: null, reportUrl: null });

/**
 * `url`: where the "Powered by CourseLit" badge links, or null when the
 * school's plan lets it hide the badge and it did (docs/wip/plan-limits.md,
 * section 4). `reportUrl`: where "Report this site" links, or null on a
 * self-hosted server, whose operator handles abuse themselves.
 */
export function CourseLitBadgeProvider({
  url,
  reportUrl,
  children,
}: BadgeLinks & { children: ReactNode }) {
  return (
    <BadgeContext.Provider value={{ url, reportUrl }}>{children}</BadgeContext.Provider>
  );
}

export function useCourseLitBadgeUrl(): string | null {
  return useContext(BadgeContext).url;
}

/** The badge itself: a small themed link, `nofollow`, opening in a new tab. */
export function CourseLitBadge({ className }: { className?: string }) {
  const url = useCourseLitBadgeUrl();
  const t = useTranslations("layout");
  if (!url) return null;
  return (
    <div className={`flex justify-center ${className ?? ""}`} data-courselit-badge="">
      <LearnerLink href={url} target="_blank" rel="nofollow noopener noreferrer">
        <LearnerCaption>
          {t.rich("poweredBy", { b: (chunks) => <strong>{chunks}</strong> })}
        </LearnerCaption>
      </LearnerLink>
    </div>
  );
}

/** "Report this site", shown on every plan of CourseLit's cloud; a school
 * can't turn it off (S12). Not shown on a self-hosted server. */
export function ReportSiteLink() {
  const reportUrl = useContext(BadgeContext).reportUrl;
  const t = useTranslations("layout");
  if (!reportUrl) return null;
  return (
    <LearnerLink href={reportUrl} target="_blank" rel="nofollow noopener noreferrer">
      <LearnerCaption>{t("reportSite")}</LearnerCaption>
    </LearnerLink>
  );
}

/** The strip CourseLit owns under every public page. It sits outside the
 * page's layout, so editing the page can't remove it. On CourseLit's cloud it
 * always has "Report this site", and the badge unless the school's plan lets
 * it hide it or the page leaves it out (`badge={false}`, e.g. a certificate).
 * Self-hosted, with neither, it renders nothing. Never printed:
 * see the `[data-courselit-strip]` print rule in globals.css. */
export function CourseLitBadgeStrip({ badge = true }: { badge?: boolean } = {}) {
  const { url, reportUrl } = useContext(BadgeContext);
  if (!(badge && url) && !reportUrl) return null;
  return (
    // Not a page-builder Section: that adds the theme's full section padding,
    // and this is a thin strip. The theme's own colour tokens style it.
    <div
      className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 bg-background py-3 text-foreground print:hidden"
      data-courselit-strip=""
    >
      {badge && url ? <CourseLitBadge /> : null}
      <ReportSiteLink />
    </div>
  );
}
