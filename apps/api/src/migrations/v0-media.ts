import { type Clock, createPublicId, uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import { kindForMime } from "../media.js";
import type { AppDb } from "../types.js";

/**
 * A file a v0 school uploaded, as v0 stores it on a course, lesson or the
 * school's settings: `{mediaId, file, thumbnail, originalFileName, mimeType,
 * size, access, caption}`. The file stays in MediaLit; the import records it
 * in the school's media catalog under the same MediaLit ID, so the moved
 * school must use the MediaLit server its v0 school used.
 */
export type V0Media = {
  mediaLitId: string;
  /** Null for a private file: v0 doesn't store its (signed) URL. */
  url: string | null;
  thumbnailUrl: string | null;
  fileName: string;
  mimeType: string;
  byteSize: number;
  caption: string;
  accessPolicy: "public" | "private";
};

function httpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return /^https?:\/\/\S+$/.test(trimmed) ? trimmed : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Null when the value isn't a usable v0 media record. */
export function parseV0Media(value: unknown): V0Media | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const mediaLitId = text(record.mediaId);
  const mimeType = text(record.mimeType).toLowerCase();
  if (!mediaLitId || !mimeType) return null;
  const accessPolicy = record.access === "private" ? "private" : "public";
  const url = httpUrl(record.file);
  // A public file is read from its stored URL; without one it can't be shown.
  if (accessPolicy === "public" && !url) return null;
  const size = Number(record.size);
  return {
    mediaLitId,
    url,
    thumbnailUrl: httpUrl(record.thumbnail),
    fileName: text(record.originalFileName) || mediaLitId,
    mimeType,
    byteSize: Number.isSafeInteger(size) && size >= 0 ? size : 0,
    caption: text(record.caption),
    accessPolicy,
  };
}

/**
 * The catalog entry for a v0 file, created on first use. v0 uploaded under
 * the school's subdomain as the MediaLit group, which the entry records so
 * reads that check the group accept it.
 */
export async function catalogV0Media(
  db: AppDb,
  input: {
    schoolId: string;
    /** The v0 school's subdomain, its MediaLit group. */
    group: string;
    media: V0Media;
    createdBy: string | null;
    clock: Clock;
  },
): Promise<typeof schema.media.$inferSelect> {
  const [existing] = await db
    .select()
    .from(schema.media)
    .where(
      and(
        eq(schema.media.schoolId, input.schoolId),
        eq(schema.media.mediaLitId, input.media.mediaLitId),
      ),
    )
    .limit(1);
  if (existing) return existing;
  const now = input.clock.now();
  const { media } = input;
  const [row] = await db
    .insert(schema.media)
    .values({
      id: uuidv7(input.clock),
      publicId: createPublicId("med", input.clock),
      schoolId: input.schoolId,
      mediaLitId: media.mediaLitId,
      mediaLitGroup: input.group,
      // Private files are always read live from MediaLit, which signs a
      // fresh URL; the stored one is only a stand-in.
      canonicalUrl: media.url ?? `https://medialit.invalid/${encodeURIComponent(media.mediaLitId)}`,
      thumbnailUrl: media.thumbnailUrl,
      fileName: media.fileName,
      mimeType: media.mimeType,
      byteSize: media.byteSize,
      width: null,
      height: null,
      kind: kindForMime(media.mimeType),
      category: "library",
      altText: "",
      caption: media.caption,
      accessPolicy: media.accessPolicy,
      status: "active",
      createdBy: input.createdBy,
      createdBySchoolAccountId: null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return row!;
}
