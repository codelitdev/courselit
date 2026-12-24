import { type Clock, createPublicId, uuidv7 } from "@codelitdev/platform";
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import { kindForMime, type MediaLitClient } from "../media.js";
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
  /** Null for a private file, whose URL is signed each time it's read. */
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

/** Stands in for a URL the import can't vouch for; it never resolves. */
function placeholderUrl(mediaLitId: string): string {
  return `https://medialit.invalid/${encodeURIComponent(mediaLitId)}`;
}

/** Null when the value isn't a usable v0 media record. */
export function parseV0Media(value: unknown): V0Media | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const mediaLitId = text(record.mediaId);
  const mimeType = text(record.mimeType).toLowerCase();
  if (!mediaLitId || !mimeType) return null;
  const accessPolicy = record.access === "private" ? "private" : "public";
  const url = accessPolicy === "public" ? httpUrl(record.file) : null;
  // A public file is read from its stored URL; without one it can't be shown.
  if (accessPolicy === "public" && !url) return null;
  const size = Number(record.size);
  return {
    mediaLitId,
    url,
    thumbnailUrl: accessPolicy === "public" ? httpUrl(record.thumbnail) : null,
    fileName: text(record.originalFileName) || mediaLitId,
    mimeType,
    byteSize: Number.isSafeInteger(size) && size >= 0 ? size : 0,
    caption: text(record.caption),
    accessPolicy,
  };
}

/**
 * A v0 image shown as is (a logo or a cover): public only, since those
 * surfaces use the stored URL and a private file has none.
 */
export function parseV0Image(value: unknown): V0Media | null {
  const media = parseV0Media(value);
  return media?.accessPolicy === "public" && media.mimeType.startsWith("image/") ? media : null;
}

const IMAGE_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
};

/**
 * An image v0's editor placed in lesson text by its URL alone. MediaLit
 * serves an uploaded file at `…/<MediaLit ID>/main.<extension>`, so the ID
 * comes from the URL. Null for any other URL.
 */
export function parseV0ImageUrl(value: unknown, label = ""): V0Media | null {
  const url = httpUrl(value);
  if (!url?.startsWith("https://")) return null;
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const match = /\/([A-Za-z0-9_-]{20,64})\/main\.([A-Za-z0-9]{2,5})$/.exec(path);
  const mimeType = match ? IMAGE_TYPES[match[2]!.toLowerCase()] : undefined;
  if (!match || !mimeType) return null;
  const extension = match[2]!.toLowerCase();
  return {
    mediaLitId: match[1]!,
    url,
    thumbnailUrl: null,
    fileName: `${label.trim().slice(0, 100) || "image"}.${extension}`,
    mimeType,
    byteSize: 0,
    caption: "",
    accessPolicy: "public",
  };
}

/**
 * A v0 SCORM lesson's package. v0 keeps only its MediaLit ID, in the
 * lesson's content; the rest comes from MediaLit when the import checks it.
 * It's read live like a private file, so no URL is needed.
 */
export function v0ScormPackage(mediaLitId: string, title: string): V0Media {
  return {
    mediaLitId,
    url: null,
    thumbnailUrl: null,
    fileName: `${title.trim() || mediaLitId}.zip`,
    mimeType: "application/zip",
    byteSize: 0,
    caption: "",
    accessPolicy: "private",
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
      canonicalUrl: media.url ?? placeholderUrl(media.mediaLitId),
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

export type V0MediaCheck = {
  counts: { checked: number; found: number; missing: number };
  /** Set when the check couldn't run, so the files' presence is unknown. */
  failure: "medialit_unreachable" | "medialit_key_rejected" | "medialit_rate_limited" | null;
};

type MediaLitLookup = Pick<MediaLitClient, "getAsset">;

/**
 * MediaLit limits each API key's requests (120 a minute by default), so a
 * school with more files than that is always told to slow down part way.
 * The check waits as long as MediaLit asks and carries on; it gives up only
 * when MediaLit keeps refusing for this long in a row.
 */
const RATE_LIMIT_PATIENCE_MS = 10 * 60_000;
/** Without a usable Retry-After, how long to wait (and the most to wait at once). */
const RATE_LIMIT_WAIT_MS = { fallback: 10_000, max: 120_000 };
/** Retries of a lookup that failed briefly (5xx, a dropped connection), with these waits. */
const BRIEF_FAILURE_WAITS_MS = [1_000, 3_000, 10_000];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryAfterMs(error: unknown): number {
  const seconds = (error as { retryAfterSeconds?: unknown } | null)?.retryAfterSeconds;
  const ms = typeof seconds === "number" && Number.isFinite(seconds) ? seconds * 1000 : RATE_LIMIT_WAIT_MS.fallback;
  return Math.min(Math.max(ms, 1_000), RATE_LIMIT_WAIT_MS.max);
}

class RateLimited extends Error {}

function httpStatus(error: unknown): number | null {
  const match = /^medialit_request_failed_(\d{3})$/.exec(
    error instanceof Error ? error.message : "",
  );
  return match ? Number(match[1]) : null;
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** What the installation's other schools have of these files and this group. */
async function otherSchoolsFiles(
  db: AppDb,
  input: { schoolId: string; mediaLitIds: readonly string[]; group: string },
): Promise<{ mediaLitIds: Set<string>; holdGroup: boolean }> {
  const elsewhere = and(ne(schema.media.schoolId, input.schoolId), ne(schema.schools.status, "deleted"));
  const mediaLitIds = new Set<string>();
  for (let start = 0; start < input.mediaLitIds.length; start += 1000) {
    const rows = await db
      .select({ mediaLitId: schema.media.mediaLitId })
      .from(schema.media)
      .innerJoin(schema.schools, eq(schema.schools.id, schema.media.schoolId))
      .where(and(elsewhere, inArray(schema.media.mediaLitId, input.mediaLitIds.slice(start, start + 1000))));
    for (const row of rows) mediaLitIds.add(row.mediaLitId);
  }
  const [moved] = await db
    .select({ id: schema.media.id })
    .from(schema.media)
    .innerJoin(schema.schools, eq(schema.schools.id, schema.media.schoolId))
    .where(and(elsewhere, eq(schema.media.mediaLitGroup, input.group)))
    .limit(1);
  // A school's own uploads are in the group named by its ID.
  const schools = await db.select({ id: schema.schools.id }).from(schema.schools).where(ne(schema.schools.id, input.schoolId));
  return { mediaLitIds, holdGroup: Boolean(moved) || schools.some(({ id }) => id === input.group) };
}

/**
 * Asks the installation's MediaLit server for each file the moved school's
 * catalog records. They are only found there when the installation uses the
 * MediaLit server and API key the v0 school used. A file that is found
 * under another group than the one recorded gets the group MediaLit reports,
 * so reads that check the group accept it.
 *
 * An installation with several schools (`v0Group`) shares one MediaLit app
 * between them, so there a file must be in the v0 school's group, or in none,
 * and not be another school's. One that isn't counts as missing.
 */
export async function checkV0MediaOnServer(
  db: AppDb,
  input: {
    schoolId: string;
    mediaLit: MediaLitLookup;
    clock: Clock;
    /**
     * The v0 school's MediaLit group, when the installation holds other
     * schools too. Null on a one-school installation: every file its MediaLit
     * app has is the school's.
     */
    v0Group: string | null;
    concurrency?: number;
    /** Waits between retries; tests pass one that doesn't. */
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<V0MediaCheck> {
  const wait = input.sleep ?? sleep;
  const rows = await db
    .select({
      id: schema.media.id,
      mediaLitId: schema.media.mediaLitId,
      mediaLitGroup: schema.media.mediaLitGroup,
      accessPolicy: schema.media.accessPolicy,
      canonicalUrl: schema.media.canonicalUrl,
      thumbnailUrl: schema.media.thumbnailUrl,
    })
    .from(schema.media)
    .where(and(eq(schema.media.schoolId, input.schoolId), isNotNull(schema.media.mediaLitGroup)));
  const check: V0MediaCheck = {
    counts: { checked: rows.length, found: 0, missing: 0 },
    failure: null,
  };
  const updates: Array<{ id: string; set: Partial<typeof schema.media.$inferInsert> }> = [];
  const others =
    input.v0Group === null
      ? null
      : await otherSchoolsFiles(db, { schoolId: input.schoolId, mediaLitIds: rows.map((row) => row.mediaLitId), group: input.v0Group });
  const isOwn = (mediaLitId: string, group: string | null) =>
    !others ||
    (!others.mediaLitIds.has(mediaLitId) &&
      (group === null || (group === input.v0Group && !others.holdGroup)));
  /** Where MediaLit serves this school's files from, by the ones it found. */
  const servedFrom = new Set<string>();
  /** Files MediaLit has but doesn't fully describe, so it gives no URL. */
  const undescribed: string[] = [];
  // Nothing reads a URL that only the bundle vouches for.
  const unconfirmed = (mediaLitId: string) => ({ canonicalUrl: placeholderUrl(mediaLitId), thumbnailUrl: null });
  let next = 0;
  // When MediaLit asks to slow down, every worker waits until then.
  let pausedUntil = 0;
  const lookup = async (mediaLitId: string) => {
    let briefFailures = 0;
    let waitedForLimit = 0;
    for (;;) {
      const pause = pausedUntil - Date.now();
      if (pause > 0) await wait(pause);
      try {
        return await input.mediaLit.getAsset({ schoolId: input.schoolId, mediaLitId });
      } catch (error) {
        const status = httpStatus(error);
        if (status === 429) {
          const ms = retryAfterMs(error);
          waitedForLimit += ms;
          if (waitedForLimit > RATE_LIMIT_PATIENCE_MS) throw new RateLimited();
          pausedUntil = Math.max(pausedUntil, Date.now() + ms);
          continue;
        }
        const brief =
          status === null
            ? !(error instanceof Error && error.message.startsWith("medialit_invalid_"))
            : status >= 500;
        if (brief && briefFailures < BRIEF_FAILURE_WAITS_MS.length) {
          await wait(BRIEF_FAILURE_WAITS_MS[briefFailures++]!);
          continue;
        }
        throw error;
      }
    }
  };
  const worker = async () => {
    while (!check.failure && next < rows.length) {
      const row = rows[next++]!;
      try {
        const asset = await lookup(row.mediaLitId);
        if (!isOwn(row.mediaLitId, asset.group)) {
          check.counts.missing += 1;
          // No group, so nothing reads or deletes the other school's file
          // through this entry (`isAssetOfMedia`).
          updates.push({ id: row.id, set: { ...unconfirmed(row.mediaLitId), mediaLitGroup: null } });
          continue;
        }
        check.counts.found += 1;
        const origin = originOf(asset.canonicalUrl);
        if (origin) servedFrom.add(origin);
        updates.push({
          id: row.id,
          set: {
            // A file without a group in MediaLit keeps the one recorded for it.
            ...(asset.group === null ? {} : { mediaLitGroup: asset.group }),
            byteSize: asset.byteSize,
            thumbnailUrl: asset.thumbnailUrl,
            // A public file is fetched by its stored URL, also by the server
            // (downloads), so it's the one MediaLit gives, not the bundle's.
            ...(row.accessPolicy === "public"
              ? { canonicalUrl: asset.canonicalUrl }
              : {}),
          },
        });
      } catch (error) {
        if (error instanceof RateLimited) {
          check.failure = "medialit_rate_limited";
          continue;
        }
        const status = httpStatus(error);
        if (status === 404) {
          check.counts.missing += 1;
          updates.push({ id: row.id, set: unconfirmed(row.mediaLitId) });
        } else if (status === 401 || status === 403) check.failure = "medialit_key_rejected";
        // The file is there, but MediaLit's answer lacks a field this reads.
        else if (error instanceof Error && error.message.startsWith("medialit_invalid_")) {
          check.counts.found += 1;
          undescribed.push(row.id);
        } else check.failure = "medialit_unreachable";
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(input.concurrency ?? 8, rows.length) }, worker),
  );
  if (check.failure) return check;
  // Such a file keeps the bundle's URL only when it's served from where
  // MediaLit serves the school's other files.
  for (const row of rows) {
    if (!undescribed.includes(row.id)) continue;
    const served = (url: string | null) => !!url && servedFrom.has(originOf(url) ?? "");
    if (served(row.canonicalUrl)) {
      updates.push({ id: row.id, set: served(row.thumbnailUrl) ? {} : { thumbnailUrl: null } });
    } else {
      updates.push({ id: row.id, set: unconfirmed(row.mediaLitId) });
    }
  }
  for (const { id, set } of updates) {
    await db
      .update(schema.media)
      .set({ ...set, updatedAt: input.clock.now() })
      .where(eq(schema.media.id, id));
  }
  return check;
}
