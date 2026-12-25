import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { mediaTypeAllowed } from "./media-types.js";
import type { AppDb } from "./types.js";

/**
 * Where an account's picture may come from. It is shown to other people, so
 * its address is never one a client sent: the picture must be a file this
 * person uploaded, or their Google account's.
 */

/** The host Google serves account pictures from. */
export function isGooglePictureUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    /^lh\d+\.googleusercontent\.com$/.test(url.hostname) &&
    !url.port &&
    !url.username &&
    !url.password
  );
}

/** The profile photo this learner uploaded under that media ID, or null. */
export async function uploadedAvatar(
  db: AppDb,
  input: { schoolId: string; schoolAccountId: string; mediaId: string },
): Promise<{ mediaId: string; url: string } | null> {
  const [media] = await db
    .select({ url: schema.media.canonicalUrl, mimeType: schema.media.mimeType })
    .from(schema.media)
    .where(
      and(
        eq(schema.media.schoolId, input.schoolId),
        eq(schema.media.publicId, input.mediaId),
        eq(schema.media.createdBySchoolAccountId, input.schoolAccountId),
        eq(schema.media.status, "active"),
        eq(schema.media.kind, "image"),
        // Profile photos are the only public files a learner can upload.
        eq(schema.media.accessPolicy, "public"),
      ),
    )
    .limit(1);
  if (!media || !mediaTypeAllowed(media.mimeType, "learner_avatar", "public")) return null;
  return { mediaId: input.mediaId, url: media.url };
}

/**
 * The CourseLit user's own picture, for a new school account. The person can
 * set it to any address, so only Google's and their own uploads are copied.
 */
export async function userPicture(
  db: AppDb,
  input: { userId: string; image?: string | null },
): Promise<{ url: string } | null> {
  const { image, userId } = input;
  if (!image) return null;
  if (isGooglePictureUrl(image)) return { url: image };
  const [uploaded] = await db
    .select({ id: schema.media.id })
    .from(schema.media)
    .where(
      and(
        eq(schema.media.createdBy, userId),
        eq(schema.media.canonicalUrl, image),
        eq(schema.media.status, "active"),
        eq(schema.media.kind, "image"),
        eq(schema.media.accessPolicy, "public"),
      ),
    )
    .limit(1);
  return uploaded ? { url: image } : null;
}
