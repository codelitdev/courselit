/**
 * Direct messages between community members, and with the school's team
 * (#988).
 *
 * Rules:
 * - The owner turns direct messages on per community (off by default), and
 *   picks whom members may message: everyone, or only the team. The team may
 *   always message anyone, so members can always write back to the team.
 * - Only active members and the team take part. A banned or suspended member
 *   can neither read nor send; a muted one can read but not send. Someone who
 *   left can't send, and can't be written to.
 * - A member starts a conversation only with someone whose directory profile
 *   they can open, or with the team. An existing conversation stays open to
 *   both, whatever the directory says.
 * - Either side can block the other; then neither can write until the
 *   blocker unblocks. Nobody is told.
 * - Conversations are private to the two people. Staff see a message only
 *   when it is reported, in the report (`communities.ts`).
 * - A new message notifies the other person at most once until they read the
 *   conversation, or again after a quiet spell (`shouldNotifyDirectMessage`),
 *   so a burst of messages sends one email.
 */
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
  type DirectMessageCannotSendReason,
  type DirectMessagePolicy,
  directMessagePreview,
} from "@courselit/api-contract";
import {
  and,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { z } from "zod";
import {
  directoryProfilesVisibleTo,
  schoolCommunityRow,
} from "./community-directory.js";
import { notifyCommunityContentReported } from "./community-report-notifications.js";
import * as schema from "./db/schema/index.js";
import { isUniqueViolation } from "./db/unique-violation.js";
import { banInForce, muteInForce } from "./learner-memberships.js";
import { schoolLearnerTranslator } from "./learner-translator.js";
import { communityContentAccepted } from "./media.js";
import { schoolSiteUrl } from "./membership-events.js";
import { createAdminNotification, createLearnerNotification } from "./notifications.js";
import type { CourseLitPermission } from "./permissions.js";
import type { SignInMethod } from "./sign-in-policy.js";
import type { AppDb } from "./types.js";

type AdminContext = PlatformRequestContext<string, string, CourseLitPermission>;
type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };
type CommunityRow = typeof schema.communities.$inferSelect;
type ConversationRow = typeof schema.communityConversations.$inferSelect;
type MessageRow = typeof schema.communityDirectMessages.$inferSelect;

export const COMMUNITY_DIRECT_MESSAGE_NOTIFICATION_TYPE = "community_direct_message";

/**
 * After this long without a notification, a new message notifies again even
 * if the person hasn't opened the conversation since the last one.
 */
export const DIRECT_MESSAGE_RENOTIFY_AFTER_MS = 6 * 60 * 60 * 1000;

export type DirectMessageViewer = {
  schoolId: string;
  /** The viewer's school account (internal id). */
  learnerId: string;
  authenticationMethod: SignInMethod;
};

/** Where a school account stands in the community, for direct messages. */
export type DirectMessageStanding = {
  /** An active, direct member of the community. */
  member: boolean;
  /** On the school's team. */
  team: boolean;
  /** Banned or suspended now. */
  banned: boolean;
  /** Muted now. */
  muted: boolean;
};

export type CommunityMessagingSettingsDto = {
  communityId: string;
  enabled: boolean;
  whoCanMessage: DirectMessagePolicy;
};

export type LearnerConversationDto = {
  id: string;
  member: {
    id: string;
    name: string;
    imageUrl: string | null;
    team: boolean;
    profileVisible: boolean;
  };
  lastMessage: { preview: string; fromMe: boolean; createdAt: string } | null;
  unreadCount: number;
  canSend: boolean;
  cannotSendReason: DirectMessageCannotSendReason | null;
  blockedByMe: boolean;
  lastMessageAt: string | null;
  createdAt: string;
};

export type LearnerDirectMessageDto = {
  id: string;
  fromMe: boolean;
  content: string;
  removed: boolean;
  createdAt: string;
};

function forbidden(reason?: string): Result<never> {
  return {
    ok: false,
    error: createPlatformError(
      "forbidden",
      reason ? { safeDetails: { reason } } : undefined,
    ),
  };
}

function notFound(): Result<never> {
  return { ok: false, error: createPlatformError("not_found") };
}

function invalid(): Result<never> {
  return { ok: false, error: createPlatformError("validation_failed") };
}

// ---------------------------------------------------------------------------
// Rules (pure, unit-tested)
// ---------------------------------------------------------------------------

/**
 * Why `sender` can't write to `recipient` now, or null when they can. The
 * order matters: the first reason that applies is the one the sender sees.
 */
export function directMessageCannotSendReason(input: {
  enabled: boolean;
  policy: DirectMessagePolicy;
  sender: DirectMessageStanding;
  recipient: DirectMessageStanding;
  blockedByMe: boolean;
  blockedByThem: boolean;
}): DirectMessageCannotSendReason | null {
  const { sender, recipient } = input;
  if (!input.enabled) return "disabled";
  if (sender.banned || sender.muted) return "restricted";
  if (!sender.member && !sender.team) return "not_member";
  if (recipient.banned || (!recipient.member && !recipient.team)) return "unavailable";
  if (input.blockedByMe) return "blocked_by_you";
  if (input.blockedByThem) return "blocked";
  if (input.policy === "team" && !sender.team && !recipient.team) return "team_only";
  return null;
}

/**
 * Why `sender` can't start a new conversation with `recipient`: the reasons
 * they couldn't write to them, or a member they can't see in the directory.
 * The team reaches anyone, and anyone reaches the team.
 */
export function directMessageCannotStartReason(input: {
  enabled: boolean;
  policy: DirectMessagePolicy;
  sender: DirectMessageStanding;
  recipient: DirectMessageStanding;
  blockedByMe: boolean;
  blockedByThem: boolean;
  /** Whether the sender may open the recipient's directory profile. */
  recipientVisible: boolean;
}): DirectMessageCannotSendReason | null {
  const reason = directMessageCannotSendReason(input);
  if (reason) return reason;
  if (!input.sender.team && !input.recipient.team && !input.recipientVisible) {
    return "not_visible";
  }
  return null;
}

/**
 * Whether a new message should notify the recipient: they haven't been told
 * yet, they opened the conversation since they were last told, or the last
 * notice is old. A burst of messages thus makes one notification and email.
 */
export function shouldNotifyDirectMessage(input: {
  readAt: Date | null;
  notifiedAt: Date | null;
  now: Date;
}): boolean {
  if (!input.notifiedAt) return true;
  if (input.readAt && input.readAt >= input.notifiedAt) return true;
  return (
    input.now.getTime() - input.notifiedAt.getTime() >= DIRECT_MESSAGE_RENOTIFY_AFTER_MS
  );
}

/** The pair in the order it is stored in. */
export function conversationPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

type Side = "first" | "second";

function sideOf(conversation: ConversationRow, accountId: string): Side {
  return conversation.firstAccountId === accountId ? "first" : "second";
}

function otherAccountId(conversation: ConversationRow, accountId: string): string {
  return conversation.firstAccountId === accountId
    ? conversation.secondAccountId
    : conversation.firstAccountId;
}

function readAtOf(conversation: ConversationRow, side: Side): Date | null {
  return side === "first" ? conversation.firstReadAt : conversation.secondReadAt;
}

// Keyset cursors: a timestamp and a row id.

const cursorSchema = z.object({
  a: z.string().datetime({ offset: true }),
  i: z.string().uuid(),
});

export type DirectMessagesCursor = { at: Date; id: string };

export function encodeDirectMessagesCursor(cursor: DirectMessagesCursor): string {
  return Buffer.from(
    JSON.stringify({ a: cursor.at.toISOString(), i: cursor.id }),
  ).toString("base64url");
}

/** The cursor, or null when it is malformed. */
export function decodeDirectMessagesCursor(value: string): DirectMessagesCursor | null {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const parsed = cursorSchema.safeParse(raw);
  if (!parsed.success) return null;
  return { at: new Date(parsed.data.a), id: parsed.data.i };
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

/**
 * Where each school account stands in the community. `viewer` is the one whose
 * session may be SSO, which never carries team powers.
 */
async function standings(
  db: AppDb,
  schoolId: string,
  community: CommunityRow,
  accountIds: readonly string[],
  now: Date,
  viewer?: DirectMessageViewer,
): Promise<Map<string, DirectMessageStanding>> {
  const result = new Map<string, DirectMessageStanding>();
  if (accountIds.length === 0) return result;
  const ids = [...new Set(accountIds)];
  const [accounts, memberships, staff] = await Promise.all([
    db
      .select({ id: schema.schoolAccounts.id, status: schema.schoolAccounts.status })
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, schoolId),
          inArray(schema.schoolAccounts.id, ids),
        ),
      ),
    db
      .select({
        schoolAccountId: schema.learnerMemberships.schoolAccountId,
        status: schema.learnerMemberships.status,
        bannedUntil: schema.learnerMemberships.bannedUntil,
        mutedAt: schema.learnerMemberships.mutedAt,
        mutedUntil: schema.learnerMemberships.mutedUntil,
      })
      .from(schema.learnerMemberships)
      .where(
        and(
          eq(schema.learnerMemberships.schoolId, schoolId),
          inArray(schema.learnerMemberships.schoolAccountId, ids),
          eq(schema.learnerMemberships.entityType, "community"),
          eq(schema.learnerMemberships.entityId, community.publicId),
          eq(schema.learnerMemberships.isIncludedInPlan, false),
        ),
      ),
    db
      .select({ schoolAccountId: schema.memberships.schoolAccountId })
      .from(schema.memberships)
      .where(
        and(
          eq(schema.memberships.schoolId, schoolId),
          inArray(schema.memberships.schoolAccountId, ids),
        ),
      ),
  ]);
  const active = new Set(
    accounts
      .filter((account) => account.status === "active")
      .map((account) => account.id),
  );
  const team = new Set(staff.map((row) => row.schoolAccountId));
  for (const id of ids) {
    const rows = memberships.filter((row) => row.schoolAccountId === id);
    const isActive = active.has(id);
    result.set(id, {
      member: isActive && rows.some((row) => row.status === "active"),
      team:
        isActive &&
        team.has(id) &&
        !(viewer && viewer.learnerId === id && viewer.authenticationMethod === "sso"),
      banned: rows.some((row) => banInForce(row, now)),
      muted: rows.some((row) => muteInForce(row, now)),
    });
  }
  return result;
}

const NOBODY: DirectMessageStanding = {
  member: false,
  team: false,
  banned: false,
  muted: false,
};

/** Who blocked whom among these pairs: `blocker:blocked` keys. */
async function blocksAmong(
  db: AppDb,
  schoolId: string,
  viewerId: string,
  otherIds: readonly string[],
): Promise<Set<string>> {
  if (otherIds.length === 0) return new Set();
  const others = [...new Set(otherIds)];
  const rows = await db
    .select({
      blocker: schema.communityMemberBlocks.blockerAccountId,
      blocked: schema.communityMemberBlocks.blockedAccountId,
    })
    .from(schema.communityMemberBlocks)
    .where(
      and(
        eq(schema.communityMemberBlocks.schoolId, schoolId),
        or(
          and(
            eq(schema.communityMemberBlocks.blockerAccountId, viewerId),
            inArray(schema.communityMemberBlocks.blockedAccountId, others),
          ),
          and(
            eq(schema.communityMemberBlocks.blockedAccountId, viewerId),
            inArray(schema.communityMemberBlocks.blockerAccountId, others),
          ),
        ),
      ),
    );
  return new Set(rows.map((row) => `${row.blocker}:${row.blocked}`));
}

/** The school's community, when it is launched with direct messages on. */
async function messagingCommunity(
  db: AppDb,
  schoolId: string,
): Promise<CommunityRow | null> {
  const community = await schoolCommunityRow(db, schoolId);
  if (!community || !community.enabled || !community.directMessagesEnabled) return null;
  return community;
}

/**
 * The community and the viewer's standing, when the viewer may read their
 * conversations: direct messages are on and they aren't banned.
 */
async function readerAccess(
  db: AppDb,
  viewer: DirectMessageViewer,
  now: Date,
): Promise<Result<{ community: CommunityRow; standing: DirectMessageStanding }>> {
  const community = await messagingCommunity(db, viewer.schoolId);
  if (!community) return forbidden("disabled");
  const standing =
    (
      await standings(db, viewer.schoolId, community, [viewer.learnerId], now, viewer)
    ).get(viewer.learnerId) ?? NOBODY;
  if (standing.banned) return forbidden("restricted");
  return { ok: true, value: { community, standing } };
}

async function viewerConversation(
  db: AppDb,
  viewer: DirectMessageViewer,
  community: CommunityRow,
  conversationPublicId: string,
): Promise<ConversationRow | null> {
  const [row] = await db
    .select()
    .from(schema.communityConversations)
    .where(
      and(
        eq(schema.communityConversations.schoolId, viewer.schoolId),
        eq(schema.communityConversations.communityId, community.id),
        eq(schema.communityConversations.publicId, conversationPublicId),
        or(
          eq(schema.communityConversations.firstAccountId, viewer.learnerId),
          eq(schema.communityConversations.secondAccountId, viewer.learnerId),
        ),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Unread messages from the other person, per conversation. */
async function unreadCounts(
  db: AppDb,
  viewerId: string,
  conversations: readonly ConversationRow[],
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (conversations.length === 0) return result;
  const conditions = conversations.map((conversation) => {
    const readAt = readAtOf(conversation, sideOf(conversation, viewerId));
    return and(
      eq(schema.communityDirectMessages.conversationId, conversation.id),
      readAt ? gt(schema.communityDirectMessages.createdAt, readAt) : undefined,
    )!;
  });
  const rows = await db
    .select({
      conversationId: schema.communityDirectMessages.conversationId,
      unread: count(),
    })
    .from(schema.communityDirectMessages)
    .where(
      and(
        ne(schema.communityDirectMessages.senderAccountId, viewerId),
        isNull(schema.communityDirectMessages.deletedAt),
        or(...conditions),
      ),
    )
    .groupBy(schema.communityDirectMessages.conversationId);
  for (const row of rows) result.set(row.conversationId, Number(row.unread));
  return result;
}

/** The latest message of each conversation that isn't removed. */
async function lastMessages(
  db: AppDb,
  conversationIds: readonly string[],
): Promise<Map<string, MessageRow>> {
  const result = new Map<string, MessageRow>();
  if (conversationIds.length === 0) return result;
  const rows = await db
    .selectDistinctOn([schema.communityDirectMessages.conversationId])
    .from(schema.communityDirectMessages)
    .where(
      and(
        inArray(schema.communityDirectMessages.conversationId, [...conversationIds]),
        isNull(schema.communityDirectMessages.deletedAt),
      ),
    )
    .orderBy(
      schema.communityDirectMessages.conversationId,
      desc(schema.communityDirectMessages.createdAt),
      desc(schema.communityDirectMessages.id),
    );
  for (const row of rows) result.set(row.conversationId, row);
  return result;
}

async function conversationDtos(
  db: AppDb,
  viewer: DirectMessageViewer,
  community: CommunityRow,
  viewerStanding: DirectMessageStanding,
  conversations: readonly ConversationRow[],
  now: Date,
): Promise<LearnerConversationDto[]> {
  if (conversations.length === 0) return [];
  const otherIds = conversations.map((conversation) =>
    otherAccountId(conversation, viewer.learnerId),
  );
  const [accounts, others, blocks, visible, unread, last] = await Promise.all([
    db
      .select({
        id: schema.schoolAccounts.id,
        publicId: schema.schoolAccounts.publicId,
        name: schema.schoolAccounts.displayName,
        avatar: schema.schoolAccounts.avatar,
      })
      .from(schema.schoolAccounts)
      .where(inArray(schema.schoolAccounts.id, otherIds)),
    standings(db, viewer.schoolId, community, otherIds, now),
    blocksAmong(db, viewer.schoolId, viewer.learnerId, otherIds),
    directoryProfilesVisibleTo(db, viewer, otherIds),
    unreadCounts(db, viewer.learnerId, conversations),
    lastMessages(
      db,
      conversations.map((conversation) => conversation.id),
    ),
  ]);
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  return conversations.flatMap((conversation) => {
    const otherId = otherAccountId(conversation, viewer.learnerId);
    const account = accountsById.get(otherId);
    if (!account) return [];
    const other = others.get(otherId) ?? NOBODY;
    const blockedByMe = blocks.has(`${viewer.learnerId}:${otherId}`);
    const reason = directMessageCannotSendReason({
      enabled: community.directMessagesEnabled,
      policy: community.directMessagesPolicy,
      sender: viewerStanding,
      recipient: other,
      blockedByMe,
      blockedByThem: blocks.has(`${otherId}:${viewer.learnerId}`),
    });
    const message = last.get(conversation.id);
    const avatar = account.avatar as { url?: unknown } | null;
    return [
      {
        id: conversation.publicId,
        member: {
          id: account.publicId,
          name: account.name,
          imageUrl: typeof avatar?.url === "string" ? avatar.url : null,
          team: other.team,
          profileVisible: visible.has(otherId),
        },
        lastMessage: message
          ? {
              preview: directMessagePreview(message.content),
              fromMe: message.senderAccountId === viewer.learnerId,
              createdAt: serializeDate(message.createdAt),
            }
          : null,
        unreadCount: unread.get(conversation.id) ?? 0,
        canSend: reason === null,
        cannotSendReason: reason,
        blockedByMe,
        lastMessageAt: conversation.lastMessageAt
          ? serializeDate(conversation.lastMessageAt)
          : null,
        createdAt: serializeDate(conversation.createdAt),
      },
    ];
  });
}

function messageDto(row: MessageRow, viewerId: string): LearnerDirectMessageDto {
  const removed = Boolean(row.deletedAt);
  return {
    id: row.publicId,
    fromMe: row.senderAccountId === viewerId,
    content: removed ? "" : row.content,
    removed,
    createdAt: serializeDate(row.createdAt),
  };
}

async function accountByPublicId(db: AppDb, schoolId: string, publicId: string) {
  const [row] = await db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, schoolId),
        eq(schema.schoolAccounts.publicId, publicId),
      ),
    )
    .limit(1);
  return row ?? null;
}

// ---------------------------------------------------------------------------
// Admin: settings
// ---------------------------------------------------------------------------

function settingsDto(community: CommunityRow): CommunityMessagingSettingsDto {
  return {
    communityId: community.publicId,
    enabled: community.directMessagesEnabled,
    whoCanMessage: community.directMessagesPolicy,
  };
}

async function adminCommunity(db: AppDb, schoolId: string, communityPublicId: string) {
  const [row] = await db
    .select()
    .from(schema.communities)
    .where(
      and(
        eq(schema.communities.schoolId, schoolId),
        eq(schema.communities.publicId, communityPublicId),
        isNull(schema.communities.deletedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function getCommunityMessagingSettings(
  db: AppDb,
  context: AdminContext,
  communityId: string,
): Promise<Result<CommunityMessagingSettingsDto>> {
  if (!context.tenantId || !context.permissions.has("communities:read"))
    return forbidden();
  const community = await adminCommunity(db, context.tenantId, communityId);
  if (!community) return notFound();
  return { ok: true, value: settingsDto(community) };
}

export async function updateCommunityMessagingSettings(
  db: AppDb,
  context: AdminContext,
  communityId: string,
  input: { enabled?: boolean; whoCanMessage?: DirectMessagePolicy },
  clock: Clock,
): Promise<Result<CommunityMessagingSettingsDto>> {
  if (!context.tenantId || !context.permissions.has("communities:write"))
    return forbidden();
  const schoolId = context.tenantId;
  const community = await adminCommunity(db, schoolId, communityId);
  if (!community) return notFound();
  const now = clock.now();
  const updates: Partial<typeof schema.communities.$inferInsert> = { updatedAt: now };
  if (input.enabled !== undefined) updates.directMessagesEnabled = input.enabled;
  if (input.whoCanMessage !== undefined)
    updates.directMessagesPolicy = input.whoCanMessage;
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(schema.communities)
      .set(updates)
      .where(
        and(
          eq(schema.communities.id, community.id),
          eq(schema.communities.schoolId, schoolId),
        ),
      )
      .returning();
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId,
      actorId: context.principalId,
      action: "community.messaging_updated",
      resourceType: "community",
      resourceId: community.publicId,
      requestId: context.requestId,
      createdAt: now,
    });
    return row!;
  });
  return { ok: true, value: settingsDto(updated) };
}

// ---------------------------------------------------------------------------
// Learner: conversations and messages
// ---------------------------------------------------------------------------

/** The learner's conversations with at least one message, latest first. */
export async function listLearnerConversations(
  db: AppDb,
  viewer: DirectMessageViewer,
  options: { cursor?: string; limit: number },
  clock: Clock,
): Promise<
  Result<{
    enabled: boolean;
    items: LearnerConversationDto[];
    nextCursor: string | null;
  }>
> {
  const cursor = options.cursor ? decodeDirectMessagesCursor(options.cursor) : null;
  if (options.cursor && !cursor) return invalid();
  const now = clock.now();
  const access = await readerAccess(db, viewer, now);
  if (!access.ok) {
    const reason = access.error.safeDetails?.reason;
    if (reason === "disabled") {
      return { ok: true, value: { enabled: false, items: [], nextCursor: null } };
    }
    return access;
  }
  const { community, standing } = access.value;
  const table = schema.communityConversations;
  const conditions = [
    eq(table.schoolId, viewer.schoolId),
    eq(table.communityId, community.id),
    or(
      eq(table.firstAccountId, viewer.learnerId),
      eq(table.secondAccountId, viewer.learnerId),
    )!,
    isNotNull(table.lastMessageAt),
  ];
  if (cursor) {
    conditions.push(
      or(
        lt(table.lastMessageAt, cursor.at),
        and(eq(table.lastMessageAt, cursor.at), lt(table.id, cursor.id)),
      )!,
    );
  }
  const rows = await db
    .select()
    .from(table)
    .where(and(...conditions))
    .orderBy(desc(table.lastMessageAt), desc(table.id))
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  const items = await conversationDtos(db, viewer, community, standing, page, now);
  const last = page.at(-1);
  return {
    ok: true,
    value: {
      enabled: standing.member || standing.team,
      items,
      nextCursor:
        rows.length > options.limit && last?.lastMessageAt
          ? encodeDirectMessagesCursor({ at: last.lastMessageAt, id: last.id })
          : null,
    },
  };
}

/** How many conversations have messages the learner hasn't read. */
export async function getLearnerUnreadMessages(
  db: AppDb,
  viewer: DirectMessageViewer,
  clock: Clock,
): Promise<Result<{ enabled: boolean; unread: number }>> {
  const access = await readerAccess(db, viewer, clock.now());
  if (!access.ok) return { ok: true, value: { enabled: false, unread: 0 } };
  const { community, standing } = access.value;
  const conversation = schema.communityConversations;
  const message = schema.communityDirectMessages;
  const me = viewer.learnerId;
  const [row] = await db
    .select({ unread: sql<number>`count(distinct ${conversation.id})` })
    .from(conversation)
    .innerJoin(message, eq(message.conversationId, conversation.id))
    .where(
      and(
        eq(conversation.schoolId, viewer.schoolId),
        eq(conversation.communityId, community.id),
        or(eq(conversation.firstAccountId, me), eq(conversation.secondAccountId, me)),
        ne(message.senderAccountId, me),
        isNull(message.deletedAt),
        sql`${message.createdAt} > coalesce(case when ${conversation.firstAccountId} = ${me} then ${conversation.firstReadAt} else ${conversation.secondReadAt} end, '-infinity'::timestamptz)`,
      ),
    );
  return {
    ok: true,
    value: {
      enabled: standing.member || standing.team,
      unread: Number(row?.unread ?? 0),
    },
  };
}

/**
 * Whether the viewer may start (or continue) a conversation with a school
 * account, for the Message button on a profile.
 */
export async function canMessageAccount(
  db: AppDb,
  viewer: DirectMessageViewer,
  accountId: string,
  clock: Clock,
): Promise<boolean> {
  if (accountId === viewer.learnerId) return false;
  const community = await messagingCommunity(db, viewer.schoolId);
  if (!community) return false;
  return (
    (await startCheck(db, viewer, community, accountId, clock.now())).reason === null
  );
}

/** `canMessageAccount` for a profile id (a school account's public id). */
export async function canMessageMember(
  db: AppDb,
  viewer: DirectMessageViewer,
  memberId: string,
  clock: Clock,
): Promise<boolean> {
  const target = await accountByPublicId(db, viewer.schoolId, memberId);
  return target ? canMessageAccount(db, viewer, target.id, clock) : false;
}

async function existingConversation(
  db: AppDb,
  community: CommunityRow,
  a: string,
  b: string,
): Promise<ConversationRow | null> {
  const [first, second] = conversationPair(a, b);
  const [row] = await db
    .select()
    .from(schema.communityConversations)
    .where(
      and(
        eq(schema.communityConversations.communityId, community.id),
        eq(schema.communityConversations.firstAccountId, first),
        eq(schema.communityConversations.secondAccountId, second),
      ),
    )
    .limit(1);
  return row ?? null;
}

async function startCheck(
  db: AppDb,
  viewer: DirectMessageViewer,
  community: CommunityRow,
  accountId: string,
  now: Date,
): Promise<{
  reason: DirectMessageCannotSendReason | null;
  standing: DirectMessageStanding;
  existing: ConversationRow | null;
}> {
  const [all, blocks, visible, existing] = await Promise.all([
    standings(
      db,
      viewer.schoolId,
      community,
      [viewer.learnerId, accountId],
      now,
      viewer,
    ),
    blocksAmong(db, viewer.schoolId, viewer.learnerId, [accountId]),
    directoryProfilesVisibleTo(db, viewer, [accountId]),
    existingConversation(db, community, viewer.learnerId, accountId),
  ]);
  const standing = all.get(viewer.learnerId) ?? NOBODY;
  const input = {
    enabled: community.directMessagesEnabled,
    policy: community.directMessagesPolicy,
    sender: standing,
    recipient: all.get(accountId) ?? NOBODY,
    blockedByMe: blocks.has(`${viewer.learnerId}:${accountId}`),
    blockedByThem: blocks.has(`${accountId}:${viewer.learnerId}`),
    recipientVisible: visible.has(accountId),
  };
  // A conversation that already has messages stays open whatever the directory says.
  const reason = existing?.lastMessageAt
    ? directMessageCannotSendReason(input)
    : directMessageCannotStartReason(input);
  return { reason, standing, existing };
}

/**
 * Opens the learner's conversation with a member: the existing one, or a new
 * empty one when they may message them. Nobody is told until a message is sent.
 */
export async function startLearnerConversation(
  db: AppDb,
  viewer: DirectMessageViewer,
  memberId: string,
  clock: Clock,
): Promise<Result<LearnerConversationDto>> {
  const now = clock.now();
  const access = await readerAccess(db, viewer, now);
  if (!access.ok) return access;
  const { community } = access.value;
  const target = await accountByPublicId(db, viewer.schoolId, memberId);
  if (!target) return notFound();
  if (target.id === viewer.learnerId) return invalid();
  const check = await startCheck(db, viewer, community, target.id, now);
  let conversation = check.existing;
  if (!conversation) {
    if (check.reason) return forbidden(check.reason);
    const [first, second] = conversationPair(viewer.learnerId, target.id);
    await db
      .insert(schema.communityConversations)
      .values({
        id: uuidv7(clock),
        publicId: createPublicId("cnv", clock),
        schoolId: viewer.schoolId,
        communityId: community.id,
        firstAccountId: first,
        secondAccountId: second,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();
    conversation = await existingConversation(
      db,
      community,
      viewer.learnerId,
      target.id,
    );
    if (!conversation) return notFound();
  }
  const [dto] = await conversationDtos(
    db,
    viewer,
    community,
    check.standing,
    [conversation],
    now,
  );
  return dto ? { ok: true, value: dto } : notFound();
}

export async function getLearnerConversation(
  db: AppDb,
  viewer: DirectMessageViewer,
  conversationId: string,
  clock: Clock,
): Promise<Result<LearnerConversationDto>> {
  const now = clock.now();
  const access = await readerAccess(db, viewer, now);
  if (!access.ok) return access;
  const { community, standing } = access.value;
  const conversation = await viewerConversation(db, viewer, community, conversationId);
  if (!conversation) return notFound();
  const [dto] = await conversationDtos(
    db,
    viewer,
    community,
    standing,
    [conversation],
    now,
  );
  return dto ? { ok: true, value: dto } : notFound();
}

/** Messages in one of the learner's conversations, newest first. */
export async function listLearnerDirectMessages(
  db: AppDb,
  viewer: DirectMessageViewer,
  conversationId: string,
  options: { cursor?: string; limit: number },
  clock: Clock,
): Promise<Result<{ items: LearnerDirectMessageDto[]; nextCursor: string | null }>> {
  const cursor = options.cursor ? decodeDirectMessagesCursor(options.cursor) : null;
  if (options.cursor && !cursor) return invalid();
  const access = await readerAccess(db, viewer, clock.now());
  if (!access.ok) return access;
  const conversation = await viewerConversation(
    db,
    viewer,
    access.value.community,
    conversationId,
  );
  if (!conversation) return notFound();
  const table = schema.communityDirectMessages;
  const conditions = [eq(table.conversationId, conversation.id)];
  if (cursor) {
    conditions.push(
      or(
        lt(table.createdAt, cursor.at),
        and(eq(table.createdAt, cursor.at), lt(table.id, cursor.id)),
      )!,
    );
  }
  const rows = await db
    .select()
    .from(table)
    .where(and(...conditions))
    .orderBy(desc(table.createdAt), desc(table.id))
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  const last = page.at(-1);
  return {
    ok: true,
    value: {
      items: page.map((row) => messageDto(row, viewer.learnerId)),
      nextCursor:
        rows.length > options.limit && last
          ? encodeDirectMessagesCursor({ at: last.createdAt, id: last.id })
          : null,
    },
  };
}

/** Sends a message, then tells the other person as their settings allow. */
export async function sendLearnerDirectMessage(
  db: AppDb,
  viewer: DirectMessageViewer,
  conversationId: string,
  input: { content: string },
  clock: Clock,
): Promise<Result<LearnerDirectMessageDto>> {
  const now = clock.now();
  const access = await readerAccess(db, viewer, now);
  if (!access.ok) return access;
  const { community } = access.value;
  const conversation = await viewerConversation(db, viewer, community, conversationId);
  if (!conversation) return notFound();
  const content = input.content.trim();
  if (!content || !directMessagePreview(content)) return invalid();
  if (!(await communityContentAccepted(db, viewer.schoolId, content))) return invalid();
  const recipientId = otherAccountId(conversation, viewer.learnerId);
  const [all, blocks] = await Promise.all([
    standings(
      db,
      viewer.schoolId,
      community,
      [viewer.learnerId, recipientId],
      now,
      viewer,
    ),
    blocksAmong(db, viewer.schoolId, viewer.learnerId, [recipientId]),
  ]);
  const reason = directMessageCannotSendReason({
    enabled: community.directMessagesEnabled,
    policy: community.directMessagesPolicy,
    sender: all.get(viewer.learnerId) ?? NOBODY,
    recipient: all.get(recipientId) ?? NOBODY,
    blockedByMe: blocks.has(`${viewer.learnerId}:${recipientId}`),
    blockedByThem: blocks.has(`${recipientId}:${viewer.learnerId}`),
  });
  if (reason) return forbidden(reason);
  const row: MessageRow = {
    id: uuidv7(clock),
    publicId: createPublicId("dmg", clock),
    schoolId: viewer.schoolId,
    conversationId: conversation.id,
    senderAccountId: viewer.learnerId,
    content,
    deletedAt: null,
    createdAt: now,
  };
  const mySide = sideOf(conversation, viewer.learnerId);
  await db.transaction(async (tx) => {
    await tx.insert(schema.communityDirectMessages).values(row);
    await tx
      .update(schema.communityConversations)
      .set({
        lastMessageAt: now,
        updatedAt: now,
        // Writing in a conversation means the sender has seen it.
        ...(mySide === "first" ? { firstReadAt: now } : { secondReadAt: now }),
      })
      .where(eq(schema.communityConversations.id, conversation.id));
  });
  await notifyDirectMessage(db, viewer, conversation, recipientId, clock);
  return { ok: true, value: messageDto(row, viewer.learnerId) };
}

async function notifyDirectMessage(
  db: AppDb,
  viewer: DirectMessageViewer,
  conversation: ConversationRow,
  recipientId: string,
  clock: Clock,
): Promise<void> {
  const now = clock.now();
  const side = sideOf(conversation, recipientId);
  const notifiedAt =
    side === "first" ? conversation.firstNotifiedAt : conversation.secondNotifiedAt;
  if (
    !shouldNotifyDirectMessage({
      readAt: readAtOf(conversation, side),
      notifiedAt,
      now,
    })
  ) {
    return;
  }
  // Claim the notice, so two messages sent at once notify only once.
  const notifiedColumn =
    side === "first"
      ? schema.communityConversations.firstNotifiedAt
      : schema.communityConversations.secondNotifiedAt;
  const claimed = await db
    .update(schema.communityConversations)
    .set(side === "first" ? { firstNotifiedAt: now } : { secondNotifiedAt: now })
    .where(
      and(
        eq(schema.communityConversations.id, conversation.id),
        notifiedAt ? eq(notifiedColumn, notifiedAt) : isNull(notifiedColumn),
      ),
    )
    .returning({ id: schema.communityConversations.id });
  if (claimed.length === 0) return;
  const [sender] = await db
    .select({ name: schema.schoolAccounts.displayName })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.id, viewer.learnerId))
    .limit(1);
  const href = `/dashboard/messages/${encodeURIComponent(conversation.publicId)}`;
  const [staff] = await db
    .select({ id: schema.memberships.id })
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.schoolId, viewer.schoolId),
        eq(schema.memberships.schoolAccountId, recipientId),
      ),
    )
    .limit(1);
  if (staff) {
    // The admin app has no messages view, so staff go to the conversation on the site.
    const siteUrl = await schoolSiteUrl(db, viewer.schoolId);
    const name = sender?.name.trim() || "A member";
    await createAdminNotification(
      db,
      { schoolId: viewer.schoolId, schoolAccountId: recipientId },
      {
        type: COMMUNITY_DIRECT_MESSAGE_NOTIFICATION_TYPE,
        title: "New direct message",
        body: `${name} sent you a direct message in the community.`,
        href: siteUrl ? `${siteUrl}${href}` : null,
      },
      clock,
    );
    return;
  }
  const { t } = await schoolLearnerTranslator(db, viewer.schoolId);
  const name = sender?.name.trim();
  await createLearnerNotification(
    db,
    { schoolId: viewer.schoolId, schoolAccountId: recipientId },
    {
      type: COMMUNITY_DIRECT_MESSAGE_NOTIFICATION_TYPE,
      title: t("emails.learnerNotifications.directMessageTitle"),
      body: name
        ? t("emails.learnerNotifications.directMessageBody", { name })
        : t("emails.learnerNotifications.directMessageBodyNoName"),
      href,
    },
    clock,
  );
}

export async function markLearnerConversationRead(
  db: AppDb,
  viewer: DirectMessageViewer,
  conversationId: string,
  clock: Clock,
): Promise<Result<{ unreadCount: 0 }>> {
  const now = clock.now();
  const access = await readerAccess(db, viewer, now);
  if (!access.ok) return access;
  const conversation = await viewerConversation(
    db,
    viewer,
    access.value.community,
    conversationId,
  );
  if (!conversation) return notFound();
  await db
    .update(schema.communityConversations)
    .set(
      sideOf(conversation, viewer.learnerId) === "first"
        ? { firstReadAt: now }
        : { secondReadAt: now },
    )
    .where(eq(schema.communityConversations.id, conversation.id));
  return { ok: true, value: { unreadCount: 0 } };
}

/**
 * Reports a message the learner received to the community's moderators. The
 * report carries only that message; the rest of the conversation stays private.
 */
export async function reportLearnerDirectMessage(
  db: AppDb,
  viewer: DirectMessageViewer,
  messageId: string,
  input: { reason: string },
  clock: Clock,
): Promise<Result<{ reported: true }>> {
  const now = clock.now();
  const access = await readerAccess(db, viewer, now);
  if (!access.ok) return access;
  const { community } = access.value;
  const reason = input.reason.trim();
  if (!reason) return invalid();
  const [found] = await db
    .select({ message: schema.communityDirectMessages })
    .from(schema.communityDirectMessages)
    .innerJoin(
      schema.communityConversations,
      eq(
        schema.communityConversations.id,
        schema.communityDirectMessages.conversationId,
      ),
    )
    .where(
      and(
        eq(schema.communityDirectMessages.schoolId, viewer.schoolId),
        eq(schema.communityDirectMessages.publicId, messageId),
        eq(schema.communityConversations.communityId, community.id),
        or(
          eq(schema.communityConversations.firstAccountId, viewer.learnerId),
          eq(schema.communityConversations.secondAccountId, viewer.learnerId),
        ),
      ),
    )
    .limit(1);
  const message = found?.message;
  // Only a message the learner received, and that is still there, can be reported.
  if (!message || message.deletedAt || message.senderAccountId === viewer.learnerId) {
    return notFound();
  }
  try {
    await db.insert(schema.communityReports).values({
      id: uuidv7(clock),
      publicId: createPublicId("rpt", clock),
      schoolId: viewer.schoolId,
      communityId: community.id,
      contentType: "message",
      contentId: message.id,
      contentParentId: null,
      schoolAccountId: viewer.learnerId,
      reason,
      status: "pending",
      rejectionReason: null,
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    if (isUniqueViolation(error, "community_reports_account_uidx")) {
      return {
        ok: false,
        error: createPlatformError("conflict", {
          safeDetails: { reason: "report_exists" },
        }),
      };
    }
    throw error;
  }
  await notifyCommunityContentReported(
    db,
    {
      schoolId: viewer.schoolId,
      communityName: community.name,
      reporterAccountId: viewer.learnerId,
      contentType: "message",
      postId: null,
      reason,
    },
    clock,
  );
  return { ok: true, value: { reported: true } };
}

/** Blocks a member: neither can message the other until the learner unblocks. */
export async function blockLearnerMember(
  db: AppDb,
  viewer: DirectMessageViewer,
  memberId: string,
  clock: Clock,
): Promise<Result<{ blocked: true }>> {
  const target = await accountByPublicId(db, viewer.schoolId, memberId);
  if (!target) return notFound();
  if (target.id === viewer.learnerId) return invalid();
  await db
    .insert(schema.communityMemberBlocks)
    .values({
      id: uuidv7(clock),
      schoolId: viewer.schoolId,
      blockerAccountId: viewer.learnerId,
      blockedAccountId: target.id,
      createdAt: clock.now(),
    })
    .onConflictDoNothing();
  return { ok: true, value: { blocked: true } };
}

export async function unblockLearnerMember(
  db: AppDb,
  viewer: DirectMessageViewer,
  memberId: string,
): Promise<Result<{ blocked: false }>> {
  const target = await accountByPublicId(db, viewer.schoolId, memberId);
  if (!target) return notFound();
  await db
    .delete(schema.communityMemberBlocks)
    .where(
      and(
        eq(schema.communityMemberBlocks.blockerAccountId, viewer.learnerId),
        eq(schema.communityMemberBlocks.blockedAccountId, target.id),
      ),
    );
  return { ok: true, value: { blocked: false } };
}
