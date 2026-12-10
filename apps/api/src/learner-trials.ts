/**
 * Free trials on subscription plans: who may start one, the one-trial-per-
 * learner reservation, and the derived "trialing" state. Shared by product
 * (`commerce.ts`) and community (`community-commerce.ts`) checkouts; see
 * docs/trial-period-during-checkouts.md.
 */
import { type Clock, uuidv7 } from "@codelitdev/platform";
import {
  type TrialCapability,
  type TrialCheckoutRequest,
  trialRefusal,
} from "@courselit/api-contract";
import { and, eq, inArray, ne } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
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
 * left by another (abandoned or parallel) attempt moves to this one, so only
 * the attempt that completes last-started can start the trial. Returns false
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
      if (!String(caught).includes("learner_trial_usages_live_uidx")) throw caught;
    }
  }
  return false;
}

/**
 * Marks the trial used when it starts. `used`: this attempt held the
 * reservation (or already used it, on a repeated event). `not_held`: another
 * attempt holds or used it, or it was released, so this second trial must be
 * cancelled at the provider.
 */
export async function markTrialUsageUsed(
  db: AppDb,
  ref: TrialCheckoutRef,
  clock: Clock,
): Promise<"used" | "not_held"> {
  const held = (
    await db
      .select({ id: schema.learnerTrialUsages.id, status: schema.learnerTrialUsages.status })
      .from(schema.learnerTrialUsages)
      .where(and(refWhere(ref), ne(schema.learnerTrialUsages.status, "released")))
      .limit(1)
  )[0];
  if (!held) return "not_held";
  if (held.status === "reserved") {
    await db
      .update(schema.learnerTrialUsages)
      .set({ status: "used", updatedAt: clock.now() })
      .where(eq(schema.learnerTrialUsages.id, held.id));
  }
  return "used";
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
