import {
  type Clock,
  createPlatformError,
  type PlatformError,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import type {
  ProductCustomerAccessRemoved,
  ProductSubscription,
} from "@courselit/api-contract";
import { and, desc, eq, inArray } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { isTrialing, subscriptionTrialFields } from "./learner-trials.js";
import {
  findLearnerMembership,
  type LearnerMembershipRow,
  revokeLearnerMembership,
} from "./learner-memberships.js";
import {
  getConfiguredPaymentProvider,
  type PaymentProvider,
  type PaymentProviderName,
  paymentProviderNames,
} from "./payments.js";
import type { CourseLitPermission } from "./permissions.js";
import { notifyProductSubscriptionCancelled } from "./purchase-ending-notifications.js";
import { endProductAccess } from "./standing-purchases.js";
import type { AppDb } from "./types.js";

type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

type SubscriptionRecord = {
  subscription: typeof schema.storefrontSubscriptions.$inferSelect;
  attempt: typeof schema.storefrontCheckoutAttempts.$inferSelect;
  plan: typeof schema.storefrontPlans.$inferSelect;
  installmentsPaid: number;
};

function conflict(reason: string): { ok: false; error: PlatformError } {
  return {
    ok: false,
    error: createPlatformError("conflict", { safeDetails: { reason } }),
  };
}

function failure(code: "not_found" | "forbidden"): { ok: false; error: PlatformError } {
  return { ok: false, error: createPlatformError(code) };
}

function toDto(record: SubscriptionRecord, now: Date): ProductSubscription | null {
  const { subscription, attempt, plan, installmentsPaid } = record;
  if (plan.kind !== "subscription" && plan.kind !== "installment") return null;
  const paidOff =
    plan.kind === "installment" &&
    !!plan.installmentCount &&
    installmentsPaid >= plan.installmentCount;
  const status: ProductSubscription["status"] =
    subscription.status === "active"
      ? subscription.cancelAtPeriodEnd
        ? "cancelling"
        : "active"
      : (subscription.status === "cancelled" || subscription.status === "expired") &&
          paidOff
        ? "completed"
        : subscription.status;
  const accessUntil =
    status === "cancelling"
      ? (subscription.cancelAt ?? subscription.currentPeriodEnd)
      : status === "cancelled" || status === "expired"
        ? subscription.cancelAt
        : null;
  return {
    id: subscription.publicId,
    planKind: plan.kind,
    status,
    provider: attempt.provider === "free" ? null : attempt.provider,
    currentPeriodEnd: subscription.currentPeriodEnd
      ? serializeDate(subscription.currentPeriodEnd)
      : null,
    accessUntil: accessUntil ? serializeDate(accessUntil) : null,
    installmentCount: plan.kind === "installment" ? plan.installmentCount : null,
    installmentsPaid: plan.kind === "installment" ? installmentsPaid : null,
    learnerCanCancel:
      plan.kind === "subscription" && (status === "active" || status === "past_due"),
    ...subscriptionTrialFields(subscription, now),
  };
}

/**
 * The recurring payment behind each of the given product memberships, keyed
 * by membership id. Memberships granted by a community plan or without a
 * recurring plan have none.
 */
async function subscriptionRecordsFor(
  db: AppDb,
  memberships: readonly LearnerMembershipRow[],
): Promise<Map<string, SubscriptionRecord>> {
  const direct = memberships.filter(
    (membership) => membership.entityType === "product" && !membership.isIncludedInPlan,
  );
  const result = new Map<string, SubscriptionRecord>();
  if (direct.length === 0) return result;
  const rows = await db
    .select({
      subscription: schema.storefrontSubscriptions,
      attempt: schema.storefrontCheckoutAttempts,
      plan: schema.storefrontPlans,
    })
    .from(schema.storefrontSubscriptions)
    .innerJoin(
      schema.storefrontCheckoutAttempts,
      eq(
        schema.storefrontCheckoutAttempts.id,
        schema.storefrontSubscriptions.checkoutId,
      ),
    )
    .innerJoin(
      schema.storefrontPlans,
      eq(schema.storefrontPlans.id, schema.storefrontCheckoutAttempts.planId),
    )
    .where(
      inArray(
        schema.storefrontCheckoutAttempts.membershipId,
        direct.map((membership) => membership.id),
      ),
    )
    .orderBy(desc(schema.storefrontSubscriptions.createdAt));
  if (rows.length === 0) return result;
  const paidInvoices = await db
    .select({ checkoutId: schema.storefrontInvoices.checkoutId })
    .from(schema.storefrontInvoices)
    .where(
      and(
        inArray(
          schema.storefrontInvoices.checkoutId,
          rows.map((row) => row.attempt.id),
        ),
        eq(schema.storefrontInvoices.status, "paid"),
      ),
    );
  const paidByCheckout = new Map<string, number>();
  for (const invoice of paidInvoices) {
    paidByCheckout.set(
      invoice.checkoutId,
      (paidByCheckout.get(invoice.checkoutId) ?? 0) + 1,
    );
  }
  for (const membership of direct) {
    const candidates = rows.filter((row) => row.attempt.membershipId === membership.id);
    // Only the subscription behind the current access counts: the one the
    // membership points at, or the one its latest checkout started. An older
    // subscription (say, refunded before the learner bought again one-time)
    // must not describe a purchase it has nothing to do with.
    const chosen =
      candidates.find(
        (row) =>
          membership.subscriptionId !== null &&
          row.subscription.providerSubscriptionId === membership.subscriptionId,
      ) ?? candidates.find((row) => row.attempt.publicId === membership.sessionId);
    if (!chosen) continue;
    result.set(membership.id, {
      ...chosen,
      installmentsPaid: paidByCheckout.get(chosen.attempt.id) ?? 0,
    });
  }
  return result;
}

/**
 * Subscription state for each membership, for learner and admin listings.
 * `now` decides whether a free trial is still running.
 */
export async function productSubscriptionsForMemberships(
  db: AppDb,
  memberships: readonly LearnerMembershipRow[],
  now: Date,
): Promise<Map<string, ProductSubscription>> {
  const records = await subscriptionRecordsFor(db, memberships);
  const result = new Map<string, ProductSubscription>();
  for (const [membershipId, record] of records) {
    const dto = toDto(record, now);
    if (dto) result.set(membershipId, dto);
  }
  return result;
}

async function subscriptionRecordFor(
  db: AppDb,
  membership: LearnerMembershipRow,
): Promise<SubscriptionRecord | null> {
  return (await subscriptionRecordsFor(db, [membership])).get(membership.id) ?? null;
}

async function providerFor(
  db: AppDb,
  record: SubscriptionRecord,
  override?: PaymentProvider,
): Promise<PaymentProvider | null> {
  const name = record.attempt.provider;
  if (!(paymentProviderNames as readonly string[]).includes(name)) return null;
  return getConfiguredPaymentProvider(
    db,
    record.attempt.schoolId,
    name as PaymentProviderName,
    override,
  );
}

/**
 * Ends a subscription whose renewal failed. The period it is trying to charge
 * for was never paid, so there is nothing to wait for: cancelled at its end,
 * the provider would keep retrying the charge until then.
 */
async function cancelPastDue(
  db: AppDb,
  record: SubscriptionRecord,
  membership: LearnerMembershipRow,
  audit: CancellationAudit,
  clock: Clock,
  override?: PaymentProvider,
): Promise<Result<ProductSubscription>> {
  const provider = await providerFor(db, record, override);
  if (!provider?.cancelSubscription) return conflict("provider_unavailable");
  try {
    await provider.cancelSubscription(record.subscription.providerSubscriptionId);
  } catch {
    return conflict("provider_unavailable");
  }
  const now = clock.now();
  const next = {
    status: "cancelled" as const,
    cancelAtPeriodEnd: false,
    cancelAt: now,
    updatedAt: now,
  };
  await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as AppDb;
    await tx
      .update(schema.storefrontSubscriptions)
      .set(next)
      .where(eq(schema.storefrontSubscriptions.id, record.subscription.id));
    await endProductAccess(tx, membership.id, record.attempt, "expired", clock, {
      cancelSubscription: false,
    });
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: record.attempt.schoolId,
      actorId: audit.actorId,
      action: audit.action,
      resourceType: "storefront_subscription",
      resourceId: record.subscription.publicId,
      requestId: audit.requestId,
      createdAt: now,
    });
  });
  await notifyProductSubscriptionCancelled(
    db,
    {
      checkoutId: record.attempt.id,
      subscriptionId: record.subscription.id,
      accessUntil: now,
      trialing: false,
      ended: true,
      cancelledBy: audit.cancelledBy,
    },
    clock,
  );
  const dto = toDto({ ...record, subscription: { ...record.subscription, ...next } }, now);
  return dto ? { ok: true, value: dto } : failure("not_found");
}

type CancellationAudit = {
  actorId: string;
  requestId: string;
  action: string;
  cancelledBy: "learner" | "staff";
};

async function scheduleCancellation(
  db: AppDb,
  record: SubscriptionRecord,
  audit: CancellationAudit,
  clock: Clock,
  override?: PaymentProvider,
): Promise<Result<ProductSubscription>> {
  const provider = await providerFor(db, record, override);
  if (!provider?.cancelSubscription) return conflict("provider_unavailable");
  // During a free trial nothing is charged; access lasts until the trial ends
  // whatever the provider reports (Razorpay cancels a trial at once), and the
  // trial-end job then ends it.
  const trialEnd = isTrialing(record.subscription, clock.now())
    ? record.subscription.trialEndsAt
    : null;
  // Recorded before asking the provider: Razorpay cancels a trial at once,
  // and its `subscription.cancelled` webhook can arrive before the call
  // returns. With `cancelAt` already set, it keeps the access.
  if (trialEnd) {
    await db
      .update(schema.storefrontSubscriptions)
      .set({ cancelAt: trialEnd, cancelAtPeriodEnd: true, updatedAt: clock.now() })
      .where(eq(schema.storefrontSubscriptions.id, record.subscription.id));
  }
  let endsAt: Date | null = null;
  try {
    const result = await provider.cancelSubscription(
      record.subscription.providerSubscriptionId,
      { atPeriodEnd: true },
    );
    endsAt = result?.endsAt ?? null;
  } catch {
    if (trialEnd) {
      // Nothing was cancelled: the trial renews as before.
      await db
        .update(schema.storefrontSubscriptions)
        .set({
          cancelAt: record.subscription.cancelAt,
          cancelAtPeriodEnd: record.subscription.cancelAtPeriodEnd,
          updatedAt: clock.now(),
        })
        .where(eq(schema.storefrontSubscriptions.id, record.subscription.id));
    }
    return conflict("provider_unavailable");
  }
  const now = clock.now();
  const accessUntil = trialEnd ?? endsAt ?? record.subscription.currentPeriodEnd;
  const next = {
    cancelAtPeriodEnd: true,
    cancelAt: accessUntil,
    currentPeriodEnd: record.subscription.currentPeriodEnd ?? trialEnd ?? endsAt,
    updatedAt: now,
  };
  await db.transaction(async (tx) => {
    await tx
      .update(schema.storefrontSubscriptions)
      .set(next)
      .where(eq(schema.storefrontSubscriptions.id, record.subscription.id));
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: record.attempt.schoolId,
      actorId: audit.actorId,
      action: audit.action,
      resourceType: "storefront_subscription",
      resourceId: record.subscription.publicId,
      requestId: audit.requestId,
      createdAt: now,
    });
  });
  await notifyProductSubscriptionCancelled(
    db,
    {
      checkoutId: record.attempt.id,
      subscriptionId: record.subscription.id,
      accessUntil,
      trialing: trialEnd !== null,
      cancelledBy: audit.cancelledBy,
    },
    clock,
  );
  const dto = toDto(
    { ...record, subscription: { ...record.subscription, ...next } },
    now,
  );
  return dto ? { ok: true, value: dto } : failure("not_found");
}

/**
 * Stop renewing the learner's own subscription for a product. Access lasts
 * until the paid period ends; the provider's end-of-subscription webhook then
 * revokes it. During a free trial access lasts until the trial ends and
 * nothing is charged. A subscription whose renewal failed ends at once: the
 * learner has no access then, but the provider keeps retrying the charge.
 * Installment plans cannot be stopped by the learner: they
 * would otherwise keep lifetime access without paying the remaining
 * installments.
 */
export async function cancelLearnerProductSubscription(
  db: AppDb,
  input: {
    schoolId: string;
    learnerId: string;
    learnerPublicId: string;
    productPublicId: string;
    requestId: string;
  },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<ProductSubscription>> {
  const membership = await findLearnerMembership(db, {
    schoolId: input.schoolId,
    learnerId: input.learnerId,
    entityType: "product",
    entityId: input.productPublicId,
  });
  if (membership?.status !== "active" && membership?.status !== "payment_failed") {
    return failure("not_found");
  }
  const record = await subscriptionRecordFor(db, membership);
  const dto = record ? toDto(record, clock.now()) : null;
  if (!record || !dto) return failure("not_found");
  if (dto.planKind === "installment")
    return conflict("installment_plan_not_cancellable");
  if (dto.status === "cancelling") return { ok: true, value: dto };
  if (dto.status !== "active" && dto.status !== "past_due") {
    return conflict("subscription_not_active");
  }
  const audit: CancellationAudit = {
    actorId: input.learnerPublicId,
    requestId: input.requestId,
    action: "storefront_subscription.cancel_requested",
    cancelledBy: "learner",
  };
  return dto.status === "past_due"
    ? cancelPastDue(db, record, membership, audit, clock, paymentProviderOverride)
    : scheduleCancellation(db, record, audit, clock, paymentProviderOverride);
}

type AdminContext = {
  requestId: string;
  principalId: string;
  tenantId?: string | null;
  permissions: ReadonlySet<CourseLitPermission>;
};

async function loadCustomerMembership(
  db: AppDb,
  ctx: AdminContext,
  input: { productPublicId: string; customerPublicId: string },
): Promise<
  | {
      ok: true;
      value: {
        membership: LearnerMembershipRow | null;
        account: typeof schema.schoolAccounts.$inferSelect;
      };
    }
  | { ok: false; error: PlatformError }
> {
  if (!ctx.tenantId || !ctx.permissions.has("products:write"))
    return failure("forbidden");
  const product = (
    await db
      .select({ id: schema.products.id })
      .from(schema.products)
      .where(
        and(
          eq(schema.products.schoolId, ctx.tenantId),
          eq(schema.products.publicId, input.productPublicId),
        ),
      )
      .limit(1)
  )[0];
  if (!product) return failure("not_found");
  const account = (
    await db
      .select()
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, ctx.tenantId),
          eq(schema.schoolAccounts.publicId, input.customerPublicId),
        ),
      )
      .limit(1)
  )[0];
  if (!account) return failure("not_found");
  const membership = await findLearnerMembership(db, {
    schoolId: ctx.tenantId,
    schoolAccountId: account.id,
    entityType: "product",
    entityId: input.productPublicId,
  });
  return { ok: true, value: { membership, account } };
}

/**
 * A creator stops a customer's subscription at the end of the paid period, or
 * at once when its renewal failed.
 */
export async function cancelProductCustomerSubscription(
  db: AppDb,
  ctx: AdminContext,
  input: { productPublicId: string; customerPublicId: string },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<ProductSubscription>> {
  const loaded = await loadCustomerMembership(db, ctx, input);
  if (!loaded.ok) return loaded;
  const { membership } = loaded.value;
  if (!membership) return failure("not_found");
  const record = await subscriptionRecordFor(db, membership);
  const dto = record ? toDto(record, clock.now()) : null;
  if (!record || !dto) return failure("not_found");
  if (dto.status === "cancelling") return { ok: true, value: dto };
  if (dto.status !== "active" && dto.status !== "past_due") {
    return conflict("subscription_not_active");
  }
  const audit: CancellationAudit = {
    actorId: ctx.principalId,
    requestId: ctx.requestId,
    action: "storefront_subscription.cancel_requested",
    cancelledBy: "staff",
  };
  return dto.status === "past_due"
    ? cancelPastDue(db, record, membership, audit, clock, paymentProviderOverride)
    : scheduleCancellation(db, record, audit, clock, paymentProviderOverride);
}

/** Whether a community plan gives the learner this product now. */
async function hasPlanIncludedAccess(
  db: AppDb,
  input: { schoolId: string; schoolAccountId: string; productPublicId: string },
): Promise<boolean> {
  const rows = await db
    .select({ id: schema.learnerMemberships.id })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, input.schoolId),
        eq(schema.learnerMemberships.schoolAccountId, input.schoolAccountId),
        eq(schema.learnerMemberships.entityType, "product"),
        eq(schema.learnerMemberships.entityId, input.productPublicId),
        eq(schema.learnerMemberships.isIncludedInPlan, true),
        eq(schema.learnerMemberships.status, "active"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * A creator removes a customer's access to a product now. Any running
 * subscription is cancelled immediately at the provider first, so the
 * customer is not charged again; one-time, free and granted access is simply
 * revoked. Access a community plan gives is refused with the reason: it
 * follows the community membership, not this product.
 */
export async function removeProductCustomerAccess(
  db: AppDb,
  ctx: AdminContext,
  input: { productPublicId: string; customerPublicId: string },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<ProductCustomerAccessRemoved>> {
  const loaded = await loadCustomerMembership(db, ctx, input);
  if (!loaded.ok) return loaded;
  const { membership, account } = loaded.value;
  if (
    !membership ||
    membership.status === "expired" ||
    membership.status === "rejected"
  ) {
    const fromPlan = await hasPlanIncludedAccess(db, {
      schoolId: account.schoolId,
      schoolAccountId: account.id,
      productPublicId: input.productPublicId,
    });
    if (fromPlan) return conflict("access_from_community_plan");
    return membership ? conflict("access_already_removed") : failure("not_found");
  }
  const record = await subscriptionRecordFor(db, membership);
  const running =
    !!record &&
    record.subscription.status !== "cancelled" &&
    record.subscription.status !== "expired";
  if (record && running) {
    const provider = await providerFor(db, record, paymentProviderOverride);
    if (!provider?.cancelSubscription) return conflict("provider_unavailable");
    try {
      await provider.cancelSubscription(record.subscription.providerSubscriptionId);
    } catch {
      return conflict("provider_unavailable");
    }
  }
  const now = clock.now();
  const subscriptionUpdate = {
    status: "cancelled" as const,
    cancelAtPeriodEnd: false,
    cancelAt: now,
    updatedAt: now,
  };
  await db.transaction(async (tx) => {
    if (record && running) {
      await tx
        .update(schema.storefrontSubscriptions)
        .set(subscriptionUpdate)
        .where(eq(schema.storefrontSubscriptions.id, record.subscription.id));
    }
    await revokeLearnerMembership(
      tx as unknown as AppDb,
      membership.id,
      "expired",
      clock,
      {
        cancelSubscription: false,
      },
    );
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: membership.schoolId,
      actorId: ctx.principalId,
      action: "product_customer.access_removed",
      resourceType: "learner_membership",
      resourceId: membership.publicId,
      requestId: ctx.requestId,
      createdAt: now,
    });
  });
  return {
    ok: true,
    value: {
      customerId: account.publicId,
      membershipStatus: "expired",
      subscription: record
        ? toDto(
            running
              ? {
                  ...record,
                  subscription: { ...record.subscription, ...subscriptionUpdate },
                }
              : record,
            now,
          )
        : null,
    },
  };
}
