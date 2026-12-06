/**
 * Public pages prefetch a link's route only when the visitor shows intent
 * (hover, focus or touch), not whenever it scrolls into view. Viewport
 * prefetching made every header, footer and catalog link fire an RSC request
 * on each page load, competing with the requests the page itself needs.
 */
export function prefetchableHref(href: string | undefined | null): string | null {
  if (!href) return null;
  // Only routes of this site; protocol-relative and absolute URLs go elsewhere.
  if (!href.startsWith("/") || href.startsWith("//")) return null;
  // API routes and files are not pages.
  if (href.startsWith("/api/") || href.startsWith("/_next/")) return null;
  const path = href.split(/[?#]/, 1)[0] ?? "";
  if (/\.[a-z0-9]+$/i.test(path)) return null;
  return href;
}
