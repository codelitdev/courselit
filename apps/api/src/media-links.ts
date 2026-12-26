import { AsyncLocalStorage } from "node:async_hooks";
import type { Clock } from "@codelitdev/platform";
import type { MediaRef } from "@courselit/api-contract";
import { and, eq, inArray, isNotNull, or, type SQL, sql } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { isAssetOfMedia, type MediaLitClient } from "./media.js";
import type { AppDb } from "./types.js";

/**
 * Private files are opened with signed links that expire, usually within an
 * hour. The media table keeps the link a file got when it was uploaded, and
 * saved posts hold that same link for the images in their text. So a response
 * gets fresh links on its way out (`withFreshMediaLinks`), and text on its way
 * in gets the stored ones back (`withStoredMediaLinks`), which keeps a changing
 * signature from looking like an edit.
 */

const MINUTE = 60_000;
/** A link with less time left than this is renewed. */
const MIN_TIME_LEFT_MS = 20 * MINUTE;
const RENEWALS_AT_ONCE = 8;
/** How long a response waits for fresh links; late ones are ready for the next. */
const MAX_WAIT_MS = 3_000;
const MAX_REMEMBERED = 10_000;
/** After a failed renewal, such as a rate limit, how long the file is left alone. */
const RETRY_AFTER_MS = MINUTE;

/** The routes whose responses hold saved media links. */
const ROUTES =
  /^\/v1\/(learner\/)?(media|community|communities|spaces|feed|saved-posts)([/?-]|$)/;
const LINK = /https?:\/\/[^\s"'\\<>]+/g;

export function returnsSavedMediaLinks(path: string): boolean {
  return ROUTES.test(path);
}

const withoutQuery = (link: string) => link.split("?", 1)[0]!;
const isSigned = (link: string) => /[?&](X-Amz-)?Signature=/i.test(link);
const signedLinksIn = (text: string) => (text.match(LINK) ?? []).filter(isSigned);

/** When a signed link stops working and how long it was made for, if it says. */
function lifetime(link: string): { expiresAt: number; lasts: number | null } | null {
  let query: URLSearchParams;
  try {
    query = new URL(link).searchParams;
  } catch {
    return null;
  }
  const expires = Number(query.get("Expires"));
  if (expires > 0) return { expiresAt: expires * 1000, lasts: null };
  const made = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(
    query.get("X-Amz-Date") ?? "",
  );
  const seconds = Number(query.get("X-Amz-Expires"));
  if (!made || !(seconds > 0)) return null;
  const [year, month, day, hour, minute, second] = made.slice(1).map(Number);
  const madeAt = Date.UTC(year!, month! - 1, day!, hour!, minute!, second!);
  return { expiresAt: madeAt + seconds * 1000, lasts: seconds * 1000 };
}

/** Whether a signed link has expired or soon will. Links made for a short time
 * are used for two thirds of it. */
export function linkNeedsRenewal(link: string, now: Date): boolean {
  if (!isSigned(link)) return false;
  const life = lifetime(link);
  if (!life) return true;
  const enough = Math.min(
    MIN_TIME_LEFT_MS,
    (life.lasts ?? Number.POSITIVE_INFINITY) / 3,
  );
  return life.expiresAt - now.getTime() < enough;
}

type MediaRow = Pick<
  typeof schema.media.$inferSelect,
  "publicId" | "schoolId" | "mediaLitId" | "mediaLitGroup" | "canonicalUrl"
>;
type Remembered = {
  links: Map<string, string>;
  failedAt: Map<string, number>;
  pending: Map<string, Promise<void>>;
  running: number;
  queue: (() => void)[];
};
const rememberedByClient = new WeakMap<MediaLitClient, Remembered>();

function remembered(client: MediaLitClient): Remembered {
  let state = rememberedByClient.get(client);
  if (!state) {
    state = {
      links: new Map(),
      failedAt: new Map(),
      pending: new Map(),
      running: 0,
      queue: [],
    };
    rememberedByClient.set(client, state);
  }
  return state;
}

/** Runs a job once fewer than `RENEWALS_AT_ONCE` are running, over all requests. */
async function inTurn(state: Remembered, job: () => Promise<void>) {
  if (state.running >= RENEWALS_AT_ONCE) {
    await new Promise<void>((resolve) => state.queue.push(resolve));
  } else {
    state.running += 1;
  }
  try {
    await job();
  } finally {
    const next = state.queue.shift();
    if (next) next();
    else state.running -= 1;
  }
}

function remember<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value!);
}

/** Fresh links by file, keyed by the link without its signature. A file whose
 * link can't be renewed in time is left out and keeps the link it has. */
async function freshLinks(
  client: MediaLitClient,
  rows: readonly MediaRow[],
  clock: Clock,
): Promise<Map<string, string>> {
  const state = remembered(client);
  const now = clock.now();
  const usable = (row: MediaRow) => {
    const link = state.links.get(row.mediaLitId);
    return link && !linkNeedsRenewal(link, now) ? link : null;
  };
  const renew = async (row: MediaRow) => {
    try {
      const asset = await client.getAsset({
        schoolId: row.schoolId,
        mediaLitId: row.mediaLitId,
      });
      if (!isAssetOfMedia(asset, row, row.schoolId))
        throw new Error("media_group_mismatch");
      remember(state.links, row.mediaLitId, asset.canonicalUrl);
      state.failedAt.delete(row.mediaLitId);
    } catch {
      remember(state.failedAt, row.mediaLitId, clock.now().getTime());
    }
  };
  const waiting: Promise<void>[] = [];
  for (const row of rows) {
    if (usable(row)) continue;
    const { mediaLitId } = row;
    let job = state.pending.get(mediaLitId);
    if (!job) {
      const failedAt = state.failedAt.get(mediaLitId);
      if (failedAt !== undefined && now.getTime() - failedAt < RETRY_AFTER_MS) continue;
      job = inTurn(state, () => renew(row)).finally(() =>
        state.pending.delete(mediaLitId),
      );
      state.pending.set(mediaLitId, job);
    }
    waiting.push(job);
  }
  if (waiting.length > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(waiting),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, MAX_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
  }
  const fresh = new Map<string, string>();
  for (const row of rows) {
    const link = usable(row);
    if (link) fresh.set(withoutQuery(row.canonicalUrl), link);
  }
  return fresh;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  Boolean(value) &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  !(value instanceof Date) &&
  !ArrayBuffer.isView(value);

/** The link of a media item the API built: `{ id: "med_…", url | canonicalUrl }`. */
function mediaItem(
  value: unknown,
): { id: string; field: "url" | "canonicalUrl"; link: string } | null {
  if (!isObject(value) || typeof value.id !== "string" || !value.id.startsWith("med_"))
    return null;
  for (const field of ["canonicalUrl", "url"] as const) {
    const link = value[field];
    if (typeof link === "string" && isSigned(link))
      return { id: value.id, field, link };
  }
  return null;
}

const attachedItems = (value: Json) =>
  (Array.isArray(value.media) ? value.media : []).flatMap(
    (item) => mediaItem(item) ?? [],
  );

/**
 * A copy of a response whose saved private links work again. Only links the API
 * vouches for are renewed: media items, and images in the text of a post or
 * comment that has that file attached. A link someone only pasted stays as it
 * is, so an expired link to a file can't be brought back by posting it. The
 * school's team, who may open any of its files, also gets links renewed in text
 * that has no attachments yet, such as drafts: pass their `staffSchoolId`.
 */
export async function withFreshMediaLinks<T>(
  deps: { db: AppDb; mediaLit: MediaLitClient; clock: Clock },
  value: T,
  staffSchoolId?: string,
): Promise<T> {
  const now = deps.clock.now();
  const ids = new Set<string>();
  const teamLinks = new Set<string>();
  const collect = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(collect);
    if (!isObject(node)) return;
    const item = mediaItem(node);
    if (item && linkNeedsRenewal(item.link, now)) ids.add(item.id);
    if (typeof node.content === "string") {
      const stale = signedLinksIn(node.content)
        .filter((link) => linkNeedsRenewal(link, now))
        .map(withoutQuery);
      for (const attached of attachedItems(node)) {
        if (stale.includes(withoutQuery(attached.link))) ids.add(attached.id);
      }
      if (staffSchoolId) for (const link of stale) teamLinks.add(link);
    }
    Object.values(node).forEach(collect);
  };
  collect(value);
  if (ids.size === 0 && teamLinks.size === 0) return value;

  const rows = await deps.db
    .select({
      publicId: schema.media.publicId,
      schoolId: schema.media.schoolId,
      mediaLitId: schema.media.mediaLitId,
      mediaLitGroup: schema.media.mediaLitGroup,
      canonicalUrl: schema.media.canonicalUrl,
    })
    .from(schema.media)
    .innerJoin(schema.schools, eq(schema.schools.id, schema.media.schoolId))
    .where(
      and(
        eq(schema.media.status, "active"),
        or(
          ids.size > 0 ? inArray(schema.media.publicId, [...ids]) : undefined,
          staffSchoolId && teamLinks.size > 0
            ? and(
                eq(schema.schools.publicId, staffSchoolId),
                inArray(storedPath, [...teamLinks]),
              )
            : undefined,
        ),
      ),
    );
  const fresh = await freshLinks(deps.mediaLit, rows, deps.clock);
  if (fresh.size === 0) return value;

  const freshen = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(freshen);
    if (!isObject(node)) return node;
    const next = Object.fromEntries(
      Object.entries(node).map(([key, item]) => [key, freshen(item)]),
    );
    const item = mediaItem(node);
    if (item) next[item.field] = fresh.get(withoutQuery(item.link)) ?? item.link;
    if (typeof node.content === "string") {
      const attached = new Set(
        attachedItems(node).map(({ link }) => withoutQuery(link)),
      );
      next.content = node.content.replace(LINK, (link) => {
        const file = withoutQuery(link);
        const vouched = attached.has(file) || (staffSchoolId && teamLinks.has(file));
        return (vouched && isSigned(link) && fresh.get(file)) || link;
      });
    }
    return next;
  };
  return freshen(value) as T;
}

const storedPath = sql<string>`split_part(${schema.media.canonicalUrl}, '?', 1)`;

/**
 * Post, comment or draft text with the links as stored, undoing
 * `withFreshMediaLinks`. For a learner this covers their own uploads and the
 * files already on the post or comment; for the school's team
 * (`learnerAccountId: null`), any file of the school. Other links are left as
 * they are, and `communityContentAccepted` decides about them.
 */
export async function withStoredMediaLinks(
  db: AppDb,
  input: {
    schoolId: string;
    learnerAccountId: string | null;
    /** The post or comment being edited; null for a new one. */
    resourceInternalId: string | null;
  },
  content: string,
): Promise<string> {
  const files = [...new Set(signedLinksIn(content).map(withoutQuery))];
  if (files.length === 0) return content;
  const rows = await db
    .select({ link: schema.media.canonicalUrl })
    .from(schema.media)
    .leftJoin(
      schema.mediaReferences,
      and(
        eq(schema.mediaReferences.mediaId, schema.media.id),
        eq(schema.mediaReferences.resourceType, "community_content"),
        input.resourceInternalId
          ? eq(schema.mediaReferences.resourceInternalId, input.resourceInternalId)
          : sql`false`,
      ),
    )
    .where(
      and(
        eq(schema.media.schoolId, input.schoolId),
        inArray(storedPath, files),
        input.learnerAccountId === null
          ? undefined
          : or(
              eq(schema.media.createdBySchoolAccountId, input.learnerAccountId),
              isNotNull(schema.mediaReferences.id),
            ),
      ),
    );
  const stored = new Map(rows.map((row) => [withoutQuery(row.link), row.link]));
  return content.replace(LINK, (link) =>
    isSigned(link) ? (stored.get(withoutQuery(link)) ?? link) : link,
  );
}

// Covers, logos, blog images, certificate artwork and exported uploads are
// built outside the routes above, so they renew their links where they are read.

type LinkDeps = { mediaLit: MediaLitClient; clock: Clock };
const requestDeps = new AsyncLocalStorage<LinkDeps>();

/** Runs a request with the media service that `withFreshLinks` asks. */
export function withMediaLinkClient<T>(deps: LinkDeps, run: () => T): T {
  return requestDeps.run(deps, run);
}

/** Media rows with links that work now. A row whose link can't be renewed in
 * time keeps its saved one. */
export async function withFreshLinks<T extends MediaRow>(
  rows: readonly T[],
  deps: LinkDeps | undefined = requestDeps.getStore(),
): Promise<T[]> {
  if (!deps) return [...rows];
  const now = deps.clock.now();
  const stale = rows.filter((row) => linkNeedsRenewal(row.canonicalUrl, now));
  if (stale.length === 0) return [...rows];
  const fresh = await freshLinks(deps.mediaLit, stale, deps.clock);
  return rows.map((row) => {
    const url = stale.includes(row) ? fresh.get(withoutQuery(row.canonicalUrl)) : null;
    return url ? { ...row, canonicalUrl: url } : row;
  });
}

/** `withFreshLinks` for one row. */
export async function withFreshLink<T extends MediaRow>(row: T): Promise<T> {
  return (await withFreshLinks([row]))[0]!;
}

/**
 * Saved media references (a blog post keeps a copy of its image, link and
 * all) with working links, for those that name a file of the school's library.
 */
export async function withFreshRefs(
  db: AppDb,
  schoolId: string,
  refs: readonly (MediaRef | null)[],
): Promise<(MediaRef | null)[]> {
  const signed = refs.flatMap((ref) =>
    ref?.mediaId && isSigned(ref.url) ? [ref.mediaId] : [],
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
    const url = ref?.mediaId && isSigned(ref.url) ? urls.get(ref.mediaId) : null;
    return ref && url ? { ...ref, url } : ref;
  });
}

/** A signed link without its signature, which is the same each time the link
 * is made again; any other link as it is. */
export function linkWithoutSignature(link: string): string {
  return isSigned(link) ? withoutQuery(link) : link;
}

/** Matches media rows by link, however many times a link was made again. Only
 * for text and choices of the school's team: it doesn't check the signature. */
export function mediaLinkIn(links: readonly string[]): SQL {
  const exact = inArray(schema.media.canonicalUrl, [...links]);
  const signed = links.filter(isSigned).map(withoutQuery);
  return signed.length === 0 ? exact : or(exact, inArray(storedPath, signed))!;
}
