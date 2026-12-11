"use client";

import type { ReactNode } from "react";
import { LearnerLink } from "@/components/themed-page-builder";
import { memberProfileHref } from "@/lib/community-directory";

/**
 * A post's or comment's author name, linking to their profile in the member
 * directory when the API gives one. The profile page says when it isn't
 * public. Clicks stay on the link, not the post card around it.
 */
export function LearnerAuthorName({
  profileId,
  children,
}: {
  profileId?: string | null;
  children: ReactNode;
}) {
  if (!profileId) return <>{children}</>;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only stops the card's own click and key handlers; the link inside is the control.
    <span
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <LearnerLink href={memberProfileHref(profileId)}>{children}</LearnerLink>
    </span>
  );
}
