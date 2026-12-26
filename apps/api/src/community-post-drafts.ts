import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  type PlatformRequestContext,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import {
  type CommunityPostDraftFailure,
  type CommunityPostDraftPoll,
  type CommunityPostDraftRepeat,
  type CommunityPostDraftStatus,
  nextWeeklyOccurrence,
} from "@courselit/api-contract";
import { isWellFormedCommunityContent } from "@courselit/api-contract/community-content";
import { and, asc, desc, eq, inArray, isNull, lte, notInArray } from "drizzle-orm";
import type { Logger } from "pino";
import {
  communityContentHasText,
  type CommunityPostDto,
  communityGifUrls,
  communityVideoUrls,
  getWrittenPost,
} from "./communities.js";
import { recordAuditEvent } from "./audit-log.js";
import { communityPollInputFromDraft } from "./community-polls.js";
import * as schema from "./db/schema/index.js";
import { withStoredMediaLinks } from "./media-links.js";
import type { CourseLitPermission } from "./permissions.js";
import { spaceOwnership } from "./space-access.js";
import {
  announceSpacePost,
  loadSpace,
  type PersistedSpacePost,
  persistSpacePost,
  type SpacePostAuthor,
} from "./spaces.js";
import type { AppDb } from "./types.js";

type AdminContext = PlatformRequestContext<string, string, CourseLitPermission>;
type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };
type DraftRow = typeof schema.communityPostDrafts.$inferSelect;
type SpaceRow = typeof schema.spaces.$inferSelect;

export type CommunityPostDraftDto = {
  id: string;
  spaceId: string | null;
  spaceName: string | null;
  author: { id: string; name: string } | null;
  title: string;
  content: string;
  mediaIds: string[];
  gifUrls: string[];
  videoUrls: string[];
  poll: CommunityPostDraftPoll | null;
  status: CommunityPostDraftStatus;
  scheduledAt: string | null;
  timeZone: string | null;
  repeat: CommunityPostDraftRepeat;
  failureReason: CommunityPostDraftFailure | null;
  lastPublishedPostId: string | null;
  lastPublishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CommunityPostDraftInput = {
  spaceId?: string;
  title?: string;
  content?: string;
  mediaIds?: readonly string[];
  gifUrls?: readonly string[];
  videoUrls?: readonly string[];
  /** Null removes the poll. */
  poll?: CommunityPostDraftPoll | null;
};

export type CommunityPostDraftAuthor = {
  schoolId: string;
  schoolPublicId: string;
  schoolAccountId: string;
};

const notFound = (): Result<never> => ({
  ok: false,
  error: createPlatformError("not_found"),
});
const forbidden = (): Result<never> => ({
  ok: false,
  error: createPlatformError("forbidden"),
});
function validation(reason: string): Result<never> {
  return {
    ok: false,
    error: createPlatformError("validation_failed", { safeDetails: { reason } }),
  };
}

/** Whether a title and text are there: what scheduling and publishing need. */
export function draftIsComplete(draft: { title: string; content: string }): boolean {
  return draft.title.trim().length > 0 && communityContentHasText(draft.content);
}

/**
 * The permission a space takes to post in it, as with `createSpacePost`: a
 * course's discussion space takes `products:write`, a community space
 * `communities:moderate`.
 */
async function permittedSpaceIds(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
): Promise<(spaceId: string) => boolean> {
  const ownership = await spaceOwnership(db, schoolId);
  const products = context.permissions.has("products:write");
  const community = context.permissions.has("communities:moderate");
  return (spaceId) => (ownership.productSpaces.has(spaceId) ? products : community);
}

async function draftDtos(
  db: AppDb,
  rows: DraftRow[],
): Promise<CommunityPostDraftDto[]> {
  const spaceIds = [
    ...new Set(rows.flatMap((row) => (row.spaceId ? [row.spaceId] : []))),
  ];
  const accountIds = [
    ...new Set(
      rows.flatMap((row) => (row.schoolAccountId ? [row.schoolAccountId] : [])),
    ),
  ];
  const [spaces, accounts] = await Promise.all([
    spaceIds.length
      ? db
          .select({
            id: schema.spaces.id,
            publicId: schema.spaces.publicId,
            name: schema.spaces.name,
          })
          .from(schema.spaces)
          .where(inArray(schema.spaces.id, spaceIds))
      : [],
    accountIds.length
      ? db
          .select({
            id: schema.schoolAccounts.id,
            publicId: schema.schoolAccounts.publicId,
            name: schema.schoolAccounts.displayName,
          })
          .from(schema.schoolAccounts)
          .where(inArray(schema.schoolAccounts.id, accountIds))
      : [],
  ]);
  const spaceById = new Map(spaces.map((space) => [space.id, space]));
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  return rows.map((row) => {
    const space = row.spaceId ? spaceById.get(row.spaceId) : undefined;
    const account = row.schoolAccountId
      ? accountById.get(row.schoolAccountId)
      : undefined;
    return {
      id: row.publicId,
      spaceId: space?.publicId ?? null,
      spaceName: space?.name ?? null,
      author: account ? { id: account.publicId, name: account.name } : null,
      title: row.title,
      content: row.content,
      mediaIds: row.mediaIds,
      gifUrls: row.gifUrls,
      videoUrls: row.videoUrls,
      poll: row.poll ?? null,
      status: row.status,
      scheduledAt: row.scheduledAt ? serializeDate(row.scheduledAt) : null,
      timeZone: row.timeZone,
      repeat: row.repeat,
      failureReason: (row.failureReason as CommunityPostDraftFailure | null) ?? null,
      lastPublishedPostId: row.lastPublishedPostId,
      lastPublishedAt: row.lastPublishedAt ? serializeDate(row.lastPublishedAt) : null,
      createdAt: serializeDate(row.createdAt),
      updatedAt: serializeDate(row.updatedAt),
    };
  });
}

async function draftDto(db: AppDb, row: DraftRow): Promise<CommunityPostDraftDto> {
  return (await draftDtos(db, [row]))[0]!;
}

async function schoolCommunityId(db: AppDb, schoolId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: schema.communities.id })
    .from(schema.communities)
    .where(
      and(
        eq(schema.communities.schoolId, schoolId),
        isNull(schema.communities.deletedAt),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

/** Loads a draft the caller may see: one in a space they may post in, or one whose space is gone. */
async function loadDraft(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  draftPublicId: string,
): Promise<Result<DraftRow>> {
  const [row] = await db
    .select()
    .from(schema.communityPostDrafts)
    .where(
      and(
        eq(schema.communityPostDrafts.schoolId, schoolId),
        eq(schema.communityPostDrafts.publicId, draftPublicId),
      ),
    )
    .limit(1);
  if (!row) return notFound();
  const may = await permittedSpaceIds(db, context, schoolId);
  if (
    row.spaceId ? !may(row.spaceId) : !context.permissions.has("communities:moderate")
  ) {
    return forbidden();
  }
  return { ok: true, value: row };
}

async function postableSpace(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  spacePublicId: string,
): Promise<Result<SpaceRow>> {
  const space = await loadSpace(db, schoolId, spacePublicId);
  if (!space) return notFound();
  const may = await permittedSpaceIds(db, context, schoolId);
  return may(space.id) ? { ok: true, value: space } : forbidden();
}

export async function listCommunityPostDrafts(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  options: { status?: CommunityPostDraftStatus } = {},
): Promise<Result<{ items: CommunityPostDraftDto[] }>> {
  const rows = await db
    .select()
    .from(schema.communityPostDrafts)
    .where(
      and(
        eq(schema.communityPostDrafts.schoolId, schoolId),
        options.status
          ? eq(schema.communityPostDrafts.status, options.status)
          : undefined,
      ),
    )
    .orderBy(
      desc(schema.communityPostDrafts.updatedAt),
      desc(schema.communityPostDrafts.id),
    )
    .limit(500);
  const may = await permittedSpaceIds(db, context, schoolId);
  const moderator = context.permissions.has("communities:moderate");
  const visible = rows.filter((row) => (row.spaceId ? may(row.spaceId) : moderator));
  // Scheduled posts first, soonest first; then drafts, latest edit first.
  visible.sort((a, b) => {
    if (a.status !== b.status) return a.status === "scheduled" ? -1 : 1;
    if (a.status === "scheduled") {
      return (a.scheduledAt?.getTime() ?? 0) - (b.scheduledAt?.getTime() ?? 0);
    }
    return 0;
  });
  return { ok: true, value: { items: await draftDtos(db, visible) } };
}

/** A draft's text with its images' saved links, not the renewed ones it was sent. */
function storedContent(db: AppDb, schoolId: string, content: string) {
  return withStoredMediaLinks(
    db,
    { schoolId, learnerAccountId: null, resourceInternalId: null },
    content,
  );
}

export async function createCommunityPostDraft(
  db: AppDb,
  context: AdminContext,
  author: CommunityPostDraftAuthor,
  input: CommunityPostDraftInput & { spaceId: string },
  clock: Clock,
): Promise<Result<CommunityPostDraftDto>> {
  if (!isWellFormedCommunityContent(input.content ?? ""))
    return validation("invalid_content");
  const space = await postableSpace(db, context, author.schoolId, input.spaceId);
  if (!space.ok) return space;
  const communityId = await schoolCommunityId(db, author.schoolId);
  if (!communityId) return notFound();
  const now = clock.now();
  const row: DraftRow = {
    id: uuidv7(clock),
    publicId: createPublicId("cpd", clock),
    schoolId: author.schoolId,
    communityId,
    spaceId: space.value.id,
    schoolAccountId: author.schoolAccountId,
    title: input.title?.trim() ?? "",
    content: await storedContent(db, author.schoolId, input.content ?? ""),
    mediaIds: [...new Set(input.mediaIds ?? [])],
    gifUrls: communityGifUrls(input.gifUrls ?? []),
    videoUrls: communityVideoUrls(input.videoUrls ?? []),
    poll: input.poll ?? null,
    status: "draft",
    scheduledAt: null,
    timeZone: null,
    repeat: "none",
    failureReason: null,
    lastPublishedPostId: null,
    lastPublishedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(schema.communityPostDrafts).values(row);
  return { ok: true, value: await draftDto(db, row) };
}

export async function getCommunityPostDraft(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  draftPublicId: string,
): Promise<Result<CommunityPostDraftDto>> {
  const row = await loadDraft(db, context, schoolId, draftPublicId);
  if (!row.ok) return row;
  return { ok: true, value: await draftDto(db, row.value) };
}

export async function updateCommunityPostDraft(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  draftPublicId: string,
  input: CommunityPostDraftInput,
  clock: Clock,
): Promise<Result<CommunityPostDraftDto>> {
  const row = await loadDraft(db, context, schoolId, draftPublicId);
  if (!row.ok) return row;
  if (!isWellFormedCommunityContent(input.content ?? ""))
    return validation("invalid_content");
  const changes: Partial<DraftRow> = { updatedAt: clock.now(), failureReason: null };
  if (input.spaceId !== undefined) {
    const space = await postableSpace(db, context, schoolId, input.spaceId);
    if (!space.ok) return space;
    changes.spaceId = space.value.id;
  }
  if (input.title !== undefined) changes.title = input.title.trim();
  if (input.content !== undefined)
    changes.content = await storedContent(db, schoolId, input.content);
  if (input.mediaIds !== undefined) changes.mediaIds = [...new Set(input.mediaIds)];
  if (input.gifUrls !== undefined) changes.gifUrls = communityGifUrls(input.gifUrls);
  if (input.videoUrls !== undefined)
    changes.videoUrls = communityVideoUrls(input.videoUrls);
  if (input.poll !== undefined) changes.poll = input.poll;
  const next = { ...row.value, ...changes };
  // A scheduled post must stay publishable.
  if (next.status === "scheduled" && !draftIsComplete(next))
    return validation("incomplete");
  const [updated] = await db
    .update(schema.communityPostDrafts)
    .set(changes)
    .where(eq(schema.communityPostDrafts.id, row.value.id))
    .returning();
  if (!updated) return notFound();
  await recordAuditEvent(
    db,
    {
      actorId: context.principalId,
      requestId: context.requestId,
      schoolId,
      action: "community_post_draft.updated",
      resourceType: "community_post_draft",
      resourceId: updated.publicId,
    },
    clock,
  );
  return { ok: true, value: await draftDto(db, updated) };
}

export async function deleteCommunityPostDraft(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  draftPublicId: string,
): Promise<Result<{ id: string }>> {
  const row = await loadDraft(db, context, schoolId, draftPublicId);
  if (!row.ok) return row;
  await db
    .delete(schema.communityPostDrafts)
    .where(eq(schema.communityPostDrafts.id, row.value.id));
  return { ok: true, value: { id: row.value.publicId } };
}

export async function scheduleCommunityPostDraft(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  draftPublicId: string,
  input: { scheduledAt: string; timeZone: string; repeat?: CommunityPostDraftRepeat },
  clock: Clock,
): Promise<Result<CommunityPostDraftDto>> {
  const row = await loadDraft(db, context, schoolId, draftPublicId);
  if (!row.ok) return row;
  if (!row.value.spaceId) return validation("space_deleted");
  if (!draftIsComplete(row.value)) return validation("incomplete");
  const scheduledAt = new Date(input.scheduledAt);
  if (Number.isNaN(scheduledAt.getTime())) return validation("invalid_scheduled_at");
  if (scheduledAt.getTime() <= clock.now().getTime())
    return validation("scheduled_in_past");
  const [updated] = await db
    .update(schema.communityPostDrafts)
    .set({
      status: "scheduled",
      scheduledAt,
      timeZone: input.timeZone,
      repeat: input.repeat ?? "none",
      failureReason: null,
      updatedAt: clock.now(),
    })
    .where(eq(schema.communityPostDrafts.id, row.value.id))
    .returning();
  if (!updated) return notFound();
  return { ok: true, value: await draftDto(db, updated) };
}

export async function unscheduleCommunityPostDraft(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  draftPublicId: string,
  clock: Clock,
): Promise<Result<CommunityPostDraftDto>> {
  const row = await loadDraft(db, context, schoolId, draftPublicId);
  if (!row.ok) return row;
  const [updated] = await db
    .update(schema.communityPostDrafts)
    .set({
      status: "draft",
      scheduledAt: null,
      timeZone: null,
      repeat: "none",
      updatedAt: clock.now(),
    })
    .where(eq(schema.communityPostDrafts.id, row.value.id))
    .returning();
  if (!updated) return notFound();
  return { ok: true, value: await draftDto(db, updated) };
}

type PublishOutcome =
  | {
      ok: true;
      post: PersistedSpacePost;
      author: SpacePostAuthor;
      space: SpaceRow;
    }
  | { ok: false; reason: CommunityPostDraftFailure; error?: PlatformError };

/** Whether the account is still on the school's team. */
async function isTeamMember(db: AppDb, schoolId: string, schoolAccountId: string) {
  const [row] = await db
    .select({ id: schema.memberships.id })
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.schoolId, schoolId),
        eq(schema.memberships.schoolAccountId, schoolAccountId),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Turns a draft into a post, inside the caller's transaction, then removes the
 * draft, or moves a weekly one to its next time. The caller announces the post
 * once the transaction commits, so notifications only follow a real post.
 */
async function publishDraftRow(
  tx: AppDb,
  row: DraftRow,
  fallbackAuthorId: string | null,
  clock: Clock,
  advanceSchedule: boolean,
): Promise<PublishOutcome> {
  if (!row.spaceId) return { ok: false, reason: "space_deleted" };
  const [space] = await tx
    .select()
    .from(schema.spaces)
    .where(eq(schema.spaces.id, row.spaceId))
    .limit(1);
  if (!space) return { ok: false, reason: "space_deleted" };
  let authorId = row.schoolAccountId;
  if (!authorId || !(await isTeamMember(tx, row.schoolId, authorId))) {
    authorId = fallbackAuthorId;
  }
  if (!authorId) return { ok: false, reason: "author_removed" };
  if (!draftIsComplete(row)) return { ok: false, reason: "incomplete" };
  const author: SpacePostAuthor = {
    schoolId: row.schoolId,
    schoolAccountId: authorId,
    kind: "admin",
    // Team credentials are never SSO sessions, which carry no team powers.
    authenticationMethod: "email",
  };
  const persisted = await persistSpacePost(
    tx,
    author,
    space,
    {
      title: row.title,
      content: row.content,
      mediaIds: row.mediaIds,
      gifUrls: row.gifUrls,
      videoUrls: row.videoUrls,
      poll: row.poll ? communityPollInputFromDraft(row.poll, clock.now()) : undefined,
    },
    clock,
  );
  if (!persisted.ok)
    return { ok: false, reason: "publish_failed", error: persisted.error };
  const now = clock.now();
  if (
    row.repeat === "weekly" &&
    row.status === "scheduled" &&
    row.scheduledAt &&
    row.timeZone
  ) {
    await tx
      .update(schema.communityPostDrafts)
      .set({
        scheduledAt: advanceSchedule
          ? nextWeeklyOccurrence(row.scheduledAt, row.timeZone, now)
          : row.scheduledAt,
        lastPublishedPostId: persisted.value.publicId,
        lastPublishedAt: now,
        failureReason: null,
        updatedAt: now,
      })
      .where(eq(schema.communityPostDrafts.id, row.id));
  } else {
    await tx
      .delete(schema.communityPostDrafts)
      .where(eq(schema.communityPostDrafts.id, row.id));
  }
  return { ok: true, post: persisted.value, author, space };
}

/**
 * Publishes a draft or scheduled post now, as the team member who wrote it (or
 * the caller, when they have left the team). A one-off draft is removed; a
 * weekly post keeps its schedule.
 */
export async function publishCommunityPostDraft(
  db: AppDb,
  context: AdminContext,
  author: CommunityPostDraftAuthor,
  draftPublicId: string,
  clock: Clock,
): Promise<Result<CommunityPostDto>> {
  const loaded = await loadDraft(db, context, author.schoolId, draftPublicId);
  if (!loaded.ok) return loaded;
  const outcome = await db
    .transaction(async (rawTx) => {
      const tx = rawTx as unknown as AppDb;
      // Lock it so the worker can't publish the same post at the same moment.
      const [row] = await tx
        .select()
        .from(schema.communityPostDrafts)
        .where(eq(schema.communityPostDrafts.id, loaded.value.id))
        .for("update")
        .limit(1);
      if (!row) return null;
      const result = await publishDraftRow(
        tx,
        row,
        author.schoolAccountId,
        clock,
        false,
      );
      if (!result.ok) {
        // Roll back a half-made post; the draft stays as it was.
        throw new DraftPublishError(result);
      }
      return result;
    })
    .catch((error: unknown) => {
      if (error instanceof DraftPublishError) return error.outcome;
      throw error;
    });
  if (!outcome) return notFound();
  if (!outcome.ok)
    return outcome.error
      ? { ok: false, error: outcome.error }
      : validation(outcome.reason);
  await announceSpacePost(db, outcome.author, outcome.space, outcome.post, clock);
  return getWrittenPost(
    db,
    { kind: "admin", context },
    { schoolId: author.schoolId, publicId: author.schoolPublicId },
    outcome.post.publicId,
    clock.now(),
  );
}

class DraftPublishError extends Error {
  constructor(readonly outcome: Extract<PublishOutcome, { ok: false }>) {
    super(outcome.reason);
  }
}

/** Whether Postgres refused a value (class 22, such as a NUL character in text). */
function isDataError(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^22[0-9A-Z]{3}$/.test(code)) return true;
  }
  return false;
}

/**
 * Publishes scheduled posts that are due, one at a time. Each is locked with
 * FOR UPDATE SKIP LOCKED and published in the same transaction that removes it
 * (or moves a weekly one on), so concurrent workers never publish one twice.
 * Notifications, digest items and @mentions go out only after that commits. A
 * post that can't go out (its space was deleted, its author left the team)
 * goes back to being a draft with the reason.
 */
export async function processScheduledCommunityPosts(
  db: AppDb,
  clock: Clock,
  options: { logger?: Pick<Logger, "warn" | "info">; limit?: number } = {},
): Promise<number> {
  const limit = options.limit ?? 100;
  let published = 0;
  // Posts an unexpected error stopped. They stay scheduled for the next pass,
  // and this one goes on with the posts due after them.
  const failures: Array<{ draftId: string; error: unknown }> = [];
  for (let attempt = 0; attempt < limit; attempt += 1) {
    let currentDraftId: string | undefined;
    const outcome = await db
      .transaction(async (rawTx) => {
        const tx = rawTx as unknown as AppDb;
        const now = clock.now();
        const [row] = await tx
          .select()
          .from(schema.communityPostDrafts)
          .where(
            and(
              eq(schema.communityPostDrafts.status, "scheduled"),
              lte(schema.communityPostDrafts.scheduledAt, now),
              failures.length > 0
                ? notInArray(
                    schema.communityPostDrafts.id,
                    failures.map((failure) => failure.draftId),
                  )
                : undefined,
            ),
          )
          .orderBy(asc(schema.communityPostDrafts.scheduledAt))
          .for("update", { skipLocked: true })
          .limit(1);
        if (!row) return null;
        currentDraftId = row.id;
        const savepoint = await tx
          .transaction(async (rawInner) => {
            const inner = rawInner as unknown as AppDb;
            const result = await publishDraftRow(inner, row, null, clock, true);
            if (!result.ok) throw new DraftPublishError(result);
            return result;
          })
          .catch((error: unknown) => {
            if (error instanceof DraftPublishError) return error.outcome;
            // The database refuses what the post holds, so trying again can't
            // work: its author gets it back as a draft.
            if (isDataError(error))
              return { ok: false as const, reason: "publish_failed" as const };
            throw error;
          });
        if (!savepoint.ok) {
          await tx
            .update(schema.communityPostDrafts)
            .set({
              status: "draft",
              scheduledAt: null,
              timeZone: null,
              repeat: "none",
              failureReason: savepoint.reason,
              updatedAt: now,
            })
            .where(eq(schema.communityPostDrafts.id, row.id));
          options.logger?.warn(
            { draft_id: row.publicId, reason: savepoint.reason },
            "scheduled community post could not be published",
          );
        }
        return savepoint;
      })
      .catch((error: unknown) => {
        if (!currentDraftId) throw error;
        failures.push({ draftId: currentDraftId, error });
        return "failed" as const;
      });
    if (outcome === "failed") continue;
    if (!outcome) break;
    if (!outcome.ok) continue;
    published += 1;
    try {
      await announceSpacePost(db, outcome.author, outcome.space, outcome.post, clock);
    } catch (error) {
      // The post is out; a failed notification must not hold up the others.
      options.logger?.warn(
        {
          post_id: outcome.post.publicId,
          error: error instanceof Error ? error.message : String(error),
        },
        "scheduled community post published without notifications",
      );
    }
  }
  if (failures[0]) throw failures[0].error;
  return published;
}
