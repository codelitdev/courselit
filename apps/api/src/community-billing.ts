import {
  type Clock,
  createPlatformError,
  type PlatformError,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import { and, desc, eq, exists, gte, inArray, isNull, ne, or } from "drizzle-orm";
import { revokeAddOn } from "./checkout-add-on.js";
import * as schema from "./db/schema/index.js";
import {
  currentTrialWhere,
  isTrialing,
  subscriptionTrialFields,
} from "./learner-trials.js";
import { getPurchasePaymentProvider, type PaymentProvider } from "./payments.js";
import { notifyPlanChangeCancelFailed } from "./purchase-notifications.js";
import { reportError } from "./telemetry.js";
import type { AppDb } from "./types.js";

type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

export type ActiveCommunitySubscription =
  typeof schema.communitySubscriptions.$inferSelect;

/**
 * Live community billing: subscription and installment plans the payment
 * provider is still charging. Narrow it to one learner, one community, or
 * both; leaving one out returns every match in the school for the other.
 */
export async function activeCommunitySubscriptions(
  db: AppDb,
  input:
    | { schoolId: string; schoolAccountId: string; communityId?: string }
    | { schoolId: string; schoolAccountId?: string; communityId: string },
): Promise<ActiveCommunitySubscription[]> {
  const conditions = [
    // A past-due subscription still bills: the provider retries the charge.
    inArray(schema.communitySubscriptions.status, ["active", "past_due"]),
    eq(schema.communityCheckoutAttempts.schoolId, input.schoolId),
  ];
  if (input.schoolAccountId) {
    conditions.push(
      eq(schema.communityCheckoutAttempts.schoolAccountId, input.schoolAccountId),
    );
  }
  if (input.communityId) {
    conditions.push(
      eq(schema.communityCheckoutAttempts.communityId, input.communityId),
    );
  }
  const rows = await db
    .select({ subscription: schema.communitySubscriptions })
    .from(schema.communitySubscriptions)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communitySubscriptions.checkoutId),
    )
    .where(and(...conditions));
  return rows.map((row) => row.subscription);
}

type CancelSubscription = NonNullable<PaymentProvider["cancelSubscription"]>;

/**
 * How to cancel each subscription, by its id: at the provider that charges it,
 * which isn't the school's current one once the school has switched. Null when
 * one can't be cancelled, so nothing is cancelled halfway.
 */
async function subscriptionCancellers(
  db: AppDb,
  schoolId: string,
  subscriptions: ActiveCommunitySubscription[],
  paymentProviderOverride?: PaymentProvider,
): Promise<Map<string, CancelSubscription> | null> {
  const cancellers = new Map<string, CancelSubscription>();
  if (subscriptions.length === 0) return cancellers;
  const checkouts = await db
    .select({
      id: schema.communityCheckoutAttempts.id,
      provider: schema.communityCheckoutAttempts.provider,
    })
    .from(schema.communityCheckoutAttempts)
    .where(
      inArray(
        schema.communityCheckoutAttempts.id,
        subscriptions.map((subscription) => subscription.checkoutId),
      ),
    );
  const providerOf = new Map(checkouts.map((row) => [row.id, row.provider]));
  for (const subscription of subscriptions) {
    const provider = await getPurchasePaymentProvider(
      db,
      schoolId,
      providerOf.get(subscription.checkoutId) ?? null,
      paymentProviderOverride,
    );
    if (!provider?.cancelSubscription) return null;
    cancellers.set(subscription.id, provider.cancelSubscription.bind(provider));
  }
  return cancellers;
}

/**
 * Stops billing at the payment provider before access is removed. A failure
 * aborts the caller, so a member is never removed while still being charged.
 */
export async function cancelCommunitySubscriptionsAtProvider(
  db: AppDb,
  schoolId: string,
  subscriptions: ActiveCommunitySubscription[],
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<void>> {
  if (subscriptions.length === 0) return { ok: true, value: undefined };
  const providerUnavailable: Result<void> = {
    ok: false,
    error: createPlatformError("conflict", {
      safeDetails: { reason: "provider_unavailable" },
    }),
  };
  const cancelBy = await subscriptionCancellers(
    db,
    schoolId,
    subscriptions,
    paymentProviderOverride,
  );
  if (!cancelBy) return providerUnavailable;
  try {
    for (const subscription of subscriptions) {
      await cancelBy.get(subscription.id)!(subscription.providerSubscriptionId);
    }
  } catch {
    return providerUnavailable;
  }
  return { ok: true, value: undefined };
}

/**
 * Stops renewing the learner's community subscriptions at the provider but
 * keeps them running until the period already paid for ends (Stripe
 * `cancel_at_period_end`, Razorpay cancel at cycle end). The provider's
 * end-of-subscription webhook then ends the membership. Returns when access
 * ends, as far as the provider or the last renewal says; null if neither
 * knows. A failure aborts the caller, so nothing is recorded as cancelled
 * that the provider will still renew.
 *
 * A subscription in its free trial ends at the trial end, whatever the
 * provider reports: Razorpay cancels a trial at once, and CourseLit keeps the
 * access until then (the trial-end job ends it).
 */
export async function scheduleCommunitySubscriptionsCancellation(
  db: AppDb,
  schoolId: string,
  subscriptions: ActiveCommunitySubscription[],
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<{ accessEndsAt: Date | null }>> {
  const providerUnavailable = {
    ok: false as const,
    error: createPlatformError("conflict", {
      safeDetails: { reason: "provider_unavailable" },
    }),
  };
  const cancelBy = await subscriptionCancellers(
    db,
    schoolId,
    subscriptions,
    paymentProviderOverride,
  );
  if (!cancelBy) return providerUnavailable;
  let accessEndsAt: Date | null = null;
  for (const subscription of subscriptions) {
    const trialing = isTrialing(subscription, clock.now());
    // Recorded before asking the provider: Razorpay cancels a trial at once,
    // and its `subscription.cancelled` webhook can arrive before the call
    // returns. With `cancelAt` already set, it keeps the access.
    if (trialing) {
      await db
        .update(schema.communitySubscriptions)
        .set({ cancelAt: subscription.trialEndsAt, updatedAt: clock.now() })
        .where(eq(schema.communitySubscriptions.id, subscription.id));
    }
    let endsAt: Date | null = null;
    try {
      const result = await cancelBy.get(subscription.id)!(
        subscription.providerSubscriptionId,
        { atPeriodEnd: true },
      );
      endsAt = result?.endsAt ?? null;
    } catch {
      if (trialing) {
        // Nothing was cancelled: the trial renews as before.
        await db
          .update(schema.communitySubscriptions)
          .set({ cancelAt: subscription.cancelAt, updatedAt: clock.now() })
          .where(eq(schema.communitySubscriptions.id, subscription.id));
      }
      return providerUnavailable;
    }
    const cancelAt = trialing
      ? subscription.trialEndsAt
      : (endsAt ?? subscription.currentPeriodEnd);
    const now = clock.now();
    await db
      .update(schema.communitySubscriptions)
      .set({
        cancelAt,
        currentPeriodEnd: subscription.currentPeriodEnd ?? endsAt,
        updatedAt: now,
      })
      .where(eq(schema.communitySubscriptions.id, subscription.id));
    if (cancelAt && (!accessEndsAt || cancelAt > accessEndsAt)) accessEndsAt = cancelAt;
  }
  return { ok: true, value: { accessEndsAt } };
}

/**
 * The plan kind behind each community subscription, keyed by subscription id.
 * Only subscription plans end at the close of the paid period when the
 * learner leaves; installment plans stop at once.
 */
export async function communitySubscriptionPlanKinds(
  db: AppDb,
  subscriptions: ActiveCommunitySubscription[],
): Promise<Map<string, string>> {
  const kinds = new Map<string, string>();
  if (subscriptions.length === 0) return kinds;
  const rows = await db
    .select({
      checkoutId: schema.communityCheckoutAttempts.id,
      kind: schema.storefrontPlans.kind,
    })
    .from(schema.communityCheckoutAttempts)
    .innerJoin(
      schema.storefrontPlans,
      eq(schema.storefrontPlans.id, schema.communityCheckoutAttempts.planId),
    )
    .where(
      inArray(
        schema.communityCheckoutAttempts.id,
        subscriptions.map((subscription) => subscription.checkoutId),
      ),
    );
  const byCheckout = new Map(rows.map((row) => [row.checkoutId, row.kind]));
  for (const subscription of subscriptions) {
    const kind = byCheckout.get(subscription.checkoutId);
    if (kind) kinds.set(subscription.id, kind);
  }
  return kinds;
}

export type LearnerCommunityBilling = {
  kind: "subscription" | "installment";
  planName: string;
  /** When the current paid period ends, if the provider has said. */
  currentPeriodEnd: string | null;
  /**
   * Set once the learner has left a subscription community: renewal is
   * stopped and the membership ends at this time.
   */
  accessEndsAt: string | null;
  trialing: boolean;
  trialEndsAt: string | null;
  trialConvertedAt: string | null;
};

type TrialFields = ReturnType<typeof subscriptionTrialFields>;

/**
 * The free trial behind each community membership, keyed by membership id:
 * from the subscription of the checkout that gave the current access (else
 * the membership's latest subscription). `trialing` only while the membership
 * is active. Memberships without a subscription get no trial.
 */
export async function communityMembershipTrials(
  db: AppDb,
  memberships: ReadonlyArray<Pick<typeof schema.learnerMemberships.$inferSelect, "id" | "status" | "sessionId">>,
  now: Date,
): Promise<Map<string, TrialFields>> {
  const result = new Map<string, TrialFields>();
  if (memberships.length === 0) return result;
  const rows = await db
    .select({
      membershipId: schema.communityCheckoutAttempts.membershipId,
      attemptPublicId: schema.communityCheckoutAttempts.publicId,
      subscription: schema.communitySubscriptions,
    })
    .from(schema.communitySubscriptions)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communitySubscriptions.checkoutId),
    )
    .where(
      inArray(
        schema.communityCheckoutAttempts.membershipId,
        memberships.map((membership) => membership.id),
      ),
    )
    .orderBy(desc(schema.communitySubscriptions.createdAt));
  for (const membership of memberships) {
    const candidates = rows.filter((row) => row.membershipId === membership.id);
    const chosen =
      candidates.find((row) => row.attemptPublicId === membership.sessionId) ??
      candidates[0];
    result.set(
      membership.id,
      subscriptionTrialFields(chosen?.subscription, now, {
        accessActive: membership.status === "active",
      }),
    );
  }
  return result;
}

/**
 * SQL: the community membership is active on a free trial that still gives
 * access, held by the checkout that gave it (the "trialing" member filter).
 */
export function trialingCommunityMembershipWhere(db: AppDb, now: Date) {
  return and(
    eq(schema.learnerMemberships.status, "active"),
    exists(
      db
        .select({ id: schema.communitySubscriptions.id })
        .from(schema.communitySubscriptions)
        .innerJoin(
          schema.communityCheckoutAttempts,
          eq(
            schema.communityCheckoutAttempts.id,
            schema.communitySubscriptions.checkoutId,
          ),
        )
        .where(
          and(
            eq(schema.communityCheckoutAttempts.membershipId, schema.learnerMemberships.id),
            eq(schema.communityCheckoutAttempts.publicId, schema.learnerMemberships.sessionId),
            currentTrialWhere(schema.communitySubscriptions, now),
          ),
        ),
    ),
  );
}

/**
 * What each community still charges a learner, keyed by the community's
 * internal id. Communities without live billing are absent.
 */
export async function learnerCommunityBillingMap(
  db: AppDb,
  input: {
    schoolId: string;
    schoolAccountId: string;
    communityIds: string[];
    /** Decides whether a free trial is still running. */
    now: Date;
  },
): Promise<Map<string, LearnerCommunityBilling>> {
  const billing = new Map<string, LearnerCommunityBilling>();
  if (input.communityIds.length === 0) return billing;
  const rows = await db
    .select({
      communityId: schema.communityCheckoutAttempts.communityId,
      planKind: schema.storefrontPlans.kind,
      planName: schema.storefrontPlans.name,
      currentPeriodEnd: schema.communitySubscriptions.currentPeriodEnd,
      cancelAt: schema.communitySubscriptions.cancelAt,
      status: schema.communitySubscriptions.status,
      trialEndsAt: schema.communitySubscriptions.trialEndsAt,
      trialConvertedAt: schema.communitySubscriptions.trialConvertedAt,
    })
    .from(schema.communitySubscriptions)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communitySubscriptions.checkoutId),
    )
    .innerJoin(
      schema.storefrontPlans,
      eq(schema.storefrontPlans.id, schema.communityCheckoutAttempts.planId),
    )
    .where(
      and(
        eq(schema.communitySubscriptions.status, "active"),
        // Billing a plan change replaced isn't the member's plan any more,
        // even while it waits to be cancelled.
        isNull(schema.communitySubscriptions.supersededByCheckoutId),
        eq(schema.communityCheckoutAttempts.schoolId, input.schoolId),
        eq(schema.communityCheckoutAttempts.schoolAccountId, input.schoolAccountId),
        inArray(schema.communityCheckoutAttempts.communityId, input.communityIds),
      ),
    );
  for (const row of rows) {
    const kind = row.planKind === "installment" ? "installment" : "subscription";
    billing.set(row.communityId, {
      kind,
      planName: row.planName,
      currentPeriodEnd: row.currentPeriodEnd ? serializeDate(row.currentPeriodEnd) : null,
      accessEndsAt:
        kind === "subscription" && row.cancelAt ? serializeDate(row.cancelAt) : null,
      ...subscriptionTrialFields(row, input.now),
    });
  }
  return billing;
}

/** Records that the provider has stopped billing these subscriptions. */
export async function markCommunitySubscriptionsCancelled(
  db: AppDb,
  subscriptions: ActiveCommunitySubscription[],
  now: Date,
): Promise<void> {
  if (subscriptions.length === 0) return;
  await db
    .update(schema.communitySubscriptions)
    .set({ status: "cancelled", cancelAt: now, updatedAt: now })
    .where(
      inArray(
        schema.communitySubscriptions.id,
        subscriptions.map((subscription) => subscription.id),
      ),
    );
}

export type RefundableCommunityPayment = {
  payment: typeof schema.communityPayments.$inferSelect;
  checkout: typeof schema.communityCheckoutAttempts.$inferSelect;
};

/**
 * The payments of community memberships that succeeded, zero ones included (a
 * free join, or a code that takes everything off). Only payments of the
 * current request count: a learner who was a member before and asks to join
 * again reuses the same membership, and what they paid for the earlier one
 * has been used.
 */
async function succeededCommunityPayments(
  db: AppDb,
  input: { schoolId: string; membershipIds: string[] },
): Promise<RefundableCommunityPayment[]> {
  if (input.membershipIds.length === 0) return [];
  return db
    .select({
      payment: schema.communityPayments,
      checkout: schema.communityCheckoutAttempts,
    })
    .from(schema.communityPayments)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communityPayments.checkoutId),
    )
    .innerJoin(
      schema.learnerMemberships,
      eq(schema.learnerMemberships.id, schema.communityPayments.membershipId),
    )
    .where(
      and(
        eq(schema.communityCheckoutAttempts.schoolId, input.schoolId),
        inArray(schema.communityPayments.membershipId, input.membershipIds),
        or(
          isNull(schema.learnerMemberships.requestedAt),
          gte(
            schema.communityPayments.createdAt,
            schema.learnerMemberships.requestedAt,
          ),
        ),
        eq(schema.communityPayments.status, "succeeded"),
      ),
    );
}

/**
 * The money community memberships have paid that hasn't been given back:
 * provider payments of the current request with something left to refund.
 */
export async function refundableCommunityPayments(
  db: AppDb,
  input: { schoolId: string; membershipIds: string[] },
): Promise<RefundableCommunityPayment[]> {
  return (await succeededCommunityPayments(db, input)).filter(
    ({ payment, checkout }) =>
      checkout.provider !== "free" && payment.amountMinor > payment.refundedAmountMinor,
  );
}

/** The memberships, among these payments', with one for the plan they ask to join on. */
async function requestsPaidOnTheirPlan(
  db: AppDb,
  payments: RefundableCommunityPayment[],
): Promise<Set<string>> {
  const membershipIds = [...new Set(payments.map((row) => row.payment.membershipId!))];
  if (membershipIds.length === 0) return new Set();
  const requestedPlans = await db
    .select({
      membershipId: schema.learnerMemberships.id,
      planId: schema.storefrontPlans.id,
    })
    .from(schema.learnerMemberships)
    .innerJoin(
      schema.storefrontPlans,
      and(
        eq(schema.storefrontPlans.schoolId, schema.learnerMemberships.schoolId),
        eq(schema.storefrontPlans.publicId, schema.learnerMemberships.paymentPlanId),
      ),
    )
    .where(inArray(schema.learnerMemberships.id, membershipIds));
  const planOf = new Map(requestedPlans.map((row) => [row.membershipId, row.planId]));
  return new Set(
    payments
      .filter((row) => planOf.get(row.payment.membershipId!) === row.checkout.planId)
      .map((row) => row.payment.membershipId!),
  );
}

/**
 * Join requests, among `membershipIds`, that have paid for the plan they ask
 * to join on (a community that approves its members holds paid joins until
 * staff decide). A payment for another plan, or for an earlier membership,
 * doesn't count.
 */
export async function paidCommunityRequestIds(
  db: AppDb,
  schoolId: string,
  membershipIds: string[],
): Promise<Set<string>> {
  return requestsPaidOnTheirPlan(
    db,
    await refundableCommunityPayments(db, { schoolId, membershipIds }),
  );
}

/**
 * Join requests, among `membershipIds`, with nothing left to pay on the plan
 * they ask to join on: paid for, or the discount code took the whole payment
 * off. Staff can approve these. Unlike `paidCommunityRequestIds`, not all of
 * them have money to give back.
 */
export async function settledCommunityRequestIds(
  db: AppDb,
  schoolId: string,
  membershipIds: string[],
): Promise<Set<string>> {
  const payments = await succeededCommunityPayments(db, { schoolId, membershipIds });
  return requestsPaidOnTheirPlan(
    db,
    payments.filter(
      ({ payment }) =>
        payment.amountMinor === 0 || payment.amountMinor > payment.refundedAmountMinor,
    ),
  );
}

/**
 * Gives back what a paid join request paid when staff reject it, through the
 * school's own payment provider. Each payment is recorded as refunded as soon
 * as the provider accepts it, so a retry after a failure never refunds twice,
 * and the provider's later refund webhook finds it already handled. A failure
 * aborts the caller, so a request is never rejected while the money is kept.
 */
export async function refundCommunityPaymentsAtProvider(
  db: AppDb,
  input: { schoolId: string; actorId: string; requestId: string },
  payments: RefundableCommunityPayment[],
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<void>> {
  if (payments.length === 0) return { ok: true, value: undefined };
  const refundFailed: Result<void> = {
    ok: false,
    error: createPlatformError("conflict", {
      safeDetails: { reason: "refund_failed" },
    }),
  };
  for (const { payment, checkout } of payments) {
    const paymentProvider = await getPurchasePaymentProvider(
      db,
      input.schoolId,
      checkout.provider,
      paymentProviderOverride,
    );
    if (!paymentProvider?.refundPayment) return refundFailed;
    try {
      await paymentProvider.refundPayment({
        providerPaymentId: payment.providerPaymentId,
        amountMinor: payment.amountMinor - payment.refundedAmountMinor,
        currency: payment.currency,
        idempotencyKey: `courselit-refund-${payment.publicId}`,
      });
    } catch {
      return refundFailed;
    }
    const now = clock.now();
    await db.transaction(async (tx) => {
      await tx
        .update(schema.communityPayments)
        .set({
          status: "refunded",
          refundedAmountMinor: payment.amountMinor,
          updatedAt: now,
        })
        .where(eq(schema.communityPayments.id, payment.id));
      await tx
        .update(schema.communityInvoices)
        .set({ status: "refunded", updatedAt: now })
        .where(eq(schema.communityInvoices.paymentId, payment.id));
      await tx
        .update(schema.communityCheckoutAttempts)
        .set({ status: "refunded", updatedAt: now })
        .where(eq(schema.communityCheckoutAttempts.id, checkout.id));
      // The whole payment went back, so the add-on bought with it goes too.
      await revokeAddOn(
        tx as unknown as AppDb,
        { checkout: "community", attempt: checkout },
        "expired",
        clock,
      );
      await tx.insert(schema.auditEvents).values({
        id: uuidv7(clock),
        schoolId: input.schoolId,
        actorId: input.actorId,
        action: "community_payment.refunded",
        resourceType: "community_payment",
        resourceId: payment.publicId,
        requestId: input.requestId,
        createdAt: now,
      });
    });
  }
  return { ok: true, value: undefined };
}

/**
 * Subscriptions still billing (active or past due) behind one community
 * membership, whether the membership was linked by a payment or by the
 * checkout that started it.
 */
export async function liveCommunityMembershipSubscriptions(
  db: AppDb,
  input: { schoolId: string; membershipId: string },
): Promise<ActiveCommunitySubscription[]> {
  const rows = await db
    .select({ subscription: schema.communitySubscriptions })
    .from(schema.communitySubscriptions)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communitySubscriptions.checkoutId),
    )
    .where(
      and(
        eq(schema.communityCheckoutAttempts.schoolId, input.schoolId),
        or(
          eq(schema.communitySubscriptions.membershipId, input.membershipId),
          eq(schema.communityCheckoutAttempts.membershipId, input.membershipId),
        ),
        inArray(schema.communitySubscriptions.status, ["active", "past_due"]),
      ),
    );
  return rows.map((row) => row.subscription);
}

/**
 * The billing a member's move to another plan replaces: live subscriptions
 * and installment plans behind the membership from any other checkout, with
 * the gateway that charges each.
 */
export async function replacedCommunitySubscriptions(
  db: AppDb,
  input: { schoolId: string; membershipId: string; exceptCheckoutId?: string },
): Promise<Array<{ subscription: ActiveCommunitySubscription; provider: string }>> {
  const conditions = [
    eq(schema.communityCheckoutAttempts.schoolId, input.schoolId),
    or(
      eq(schema.communitySubscriptions.membershipId, input.membershipId),
      eq(schema.communityCheckoutAttempts.membershipId, input.membershipId),
    ),
    inArray(schema.communitySubscriptions.status, ["active", "past_due"]),
  ];
  if (input.exceptCheckoutId) {
    conditions.push(ne(schema.communitySubscriptions.checkoutId, input.exceptCheckoutId));
  }
  return db
    .select({
      subscription: schema.communitySubscriptions,
      provider: schema.communityCheckoutAttempts.provider,
    })
    .from(schema.communitySubscriptions)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communitySubscriptions.checkoutId),
    )
    .where(and(...conditions));
}

/**
 * Whether a member's live billing can be replaced by a new plan: the school's
 * gateway must be the one charging it and able to cancel it. Otherwise the
 * old subscription couldn't be stopped, and checkout refuses the move.
 */
export function canReplaceCommunitySubscriptions(
  replaced: Array<{ provider: string }>,
  paymentProvider: Pick<PaymentProvider, "name" | "cancelSubscription"> | null,
): boolean {
  if (replaced.length === 0) return true;
  if (!paymentProvider?.cancelSubscription) return false;
  return replaced.every((row) => row.provider === paymentProvider.name);
}

/**
 * Marks the billing a plan change replaces, in the same transaction that
 * moves the member to the new plan. From then on the old subscription's
 * events (renewals, cancellation, expiry) never change the membership.
 */
export async function supersedeCommunitySubscriptions(
  tx: AppDb,
  input: { schoolId: string; membershipId: string; checkoutId: string },
  clock: Clock,
): Promise<void> {
  const replaced = await replacedCommunitySubscriptions(tx, {
    schoolId: input.schoolId,
    membershipId: input.membershipId,
    exceptCheckoutId: input.checkoutId,
  });
  if (replaced.length === 0) return;
  await tx
    .update(schema.communitySubscriptions)
    .set({ supersededByCheckoutId: input.checkoutId, updatedAt: clock.now() })
    .where(
      inArray(
        schema.communitySubscriptions.id,
        replaced.map((row) => row.subscription.id),
      ),
    );
}

/**
 * Cancels, at once and without proration, the billing a paid plan change
 * replaced. Runs after the new plan's payment is recorded, and again on any
 * later event for that checkout, so a cancellation that failed is retried.
 * A gateway failure never undoes the move: it is recorded as an audit event
 * and the team is told once to cancel it themselves, so the member is never
 * charged twice without a trace.
 */
export async function cancelSupersededCommunitySubscriptions(
  db: AppDb,
  input: { schoolId: string; checkoutId: string; actorId: string; requestId: string },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<{ cancelled: number; failed: number }> {
  const rows = await db
    .select({
      subscription: schema.communitySubscriptions,
      provider: schema.communityCheckoutAttempts.provider,
    })
    .from(schema.communitySubscriptions)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communitySubscriptions.checkoutId),
    )
    .where(
      and(
        eq(schema.communityCheckoutAttempts.schoolId, input.schoolId),
        eq(schema.communitySubscriptions.supersededByCheckoutId, input.checkoutId),
        inArray(schema.communitySubscriptions.status, ["active", "past_due"]),
      ),
    );
  const result = { cancelled: 0, failed: 0 };
  if (rows.length === 0) return result;
  for (const { subscription, provider } of rows) {
    const paymentProvider = await getPurchasePaymentProvider(
      db,
      input.schoolId,
      provider,
      paymentProviderOverride,
    );
    let failure: unknown = null;
    if (!paymentProvider?.cancelSubscription) {
      failure = new Error("provider_unavailable");
    } else {
      try {
        await paymentProvider.cancelSubscription(subscription.providerSubscriptionId);
      } catch (thrown) {
        failure = thrown;
      }
    }
    const now = clock.now();
    if (!failure) {
      await db.transaction(async (tx) => {
        await tx
          .update(schema.communitySubscriptions)
          .set({ status: "cancelled", cancelAt: now, updatedAt: now })
          .where(eq(schema.communitySubscriptions.id, subscription.id));
        await tx.insert(schema.auditEvents).values({
          id: uuidv7(clock),
          schoolId: input.schoolId,
          actorId: input.actorId,
          action: "community_subscription.replaced",
          resourceType: "community_subscription",
          resourceId: subscription.publicId,
          requestId: input.requestId,
          createdAt: now,
        });
      });
      result.cancelled += 1;
      continue;
    }
    result.failed += 1;
    reportError(failure, "commerce.plan_change_cancel_failed", {
      provider,
      entity_type: "community",
    });
    const [reported] = await db
      .select({ id: schema.auditEvents.id })
      .from(schema.auditEvents)
      .where(
        and(
          eq(schema.auditEvents.schoolId, input.schoolId),
          eq(schema.auditEvents.action, "community_subscription.cancel_failed"),
          eq(schema.auditEvents.resourceId, subscription.publicId),
        ),
      )
      .limit(1);
    if (reported) continue;
    await db.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: input.schoolId,
      actorId: input.actorId,
      action: "community_subscription.cancel_failed",
      resourceType: "community_subscription",
      resourceId: subscription.publicId,
      requestId: input.requestId,
      createdAt: now,
    });
    const [details] = await db
      .select({
        communityName: schema.communities.name,
        planName: schema.storefrontPlans.name,
        memberName: schema.schoolAccounts.displayName,
        memberEmail: schema.schoolAccounts.email,
      })
      .from(schema.communityCheckoutAttempts)
      .innerJoin(
        schema.communities,
        eq(schema.communities.id, schema.communityCheckoutAttempts.communityId),
      )
      .innerJoin(
        schema.storefrontPlans,
        eq(schema.storefrontPlans.id, schema.communityCheckoutAttempts.planId),
      )
      .leftJoin(
        schema.schoolAccounts,
        eq(schema.schoolAccounts.id, schema.communityCheckoutAttempts.schoolAccountId),
      )
      .where(eq(schema.communityCheckoutAttempts.id, input.checkoutId))
      .limit(1);
    await notifyPlanChangeCancelFailed(
      db,
      {
        schoolId: input.schoolId,
        provider,
        communityName: details?.communityName ?? "the community",
        planName: details?.planName ?? "new",
        member: details?.memberName || details?.memberEmail || "A member",
        providerSubscriptionId: subscription.providerSubscriptionId,
      },
      clock,
    );
  }
  return result;
}

/**
 * Gives back everything a community membership has paid and stops its
 * billing: a paid join request the learner withdraws, or a payment that
 * arrives after staff already turned the request away. Refunds go first,
 * then the subscription is cancelled at once (not at period end). Both steps
 * are safe to retry: a refunded payment is never refunded again, and a
 * cancelled subscription is no longer live.
 */
export async function refundAndStopCommunityMembershipBilling(
  db: AppDb,
  input: { schoolId: string; membershipId: string; actorId: string; requestId: string },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<{ refunded: boolean }>> {
  const payments = await refundableCommunityPayments(db, {
    schoolId: input.schoolId,
    membershipIds: [input.membershipId],
  });
  const refunded = await refundCommunityPaymentsAtProvider(
    db,
    input,
    payments,
    clock,
    paymentProviderOverride,
  );
  if (!refunded.ok) return refunded;
  const subscriptions = await liveCommunityMembershipSubscriptions(db, input);
  const cancelled = await cancelCommunitySubscriptionsAtProvider(
    db,
    input.schoolId,
    subscriptions,
    paymentProviderOverride,
  );
  if (!cancelled.ok) return cancelled;
  await markCommunitySubscriptionsCancelled(db, subscriptions, clock.now());
  return { ok: true, value: { refunded: payments.length > 0 } };
}
