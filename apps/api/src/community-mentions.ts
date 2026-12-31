/**
 * @mentions in community posts, comments and replies (#1045).
 *
 * Privacy rules:
 * - The @ picker never lists the whole membership. It suggests only people
 *   whose names the viewer can already see in the community: authors of posts
 *   and comments in spaces the viewer can open (while they can open one of
 *   them too), the school's team, and members
 *   listed in a member directory the viewer may browse. Never an email.
 * - A mention notifies only people who can open the post's space, never the
 *   author, and each person at most once per post or comment (edits notify
 *   only people newly mentioned).
 *
 * How mentions are stored is described in `@courselit/api-contract/community-mentions`.
 */
import {
  type Clock,
  createPlatformError,
  type PlatformError,
  uuidv7,
} from "@codelitdev/platform";
import {
  extractMentionIds,
  type MentionedMember,
} from "@courselit/api-contract/community-mentions";
import { and, asc, eq, ilike, inArray, isNull, ne, or, type SQL } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  directoryListedAccountIds,
  directoryProfilesVisibleTo,
  schoolCommunityRow,
  viewerSeesDirectory,
} from "./community-directory.js";
import { schoolLearnerTranslator } from "./learner-translator.js";
import { schoolSiteUrl } from "./membership-events.js";
import { createAdminNotification, createLearnerNotifications } from "./notifications.js";
import { assertRateLimit } from "./rate-limit.js";
import type { SignInMethod } from "./sign-in-policy.js";
import { accessibleSpaceIds, accessibleSpaceIdsForAccounts } from "./space-access.js";
import type { AppDb } from "./types.js";
import { mentionNotificationBody } from "./notification-content.js";

type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

export const COMMUNITY_MENTION_NOTIFICATION_TYPE = "community_mention";

type MentionViewer =
  | { kind: "admin" }
  | {
      kind: "learner";
      schoolId: string;
      learnerId: string;
      authenticationMethod: SignInMethod;
    };

export type MentionSuggestionDto = {
  id: string;
  name: string;
  imageUrl: string | null;
};

function escapeLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

/**
 * People the viewer may @mention, whose name starts with `search` (or has a
 * word that does), by name. See the privacy rules above.
 */
export async function listMentionSuggestions(
  db: AppDb,
  viewer: {
    schoolId: string;
    learnerId: string;
    authenticationMethod: SignInMethod;
  },
  options: { search?: string; limit: number },
): Promise<Result<{ items: MentionSuggestionDto[] }>> {
  const community = await schoolCommunityRow(db, viewer.schoolId);
  if (!community) return { ok: false, error: createPlatformError("not_found") };
  const [accessible, seesDirectory] = await Promise.all([
    accessibleSpaceIds(
      db,
      viewer.schoolId,
      viewer.learnerId,
      viewer.authenticationMethod,
    ),
    viewerSeesDirectory(db, viewer, community),
  ]);
  if (accessible.size === 0 && !seesDirectory) {
    return { ok: false, error: createPlatformError("forbidden") };
  }

  const visible: SQL[] = [];
  if (accessible.size > 0) {
    const spaceIds = [...accessible];
    // Someone who left the community can't open its spaces, so a mention
    // wouldn't reach them: authors need a membership that opens one.
    const stillReads = inArray(
      schema.schoolAccounts.id,
      db
        .select({ id: schema.learnerMemberships.schoolAccountId })
        .from(schema.learnerMemberships)
        .innerJoin(
          schema.spaceUnlocks,
          and(
            eq(schema.spaceUnlocks.schoolId, schema.learnerMemberships.schoolId),
            eq(schema.spaceUnlocks.entityType, schema.learnerMemberships.entityType),
            eq(schema.spaceUnlocks.entityId, schema.learnerMemberships.entityId),
          ),
        )
        .where(
          and(
            eq(schema.learnerMemberships.schoolId, viewer.schoolId),
            eq(schema.learnerMemberships.status, "active"),
            inArray(schema.spaceUnlocks.spaceId, spaceIds),
          ),
        ),
    );
    const wrote = or(
      inArray(
        schema.schoolAccounts.id,
        db
          .select({ id: schema.communityPosts.schoolAccountId })
          .from(schema.communityPosts)
          .where(
            and(
              eq(schema.communityPosts.schoolId, viewer.schoolId),
              isNull(schema.communityPosts.deletedAt),
              inArray(schema.communityPosts.spaceId, spaceIds),
            ),
          ),
      ),
      inArray(
        schema.schoolAccounts.id,
        db
          .select({ id: schema.communityComments.schoolAccountId })
          .from(schema.communityComments)
          .innerJoin(
            schema.communityPosts,
            eq(schema.communityPosts.id, schema.communityComments.postId),
          )
          .where(
            and(
              eq(schema.communityComments.schoolId, viewer.schoolId),
              isNull(schema.communityComments.deletedAt),
              isNull(schema.communityPosts.deletedAt),
              inArray(schema.communityPosts.spaceId, spaceIds),
            ),
          ),
      ),
    );
    visible.push(and(wrote, stillReads)!);
  }
  // The school's team: their names are on announcements and in the directory.
  visible.push(
    inArray(
      schema.schoolAccounts.id,
      db
        .select({ id: schema.memberships.schoolAccountId })
        .from(schema.memberships)
        .where(eq(schema.memberships.schoolId, viewer.schoolId)),
    ),
  );
  if (seesDirectory) {
    visible.push(
      inArray(
        schema.schoolAccounts.id,
        directoryListedAccountIds(db, viewer.schoolId, community),
      ),
    );
  }

  const conditions: SQL[] = [
    eq(schema.schoolAccounts.schoolId, viewer.schoolId),
    eq(schema.schoolAccounts.status, "active"),
    ne(schema.schoolAccounts.id, viewer.learnerId),
    ne(schema.schoolAccounts.displayName, ""),
    or(...visible)!,
  ];
  const search = options.search?.trim();
  if (search) {
    const term = escapeLike(search);
    conditions.push(
      or(
        ilike(schema.schoolAccounts.displayName, `${term}%`),
        ilike(schema.schoolAccounts.displayName, `% ${term}%`),
      )!,
    );
  }
  const rows = await db
    .select({
      publicId: schema.schoolAccounts.publicId,
      name: schema.schoolAccounts.displayName,
      avatar: schema.schoolAccounts.avatar,
    })
    .from(schema.schoolAccounts)
    .where(and(...conditions))
    .orderBy(asc(schema.schoolAccounts.displayName), asc(schema.schoolAccounts.id))
    .limit(options.limit);
  return {
    ok: true,
    value: {
      items: rows.map((row) => ({
        id: row.publicId,
        name: row.name,
        imageUrl: typeof row.avatar?.url === "string" ? row.avatar.url : null,
      })),
    },
  };
}

/**
 * The members mentioned in any of `contents`, by profile id, with their
 * current names and whether the viewer may open their profile. Ids that are
 * not accounts of the school are left out.
 */
export async function resolveMentions(
  db: AppDb,
  schoolId: string,
  viewer: MentionViewer,
  contents: readonly string[],
): Promise<Map<string, MentionedMember>> {
  const ids = [...new Set(contents.flatMap((content) => extractMentionIds(content)))];
  if (ids.length === 0) return new Map();
  const accounts = await db
    .select({
      id: schema.schoolAccounts.id,
      publicId: schema.schoolAccounts.publicId,
      name: schema.schoolAccounts.displayName,
    })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, schoolId),
        inArray(schema.schoolAccounts.publicId, ids),
      ),
    );
  const named = accounts.filter((account) => account.name.trim());
  const visible =
    viewer.kind === "learner"
      ? await directoryProfilesVisibleTo(
          db,
          viewer,
          named.map((account) => account.id),
        )
      : new Set<string>();
  return new Map(
    named.map((account) => [
      account.publicId,
      {
        id: account.publicId,
        name: account.name,
        profileVisible: visible.has(account.id),
      },
    ]),
  );
}

/** The resolved members mentioned in one post or comment, in order. */
export function mentionsIn(
  content: string,
  resolved: ReadonlyMap<string, MentionedMember>,
): MentionedMember[] {
  return extractMentionIds(content)
    .map((id) => resolved.get(id))
    .filter((member): member is MentionedMember => Boolean(member));
}

/** Fills in `mentions` on posts or comments, for one viewer. */
export async function attachMentions<
  T extends { content: string; mentions: MentionedMember[] },
>(db: AppDb, schoolId: string, viewer: MentionViewer, items: T[]): Promise<T[]> {
  const resolved = await resolveMentions(
    db,
    schoolId,
    viewer,
    items.map((item) => item.content),
  );
  for (const item of items) item.mentions = mentionsIn(item.content, resolved);
  return items;
}

/**
 * Mention emails one member can cause: to the same person in an hour, and to
 * everyone together in a day. Past either, mentions still show in the app.
 */
export const MENTION_EMAILS_PER_RECIPIENT_HOUR = 5;
export const MENTION_EMAILS_PER_AUTHOR_DAY = 100;

/**
 * Which of the people just mentioned also get an email. Mentions by the
 * school's team always do.
 */
async function mentionEmailRecipients(
  db: AppDb,
  input: { schoolId: string; authorAccountId: string | null; recipients: string[] },
  clock: Clock,
): Promise<Set<string>> {
  const { schoolId, authorAccountId, recipients } = input;
  if (!authorAccountId) return new Set(recipients);
  const [teamMember] = await db
    .select({ id: schema.memberships.id })
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.schoolId, schoolId),
        eq(schema.memberships.schoolAccountId, authorAccountId),
      ),
    )
    .limit(1);
  if (teamMember) return new Set(recipients);
  const base = { schoolId, userId: authorAccountId, scope: "community_mention_email" };
  const emailed = new Set<string>();
  for (const recipient of recipients) {
    const daily = {
      ...base,
      action: "author",
      subjectId: authorAccountId,
      windowMs: 24 * 60 * 60 * 1000,
      limit: MENTION_EMAILS_PER_AUTHOR_DAY,
    };
    if (!(await assertRateLimit(db, { ...daily, record: false }, clock)).ok) break;
    const toRecipient = await assertRateLimit(
      db,
      {
        ...base,
        action: "recipient",
        subjectId: recipient,
        windowMs: 60 * 60 * 1000,
        limit: MENTION_EMAILS_PER_RECIPIENT_HOUR,
      },
      clock,
    );
    if (!toRecipient.ok) continue;
    await assertRateLimit(db, daily, clock);
    emailed.add(recipient);
  }
  return emailed;
}

export type MentionSource = {
  schoolId: string;
  /** The author's school account; never notified. */
  authorAccountId: string | null;
  post: { id: string; publicId: string; title: string; spaceId: string | null };
  /** Set when the mention is in a comment or reply. */
  comment?: { id: string; publicId: string } | null;
  content: string;
};

/**
 * Notifies the people newly mentioned in a post or comment, after it is
 * created or edited. Returns the school account ids notified. Access and the
 * at-most-once records are checked for everyone mentioned at once. The new
 * notifications reach open streams and devices right away, or through
 * `options.deliverLater` when the caller commits a transaction first.
 */
export async function notifyCommunityMentions(
  db: AppDb,
  source: MentionSource,
  clock: Clock,
  options: { deliverLater?: (deliver: () => void) => void } = {},
): Promise<string[]> {
  const ids = extractMentionIds(source.content);
  if (ids.length === 0 || !source.post.spaceId) return [];
  const spaceId = source.post.spaceId;
  const accounts = await db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, source.schoolId),
        eq(schema.schoolAccounts.status, "active"),
        inArray(schema.schoolAccounts.publicId, ids),
      ),
    );
  const candidates = accounts
    .map((account) => account.id)
    .filter((id) => id !== source.authorAccountId);
  if (candidates.length === 0) return [];

  const [space] = await db
    .select({ publicId: schema.spaces.publicId })
    .from(schema.spaces)
    .where(eq(schema.spaces.id, spaceId))
    .limit(1);
  if (!space) return [];
  const fragment = source.comment
    ? `#${encodeURIComponent(source.comment.publicId)}`
    : "";
  const learnerHref = `/dashboard/s/${encodeURIComponent(space.publicId)}/${encodeURIComponent(source.post.publicId)}${fragment}`;
  // Only people who can open the post's space hear about it. A mention from
  // the API might name anyone in the school.
  const access = await accessibleSpaceIdsForAccounts(
    db,
    source.schoolId,
    candidates,
    "email",
  );
  const reachable = candidates.filter((id) => access.get(id)?.has(spaceId));
  if (reachable.length === 0) return [];
  const staff = new Set(
    (
      await db
        .select({ schoolAccountId: schema.memberships.schoolAccountId })
        .from(schema.memberships)
        .where(
          and(
            eq(schema.memberships.schoolId, source.schoolId),
            inArray(schema.memberships.schoolAccountId, reachable),
          ),
        )
    ).map((row) => row.schoolAccountId),
  );
  const contentId = source.comment?.id ?? source.post.id;
  // At most once per person and post or comment, edits included.
  const recorded = new Set(
    (
      await db
        .insert(schema.communityMentions)
        .values(
          reachable.map((schoolAccountId) => ({
            id: uuidv7(clock),
            schoolId: source.schoolId,
            postId: source.post.id,
            commentId: source.comment?.id ?? null,
            contentId,
            schoolAccountId,
            createdAt: clock.now(),
          })),
        )
        .onConflictDoNothing()
        .returning({ schoolAccountId: schema.communityMentions.schoolAccountId })
    ).map((row) => row.schoolAccountId),
  );
  const notified = reachable.filter((id) => recorded.has(id));
  if (notified.length === 0) return [];
  const emailed = await mentionEmailRecipients(
    db,
    {
      schoolId: source.schoolId,
      authorAccountId: source.authorAccountId,
      recipients: notified,
    },
    clock,
  );

  const [authorAccount] = source.authorAccountId
    ? await db
        .select({ name: schema.schoolAccounts.displayName })
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.id, source.authorAccountId))
        .limit(1)
    : [];
  const author = authorAccount?.name.trim() || null;
  const staffNotified = notified.filter((id) => staff.has(id));
  if (staffNotified.length > 0) {
    // The admin app has no post view, so staff go to the post on the site.
    const siteUrl = await schoolSiteUrl(db, source.schoolId);
    for (const schoolAccountId of staffNotified) {
      await createAdminNotification(
        db,
        { schoolId: source.schoolId, schoolAccountId },
        {
          type: COMMUNITY_MENTION_NOTIFICATION_TYPE,
          title: "You were mentioned",
          body: `${author ? `${author} mentioned you` : "You were mentioned"} in ${source.comment ? "a comment on " : ""}“${source.post.title}”.`,
          href: siteUrl ? `${siteUrl}${learnerHref}` : null,
          skipEmail: !emailed.has(schoolAccountId),
        },
        clock,
      );
    }
  }
  const learners = notified.filter((id) => !staff.has(id));
  if (learners.length > 0) {
    const translator = await schoolLearnerTranslator(db, source.schoolId);
    const created = await createLearnerNotifications(
      db,
      source.schoolId,
      learners.map((schoolAccountId) => ({
        schoolAccountId,
        type: COMMUNITY_MENTION_NOTIFICATION_TYPE,
        title: translator.t("emails.learnerNotifications.mentionTitle"),
        body: mentionNotificationBody(translator, {
          inComment: Boolean(source.comment),
          author,
          post: source.post.title,
        }),
        href: learnerHref,
        skipEmail: !emailed.has(schoolAccountId),
      })),
      clock,
    );
    if (options.deliverLater) options.deliverLater(created.deliver);
    else created.deliver();
  }
  return notified;
}
