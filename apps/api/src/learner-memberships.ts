import { type Clock, createPublicId, uuidv7 } from "@codelitdev/platform";
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  queueMembershipContactSync,
  queueMembershipEvents,
} from "./membership-events.js";
import {
  autoFollowCommunitySpaces,
  autoFollowForMembershipChange,
} from "./space-auto-follow.js";
import { getPurchasePaymentProvider, type PaymentProvider } from "./payments.js";
import type { AppDb } from "./types.js";

export type LearnerMembershipStatus =
  | "active"
  | "payment_failed"
  | "expired"
  | "pending"
  | "rejected"
  | "paused"
  /** Community moderation: banned or suspended (see `bannedUntil`). */
  | "banned";

/** A status a membership can hold under a ban, and return to when it's lifted. */
export type UnbannedMembershipStatus = Exclude<LearnerMembershipStatus, "banned">;

/**
 * Whether a community ban (or suspension) is in force now. An expired
 * suspension still reads `banned` until `liftExpiredCommunityBans` restores it.
 */
export function banInForce(
  row: Pick<LearnerMembershipRow, "status" | "bannedUntil">,
  now: Date,
): boolean {
  return row.status === "banned" && (!row.bannedUntil || row.bannedUntil > now);
}

/** Whether a member is muted now (read-only: no posts, comments or reactions). */
export function muteInForce(
  row: Pick<LearnerMembershipRow, "mutedAt" | "mutedUntil">,
  now: Date,
): boolean {
  return Boolean(row.mutedAt) && (!row.mutedUntil || row.mutedUntil > now);
}

export type LearnerMembershipEntityType = "product" | "community";

export type LearnerMembershipRow = typeof schema.learnerMemberships.$inferSelect;

type MembershipInput = {
  schoolId: string;
  schoolAccountId?: string;
  learnerId?: string;
  entityType: LearnerMembershipEntityType;
  entityId: string;
  paymentPlanId?: string | null;
  status: UnbannedMembershipStatus;
  role?: "comment" | "post" | "moderate" | null;
  subscriptionId?: string | null;
  subscriptionMethod?: string | null;
  joiningReason?: string;
  rejectionReason?: string | null;
  sessionId?: string | null;
  /**
   * When a new request began, if not now: a payment that opens one passes the
   * time it is recorded at, so it counts as this request's payment.
   */
  requestedAt?: Date;
  isIncludedInPlan?: boolean;
  parentMembershipId?: string | null;
};

function parentCondition(parentMembershipId: string | null | undefined) {
  return parentMembershipId
    ? eq(schema.learnerMemberships.parentMembershipId, parentMembershipId)
    : isNull(schema.learnerMemberships.parentMembershipId);
}

/** Find a membership by its durable learner/entity relationship. */
export async function findLearnerMembership(
  db: AppDb,
  input: Pick<
    MembershipInput,
    "schoolId" | "schoolAccountId" | "learnerId" | "entityType" | "entityId"
  > & {
    isIncludedInPlan?: boolean;
    parentMembershipId?: string | null;
  },
): Promise<LearnerMembershipRow | null> {
  const accountId = input.schoolAccountId ?? input.learnerId!;
  const rows = await db
    .select()
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, input.schoolId),
        eq(schema.learnerMemberships.schoolAccountId, accountId),
        eq(schema.learnerMemberships.entityType, input.entityType),
        eq(schema.learnerMemberships.entityId, input.entityId),
        eq(schema.learnerMemberships.isIncludedInPlan, input.isIncludedInPlan ?? false),
        parentCondition(input.parentMembershipId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export type MembershipWriteOptions = {
  /**
   * Skip the mailing events (`queueMembershipEvents`). Set for rows the
   * system adds or revokes on its own, such as a newly published product
   * reaching all-products plan members or a plan edit reconciling its
   * members, so only a learner's own action (joining, approval, buying)
   * starts sequences.
   */
  silent?: boolean;
  /**
   * Don't email the community's welcome message when the membership becomes
   * active; the caller delivers it another way (see `inviteCommunityMember`).
   */
  skipWelcomeEmail?: boolean;
};

/**
 * Follows the community's auto-follow spaces when a write lets a member in, or
 * moves them to a plan that opens more spaces (see space-auto-follow.ts). It
 * runs for silent writes too: following isn't a mailing event.
 */
async function applyAutoFollow(
  db: AppDb,
  previous: Pick<LearnerMembershipRow, "status" | "paymentPlanId"> | null,
  next: Pick<
    LearnerMembershipRow,
    | "schoolId"
    | "entityType"
    | "entityId"
    | "isIncludedInPlan"
    | "status"
    | "schoolAccountId"
    | "paymentPlanId"
  >,
  clock: Clock,
): Promise<void> {
  const member = autoFollowForMembershipChange(previous, next);
  if (!member) return;
  await autoFollowCommunitySpaces(
    db,
    { schoolId: next.schoolId, communityPublicId: next.entityId, members: [member] },
    clock,
  );
}

/** Create or update one relationship, keeping checkout retries idempotent. */
export async function upsertLearnerMembership(
  db: AppDb,
  input: MembershipInput,
  clock: Clock,
  options: MembershipWriteOptions = {},
): Promise<LearnerMembershipRow> {
  const included = input.isIncludedInPlan ?? false;
  const existing = await findLearnerMembership(db, {
    ...input,
    isIncludedInPlan: included,
  });
  const now = clock.now();
  const values = {
    paymentPlanId:
      input.paymentPlanId !== undefined
        ? input.paymentPlanId
        : (existing?.paymentPlanId ?? null),
    status: input.status,
    role: input.role !== undefined ? input.role : (existing?.role ?? null),
    subscriptionId:
      input.subscriptionId !== undefined
        ? input.subscriptionId
        : (existing?.subscriptionId ?? null),
    subscriptionMethod:
      input.subscriptionMethod !== undefined
        ? input.subscriptionMethod
        : (existing?.subscriptionMethod ?? null),
    joiningReason: input.joiningReason ?? existing?.joiningReason ?? "",
    rejectionReason:
      input.rejectionReason !== undefined
        ? input.rejectionReason
        : (existing?.rejectionReason ?? null),
    sessionId:
      input.sessionId !== undefined ? input.sessionId : (existing?.sessionId ?? null),
    isIncludedInPlan: included,
    parentMembershipId: input.parentMembershipId ?? null,
    requestedAt:
      input.status === "pending" && existing?.status !== "pending"
        ? (input.requestedAt ?? now)
        : (existing?.requestedAt ?? null),
    updatedAt: now,
  };
  if (existing && banInForce(existing, now)) {
    // A banned or suspended member stays out whatever a checkout, invite or
    // payment event says. Billing details are still recorded, and the status
    // asked for is what the membership returns to when the ban is lifted.
    const held = {
      ...values,
      status: "banned" as const,
      statusBeforeBan: input.status,
      role: existing.role,
    };
    await db
      .update(schema.learnerMemberships)
      .set(held)
      .where(eq(schema.learnerMemberships.id, existing.id));
    return { ...existing, ...held };
  }
  if (existing) {
    const lifted =
      existing.status === "banned" ? { bannedUntil: null, statusBeforeBan: null } : {};
    await db
      .update(schema.learnerMemberships)
      .set({ ...values, ...lifted })
      .where(eq(schema.learnerMemberships.id, existing.id));
    const updated = { ...existing, ...values, ...lifted };
    await applyAutoFollow(db, existing, updated, clock);
    if (options.silent) {
      await queueMembershipContactSync(db, {
        membership: updated,
        previousStatus: existing.status,
        nextStatus: updated.status,
        clock,
      });
      return updated;
    }
    await queueMembershipEvents(db, {
      membership: updated,
      previousStatus: existing.status,
      nextStatus: updated.status,
      clock,
      skipWelcomeEmail: options.skipWelcomeEmail,
    });
    return updated;
  }
  const accountId = input.schoolAccountId ?? input.learnerId!;
  const row = {
    id: uuidv7(clock),
    publicId: createPublicId("lrm", clock),
    schoolId: input.schoolId,
    schoolAccountId: accountId,
    entityType: input.entityType,
    entityId: input.entityId,
    ...values,
    bannedUntil: null,
    statusBeforeBan: null,
    mutedAt: null,
    mutedUntil: null,
    welcomeEmailSentAt: null,
    welcomeSeenAt: null,
    onboardingDismissedAt: null,
    createdAt: now,
  } satisfies typeof schema.learnerMemberships.$inferInsert;
  await db.insert(schema.learnerMemberships).values(row);
  await applyAutoFollow(db, null, row, clock);
  if (options.silent) {
    await queueMembershipContactSync(db, {
      membership: row,
      previousStatus: null,
      nextStatus: row.status,
      clock,
    });
    return row;
  }
  await queueMembershipEvents(db, {
    membership: row,
    previousStatus: null,
    nextStatus: row.status,
    clock,
    skipWelcomeEmail: options.skipWelcomeEmail,
  });
  return row;
}

export async function activeProductMembership(
  db: AppDb,
  input: {
    schoolId: string;
    schoolAccountId?: string;
    learnerId?: string;
    productPublicId: string;
  },
): Promise<LearnerMembershipRow | null> {
  const accountId = input.schoolAccountId ?? input.learnerId!;
  const rows = await db
    .select()
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, input.schoolId),
        eq(schema.learnerMemberships.schoolAccountId, accountId),
        eq(schema.learnerMemberships.entityType, "product"),
        eq(schema.learnerMemberships.entityId, input.productPublicId),
        eq(schema.learnerMemberships.status, "active"),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function activeProductMemberships(
  db: AppDb,
  input: {
    schoolId: string;
    schoolAccountId?: string;
    learnerId?: string;
    productPublicId: string;
  },
): Promise<LearnerMembershipRow[]> {
  const accountId = input.schoolAccountId ?? input.learnerId!;
  return db
    .select()
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, input.schoolId),
        eq(schema.learnerMemberships.schoolAccountId, accountId),
        eq(schema.learnerMemberships.entityType, "product"),
        eq(schema.learnerMemberships.entityId, input.productPublicId),
        eq(schema.learnerMemberships.status, "active"),
      ),
    );
}

/**
 * Undo the pending membership a checkout staged when the payment provider
 * refused to start that checkout. The learner never got to pay, so they must
 * not show up as a failed payment: a membership created for the checkout is
 * removed, and one that existed before goes back to how it was.
 */
export async function unstageLearnerMembership(
  db: AppDb,
  membershipId: string,
  previous: LearnerMembershipRow | null,
): Promise<void> {
  if (!previous) {
    await db
      .delete(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.id, membershipId));
    return;
  }
  const { id: _id, publicId: _publicId, createdAt: _createdAt, ...restored } = previous;
  await db
    .update(schema.learnerMemberships)
    .set(restored)
    .where(eq(schema.learnerMemberships.id, membershipId));
}

/** Revoke a membership and every product membership derived from it. */
export async function revokeLearnerMembership(
  db: AppDb,
  membershipId: string,
  status: Extract<LearnerMembershipStatus, "expired" | "payment_failed" | "rejected">,
  clock: Clock,
  options: MembershipWriteOptions & {
    cancelSubscription?: boolean;
    paymentProvider?: PaymentProvider | null;
    /**
     * Revoke only while this checkout (its public id) still owns the
     * membership. A learner can have several checkouts for one product: a
     * late failure, refund or dispute on one must not take away access a
     * later checkout paid for.
     */
    ownedBy?: string;
  } = {},
): Promise<boolean> {
  const membership = (
    await db
      .select()
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.id, membershipId))
      .limit(1)
  )[0];
  if (!membership) return false;
  if (options.ownedBy !== undefined && membership.sessionId !== options.ownedBy) {
    return false;
  }

  if (options.cancelSubscription !== false && membership.subscriptionId) {
    const paymentProvider =
      options.paymentProvider ??
      (await getPurchasePaymentProvider(
        db,
        membership.schoolId,
        membership.subscriptionMethod,
      ));
    if (!paymentProvider?.cancelSubscription) {
      throw new Error("provider_unavailable");
    }
    await paymentProvider.cancelSubscription(membership.subscriptionId);
  }

  const children = await db
    .select()
    .from(schema.learnerMemberships)
    .where(eq(schema.learnerMemberships.parentMembershipId, membershipId));

  const now = clock.now();
  await db
    .update(schema.learnerMemberships)
    .set(
      // A ban stays in force; the membership ends up revoked once it's lifted.
      banInForce(membership, now)
        ? { statusBeforeBan: status, updatedAt: now }
        : { status, bannedUntil: null, statusBeforeBan: null, updatedAt: now },
    )
    .where(eq(schema.learnerMemberships.id, membershipId));
  await db
    .update(schema.learnerMemberships)
    .set({ status, updatedAt: now })
    .where(eq(schema.learnerMemberships.parentMembershipId, membershipId));
  const report = options.silent ? queueMembershipContactSync : queueMembershipEvents;
  for (const row of [membership, ...children]) {
    await report(db, {
      membership: row,
      previousStatus: row.status,
      nextStatus: status,
      clock,
    });
  }
  return true;
}
