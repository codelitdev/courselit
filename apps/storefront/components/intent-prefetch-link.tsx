"use client";

import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { type ComponentProps, useRef } from "react";
import { prefetchableHref } from "@/lib/link-prefetch";

type Props = Omit<ComponentProps<typeof NextLink>, "href" | "prefetch"> & {
  href: string;
};

/**
 * A `next/link` that prefetches its route on hover, focus or touch instead of
 * when it enters the viewport (see `prefetchableHref`).
 */
export function IntentPrefetchLink({
  href,
  onMouseEnter,
  onFocus,
  onTouchStart,
  ...props
}: Props) {
  const router = useRouter();
  const prefetched = useRef(false);
  const prefetch = () => {
    if (prefetched.current) return;
    const target = prefetchableHref(href);
    if (!target) return;
    prefetched.current = true;
    router.prefetch(target);
  };
  return (
    <NextLink
      {...props}
      href={href}
      prefetch={false}
      onMouseEnter={(event) => {
        prefetch();
        onMouseEnter?.(event);
      }}
      onFocus={(event) => {
        prefetch();
        onFocus?.(event);
      }}
      onTouchStart={(event) => {
        prefetch();
        onTouchStart?.(event);
      }}
    />
  );
}
