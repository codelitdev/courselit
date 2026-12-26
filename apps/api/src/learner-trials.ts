/**
 * Free trials on subscription plans: who may start one, the one-trial-per-
 * learner reservation, and the derived "trialing" state. Shared by product
 * (`commerce.ts`) and community (`community-commerce.ts`) checkouts; see
 * docs/trial-period-during-checkouts.md.
 */
import { type Clock, serializeDate, uuidv7 } from "@codelitdev/platform";
import {
  type TrialCapability,
  type TrialCheckoutRequest,
  trialRefusal,
} from "@courselit/api-contract";
import { and, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { isUniqueViolation } from "./db/unique-violation.js";
import type { AppDb } from "./types.js";

/** The product or community a learner would trial. */
export type TrialEntity = {
  schoolId: string;
  schoolAccountId: string;
  entityType: "product" | "community";
  /** The product's or community's public id (as on memberships and plans). */
  entityPublicId: string;
  /** The product's or community's row id (as on checkout attempts). */
  entityId: string;
};

/** The checkout attempt that holds (or would hold) a trial reservation. */
export type TrialCheckoutRef = {
  checkout: "storefront" | "community";
  attemptId: string;
};

/**
 * Attempt statuses that use up a learner's trial when the plan wasn't free:
 * they had a trial, or paid for direct access.
 */
const TRIAL_CONSUMING_STATUSES = ["paid", "refunded", "disputed", "trial_started"] as const;

type TrialPlan = Pick<
  typeof schema.storefrontPlans.$inferSelect,
  "kind" | "trialDays" | "trialRequiresPaymentMethod"
>;

/**
 * The trial a checkout of `plan` offers, or null: the plan has none, the
 * community requires approval, a discount code applies (no provider combines
 * them yet), or the school's provider can't honour it (for example after a
 * provider switch). Eligibility of the learner is checked separately.
 */
export function offeredTrial(
  plan: TrialPlan,
  capability: TrialCapability,
  options: { requiresApproval?: boolean; hasDiscount?: boolean } = {},
): TrialCheckoutRequest | null {
  if (plan.kind !== "subscription" || !plan.trialDays) return null;
  if (options.requiresApproval) return null;
  if (options.hasDiscount && !(capability.supported && capability.trialDiscounts)) {
    return null;
  }
  const trial = {
    days: plan.trialDays,
    requirePaymentMethod: plan.trialRequiresPaymentMethod,
  };
  return trialRefusal(capability, trial) ? null : trial;
}

/** The end of a trial of `days` days that starts now. */
export function trialEndsAt(days: number, now: Date): Date {
  return new Date(now.getTime() + days * 86_400_000);
}

type SubscriptionTrial = {
  trialEndsAt: Date | null;
  trialConvertedAt: Date | null;
};

/** Started with a trial and not yet paid, whether or not the end has passed. */
export function isUnconvertedTrial(subscription: SubscriptionTrial): boolean {
  return subscription.trialEndsAt !== null && subscription.trialConvertedAt === null;
}

/** In a free trial right now. */
export function isTrialing(subscription: SubscriptionTrial, now: Date): boolean {
  return (
    isUnconvertedTrial(subscription) &&
    subscription.trialEndsAt!.getTime() > now.getTime()
  );
}

type SubscriptionAccess = SubscriptionTrial & {
  status: string;
  cancelAt: Date | null;
};

/**
 * In a free trial that still gives access: trialing, and not ended early by
 * staff removing the member (`cancelAt` already passed) or by the provider
 * expiring it. A learner's own cancel keeps the trial until its end
 * (`cancelAt` is the trial end), even when the provider already cancelled it.
 * Callers that know the membership also require it to be active.
 */
export function isCurrentTrial(subscription: SubscriptionAccess, now: Date): boolean {
  return (
    isTrialing(subscription, now) &&
    subscription.status !== "expired" &&
    !(subscription.cancelAt && subscription.cancelAt.getTime() <= now.getTime())
  );
}

/** The trial fields on customer, member and subscription responses. */
export function subscriptionTrialFields(
  subscription: SubscriptionAccess | null | undefined,
  now: Date,
  options: { accessActive?: boolean } = {},
): { trialing: boolean; trialEndsAt: string | null; trialConvertedAt: string | null } {
  if (!subscription) return { trialing: false, trialEndsAt: null, trialConvertedAt: null };
  return {
    trialing: (options.accessActive ?? true) && isCurrentTrial(subscription, now),
    trialEndsAt: subscription.trialEndsAt ? serializeDate(subscription.trialEndsAt) : null,
    trialConvertedAt: subscription.trialConvertedAt
      ? serializeDate(subscription.trialConvertedAt)
      : null,
  };
}

/**
 * SQL for `isCurrentTrial` on a storefront or community subscription row, for
 * the "trialing" list filters.
 */
export function currentTrialWhere(
  subscriptions:
    | typeof schema.storefrontSubscriptions
    | typeof schema.communitySubscriptions,
  now: Date,
) {
  return and(
    isNotNull(subscriptions.trialEndsAt),
    isNull(subscriptions.trialConvertedAt),
    gt(subscriptions.trialEndsAt, now),
    ne(subscriptions.status, "expired"),
    or(isNull(subscriptions.cancelAt), gt(subscriptions.cancelAt, now)),
  );
}

function liveUsageWhere(entity: TrialEntity) {
  return and(
    eq(schema.learnerTrialUsages.schoolId, entity.schoolId),
    eq(schema.learnerTrialUsages.schoolAccountId, entity.schoolAccountId),
    eq(schema.learnerTrialUsages.entityType, entity.entityType),
    eq(schema.learnerTrialUsages.entityId, entity.entityPublicId),
    ne(schema.learnerTrialUsages.status, "released"),
  );
}

function refColumns(ref: TrialCheckoutRef) {
  return ref.checkout === "storefront"
    ? { storefrontCheckoutId: ref.attemptId, communityCheckoutId: null }
    : { storefrontCheckoutId: null, communityCheckoutId: ref.attemptId };
}

function refWhere(ref: TrialCheckoutRef) {
  return ref.checkout === "storefront"
    ? eq(schema.learnerTrialUsages.storefrontCheckoutId, ref.attemptId)
    : eq(schema.learnerTrialUsages.communityCheckoutId, ref.attemptId);
}

/**
 * Whether the learner can still start a trial of the product or community.
 * Not when a trial usage is reserved or used, or when an earlier checkout of
 * a paid plan had a trial or paid for direct access. Included access never
 * has a checkout of its own, so it doesn't count.
 *
 * A `reserved` usage held by an abandoned checkout still counts as available:
 * the next trial checkout takes it over (see `reserveTrialUsage`).
 */
export async function isTrialAvailable(db: AppDb, entity: TrialEntity): Promise<boolean> {
  const usage = (
    await db
      .select({ status: schema.learnerTrialUsages.status })
      .from(schema.learnerTrialUsages)
      .where(liveUsageWhere(entity))
      .limit(1)
  )[0];
  if (usage?.status === "used") return false;
  const consumed =
    entity.entityType === "product"
      ? await db
          .select({ id: schema.storefrontCheckoutAttempts.id })
          .from(schema.storefrontCheckoutAttempts)
          .innerJoin(
            schema.storefrontPlans,
            eq(schema.storefrontPlans.id, schema.storefrontCheckoutAttempts.planId),
          )
          .where(
            and(
              eq(schema.storefrontCheckoutAttempts.schoolId, entity.schoolId),
              eq(schema.storefrontCheckoutAttempts.schoolAccountId, entity.schoolAccountId),
              eq(schema.storefrontCheckoutAttempts.productId, entity.entityId),
              inArray(schema.storefrontCheckoutAttempts.status, [...TRIAL_CONSUMING_STATUSES]),
              ne(schema.storefrontPlans.kind, "free"),
            ),
          )
          .limit(1)
      : await db
          .select({ id: schema.communityCheckoutAttempts.id })
          .from(schema.communityCheckoutAttempts)
          .innerJoin(
            schema.storefrontPlans,
            eq(schema.storefrontPlans.id, schema.communityCheckoutAttempts.planId),
          )
          .where(
            and(
              eq(schema.communityCheckoutAttempts.schoolId, entity.schoolId),
              eq(schema.communityCheckoutAttempts.schoolAccountId, entity.schoolAccountId),
              eq(schema.communityCheckoutAttempts.communityId, entity.entityId),
              inArray(schema.communityCheckoutAttempts.status, [...TRIAL_CONSUMING_STATUSES]),
              ne(schema.storefrontPlans.kind, "free"),
            ),
          )
          .limit(1);
  return consumed.length === 0;
}

/**
 * Reserves the learner's trial for this checkout attempt. A `reserved` usage
 * left by another (abandoned or parallel) attempt moves to this one; whichever
 * trial starts first then claims it (`claimTrialUsageAtStart`). Returns false
 * when the trial is already used. Call after `isTrialAvailable`.
 */
export async function reserveTrialUsage(
  db: AppDb,
  entity: TrialEntity,
  ref: TrialCheckoutRef,
  clock: Clock,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const now = clock.now();
    const existing = (
      await db
        .select()
        .from(schema.learnerTrialUsages)
        .where(liveUsageWhere(entity))
        .limit(1)
    )[0];
    if (existing?.status === "used") return false;
    if (existing) {
      const moved = await db
        .update(schema.learnerTrialUsages)
        .set({ ...refColumns(ref), updatedAt: now })
        .where(
          and(
            eq(schema.learnerTrialUsages.id, existing.id),
            eq(schema.learnerTrialUsages.status, "reserved"),
          ),
        )
        .returning({ id: schema.learnerTrialUsages.id });
      if (moved[0]) return true;
      continue;
    }
    try {
      await db.insert(schema.learnerTrialUsages).values({
        id: uuidv7(clock),
        schoolId: entity.schoolId,
        schoolAccountId: entity.schoolAccountId,
        entityType: entity.entityType,
        entityId: entity.entityPublicId,
        status: "reserved",
        ...refColumns(ref),
        createdAt: now,
        updatedAt: now,
      });
      return true;
    } catch (caught) {
      // A parallel checkout reserved first; read its row and take it over.
      if (!isUniqueViolation(caught, "learner_trial_usages_live_uidx")) throw caught;
    }
  }
  return false;
}

function heldBy(
  usage: Pick<
    typeof schema.learnerTrialUsages.$inferSelect,
    "storefrontCheckoutId" | "communityCheckoutId"
  >,
  ref: TrialCheckoutRef,
): boolean {
  return ref.checkout === "storefront"
    ? usage.storefrontCheckoutId === ref.attemptId
    : usage.communityCheckoutId === ref.attemptId;
}

/**
 * Claims the learner's trial when `subscription.trial_started` arrives for a
 * trial checkout, inside the caller's transaction. The first trial to
 * actually start wins:
 *
 * - held by this attempt: `reserved` becomes `used` (a repeat stays `used`);
 * - `reserved` by another attempt (a parallel tab): it moves here as `used`,
 *   and the other attempt is cancelled if its trial starts later;
 * - `used` by another attempt: `not_held`, so the caller cancels this trial;
 * - none live (released by an expired session, or never reserved): a `used`
 *   row is inserted when the learner is still eligible.
 *
 * An erased learner (no school account) gets `not_held`.
 */
export async function claimTrialUsageAtStart(
  db: AppDb,
  entity: Omit<TrialEntity, "schoolAccountId"> & { schoolAccountId: string | null },
  ref: TrialCheckoutRef,
  clock: Clock,
): Promise<"used" | "not_held"> {
  if (!entity.schoolAccountId) return "not_held";
  const learner: TrialEntity = { ...entity, schoolAccountId: entity.schoolAccountId };
  // A parallel claim can win between the read and the write; re-read once.
  for (let pass = 0; pass < 2; pass += 1) {
    const now = clock.now();
    const live = (
      await db
        .select()
        .from(schema.learnerTrialUsages)
        .where(liveUsageWhere(learner))
        .limit(1)
    )[0];
    if (live) {
      if (heldBy(live, ref) && live.status === "used") return "used";
      if (!heldBy(live, ref) && live.status === "used") return "not_held";
      const claimed = await db
        .update(schema.learnerTrialUsages)
        .set({ ...refColumns(ref), status: "used", updatedAt: now })
        .where(
          and(
            eq(schema.learnerTrialUsages.id, live.id),
            eq(schema.learnerTrialUsages.status, "reserved"),
          ),
        )
        .returning({ id: schema.learnerTrialUsages.id });
      if (claimed[0]) return "used";
      continue;
    }
    if (!(await isTrialAvailable(db, learner))) return "not_held";
    // ON CONFLICT rather than catching a unique violation, which would abort
    // the caller's transaction.
    const inserted = await db
      .insert(schema.learnerTrialUsages)
      .values({
        id: uuidv7(clock),
        schoolId: learner.schoolId,
        schoolAccountId: learner.schoolAccountId,
        entityType: learner.entityType,
        entityId: learner.entityPublicId,
        status: "used",
        ...refColumns(ref),
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({
        target: [
          schema.learnerTrialUsages.schoolId,
          schema.learnerTrialUsages.schoolAccountId,
          schema.learnerTrialUsages.entityType,
          schema.learnerTrialUsages.entityId,
        ],
        where: sql`status <> 'released'`,
      })
      .returning({ id: schema.learnerTrialUsages.id });
    if (inserted[0]) return "used";
  }
  return "not_held";
}

/** How long a trial checkout's other provider events wait for its trial start. */
export const TRIAL_START_WAIT_MS = 24 * 60 * 60 * 1000;

/** Events that change nothing, so they never wait for a trial start. */
const NO_OP_PAYMENT_EVENTS = new Set(["payment.ignored", "payment.processing"]);

/**
 * How to handle a provider event (other than `subscription.trial_started`)
 * for a checkout attempt, given that events arrive in any order:
 *
 * - `apply`: process it as usual. Not a pending trial checkout, an event that
 *   changes nothing, or a pending trial whose start never came within
 *   `TRIAL_START_WAIT_MS` (the provider ignored the trial or dropped the
 *   event), which is then processed like a normal checkout's;
 * - `wait`: retry it later (by throwing), until the trial start is recorded;
 * - `charged`: a positive first charge on a pending trial checkout: the
 *   provider charged instead of starting a trial. The caller drops the trial
 *   from the attempt, releases its usage, and processes a normal first
 *   payment at once.
 */
export function pendingTrialEventHandling(
  attempt: { trialDays: number | null; status: string; createdAt: Date },
  eventType: string,
  amountMinor: number | null,
  now: Date,
): "apply" | "wait" | "charged" {
  if (attempt.trialDays === null || attempt.status !== "pending") return "apply";
  if (NO_OP_PAYMENT_EVENTS.has(eventType)) return "apply";
  if (!eventType.startsWith("payment.") && !eventType.startsWith("subscription.")) {
    return "apply";
  }
  if (eventType === "payment.succeeded" && amountMinor !== null && amountMinor > 0) {
    return "charged";
  }
  return now.getTime() - attempt.createdAt.getTime() < TRIAL_START_WAIT_MS
    ? "wait"
    : "apply";
}

/**
 * Gives the trial back when the attempt holding it fails, is cancelled, or
 * its checkout session expires before the trial started. A used trial stays
 * used.
 */
export async function releaseTrialUsage(
  db: AppDb,
  ref: TrialCheckoutRef,
  clock: Clock,
): Promise<void> {
  await db
    .update(schema.learnerTrialUsages)
    .set({ status: "released", updatedAt: clock.now() })
    .where(and(refWhere(ref), eq(schema.learnerTrialUsages.status, "reserved")));
}
