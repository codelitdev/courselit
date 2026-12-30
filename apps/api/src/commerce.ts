import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import { and, eq, gte, isNotNull, inArray, isNull, lt, or } from "drizzle-orm";
import {
  activateAddOn,
  addOnAmountMinor,
  type CheckoutItemLine,
  type CheckoutSessionOrderBump,
  checkoutItemLines,
  hasActiveProductAccess,
  orderBumpForStart,
  revokeAddOn,
  type SellableOrderBump,
  sellableOrderBump,
  sessionOrderBump,
  sessionOrderBumpDto,
  stageAddOn,
  type StagedAddOn,
  unstageAddOn,
} from "./checkout-add-on.js";
import { recordPaymentReversal } from "./audit-log.js";
import { insertMainCheckoutItem, ORDER_BUMP_SHOWN_ACTION } from "./checkout-items.js";
import {
  communityPlanChange,
  processCommunityPaymentEvent,
  startLearnerCommunityCheckout,
  type CommunityCheckoutDto,
} from "./community-commerce.js";
import { ActivityType, recordActivity } from "./activities.js";
import {
  acceptedPaymentAmounts,
  assertCouponUsesLeft,
  CouponLimitReachedError,
  type CouponRow,
  checkoutCouponDto,
  checkoutDiscountValues,
  couponRefused,
  couponBelowMinimum,
  gatewayPricing,
  paymentDiscount,
  priceCheckout,
  priceCheckoutWithCode,
  recordCouponRedemption,
  resolveCheckoutCoupon,
  withAddOn,
} from "./coupons.js";
import * as schema from "./db/schema/index.js";
import { isUniqueViolation } from "./db/unique-violation.js";
import {
  getConfiguredPaymentProvider,
  getPaymentProvider,
  getPurchasePaymentProvider,
  type NormalizedPaymentEvent,
  type PaymentCheckoutResult,
  type PaymentProvider,
  type PaymentWebhookScope,
  resumedCheckoutData,
} from "./payments.js";
import {
  findLearnerMembership,
  type LearnerMembershipRow,
  upsertLearnerMembership,
  revokeLearnerMembership,
  unstageLearnerMembership,
} from "./learner-memberships.js";
import { queueMembershipContactSync } from "./membership-events.js";
import {
  isTrialAvailable,
  isTrialing,
  isUnconvertedTrial,
  claimTrialUsageAtStart,
  offeredTrial,
  pendingTrialEventHandling,
  releaseTrialUsage,
  reserveTrialUsage,
  type TrialEntity,
  trialEndsAt,
} from "./learner-trials.js";
import {
  notifyPaymentRefunded,
  openCheckoutItems,
} from "./purchase-ending-notifications.js";
import {
  notifyCheckoutRefused,
  notifyPaymentSucceeded,
  notifyTrialEnded,
  notifyTrialStarted,
} from "./purchase-notifications.js";
import { endProductAccess } from "./standing-purchases.js";
import { assertRateLimit } from "./rate-limit.js";
import { webhookReferences, webhookSchoolCandidates } from "./payment-webhook-routing.js";
import { subscriptionPaymentEffect } from "./ended-subscriptions.js";
import { nextRefundedAmount } from "./revenue.js";
import {
  type TrialCapability,
  trialVerificationAmountMinor,
} from "@courselit/api-contract";
import { capabilityFromSettings } from "./plan-trials.js";
import { sourceTypeForKind } from "./storefront.js";
import type { AppDb } from "./types.js";
import { reportError } from "./telemetry.js";

type CheckoutStatus = schema.CheckoutAttemptStatus;

export type StorefrontCheckoutDto = {
  id: string;
  schoolId: string;
  productId: string;
  planId: string;
  provider: "free" | "stripe" | "razorpay";
  status: CheckoutStatus;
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

type CheckoutContext = {
  schoolId: string;
  publicSchoolId: string;
  schoolAccountId?: string;
  learnerId?: string;
  learnerPublicId: string;
  learnerEmail: string;
  learnerName: string;
  requestId: string;
};

type CheckoutRow = typeof schema.storefrontCheckoutAttempts.$inferSelect;
type CheckoutSessionRow = typeof schema.storefrontCheckoutSessions.$inferSelect;

export type StorefrontCheckoutSessionDto = {
  id: string;
  resourceType: "product" | "community";
  resourceId: string;
  productId: string | null;
  communityId: string | null;
  planId: string;
  productTitle: string | null;
  productKind: "course" | "download" | null;
  communityName: string | null;
  planName: string;
  planDescription: string;
  planType: "free" | "onetime" | "emi" | "subscription";
  currency: string;
  amountMinor: number;
  subtotalAmountMinor: number;
  discountAmountMinor: number;
  laterAmountMinor: number | null;
  coupon: ReturnType<typeof checkoutCouponDto>;
  billingInterval: "month" | "year" | null;
  installmentCount: number | null;
  status: "open" | "completed" | "expired";
  checkoutId: string | null;
  checkoutStatus: CheckoutStatus | null;
  expiresAt: string;
  orderBump: CheckoutSessionOrderBump | null;
  items: CheckoutItemLine[];
} & SessionTrialFields;

/** The free trial a checkout session shows. */
type SessionTrialFields = {
  trialDays: number | null;
  trialAvailable: boolean;
  firstChargeAt: string | null;
  trialRequiresPaymentMethod: boolean;
  trialVerificationAmountMinor: number | null;
};

const NO_SESSION_TRIAL: SessionTrialFields = {
  trialDays: null,
  trialAvailable: false,
  firstChargeAt: null,
  trialRequiresPaymentMethod: true,
  trialVerificationAmountMinor: null,
};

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
  row: CheckoutRow,
  publicSchoolId: string,
  publicProductId: string,
  publicPlanId: string,
  checkoutData: PaymentCheckoutResult["checkoutData"] = null,
) {
  return {
    id: row.publicId,
    schoolId: publicSchoolId,
    productId: publicProductId,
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
  } satisfies StorefrontCheckoutDto;
}

async function loadCheckoutPlan(db: AppDb, schoolId: string, planPublicId: string) {
  const rows = await db
    .select({
      plan: schema.storefrontPlans,
      product: schema.products,
      school: schema.schools,
    })
    .from(schema.storefrontPlans)
    .innerJoin(
      schema.products,
      and(
        eq(schema.products.publicId, schema.storefrontPlans.entityId),
        eq(schema.storefrontPlans.entityType, "product"),
      ),
    )
    .innerJoin(schema.schools, eq(schema.schools.id, schema.storefrontPlans.schoolId))
    .where(
      and(
        eq(schema.storefrontPlans.publicId, planPublicId),
        eq(schema.storefrontPlans.schoolId, schoolId),
        eq(schema.storefrontPlans.status, "active"),
        eq(schema.products.schoolId, schoolId),
        eq(schema.products.status, "published"),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function loadCommunityCheckoutPlan(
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
    .innerJoin(schema.schools, eq(schema.schools.id, schema.storefrontPlans.schoolId))
    .where(
      and(
        eq(schema.storefrontPlans.publicId, planPublicId),
        eq(schema.storefrontPlans.schoolId, schoolId),
        eq(schema.storefrontPlans.entityId, communityPublicId),
        eq(schema.storefrontPlans.status, "active"),
        eq(schema.communities.schoolId, schoolId),
        isNull(schema.communities.deletedAt),
        eq(schema.communities.enabled, true),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function loadCheckoutSession(
  db: AppDb,
  schoolId: string,
  sessionPublicId: string,
  schoolAccountId?: string,
) {
  const conditions = [
    eq(schema.storefrontCheckoutSessions.publicId, sessionPublicId),
    eq(schema.storefrontCheckoutSessions.schoolId, schoolId),
  ];
  if (schoolAccountId) {
    conditions.push(
      or(
        isNull(schema.storefrontCheckoutSessions.schoolAccountId),
        eq(schema.storefrontCheckoutSessions.schoolAccountId, schoolAccountId),
      )!,
    );
  }
  const rows = await db
    .select({
      session: schema.storefrontCheckoutSessions,
      plan: schema.storefrontPlans,
      product: schema.products,
      community: schema.communities,
      school: schema.schools,
      attempt: schema.storefrontCheckoutAttempts,
      communityAttempt: schema.communityCheckoutAttempts,
      coupon: schema.coupons,
    })
    .from(schema.storefrontCheckoutSessions)
    .innerJoin(
      schema.storefrontPlans,
      eq(schema.storefrontPlans.id, schema.storefrontCheckoutSessions.planId),
    )
    .leftJoin(
      schema.products,
      and(
        eq(schema.products.id, schema.storefrontCheckoutSessions.productId),
        eq(schema.storefrontCheckoutSessions.entityType, "product"),
      ),
    )
    .leftJoin(
      schema.communities,
      and(
        eq(schema.communities.id, schema.storefrontCheckoutSessions.communityId),
        eq(schema.storefrontCheckoutSessions.entityType, "community"),
      ),
    )
    .innerJoin(
      schema.schools,
      eq(schema.schools.id, schema.storefrontCheckoutSessions.schoolId),
    )
    .leftJoin(
      schema.storefrontCheckoutAttempts,
      eq(
        schema.storefrontCheckoutAttempts.id,
        schema.storefrontCheckoutSessions.checkoutId,
      ),
    )
    .leftJoin(
      schema.communityCheckoutAttempts,
      eq(
        schema.communityCheckoutAttempts.id,
        schema.storefrontCheckoutSessions.communityCheckoutId,
      ),
    )
    .leftJoin(
      schema.coupons,
      eq(schema.coupons.id, schema.storefrontCheckoutSessions.couponId),
    )
    .where(and(...conditions))
    .limit(1);
  return rows[0] ?? null;
}

type CheckoutSessionView = {
  session: CheckoutSessionRow;
  plan: typeof schema.storefrontPlans.$inferSelect;
  product: typeof schema.products.$inferSelect | null;
  community: typeof schema.communities.$inferSelect | null;
  school: typeof schema.schools.$inferSelect;
  attempt: CheckoutRow | null;
  communityAttempt: typeof schema.communityCheckoutAttempts.$inferSelect | null;
  coupon: CouponRow | null;
};

function checkoutSessionToDto(
  row: CheckoutSessionView,
  extras: {
    /** The offer this session shows, if any. */
    bump: SellableOrderBump | null;
    /** A started checkout's recorded lines. */
    startedItems: CheckoutItemLine[] | null;
    trial: SessionTrialFields;
  },
): StorefrontCheckoutSessionDto {
  const isProduct = row.session.entityType === "product";
  // A started checkout shows what it was priced at; an open one, the plan
  // with the code applied now and the add-on if ticked.
  const started = row.attempt ?? row.communityAttempt;
  const selected =
    extras.bump !== null && row.session.orderBumpOfferId === extras.bump.offer.id;
  const main = priceCheckout(row.plan, row.school.currency.toUpperCase(), row.coupon);
  const pricing = withAddOn(main, selected ? extras.bump!.amountMinor : null);
  const resource = isProduct ? row.product : row.community;
  if (!resource) {
    throw new Error("checkout_session_resource_missing");
  }
  const title = (isProduct ? row.product?.title : row.community?.name) ?? "";
  const openItems: CheckoutItemLine[] = [
    {
      kind: "main",
      title,
      planName: row.plan.name,
      amountMinor: main.subtotalAmountMinor,
      discountAmountMinor: main.discountAmountMinor,
    },
    ...(selected
      ? [
          {
            kind: "add_on" as const,
            title: extras.bump!.addOnProduct.title,
            planName: extras.bump!.addOnPlan.name,
            amountMinor: extras.bump!.amountMinor,
            discountAmountMinor: 0,
          },
        ]
      : []),
  ];
  return {
    id: row.session.publicId,
    resourceType: row.session.entityType,
    resourceId: resource.publicId,
    productId: row.product?.publicId ?? null,
    communityId: row.community?.publicId ?? null,
    planId: row.plan.publicId,
    productTitle: row.product?.title ?? null,
    productKind: row.product?.kind ?? null,
    communityName: row.community?.name ?? null,
    planName: row.plan.name,
    planDescription: row.plan.description,
    planType: sourceTypeForKind(row.plan.kind),
    currency: row.school.currency.toUpperCase(),
    amountMinor: started ? started.amountMinor : pricing.amountMinor,
    subtotalAmountMinor: started
      ? (started.subtotalAmountMinor ?? started.amountMinor)
      : pricing.subtotalAmountMinor,
    discountAmountMinor: started
      ? started.discountAmountMinor
      : pricing.discountAmountMinor,
    laterAmountMinor: started
      ? started.couponCode && started.discountedPayments !== null
        ? started.subtotalAmountMinor
        : null
      : pricing.laterAmountMinor,
    coupon: started && !started.couponCode ? null : checkoutCouponDto(row.coupon),
    billingInterval: row.plan.billingInterval,
    installmentCount: row.plan.installmentCount,
    status: row.session.status,
    checkoutId: row.attempt?.publicId ?? row.communityAttempt?.publicId ?? null,
    checkoutStatus: row.attempt?.status ?? row.communityAttempt?.status ?? null,
    expiresAt: serializeDate(row.session.expiresAt),
    orderBump: extras.bump ? sessionOrderBumpDto(extras.bump, selected) : null,
    items: started && extras.startedItems?.length ? extras.startedItems : openItems,
    ...extras.trial,
  };
}

/** The product or community a checkout session sells, for trial checks. */
function trialEntityOf(row: CheckoutSessionView, schoolAccountId: string): TrialEntity {
  const resource = row.product ?? row.community;
  if (!resource) throw new Error("checkout_session_resource_missing");
  return {
    schoolId: row.session.schoolId,
    schoolAccountId,
    entityType: row.product ? "product" : "community",
    entityPublicId: resource.publicId,
    entityId: resource.id,
  };
}

/** Whether the provider can start a trial on a discounted price. */
function trialCombinesWithCode(capability: TrialCapability): boolean {
  return capability.supported && capability.trialDiscounts;
}

/**
 * Whether the discount code on an open session has to give way to the
 * signed-in learner's free trial. No code combines with a trial yet
 * (Decision 8), and while the learner's trial is available the trial comes
 * first. A code applied before the learner signed in is checked here, since
 * applying it couldn't know whose trial it was.
 */
async function codeBlocksTrial(
  db: AppDb,
  row: CheckoutSessionView,
  viewerId: string | null,
  capability: TrialCapability,
  now: Date,
): Promise<boolean> {
  if (!row.coupon || !viewerId || trialCombinesWithCode(capability)) return false;
  if (row.session.status !== "open" || row.attempt || row.communityAttempt)
    return false;
  const trial = await sessionTrial(
    db,
    { ...row, coupon: null },
    viewerId,
    capability,
    now,
  );
  return trial.trialAvailable;
}

/** Takes the discount code off an open checkout session. */
async function dropSessionCode(db: AppDb, row: CheckoutSessionView, clock: Clock) {
  await db
    .update(schema.storefrontCheckoutSessions)
    .set({ couponId: null, updatedAt: clock.now() })
    .where(
      and(
        eq(schema.storefrontCheckoutSessions.id, row.session.id),
        eq(schema.storefrontCheckoutSessions.couponId, row.coupon!.id),
      ),
    );
}

/** Whether checking out moves the viewer, already a member, to another plan. */
async function changesCommunityPlan(
  db: AppDb,
  row: CheckoutSessionView,
  viewerId: string,
): Promise<boolean> {
  if (!row.community) return false;
  const membership = await findLearnerMembership(db, {
    schoolId: row.session.schoolId,
    schoolAccountId: viewerId,
    entityType: "community",
    entityId: row.community.publicId,
  });
  return communityPlanChange(membership, row.plan) === "allowed";
}

/**
 * The trial a checkout session shows. A started checkout shows the trial it
 * started with. An open one shows the trial checkout would start now: the
 * plan's trial, if the provider can honour it and the community doesn't
 * require approval, and `trialAvailable` when the signed-in learner hasn't
 * used theirs.
 *
 * `trialDays` with `trialAvailable: false` means "nobody is signed in" or "the
 * learner has used their trial", and the storefront says so. A checkout that
 * has no trial for another reason (a discount code the provider can't combine
 * with one, or a price a code makes free) shows `trialDays: null`, so a
 * learner is never told their trial is used when it isn't.
 */
async function sessionTrial(
  db: AppDb,
  row: CheckoutSessionView,
  viewerId: string | null,
  capability: TrialCapability,
  now: Date,
): Promise<SessionTrialFields> {
  const started = row.attempt ?? row.communityAttempt;
  const verification = trialVerificationAmountMinor(capability, row.school.currency);
  const offered = offeredTrial(row.plan, capability, {
    requiresApproval: row.community ? !row.community.autoAcceptMembers : false,
  });
  if (started) {
    if (started.trialDays !== null) {
      return {
        trialDays: started.trialDays,
        trialAvailable: true,
        firstChargeAt: started.trialEndsAt ? serializeDate(started.trialEndsAt) : null,
        trialRequiresPaymentMethod: row.plan.trialRequiresPaymentMethod,
        trialVerificationAmountMinor: verification,
      };
    }
    if (!offered) return NO_SESSION_TRIAL;
    // Started without the trial while the learner still has it (a code or a
    // free price dropped it): no trial, rather than "already used".
    if (
      !started.schoolAccountId ||
      (await isTrialAvailable(db, trialEntityOf(row, started.schoolAccountId)))
    ) {
      return NO_SESSION_TRIAL;
    }
    return {
      ...NO_SESSION_TRIAL,
      trialDays: offered.days,
      trialRequiresPaymentMethod: offered.requirePaymentMethod,
    };
  }
  if (!offered) return NO_SESSION_TRIAL;
  // A member moving to another plan gets no trial; start doesn't give one.
  if (viewerId && row.community && (await changesCommunityPlan(db, row, viewerId))) {
    return NO_SESSION_TRIAL;
  }
  // Nobody signed in: the trial is advertised (`trialDays`, not available).
  const eligible =
    Boolean(viewerId) && (await isTrialAvailable(db, trialEntityOf(row, viewerId!)));
  const pricing = priceCheckout(
    row.plan,
    row.school.currency.toUpperCase(),
    row.coupon,
  );
  // Start drops the trial from a free price, or from a code the provider
  // can't combine with one; that isn't the learner's trial being used.
  if (
    eligible &&
    (pricing.free ||
      (pricing.discountAmountMinor > 0 && !trialCombinesWithCode(capability)))
  ) {
    return NO_SESSION_TRIAL;
  }
  return {
    trialDays: offered.days,
    trialAvailable: eligible,
    firstChargeAt: eligible ? serializeDate(trialEndsAt(offered.days, now)) : null,
    trialRequiresPaymentMethod: offered.requirePaymentMethod,
    trialVerificationAmountMinor: eligible ? verification : null,
  };
}

/** How long a checkout session stays open. */
const CHECKOUT_SESSION_TTL_MS = 30 * 60 * 1000;

/**
 * How long an expired session whose payment started is kept. The provider's
 * own payment page can outlive the session (Stripe's lasts up to a day), and
 * the learner returns to the session to see the result (#1202).
 */
const STARTED_SESSION_RETENTION_MS = 24 * 60 * 60 * 1000;

/**
 * A checkout session as the learner sees it. `viewerId` is the signed-in
 * learner, if any: an offer for a product they already have isn't shown.
 * `markShown` records the first time the offer was shown, for its take rate.
 */
async function sessionView(
  db: AppDb,
  row: CheckoutSessionView,
  options: {
    viewerId?: string | null;
    markShown?: boolean;
    /** The provider the app was started with (tests and local fakes). */
    paymentProviderOverride?: PaymentProvider;
  },
  clock: Clock,
): Promise<StorefrontCheckoutSessionDto> {
  const viewerId = options.viewerId ?? row.session.schoolAccountId;
  const capability = capabilityFromSettings(
    row.school.paymentSettingsEncrypted,
    options.paymentProviderOverride,
  );
  // A code applied before the learner signed in gives way to their trial:
  // the session drops it, and applying it again says why.
  if (await codeBlocksTrial(db, row, viewerId, capability, clock.now())) {
    await dropSessionCode(db, row, clock);
    row = { ...row, coupon: null };
  }
  const trial = await sessionTrial(db, row, viewerId, capability, clock.now());
  // Add-ons are charged at once, so a checkout that offers a trial never
  // offers one (add-ons only sit on one-time plans anyway).
  const bump =
    trial.trialDays !== null
      ? null
      : await sessionOrderBump(db, {
          schoolId: row.session.schoolId,
          plan: row.plan,
          currency: row.school.currency.toUpperCase(),
          schoolAccountId: options.viewerId ?? row.session.schoolAccountId,
        });
  const startedItems = row.attempt
    ? await checkoutItemLines(db, { checkout: "storefront", attemptId: row.attempt.id })
    : row.communityAttempt
      ? await checkoutItemLines(db, {
          checkout: "community",
          attemptId: row.communityAttempt.id,
        })
      : null;
  if (bump && options.markShown && !row.session.orderBumpShownAt) {
    const now = clock.now();
    const marked = await db
      .update(schema.storefrontCheckoutSessions)
      .set({ orderBumpShownAt: now })
      .where(
        and(
          eq(schema.storefrontCheckoutSessions.id, row.session.id),
          isNull(schema.storefrontCheckoutSessions.orderBumpShownAt),
        ),
      )
      .returning({ id: schema.storefrontCheckoutSessions.id });
    const resourceId = row.product?.publicId ?? row.community?.publicId;
    const actorId = options.viewerId ?? row.session.schoolAccountId ?? null;
    // Switching plans at checkout opens a new session. A learner who was
    // shown this checkout's offer minutes ago is the same view, not another.
    const seenRecently =
      marked.length > 0 && resourceId && actorId
        ? (
            await db
              .select({ id: schema.auditEvents.id })
              .from(schema.auditEvents)
              .where(
                and(
                  eq(schema.auditEvents.schoolId, row.session.schoolId),
                  eq(schema.auditEvents.action, ORDER_BUMP_SHOWN_ACTION),
                  eq(schema.auditEvents.actorId, actorId),
                  eq(schema.auditEvents.resourceId, resourceId),
                  gte(
                    schema.auditEvents.createdAt,
                    new Date(now.getTime() - CHECKOUT_SESSION_TTL_MS),
                  ),
                ),
              )
              .limit(1)
          ).length > 0
        : false;
    if (marked.length > 0 && resourceId && !seenRecently) {
      // Sessions are deleted once they expire, so the take rate counts
      // offers shown from this lasting record instead.
      await db.insert(schema.auditEvents).values({
        id: uuidv7(clock),
        schoolId: row.session.schoolId,
        actorId: actorId ?? "anonymous",
        action: ORDER_BUMP_SHOWN_ACTION,
        resourceType: row.session.entityType,
        resourceId,
        requestId: row.session.publicId,
        createdAt: now,
      });
    }
  }
  return checkoutSessionToDto(row, { bump, startedItems, trial });
}

function checkoutSessionExpired(row: CheckoutSessionRow, clock: Clock): boolean {
  return row.expiresAt.getTime() <= clock.now().getTime();
}

/** Whether the learner has gone on to pay for this session. */
function sessionPaymentStarted(
  row: Pick<CheckoutSessionRow, "checkoutId" | "communityCheckoutId">,
): boolean {
  return Boolean(row.checkoutId || row.communityCheckoutId);
}

/**
 * Whether an expired session is still shown for its payment's result: only a
 * started payment, and only within the retention the sweep keeps it for. A
 * payment that never finished stops holding the learner on "Check again" and
 * lets them start again (#1202, #1203).
 */
function expiredSessionStillShown(row: CheckoutSessionRow, clock: Clock): boolean {
  return (
    sessionPaymentStarted(row) &&
    row.expiresAt.getTime() > clock.now().getTime() - STARTED_SESSION_RETENTION_MS
  );
}

/** Whether an attempt's status completes its checkout session. */
function finalCheckoutStatus(status: CheckoutStatus): boolean {
  return status === "paid" || status === "trial_started";
}

/**
 * Gives back the trial a checkout session's attempt reserved, when the
 * session expires before the trial started. A trial that started is `used`
 * and stays so.
 */
async function releaseSessionTrial(
  db: AppDb,
  row: Pick<CheckoutSessionRow, "checkoutId" | "communityCheckoutId">,
  clock: Clock,
) {
  if (row.checkoutId) {
    await releaseTrialUsage(
      db,
      { checkout: "storefront", attemptId: row.checkoutId },
      clock,
    );
  }
  if (row.communityCheckoutId) {
    await releaseTrialUsage(
      db,
      { checkout: "community", attemptId: row.communityCheckoutId },
      clock,
    );
  }
}

async function expireCheckoutSession(db: AppDb, row: CheckoutSessionRow, clock: Clock) {
  const now = clock.now();
  await db
    .update(schema.storefrontCheckoutSessions)
    .set({ status: "expired", updatedAt: now })
    .where(eq(schema.storefrontCheckoutSessions.id, row.id));
  await releaseSessionTrial(db, row, clock);
}

export async function createCheckoutSession(
  db: AppDb,
  school: { schoolId: string; publicId: string },
  input:
    | { resourceType: "product"; resourcePublicId: string; planPublicId: string }
    | { resourceType: "community"; resourcePublicId: string; planPublicId: string },
  clock: Clock,
  /** The signed-in learner, if any. */
  viewerId?: string,
  paymentProviderOverride?: PaymentProvider,
): Promise<
  | { ok: true; value: StorefrontCheckoutSessionDto }
  | { ok: false; error: PlatformError }
> {
  const selected =
    input.resourceType === "product"
      ? await loadCheckoutPlan(db, school.schoolId, input.planPublicId)
      : await loadCommunityCheckoutPlan(
          db,
          school.schoolId,
          input.resourcePublicId,
          input.planPublicId,
        );
  if (!selected) return error("not_found");
  const productSelected =
    input.resourceType === "product"
      ? (selected as NonNullable<Awaited<ReturnType<typeof loadCheckoutPlan>>>)
      : null;
  const communitySelected =
    input.resourceType === "community"
      ? (selected as NonNullable<Awaited<ReturnType<typeof loadCommunityCheckoutPlan>>>)
      : null;
  if (
    input.resourceType === "product" &&
    (!productSelected ||
      productSelected.product.publicId !== input.resourcePublicId ||
      productSelected.product.status !== "published")
  ) {
    return error("not_found");
  }
  const now = clock.now();
  // Checkout intents contain no financial history. Remove stale intents as
  // new ones are created; the checkout attempt/payment rows remain the source
  // of truth for any provider callback or audit record. A session whose
  // payment started is only marked expired for now: the learner may still be
  // paying at the provider and comes back to it for the result.
  const paymentStarted = or(
    isNotNull(schema.storefrontCheckoutSessions.checkoutId),
    isNotNull(schema.storefrontCheckoutSessions.communityCheckoutId),
  );
  const stale = await db
    .delete(schema.storefrontCheckoutSessions)
    .where(
      and(
        eq(schema.storefrontCheckoutSessions.schoolId, school.schoolId),
        lt(schema.storefrontCheckoutSessions.expiresAt, now),
        or(
          and(
            isNull(schema.storefrontCheckoutSessions.checkoutId),
            isNull(schema.storefrontCheckoutSessions.communityCheckoutId),
          ),
          lt(
            schema.storefrontCheckoutSessions.expiresAt,
            new Date(now.getTime() - STARTED_SESSION_RETENTION_MS),
          ),
        ),
      ),
    )
    .returning({
      status: schema.storefrontCheckoutSessions.status,
      checkoutId: schema.storefrontCheckoutSessions.checkoutId,
      communityCheckoutId: schema.storefrontCheckoutSessions.communityCheckoutId,
    });
  const lapsed = await db
    .update(schema.storefrontCheckoutSessions)
    .set({ status: "expired", updatedAt: now })
    .where(
      and(
        eq(schema.storefrontCheckoutSessions.schoolId, school.schoolId),
        lt(schema.storefrontCheckoutSessions.expiresAt, now),
        eq(schema.storefrontCheckoutSessions.status, "open"),
        paymentStarted,
      ),
    )
    .returning({
      status: schema.storefrontCheckoutSessions.status,
      checkoutId: schema.storefrontCheckoutSessions.checkoutId,
      communityCheckoutId: schema.storefrontCheckoutSessions.communityCheckoutId,
    });
  for (const expired of [...stale, ...lapsed]) {
    if (expired.status !== "completed") await releaseSessionTrial(db, expired, clock);
  }
  const session: CheckoutSessionRow = {
    id: uuidv7(clock),
    publicId: createPublicId("cse", clock),
    schoolId: school.schoolId,
    entityType: input.resourceType,
    productId: productSelected?.product.id ?? null,
    communityId: communitySelected?.community.id ?? null,
    planId: selected.plan.id,
    schoolAccountId: null,
    checkoutId: null,
    communityCheckoutId: null,
    couponId: null,
    orderBumpOfferId: null,
    orderBumpShownAt: null,
    status: "open",
    expiresAt: new Date(now.getTime() + CHECKOUT_SESSION_TTL_MS),
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(schema.storefrontCheckoutSessions).values(session);
  return {
    ok: true,
    value: await sessionView(
      db,
      {
        session,
        plan: selected.plan,
        product: productSelected?.product ?? null,
        community: communitySelected?.community ?? null,
        school: selected.school,
        attempt: null,
        communityAttempt: null,
        coupon: null,
      },
      { viewerId, markShown: true, paymentProviderOverride },
      clock,
    ),
  };
}

export async function getCheckoutSession(
  db: AppDb,
  input: { schoolId: string; sessionPublicId: string; learnerId?: string },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<
  | { ok: true; value: StorefrontCheckoutSessionDto }
  | { ok: false; error: PlatformError }
> {
  const row = await loadCheckoutSession(
    db,
    input.schoolId,
    input.sessionPublicId,
    input.learnerId,
  );
  if (!row) return error("not_found");
  if (
    checkoutSessionExpired(row.session, clock) &&
    row.session.status !== "completed"
  ) {
    if (row.session.status === "open") {
      await expireCheckoutSession(db, row.session, clock);
    }
    // A learner who paid after the session expired comes back to it for the
    // result: it shows the payment's status, not "expired" (#1202), for as
    // long as the sweep keeps the session.
    if (!expiredSessionStillShown(row.session, clock)) return error("not_found");
  }
  return {
    ok: true,
    value: await sessionView(
      db,
      row,
      { viewerId: input.learnerId, markShown: true, paymentProviderOverride },
      clock,
    ),
  };
}

/** Whether a learner has started this checkout and the caller isn't them. */
function claimedByAnother(
  session: typeof schema.storefrontCheckoutSessions.$inferSelect,
  learnerId: string | undefined,
): boolean {
  return Boolean(session.schoolAccountId) && session.schoolAccountId !== learnerId;
}

const COUPON_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const COUPON_ATTEMPT_LIMIT = 30;

/**
 * Apply a discount code to an open checkout session. The price is worked out
 * here, from the plan; the learner's own limit is checked when they are known
 * (now if signed in, and again when they pay). Attempts are rate limited per
 * address so codes can't be guessed.
 */
export async function applyCheckoutSessionCoupon(
  db: AppDb,
  input: {
    schoolId: string;
    sessionPublicId: string;
    code: string;
    learnerId?: string;
    clientIp: string | null;
  },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<
  | { ok: true; value: StorefrontCheckoutSessionDto }
  | { ok: false; error: PlatformError }
> {
  const row = await loadCheckoutSession(
    db,
    input.schoolId,
    input.sessionPublicId,
    input.learnerId,
  );
  if (!row) return error("not_found");
  if (
    checkoutSessionExpired(row.session, clock) &&
    row.session.status !== "completed"
  ) {
    await expireCheckoutSession(db, row.session, clock);
    return error("not_found");
  }
  if (row.session.status !== "open" || row.attempt || row.communityAttempt) {
    return error("conflict", { reason: "checkout_session_started" });
  }
  if (claimedByAnother(row.session, input.learnerId)) {
    return error("conflict", { reason: "checkout_session_already_claimed" });
  }
  const limited = await assertRateLimit(
    db,
    {
      schoolId: input.schoolId,
      userId: input.clientIp || input.learnerId || "unknown",
      scope: "checkout_coupon",
      action: "apply",
      subjectId: input.schoolId,
      windowMs: COUPON_ATTEMPT_WINDOW_MS,
      limit: COUPON_ATTEMPT_LIMIT,
    },
    clock,
  );
  if (!limited.ok) return limited;
  // No code combines with a free trial yet (Decision 8): while the learner's
  // trial is available, the code is refused and they can start the trial.
  // A learner who has used theirs pays the normal price and can use codes.
  const capability = capabilityFromSettings(
    row.school.paymentSettingsEncrypted,
    paymentProviderOverride,
  );
  if (!trialCombinesWithCode(capability)) {
    const trial = await sessionTrial(
      db,
      { ...row, coupon: null },
      input.learnerId ?? row.session.schoolAccountId,
      capability,
      clock.now(),
    );
    if (trial.trialAvailable) return couponRefused("coupon_trial_unsupported");
  }
  const provider =
    row.plan.kind === "free"
      ? null
      : await getPaymentProvider(db, input.schoolId, paymentProviderOverride);
  const resolved = await resolveCheckoutCoupon(
    db,
    {
      schoolId: input.schoolId,
      code: input.code,
      plan: row.plan,
      currency: row.school.currency.toUpperCase(),
      schoolAccountId: input.learnerId ?? row.session.schoolAccountId,
      provider: provider?.name ?? null,
    },
    clock,
  );
  if (!resolved.ok) return couponRefused(resolved.reason);
  const currency = row.school.currency.toUpperCase();
  const addOn = row.session.orderBumpOfferId
    ? await sessionOrderBump(db, {
        schoolId: input.schoolId,
        plan: row.plan,
        currency,
        schoolAccountId: input.learnerId ?? row.session.schoolAccountId,
      })
    : null;
  const pricing = withAddOn(
    priceCheckout(row.plan, currency, resolved.coupon),
    addOn?.offer.id === row.session.orderBumpOfferId ? addOn!.amountMinor : null,
  );
  if (couponBelowMinimum(pricing, provider?.name ?? null, currency)) {
    return couponRefused("coupon_below_minimum");
  }
  await db
    .update(schema.storefrontCheckoutSessions)
    .set({ couponId: resolved.coupon.id, updatedAt: clock.now() })
    .where(eq(schema.storefrontCheckoutSessions.id, row.session.id));
  return {
    ok: true,
    value: await sessionView(
      db,
      { ...row, coupon: resolved.coupon },
      { viewerId: input.learnerId, paymentProviderOverride },
      clock,
    ),
  };
}

export async function removeCheckoutSessionCoupon(
  db: AppDb,
  input: { schoolId: string; sessionPublicId: string; learnerId?: string },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<
  | { ok: true; value: StorefrontCheckoutSessionDto }
  | { ok: false; error: PlatformError }
> {
  const row = await loadCheckoutSession(
    db,
    input.schoolId,
    input.sessionPublicId,
    input.learnerId,
  );
  if (!row) return error("not_found");
  if (row.session.status !== "open" || row.attempt || row.communityAttempt) {
    return error("conflict", { reason: "checkout_session_started" });
  }
  if (claimedByAnother(row.session, input.learnerId)) {
    return error("conflict", { reason: "checkout_session_already_claimed" });
  }
  await db
    .update(schema.storefrontCheckoutSessions)
    .set({ couponId: null, updatedAt: clock.now() })
    .where(eq(schema.storefrontCheckoutSessions.id, row.session.id));
  return {
    ok: true,
    value: await sessionView(
      db,
      { ...row, coupon: null },
      { viewerId: input.learnerId, paymentProviderOverride },
      clock,
    ),
  };
}

const ORDER_BUMP_TOGGLE_WINDOW_MS = 15 * 60 * 1000;
const ORDER_BUMP_TOGGLE_LIMIT = 60;

/**
 * Tick or untick the offered add-on on an open checkout session and return
 * the new price. Like a discount code, it can't change once payment has
 * started: the learner would otherwise be sent to a provider page priced
 * without it.
 */
async function toggleCheckoutSessionOrderBump(
  db: AppDb,
  input: {
    schoolId: string;
    sessionPublicId: string;
    learnerId?: string;
    clientIp: string | null;
    selected: boolean;
  },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<
  | { ok: true; value: StorefrontCheckoutSessionDto }
  | { ok: false; error: PlatformError }
> {
  const row = await loadCheckoutSession(
    db,
    input.schoolId,
    input.sessionPublicId,
    input.learnerId,
  );
  if (!row) return error("not_found");
  if (
    checkoutSessionExpired(row.session, clock) &&
    row.session.status !== "completed"
  ) {
    await expireCheckoutSession(db, row.session, clock);
    return error("not_found");
  }
  if (row.session.status !== "open" || row.attempt || row.communityAttempt) {
    return error("conflict", { reason: "checkout_session_started" });
  }
  if (claimedByAnother(row.session, input.learnerId)) {
    return error("conflict", { reason: "checkout_session_already_claimed" });
  }
  let offerId: string | null = null;
  if (input.selected) {
    const limited = await assertRateLimit(
      db,
      {
        schoolId: input.schoolId,
        userId: input.clientIp || input.learnerId || "unknown",
        scope: "checkout_order_bump",
        action: "set",
        subjectId: input.schoolId,
        windowMs: ORDER_BUMP_TOGGLE_WINDOW_MS,
        limit: ORDER_BUMP_TOGGLE_LIMIT,
      },
      clock,
    );
    if (!limited.ok) return limited;
    const currency = row.school.currency.toUpperCase();
    const viewerId = input.learnerId ?? row.session.schoolAccountId;
    // A checkout that offers a trial never sells an add-on with it.
    const trialOffered = offeredTrial(
      row.plan,
      capabilityFromSettings(
        row.school.paymentSettingsEncrypted,
        paymentProviderOverride,
      ),
      { requiresApproval: row.community ? !row.community.autoAcceptMembers : false },
    );
    if (trialOffered) return error("conflict", { reason: "order_bump_unavailable" });
    const bump = await sessionOrderBump(db, {
      schoolId: input.schoolId,
      plan: row.plan,
      currency,
      schoolAccountId: viewerId,
    });
    if (!bump) {
      const sellable = await sellableOrderBump(db, {
        schoolId: input.schoolId,
        plan: row.plan,
        currency,
      });
      return error("conflict", {
        reason: sellable ? "order_bump_already_owned" : "order_bump_unavailable",
      });
    }
    offerId = bump.offer.id;
  }
  await db
    .update(schema.storefrontCheckoutSessions)
    .set({ orderBumpOfferId: offerId, updatedAt: clock.now() })
    .where(eq(schema.storefrontCheckoutSessions.id, row.session.id));
  return {
    ok: true,
    value: await sessionView(
      db,
      { ...row, session: { ...row.session, orderBumpOfferId: offerId } },
      { viewerId: input.learnerId, paymentProviderOverride },
      clock,
    ),
  };
}

export function setCheckoutSessionOrderBump(
  db: AppDb,
  input: {
    schoolId: string;
    sessionPublicId: string;
    learnerId?: string;
    clientIp: string | null;
  },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
) {
  return toggleCheckoutSessionOrderBump(
    db,
    { ...input, selected: true },
    clock,
    paymentProviderOverride,
  );
}

export function removeCheckoutSessionOrderBump(
  db: AppDb,
  input: { schoolId: string; sessionPublicId: string; learnerId?: string },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
) {
  return toggleCheckoutSessionOrderBump(
    db,
    { ...input, clientIp: null, selected: false },
    clock,
    paymentProviderOverride,
  );
}

export async function startCheckoutSession(
  db: AppDb,
  context: CheckoutContext,
  input: {
    sessionPublicId: string;
    returnUrl: string;
    joiningReason?: string;
  },
  clock: Clock,
  paymentProvider?: PaymentProvider,
): Promise<
  | { ok: true; value: StorefrontCheckoutDto | CommunityCheckoutDto }
  | { ok: false; error: PlatformError }
> {
  const row = await loadCheckoutSession(db, context.schoolId, input.sessionPublicId);
  if (!row) return error("not_found");
  if (
    checkoutSessionExpired(row.session, clock) &&
    row.session.status !== "completed"
  ) {
    await expireCheckoutSession(db, row.session, clock);
    return error("not_found");
  }
  const accountId = context.schoolAccountId ?? context.learnerId!;
  if (row.session.schoolAccountId && row.session.schoolAccountId !== accountId) {
    return error("conflict", { reason: "checkout_session_already_claimed" });
  }
  if (!row.session.schoolAccountId) {
    await db
      .update(schema.storefrontCheckoutSessions)
      .set({ schoolAccountId: accountId, updatedAt: clock.now() })
      .where(
        and(
          eq(schema.storefrontCheckoutSessions.id, row.session.id),
          isNull(schema.storefrontCheckoutSessions.schoolAccountId),
        ),
      );
    const claimed = await loadCheckoutSession(
      db,
      context.schoolId,
      input.sessionPublicId,
    );
    if (!claimed || claimed.session.schoolAccountId !== accountId) {
      return error("conflict", { reason: "checkout_session_already_claimed" });
    }
  }
  // A code the learner applied before signing in, on a page that hasn't
  // caught up yet, still gives way to their trial. The page priced the
  // checkout with the code, so it isn't started as a trial behind the
  // learner's back either: the code is dropped and the learner sees the
  // trial price before starting again.
  if (
    await codeBlocksTrial(
      db,
      row,
      accountId,
      capabilityFromSettings(row.school.paymentSettingsEncrypted, paymentProvider),
      clock.now(),
    )
  ) {
    await dropSessionCode(db, row, clock);
    return couponRefused("coupon_trial_unsupported");
  }
  const result =
    row.session.entityType === "community"
      ? row.community
        ? await startLearnerCommunityCheckout(
            db,
            { ...context, learnerId: accountId },
            row.community.publicId,
            {
              planPublicId: row.plan.publicId,
              joiningReason: input.joiningReason ?? "",
              idempotencyKey: `session:${row.session.publicId}`,
              returnUrl: input.returnUrl,
              couponCode: row.coupon?.code,
              orderBumpOfferId: row.session.orderBumpOfferId,
            },
            clock,
            paymentProvider,
          )
        : error("not_found")
      : await startLearnerCheckout(
          db,
          context,
          {
            planPublicId: row.plan.publicId,
            idempotencyKey: `session:${row.session.publicId}`,
            returnUrl: input.returnUrl,
            couponCode: row.coupon?.code,
            orderBumpOfferId: row.session.orderBumpOfferId,
          },
          clock,
          paymentProvider,
        );
  if (!result.ok) return result;
  if (row.session.entityType === "community") {
    const attempt = await db
      .select({ id: schema.communityCheckoutAttempts.id })
      .from(schema.communityCheckoutAttempts)
      .where(eq(schema.communityCheckoutAttempts.publicId, result.value.id))
      .limit(1);
    await db
      .update(schema.storefrontCheckoutSessions)
      .set({
        communityCheckoutId: attempt[0]?.id ?? null,
        status: finalCheckoutStatus(result.value.status) ? "completed" : "open",
        updatedAt: clock.now(),
      })
      .where(eq(schema.storefrontCheckoutSessions.id, row.session.id));
  } else {
    const attempt = await db
      .select({ id: schema.storefrontCheckoutAttempts.id })
      .from(schema.storefrontCheckoutAttempts)
      .where(eq(schema.storefrontCheckoutAttempts.publicId, result.value.id))
      .limit(1);
    if (attempt[0]) {
      await db
        .update(schema.storefrontCheckoutSessions)
        .set({
          checkoutId: attempt[0].id,
          status: finalCheckoutStatus(result.value.status) ? "completed" : "open",
          updatedAt: clock.now(),
        })
        .where(eq(schema.storefrontCheckoutSessions.id, row.session.id));
    } else if (finalCheckoutStatus(result.value.status)) {
      await db
        .update(schema.storefrontCheckoutSessions)
        .set({ status: "completed", updatedAt: clock.now() })
        .where(eq(schema.storefrontCheckoutSessions.id, row.session.id));
    }
  }
  return result;
}

async function loadCheckoutById(
  db: AppDb,
  context: CheckoutContext,
  checkoutPublicId: string,
) {
  const rows = await db
    .select({
      attempt: schema.storefrontCheckoutAttempts,
      plan: schema.storefrontPlans,
      product: schema.products,
    })
    .from(schema.storefrontCheckoutAttempts)
    .innerJoin(
      schema.storefrontPlans,
      and(
        eq(schema.storefrontPlans.id, schema.storefrontCheckoutAttempts.planId),
        eq(schema.storefrontPlans.entityType, "product"),
      ),
    )
    .innerJoin(
      schema.products,
      eq(schema.products.id, schema.storefrontCheckoutAttempts.productId),
    )
    .where(
      and(
        eq(schema.storefrontCheckoutAttempts.publicId, checkoutPublicId),
        eq(schema.storefrontCheckoutAttempts.schoolId, context.schoolId),
        eq(schema.storefrontCheckoutAttempts.schoolAccountId, context.schoolAccountId ?? context.learnerId!),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function markCheckoutFailed(db: AppDb, id: string, clock: Clock) {
  const now = clock.now();
  await db
    .update(schema.storefrontCheckoutAttempts)
    .set({ status: "failed", updatedAt: now, completedAt: now })
    .where(eq(schema.storefrontCheckoutAttempts.id, id));
}

async function fulfillFreeCheckout(
  db: AppDb,
  row: CheckoutRow,
  product: typeof schema.products.$inferSelect,
  plan: typeof schema.storefrontPlans.$inferSelect,
  context: CheckoutContext,
  clock: Clock,
): Promise<CheckoutRow> {
  const now = clock.now();
  return db.transaction(async (tx) => {
    const current = (
      await tx
        .select()
        .from(schema.storefrontCheckoutAttempts)
        .where(eq(schema.storefrontCheckoutAttempts.id, row.id))
        .limit(1)
    )[0];
    if (!current) throw new Error("storefront_checkout_missing");
    if (current.status === "paid") return current;
    await assertCouponUsesLeft(tx as unknown as AppDb, current);
    const membership = await upsertLearnerMembership(
      tx as unknown as AppDb,
      {
        schoolId: context.schoolId,
        schoolAccountId: context.schoolAccountId ?? context.learnerId!,
        entityType: "product",
        entityId: product.publicId,
        paymentPlanId: plan.publicId,
        status: "active",
        sessionId: current.publicId,
      },
      clock,
    );
    await tx
      .update(schema.storefrontCheckoutAttempts)
      .set({ membershipId: membership.id, updatedAt: now })
      .where(eq(schema.storefrontCheckoutAttempts.id, current.id));
    await activateAddOn(
      tx as unknown as AppDb,
      {
        ref: { checkout: "storefront", attemptId: current.id },
        schoolId: context.schoolId,
        schoolAccountId: current.schoolAccountId,
        attemptPublicId: current.publicId,
        recordPurchase: true,
      },
      clock,
    );
    // A free product is an enrolment (paid ones record a purchase), so it
    // counts in the school's overview like any other enrolment.
    await recordActivity(
      tx as unknown as AppDb,
      {
        schoolId: context.schoolId,
        actorId: context.schoolAccountId ?? context.learnerId!,
        type: ActivityType.ENROLLED,
        entityId: product.publicId,
        metadata: { membershipId: membership.publicId },
      },
      clock,
    );
    const providerPaymentId = `free_${current.publicId}`;
    const discount = paymentDiscount(current, current.amountMinor);
    const payment = {
      id: uuidv7(clock),
      publicId: createPublicId("pay", clock),
      checkoutId: current.id,
      membershipId: membership.id,
      providerPaymentId,
      kind: "one_time" as const,
      status: "succeeded" as const,
      currency: current.currency,
      amountMinor: current.amountMinor,
      ...discount,
      occurredAt: now,
      createdAt: now,
      updatedAt: now,
    };
    await tx.insert(schema.storefrontPayments).values(payment);
    await tx.insert(schema.storefrontInvoices).values({
      id: uuidv7(clock),
      publicId: createPublicId("inv", clock),
      paymentId: payment.id,
      checkoutId: current.id,
      membershipId: membership.id,
      providerInvoiceId: null,
      status: "paid",
      currency: current.currency,
      amountMinor: current.amountMinor,
      ...discount,
      issuedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    // A fully discounted purchase is granted here, so this is where its
    // code is used.
    await recordCouponRedemption(
      tx as unknown as AppDb,
      {
        schoolId: current.schoolId,
        couponId: current.couponId,
        schoolAccountId: current.schoolAccountId,
        entityType: "product",
        checkoutPublicId: current.publicId,
        currency: current.currency,
        amountMinor: current.amountMinor,
        discountAmountMinor: discount.discountAmountMinor,
      },
      clock,
    );
    await tx
      .update(schema.storefrontCheckoutAttempts)
      .set({ status: "paid", updatedAt: now, completedAt: now })
      .where(eq(schema.storefrontCheckoutAttempts.id, current.id));
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: context.schoolId,
      actorId: context.learnerPublicId,
      // This path completes only free checkouts.
      action: "storefront_checkout.free_access_granted",
      resourceType: "storefront_checkout",
      resourceId: current.publicId,
      requestId: context.requestId,
      createdAt: now,
    });
    return {
      ...current,
      status: "paid" as const,
      updatedAt: now,
      completedAt: now,
    };
  });
}

/** Whether the product subscription behind a membership is past due. */
async function productSubscriptionPastDue(
  db: AppDb,
  schoolId: string,
  providerSubscriptionId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: schema.storefrontSubscriptions.id })
    .from(schema.storefrontSubscriptions)
    .innerJoin(
      schema.storefrontCheckoutAttempts,
      eq(schema.storefrontCheckoutAttempts.id, schema.storefrontSubscriptions.checkoutId),
    )
    .where(
      and(
        eq(schema.storefrontSubscriptions.providerSubscriptionId, providerSubscriptionId),
        eq(schema.storefrontCheckoutAttempts.schoolId, schoolId),
        eq(schema.storefrontSubscriptions.status, "past_due"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Whether the product subscription behind a membership is in its free trial
 * (unconverted, not yet ended), whatever its status: a trial the learner
 * cancelled still gives access until it ends.
 */
async function inProductTrial(
  db: AppDb,
  schoolId: string,
  providerSubscriptionId: string,
  clock: Clock,
): Promise<boolean> {
  const subscription = (
    await db
      .select({ subscription: schema.storefrontSubscriptions })
      .from(schema.storefrontSubscriptions)
      .innerJoin(
        schema.storefrontCheckoutAttempts,
        eq(
          schema.storefrontCheckoutAttempts.id,
          schema.storefrontSubscriptions.checkoutId,
        ),
      )
      .where(
        and(
          eq(
            schema.storefrontSubscriptions.providerSubscriptionId,
            providerSubscriptionId,
          ),
          eq(schema.storefrontCheckoutAttempts.schoolId, schoolId),
        ),
      )
      .limit(1)
  )[0]?.subscription;
  return !!subscription && isTrialing(subscription, clock.now());
}

export async function startLearnerCheckout(
  db: AppDb,
  context: CheckoutContext,
  input: {
    planPublicId: string;
    idempotencyKey: string;
    returnUrl: string;
    couponCode?: string | null;
    /** The offer the learner ticked on their checkout session. */
    orderBumpOfferId?: string | null;
  },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<
  { ok: true; value: StorefrontCheckoutDto } | { ok: false; error: PlatformError }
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
  const isLocalReturnHost =
    parsedReturnUrl.hostname === "localhost" ||
    parsedReturnUrl.hostname.endsWith(".localhost") ||
    parsedReturnUrl.hostname === "127.0.0.1";
  if (parsedReturnUrl.protocol !== "https:" && !isLocalReturnHost) {
    return error("validation_failed", { reason: "invalid_return_url" });
  }
  const existing = await db
    .select()
    .from(schema.storefrontCheckoutAttempts)
    .where(
      and(
        eq(schema.storefrontCheckoutAttempts.schoolId, context.schoolId),
        eq(schema.storefrontCheckoutAttempts.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);
  if (existing[0]) {
    const row = existing[0];
    const selected = await loadCheckoutPlan(db, context.schoolId, input.planPublicId);
    if (
      !selected ||
      row.schoolAccountId !== (context.schoolAccountId ?? context.learnerId) ||
      row.planId !== selected.plan.id ||
      row.productId !== selected.product.id
    ) {
      return error("conflict", { reason: "idempotency_key_reused" });
    }
    if (row.status === "pending" && !row.providerCheckoutId) {
      return error("conflict", { reason: "checkout_in_progress" });
    }
    return {
      ok: true,
      value: checkoutToDto(
        row,
        context.publicSchoolId,
        selected.product.publicId,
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
  const selected = await loadCheckoutPlan(db, context.schoolId, input.planPublicId);
  if (!selected) return error("not_found");
  const paymentProvider =
    selected.plan.kind === "free"
      ? null
      : await getPaymentProvider(db, context.schoolId, paymentProviderOverride);
  // Without a gateway only a fully discounted purchase can go ahead; that is
  // known once the code is checked below.
  if (selected.plan.kind !== "free" && !paymentProvider && !input.couponCode?.trim()) {
    return error("conflict", { reason: "provider_unavailable" });
  }
  const existingMembership = await findLearnerMembership(db, {
    schoolId: context.schoolId,
    learnerId: context.learnerId,
    entityType: "product",
    entityId: selected.product.publicId,
  });
  if (existingMembership?.status === "rejected") {
    return error("conflict", { reason: "membership_rejected" });
  }
  // A subscription whose renewal failed stays open at the provider, which
  // keeps retrying it. Buying the product again would start a second
  // subscription beside it and charge the learner twice once a retry goes
  // through (#1210). Staff may have given the learner access meanwhile.
  if (
    (existingMembership?.status === "payment_failed" ||
      existingMembership?.status === "active") &&
    existingMembership.subscriptionId &&
    (await productSubscriptionPastDue(
      db,
      context.schoolId,
      existingMembership.subscriptionId,
    ))
  ) {
    return error("conflict", { reason: "subscription_past_due" });
  }
  // A learner who already has access never starts another checkout: staging
  // one would set their membership to pending and lock them out until (or
  // unless) they paid again. Only a subscription the provider reports as
  // lapsed counts as no longer having access.
  if (existingMembership?.status === "active") {
    // A trial keeps access until it ends, even one the learner cancelled
    // (Razorpay cancels at once at the provider), so the provider isn't asked.
    const billedBy = await getPurchasePaymentProvider(
      db,
      context.schoolId,
      existingMembership.subscriptionMethod,
      paymentProviderOverride,
    );
    const subscriptionLapsed =
      Boolean(existingMembership.subscriptionId) &&
      !(await inProductTrial(
        db,
        context.schoolId,
        existingMembership.subscriptionId!,
        clock,
      )) &&
      Boolean(billedBy?.validateSubscription) &&
      !(await billedBy!.validateSubscription!(existingMembership.subscriptionId!));
    if (!subscriptionLapsed) {
      return error("conflict", { reason: "already_member" });
    }
    await db
      .update(schema.learnerMemberships)
      .set({ status: "expired", updatedAt: clock.now() })
      .where(eq(schema.learnerMemberships.id, existingMembership.id));
    await queueMembershipContactSync(db, {
      membership: existingMembership,
      previousStatus: existingMembership.status,
      nextStatus: "expired",
      clock,
    });
    existingMembership.status = "expired";
  } else if (
    await hasActiveProductAccess(
      db,
      context.schoolId,
      context.schoolAccountId ?? context.learnerId!,
      selected.product.publicId,
    )
  ) {
    // Access that came with a community plan counts too.
    return error("conflict", { reason: "already_member" });
  }
  const accountId = context.schoolAccountId ?? context.learnerId!;
  const priced = await priceCheckoutWithCode(
    db,
    {
      schoolId: context.schoolId,
      plan: selected.plan,
      currency: selected.school.currency.toUpperCase(),
      couponCode: input.couponCode,
      schoolAccountId: accountId,
      provider: paymentProvider?.name ?? null,
    },
    clock,
  );
  if (!priced.ok) return priced;
  const trialEntity: TrialEntity = {
    schoolId: context.schoolId,
    schoolAccountId: accountId,
    entityType: "product",
    entityPublicId: selected.product.publicId,
    entityId: selected.product.id,
  };
  // A free checkout charges nothing later either, so it never has a trial; a
  // learner who used theirs gets a normal paid checkout.
  const offered =
    paymentProvider && !priced.value.free
      ? offeredTrial(selected.plan, paymentProvider.trials, {
          hasDiscount: priced.value.discountAmountMinor > 0,
        })
      : null;
  let trial = offered && (await isTrialAvailable(db, trialEntity)) ? offered : null;
  // Order bumps and trials never combine (add-ons are charged at once).
  const bumpChoice = trial
    ? ({ ok: true, value: null } as const)
    : await orderBumpForStart(db, {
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
  const now = clock.now();
  const row = {
    id: uuidv7(clock),
    publicId: createPublicId("chk", clock),
    schoolId: context.schoolId,
    schoolAccountId: accountId,
    productId: selected.product.id,
    planId: selected.plan.id,
    provider: pricing.free ? ("free" as const) : paymentProvider!.name,
    idempotencyKey,
    providerCheckoutId: null,
    providerCheckoutUrl: null,
    status: "pending" as const,
    currency: selected.school.currency.toUpperCase(),
    amountMinor: pricing.amountMinor,
    ...checkoutDiscountValues(pricing),
    // `amountMinor` stays the post-trial price: the first charge is checked
    // against it.
    trialDays: trial?.days ?? null,
    trialEndsAt: trial ? trialEndsAt(trial.days, now) : null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    membershipId: null,
  };
  try {
    await db.insert(schema.storefrontCheckoutAttempts).values(row);
  } catch (caught) {
    if (isUniqueViolation(caught, "storefront_checkout_school_idempotency_uidx")) {
      return error("conflict", { reason: "checkout_in_progress" });
    }
    throw caught;
  }
  // Reserved right after the attempt it points at exists. Not in one
  // transaction: a parallel reservation surfaces as a unique violation, which
  // `reserveTrialUsage` recovers from and Postgres can't inside a transaction.
  // Losing the race (the trial was used meanwhile) makes it a paid checkout.
  if (
    trial &&
    !(await reserveTrialUsage(
      db,
      trialEntity,
      { checkout: "storefront", attemptId: row.id },
      clock,
    ))
  ) {
    trial = null;
    row.trialDays = null;
    row.trialEndsAt = null;
    await db
      .update(schema.storefrontCheckoutAttempts)
      .set({ trialDays: null, trialEndsAt: null })
      .where(eq(schema.storefrontCheckoutAttempts.id, row.id));
  }
  await insertMainCheckoutItem(
    db,
    {
      checkout: "storefront",
      attempt: row,
      productId: selected.product.id,
      pricing: pricing.main,
    },
    clock,
  );
  let membership: LearnerMembershipRow;
  try {
    membership = await upsertLearnerMembership(
      db,
      {
        schoolId: context.schoolId,
        schoolAccountId: accountId,
        entityType: "product",
        entityId: selected.product.publicId,
        paymentPlanId: selected.plan.publicId,
        status: "pending",
        ...(selected.plan.kind === "free"
          ? {}
          : { subscriptionId: null, subscriptionMethod: null }),
        sessionId: row.publicId,
      },
      clock,
    );
  } catch (caught) {
    // Another checkout of this learner created the membership first.
    if (!isUniqueViolation(caught, "learner_memberships_direct_entity_uidx")) {
      throw caught;
    }
    await markCheckoutFailed(db, row.id, clock);
    await releaseTrialUsage(db, { checkout: "storefront", attemptId: row.id }, clock);
    return error("conflict", { reason: "checkout_in_progress" });
  }
  await db
    .update(schema.storefrontCheckoutAttempts)
    .set({ membershipId: membership.id, updatedAt: clock.now() })
    .where(eq(schema.storefrontCheckoutAttempts.id, row.id));
  const linkedRow = { ...row, membershipId: membership.id };
  const stagedAddOn: StagedAddOn | null = bump
    ? await stageAddOn(
        db,
        {
          ref: { checkout: "storefront", attemptId: row.id },
          attempt: row,
          schoolAccountId: accountId,
          bump,
        },
        clock,
      )
    : null;
  if (pricing.free) {
    let paid: CheckoutRow;
    try {
      paid = await fulfillFreeCheckout(
        db,
        linkedRow,
        selected.product,
        selected.plan,
        context,
        clock,
      );
    } catch (caught) {
      if (!(caught instanceof CouponLimitReachedError)) throw caught;
      await markCheckoutFailed(db, row.id, clock);
      await unstageLearnerMembership(db, membership.id, existingMembership);
      return couponRefused(caught.reason);
    }
    await notifyPaymentSucceeded(
      db,
      { resourceType: "product", providerPaymentId: `free_${paid.publicId}` },
      clock,
    );
    return {
      ok: true,
      value: checkoutToDto(
        paid,
        context.publicSchoolId,
        selected.product.publicId,
        selected.plan.publicId,
      ),
    };
  }
  let checkout: PaymentCheckoutResult;
  const charge = gatewayPricing(pricing.main);
  try {
    checkout = await paymentProvider!.createCheckout({
      paymentPlan: {
        kind: selected.plan.kind,
        amountMinor: charge.amountMinor,
        billingInterval: selected.plan.billingInterval,
        installmentCount: selected.plan.installmentCount,
        providerProductId: selected.plan.providerProductId,
      },
      ...(charge.discount ? { discount: charge.discount } : {}),
      ...(bump
        ? { addOn: { title: bump.addOnProduct.title, amountMinor: bump.amountMinor } }
        : {}),
      ...(trial ? { trial } : {}),
      product: { id: selected.product.publicId, title: selected.product.title },
      schoolName: selected.school.name,
      customer: { email: context.learnerEmail, name: context.learnerName },
      currency: selected.school.currency.toUpperCase(),
      locale: selected.school.locale,
      returnUrl: input.returnUrl,
      metadata: {
        courselit_checkout_id: row.publicId,
        courselit_school_id: context.publicSchoolId,
        courselit_learner_id: context.learnerPublicId,
        courselit_product_id: selected.product.publicId,
        courselit_plan_id: selected.plan.publicId,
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
      entity_type: "product",
    });
    await markCheckoutFailed(db, row.id, clock);
    await releaseTrialUsage(db, { checkout: "storefront", attemptId: row.id }, clock);
    await unstageLearnerMembership(db, membership.id, existingMembership);
    await unstageAddOn(db, stagedAddOn);
    await notifyCheckoutRefused(
      db,
      {
        schoolId: context.schoolId,
        provider: paymentProvider!.name,
        title: selected.product.title,
      },
      clock,
    );
    return error("conflict", { reason: "checkout_refused" });
  }
  const updatedAt = clock.now();
  await db
    .update(schema.storefrontCheckoutAttempts)
    .set({
      providerCheckoutId: checkout.checkoutId,
      providerCheckoutUrl: checkout.checkoutUrl,
      updatedAt,
    })
    .where(eq(schema.storefrontCheckoutAttempts.id, row.id));
  // A trial charges nothing today; its first charge creates the invoice.
  if (!trial) {
    await db.insert(schema.storefrontInvoices).values({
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
      createdAt: updatedAt,
      updatedAt,
    });
  }
  return {
    ok: true,
    value: {
      ...checkoutToDto(
        {
          ...linkedRow,
          providerCheckoutId: checkout.checkoutId,
          providerCheckoutUrl: checkout.checkoutUrl,
          updatedAt,
        },
        context.publicSchoolId,
        selected.product.publicId,
        selected.plan.publicId,
        checkout.checkoutData,
      ),
      checkoutUrl: checkout.checkoutUrl,
      checkoutData: checkout.checkoutData,
    },
  };
}

export async function getLearnerCheckout(
  db: AppDb,
  context: CheckoutContext,
  checkoutPublicId: string,
): Promise<
  { ok: true; value: StorefrontCheckoutDto } | { ok: false; error: PlatformError }
> {
  const row = await loadCheckoutById(db, context, checkoutPublicId);
  if (!row) return error("not_found");
  return {
    ok: true,
    value: checkoutToDto(
      row.attempt,
      context.publicSchoolId,
      row.product.publicId,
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
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Whether every installment of an installment plan has been paid through
 * this checkout. A paid-off plan grants lifetime access, so the provider
 * ending its subscription afterwards must not revoke anything.
 */
export async function installmentPlanPaidOff(
  db: AppDb,
  checkoutId: string,
  plan: Pick<typeof schema.storefrontPlans.$inferSelect, "kind" | "installmentCount">,
): Promise<boolean> {
  if (plan.kind !== "installment" || !plan.installmentCount) return false;
  const paid = await db
    .select({ id: schema.storefrontInvoices.id })
    .from(schema.storefrontInvoices)
    .where(
      and(
        eq(schema.storefrontInvoices.checkoutId, checkoutId),
        eq(schema.storefrontInvoices.status, "paid"),
      ),
    );
  return paid.length >= plan.installmentCount;
}

function metadataFrom(data: Record<string, unknown>): Record<string, string> {
  const raw = data.metadata ?? data.custom_data;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") result[key] = value;
  }
  return result;
}

function storefrontAttemptInScope(scope: PaymentWebhookScope) {
  return and(
    eq(schema.storefrontCheckoutAttempts.schoolId, scope.schoolId),
    eq(schema.storefrontCheckoutAttempts.provider, scope.provider),
  );
}

async function findEventCheckout(
  db: AppDb,
  data: Record<string, unknown>,
  scope: PaymentWebhookScope,
) {
  const metadata = metadataFrom(data);
  const checkoutPublicId = metadata.courselit_checkout_id;
  if (checkoutPublicId) {
    const rows = await db
      .select({
        attempt: schema.storefrontCheckoutAttempts,
        plan: schema.storefrontPlans,
        product: schema.products,
      })
      .from(schema.storefrontCheckoutAttempts)
      .innerJoin(
        schema.storefrontPlans,
        and(
          eq(schema.storefrontPlans.id, schema.storefrontCheckoutAttempts.planId),
          eq(schema.storefrontPlans.entityType, "product"),
        ),
      )
      .innerJoin(
        schema.products,
        eq(schema.products.id, schema.storefrontCheckoutAttempts.productId),
      )
      .where(and(eq(schema.storefrontCheckoutAttempts.publicId, checkoutPublicId), storefrontAttemptInScope(scope)))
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
    const rows = await db
      .select({
        attempt: schema.storefrontCheckoutAttempts,
        plan: schema.storefrontPlans,
        product: schema.products,
      })
      .from(schema.storefrontSubscriptions)
      .innerJoin(
        schema.storefrontCheckoutAttempts,
        eq(schema.storefrontCheckoutAttempts.id, schema.storefrontSubscriptions.checkoutId),
      )
      .innerJoin(
        schema.storefrontPlans,
        and(
          eq(schema.storefrontPlans.id, schema.storefrontCheckoutAttempts.planId),
          eq(schema.storefrontPlans.entityType, "product"),
        ),
      )
      .innerJoin(
        schema.products,
        eq(schema.products.id, schema.storefrontCheckoutAttempts.productId),
      )
      .where(
        and(
          eq(schema.storefrontSubscriptions.providerSubscriptionId, providerSubscriptionId),
          storefrontAttemptInScope(scope),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }
  if (!providerCheckoutId) return null;
  const rows = await db
    .select({
      attempt: schema.storefrontCheckoutAttempts,
      plan: schema.storefrontPlans,
      product: schema.products,
    })
    .from(schema.storefrontCheckoutAttempts)
    .innerJoin(
      schema.storefrontPlans,
      and(
        eq(schema.storefrontPlans.id, schema.storefrontCheckoutAttempts.planId),
        eq(schema.storefrontPlans.entityType, "product"),
      ),
    )
    .innerJoin(
      schema.products,
      eq(schema.products.id, schema.storefrontCheckoutAttempts.productId),
    )
    .where(and(eq(schema.storefrontCheckoutAttempts.providerCheckoutId, providerCheckoutId), storefrontAttemptInScope(scope)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Returns whether access was revoked: the attempt still owned it, and no other
 * purchase of the product took it over.
 */
export async function revokeStorefrontAccess(
  tx: AppDb,
  attempt: CheckoutRow,
  clock: Clock,
  status: "expired" | "payment_failed",
  options?: { cancelSubscription?: boolean; paymentProvider?: PaymentProvider | null },
): Promise<boolean> {
  if (!attempt.membershipId) return false;
  return endProductAccess(tx, attempt.membershipId, attempt, status, clock, options);
}

type EventCheckout = NonNullable<Awaited<ReturnType<typeof findEventCheckout>>>;

/**
 * `subscription.trial_started` for a product checkout started as a trial.
 * Once per attempt: the attempt becomes `trial_started`, the subscription is
 * recorded with its trial end (the provider's wins), the membership is
 * activated and linked, and the trial usage becomes `used`. Nothing is
 * charged, so no payment, invoice, purchase or revenue is recorded; the first
 * `payment.succeeded` converts it. A second trial (another tab already used
 * the learner's one) is cancelled at the provider at once, uncharged.
 */
async function startProductTrial(
  db: AppDb,
  eventCheckout: EventCheckout | null,
  data: Record<string, unknown>,
  clock: Clock,
  requestId: string,
  paymentProvider?: PaymentProvider,
): Promise<"processed" | "ignored"> {
  if (!eventCheckout || eventCheckout.attempt.trialDays === null) return "ignored";
  const subscriptionId = stringValue(data.subscription_id ?? data.id);
  if (!subscriptionId) throw new Error("trial_subscription_missing");
  const now = clock.now();
  const ref = { checkout: "storefront" as const, attemptId: eventCheckout.attempt.id };
  const outcome = await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as AppDb;
    const current = (
      await tx
        .select()
        .from(schema.storefrontCheckoutAttempts)
        .where(eq(schema.storefrontCheckoutAttempts.id, ref.attemptId))
        .for("update")
        .limit(1)
    )[0];
    // A repeated event, or one for an attempt cancelled as a second trial.
    if (!current || current.status !== "pending") return "repeat" as const;
    // The first trial to start claims the learner's one trial; an erased
    // learner, or a trial another attempt already used, gets cancelled.
    const usage = await claimTrialUsageAtStart(
      tx,
      {
        schoolId: current.schoolId,
        schoolAccountId: current.schoolAccountId,
        entityType: "product",
        entityPublicId: eventCheckout.product.publicId,
        entityId: current.productId,
      },
      ref,
      clock,
    );
    if (usage === "not_held") return "second_trial" as const;
    const endsAt =
      dateValue(data.trial_ends_at) ??
      current.trialEndsAt ??
      trialEndsAt(current.trialDays ?? eventCheckout.attempt.trialDays!, now);
    await tx
      .update(schema.storefrontCheckoutAttempts)
      .set({ status: "trial_started", trialEndsAt: endsAt, updatedAt: now })
      .where(eq(schema.storefrontCheckoutAttempts.id, current.id));
    // A learner erased since the checkout began has nobody to grant access to.
    const membership = current.schoolAccountId
      ? await upsertLearnerMembership(
          tx,
          {
            schoolId: current.schoolId,
            schoolAccountId: current.schoolAccountId,
            entityType: "product",
            entityId: eventCheckout.product.publicId,
            paymentPlanId: eventCheckout.plan.publicId,
            status: "active",
            subscriptionId,
            subscriptionMethod: current.provider,
            sessionId: current.publicId,
          },
          clock,
        )
      : null;
    if (membership && current.membershipId !== membership.id) {
      await tx
        .update(schema.storefrontCheckoutAttempts)
        .set({ membershipId: membership.id, updatedAt: now })
        .where(eq(schema.storefrontCheckoutAttempts.id, current.id));
    }
    const existing = (
      await tx
        .select({
          id: schema.storefrontSubscriptions.id,
          checkoutId: schema.storefrontSubscriptions.checkoutId,
        })
        .from(schema.storefrontSubscriptions)
        .where(
          eq(schema.storefrontSubscriptions.providerSubscriptionId, subscriptionId),
        )
        .limit(1)
    )[0];
    // The trial start only ever describes its own checkout's subscription.
    if (existing && existing.checkoutId !== current.id) {
      throw new Error("subscription_checkout_mismatch");
    }
    const currentPeriodEnd = dateValue(data.current_period_end) ?? endsAt;
    if (existing) {
      await tx
        .update(schema.storefrontSubscriptions)
        .set({ trialEndsAt: endsAt, currentPeriodEnd, updatedAt: now })
        .where(eq(schema.storefrontSubscriptions.id, existing.id));
    } else {
      await tx.insert(schema.storefrontSubscriptions).values({
        id: uuidv7(clock),
        publicId: createPublicId("sub", clock),
        checkoutId: current.id,
        providerSubscriptionId: subscriptionId,
        status: "active",
        currentPeriodEnd,
        cancelAt: null,
        cancelAtPeriodEnd: false,
        trialEndsAt: endsAt,
        trialConvertedAt: null,
        trialReminderSentAt: null,
        createdAt: now,
        updatedAt: now,
      });
    }
    await tx
      .update(schema.storefrontCheckoutSessions)
      .set({ status: "completed", updatedAt: now })
      .where(eq(schema.storefrontCheckoutSessions.checkoutId, current.id));
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: current.schoolId,
      actorId: "payment:webhook",
      action: "storefront_checkout.trial_started",
      resourceType: "storefront_checkout",
      resourceId: current.publicId,
      requestId,
      createdAt: now,
    });
    return "started" as const;
  });
  if (outcome === "repeat") return "processed";
  if (outcome === "second_trial") {
    // Cancel before recording it, so a provider outage retries the event
    // rather than leaving a trial that would charge.
    if (!paymentProvider?.cancelSubscription) throw new Error("provider_unavailable");
    await paymentProvider.cancelSubscription(subscriptionId);
    await db
      .update(schema.storefrontCheckoutAttempts)
      .set({ status: "cancelled", updatedAt: now, completedAt: now })
      .where(
        and(
          eq(schema.storefrontCheckoutAttempts.id, ref.attemptId),
          eq(schema.storefrontCheckoutAttempts.status, "pending"),
        ),
      );
    return "processed";
  }
  await notifyTrialStarted(
    db,
    { resourceType: "product", checkoutId: ref.attemptId },
    clock,
  );
  return "processed";
}

/**
 * Drops the trial from a pending trial checkout the provider charged instead:
 * the attempt becomes a normal paid checkout and the trial usage it reserved
 * is given back (the paid checkout then counts against a later trial).
 */
async function dropProductTrial(
  db: AppDb,
  attempt: CheckoutRow,
  clock: Clock,
): Promise<CheckoutRow> {
  const now = clock.now();
  await db.transaction(async (tx) => {
    await tx
      .update(schema.storefrontCheckoutAttempts)
      .set({ trialDays: null, trialEndsAt: null, updatedAt: now })
      .where(
        and(
          eq(schema.storefrontCheckoutAttempts.id, attempt.id),
          eq(schema.storefrontCheckoutAttempts.status, "pending"),
        ),
      );
    await releaseTrialUsage(
      tx as unknown as AppDb,
      { checkout: "storefront", attemptId: attempt.id },
      clock,
    );
  });
  return { ...attempt, trialDays: null, trialEndsAt: null, updatedAt: now };
}

async function processPaymentEvent(
  db: AppDb,
  scope: PaymentWebhookScope,
  eventType: string,
  data: Record<string, unknown>,
  clock: Clock,
  requestId: string,
  paymentProvider?: PaymentProvider,
): Promise<"processed" | "ignored"> {
  const eventCheckout = await findEventCheckout(db, data, scope);
  if (eventType === "subscription.trial_started") {
    return startProductTrial(
      db,
      eventCheckout,
      data,
      clock,
      requestId,
      paymentProvider,
    );
  }
  // Provider events arrive in any order. Until a trial checkout's trial is
  // recorded, its other events are retried rather than applied: they would
  // otherwise record the subscription (Stripe reports a trialing
  // subscription as `subscription.active`) before the trial. Not forever:
  // see `pendingTrialEventHandling`.
  const pendingTrial = eventCheckout
    ? pendingTrialEventHandling(
        eventCheckout.attempt,
        eventType,
        integerValue(data.amount ?? data.total_amount),
        clock.now(),
      )
    : "apply";
  if (pendingTrial === "wait") throw new Error("trial_not_started");
  if (pendingTrial === "charged") {
    // The provider charged instead of starting the trial: no trial happened,
    // so this is a normal first payment.
    eventCheckout!.attempt = await dropProductTrial(db, eventCheckout!.attempt, clock);
  }
  const paymentId = stringValue(data.payment_id);
  if (eventType === "payment.succeeded") {
    if (!eventCheckout || !paymentId) return "ignored";
    const amount = integerValue(data.amount ?? data.total_amount);
    const currency = stringValue(data.currency ?? data.billing_currency)?.toUpperCase();
    if (amount === null || !currency) throw new Error("payment_amount_missing");
    if (
      !acceptedPaymentAmounts(eventCheckout.attempt).includes(amount) ||
      currency !== eventCheckout.attempt.currency
    ) {
      throw new Error("payment_amount_mismatch");
    }
    const discount = paymentDiscount(eventCheckout.attempt, amount);
    const now = clock.now();
    const effect = await subscriptionPaymentEffect(
      db,
      {
        checkout: "storefront",
        attemptId: eventCheckout.attempt.id,
        plan: eventCheckout.plan,
        providerPaymentId: paymentId,
        providerSubscriptionId: stringValue(data.subscription_id),
        providerInvoiceId: stringValue(data.invoice_id),
      },
      paymentProvider,
    );
    const givesAccess = effect !== "ended";
    await db.transaction(async (tx) => {
      const current = (
        await tx
          .select()
          .from(schema.storefrontCheckoutAttempts)
          .where(eq(schema.storefrontCheckoutAttempts.id, eventCheckout.attempt.id))
          .limit(1)
      )[0];
      if (!current) throw new Error("storefront_checkout_missing");
      const providerInvoiceId = stringValue(data.invoice_id);
      // One charge can be reported by several events with different payment
      // ids (e.g. a checkout session and its first invoice); the provider
      // invoice id ties them to the payment already recorded.
      const existingPayment =
        (
          await tx
            .select()
            .from(schema.storefrontPayments)
            .where(eq(schema.storefrontPayments.providerPaymentId, paymentId))
            .limit(1)
        )[0] ??
        (providerInvoiceId
          ? (
              await tx
                .select({ payment: schema.storefrontPayments })
                .from(schema.storefrontInvoices)
                .innerJoin(
                  schema.storefrontPayments,
                  eq(schema.storefrontPayments.id, schema.storefrontInvoices.paymentId),
                )
                .where(eq(schema.storefrontInvoices.providerInvoiceId, providerInvoiceId))
                .limit(1)
            )[0]?.payment
          : undefined);
      const isNewPayment = !existingPayment;
      let payment = existingPayment;
      if (payment && payment.checkoutId !== current.id)
        throw new Error("payment_checkout_mismatch");
      // A late duplicate of a charge that was refunded or disputed since must
      // not restore access.
      if (payment && (payment.status === "refunded" || payment.status === "disputed")) {
        return;
      }
      // A learner erased since the checkout began is gone: the payment is
      // still recorded (money moved), but there is nobody to grant access to.
      // A late payment for a subscription that is over is only recorded too:
      // no later event would end the access it gave.
      const membership =
        current.schoolAccountId && givesAccess
          ? await upsertLearnerMembership(
              tx as unknown as AppDb,
              {
                schoolId: current.schoolId,
                schoolAccountId: current.schoolAccountId,
                entityType: "product",
                entityId: eventCheckout.product.publicId,
                paymentPlanId: eventCheckout.plan.publicId,
                status: "active",
                sessionId: current.publicId,
              },
              clock,
            )
          : null;
      if (membership && current.membershipId !== membership.id) {
        await tx
          .update(schema.storefrontCheckoutAttempts)
          .set({ membershipId: membership.id, updatedAt: now })
          .where(eq(schema.storefrontCheckoutAttempts.id, current.id));
      }
      if (givesAccess)
        await activateAddOn(
          tx as unknown as AppDb,
          {
            ref: { checkout: "storefront", attemptId: current.id },
            schoolId: current.schoolId,
            schoolAccountId: current.schoolAccountId,
            attemptPublicId: current.publicId,
            recordPurchase: isNewPayment,
          },
          clock,
        );
      const paymentMembershipId =
        membership?.id ?? (givesAccess ? null : current.membershipId);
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
        await tx.insert(schema.storefrontPayments).values(payment);
      } else if (payment.status !== "succeeded") {
        await tx
          .update(schema.storefrontPayments)
          .set({ status: "succeeded", updatedAt: now })
          .where(eq(schema.storefrontPayments.id, payment.id));
        payment = { ...payment, status: "succeeded", updatedAt: now };
      }
      const invoice = (
        await tx
          .select()
          .from(schema.storefrontInvoices)
          .where(
            or(
              eq(schema.storefrontInvoices.paymentId, payment.id),
              and(
                eq(schema.storefrontInvoices.checkoutId, current.id),
                eq(schema.storefrontInvoices.status, "pending"),
              ),
            ),
          )
          .limit(1)
      )[0];
      if (invoice) {
        await tx
          .update(schema.storefrontInvoices)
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
          .where(eq(schema.storefrontInvoices.id, invoice.id));
      } else {
        await tx.insert(schema.storefrontInvoices).values({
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
          createdAt: now,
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
            entityType: "product",
            checkoutPublicId: current.publicId,
            currency,
            amountMinor: amount,
            discountAmountMinor: discount.discountAmountMinor,
          },
          clock,
        );
      }
      if (current.status !== "paid") {
        await tx
          .update(schema.storefrontCheckoutAttempts)
          .set({
            status: "paid",
            updatedAt: now,
            completedAt: now,
          })
          .where(eq(schema.storefrontCheckoutAttempts.id, current.id));
      }
      if (isNewPayment && current.schoolAccountId) {
        await recordActivity(
          tx as unknown as AppDb,
          {
            schoolId: current.schoolId,
            actorId: current.schoolAccountId,
            type: ActivityType.PURCHASED,
            entityId: eventCheckout.product.publicId,
            metadata: {
              // The add-on is recorded as its own purchase.
              amountMinor: Math.max(
                0,
                amount -
                  (await addOnAmountMinor(tx as unknown as AppDb, {
                    checkout: "storefront",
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
                .select({ id: schema.storefrontSubscriptions.providerSubscriptionId })
                .from(schema.storefrontSubscriptions)
                .where(eq(schema.storefrontSubscriptions.checkoutId, current.id))
                .limit(1)
            )[0]?.id ?? null
          : null);
      let subscription: typeof schema.storefrontSubscriptions.$inferSelect | undefined;
      if (subscriptionId && recurringPlan) {
        subscription = (
          await tx
            .select({ subscription: schema.storefrontSubscriptions })
            .from(schema.storefrontSubscriptions)
            .innerJoin(schema.storefrontCheckoutAttempts, eq(schema.storefrontCheckoutAttempts.id, schema.storefrontSubscriptions.checkoutId))
            .where(
              and(
                eq(schema.storefrontSubscriptions.providerSubscriptionId, subscriptionId),
                storefrontAttemptInScope(scope),
              ),
            )
            .limit(1)
        )[0]?.subscription;
        const currentPeriodEnd = dateValue(data.current_period_end);
        if (!subscription) {
          subscription = {
            id: uuidv7(clock),
            publicId: createPublicId("sub", clock),
            checkoutId: current.id,
            providerSubscriptionId: subscriptionId,
            status: "active",
            currentPeriodEnd,
            cancelAt: null,
            cancelAtPeriodEnd: false,
            trialEndsAt: null,
            trialConvertedAt: null,
            trialReminderSentAt: null,
            createdAt: now,
            updatedAt: now,
          };
          await tx.insert(schema.storefrontSubscriptions).values(subscription);
        } else if (givesAccess) {
          // `resumed`: recorded as ended, but the provider still runs it.
          const recovered = subscription.status === "past_due" || effect === "resumed";
          const converted = isUnconvertedTrial(subscription);
          if (currentPeriodEnd || recovered || converted) {
            const changes = {
              ...(currentPeriodEnd ? { currentPeriodEnd } : {}),
              // A successful charge after a failed one (a renewal, or the
              // first charge after a trial) restores the subscription.
              ...(recovered ? { status: "active" as const } : {}),
              ...(effect === "resumed" ? { cancelAt: null } : {}),
              // The first charge after a free trial converts it.
              ...(converted ? { trialConvertedAt: now } : {}),
              updatedAt: now,
            };
            await tx
              .update(schema.storefrontSubscriptions)
              .set(changes)
              .where(eq(schema.storefrontSubscriptions.id, subscription.id));
            subscription = { ...subscription, ...changes };
          }
        }
        if (membership) {
          await tx
            .update(schema.learnerMemberships)
            .set({
              subscriptionId,
              subscriptionMethod: current.provider,
              updatedAt: now,
            })
            .where(eq(schema.learnerMemberships.id, membership.id));
        }
      }
      if (
        subscriptionId &&
        subscription &&
        subscription.status !== "cancelled" &&
        subscription.status !== "expired" &&
        eventCheckout.plan.kind === "installment" &&
        (await installmentPlanPaidOff(tx as unknown as AppDb, current.id, eventCheckout.plan))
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
          .update(schema.storefrontSubscriptions)
          .set({ status: "cancelled", cancelAt: now, updatedAt: now })
          .where(eq(schema.storefrontSubscriptions.id, subscription.id));
      }
      await tx.insert(schema.auditEvents).values({
        id: uuidv7(clock),
        schoolId: current.schoolId,
        actorId: "payment:webhook",
        action: "storefront_payment.succeeded",
        resourceType: "storefront_payment",
        resourceId: payment.publicId,
        requestId,
        createdAt: now,
      });
    });
    await notifyPaymentSucceeded(db, { resourceType: "product", providerPaymentId: paymentId }, clock);
    return "processed";
  }
  if (
    eventType === "payment.failed" ||
    eventType === "payment.cancelled" ||
    eventType === "payment.processing"
  ) {
    if (!eventCheckout) return "ignored";
    if (eventType === "payment.processing") return "processed";
    const now = clock.now();
    await db.transaction(async (tx) => {
      const current = (
        await tx
          .select()
          .from(schema.storefrontCheckoutAttempts)
          .where(eq(schema.storefrontCheckoutAttempts.id, eventCheckout.attempt.id))
          .limit(1)
      )[0];
      // A started trial is final like a paid checkout: its failed first
      // charge is handled like a failed renewal, through `past_due`.
      if (!current || finalCheckoutStatus(current.status)) return;
      await tx
        .update(schema.storefrontCheckoutAttempts)
        .set({
          status: eventType === "payment.failed" ? "failed" : "cancelled",
          updatedAt: now,
          completedAt: now,
        })
        .where(eq(schema.storefrontCheckoutAttempts.id, current.id));
      await releaseTrialUsage(
        tx as unknown as AppDb,
        { checkout: "storefront", attemptId: current.id },
        clock,
      );
      if (current.membershipId) {
        await revokeLearnerMembership(
          tx as unknown as AppDb,
          current.membershipId,
          "payment_failed",
          clock,
          { ownedBy: current.publicId },
        );
      }
      await revokeAddOn(
        tx as unknown as AppDb,
        { checkout: "storefront", attempt: current },
        "payment_failed",
        clock,
      );
    });
    return "processed";
  }
  if (eventType === "payment.partially_refunded") {
    // Some money went back but the learner keeps access; revenue drops by
    // what was refunded.
    const payment = await findRefundedPayment(db, data, scope);
    if (!payment) return "ignored";
    const refunded = nextRefundedAmount(payment, integerValue(data.refunded_amount));
    if (refunded === null) return "processed";
    await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as AppDb;
      await tx
        .update(schema.storefrontPayments)
        .set({ refundedAmountMinor: refunded, updatedAt: clock.now() })
        .where(eq(schema.storefrontPayments.id, payment.id));
      const [checkout] = await tx
        .select({ schoolId: schema.storefrontCheckoutAttempts.schoolId })
        .from(schema.storefrontCheckoutAttempts)
        .where(eq(schema.storefrontCheckoutAttempts.id, payment.checkoutId))
        .limit(1);
      if (!checkout) return;
      await recordPaymentReversal(
        tx,
        {
          schoolId: checkout.schoolId,
          kind: "storefront_payment",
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
    const payment = await findRefundedPayment(db, data, scope);
    if (!payment) return "ignored";
    const nextPaymentStatus =
      eventType === "payment.refunded" ? "refunded" : "disputed";
    // Providers report one refund through several events (e.g. Stripe
    // `charge.refunded` and `charge.refund.updated`); handle it once.
    if (payment.status === nextPaymentStatus) return "processed";
    const checkoutItems = {
      resourceType: "product" as const,
      checkoutId: payment.checkoutId,
    };
    const openBefore = await openCheckoutItems(db, checkoutItems);
    const now = clock.now();
    await db.transaction(async (tx) => {
      const current = (
        await tx
          .select()
          .from(schema.storefrontCheckoutAttempts)
          .where(eq(schema.storefrontCheckoutAttempts.id, payment.checkoutId))
          .limit(1)
      )[0];
      if (!current) return;
      await recordPaymentReversal(
        tx as unknown as AppDb,
        {
          schoolId: current.schoolId,
          kind: "storefront_payment",
          change: nextPaymentStatus,
          paymentPublicId: payment.publicId,
          requestId,
        },
        clock,
      );
      // Stop future charges unless the subscription already ended.
      const liveSubscription = (
        await tx
          .select()
          .from(schema.storefrontSubscriptions)
          .where(eq(schema.storefrontSubscriptions.checkoutId, current.id))
          .limit(1)
      )[0];
      const cancelSubscription =
        !!liveSubscription &&
        liveSubscription.status !== "cancelled" &&
        liveSubscription.status !== "expired";
      if (liveSubscription && cancelSubscription) {
        // By its own id: another purchase may own the membership by now, and
        // the refunded subscription must stop charging all the same.
        if (!paymentProvider?.cancelSubscription) throw new Error("provider_unavailable");
        await paymentProvider.cancelSubscription(liveSubscription.providerSubscriptionId);
        await tx
          .update(schema.storefrontSubscriptions)
          .set({ status: "cancelled", cancelAt: now, updatedAt: now })
          .where(eq(schema.storefrontSubscriptions.id, liveSubscription.id));
      }
      await tx
        .update(schema.storefrontPayments)
        .set({
          status: nextPaymentStatus,
          ...(eventType === "payment.refunded"
            ? { refundedAmountMinor: payment.amountMinor }
            : {}),
          updatedAt: now,
        })
        .where(eq(schema.storefrontPayments.id, payment.id));
      await tx
        .update(schema.storefrontInvoices)
        .set({
          status: eventType === "payment.refunded" ? "refunded" : "void",
          updatedAt: now,
        })
        .where(eq(schema.storefrontInvoices.paymentId, payment.id));
      await tx
        .update(schema.storefrontCheckoutAttempts)
        .set({
          status: nextPaymentStatus,
          updatedAt: now,
        })
        .where(eq(schema.storefrontCheckoutAttempts.id, current.id));
      await revokeStorefrontAccess(
        tx as unknown as AppDb,
        current,
        clock,
        "expired",
        { cancelSubscription: false },
      );
      await revokeAddOn(
        tx as unknown as AppDb,
        { checkout: "storefront", attempt: current },
        "expired",
        clock,
      );
    });
    if (nextPaymentStatus === "refunded") {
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
    const subscriptionId = stringValue(data.subscription_id ?? data.id);
    if (!subscriptionId) return "ignored";
    let subscription = (
      await db
        .select({ subscription: schema.storefrontSubscriptions })
        .from(schema.storefrontSubscriptions)
        .innerJoin(schema.storefrontCheckoutAttempts, eq(schema.storefrontCheckoutAttempts.id, schema.storefrontSubscriptions.checkoutId))
        .where(
          and(
            eq(schema.storefrontSubscriptions.providerSubscriptionId, subscriptionId),
            storefrontAttemptInScope(scope),
          ),
        )
        .limit(1)
    )[0]?.subscription;
    // A trial checkout's subscription is recorded when its trial starts; one
    // that never started (a cancelled second trial) records none. A pending
    // trial checkout gets here only once it stopped waiting for its trial
    // start, and is then handled like a normal checkout.
    if (
      !subscription &&
      eventCheckout &&
      (eventCheckout.attempt.trialDays === null ||
        eventCheckout.attempt.status === "pending")
    ) {
      const now = clock.now();
      subscription = {
        id: uuidv7(clock),
        publicId: createPublicId("sub", clock),
        checkoutId: eventCheckout.attempt.id,
        providerSubscriptionId: subscriptionId,
        status: "active",
        currentPeriodEnd: null,
        cancelAt: null,
        cancelAtPeriodEnd: false,
        trialEndsAt: null,
        trialConvertedAt: null,
        trialReminderSentAt: null,
        createdAt: now,
        updatedAt: now,
      };
      await db.insert(schema.storefrontSubscriptions).values(subscription);
    }
    if (!subscription) return "ignored";
    const row = subscription;
    const now = clock.now();
    const terminal = row.status === "cancelled" || row.status === "expired";
    const currentPeriodEnd = dateValue(data.current_period_end) ?? row.currentPeriodEnd;
    const update: Partial<typeof schema.storefrontSubscriptions.$inferInsert> =
      eventType === "subscription.cancel_scheduled"
        ? {
            // Renewal stopped; access lasts until the paid period ends.
            status: terminal ? row.status : "active",
            cancelAtPeriodEnd: !terminal,
            cancelAt: dateValue(data.cancel_at) ?? currentPeriodEnd ?? row.cancelAt,
            currentPeriodEnd,
          }
        : eventType === "subscription.cancelled"
          ? { status: "cancelled", cancelAtPeriodEnd: false, currentPeriodEnd }
          : eventType === "subscription.expired"
            ? { status: "expired", cancelAtPeriodEnd: false, currentPeriodEnd }
            : eventType === "subscription.failed" || eventType === "subscription.past_due"
              ? { status: terminal ? row.status : "past_due", currentPeriodEnd }
              : terminal
                ? { currentPeriodEnd }
                : {
                    status: "active",
                    cancelAtPeriodEnd: false,
                    cancelAt: null,
                    currentPeriodEnd,
                  };
    const status = update.status ?? row.status;
    // An unconverted trial the provider ends (no card, a cancel, or every
    // retry of the first charge failed) is a trial that ended unpaid.
    const trialEnding =
      isUnconvertedTrial(row) &&
      (eventType === "subscription.cancelled" ||
        eventType === "subscription.expired" ||
        eventType === "subscription.failed");
    let trialEnded = false;
    await db.transaction(async (tx) => {
      await tx
        .update(schema.storefrontSubscriptions)
        .set({ ...update, updatedAt: now })
        .where(eq(schema.storefrontSubscriptions.id, row.id));
      const current = (
        await tx
          .select()
          .from(schema.storefrontCheckoutAttempts)
          .where(eq(schema.storefrontCheckoutAttempts.id, row.checkoutId))
          .limit(1)
      )[0];
      if (!current) return;
      if (current.membershipId) {
        // Link the membership when the subscription is learnt from a
        // subscription event rather than a payment.
        await tx
          .update(schema.learnerMemberships)
          .set({ subscriptionId, subscriptionMethod: current.provider, updatedAt: now })
          .where(
            and(
              eq(schema.learnerMemberships.id, current.membershipId),
              isNull(schema.learnerMemberships.subscriptionId),
            ),
          );
      }
      if (
        (status === "cancelled" || status === "expired" || status === "past_due") &&
        status !== row.status
      ) {
        const plan = (
          await tx
            .select()
            .from(schema.storefrontPlans)
            .where(eq(schema.storefrontPlans.id, current.planId))
            .limit(1)
        )[0];
        // A paid-off installment plan is lifetime access: the provider ending
        // its (deliberately cancelled) subscription changes nothing.
        if (plan && (await installmentPlanPaidOff(tx as unknown as AppDb, current.id, plan))) {
          return;
        }
        // The learner cancelled during the trial (Razorpay cancels at once):
        // access lasts until the trial ends, and the trial-end job ends it.
        if (
          trialEnding &&
          row.cancelAt !== null &&
          row.trialEndsAt!.getTime() > now.getTime()
        ) {
          return;
        }
        const revoked = await revokeStorefrontAccess(
          tx as unknown as AppDb,
          current,
          clock,
          status === "past_due" ? "payment_failed" : "expired",
          { cancelSubscription: false },
        );
        trialEnded = trialEnding && revoked;
      }
      if (row.status === "past_due" && status === "active" && current.membershipId) {
        // Settled without a payment of its own (the school wrote the invoice
        // off): the access the failed renewal took away comes back.
        const [locked] = await tx
          .select()
          .from(schema.learnerMemberships)
          .where(
            and(
              eq(schema.learnerMemberships.id, current.membershipId),
              eq(schema.learnerMemberships.status, "payment_failed"),
              eq(schema.learnerMemberships.sessionId, current.publicId),
            ),
          )
          .limit(1);
        if (locked) {
          await upsertLearnerMembership(
            tx as unknown as AppDb,
            {
              schoolId: locked.schoolId,
              schoolAccountId: locked.schoolAccountId,
              entityType: "product",
              entityId: locked.entityId,
              status: "active",
            },
            clock,
          );
        }
      }
    });
    if (trialEnded) {
      await notifyTrialEnded(
        db,
        { resourceType: "product", subscriptionId: row.id },
        clock,
      );
    }
    return "processed";
  }
  return "ignored";
}

/**
 * Find the recorded payment a refund or dispute refers to. Providers do not
 * always echo the id the payment was recorded under: a Stripe refund of a
 * subscription's first charge carries the payment intent and the invoice,
 * never the checkout session.
 */
async function findRefundedPayment(
  db: AppDb,
  data: Record<string, unknown>,
  scope: PaymentWebhookScope,
) {
  const paymentId = stringValue(data.payment_id);
  if (paymentId) {
    const byId = (
      await db
        .select({ payment: schema.storefrontPayments })
        .from(schema.storefrontPayments)
        .innerJoin(schema.storefrontCheckoutAttempts, eq(schema.storefrontCheckoutAttempts.id, schema.storefrontPayments.checkoutId))
        .where(
          and(
            eq(schema.storefrontPayments.providerPaymentId, paymentId),
            storefrontAttemptInScope(scope),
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
        .select({ payment: schema.storefrontPayments })
        .from(schema.storefrontInvoices)
        .innerJoin(
          schema.storefrontPayments,
          eq(schema.storefrontPayments.id, schema.storefrontInvoices.paymentId),
        )
        .innerJoin(schema.storefrontCheckoutAttempts, eq(schema.storefrontCheckoutAttempts.id, schema.storefrontPayments.checkoutId))
        .where(
          and(
            eq(schema.storefrontInvoices.providerInvoiceId, invoiceId),
            storefrontAttemptInScope(scope),
          ),
        )
        .limit(1)
    )[0];
    if (byInvoice) return byInvoice.payment;
  }
  return null;
}

/**
 * How long a refund or dispute whose payment isn't recorded yet is retried
 * (see receivePaymentWebhook).
 */
const UNMATCHED_REVERSAL_RETRY_MS = 24 * 60 * 60 * 1000;

function webhookEvent(
  rawBody: string,
): { type?: unknown; created?: unknown; created_at?: unknown } | null {
  try {
    const event = JSON.parse(rawBody);
    return event && typeof event === "object" ? event : null;
  } catch {
    return null;
  }
}

function worthRetrying(rawBody: string, clock: Clock): boolean {
  const event = webhookEvent(rawBody);
  // Stripe says `created`, Razorpay `created_at`.
  const created = integerValue(event?.created ?? event?.created_at);
  return (
    created !== null &&
    clock.now().getTime() - created * 1000 < UNMATCHED_REVERSAL_RETRY_MS
  );
}

const REVERSAL_EVENTS = new Set([
  "payment.refunded",
  "payment.partially_refunded",
  "payment.disputed",
]);

/**
 * Whether a failed renewal has been paid since. Events arrive in any order and
 * are retried for days, so a `past_due` can come after the payment that
 * settled it, and applying it would lock out a learner who paid. Throws when
 * the provider can't be reached, so the event is retried.
 */
async function pastDueIsOver(
  provider: PaymentProvider,
  event: NormalizedPaymentEvent,
): Promise<boolean> {
  if (event.eventType !== "subscription.past_due") return false;
  const subscriptionId = stringValue(event.data.subscription_id);
  if (!subscriptionId || !provider.isSubscriptionLive) return false;
  return provider.isSubscriptionLive(subscriptionId);
}

/** Whether an event names one of the school's own checkouts with this provider. */
async function namesCheckout(
  db: AppDb,
  rawBody: string,
  scope: PaymentWebhookScope,
): Promise<boolean> {
  const references = webhookReferences(webhookEvent(rawBody));
  const publicIds = [...references.checkoutIds, ...references.payerCheckoutIds];
  for (const attempts of [
    schema.storefrontCheckoutAttempts,
    schema.communityCheckoutAttempts,
  ]) {
    const rows = await db
      .select({ id: attempts.id })
      .from(attempts)
      .where(
        and(
          eq(attempts.schoolId, scope.schoolId),
          eq(attempts.provider, scope.provider),
          or(
            inArray(attempts.publicId, publicIds),
            // A Razorpay payment names its order, which the checkout started.
            inArray(attempts.providerCheckoutId, references.providerIds),
          ),
        ),
      )
      .limit(1);
    if (rows.length > 0) return true;
  }
  return false;
}

/**
 * How long a delivery may take to process. One still unfinished after that
 * was cut short (the process stopped, as in a deploy) and is processed again.
 */
const WEBHOOK_PROCESSING_MS = 5 * 60 * 1000;

/**
 * Records a verified event, once per school and provider account. A repeat of
 * one that was handled is a duplicate; one that failed (e.g. the payment
 * provider's API was briefly down) or was cut short is claimed again rather
 * than swallowed, or the learner pays and never gets access.
 */
async function claimWebhookEvent(
  db: AppDb,
  input: {
    schoolId: string;
    provider: "stripe" | "razorpay";
    event: NormalizedPaymentEvent;
    rawBody: string;
  },
  clock: Clock,
): Promise<
  | { outcome: "claimed"; id: string }
  | { outcome: "duplicate" }
  | { outcome: "in_progress" }
> {
  const events = schema.storefrontWebhookEvents;
  const receivedAt = clock.now();
  const rows = await db
    .select({ id: events.id, status: events.status, receivedAt: events.receivedAt })
    .from(events)
    .where(
      and(
        eq(events.providerEventId, input.event.eventId),
        eq(events.provider, input.provider),
        or(
          eq(events.schoolId, input.schoolId),
          // Recorded before events carried their school: the same body is the
          // same event. Anything else is processed, which repeats safely.
          and(isNull(events.schoolId), eq(events.payload, input.rawBody)),
        ),
      ),
    )
    .limit(2);
  if (rows.some((row) => row.status === "processed" || row.status === "ignored")) {
    return { outcome: "duplicate" };
  }
  const existing = rows[0];
  if (existing) {
    if (
      existing.status === "received" &&
      receivedAt.getTime() - existing.receivedAt.getTime() < WEBHOOK_PROCESSING_MS
    ) {
      return { outcome: "in_progress" };
    }
    const [claimed] = await db
      .update(events)
      .set({ status: "received", error: null, receivedAt, processedAt: null })
      .where(
        and(
          eq(events.id, existing.id),
          eq(events.status, existing.status),
          eq(events.receivedAt, existing.receivedAt),
        ),
      )
      .returning({ id: events.id });
    return claimed
      ? { outcome: "claimed", id: claimed.id }
      : { outcome: "in_progress" };
  }
  const [inserted] = await db
    .insert(events)
    .values({
      id: uuidv7(clock),
      schoolId: input.schoolId,
      provider: input.provider,
      providerEventId: input.event.eventId,
      eventType: input.event.eventType,
      payload: input.rawBody,
      status: "received",
      error: null,
      receivedAt,
      processedAt: null,
    })
    .onConflictDoNothing()
    .returning({ id: events.id });
  return inserted
    ? { outcome: "claimed", id: inserted.id }
    : { outcome: "in_progress" };
}

export async function receivePaymentWebhook(
  db: AppDb,
  providerName: "stripe" | "razorpay",
  rawBody: string,
  headers: Record<string, string | undefined>,
  clock: Clock,
  requestId: string,
  paymentProviderOverride?: PaymentProvider,
): Promise<
  | { ok: true; duplicate: boolean; status: "processed" | "ignored" }
  | { ok: false; error: PlatformError }
> {
  // An event that isn't about a CourseLit purchase (the school's provider
  // account may serve other apps too), or names a provider the school never
  // set up, is acknowledged and dropped: failing it would only make the
  // provider retry it for days and eventually switch the endpoint off.
  const candidates = await webhookSchoolCandidates(db, rawBody);
  if (candidates.length === 0) {
    // Stripe can open a dispute the moment a charge succeeds, before the
    // checkout's completion has recorded the payment it disputes. The
    // dispute carries no CourseLit metadata, so until then it can't be
    // matched to a school; acknowledging it would drop it for good and the
    // buyer would keep their access (#1209). A recent one is retried.
    if (
      providerName === "stripe" &&
      webhookEvent(rawBody)?.type === "charge.dispute.created" &&
      worthRetrying(rawBody, clock)
    ) {
      return error("conflict", { reason: "webhook_payment_not_recorded" });
    }
    return { ok: true, duplicate: false, status: "ignored" };
  }
  // The event belongs to the school whose secret signed it, whichever of the
  // schools its contents point to comes first.
  let accepted: {
    schoolId: string;
    provider: PaymentProvider;
    event: NormalizedPaymentEvent;
  } | null = null;
  const refusals: Array<{ school: string; error: string }> = [];
  for (const candidate of candidates) {
    const configured = await getConfiguredPaymentProvider(
      db,
      candidate,
      providerName,
      paymentProviderOverride,
    );
    if (!configured) continue;
    try {
      configured.verifyWebhook(rawBody, headers, clock.now());
      accepted = {
        schoolId: candidate,
        provider: configured,
        event: configured.parseWebhook(rawBody, headers),
      };
      break;
    } catch (caught) {
      refusals.push({
        school: candidate,
        error: caught instanceof Error ? caught.message : String(caught),
      });
    }
  }
  if (!accepted) {
    if (refusals.length === 0) return { ok: true, duplicate: false, status: "ignored" };
    console.warn("[CourseLit] Payment webhook rejected", {
      provider: providerName,
      refusals,
      requestId,
    });
    return error("unauthenticated");
  }
  const { schoolId, provider } = accepted;
  let event = accepted.event;
  const claim = await claimWebhookEvent(
    db,
    { schoolId, provider: providerName, event, rawBody },
    clock,
  );
  if (claim.outcome === "duplicate")
    return { ok: true, duplicate: true, status: "processed" };
  // Another delivery is being processed. Acknowledging this one would lose
  // the event if that one never finishes, so the provider is asked to retry.
  if (claim.outcome === "in_progress")
    return error("conflict", { reason: "webhook_in_progress" });
  const claimed = eq(schema.storefrontWebhookEvents.id, claim.id);
  try {
    if (provider.completeWebhookEvent) event = await provider.completeWebhookEvent(event);
    if (await pastDueIsOver(provider, event)) {
      await db
        .update(schema.storefrontWebhookEvents)
        .set({ status: "ignored", processedAt: clock.now() })
        .where(claimed);
      return { ok: true, duplicate: false, status: "ignored" };
    }
    const scope: PaymentWebhookScope = { schoolId, provider: providerName };
    const communityStatus = await processCommunityPaymentEvent(
      db,
      scope,
      event.eventType,
      event.data,
      clock,
      requestId,
      provider,
    );
    const status =
      communityStatus ??
      (await processPaymentEvent(
        db,
        scope,
        event.eventType,
        event.data,
        clock,
        requestId,
        provider,
      ));
    // Money went back for a purchase whose payment isn't recorded yet (its own
    // event failed and is being retried). Acknowledged, it would be lost, and
    // the payment would then give access to someone who has been refunded.
    if (
      status === "ignored" &&
      REVERSAL_EVENTS.has(event.eventType) &&
      worthRetrying(rawBody, clock) &&
      (await namesCheckout(db, rawBody, scope))
    ) {
      throw new Error("webhook_payment_not_recorded");
    }
    await db
      .update(schema.storefrontWebhookEvents)
      .set({ status, processedAt: clock.now() })
      .where(claimed);
    return { ok: true, duplicate: false, status };
  } catch (caught) {
    await db
      .update(schema.storefrontWebhookEvents)
      .set({
        status: "failed",
        error: caught instanceof Error ? caught.message : "webhook_processing_failed",
        processedAt: clock.now(),
      })
      .where(claimed);
    return error("validation_failed", { reason: "webhook_processing_failed" });
  }
}
