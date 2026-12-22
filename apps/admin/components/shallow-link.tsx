"use client";

import type { AnchorHTMLAttributes, MouseEvent } from "react";

/**
 * A link that changes the URL without a Next.js navigation, for links that
 * only switch what one page shows (`/settings?tab=team`).
 *
 * A `next/link` to the same page with new search params renders the page
 * again under the app's loading boundary, so the whole page, its navigation
 * included, is replaced by the loading screen and mounted afresh. Next.js
 * keeps `useSearchParams` and `usePathname` in step with
 * `window.history.pushState`, so the page re-renders in place instead.
 *
 * Use it only for hrefs that the current page renders itself. Modified clicks
 * (new tab, new window) keep the browser's behavior.
 */
export function ShallowLink({
  href,
  onClick,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      (props.target && props.target !== "_self")
    ) {
      return;
    }
    event.preventDefault();
    const current = `${window.location.pathname}${window.location.search}`;
    if (current !== href) window.history.pushState(null, "", href);
  }

  return <a href={href} onClick={handleClick} {...props} />;
}
