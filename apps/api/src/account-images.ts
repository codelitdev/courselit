import { APIError } from "better-auth/api";
import { and, eq, inArray, or, type SQL } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { mediaTypeAllowed } from "./media-types.js";
import type { AppDb } from "./types.js";

/**
 * Where an account's picture may come from. It is shown to other people, so
 * its address is never one a client made up: the picture must be a file in
 * the media library, or the person's Google account picture.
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

type StoredPicture = { mediaId: string; url: string };

async function libraryPicture(
  db: AppDb,
  mediaId: string,
  ...scope: SQL[]
): Promise<StoredPicture | null> {
  const [media] = await db
    .select({ url: schema.media.canonicalUrl, mimeType: schema.media.mimeType })
    .from(schema.media)
    .where(
      and(
        eq(schema.media.publicId, mediaId),
        eq(schema.media.status, "active"),
        eq(schema.media.kind, "image"),
        eq(schema.media.accessPolicy, "public"),
        ...scope,
      ),
    )
    .limit(1);
  if (!media || !mediaTypeAllowed(media.mimeType, "learner_avatar", "public")) return null;
  return { mediaId, url: media.url };
}

/**
 * The profile photo this learner uploaded under that media ID, or null.
 * Profile photos are the only public files a learner can upload.
 */
export async function uploadedAvatar(
  db: AppDb,
  input: { schoolId: string; schoolAccountId: string; mediaId: string },
): Promise<StoredPicture | null> {
  return libraryPicture(
    db,
    input.mediaId,
    eq(schema.media.schoolId, input.schoolId),
    eq(schema.media.createdBySchoolAccountId, input.schoolAccountId),
  );
}

/** The photo staff chose for a contact, from their school's library, or null. */
export async function schoolAvatar(
  db: AppDb,
  input: { schoolId: string; mediaId: string },
): Promise<StoredPicture | null> {
  return libraryPicture(db, input.mediaId, eq(schema.media.schoolId, input.schoolId));
}

/**
 * The CourseLit user's own picture, when it is one they may have: Google's, a
 * file they uploaded, or one in the library of a school they work at.
 */
export async function userPicture(
  db: AppDb,
  input: { userId: string; image?: string | null },
): Promise<{ url: string } | null> {
  const { image, userId } = input;
  if (!image) return null;
  if (isGooglePictureUrl(image)) return { url: image };
  const staffSchools = db
    .select({ id: schema.memberships.schoolId })
    .from(schema.memberships)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.memberships.schoolAccountId),
    )
    .where(
      and(
        eq(schema.schoolAccounts.userId, userId),
        eq(schema.schoolAccounts.status, "active"),
      ),
    );
  const [media] = await db
    .select({ id: schema.media.id })
    .from(schema.media)
    .where(
      and(
        or(
          eq(schema.media.createdBy, userId),
          inArray(schema.media.schoolId, staffSchools),
        ),
        eq(schema.media.canonicalUrl, image),
        eq(schema.media.status, "active"),
        eq(schema.media.kind, "image"),
        eq(schema.media.accessPolicy, "public"),
      ),
    )
    .limit(1);
  return media ? { url: image } : null;
}

/**
 * Refuses a picture a signed-in user sets on their own CourseLit account
 * unless it is one they may have. The one they already have can be sent back
 * unchanged, as the account page does when only the name is edited.
 */
export async function assertUserPictureAllowed(
  db: AppDb,
  user: { id: string; image?: string | null },
  image: unknown,
): Promise<void> {
  if (image === undefined || image === null || image === user.image) return;
  if (typeof image === "string" && (await userPicture(db, { userId: user.id, image }))) {
    return;
  }
  throw new APIError("BAD_REQUEST", {
    code: "PICTURE_NOT_ALLOWED",
    message: "Choose a profile photo from the media library.",
  });
}
