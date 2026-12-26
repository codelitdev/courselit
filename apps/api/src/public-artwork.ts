import { createPlatformError, type PlatformError } from "@codelitdev/platform";
import { and, eq, or, inArray } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { linkWithoutSignature, mediaLinkIn } from "./media-links.js";
import type { AppDb } from "./types.js";

/** A file named by its media id, by its link, or both. */
export type ArtworkChoice = { mediaId?: string | null; url?: string | null };

/** The choices that aren't already on the record being saved. */
export function newlyChosen(
  chosen: readonly (ArtworkChoice | null | undefined)[],
  current: readonly (ArtworkChoice | null | undefined)[],
): ArtworkChoice[] {
  const ids = new Set(current.flatMap((item) => item?.mediaId || []));
  const urls = new Set(
    current.flatMap((item) => (item?.url ? linkWithoutSignature(item.url) : [])),
  );
  return chosen.filter((item): item is ArtworkChoice => {
    if (!item) return false;
    if (item.mediaId) return !ids.has(item.mediaId);
    return Boolean(item.url) && !urls.has(linkWithoutSignature(item.url!));
  });
}

/**
 * Refuses a private file newly chosen for a place everyone sees (a cover, a
 * blog image, certificate artwork): its link expires, so the picture would
 * break. A private file that is already there can stay, so older records
 * still save.
 */
export async function privateArtworkRefusal(
  db: AppDb,
  schoolId: string,
  chosen: readonly (ArtworkChoice | null | undefined)[],
  current: readonly (ArtworkChoice | null | undefined)[],
): Promise<PlatformError | null> {
  const added = newlyChosen(chosen, current);
  const mediaIds = added.flatMap((item) => item.mediaId || []);
  const urls = added.flatMap((item) => item.url || []);
  if (mediaIds.length === 0 && urls.length === 0) return null;
  const [found] = await db
    .select({ id: schema.media.id })
    .from(schema.media)
    .where(
      and(
        eq(schema.media.schoolId, schoolId),
        eq(schema.media.accessPolicy, "private"),
        or(
          ...(mediaIds.length ? [inArray(schema.media.publicId, mediaIds)] : []),
          ...(urls.length ? [mediaLinkIn(urls)] : []),
        ),
      ),
    )
    .limit(1);
  return found
    ? createPlatformError("validation_failed", {
        safeDetails: { reason: "private_media_not_allowed" },
      })
    : null;
}
