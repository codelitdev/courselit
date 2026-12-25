import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  type PlatformRequestContext,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import {
  type CommunityLearnerViewer,
  type CommunityMembershipDto,
  communityActorMap,
  membershipToDto,
} from "./communities.js";
import { activeCommunitySubscriptions } from "./community-billing.js";
import { removeCommunityContent } from "./community-content-removal.js";
import { communityEmailDigest } from "./community-moderation.js";
import * as schema from "./db/schema/index.js";
import type { CommunityModerationAction } from "./db/schema/index.js";
import { banInForce, muteInForce } from "./learner-memberships.js";
import { queueMembershipContactSync } from "./membership-events.js";
import { type CourseLitPermission, parsePermissions } from "./permissions.js";
import type { AppDb } from "./types.js";

type AdminContext = PlatformRequestContext<string, string, CourseLitPermission>;
type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

/** Who is acting: a team member in the admin app, or someone on the learner site. */
export type CommunityModerator =
  | { kind: "admin"; context: AdminContext }
  | { kind: "learner"; viewer: CommunityLearnerViewer; requestId: string };

export type CommunityModerationInput = {
  action: "ban" | "unban" | "mute" | "unmute" | "remove_content";
  /** Ban: suspend for this many days instead of banning for good. Mute: mute for this many days. */
  days?: number | null;
  reason?: string | null;
  /** Ban only: also remove all the member's posts and comments in the community. */
  removeContent?: boolean;
};

export type CommunityModerationResultDto = {
  membership: CommunityMembershipDto;
  removedPosts: number;
  removedComments: number;
  /**
   * The member still has an active subscription to the community. Moderation
   * never touches billing: the school stops it where subscriptions are managed.
   */
  billingContinues: boolean;
};

export type CommunityModerationEventDto = {
  id: string;
  action: CommunityModerationAction;
  reason: string | null;
  expiresAt: string | null;
  removedPosts: number;
  removedComments: number;
  /** Null once the acting person's account is gone. */
  actor: { kind: "admin" | "moderator"; name: string } | null;
  createdAt: string;
};

const DAY_MS = 24 * 60 * 60 * 1000;

function failure(
  code: "forbidden" | "not_found" | "conflict" | "validation_failed",
  reason?: string,
): Result<never> {
  return {
    ok: false,
    error: createPlatformError(code, reason ? { safeDetails: { reason } } : undefined),
  };
}

type Target = {
  membership: typeof schema.learnerMemberships.$inferSelect;
  community: { id: string; publicId: string };
  account: { id: string; publicId: string; email: string };
};

async function loadTarget(
  db: AppDb,
  schoolId: string,
  by: { membershipPublicId: string } | { communityPublicId: string; accountPublicId: string },
): Promise<Target | null> {
  const conditions = [
    eq(schema.learnerMemberships.schoolId, schoolId),
    eq(schema.learnerMemberships.entityType, "community"),
    eq(schema.learnerMemberships.isIncludedInPlan, false),
  ];
  if ("membershipPublicId" in by) {
    conditions.push(eq(schema.learnerMemberships.publicId, by.membershipPublicId));
  } else {
    conditions.push(
      eq(schema.learnerMemberships.entityId, by.communityPublicId),
      eq(schema.schoolAccounts.publicId, by.accountPublicId),
    );
  }
  const [row] = await db
    .select({
      membership: schema.learnerMemberships,
      communityId: schema.communities.id,
      communityPublicId: schema.communities.publicId,
      accountId: schema.schoolAccounts.id,
      accountPublicId: schema.schoolAccounts.publicId,
      accountEmail: schema.schoolAccounts.email,
    })
    .from(schema.learnerMemberships)
    .innerJoin(
      schema.communities,
      and(
        eq(schema.communities.publicId, schema.learnerMemberships.entityId),
        eq(schema.communities.schoolId, schema.learnerMemberships.schoolId),
        isNull(schema.communities.deletedAt),
      ),
    )
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.learnerMemberships.schoolAccountId),
    )
    .where(and(...conditions))
    .limit(1);
  if (!row) return null;
  return {
    membership: row.membership,
    community: { id: row.communityId, publicId: row.communityPublicId },
    account: { id: row.accountId, publicId: row.accountPublicId, email: row.accountEmail },
  };
}

async function staffRow(db: AppDb, schoolId: string, schoolAccountId: string) {
  const [row] = await db
    .select({
      isOwner: schema.memberships.isOwner,
      permissions: schema.memberships.permissions,
    })
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.schoolId, schoolId),
        eq(schema.memberships.schoolAccountId, schoolAccountId),
      ),
    )
    .limit(1);
  return row ?? null;
}

type Actor = {
  /** Team members act on anyone but the owner; community moderators only on plain members. */
  level: "team" | "moderator";
  schoolId: string;
  userId: string | null;
  schoolAccountId: string | null;
  /** What the school's audit log records as the actor. */
  auditActorId: string;
  requestId: string;
};

/** Who may moderate, and how far their reach goes; null when they may not. */
export async function resolveCommunityModerator(
  db: AppDb,
  moderator: CommunityModerator,
  communityPublicId: string,
): Promise<Actor | null> {
  if (moderator.kind === "admin") {
    const { context } = moderator;
    if (!context.tenantId || !context.permissions.has("communities:moderate")) return null;
    const [own] = await db
      .select({ id: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, context.tenantId),
          eq(schema.schoolAccounts.userId, context.principalId),
        ),
      )
      .limit(1);
    return {
      level: "team",
      schoolId: context.tenantId,
      userId: context.principalId,
      schoolAccountId: own?.id ?? null,
      auditActorId: context.principalId,
      requestId: context.requestId,
    };
  }
  const { viewer } = moderator;
  // An SSO session never carries team powers (see `staffSpaceIds`).
  const staff =
    viewer.authenticationMethod === "sso"
      ? null
      : await staffRow(db, viewer.schoolId, viewer.learnerId);
  if (
    staff &&
    (staff.isOwner || parsePermissions(staff.permissions).has("communities:moderate"))
  ) {
    return {
      level: "team",
      schoolId: viewer.schoolId,
      // Recorded by school account, never the platform user behind it, like
      // every other action taken from the school's website.
      userId: null,
      schoolAccountId: viewer.learnerId,
      auditActorId: viewer.learnerPublicId,
      requestId: moderator.requestId,
    };
  }
  const [membership] = await db
    .select({
      status: schema.learnerMemberships.status,
      role: schema.learnerMemberships.role,
    })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, viewer.schoolId),
        eq(schema.learnerMemberships.schoolAccountId, viewer.learnerId),
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.entityId, communityPublicId),
        eq(schema.learnerMemberships.isIncludedInPlan, false),
      ),
    )
    .limit(1);
  if (membership?.status !== "active" || membership.role !== "moderate") return null;
  return {
    level: "moderator",
    schoolId: viewer.schoolId,
    userId: null,
    schoolAccountId: viewer.learnerId,
    auditActorId: viewer.learnerPublicId,
    requestId: moderator.requestId,
  };
}

/**
 * The permission matrix: nobody acts on the owner or on themselves; a
 * community moderator acts only on members who are neither on the school's
 * team nor moderators themselves.
 */
async function checkReach(
  db: AppDb,
  actor: Actor,
  target: Target,
): Promise<Result<{ isOwner: boolean }>> {
  if (actor.schoolAccountId && actor.schoolAccountId === target.account.id) {
    return failure("conflict", "cannot_moderate_self");
  }
  const staff = await staffRow(db, actor.schoolId, target.account.id);
  if (staff?.isOwner) return failure("forbidden", "cannot_moderate_owner");
  if (actor.level === "moderator") {
    if (staff) return failure("forbidden", "cannot_moderate_team_member");
    if (target.membership.role === "moderate") {
      return failure("forbidden", "cannot_moderate_moderator");
    }
  }
  return { ok: true, value: { isOwner: false } };
}

function cleanReason(reason: string | null | undefined): string | null {
  return reason?.trim().slice(0, 2_000) || null;
}

function validDays(days: number | null | undefined): number | null | "invalid" {
  if (days === undefined || days === null) return null;
  if (!Number.isInteger(days) || days < 1 || days > 3_650) return "invalid";
  return days;
}

const AUDIT_ACTIONS: Record<CommunityModerationAction, string> = {
  banned: "community.member_banned",
  suspended: "community.member_suspended",
  unbanned: "community.member_unbanned",
  muted: "community.member_muted",
  unmuted: "community.member_unmuted",
  content_removed: "community.member_content_removed",
};

async function recordAction(
  db: AppDb,
  actor: Actor,
  target: Target,
  entry: {
    action: CommunityModerationAction;
    reason: string | null;
    expiresAt?: Date | null;
    removedPosts?: number;
    removedComments?: number;
  },
  clock: Clock,
) {
  const now = clock.now();
  await db.insert(schema.communityModerationActions).values({
    id: uuidv7(clock),
    publicId: createPublicId("cma", clock),
    schoolId: actor.schoolId,
    communityId: target.community.id,
    membershipId: target.membership.id,
    schoolAccountId: target.account.id,
    action: entry.action,
    reason: entry.reason,
    expiresAt: entry.expiresAt ?? null,
    removedPosts: entry.removedPosts ?? 0,
    removedComments: entry.removedComments ?? 0,
    actorUserId: actor.userId,
    actorSchoolAccountId: actor.schoolAccountId,
    createdAt: now,
  });
  await db.insert(schema.auditEvents).values({
    id: uuidv7(clock),
    schoolId: actor.schoolId,
    actorId: actor.auditActorId,
    action: AUDIT_ACTIONS[entry.action],
    resourceType: "community_membership",
    resourceId: target.membership.publicId,
    requestId: actor.requestId,
    createdAt: now,
  });
}

/** Soft-delete every live post and comment the member wrote in the community. */
async function removeAllContent(db: AppDb, actor: Actor, target: Target, now: Date) {
  const [posts, comments] = await Promise.all([
    db
      .select({ id: schema.communityPosts.id })
      .from(schema.communityPosts)
      .where(
        and(
          eq(schema.communityPosts.schoolId, actor.schoolId),
          eq(schema.communityPosts.communityId, target.community.id),
          eq(schema.communityPosts.schoolAccountId, target.account.id),
          isNull(schema.communityPosts.deletedAt),
        ),
      ),
    db
      .select({ id: schema.communityComments.id })
      .from(schema.communityComments)
      .where(
        and(
          eq(schema.communityComments.schoolId, actor.schoolId),
          eq(schema.communityComments.communityId, target.community.id),
          eq(schema.communityComments.schoolAccountId, target.account.id),
          isNull(schema.communityComments.deletedAt),
        ),
      ),
  ]);
  return removeCommunityContent(
    db,
    actor.schoolId,
    { postIds: posts.map((row) => row.id), commentIds: comments.map((row) => row.id) },
    now,
  );
}

async function moderate(
  db: AppDb,
  actor: Actor,
  target: Target,
  input: CommunityModerationInput,
  clock: Clock,
): Promise<Result<CommunityModerationResultDto>> {
  const reach = await checkReach(db, actor, target);
  if (!reach.ok) return reach;
  const days = validDays(input.days);
  if (days === "invalid") return failure("validation_failed", "invalid_days");
  const reason = cleanReason(input.reason);
  const now = clock.now();
  const until = days ? new Date(now.getTime() + days * DAY_MS) : null;
  const existing = target.membership;
  let next = existing;
  let removed = { posts: 0, comments: 0 };

  if (input.action === "unban" && !banInForce(existing, now)) {
    return failure("conflict", "member_not_banned");
  }
  if (input.action === "unmute" && !muteInForce(existing, now)) {
    return failure("conflict", "member_not_muted");
  }

  await db.transaction(async (tx) => {
    const txDb = tx as unknown as AppDb;
    if (input.action === "ban") {
      const changes = {
        status: "banned" as const,
        bannedUntil: until,
        statusBeforeBan:
          existing.status === "banned"
            ? (existing.statusBeforeBan ?? "active")
            : existing.status,
        updatedAt: now,
      };
      await tx
        .update(schema.learnerMemberships)
        .set(changes)
        .where(eq(schema.learnerMemberships.id, existing.id));
      next = { ...existing, ...changes };
      const digest = communityEmailDigest(actor.schoolId, target.account.email);
      await tx
        .insert(schema.communityEmailBans)
        .values({
          id: uuidv7(clock),
          schoolId: actor.schoolId,
          communityId: target.community.id,
          emailDigest: digest,
          bannedUntil: until,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [schema.communityEmailBans.communityId, schema.communityEmailBans.emailDigest],
          set: { bannedUntil: until, updatedAt: now },
        });
      if (input.removeContent) removed = await removeAllContent(txDb, actor, target, now);
      await recordAction(
        txDb,
        actor,
        target,
        {
          action: until ? "suspended" : "banned",
          reason,
          expiresAt: until,
          removedPosts: removed.posts,
          removedComments: removed.comments,
        },
        clock,
      );
    } else if (input.action === "unban") {
      const changes = {
        status: existing.statusBeforeBan ?? "active",
        bannedUntil: null,
        statusBeforeBan: null,
        updatedAt: now,
      };
      await tx
        .update(schema.learnerMemberships)
        .set(changes)
        .where(eq(schema.learnerMemberships.id, existing.id));
      next = { ...existing, ...changes };
      await tx
        .delete(schema.communityEmailBans)
        .where(
          and(
            eq(schema.communityEmailBans.communityId, target.community.id),
            eq(
              schema.communityEmailBans.emailDigest,
              communityEmailDigest(actor.schoolId, target.account.email),
            ),
          ),
        );
      await recordAction(txDb, actor, target, { action: "unbanned", reason }, clock);
    } else if (input.action === "mute") {
      const changes = { mutedAt: now, mutedUntil: until, updatedAt: now };
      await tx
        .update(schema.learnerMemberships)
        .set(changes)
        .where(eq(schema.learnerMemberships.id, existing.id));
      next = { ...existing, ...changes };
      await recordAction(
        txDb,
        actor,
        target,
        { action: "muted", reason, expiresAt: until },
        clock,
      );
    } else if (input.action === "unmute") {
      const changes = { mutedAt: null, mutedUntil: null, updatedAt: now };
      await tx
        .update(schema.learnerMemberships)
        .set(changes)
        .where(eq(schema.learnerMemberships.id, existing.id));
      next = { ...existing, ...changes };
      await recordAction(txDb, actor, target, { action: "unmuted", reason }, clock);
    } else {
      removed = await removeAllContent(txDb, actor, target, now);
      await recordAction(
        txDb,
        actor,
        target,
        {
          action: "content_removed",
          reason,
          removedPosts: removed.posts,
          removedComments: removed.comments,
        },
        clock,
      );
    }
    await queueMembershipContactSync(txDb, {
      membership: existing,
      previousStatus: existing.status,
      nextStatus: next.status,
      clock,
    });
  });

  const [members, subscriptions] = await Promise.all([
    communityActorMap(db, [target.account.id], { includeEmail: actor.level === "team" }),
    activeCommunitySubscriptions(db, {
      schoolId: actor.schoolId,
      communityId: target.community.id,
      schoolAccountId: target.account.id,
    }),
  ]);
  return {
    ok: true,
    value: {
      membership: membershipToDto(
        next,
        target.account.publicId,
        target.community.publicId,
        members.get(target.account.id) ?? null,
        reach.value.isOwner,
      ),
      removedPosts: removed.posts,
      removedComments: removed.comments,
      billingContinues: subscriptions.length > 0,
    },
  };
}

/** Ban, suspend, mute, lift either, or remove a member's content, from the admin app (by membership id). */
export async function moderateCommunityMembership(
  db: AppDb,
  context: AdminContext,
  membershipPublicId: string,
  input: CommunityModerationInput,
  clock: Clock,
): Promise<Result<CommunityModerationResultDto>> {
  if (!context.tenantId || !context.permissions.has("communities:moderate")) {
    return failure("forbidden");
  }
  const target = await loadTarget(db, context.tenantId, { membershipPublicId });
  if (!target) return failure("not_found");
  const actor = await resolveCommunityModerator(
    db,
    { kind: "admin", context },
    target.community.publicId,
  );
  if (!actor) return failure("forbidden");
  return moderate(db, actor, target, input, clock);
}

/**
 * The same actions from the learner site, for community moderators and team
 * members there: the member is named by their profile id (school account
 * public id), as on posts and comments.
 */
export async function moderateLearnerCommunityMember(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  requestId: string,
  communityPublicId: string,
  memberProfileId: string,
  input: CommunityModerationInput,
  clock: Clock,
): Promise<Result<CommunityModerationResultDto>> {
  const actor = await resolveCommunityModerator(
    db,
    { kind: "learner", viewer, requestId },
    communityPublicId,
  );
  if (!actor) return failure("forbidden");
  const target = await loadTarget(db, viewer.schoolId, {
    communityPublicId,
    accountPublicId: memberProfileId,
  });
  if (!target) return failure("not_found");
  return moderate(db, actor, target, input, clock);
}

/** A member's moderation history, newest first. */
export async function listCommunityMemberModeration(
  db: AppDb,
  context: AdminContext,
  membershipPublicId: string,
): Promise<Result<{ items: CommunityModerationEventDto[] }>> {
  if (!context.tenantId || !context.permissions.has("communities:moderate")) {
    return failure("forbidden");
  }
  const target = await loadTarget(db, context.tenantId, { membershipPublicId });
  if (!target) return failure("not_found");
  const rows = await db
    .select()
    .from(schema.communityModerationActions)
    .where(
      and(
        eq(schema.communityModerationActions.schoolId, context.tenantId),
        eq(schema.communityModerationActions.membershipId, target.membership.id),
      ),
    )
    .orderBy(
      desc(schema.communityModerationActions.createdAt),
      desc(schema.communityModerationActions.id),
    )
    .limit(200);
  const userIds = [
    ...new Set(rows.map((row) => row.actorUserId).filter((id): id is string => Boolean(id))),
  ];
  const accountIds = [
    ...new Set(
      rows
        .filter((row) => !row.actorUserId)
        .map((row) => row.actorSchoolAccountId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const [users, accounts] = await Promise.all([
    userIds.length
      ? db
          .select({ id: schema.user.id, name: schema.user.name, email: schema.user.email })
          .from(schema.user)
          .where(inArray(schema.user.id, userIds))
      : [],
    accountIds.length
      ? db
          .select({
            id: schema.schoolAccounts.id,
            name: schema.schoolAccounts.displayName,
          })
          .from(schema.schoolAccounts)
          .where(inArray(schema.schoolAccounts.id, accountIds))
      : [],
  ]);
  const userNames = new Map(users.map((row) => [row.id, row.name || row.email]));
  const accountNames = new Map(accounts.map((row) => [row.id, row.name]));
  return {
    ok: true,
    value: {
      items: rows.map((row) => {
        const actor = row.actorUserId
          ? userNames.has(row.actorUserId)
            ? { kind: "admin" as const, name: userNames.get(row.actorUserId)! }
            : null
          : row.actorSchoolAccountId && accountNames.has(row.actorSchoolAccountId)
            ? { kind: "moderator" as const, name: accountNames.get(row.actorSchoolAccountId)! }
            : null;
        return {
          id: row.publicId,
          action: row.action,
          reason: row.reason,
          expiresAt: row.expiresAt ? serializeDate(row.expiresAt) : null,
          removedPosts: row.removedPosts,
          removedComments: row.removedComments,
          actor,
          createdAt: serializeDate(row.createdAt),
        };
      }),
    },
  };
}
