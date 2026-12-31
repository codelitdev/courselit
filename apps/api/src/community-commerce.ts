import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import { isUniqueViolation } from "./db/unique-violation.js";
import { and, eq, gt, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { ActivityType, type ActivityTypeValue, recordActivity } from "./activities.js";
import {
  activateAddOn,
  addOnAmountMinor,
  orderBumpForStart,
  revokeAddOn,
  stageAddOn,
  type StagedAddOn,
  unstageAddOn,
} from "./checkout-add-on.js";
import { recordPaymentReversal } from "./audit-log.js";
import { insertMainCheckoutItem } from "./checkout-items.js";
import {
  canReplaceCommunitySubscriptions,
  settledCommunityRequestIds,
  cancelSupersededCommunitySubscriptions,
  refundAndStopCommunityMembershipBilling,
  replacedCommunitySubscriptions,
  supersedeCommunitySubscriptions,
} from "./community-billing.js";
import { communityPlanToDto } from "./community-plans.js";
import { capabilityFromSettings, publicTrialFields } from "./plan-trials.js";
import {
  acceptedPaymentAmounts,
  assertCouponUsesLeft,
  CouponLimitReachedError,
  couponRefused,
  checkoutDiscountValues,
  couponBelowMinimum,
  gatewayPricing,
  withAddOn,
  paymentDiscount,
  priceCheckoutWithCode,
  recordCouponRedemption,
} from "./coupons.js";
import * as schema from "./db/schema/index.js";
import { communityBanFor } from "./community-moderation.js";
import {
  banInForce,
  findLearnerMembership,
  type LearnerMembershipRow,
  revokeLearnerMembership,
  unstageLearnerMembership,
  upsertLearnerMembership,
} from "./learner-memberships.js";
import {
  isTrialAvailable,
  isTrialing,
  isUnconvertedTrial,
  claimTrialUsageAtStart,
  offeredTrial,
  pendingTrialEventHandling,
  releaseTrialUsage,
  reserveTrialUsage,
  trialEndsAt,
  type TrialCheckoutRef,
} from "./learner-trials.js";
import { createSchoolAdminNotifications } from "./notifications.js";
import {
  grantPlanIncludedProduct,
  planIncludedProductIds,
} from "./plan-included-products.js";
import {
  notifyPaymentRefunded,
  openCheckoutItems,
} from "./purchase-ending-notifications.js";
import {
  learnerAlertName,
  notifyCheckoutRefused,
  notifyPaymentSucceeded,
  notifyTrialEnded,
  notifyTrialStarted,
} from "./purchase-notifications.js";
import { standingPurchase, standingStatus } from "./standing-purchases.js";
import {
  getPaymentProvider,
  getPurchasePaymentProvider,
  type PaymentCheckoutResult,
  type PaymentProvider,
  type PaymentWebhookScope,
  resumedCheckoutData,
} from "./payments.js";
import { purchasablePlans, schoolAcceptsPayments } from "./payment-readiness.js";
import { subscriptionPaymentEffect } from "./ended-subscriptions.js";
import { nextRefundedAmount } from "./revenue.js";
import { amountMinorForPlan } from "./storefront.js";
import type { AppDb } from "./types.js";
import { reportError } from "./telemetry.js";

type CommunityCheckoutStatus = schema.CheckoutAttemptStatus;

export type CommunityCheckoutDto = {
  id: string;
  schoolId: string;
  communityId: string;
  planId: string;
  provider: "free" | "stripe" | "razorpay";
  status: CommunityCheckoutStatus;
  currency: string;
  amountMinor: number;
  couponCode: string | null;
  subtotalAmountMinor: number;
  discountAmountMinor: number;
  checkoutUrl: string | null;
  checkoutData: PaymentCheckoutResult["checkoutData"];
  createdAt: string;
  updatedAt: string;
};

export type CommunityCheckoutContext = {
  schoolId: string;
  publicSchoolId: string;
  learnerId: string;
  schoolAccountId?: string;
  learnerPublicId: string;
  learnerEmail: string;
  learnerName: string;
  requestId: string;
};

type CommunityCheckoutRow = typeof schema.communityCheckoutAttempts.$inferSelect;

function error(
  code: Parameters<typeof createPlatformError>[0],
  safeDetails?: Record<string, string | number | boolean | null>,
): { ok: false; error: PlatformError } {
  return {
    ok: false,
    error: createPlatformError(code, safeDetails ? { safeDetails } : undefined),
  };
}

function checkoutToDto(
  row: CommunityCheckoutRow,
  publicSchoolId: string,
  publicCommunityId: string,
  publicPlanId: string,
  checkoutData: PaymentCheckoutResult["checkoutData"] = null,
): CommunityCheckoutDto {
  return {
    id: row.publicId,
    schoolId: publicSchoolId,
    communityId: publicCommunityId,
    planId: publicPlanId,
    provider: row.provider,
    status: row.status,
    currency: row.currency,
    amountMinor: row.amountMinor,
    couponCode: row.couponCode,
    subtotalAmountMinor: row.subtotalAmountMinor ?? row.amountMinor,
    discountAmountMinor: row.discountAmountMinor,
    checkoutUrl: row.providerCheckoutUrl,
    checkoutData,
    createdAt: serializeDate(row.createdAt),
    updatedAt: serializeDate(row.updatedAt),
  };
}

function completedMembershipCheckoutDto(
  context: CommunityCheckoutContext,
  community: typeof schema.communities.$inferSelect,
  plan: typeof schema.storefrontPlans.$inferSelect,
  membership: LearnerMembershipRow,
  currency: string,
  status: "paid" | "trial_started" = "paid",
): CommunityCheckoutDto {
  const provider = membership.subscriptionMethod;
  return {
    id: membership.publicId,
    schoolId: context.publicSchoolId,
    communityId: community.publicId,
    planId: plan.publicId,
    provider: provider === "stripe" || provider === "razorpay" ? provider : "free",
    status,
    currency,
    amountMinor: amountMinorForPlan(plan, currency),
    couponCode: null,
    subtotalAmountMinor: amountMinorForPlan(plan, currency),
    discountAmountMinor: 0,
    checkoutUrl: null,
    checkoutData: null,
    createdAt: serializeDate(membership.createdAt),
    updatedAt: serializeDate(membership.updatedAt),
  };
}

async function loadCommunityPlan(
  db: AppDb,
  schoolId: string,
  communityPublicId: string,
  planPublicId: string,
) {
  const rows = await db
    .select({
      plan: schema.storefrontPlans,
      community: schema.communities,
      school: schema.schools,
    })
    .from(schema.storefrontPlans)
    .innerJoin(
      schema.communities,
      and(
        eq(schema.communities.publicId, schema.storefrontPlans.entityId),
        eq(schema.storefrontPlans.entityType, "community"),
      ),
    )
    .innerJoin(
      schema.schools,
      eq(schema.schools.id, schema.storefrontPlans.schoolId),
    )
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, schoolId),
        eq(schema.storefrontPlans.entityType, "community"),
        eq(schema.storefrontPlans.entityId, communityPublicId),
        eq(schema.storefrontPlans.publicId, planPublicId),
        eq(schema.storefrontPlans.status, "active"),
        eq(schema.communities.publicId, communityPublicId),
        isNull(schema.communities.deletedAt),
        eq(schema.communities.enabled, true),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function loadCommunityPlans(
  db: AppDb,
  schoolId: string,
  communityPublicId: string,
) {
  const rows = await db
    .select({
      plan: schema.storefrontPlans,
      community: schema.communities,
      school: schema.schools,
    })
    .from(schema.storefrontPlans)
    .innerJoin(
      schema.communities,
      and(
        eq(schema.communities.publicId, schema.storefrontPlans.entityId),
        eq(schema.storefrontPlans.entityType, "community"),
      ),
    )
    .innerJoin(
      schema.schools,
      eq(schema.schools.id, schema.storefrontPlans.schoolId),
    )
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, schoolId),
        eq(schema.storefrontPlans.entityType, "community"),
        eq(schema.storefrontPlans.entityId, communityPublicId),
        eq(schema.communities.publicId, communityPublicId),
        isNull(schema.communities.deletedAt),
        eq(schema.communities.enabled, true),
      ),
    );
  return rows;
}

export async function listLearnerCommunityPlans(
  db: AppDb,
  context: CommunityCheckoutContext,
  communityPublicId: string,
  paymentProviderOverride?: PaymentProvider,
) {
  const rows = await loadCommunityPlans(db, context.schoolId, communityPublicId);
  if (!rows[0]) {
    const community = await db
      .select({ id: schema.communities.id })
      .from(schema.communities)
      .where(
        and(
          eq(schema.communities.schoolId, context.schoolId),
          eq(schema.communities.publicId, communityPublicId),
          isNull(schema.communities.deletedAt),
          eq(schema.communities.enabled, true),
        ),
      )
      .limit(1);
    if (!community[0]) return error("not_found");
  }
  // Paid plans can't be bought while the school has no payment provider.
  const acceptsPayments = await schoolAcceptsPayments(
    db,
    context.schoolId,
    paymentProviderOverride,
  );
  const purchasable = purchasablePlans(
    rows.map((row) => ({ ...row, kind: row.plan.kind })),
    acceptsPayments,
  );
  return {
    ok: true as const,
    // The trial checkout offers now: none while the community requires
    // approval or the provider can't honour it.
    value: purchasable.map((row) =>
      communityPlanToDto(
        row.plan,
        context.publicSchoolId,
        row.community.publicId,
        row.school.currency.toUpperCase(),
        publicTrialFields(
          row.plan,
          capabilityFromSettings(
            row.school.paymentSettingsEncrypted,
            paymentProviderOverride,
          ),
          { requiresApproval: !row.community.autoAcceptMembers },
        ),
      ),
    ),
  };
}

async function loadCheckout(
  db: AppDb,
  context: CommunityCheckoutContext,
  checkoutPublicId: string,
) {
  const rows = await db
    .select({
      attempt: schema.communityCheckoutAttempts,
      community: schema.communities,
      plan: schema.storefrontPlans,
    })
    .from(schema.communityCheckoutAttempts)
    .innerJoin(
      schema.communities,
      eq(schema.communities.id, schema.communityCheckoutAttempts.communityId),
    )
    .innerJoin(
      schema.storefrontPlans,
      and(
        eq(schema.storefrontPlans.id, schema.communityCheckoutAttempts.planId),
        eq(schema.storefrontPlans.entityType, "community"),
      ),
    )
    .where(
      and(
        eq(schema.communityCheckoutAttempts.publicId, checkoutPublicId),
        eq(schema.communityCheckoutAttempts.schoolId, context.schoolId),
        eq(schema.communityCheckoutAttempts.schoolAccountId, context.learnerId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Where a learner joining, or paying for, a community ends up. A community
 * set to "Only people I approve" holds every new join, free or paid, as a
 * request until staff approve it; paying never skips that step. Members staff
 * already let in stay in (renewals, a failed payment made good), a rejected
 * request stays rejected, and an admin invite is itself the approval.
 */
/**
 * Whether checking out `plan` moves an active member to another plan, so they
 * can upgrade to one that opens a locked space (issue #985). "none" is an
 * ordinary join or rejoin. A member can move to any other paid plan. Billing
 * the old plan still runs (a subscription or unpaid installments) is
 * cancelled at once, without proration, only after the new plan is paid for
 * (see cancelSupersededCommunitySubscriptions).
 */
export function communityPlanChange(
  membership: Pick<LearnerMembershipRow, "status" | "isIncludedInPlan" | "paymentPlanId"> | null,
  plan: Pick<typeof schema.storefrontPlans.$inferSelect, "publicId" | "kind">,
): "none" | "allowed" {
  if (!membership || membership.status !== "active" || membership.isIncludedInPlan) {
    return "none";
  }
  if (membership.paymentPlanId === plan.publicId || plan.kind === "free") return "none";
  return "allowed";
}

export function communityJoinStatus(input: {
  autoAcceptMembers: boolean;
  invited?: boolean;
  previousStatus?: LearnerMembershipRow["status"] | null;
}): "active" | "pending" | "rejected" {
  if (input.invited) return "active";
  if (input.previousStatus === "rejected") return "rejected";
  if (input.autoAcceptMembers) return "active";
  if (input.previousStatus === "active" || input.previousStatus === "payment_failed") {
    return "active";
  }
  return "pending";
}

/** The team hears about the same person joining a community once in this time. */
const JOIN_ALERT_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Whether this person already joined (or asked to join) in the last day. */
async function joinedRecently(
  db: AppDb,
  input: {
    schoolId: string;
    actorId: string;
    type: ActivityTypeValue;
    communityPublicId: string;
  },
  clock: Clock,
): Promise<boolean> {
  const [row] = await db
    .select({ id: schema.activities.id })
    .from(schema.activities)
    .where(
      and(
        eq(schema.activities.schoolId, input.schoolId),
        eq(schema.activities.actorId, input.actorId),
        eq(schema.activities.type, input.type),
        eq(schema.activities.entityId, input.communityPublicId),
        gt(
          schema.activities.createdAt,
          new Date(clock.now().getTime() - JOIN_ALERT_INTERVAL_MS),
        ),
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function activateCommunityPlan(
  tx: AppDb,
  context: CommunityCheckoutContext,
  community: typeof schema.communities.$inferSelect,
  plan: typeof schema.storefrontPlans.$inferSelect,
  clock: Clock,
  joiningReason = "",
  options: {
    invited?: boolean;
    /**
     * The first payment of a paid join. Later subscription events for a
     * request still awaiting approval don't announce it again.
     */
    firstPayment?: boolean;
  } = {},
) {
  const existing = await findLearnerMembership(tx, {
    schoolId: context.schoolId,
    schoolAccountId: context.schoolAccountId ?? context.learnerId,
    entityType: "community",
    entityId: community.publicId,
  });
  const status = communityJoinStatus({
    autoAcceptMembers: community.autoAcceptMembers,
    invited: options.invited,
    previousStatus: existing?.status ?? null,
  });
  // A rejected request is never let back in by a late payment or
  // subscription event; staff can let them back in themselves.
  if (status === "rejected" && existing) return existing;
  // Nor is a banned or suspended member: the payment is recorded (billing is
  // the school's to stop) and the membership returns to it once lifted.
  if (existing && banInForce(existing, clock.now())) {
    return upsertLearnerMembership(
      tx,
      {
        schoolId: context.schoolId,
        schoolAccountId: context.schoolAccountId ?? context.learnerId,
        entityType: "community",
        entityId: community.publicId,
        paymentPlanId: plan.publicId,
        status,
      },
      clock,
    );
  }
  const learnerMembership = await upsertLearnerMembership(
    tx,
    {
      schoolId: context.schoolId,
      schoolAccountId: context.schoolAccountId ?? context.learnerId,
      entityType: "community",
      entityId: community.publicId,
      paymentPlanId: plan.publicId,
      status,
      // A member changing plans keeps their role (a moderator stays one).
      role:
        existing?.status === "active" && status === "active"
          ? existing.role
          : status === "active"
            ? "post"
            : "comment",
      joiningReason: joiningReason || existing?.joiningReason || "",
      ...(options.invited ? { rejectionReason: null } : {}),
    },
    clock,
    // An invited member gets the welcome message in the invite email.
    options.invited ? { skipWelcomeEmail: true } : {},
  );
  const wasActive = existing?.status === "active";
  const membershipPublicId = learnerMembership.publicId;
  const paidRequest = status === "pending" && plan.kind !== "free";
  if (!wasActive && (!paidRequest || options.firstPayment)) {
    const activityType =
      status === "active"
        ? ActivityType.COMMUNITY_JOINED
        : ActivityType.COMMUNITY_MEMBERSHIP_REQUESTED;
    const alreadyAnnounced = await joinedRecently(
      tx,
      {
        schoolId: context.schoolId,
        actorId: context.learnerId,
        type: activityType,
        communityPublicId: community.publicId,
      },
      clock,
    );
    await recordActivity(
      tx as unknown as AppDb,
      {
        schoolId: context.schoolId,
        actorId: context.learnerId,
        type: activityType,
        entityId: community.publicId,
        metadata: { membershipId: membershipPublicId },
      },
      clock,
    );
    // The inviting admin already knows; don't notify the team about it. A
    // paid request is announced with its payment (purchase-notifications.ts).
    // Someone who leaves and joins again within a day is announced once.
    if (!options.invited && !paidRequest && !alreadyAnnounced) {
      const learner = await learnerAlertName(
        tx as unknown as AppDb,
        context.schoolAccountId ?? context.learnerId,
      );
      await createSchoolAdminNotifications(
        tx as unknown as AppDb,
        context.schoolId,
        {
          type: status === "pending" ? "community_membership_requested" : "community_joined",
          title:
            status === "pending"
              ? "New community membership request"
              : "New community member",
          body:
            status === "pending"
              ? `${learner} requested to join “${community.name}”.`
              : `${learner} joined “${community.name}”.`,
          href: `/community/memberships`,
        },
        clock,
      );
    }
  }
  if (status === "active") {
    await grantIncludedProducts(
      tx,
      { schoolId: context.schoolId, schoolAccountId: context.schoolAccountId ?? context.learnerId },
      plan,
      learnerMembership,
      clock,
    );
  }
  return learnerMembership;
}

/**
 * Gives an active community member the products bundled into their plan: every
 * published product for an all-products plan, or the plan's list. Runs
 * whenever a membership becomes active: on joining (or rejoining, which reuses
 * the community membership and so reactivates its included rows), and when
 * staff approve a request, so approval-only communities hand out the bundle
 * too. These are the learner's own actions, so mailing events are queued.
 */
export async function grantIncludedProducts(
  tx: AppDb,
  member: { schoolId: string; schoolAccountId: string },
  plan: { publicId: string; includesAllProducts: boolean; includedProducts: string[] },
  parent: { id: string; sessionId: string | null },
  clock: Clock,
) {
  const productIds = await planIncludedProductIds(tx, member.schoolId, plan);
  for (const productPublicId of productIds) {
    await grantPlanIncludedProduct(
      tx,
      {
        schoolId: member.schoolId,
        schoolAccountId: member.schoolAccountId,
        productPublicId,
        planPublicId: plan.publicId,
        parent,
      },
      clock,
    );
  }
}

/**
 * Ends a member's products from the plan they moved off. Runs after the new
 * plan's products are granted, which moves the ones both plans include over.
 * Returns the products that ended, by public id.
 */
async function revokeReplacedPlanProducts(
  tx: AppDb,
  membershipId: string,
  planPublicId: string,
  clock: Clock,
): Promise<string[]> {
  const included = await tx
    .select({
      id: schema.learnerMemberships.id,
      productId: schema.learnerMemberships.entityId,
      paymentPlanId: schema.learnerMemberships.paymentPlanId,
    })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.parentMembershipId, membershipId),
        eq(schema.learnerMemberships.isIncludedInPlan, true),
        eq(schema.learnerMemberships.status, "active"),
      ),
    );
  const ended = included.filter((row) => row.paymentPlanId !== planPublicId);
  for (const row of ended) {
    await revokeLearnerMembership(tx, row.id, "expired", clock, {
      cancelSubscription: false,
    });
  }
  return ended.map((row) => row.productId);
}

async function stageCommunityMembership(
  db: AppDb,
  context: CommunityCheckoutContext,
  community: typeof schema.communities.$inferSelect,
  plan: typeof schema.storefrontPlans.$inferSelect,
  joiningReason: string,
  clock: Clock,
  sessionId?: string,
) {
  return upsertLearnerMembership(
    db,
    {
      schoolId: context.schoolId,
      schoolAccountId: context.schoolAccountId ?? context.learnerId,
      entityType: "community",
      entityId: community.publicId,
      paymentPlanId: plan.publicId,
      status: "pending",
      role: "comment",
      ...(plan.kind === "free"
        ? {}
        : { subscriptionId: null, subscriptionMethod: null }),
      joiningReason,
      sessionId,
    },
    clock,
  );
}

async function fulfillFreeCheckout(
  db: AppDb,
  row: CommunityCheckoutRow,
  community: typeof schema.communities.$inferSelect,
  plan: typeof schema.storefrontPlans.$inferSelect,
  context: CommunityCheckoutContext,
  clock: Clock,
  options: {
    planChange?: boolean;
    /** Filled with the products the plan change ended, by public id. */
    endedProductIds?: string[];
  } = {},
) {
  const now = clock.now();
  return db.transaction(async (tx) => {
    const current = (
      await tx
        .select()
        .from(schema.communityCheckoutAttempts)
        .where(eq(schema.communityCheckoutAttempts.id, row.id))
        .limit(1)
    )[0];
    if (!current) throw new Error("community_checkout_missing");
    if (current.status === "paid") return current;
    await assertCouponUsesLeft(tx as unknown as AppDb, current);
    const learnerMembership = await activateCommunityPlan(
      tx as unknown as AppDb,
      context,
      community,
      plan,
      clock,
    );
    if (options.planChange) {
      // This checkout now owns the membership, and the old plan's billing is
      // marked to be cancelled once this transaction commits.
      await tx
        .update(schema.learnerMemberships)
        .set({
          sessionId: current.publicId,
          subscriptionId: null,
          subscriptionMethod: null,
          updatedAt: now,
        })
        .where(eq(schema.learnerMemberships.id, learnerMembership.id));
      const ended = await revokeReplacedPlanProducts(
        tx as unknown as AppDb,
        learnerMembership.id,
        plan.publicId,
        clock,
      );
      options.endedProductIds?.push(...ended);
      await supersedeCommunitySubscriptions(
        tx as unknown as AppDb,
        {
          schoolId: current.schoolId,
          membershipId: learnerMembership.id,
          checkoutId: current.id,
        },
        clock,
      );
    }
    await tx
      .update(schema.communityCheckoutAttempts)
      .set({ membershipId: learnerMembership.id, updatedAt: now })
      .where(eq(schema.communityCheckoutAttempts.id, current.id));
    await activateAddOn(
      tx as unknown as AppDb,
      {
        ref: { checkout: "community", attemptId: current.id },
        schoolId: current.schoolId,
        schoolAccountId: current.schoolAccountId,
        attemptPublicId: current.publicId,
        recordPurchase: true,
      },
      clock,
    );
    const discount = paymentDiscount(current, current.amountMinor);
    const payment = {
      id: uuidv7(clock),
      publicId: createPublicId("pay", clock),
      checkoutId: current.id,
      membershipId: learnerMembership.id,
      providerPaymentId: `free_${current.publicId}`,
      kind: "one_time" as const,
      status: "succeeded" as const,
      currency: current.currency,
      amountMinor: current.amountMinor,
      ...discount,
      occurredAt: now,
      createdAt: now,
      updatedAt: now,
    };
    await tx.insert(schema.communityPayments).values(payment);
    await tx.insert(schema.communityInvoices).values({
      id: uuidv7(clock),
      publicId: createPublicId("inv", clock),
      paymentId: payment.id,
      checkoutId: current.id,
      membershipId: learnerMembership.id,
      providerInvoiceId: null,
      status: "paid",
      currency: current.currency,
      amountMinor: current.amountMinor,
      ...discount,
      issuedAt: now,
      updatedAt: now,
    });
    await recordCouponRedemption(
      tx as unknown as AppDb,
      {
        schoolId: current.schoolId,
        couponId: current.couponId,
        schoolAccountId: current.schoolAccountId,
        entityType: "community",
        checkoutPublicId: current.publicId,
        currency: current.currency,
        amountMinor: current.amountMinor,
        discountAmountMinor: discount.discountAmountMinor,
      },
      clock,
    );
    await tx
      .update(schema.communityCheckoutAttempts)
      .set({ status: "paid", updatedAt: now, completedAt: now })
      .where(eq(schema.communityCheckoutAttempts.id, current.id));
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: context.schoolId,
      actorId: context.learnerPublicId,
      // This path completes only free checkouts.
      action: "community_checkout.free_access_granted",
      resourceType: "community_checkout",
      resourceId: current.publicId,
      requestId: context.requestId,
      createdAt: now,
    });
    return { ...current, status: "paid" as const, updatedAt: now, completedAt: now };
  });
}

export async function startLearnerCommunityCheckout(
  db: AppDb,
  context: CommunityCheckoutContext,
  communityPublicId: string,
  input: {
    planPublicId: string;
    joiningReason: string;
    idempotencyKey: string;
    returnUrl: string;
    couponCode?: string | null;
    /** The offer the learner ticked on their checkout session. */
    orderBumpOfferId?: string | null;
  },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<
  { ok: true; value: CommunityCheckoutDto } | { ok: false; error: PlatformError }
> {
  const idempotencyKey = input.idempotencyKey.trim();
  if (!idempotencyKey || idempotencyKey.length > 200) {
    return error("validation_failed", { reason: "invalid_idempotency_key" });
  }
  let parsedReturnUrl: URL;
  try {
    parsedReturnUrl = new URL(input.returnUrl);
  } catch {
    return error("validation_failed", { reason: "invalid_return_url" });
  }
  const isLocalhost =
    parsedReturnUrl.hostname === "localhost" ||
    parsedReturnUrl.hostname === "127.0.0.1" ||
    parsedReturnUrl.hostname.endsWith(".localhost");
  if (parsedReturnUrl.protocol !== "https:" && !isLocalhost) {
    return error("validation_failed", { reason: "invalid_return_url" });
  }
  const selected = await loadCommunityPlan(
    db,
    context.schoolId,
    communityPublicId,
    input.planPublicId,
  );
  if (!selected) return error("not_found");
  const existingLearnerMembership = await findLearnerMembership(db, {
    schoolId: context.schoolId,
    learnerId: context.learnerId,
    entityType: "community",
    entityId: selected.community.publicId,
  });
  const planChange = communityPlanChange(existingLearnerMembership, selected.plan);
  // A banned or suspended person can't join or pay their way back in, with
  // this account or a new one under the same email.
  const ban = await communityBanFor(
    db,
    {
      schoolId: context.schoolId,
      communityId: selected.community.id,
      communityPublicId: selected.community.publicId,
      schoolAccountId: context.schoolAccountId ?? context.learnerId,
      email: context.learnerEmail,
    },
    clock.now(),
  );
  if (ban) {
    return error("forbidden", {
      reason: "member_banned",
      bannedUntil: ban.bannedUntil?.toISOString() ?? null,
    });
  }
  const existing = await db
    .select()
    .from(schema.communityCheckoutAttempts)
    .where(
      and(
        eq(schema.communityCheckoutAttempts.schoolId, context.schoolId),
        eq(schema.communityCheckoutAttempts.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);
  if (existing[0]) {
    const row = existing[0];
    if (
      row.schoolAccountId !== (context.schoolAccountId ?? context.learnerId) ||
      row.communityId !== selected.community.id ||
      row.planId !== selected.plan.id
    ) {
      return error("conflict", { reason: "idempotency_key_reused" });
    }
    return {
      ok: true,
      value: checkoutToDto(
        row,
        context.publicSchoolId,
        selected.community.publicId,
        selected.plan.publicId,
        await resumedCheckoutData(
          db,
          row,
          selected.plan.kind,
          { email: context.learnerEmail, name: context.learnerName },
          paymentProviderOverride,
        ),
      ),
    };
  }
  // Staff read the answer when approving a request, so a community that
  // approves its members asks for it on every plan, paid ones included. A
  // member moving to another plan was let in already.
  const normalizedJoiningReason = input.joiningReason.trim();
  if (
    !selected.community.autoAcceptMembers &&
    !normalizedJoiningReason &&
    planChange !== "allowed"
  ) {
    return error("validation_failed", { reason: "joining_reason_required" });
  }
  if (existingLearnerMembership?.status === "rejected") {
    return error("conflict", { reason: "membership_rejected" });
  }
  const paymentProvider =
    selected.plan.kind === "free"
      ? null
      : await getPaymentProvider(db, context.schoolId, paymentProviderOverride);
  // Without a gateway only a fully discounted purchase can go ahead; that is
  // known once the code is checked below.
  if (selected.plan.kind !== "free" && !paymentProvider && !input.couponCode?.trim()) {
    return error("conflict", { reason: "provider_unavailable" });
  }
  // A subscription whose renewal failed stays open at the provider, which keeps
  // retrying it: joining again beside it would charge the learner twice once a
  // retry goes through. Leaving the community cancels it.
  if (existingLearnerMembership && planChange !== "allowed") {
    const billing = await replacedCommunitySubscriptions(db, {
      schoolId: context.schoolId,
      membershipId: existingLearnerMembership.id,
    });
    if (
      billing.some(
        ({ subscription }) =>
          subscription.status === "past_due" && !subscription.supersededByCheckoutId,
      )
    ) {
      return error("conflict", { reason: "subscription_past_due" });
    }
  }
  // A move off a plan that still bills is possible only when the school's
  // gateway can cancel that billing once the new plan is paid; a subscription
  // started on a gateway the school no longer uses can't be.
  if (planChange === "allowed" && existingLearnerMembership) {
    const replaced = await replacedCommunitySubscriptions(db, {
      schoolId: context.schoolId,
      membershipId: existingLearnerMembership.id,
    });
    if (!canReplaceCommunitySubscriptions(replaced, paymentProvider)) {
      return error("conflict", { reason: "plan_change_unavailable" });
    }
  }
  if (existingLearnerMembership?.status === "active" && planChange !== "allowed") {
    if (selected.plan.kind === "free") {
      return {
        ok: true,
        value: completedMembershipCheckoutDto(
          context,
          selected.community,
          selected.plan,
          existingLearnerMembership,
          selected.school.currency.toUpperCase(),
        ),
      };
    }
    // A trial keeps its access until it ends, even once the learner cancelled
    // it (Razorpay has already cancelled it at the provider by then), so the
    // provider isn't asked: it would report the subscription as lapsed.
    if (
      (selected.plan.kind === "subscription" || selected.plan.kind === "installment") &&
      existingLearnerMembership.subscriptionId
    ) {
      const trial = await communityTrialSubscription(
        db,
        context.schoolId,
        existingLearnerMembership.subscriptionId,
      );
      if (trial && isTrialing(trial, clock.now())) {
        return {
          ok: true,
          value: completedMembershipCheckoutDto(
            context,
            selected.community,
            selected.plan,
            existingLearnerMembership,
            selected.school.currency.toUpperCase(),
            "trial_started",
          ),
        };
      }
    }
    const billedBy = await getPurchasePaymentProvider(
      db,
      context.schoolId,
      existingLearnerMembership.subscriptionMethod,
      paymentProviderOverride,
    );
    if (
      (selected.plan.kind === "subscription" || selected.plan.kind === "installment") &&
      existingLearnerMembership.subscriptionId &&
      (!billedBy?.validateSubscription ||
        (await billedBy.validateSubscription(existingLearnerMembership.subscriptionId)))
    ) {
      return {
        ok: true,
        value: completedMembershipCheckoutDto(
          context,
          selected.community,
          selected.plan,
          existingLearnerMembership,
          selected.school.currency.toUpperCase(),
        ),
      };
    }
    if (
      (selected.plan.kind === "subscription" || selected.plan.kind === "installment") &&
      existingLearnerMembership.subscriptionId
    ) {
      // The products that came with the plan end with it: the new checkout
      // takes the membership over, so no later event would end them.
      await db.transaction((tx) =>
        revokeLearnerMembership(
          tx as unknown as AppDb,
          existingLearnerMembership.id,
          "expired",
          clock,
          { cancelSubscription: false },
        ),
      );
      existingLearnerMembership.status = "expired";
    }
  }
  const membership = (
    await db
      .select()
      .from(schema.learnerMemberships)
      .where(
        and(
          eq(schema.learnerMemberships.schoolId, context.schoolId),
          eq(schema.learnerMemberships.schoolAccountId, context.learnerId),
          eq(schema.learnerMemberships.entityType, "community"),
          eq(schema.learnerMemberships.entityId, selected.community.publicId),
          eq(schema.learnerMemberships.isIncludedInPlan, false),
          eq(schema.learnerMemberships.status, "active"),
        ),
      )
      .limit(1)
  )[0];
  if (membership && planChange !== "allowed") {
    return error("conflict", { reason: "already_member" });
  }
  const priced = await priceCheckoutWithCode(
    db,
    {
      schoolId: context.schoolId,
      plan: selected.plan,
      currency: selected.school.currency.toUpperCase(),
      couponCode: input.couponCode,
      schoolAccountId: context.schoolAccountId ?? context.learnerId,
      provider: paymentProvider?.name ?? null,
    },
    clock,
  );
  if (!priced.ok) return priced;
  const accountId = context.schoolAccountId ?? context.learnerId;
  const bumpChoice = await orderBumpForStart(db, {
    schoolId: context.schoolId,
    plan: selected.plan,
    currency: selected.school.currency.toUpperCase(),
    offerId: input.orderBumpOfferId,
    schoolAccountId: accountId,
  });
  if (!bumpChoice.ok) return error("conflict", { reason: bumpChoice.reason });
  const bump = bumpChoice.value;
  const pricing = withAddOn(priced.value, bump?.amountMinor ?? null);
  if (!pricing.free && !paymentProvider) {
    return error("conflict", { reason: "provider_unavailable" });
  }
  if (
    couponBelowMinimum(
      pricing,
      paymentProvider?.name ?? null,
      selected.school.currency.toUpperCase(),
    )
  ) {
    return couponRefused("coupon_below_minimum");
  }
  const trialEntity = {
    schoolId: context.schoolId,
    schoolAccountId: accountId,
    entityType: "community" as const,
    entityPublicId: selected.community.publicId,
    entityId: selected.community.id,
  };
  // A free trial: never for a free checkout, with an order bump or for a
  // member moving to another plan (a trial is for joining), and only while the
  // learner hasn't had one of this community.
  const offered =
    !pricing.free && paymentProvider && !bump && planChange !== "allowed"
      ? offeredTrial(selected.plan, paymentProvider.trials, {
          requiresApproval: !selected.community.autoAcceptMembers,
          hasDiscount: pricing.discountAmountMinor > 0,
        })
      : null;
  let trial = offered && (await isTrialAvailable(db, trialEntity)) ? offered : null;
  const now = clock.now();
  const row = {
    id: uuidv7(clock),
    publicId: createPublicId("chk", clock),
    schoolId: context.schoolId,
    schoolAccountId: accountId,
    communityId: selected.community.id,
    planId: selected.plan.id,
    provider: pricing.free ? ("free" as const) : paymentProvider!.name,
    idempotencyKey,
    providerCheckoutId: null,
    providerCheckoutUrl: null,
    status: "pending" as const,
    currency: selected.school.currency.toUpperCase(),
    amountMinor: pricing.amountMinor,
    ...checkoutDiscountValues(pricing),
    trialDays: trial?.days ?? null,
    trialEndsAt: trial ? trialEndsAt(trial.days, now) : null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
  try {
    await db.insert(schema.communityCheckoutAttempts).values(row);
  } catch (caught) {
    if (isUniqueViolation(caught, "community_checkout_school_idempotency_uidx")) {
      return error("conflict", { reason: "checkout_in_progress" });
    }
    throw caught;
  }
  const trialRef: TrialCheckoutRef = { checkout: "community", attemptId: row.id };
  if (trial && !(await reserveTrialUsage(db, trialEntity, trialRef, clock))) {
    // Another checkout used the trial meanwhile: this one is a normal paid one.
    trial = null;
    row.trialDays = null;
    row.trialEndsAt = null;
    await db
      .update(schema.communityCheckoutAttempts)
      .set({ trialDays: null, trialEndsAt: null })
      .where(eq(schema.communityCheckoutAttempts.id, row.id));
  }
  await insertMainCheckoutItem(
    db,
    {
      checkout: "community",
      attempt: row,
      communityId: selected.community.id,
      pricing: pricing.main,
    },
    clock,
  );
  // A member moving to another plan keeps the one they have until the new
  // one is paid for: their membership isn't staged as a pending request, and
  // a failed payment leaves it alone (this checkout doesn't own it).
  // Nor is a request with nothing left to pay: it stays on the plan the
  // learner paid for unless they pay for this one too.
  const keepsPaidRequest =
    !pricing.free &&
    existingLearnerMembership?.status === "pending" &&
    (
      await settledCommunityRequestIds(db, context.schoolId, [
        existingLearnerMembership.id,
      ])
    ).size > 0;
  let learnerMembership: LearnerMembershipRow;
  try {
    learnerMembership =
      (planChange === "allowed" || keepsPaidRequest) && existingLearnerMembership
        ? existingLearnerMembership
        : await stageCommunityMembership(
            db,
            context,
            selected.community,
            selected.plan,
            normalizedJoiningReason,
            clock,
            row.publicId,
          );
  } catch (caught) {
    // Another checkout of this learner created the membership first.
    if (!isUniqueViolation(caught, "learner_memberships_direct_entity_uidx")) {
      throw caught;
    }
    await db
      .update(schema.communityCheckoutAttempts)
      .set({ status: "failed", updatedAt: clock.now(), completedAt: clock.now() })
      .where(eq(schema.communityCheckoutAttempts.id, row.id));
    await releaseTrialUsage(db, trialRef, clock);
    return error("conflict", { reason: "checkout_in_progress" });
  }
  await db
    .update(schema.communityCheckoutAttempts)
    .set({ membershipId: learnerMembership.id, updatedAt: clock.now() })
    .where(eq(schema.communityCheckoutAttempts.id, row.id));
  const linkedRow = { ...row, membershipId: learnerMembership.id };
  const stagedAddOn: StagedAddOn | null = bump
    ? await stageAddOn(
        db,
        {
          ref: { checkout: "community", attemptId: row.id },
          attempt: row,
          schoolAccountId: accountId,
          bump,
        },
        clock,
      )
    : null;
  if (pricing.free) {
    let paid: CommunityCheckoutRow;
    const endedProductIds: string[] = [];
    try {
      paid = await fulfillFreeCheckout(
        db,
        linkedRow,
        selected.community,
        selected.plan,
        { ...context },
        clock,
        { planChange: planChange === "allowed", endedProductIds },
      );
    } catch (caught) {
      if (!(caught instanceof CouponLimitReachedError)) throw caught;
      await db
        .update(schema.communityCheckoutAttempts)
        .set({ status: "failed", updatedAt: clock.now(), completedAt: clock.now() })
        .where(eq(schema.communityCheckoutAttempts.id, row.id));
      await unstageLearnerMembership(
        db,
        learnerMembership.id,
        existingLearnerMembership,
      );
      return couponRefused(caught.reason);
    }
    if (planChange === "allowed") {
      await cancelSupersededCommunitySubscriptions(
        db,
        {
          schoolId: context.schoolId,
          checkoutId: paid.id,
          actorId: context.learnerPublicId,
          requestId: context.requestId,
        },
        clock,
        paymentProviderOverride,
      );
    }
    await notifyPaymentSucceeded(
      db,
      {
        resourceType: "community",
        providerPaymentId: `free_${paid.publicId}`,
        endedProductIds,
      },
      clock,
    );
    return {
      ok: true,
      value: checkoutToDto(
        paid,
        context.publicSchoolId,
        selected.community.publicId,
        selected.plan.publicId,
      ),
    };
  }
  let checkout: PaymentCheckoutResult;
  const charge = gatewayPricing(pricing.main);
  try {
    checkout = await paymentProvider!.createCheckout({
      ...(charge.discount ? { discount: charge.discount } : {}),
      ...(bump
        ? { addOn: { title: bump.addOnProduct.title, amountMinor: bump.amountMinor } }
        : {}),
      ...(trial ? { trial } : {}),
      paymentPlan: {
        kind: selected.plan.kind,
        amountMinor: charge.amountMinor,
        billingInterval: selected.plan.billingInterval,
        installmentCount: selected.plan.installmentCount,
        providerProductId: selected.plan.providerProductId,
      },
      product: { id: selected.community.publicId, title: selected.community.name },
      schoolName: selected.school.name,
      customer: { email: context.learnerEmail, name: context.learnerName },
      currency: row.currency,
      locale: selected.school.locale,
      returnUrl: input.returnUrl,
      metadata: {
        courselit_community_checkout_id: row.publicId,
        courselit_checkout_id: row.publicId,
        courselit_school_id: context.publicSchoolId,
        courselit_learner_id: context.learnerPublicId,
        courselit_community_id: selected.community.publicId,
        courselit_community_plan_id: selected.plan.publicId,
        ...(bump ? { courselit_add_on_product_id: bump.addOnProduct.publicId } : {}),
      },
    });
  } catch (thrown) {
    console.error("[CourseLit] Payment provider refused the checkout", {
      checkout: row.publicId,
      provider: paymentProvider!.name,
      error: thrown instanceof Error ? thrown.message : String(thrown),
    });
    reportError(thrown, "commerce.checkout_refused", {
      provider: paymentProvider!.name,
      entity_type: "community",
    });
    await db
      .update(schema.communityCheckoutAttempts)
      .set({ status: "failed", updatedAt: clock.now(), completedAt: clock.now() })
      .where(eq(schema.communityCheckoutAttempts.id, row.id));
    await releaseTrialUsage(db, trialRef, clock);
    await unstageLearnerMembership(db, learnerMembership.id, existingLearnerMembership);
    await unstageAddOn(db, stagedAddOn);
    await notifyCheckoutRefused(
      db,
      {
        schoolId: context.schoolId,
        provider: paymentProvider!.name,
        title: selected.community.name,
      },
      clock,
    );
    return error("conflict", { reason: "checkout_refused" });
  }
  const updatedAt = clock.now();
  await db
    .update(schema.communityCheckoutAttempts)
    .set({
      providerCheckoutId: checkout.checkoutId,
      providerCheckoutUrl: checkout.checkoutUrl,
      updatedAt,
    })
    .where(eq(schema.communityCheckoutAttempts.id, row.id));
  // A trial is charged nothing today; its first payment creates the invoice.
  if (!trial) {
    await db.insert(schema.communityInvoices).values({
      id: uuidv7(clock),
      publicId: createPublicId("inv", clock),
      paymentId: null,
      checkoutId: row.id,
      membershipId: linkedRow.membershipId,
      providerInvoiceId: null,
      status: "pending",
      currency: row.currency,
      amountMinor: row.amountMinor,
      couponCode: row.couponCode,
      discountAmountMinor: row.discountAmountMinor,
      issuedAt: updatedAt,
      updatedAt,
    });
  }
  return {
    ok: true,
    value: checkoutToDto(
      {
        ...linkedRow,
        providerCheckoutId: checkout.checkoutId,
        providerCheckoutUrl: checkout.checkoutUrl,
        updatedAt,
      },
      context.publicSchoolId,
      selected.community.publicId,
      selected.plan.publicId,
      checkout.checkoutData,
    ),
  };
}

export async function getLearnerCommunityCheckout(
  db: AppDb,
  context: CommunityCheckoutContext,
  checkoutPublicId: string,
): Promise<
  { ok: true; value: CommunityCheckoutDto } | { ok: false; error: PlatformError }
> {
  const row = await loadCheckout(db, context, checkoutPublicId);
  if (!row) return error("not_found");
  return {
    ok: true,
    value: checkoutToDto(
      row.attempt,
      context.publicSchoolId,
      row.community.publicId,
      row.plan.publicId,
    ),
  };
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function integerValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
}

function dateValue(value: unknown): Date | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  // Raw provider timestamps (Stripe, Razorpay) are Unix seconds.
  const date = new Date(typeof value === "number" && value < 1e12 ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function metadataFrom(data: Record<string, unknown>): Record<string, string> {
  const raw = data.metadata ?? data.custom_data;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function communityAttemptInScope(scope: PaymentWebhookScope) {
  return and(
    eq(schema.communityCheckoutAttempts.schoolId, scope.schoolId),
    eq(schema.communityCheckoutAttempts.provider, scope.provider),
  );
}

async function findEventCheckout(
  db: AppDb,
  data: Record<string, unknown>,
  scope: PaymentWebhookScope,
) {
  const metadata = metadataFrom(data);
  const checkoutPublicId =
    metadata.courselit_community_checkout_id ??
    (metadata.courselit_community_id ? metadata.courselit_checkout_id : undefined);
  if (checkoutPublicId) {
    const rows = await db
      .select({
        attempt: schema.communityCheckoutAttempts,
        community: schema.communities,
        plan: schema.storefrontPlans,
        school: schema.schools,
      })
      .from(schema.communityCheckoutAttempts)
      .innerJoin(
        schema.communities,
        eq(schema.communities.id, schema.communityCheckoutAttempts.communityId),
      )
      .innerJoin(
        schema.storefrontPlans,
        and(
          eq(schema.storefrontPlans.id, schema.communityCheckoutAttempts.planId),
          eq(schema.storefrontPlans.entityType, "community"),
        ),
      )
      .innerJoin(
        schema.schools,
        eq(schema.schools.id, schema.communityCheckoutAttempts.schoolId),
      )
      .where(and(eq(schema.communityCheckoutAttempts.publicId, checkoutPublicId), communityAttemptInScope(scope)))
      .limit(1);
    if (rows[0]) return rows[0];
  }
  const providerCheckoutId = stringValue(
    data.checkout_id ?? data.checkout_session_id ?? data.session_id,
  );
  const providerSubscriptionId = stringValue(data.subscription_id);
  if (!providerCheckoutId && providerSubscriptionId) {
    // Renewal events can lack checkout metadata; the subscription recorded
    // from the first payment still points at its checkout.
    const subscription = await findCommunitySubscription(db, providerSubscriptionId, scope);
    return subscription
      ? {
          attempt: subscription.attempt,
          community: subscription.community,
          plan: subscription.plan,
          school: subscription.school,
        }
      : null;
  }
  if (!providerCheckoutId) return null;
  const rows = await db
    .select({
      attempt: schema.communityCheckoutAttempts,
      community: schema.communities,
      plan: schema.storefrontPlans,
      school: schema.schools,
    })
    .from(schema.communityCheckoutAttempts)
    .innerJoin(
      schema.communities,
      eq(schema.communities.id, schema.communityCheckoutAttempts.communityId),
    )
    .innerJoin(
      schema.storefrontPlans,
      and(
        eq(schema.storefrontPlans.id, schema.communityCheckoutAttempts.planId),
        eq(schema.storefrontPlans.entityType, "community"),
      ),
    )
    .innerJoin(
      schema.schools,
      eq(schema.schools.id, schema.communityCheckoutAttempts.schoolId),
    )
    .where(and(eq(schema.communityCheckoutAttempts.providerCheckoutId, providerCheckoutId), communityAttemptInScope(scope)))
    .limit(1);
  return rows[0] ?? null;
}

async function findCommunitySubscription(
  db: AppDb,
  providerSubscriptionId: string,
  scope: PaymentWebhookScope,
) {
  const rows = await db
    .select({
      subscription: schema.communitySubscriptions,
      attempt: schema.communityCheckoutAttempts,
      community: schema.communities,
      plan: schema.storefrontPlans,
      school: schema.schools,
    })
    .from(schema.communitySubscriptions)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communitySubscriptions.checkoutId),
    )
    .innerJoin(
      schema.communities,
      eq(schema.communities.id, schema.communityCheckoutAttempts.communityId),
    )
    .innerJoin(
      schema.storefrontPlans,
      and(
        eq(schema.storefrontPlans.id, schema.communityCheckoutAttempts.planId),
        eq(schema.storefrontPlans.entityType, "community"),
      ),
    )
    .innerJoin(
      schema.schools,
      eq(schema.schools.id, schema.communityCheckoutAttempts.schoolId),
    )
    .where(
      and(
        eq(schema.communitySubscriptions.providerSubscriptionId, providerSubscriptionId),
        communityAttemptInScope(scope),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/** The school's community subscription with this provider id, for its trial state. */
async function communityTrialSubscription(
  db: AppDb,
  schoolId: string,
  providerSubscriptionId: string,
) {
  const rows = await db
    .select({ subscription: schema.communitySubscriptions })
    .from(schema.communitySubscriptions)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communitySubscriptions.checkoutId),
    )
    .where(
      and(
        eq(
          schema.communitySubscriptions.providerSubscriptionId,
          providerSubscriptionId,
        ),
        eq(schema.communityCheckoutAttempts.schoolId, schoolId),
      ),
    )
    .limit(1);
  return rows[0]?.subscription ?? null;
}

type EventCheckout = NonNullable<Awaited<ReturnType<typeof findEventCheckout>>>;

/**
 * `subscription.trial_started` for a trial checkout: the attempt becomes
 * `trial_started`, the subscription is recorded with its trial end, the
 * membership is activated (with the plan's included products) and linked,
 * and the learner's trial is used. Nothing is charged, so no invoice,
 * payment, purchase or revenue is recorded. A repeat changes nothing.
 *
 * A second trial (the learner completed another tab whose checkout no longer
 * holds the trial) is cancelled at the provider at once, with no charge, and
 * the attempt is cancelled.
 */
async function startCommunityTrial(
  db: AppDb,
  eventCheckout: EventCheckout,
  data: Record<string, unknown>,
  clock: Clock,
  requestId: string,
  paymentProvider?: PaymentProvider,
): Promise<"processed" | "ignored"> {
  const providerSubscriptionId = stringValue(data.subscription_id ?? data.id);
  if (!providerSubscriptionId) throw new Error("trial_subscription_missing");
  const ref: TrialCheckoutRef = {
    checkout: "community",
    attemptId: eventCheckout.attempt.id,
  };
  const outcome = await db.transaction(async (tx) => {
    const txDb = tx as unknown as AppDb;
    const now = clock.now();
    const current = (
      await tx
        .select()
        .from(schema.communityCheckoutAttempts)
        .where(eq(schema.communityCheckoutAttempts.id, eventCheckout.attempt.id))
        .limit(1)
    )[0];
    if (!current) throw new Error("community_checkout_missing");
    if (current.status === "trial_started" || current.status === "paid") {
      return "repeat" as const;
    }
    if (current.status !== "pending") return "ignored" as const;
    const previousMembership = current.schoolAccountId
      ? await findLearnerMembership(txDb, {
          schoolId: current.schoolId,
          schoolAccountId: current.schoolAccountId,
          entityType: "community",
          entityId: eventCheckout.community.publicId,
        })
      : null;
    // An erased learner, or one staff rejected since, gets no trial.
    if (!current.schoolAccountId || previousMembership?.status === "rejected") {
      return "refused" as const;
    }
    // The first trial to start claims the learner's one trial.
    const usage = await claimTrialUsageAtStart(
      txDb,
      {
        schoolId: current.schoolId,
        schoolAccountId: current.schoolAccountId,
        entityType: "community",
        entityPublicId: eventCheckout.community.publicId,
        entityId: current.communityId,
      },
      ref,
      clock,
    );
    if (usage === "not_held") return "second_trial" as const;
    const membershipStatus = communityJoinStatus({
      autoAcceptMembers: eventCheckout.community.autoAcceptMembers,
      previousStatus: previousMembership?.status ?? null,
    });
    const learnerMembership = await upsertLearnerMembership(
      txDb,
      {
        schoolId: current.schoolId,
        learnerId: current.schoolAccountId,
        entityType: "community",
        entityId: eventCheckout.community.publicId,
        paymentPlanId: eventCheckout.plan.publicId,
        status: membershipStatus,
        role: membershipStatus === "active" ? "post" : "comment",
        sessionId: current.publicId,
        subscriptionId: providerSubscriptionId,
        subscriptionMethod: current.provider,
      },
      clock,
    );
    await activateCommunityPlan(
      txDb,
      {
        schoolId: current.schoolId,
        publicSchoolId: eventCheckout.school.publicId,
        learnerId: current.schoolAccountId,
        learnerPublicId: "payment:webhook",
        learnerEmail: "",
        learnerName: "",
        requestId,
      },
      eventCheckout.community,
      eventCheckout.plan,
      clock,
      "",
      { firstPayment: true },
    );
    // The provider's trial end wins over the one computed at checkout start.
    const endsAt =
      dateValue(data.trial_ends_at) ??
      current.trialEndsAt ??
      trialEndsAt(current.trialDays!, now);
    const subscriptionValues = {
      membershipId: learnerMembership.id,
      status: "active" as const,
      currentPeriodEnd: dateValue(
        data.current_period_end,
      ),
      cancelAt: dateValue(data.cancel_at),
      trialEndsAt: endsAt,
      updatedAt: now,
    };
    const existing = (
      await tx
        .select({
          id: schema.communitySubscriptions.id,
          checkoutId: schema.communitySubscriptions.checkoutId,
        })
        .from(schema.communitySubscriptions)
        .where(
          eq(
            schema.communitySubscriptions.providerSubscriptionId,
            providerSubscriptionId,
          ),
        )
        .limit(1)
    )[0];
    // The trial start only ever describes its own checkout's subscription.
    if (existing && existing.checkoutId !== current.id) {
      throw new Error("subscription_checkout_mismatch");
    }
    if (existing) {
      await tx
        .update(schema.communitySubscriptions)
        .set(subscriptionValues)
        .where(eq(schema.communitySubscriptions.id, existing.id));
    } else {
      await tx.insert(schema.communitySubscriptions).values({
        id: uuidv7(clock),
        publicId: createPublicId("sub", clock),
        checkoutId: current.id,
        providerSubscriptionId,
        trialConvertedAt: null,
        trialReminderSentAt: null,
        createdAt: now,
        ...subscriptionValues,
      });
    }
    await tx
      .update(schema.communityCheckoutAttempts)
      .set({
        status: "trial_started",
        membershipId: learnerMembership.id,
        trialEndsAt: endsAt,
        updatedAt: now,
      })
      .where(eq(schema.communityCheckoutAttempts.id, current.id));
    // Completed, so its expiry can't release the trial that just started.
    await tx
      .update(schema.storefrontCheckoutSessions)
      .set({ status: "completed", updatedAt: now })
      .where(eq(schema.storefrontCheckoutSessions.communityCheckoutId, current.id));
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: current.schoolId,
      actorId: "payment:webhook",
      action: "community_checkout.trial_started",
      resourceType: "community_checkout",
      resourceId: current.publicId,
      requestId,
      createdAt: now,
    });
    return "started" as const;
  });
  if (outcome === "repeat") return "processed";
  if (outcome === "ignored") return "ignored";
  if (outcome === "refused" || outcome === "second_trial") {
    // Cancel before recording it, so a provider failure is retried and the
    // learner is never charged for a trial they can't have.
    if (!paymentProvider?.cancelSubscription) throw new Error("provider_unavailable");
    await paymentProvider.cancelSubscription(providerSubscriptionId);
    const now = clock.now();
    await db.transaction(async (tx) => {
      const cancelled = await tx
        .update(schema.communityCheckoutAttempts)
        .set({ status: "cancelled", updatedAt: now, completedAt: now })
        .where(
          and(
            eq(schema.communityCheckoutAttempts.id, eventCheckout.attempt.id),
            eq(schema.communityCheckoutAttempts.status, "pending"),
          ),
        )
        .returning();
      // The membership is left as it is: a later checkout or staff own it.
      if (cancelled[0]) await releaseTrialUsage(tx as unknown as AppDb, ref, clock);
    });
    return "processed";
  }
  await notifyTrialStarted(
    db,
    { resourceType: "community", checkoutId: eventCheckout.attempt.id },
    clock,
  );
  return "processed";
}

async function revokeIncludedProductAccess(
  tx: AppDb,
  schoolId: string,
  learnerId: string,
  plan: typeof schema.storefrontPlans.$inferSelect,
  clock: Clock,
  status: "expired" | "payment_failed",
  options?: { cancelSubscription?: boolean; paymentProvider?: PaymentProvider | null },
) {
  // Queried by plan, not by the plan's list, so all-products plans (whose list
  // is empty) and products removed from the list since are revoked too.
  const memberships = await tx
    .select({ id: schema.learnerMemberships.id })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, schoolId),
        eq(schema.learnerMemberships.schoolAccountId, learnerId),
        eq(schema.learnerMemberships.entityType, "product"),
        eq(schema.learnerMemberships.isIncludedInPlan, true),
        eq(schema.learnerMemberships.paymentPlanId, plan.publicId),
        eq(schema.learnerMemberships.status, "active"),
      ),
    );
  for (const membership of memberships) {
    await revokeLearnerMembership(tx, membership.id, status, clock, options);
  }
}

export async function revokeCommunityAccess(
  tx: AppDb,
  attempt: CommunityCheckoutRow,
  plan: typeof schema.storefrontPlans.$inferSelect,
  clock: Clock,
  status: "expired" | "payment_failed",
  options?: { cancelSubscription?: boolean; paymentProvider?: PaymentProvider | null },
) {
  // A later checkout for the same community now owns the membership: this
  // one's failure, refund or dispute leaves that access alone.
  const owned = attempt.membershipId
    ? (await membershipSessionId(tx, attempt.membershipId)) === attempt.publicId
    : true;
  const passedOn =
    owned && status === "expired" && (await passOnCommunityMembership(tx, attempt, clock));
  if (attempt.membershipId && owned && !passedOn) {
    // A join request still waiting for staff stays a request when a payment
    // fails: marking it `payment_failed` would read as a member staff had
    // let in, and a recovered payment would then let it in unapproved. One
    // staff rejected stays rejected, whatever happens to its billing.
    const standing = await standingMembershipStatus(tx, attempt.membershipId);
    const keepsStatus =
      standing === "rejected" || (status === "payment_failed" && standing === "pending");
    if (!keepsStatus) {
      await revokeLearnerMembership(tx, attempt.membershipId, status, clock, options);
    }
  }
  await revokeAddOn(
    tx,
    { checkout: "community", attempt },
    status,
    clock,
  );
  // An erased learner has no included-product access left to revoke.
  if (owned && !passedOn && attempt.schoolAccountId) {
    await revokeIncludedProductAccess(
      tx,
      attempt.schoolId,
      attempt.schoolAccountId,
      plan,
      clock,
      status,
      options,
    );
  }
}

/**
 * Passes a membership whose purchase ended to another purchase of the same
 * community the learner still has, with that plan's products. Returns false
 * when there is none, and the membership ends.
 */
async function passOnCommunityMembership(
  tx: AppDb,
  attempt: CommunityCheckoutRow,
  clock: Clock,
): Promise<boolean> {
  if (!attempt.membershipId) return false;
  const [membership] = await tx
    .select()
    .from(schema.learnerMemberships)
    .where(eq(schema.learnerMemberships.id, attempt.membershipId))
    .limit(1);
  const status = membership && standingStatus(membership);
  // A membership that ended or was rejected isn't brought back.
  if (status !== "active" && status !== "payment_failed" && status !== "pending") {
    return false;
  }
  const standing = await standingPurchase(
    tx,
    { type: "community", id: attempt.communityId },
    attempt,
  );
  if (!standing) return false;
  const passed = await upsertLearnerMembership(
    tx,
    {
      schoolId: membership!.schoolId,
      schoolAccountId: membership!.schoolAccountId,
      entityType: "community",
      entityId: membership!.entityId,
      paymentPlanId: standing.plan.publicId,
      // A join request keeps waiting for staff.
      status: status === "pending" ? "pending" : "active",
      sessionId: standing.sessionId,
      subscriptionId: standing.subscriptionId,
      subscriptionMethod: standing.subscriptionMethod,
    },
    clock,
  );
  if (passed.status === "active") {
    await grantIncludedProducts(tx, passed, standing.plan, passed, clock);
    await revokeReplacedPlanProducts(tx, passed.id, standing.plan.publicId, clock);
  }
  return true;
}

async function membershipSessionId(db: AppDb, membershipId: string): Promise<string | null> {
  const [row] = await db
    .select({ sessionId: schema.learnerMemberships.sessionId })
    .from(schema.learnerMemberships)
    .where(eq(schema.learnerMemberships.id, membershipId))
    .limit(1);
  return row?.sessionId ?? null;
}

/**
 * Whether a checkout moves an active member to another plan and hasn't been
 * paid yet. Such a checkout doesn't stage the membership, so the membership
 * still belongs to the checkout of the plan the member is on.
 */
export async function awaitingPlanChangePayment(
  db: AppDb,
  attempt: Pick<CommunityCheckoutRow, "status" | "publicId" | "membershipId">,
): Promise<boolean> {
  if (attempt.status === "paid" || !attempt.membershipId) return false;
  const [membership] = await db
    .select({
      status: schema.learnerMemberships.status,
      sessionId: schema.learnerMemberships.sessionId,
    })
    .from(schema.learnerMemberships)
    .where(eq(schema.learnerMemberships.id, attempt.membershipId))
    .limit(1);
  return membership?.status === "active" && membership.sessionId !== attempt.publicId;
}

/** The status a membership has, or returns to when its ban or suspension ends. */
async function standingMembershipStatus(
  db: AppDb,
  membershipId: string,
): Promise<LearnerMembershipRow["status"] | null> {
  const [row] = await db
    .select({
      status: schema.learnerMemberships.status,
      statusBeforeBan: schema.learnerMemberships.statusBeforeBan,
    })
    .from(schema.learnerMemberships)
    .where(eq(schema.learnerMemberships.id, membershipId))
    .limit(1);
  return row ? standingStatus(row) : null;
}

async function membershipStatus(
  db: AppDb,
  membershipId: string,
): Promise<LearnerMembershipRow["status"] | null> {
  const [row] = await db
    .select({ status: schema.learnerMemberships.status })
    .from(schema.learnerMemberships)
    .where(eq(schema.learnerMemberships.id, membershipId))
    .limit(1);
  return row?.status ?? null;
}

/**
 * Money that reaches a membership staff already turned away (the learner
 * paid after their request was rejected, or a subscription came back to
 * life) is given back and its billing stopped; the membership stays
 * rejected. A provider failure throws, so the webhook is retried.
 */
async function refundRejectedCommunityMembership(
  db: AppDb,
  input: { schoolId: string; membershipId: string; requestId: string },
  clock: Clock,
  paymentProvider?: PaymentProvider,
) {
  const result = await refundAndStopCommunityMembershipBilling(
    db,
    { ...input, actorId: "payment:webhook" },
    clock,
    paymentProvider,
  );
  if (!result.ok) throw new Error("rejected_membership_refund_failed");
}

/**
 * Remove access granted by a community payment plan when a learner leaves.
 * Membership deletion belongs to the communities service; this helper keeps
 * the entitlement cleanup in the commerce module alongside webhook revocation.
 */
export async function revokeCommunityMembershipAccess(
  tx: AppDb,
  input: {
    schoolId: string;
    learnerId: string;
    membershipId: string;
  },
  clock: Clock,
  options?: { cancelSubscription?: boolean; paymentProvider?: PaymentProvider | null },
) {
  const membership = (
    await tx
      .select()
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.id, input.membershipId))
      .limit(1)
  )[0];
  if (
    !membership ||
    membership.schoolId !== input.schoolId ||
    membership.schoolAccountId !== input.learnerId ||
    membership.entityType !== "community"
  ) {
    return;
  }
  await revokeLearnerMembership(tx, membership.id, "expired", clock, options);
}

async function ensureCommunitySubscription(
  tx: AppDb,
  scope: PaymentWebhookScope,
  checkoutId: string,
  providerSubscriptionId: string,
  data: Record<string, unknown>,
  clock: Clock,
  membershipId?: string | null,
) {
  const now = clock.now();
  // Only the subscription's own period end counts. A Stripe invoice's
  // `period_end` is the end of the period it bills (for the first charge
  // after a trial, the trial's end), not when access runs to.
  const currentPeriodEnd = dateValue(data.current_period_end);
  const cancelAt = dateValue(data.cancel_at ?? data.cancelled_at);
  const existing = (
    await tx
      .select({ subscription: schema.communitySubscriptions })
      .from(schema.communitySubscriptions)
      .innerJoin(schema.communityCheckoutAttempts, eq(schema.communityCheckoutAttempts.id, schema.communitySubscriptions.checkoutId))
      .where(
        and(
          eq(schema.communitySubscriptions.providerSubscriptionId, providerSubscriptionId),
          communityAttemptInScope(scope),
        ),
      )
      .limit(1)
  )[0]?.subscription;
  if (existing) {
    // A payment never revives a subscription that already ended (e.g. a
    // paid-off installment plan cancelled after its last charge).
    const terminal = existing.status === "cancelled" || existing.status === "expired";
    const next = {
      status: terminal ? existing.status : ("active" as const),
      currentPeriodEnd: currentPeriodEnd ?? existing.currentPeriodEnd,
      cancelAt: cancelAt ?? existing.cancelAt,
      membershipId: membershipId ?? existing.membershipId,
      updatedAt: now,
    };
    await tx
      .update(schema.communitySubscriptions)
      .set(next)
      .where(eq(schema.communitySubscriptions.id, existing.id));
    return { ...existing, ...next };
  }
  const row = {
    id: uuidv7(clock),
    publicId: createPublicId("sub", clock),
    checkoutId,
    membershipId: membershipId ?? null,
    providerSubscriptionId,
    status: "active" as const,
    currentPeriodEnd,
    cancelAt,
    createdAt: now,
    updatedAt: now,
  };
  await tx.insert(schema.communitySubscriptions).values(row);
  return row;
}

/** Whether every installment of the plan has been paid through this checkout. */
async function communityInstallmentPlanPaidOff(
  db: AppDb,
  checkoutId: string,
  plan: Pick<typeof schema.storefrontPlans.$inferSelect, "kind" | "installmentCount">,
): Promise<boolean> {
  if (plan.kind !== "installment" || !plan.installmentCount) return false;
  const paid = await db
    .select({ id: schema.communityInvoices.id })
    .from(schema.communityInvoices)
    .where(
      and(
        eq(schema.communityInvoices.checkoutId, checkoutId),
        eq(schema.communityInvoices.status, "paid"),
      ),
    );
  return paid.length >= plan.installmentCount;
}

/** Find the recorded community payment a refund or dispute refers to. */
async function findRefundedCommunityPayment(
  db: AppDb,
  data: Record<string, unknown>,
  scope: PaymentWebhookScope,
) {
  const paymentId = stringValue(data.payment_id);
  if (paymentId) {
    const byId = (
      await db
        .select({ payment: schema.communityPayments })
        .from(schema.communityPayments)
        .innerJoin(schema.communityCheckoutAttempts, eq(schema.communityCheckoutAttempts.id, schema.communityPayments.checkoutId))
        .where(
          and(
            eq(schema.communityPayments.providerPaymentId, paymentId),
            communityAttemptInScope(scope),
          ),
        )
        .limit(1)
    )[0];
    if (byId) return byId.payment;
  }
  const invoiceId = stringValue(data.invoice_id);
  if (invoiceId) {
    const byInvoice = (
      await db
        .select({ payment: schema.communityPayments })
        .from(schema.communityInvoices)
        .innerJoin(
          schema.communityPayments,
          eq(schema.communityPayments.id, schema.communityInvoices.paymentId),
        )
        .innerJoin(schema.communityCheckoutAttempts, eq(schema.communityCheckoutAttempts.id, schema.communityPayments.checkoutId))
        .where(
          and(
            eq(schema.communityInvoices.providerInvoiceId, invoiceId),
            communityAttemptInScope(scope),
          ),
        )
        .limit(1)
    )[0];
    if (byInvoice) return byInvoice.payment;
  }
  return null;
}

/** A paid checkout, or one whose free trial started: nothing undoes it but a refund. */
function isFinalCheckoutStatus(status: CommunityCheckoutStatus): boolean {
  return status === "paid" || status === "trial_started";
}

/**
 * Drops the trial from a pending trial checkout the provider charged instead:
 * the attempt becomes a normal paid checkout and the trial usage it reserved
 * is given back (the paid checkout then counts against a later trial).
 */
async function dropCommunityTrial(
  db: AppDb,
  attempt: CommunityCheckoutRow,
  clock: Clock,
): Promise<CommunityCheckoutRow> {
  const now = clock.now();
  await db.transaction(async (tx) => {
    await tx
      .update(schema.communityCheckoutAttempts)
      .set({ trialDays: null, trialEndsAt: null, updatedAt: now })
      .where(
        and(
          eq(schema.communityCheckoutAttempts.id, attempt.id),
          eq(schema.communityCheckoutAttempts.status, "pending"),
        ),
      );
    await releaseTrialUsage(
      tx as unknown as AppDb,
      { checkout: "community", attemptId: attempt.id },
      clock,
    );
  });
  return { ...attempt, trialDays: null, trialEndsAt: null, updatedAt: now };
}

/** Returns null when the event belongs to the product storefront. */
export async function processCommunityPaymentEvent(
  db: AppDb,
  scope: PaymentWebhookScope,
  eventType: string,
  data: Record<string, unknown>,
  clock: Clock,
  requestId: string,
  paymentProvider?: PaymentProvider,
): Promise<"processed" | "ignored" | null> {
  const eventCheckout = await findEventCheckout(db, data, scope);
  if (eventType === "subscription.trial_started") {
    if (!eventCheckout) return null;
    if (!eventCheckout.attempt.trialDays) return "ignored";
    return startCommunityTrial(
      db,
      eventCheckout,
      data,
      clock,
      requestId,
      paymentProvider,
    );
  }
  // A trial checkout's other events wait (by failing, so the provider
  // retries them) until its trial is recorded: applied first, they would
  // treat it as a paid subscription. Not forever: see
  // `pendingTrialEventHandling`.
  const pendingTrial = eventCheckout
    ? pendingTrialEventHandling(
        eventCheckout.attempt,
        eventType,
        integerValue(data.amount ?? data.total_amount),
        clock.now(),
      )
    : "apply";
  if (pendingTrial === "wait") throw new Error("community_trial_not_started");
  if (pendingTrial === "charged") {
    // The provider charged instead of starting the trial: no trial happened,
    // so this is a normal first payment.
    eventCheckout!.attempt = await dropCommunityTrial(
      db,
      eventCheckout!.attempt,
      clock,
    );
  }
  const paymentId = stringValue(data.payment_id);
  const providerSubscriptionId = stringValue(data.subscription_id ?? data.id);
  if (!eventCheckout && !paymentId && !providerSubscriptionId) return null;
  if (eventCheckout) {
    const now = clock.now();
    if (eventType === "payment.succeeded") {
      if (!paymentId) return "ignored";
      const amount = integerValue(data.amount ?? data.total_amount);
      const currency = stringValue(
        data.currency ?? data.billing_currency,
      )?.toUpperCase();
      if (amount === null || !currency) throw new Error("payment_amount_missing");
      let rejectedMembershipId = null as string | null;
      // Products a move to this plan took away, for the learner's receipt.
      let endedProductIds: string[] = [];
      if (
        !acceptedPaymentAmounts(eventCheckout.attempt).includes(amount) ||
        currency !== eventCheckout.attempt.currency
      ) {
        throw new Error("payment_amount_mismatch");
      }
      const discount = paymentDiscount(eventCheckout.attempt, amount);
      const effect = await subscriptionPaymentEffect(
        db,
        {
          checkout: "community",
          attemptId: eventCheckout.attempt.id,
          plan: eventCheckout.plan,
          providerPaymentId: paymentId,
          providerSubscriptionId: stringValue(data.subscription_id),
          providerInvoiceId: stringValue(data.invoice_id),
        },
        paymentProvider,
      );
      await db.transaction(async (tx) => {
        const current = (
          await tx
            .select()
            .from(schema.communityCheckoutAttempts)
            .where(eq(schema.communityCheckoutAttempts.id, eventCheckout.attempt.id))
            .limit(1)
        )[0];
        if (!current) throw new Error("community_checkout_missing");
        const providerInvoiceId = stringValue(data.invoice_id);
        // One charge can be reported by several events with different
        // payment ids; the provider invoice id ties them together.
        const existingPayment =
          (
            await tx
              .select()
              .from(schema.communityPayments)
              .where(eq(schema.communityPayments.providerPaymentId, paymentId))
              .limit(1)
          )[0] ??
          (providerInvoiceId
            ? (
                await tx
                  .select({ payment: schema.communityPayments })
                  .from(schema.communityInvoices)
                  .innerJoin(
                    schema.communityPayments,
                    eq(schema.communityPayments.id, schema.communityInvoices.paymentId),
                  )
                  .where(eq(schema.communityInvoices.providerInvoiceId, providerInvoiceId))
                  .limit(1)
              )[0]?.payment
            : undefined);
        const isNewPayment = !existingPayment;
        let payment = existingPayment;
        if (payment && payment.checkoutId !== current.id)
        throw new Error("payment_checkout_mismatch");
        // A late duplicate of a refunded or disputed charge restores nothing.
        if (payment && (payment.status === "refunded" || payment.status === "disputed")) {
          return;
        }
        const recordedMembership = current.schoolAccountId
          ? await findLearnerMembership(tx as unknown as AppDb, {
              schoolId: current.schoolId,
              schoolAccountId: current.schoolAccountId,
              entityType: "community",
              entityId: eventCheckout.community.publicId,
            })
          : null;
        // A late payment for a subscription that is over is only recorded: no
        // later event would end the access it gave. One for a request staff
        // turned away is refunded below, as usual.
        const endedBilling =
          effect === "ended" && recordedMembership?.status !== "rejected";
        // A renewal of billing a plan change replaced (its cancellation
        // failed or hadn't reached the gateway yet) is recorded, but never
        // moves the member back to the old plan.
        const recordOnly =
          endedBilling ||
          Boolean(
            (
              await tx
                .select({ id: schema.communitySubscriptions.id })
                .from(schema.communitySubscriptions)
                .where(
                  and(
                    eq(schema.communitySubscriptions.checkoutId, current.id),
                    isNotNull(schema.communitySubscriptions.supersededByCheckoutId),
                  ),
                )
                .limit(1)
            )[0],
          );
        // A learner erased since the checkout began is gone: the payment is
        // still recorded (money moved), but there is nobody to grant access to.
        const previousMembership = recordOnly ? null : recordedMembership;
        // Paying doesn't let a learner skip "Only people I approve": the
        // request waits, paid, for staff (rejecting it refunds the payment).
        const membershipStatus = communityJoinStatus({
          autoAcceptMembers: eventCheckout.community.autoAcceptMembers,
          previousStatus: previousMembership?.status ?? null,
        });
        // The first payment of a move to another plan: the old plan's
        // billing is replaced once this is recorded.
        const movingPlan =
          current.status !== "paid" &&
          communityPlanChange(previousMembership, eventCheckout.plan) === "allowed";
        const learnerMembership =
          current.schoolAccountId && !recordOnly
            ? await upsertLearnerMembership(
                tx as unknown as AppDb,
                {
                  schoolId: current.schoolId,
                  learnerId: current.schoolAccountId,
                  entityType: "community",
                  entityId: eventCheckout.community.publicId,
                  paymentPlanId: eventCheckout.plan.publicId,
                  status: membershipStatus,
                  // A member changing plans keeps their role.
                  role:
                    previousMembership?.status === "active" &&
                    membershipStatus === "active"
                      ? previousMembership.role
                      : membershipStatus === "active"
                        ? "post"
                        : "comment",
                  sessionId: current.publicId,
                  requestedAt: now,
                },
                clock,
              )
            : null;
        if (learnerMembership?.status === "rejected") {
          rejectedMembershipId = learnerMembership.id;
        }
        if (learnerMembership && movingPlan) {
          // The old plan's subscription no longer belongs to the membership;
          // this checkout's own one is linked below once it is known.
          await tx
            .update(schema.learnerMemberships)
            .set({ subscriptionId: null, subscriptionMethod: null, updatedAt: now })
            .where(eq(schema.learnerMemberships.id, learnerMembership.id));
          await supersedeCommunitySubscriptions(
            tx as unknown as AppDb,
            {
              schoolId: current.schoolId,
              membershipId: learnerMembership.id,
              checkoutId: current.id,
            },
            clock,
          );
        }
        const paymentMembershipId =
          learnerMembership?.id ?? (recordOnly ? current.membershipId : null);
        if (learnerMembership && current.membershipId !== learnerMembership.id) {
          await tx
            .update(schema.communityCheckoutAttempts)
            .set({ membershipId: learnerMembership.id, updatedAt: now })
            .where(eq(schema.communityCheckoutAttempts.id, current.id));
        }
        // A rejected learner is refunded below, which takes the add-on back.
        if (learnerMembership && learnerMembership.status !== "rejected") {
          await activateAddOn(
            tx as unknown as AppDb,
            {
              ref: { checkout: "community", attemptId: current.id },
              schoolId: current.schoolId,
              schoolAccountId: current.schoolAccountId,
              attemptPublicId: current.publicId,
              recordPurchase: isNewPayment,
            },
            clock,
          );
        }
        if (!payment) {
          payment = {
            id: uuidv7(clock),
            publicId: createPublicId("pay", clock),
            checkoutId: current.id,
            membershipId: paymentMembershipId,
            providerPaymentId: paymentId,
            kind:
              eventCheckout.plan.kind === "subscription"
                ? ("subscription" as const)
                : eventCheckout.plan.kind === "installment"
                  ? ("installment" as const)
                  : ("one_time" as const),
            status: "succeeded" as const,
            currency,
            refundedAmountMinor: 0,
            amountMinor: amount,
            ...discount,
            occurredAt: new Date(
              stringValue(data.created_at ?? data.timestamp) ?? now.toISOString(),
            ),
            createdAt: now,
            updatedAt: now,
          };
          await tx.insert(schema.communityPayments).values(payment);
        }
        const invoice = (
          await tx
            .select()
            .from(schema.communityInvoices)
            .where(
              or(
                eq(schema.communityInvoices.paymentId, payment.id),
                and(
                  eq(schema.communityInvoices.checkoutId, current.id),
                  eq(schema.communityInvoices.status, "pending"),
                ),
              ),
            )
            .limit(1)
        )[0];
        if (invoice) {
          await tx
            .update(schema.communityInvoices)
            .set({
              paymentId: payment.id,
              membershipId: paymentMembershipId,
              providerInvoiceId:
                stringValue(data.invoice_id) ?? invoice.providerInvoiceId,
              status: "paid",
              currency,
              amountMinor: amount,
              ...discount,
              updatedAt: now,
            })
            .where(eq(schema.communityInvoices.id, invoice.id));
        } else {
          await tx.insert(schema.communityInvoices).values({
            id: uuidv7(clock),
            publicId: createPublicId("inv", clock),
            paymentId: payment.id,
            checkoutId: current.id,
            membershipId: paymentMembershipId,
            providerInvoiceId: stringValue(data.invoice_id),
            status: "paid",
            currency,
            amountMinor: amount,
            ...discount,
            issuedAt: now,
            updatedAt: now,
          });
        }
        if (isNewPayment) {
          // The code is used only once a payment succeeds; renewals of the
          // same purchase count nothing more.
          await recordCouponRedemption(
            tx as unknown as AppDb,
            {
              schoolId: current.schoolId,
              couponId: current.couponId,
              schoolAccountId: current.schoolAccountId,
              entityType: "community",
              checkoutPublicId: current.publicId,
              currency,
              amountMinor: amount,
              discountAmountMinor: discount.discountAmountMinor,
            },
            clock,
          );
        }
        if (recordOnly) {
          if (current.status !== "paid") {
            await tx
              .update(schema.communityCheckoutAttempts)
              .set({ status: "paid", updatedAt: now, completedAt: now })
              .where(eq(schema.communityCheckoutAttempts.id, current.id));
          }
        } else if (current.status !== "paid" && current.schoolAccountId) {
          await activateCommunityPlan(
            tx as unknown as AppDb,
            {
              schoolId: current.schoolId,
              publicSchoolId: eventCheckout.school.publicId,
              learnerId: current.schoolAccountId,
              learnerPublicId: "payment:webhook",
              learnerEmail: "",
              learnerName: "",
              requestId,
            },
            eventCheckout.community,
            eventCheckout.plan,
            clock,
            "",
            { firstPayment: true },
          );
          if (learnerMembership && movingPlan) {
            endedProductIds = await revokeReplacedPlanProducts(
              tx as unknown as AppDb,
              learnerMembership.id,
              eventCheckout.plan.publicId,
              clock,
            );
          }
          await tx
            .update(schema.communityCheckoutAttempts)
            .set({ status: "paid", updatedAt: now, completedAt: now })
            .where(eq(schema.communityCheckoutAttempts.id, current.id));
        } else if (
          current.schoolAccountId &&
          learnerMembership?.status === "active" &&
          previousMembership?.status !== "active"
        ) {
          // A renewal that recovers a lapsed membership (after `past_due`)
          // brings back the plan's included products too.
          await grantIncludedProducts(
            tx as unknown as AppDb,
            { schoolId: current.schoolId, schoolAccountId: current.schoolAccountId },
            eventCheckout.plan,
            learnerMembership,
            clock,
          );
        }
        // The first payment after a free trial converts it.
        if (!endedBilling)
          await tx
            .update(schema.communitySubscriptions)
            .set({ trialConvertedAt: now, updatedAt: now })
            .where(
              and(
                eq(schema.communitySubscriptions.checkoutId, current.id),
                isNotNull(schema.communitySubscriptions.trialEndsAt),
                isNull(schema.communitySubscriptions.trialConvertedAt),
              ),
            );
        if (isNewPayment && current.schoolAccountId) {
          await recordActivity(
            tx as unknown as AppDb,
            {
              schoolId: current.schoolId,
              actorId: current.schoolAccountId,
              type: ActivityType.PURCHASED,
              entityId: eventCheckout.community.publicId,
              metadata: {
                // The add-on is recorded as its own purchase.
                amountMinor: Math.max(
                  0,
                  amount -
                    (await addOnAmountMinor(tx as unknown as AppDb, {
                      checkout: "community",
                      attemptId: current.id,
                    })),
                ),
                currency,
                purchaseId: current.publicId,
              },
            },
            clock,
          );
        }
        const recurringPlan =
          eventCheckout.plan.kind === "subscription" ||
          eventCheckout.plan.kind === "installment";
        // A payment event may omit the subscription id; it may already be
        // known from an earlier subscription event.
        const subscriptionId =
          stringValue(data.subscription_id) ??
          (recurringPlan
            ? (
                await tx
                  .select({ id: schema.communitySubscriptions.providerSubscriptionId })
                  .from(schema.communitySubscriptions)
                  .where(eq(schema.communitySubscriptions.checkoutId, current.id))
                  .limit(1)
              )[0]?.id ?? null
            : null);
        let subscription: Awaited<
          ReturnType<typeof ensureCommunitySubscription>
        > | null = null;
        if (subscriptionId && recurringPlan && !endedBilling) {
          if (effect === "resumed") {
            // Recorded as ended, but the provider still runs it.
            await tx
              .update(schema.communitySubscriptions)
              .set({ status: "active", cancelAt: null, updatedAt: now })
              .where(
                and(
                  eq(schema.communitySubscriptions.checkoutId, current.id),
                  eq(
                    schema.communitySubscriptions.providerSubscriptionId,
                    subscriptionId,
                  ),
                ),
              );
          }
          subscription = await ensureCommunitySubscription(
            tx as unknown as AppDb,
            scope,
            current.id,
            subscriptionId,
            data,
            clock,
            learnerMembership?.id ?? null,
          );
          if (learnerMembership) {
            await tx
              .update(schema.learnerMemberships)
              .set({
                subscriptionId,
                subscriptionMethod: current.provider,
                updatedAt: now,
              })
              .where(eq(schema.learnerMemberships.id, learnerMembership.id));
          }
        }
        if (
          subscriptionId &&
          subscription &&
          subscription.status !== "cancelled" &&
          subscription.status !== "expired" &&
          (await communityInstallmentPlanPaidOff(
            tx as unknown as AppDb,
            current.id,
            eventCheckout.plan,
          ))
        ) {
          // The last installment is paid: stop the provider charging again.
          // Razorpay ends the subscription itself after `total_count` charges.
          if (data.subscription_completed !== true) {
            if (!paymentProvider?.cancelSubscription) {
              throw new Error("provider_unavailable");
            }
            await paymentProvider.cancelSubscription(subscriptionId);
          }
          await tx
            .update(schema.communitySubscriptions)
            .set({ status: "cancelled", cancelAt: now, updatedAt: now })
            .where(eq(schema.communitySubscriptions.id, subscription.id));
        }
        await tx.insert(schema.auditEvents).values({
          id: uuidv7(clock),
          schoolId: current.schoolId,
          actorId: "payment:webhook",
          action: "community_payment.succeeded",
          resourceType: "community_payment",
          resourceId: payment.publicId,
          requestId,
          createdAt: now,
        });
      });
      if (rejectedMembershipId) {
        // Paid after staff rejected the request: refund it rather than
        // announce a sale or send a receipt for access they don't have.
        await refundRejectedCommunityMembership(
          db,
          {
            schoolId: eventCheckout.attempt.schoolId,
            membershipId: rejectedMembershipId,
            requestId,
          },
          clock,
          paymentProvider,
        );
        return "processed";
      }
      // Stop the billing this checkout's plan replaced. Runs on every
      // payment of the checkout, so a cancellation that failed is retried.
      await cancelSupersededCommunitySubscriptions(
        db,
        {
          schoolId: eventCheckout.attempt.schoolId,
          checkoutId: eventCheckout.attempt.id,
          actorId: "payment:webhook",
          requestId,
        },
        clock,
        paymentProvider,
      );
      await notifyPaymentSucceeded(
        db,
        { resourceType: "community", providerPaymentId: paymentId, endedProductIds },
        clock,
      );
      return "processed";
    }
    if (eventType === "payment.failed" || eventType === "payment.cancelled") {
      await db.transaction(async (tx) => {
        const current = (
          await tx
            .select()
            .from(schema.communityCheckoutAttempts)
            .where(eq(schema.communityCheckoutAttempts.id, eventCheckout.attempt.id))
            .limit(1)
        )[0];
        // A started trial is final like a paid checkout: its first charge
        // failing is handled like a failed renewal, at `past_due`.
        if (!current || isFinalCheckoutStatus(current.status)) return;
        await tx
          .update(schema.communityCheckoutAttempts)
          .set({
            status: eventType === "payment.failed" ? "failed" : "cancelled",
            updatedAt: now,
            completedAt: now,
          })
          .where(eq(schema.communityCheckoutAttempts.id, current.id));
        await releaseTrialUsage(
          tx as unknown as AppDb,
          { checkout: "community", attemptId: current.id },
          clock,
        );
        await revokeCommunityAccess(
          tx as unknown as AppDb,
          current,
          eventCheckout.plan,
          clock,
          "payment_failed",
          { paymentProvider },
        );
      });
      return "processed";
    }
  }
  if (eventType === "payment.partially_refunded") {
    // Some money went back but the member keeps access.
    const payment = await findRefundedCommunityPayment(db, data, scope);
    if (!payment) return eventCheckout ? "ignored" : null;
    const refunded = nextRefundedAmount(payment, integerValue(data.refunded_amount));
    if (refunded === null) return "processed";
    await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as AppDb;
      await tx
        .update(schema.communityPayments)
        .set({ refundedAmountMinor: refunded, updatedAt: clock.now() })
        .where(eq(schema.communityPayments.id, payment.id));
      const [checkout] = await tx
        .select({ schoolId: schema.communityCheckoutAttempts.schoolId })
        .from(schema.communityCheckoutAttempts)
        .where(eq(schema.communityCheckoutAttempts.id, payment.checkoutId))
        .limit(1);
      if (!checkout) return;
      await recordPaymentReversal(
        tx,
        {
          schoolId: checkout.schoolId,
          kind: "community_payment",
          change: "partially_refunded",
          paymentPublicId: payment.publicId,
          requestId,
        },
        clock,
      );
    });
    return "processed";
  }
  if (eventType === "payment.refunded" || eventType === "payment.disputed") {
    const payment = await findRefundedCommunityPayment(db, data, scope);
    if (!payment) return eventCheckout ? "ignored" : null;
    const now = clock.now();
    const status = eventType === "payment.refunded" ? "refunded" : "disputed";
    // One refund can arrive through several provider events; handle it once.
    if (payment.status === status) return "processed";
    const checkoutItems = {
      resourceType: "community" as const,
      checkoutId: payment.checkoutId,
    };
    const openBefore = await openCheckoutItems(db, checkoutItems);
    await db.transaction(async (tx) => {
      const current = (
        await tx
          .select()
          .from(schema.communityCheckoutAttempts)
          .where(eq(schema.communityCheckoutAttempts.id, payment.checkoutId))
          .limit(1)
      )[0];
      if (!current) return;
      await recordPaymentReversal(
        tx as unknown as AppDb,
        {
          schoolId: current.schoolId,
          kind: "community_payment",
          change: status,
          paymentPublicId: payment.publicId,
          requestId,
        },
        clock,
      );
      // Stop future charges unless the subscription already ended.
      const liveSubscriptions = (
        await tx
          .select()
          .from(schema.communitySubscriptions)
          .where(eq(schema.communitySubscriptions.checkoutId, current.id))
      ).filter((row) => row.status !== "cancelled" && row.status !== "expired");
      if (liveSubscriptions.length > 0) {
        // By their own ids: another purchase may own the membership by now,
        // and the refunded subscription must stop charging all the same.
        if (!paymentProvider?.cancelSubscription) throw new Error("provider_unavailable");
        for (const subscription of liveSubscriptions) {
          await paymentProvider.cancelSubscription(subscription.providerSubscriptionId);
        }
        await tx
          .update(schema.communitySubscriptions)
          .set({ status: "cancelled", cancelAt: now, updatedAt: now })
          .where(
            inArray(
              schema.communitySubscriptions.id,
              liveSubscriptions.map((row) => row.id),
            ),
          );
      }
      await tx
        .update(schema.communityPayments)
        .set({
          status,
          ...(status === "refunded" ? { refundedAmountMinor: payment.amountMinor } : {}),
          updatedAt: now,
        })
        .where(eq(schema.communityPayments.id, payment.id));
      await tx
        .update(schema.communityInvoices)
        .set({
          status: eventType === "payment.refunded" ? "refunded" : "void",
          updatedAt: now,
        })
        .where(eq(schema.communityInvoices.paymentId, payment.id));
      await tx
        .update(schema.communityCheckoutAttempts)
        .set({ status, updatedAt: now })
        .where(eq(schema.communityCheckoutAttempts.id, current.id));
      await revokeCommunityAccess(
        tx as unknown as AppDb,
        current,
        eventCheckout?.plan ??
          (
            await tx
              .select()
              .from(schema.storefrontPlans)
              .where(
                and(
                  eq(schema.storefrontPlans.id, current.planId),
                  eq(schema.storefrontPlans.entityType, "community"),
                ),
              )
              .limit(1)
          )[0]!,
        clock,
        "expired",
        { cancelSubscription: false },
      );
    });
    if (status === "refunded") {
      const openAfter = await openCheckoutItems(db, checkoutItems);
      await notifyPaymentRefunded(
        db,
        {
          ...checkoutItems,
          payment,
          endedItems: openBefore.filter((title) => !openAfter.includes(title)),
        },
        clock,
      );
    }
    return "processed";
  }
  if (eventType.startsWith("subscription.")) {
    if (!providerSubscriptionId) return "ignored";
    let subscription = await findCommunitySubscription(
      db,
      providerSubscriptionId,
      scope,
    );
    // A trial checkout's subscription is recorded when its trial starts; one
    // that never started (a cancelled second trial) has nothing to update. A
    // pending trial checkout gets here only once it stopped waiting for its
    // trial start, and is then handled like a normal checkout.
    if (
      !subscription &&
      eventCheckout?.attempt.trialDays &&
      eventCheckout.attempt.status !== "pending"
    ) {
      return "ignored";
    }
    if (!subscription && eventCheckout) {
      const now = clock.now();
      await db.insert(schema.communitySubscriptions).values({
        id: uuidv7(clock),
        publicId: createPublicId("sub", clock),
        checkoutId: eventCheckout.attempt.id,
        providerSubscriptionId,
        status: "active",
        currentPeriodEnd: dateValue(
          data.current_period_end,
        ),
        cancelAt: dateValue(data.cancel_at ?? data.cancelled_at),
        createdAt: now,
        updatedAt: now,
      });
      subscription = await findCommunitySubscription(db, providerSubscriptionId, scope);
    }
    if (!subscription) return null;
    const now = clock.now();
    const previousStatus = subscription.subscription.status;
    // Ended subscriptions (learner left, refunded, paid-off installments)
    // are never revived by a late or out-of-order provider event.
    const terminal = previousStatus === "cancelled" || previousStatus === "expired";
    const status =
      eventType === "subscription.cancelled"
        ? "cancelled"
        : eventType === "subscription.expired"
          ? "expired"
          : terminal
            ? previousStatus
            : eventType === "subscription.failed" || eventType === "subscription.past_due"
              ? "past_due"
              : "active";
    const currentPeriodEnd =
      dateValue(data.current_period_end) ??
      subscription.subscription.currentPeriodEnd;
    const reportedCancelAt =
      eventType === "subscription.cancel_scheduled"
        ? dateValue(data.cancel_at) ?? currentPeriodEnd
        : dateValue(data.cancel_at ?? data.cancelled_at);
    const row = subscription.subscription;
    // A trial that ends unpaid: the provider ended it before its first charge.
    const endsUnconvertedTrial =
      isUnconvertedTrial(row) &&
      (eventType === "subscription.cancelled" ||
        eventType === "subscription.expired" ||
        eventType === "subscription.failed");
    // The learner cancelled during the trial (Razorpay cancels at once rather
    // than at the trial end): access stays until the trial ends, when the
    // trial-end job ends it.
    const keepsTrialAccess =
      endsUnconvertedTrial &&
      row.cancelAt !== null &&
      row.trialEndsAt!.getTime() > now.getTime();
    // A trial cancelled by the learner ends at the trial end, whatever the
    // provider reports.
    const cancelAt = keepsTrialAccess
      ? row.cancelAt
      : reportedCancelAt && isTrialing(row, now)
        ? row.trialEndsAt
        : reportedCancelAt;
    let trialEnded = false;
    await db.transaction(async (tx) => {
      await tx
        .update(schema.communitySubscriptions)
        .set({
          status,
          currentPeriodEnd,
          cancelAt: cancelAt ?? (terminal ? subscription!.subscription.cancelAt : null),
          updatedAt: now,
        })
        .where(eq(schema.communitySubscriptions.id, subscription!.subscription.id));
      // The member moved to another plan: whatever happens to the billing it
      // replaced (cancelled, expired, renewed) leaves the membership alone.
      if (subscription!.subscription.supersededByCheckoutId) return;
      // A move to another plan happens with its first payment, which also
      // replaces the old plan's billing; the new subscription starting before
      // then neither moves the member nor takes over their membership.
      if (await awaitingPlanChangePayment(tx as unknown as AppDb, subscription!.attempt)) {
        return;
      }
      const membershipId = subscription!.attempt.membershipId;
      if (membershipId) {
        // Link the membership when the subscription is learnt from a
        // subscription event rather than a payment,
        // so leaving the community cancels it.
        await tx
          .update(schema.learnerMemberships)
          .set({
            subscriptionId: providerSubscriptionId,
            subscriptionMethod: subscription!.attempt.provider,
            updatedAt: now,
          })
          .where(
            and(
              eq(schema.learnerMemberships.id, membershipId),
              isNull(schema.learnerMemberships.subscriptionId),
            ),
          );
        if (!subscription!.subscription.membershipId) {
          await tx
            .update(schema.communitySubscriptions)
            .set({ membershipId })
            .where(eq(schema.communitySubscriptions.id, subscription!.subscription.id));
        }
      }
      // Renewal stopped but the paid period continues: nothing to change.
      if (eventType === "subscription.cancel_scheduled") return;
      if (keepsTrialAccess) return;
      if (status === previousStatus && status !== "active") return;
      if (
        status !== "active" &&
        (await communityInstallmentPlanPaidOff(
          tx as unknown as AppDb,
          subscription!.attempt.id,
          subscription!.plan,
        ))
      ) {
        // A paid-off installment plan keeps its access for good.
        return;
      }
      if (status === "active") {
        // An erased learner is not given access again by a late renewal.
        if (!subscription!.attempt.schoolAccountId) return;
        await activateCommunityPlan(
          tx as unknown as AppDb,
          {
            schoolId: subscription!.attempt.schoolId,
            publicSchoolId: subscription!.school.publicId,
            learnerId: subscription!.attempt.schoolAccountId,
            learnerPublicId: "payment:webhook",
            learnerEmail: "",
            learnerName: "",
            requestId,
          },
          subscription!.community,
          subscription!.plan,
          clock,
        );
      } else {
        await revokeCommunityAccess(
          tx as unknown as AppDb,
          subscription!.attempt,
          subscription!.plan,
          clock,
          status === "past_due" ? "payment_failed" : "expired",
          { cancelSubscription: false },
        );
        trialEnded = endsUnconvertedTrial;
      }
    });
    if (trialEnded) {
      await notifyTrialEnded(
        db,
        { resourceType: "community", subscriptionId: row.id },
        clock,
      );
    }
    const membershipId = subscription.attempt.membershipId;
    if (
      status === "active" &&
      !subscription.subscription.supersededByCheckoutId &&
      membershipId &&
      (await membershipStatus(db, membershipId)) === "rejected"
    ) {
      await refundRejectedCommunityMembership(
        db,
        { schoolId: subscription.attempt.schoolId, membershipId, requestId },
        clock,
        paymentProvider,
      );
    }
    return "processed";
  }
  return eventCheckout ? "ignored" : null;
}
