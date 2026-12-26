import { AsyncLocalStorage } from "node:async_hooks";
import type { MediaRef } from "@courselit/api-contract";
import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { isAssetOfMedia, type MediaLitClient } from "./media.js";
import type { AppDb } from "./types.js";

// A private file is served by a signed link that expires about an hour after
// it is made, and the media row keeps the link made at upload. Whatever hands
// a file's link out passes its rows through `withFreshLinks` first.

/** The media service for the request being handled. */
const requestClient = new AsyncLocalStorage<MediaLitClient>();

/** Runs a request with the media service that `withFreshLinks` asks. */
export function withMediaLinkClient<T>(client: MediaLitClient, run: () => T): T {
  return requestClient.run(client, run);
}

/** A saved link is good enough while it works for at least this long. */
const MIN_REMAINING_MS = 10 * 60 * 1000;
/** Answer with the saved links rather than wait longer than this in all. */
const RENEWAL_DEADLINE_MS = 3_000;
const RENEWALS_AT_ONCE = 8;
const MAX_REMEMBERED = 5_000;

/** Whether a link carries a signature, so it stops working at some point. */
export function isSignedLink(url: string): boolean {
  return /[?&](Signature|X-Amz-Signature)=/i.test(url);
}

/** When a signed link stops working, or null when it doesn't say. */
export function signedLinkExpiry(url: string): Date | null {
  let query: URLSearchParams;
  try {
    query = new URL(url).searchParams;
  } catch {
    return null;
  }
  const expires = Number(query.get("Expires"));
  if (expires > 0) return new Date(expires * 1000);
  const signedAt = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(
    query.get("X-Amz-Date") ?? "",
  );
  const seconds = Number(query.get("X-Amz-Expires"));
  if (!signedAt || !(seconds > 0)) return null;
  const [, year, month, day, hour, minute, second] = signedAt.map(Number);
  return new Date(
    Date.UTC(year!, month! - 1, day!, hour!, minute!, second!) + seconds * 1000,
  );
}

/** Whether a link still works for a while. */
export function linkStaysValid(url: string, now: number): boolean {
  const expiry = signedLinkExpiry(url);
  return expiry !== null && expiry.getTime() - now >= MIN_REMAINING_MS;
}

type LinkedMedia = Pick<
  typeof schema.media.$inferSelect,
  "schoolId" | "mediaLitId" | "mediaLitGroup" | "accessPolicy" | "canonicalUrl"
>;

/** Links renewed lately, by the file's id at the media service. */
const remembered = new Map<string, string>();

async function renewedLink(
  client: MediaLitClient,
  media: LinkedMedia,
): Promise<string | null> {
  const asset = await client.getAsset({
    schoolId: media.schoolId,
    mediaLitId: media.mediaLitId,
  });
  return isAssetOfMedia(asset, media, media.schoolId) ? asset.canonicalUrl : null;
}

/**
 * The rows with links that work now: a private file's expired (or nearly
 * expired) link is replaced with a new one. Public files are left alone. When
 * the media service doesn't answer in time, a row keeps its saved link.
 */
export async function withFreshLinks<T extends LinkedMedia>(
  rows: readonly T[],
  client: MediaLitClient | undefined = requestClient.getStore(),
): Promise<T[]> {
  const now = Date.now();
  const fresh = new Map<string, string>();
  const stale: T[] = [];
  for (const row of rows) {
    if (row.accessPolicy !== "private" && !isSignedLink(row.canonicalUrl)) continue;
    if (linkStaysValid(row.canonicalUrl, now)) continue;
    const known = remembered.get(row.mediaLitId);
    if (known && linkStaysValid(known, now)) fresh.set(row.mediaLitId, known);
    else if (!stale.some((other) => other.mediaLitId === row.mediaLitId)) stale.push(row);
  }
  if (client && stale.length > 0) {
    let late = false;
    let next = 0;
    const renewAll = async () => {
      while (!late && next < stale.length) {
        const row = stale[next++]!;
        const url = await renewedLink(client, row).catch(() => null);
        if (!url) continue;
        fresh.set(row.mediaLitId, url);
        if (!linkStaysValid(url, now)) continue;
        if (remembered.size >= MAX_REMEMBERED) {
          remembered.delete(remembered.keys().next().value!);
        }
        remembered.set(row.mediaLitId, url);
      }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(Array.from({ length: RENEWALS_AT_ONCE }, renewAll)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, RENEWAL_DEADLINE_MS);
      }),
    ]);
    clearTimeout(timer);
    late = true;
  }
  return rows.map((row) => {
    const url = fresh.get(row.mediaLitId);
    return url ? { ...row, canonicalUrl: url } : row;
  });
}

/** `withFreshLinks` for one row. */
export async function withFreshLink<T extends LinkedMedia>(row: T): Promise<T> {
  return (await withFreshLinks([row]))[0]!;
}

/**
 * Saved media references (a blog post keeps a copy of its image, link and
 * all) with working links, for those that name a private library file.
 */
export async function withFreshRefs(
  db: AppDb,
  schoolId: string,
  refs: readonly (MediaRef | null)[],
): Promise<(MediaRef | null)[]> {
  const signed = refs.flatMap((ref) =>
    ref?.mediaId && isSignedLink(ref.url) ? [ref.mediaId] : [],
  );
  if (signed.length === 0) return [...refs];
  const rows = await db
    .select()
    .from(schema.media)
    .where(
      and(
        eq(schema.media.schoolId, schoolId),
        eq(schema.media.status, "active"),
        inArray(schema.media.publicId, [...new Set(signed)]),
      ),
    );
  const urls = new Map(
    (await withFreshLinks(rows)).map((row) => [row.publicId, row.canonicalUrl]),
  );
  return refs.map((ref) => {
    const url = ref?.mediaId && isSignedLink(ref.url) ? urls.get(ref.mediaId) : null;
    return ref && url ? { ...ref, url } : ref;
  });
}

/** A signed link without its signature, which is the same each time the link
 * is made again; any other link as it is. */
export function linkWithoutSignature(url: string): string {
  return isSignedLink(url) ? url.split("?", 1)[0]! : url;
}

/** Matches media rows by link, however many times a link was made again. */
export function mediaLinkIn(urls: readonly string[]): SQL {
  const exact = inArray(schema.media.canonicalUrl, [...urls]);
  const signed = urls.filter(isSignedLink).map(linkWithoutSignature);
  if (signed.length === 0) return exact;
  return or(
    exact,
    inArray(sql<string>`split_part(${schema.media.canonicalUrl}, '?', 1)`, signed),
  )!;
}
