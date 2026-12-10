"use client";

import { useCallback, useSyncExternalStore } from "react";

/** Tailwind's `lg` breakpoint, where the dashboard's side column appears. */
export const LARGE_SCREEN_QUERY = "(min-width: 64rem)";

/**
 * Whether a media query matches, kept up to date as the window changes.
 * Null on the server and during hydration, so callers can render neither
 * variant until the screen size is known.
 */
export function useMediaQuery(query: string): boolean | null {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore<boolean | null>(
    subscribe,
    () => window.matchMedia(query).matches,
    () => null,
  );
}
