import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import type {
  Coupon,
  CourseLitPermission,
  CreateCouponBody,
  UpdateCouponBody,
} from "@courselit/api-contract";
import { currencyExponent, priceDecimals } from "@courselit/api-contract/money";
import { MAX_AMOUNT_MINOR } from "@courselit/api-contract/payment-maximums";
import { minimumChargeMinor } from "@courselit/api-contract/payment-minimums";
import { and, count, desc, eq, inArray, isNotNull, sql, sum } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { PaymentProviderName } from "./payments.js";
import { amountMinorForPlan } from "./storefront.js";
import type { AppDb } from "./types.js";

export type CouponRow = typeof schema.coupons.$inferSelect;
type PlanRow = typeof schema.storefrontPlans.$inferSelect;

export type CouponContext = {
  tenantId: string | null;
  principalId: string;
  requestId: string;
  permissions: ReadonlySet<CourseLitPermission>;
};

export type CouponRefusalReason =
  | "coupon_not_found"
  | "coupon_disabled"
  | "coupon_not_started"
  | "coupon_expired"
  | "coupon_used_up"
  | "coupon_customer_limit_reached"
  | "coupon_not_applicable"
  | "coupon_gateway_unsupported"
  /** The learner's free trial is available; no code combines with it yet. */
  | "coupon_trial_unsupported"
  /** What is left to pay is less than the payment provider can charge. */
  | "coupon_below_minimum";

function failure(
  code: Parameters<typeof createPlatformError>[0],
  reason?: string,
): { ok: false; error: PlatformError } {
  return {
    ok: false,
    error: createPlatformError(code, reason ? { safeDetails: { reason } } : undefined),
  };
}

export function couponRefused(reason: CouponRefusalReason): {
  ok: false;
  error: PlatformError;
} {
  return failure(reason === "coupon_not_found" ? "not_found" : "conflict", reason);
}

/** Codes are matched ignoring case, so they are stored upper case. */
export function normalizeCouponCode(code: string): string {
  return code.trim().toUpperCase();
}

// ---------------------------------------------------------------------------
// Pricing
// ---------------------------------------------------------------------------

/**
 * What a code takes off one payment of `amountMinor`. Never more than the
 * payment, and in steps the payment providers can charge: whole units of the
 * currency's price decimals (three-decimal currencies charge in 0.010 steps).
 */
export function discountForAmount(
  coupon: Pick<CouponRow, "discountType" | "percentOff" | "amountOffMinor">,
  amountMinor: number,
  currency: string,
): number {
  if (amountMinor <= 0) return 0;
  const step = 10 ** (currencyExponent(currency) - priceDecimals(currency));
  const raw =
    coupon.discountType === "percent"
      ? (amountMinor * (coupon.percentOff ?? 0)) / 100
      : (coupon.amountOffMinor ?? 0);
  const stepped = Math.round(raw / step) * step;
  return Math.max(0, Math.min(amountMinor, stepped));
}

/**
 * How many payments of a plan a code discounts: null means every one. A
 * one-time plan has one payment; an installment code that covers every
 * installment discounts them all.
 */
export function discountedPaymentsFor(
  coupon: Pick<CouponRow, "duration" | "durationPayments">,
  plan: Pick<PlanRow, "kind" | "installmentCount">,
): number | null {
  if (plan.kind === "one_time" || plan.kind === "free") return null;
  if (coupon.duration === "forever") return null;
  const payments = coupon.duration === "once" ? 1 : (coupon.durationPayments ?? 1);
  if (
    plan.kind === "installment" &&
    plan.installmentCount &&
    payments >= plan.installmentCount
  ) {
    return null;
  }
  return payments;
}

export type CheckoutPricing = {
  /** The plan's price for one payment, before the code. */
  subtotalAmountMinor: number;
  /** The first payment, after the code. */
  amountMinor: number;
  /** Taken off each discounted payment. */
  discountAmountMinor: number;
  /** Payments discounted; null when every one is. */
  discountedPayments: number | null;
  /** What later payments cost once the discount ends, when it does. */
  laterAmountMinor: number | null;
  coupon: CouponRow | null;
  /** Nothing is ever charged: grant access without a payment gateway. */
  free: boolean;
};

export function priceCheckout(
  plan: PlanRow,
  currency: string,
  coupon: CouponRow | null,
): CheckoutPricing {
  const subtotal = amountMinorForPlan(plan, currency);
  if (!coupon || plan.kind === "free") {
    return {
      subtotalAmountMinor: subtotal,
      amountMinor: subtotal,
      discountAmountMinor: 0,
      discountedPayments: null,
      laterAmountMinor: null,
      coupon: null,
      free: plan.kind === "free",
    };
  }
  const discount = discountForAmount(coupon, subtotal, currency);
  const discountedPayments = discountedPaymentsFor(coupon, plan);
  const amount = subtotal - discount;
  return {
    subtotalAmountMinor: subtotal,
    amountMinor: amount,
    discountAmountMinor: discount,
    discountedPayments,
    laterAmountMinor: discountedPayments === null || discount === 0 ? null : subtotal,
    coupon,
    free: amount === 0 && discountedPayments === null,
  };
}

/** A checkout's price with its add-on, and the plan's own price within it. */
export type CheckoutItemsPricing = CheckoutPricing & {
  /** The plan being bought, with the code applied to it. */
  main: CheckoutPricing;
  /** The ticked add-on's offer price; 0 without one. */
  addOnAmountMinor: number;
};

/**
 * Add a ticked add-on to the plan's price. A discount code applies to the
 * plan only; the add-on is charged at its offer price. Add-ons go with
 * one-time plans only, so there is one payment and no later price.
 */
export function withAddOn(
  main: CheckoutPricing,
  addOnAmountMinor: number | null,
): CheckoutItemsPricing {
  const addOn = addOnAmountMinor ?? 0;
  if (addOn === 0) return { ...main, main, addOnAmountMinor: 0 };
  return {
    ...main,
    subtotalAmountMinor: main.subtotalAmountMinor + addOn,
    amountMinor: main.amountMinor + addOn,
    // Free means nothing is charged at all, so the total decides it.
    free: false,
    main,
    addOnAmountMinor: addOn,
  };
}

/**
 * Whether a code leaves a first payment the provider can't take: more than
 * nothing, but under its minimum (#1377). `pricing` includes a ticked add-on,
 * which is paid together with the plan. Payments after the first cost the
 * same or more, so only the first is checked.
 */
export function couponBelowMinimum(
  pricing: CheckoutPricing,
  provider: PaymentProviderName | null,
  currency: string,
): boolean {
  if (!provider || pricing.discountAmountMinor === 0 || pricing.amountMinor === 0) {
    return false;
  }
  const minimum = minimumChargeMinor(provider, currency);
  return minimum !== null && pricing.amountMinor < minimum;
}

/** The payment amounts a webhook may report for a discounted checkout. */
export function acceptedPaymentAmounts(attempt: {
  amountMinor: number;
  couponId: string | null;
  couponCode: string | null;
  subtotalAmountMinor: number | null;
  discountedPayments: number | null;
}): number[] {
  const amounts = [attempt.amountMinor];
  // Once the discounted payments are used up, renewals cost the full price.
  if (
    (attempt.couponId || attempt.couponCode) &&
    attempt.discountedPayments !== null &&
    attempt.subtotalAmountMinor !== null
  ) {
    amounts.push(attempt.subtotalAmountMinor);
  }
  return amounts;
}

/** What a recorded payment was discounted by, from the amount it was charged. */
export function paymentDiscount(
  attempt: {
    couponCode: string | null;
    subtotalAmountMinor: number | null;
  },
  amountMinor: number,
): { couponCode: string | null; discountAmountMinor: number } {
  if (!attempt.couponCode || attempt.subtotalAmountMinor === null) {
    return { couponCode: null, discountAmountMinor: 0 };
  }
  const discount = Math.max(0, attempt.subtotalAmountMinor - amountMinor);
  return discount > 0
    ? { couponCode: attempt.couponCode, discountAmountMinor: discount }
    : { couponCode: null, discountAmountMinor: 0 };
}

/** The checkout columns a code sets; empty fields without one. */
export function checkoutDiscountValues(pricing: CheckoutPricing) {
  return pricing.coupon && pricing.discountAmountMinor > 0
    ? {
        couponId: pricing.coupon.id,
        couponCode: pricing.coupon.code,
        subtotalAmountMinor: pricing.subtotalAmountMinor,
        discountAmountMinor: pricing.discountAmountMinor,
        discountedPayments: pricing.discountedPayments,
      }
    : {
        couponId: null,
        couponCode: null,
        subtotalAmountMinor: null,
        discountAmountMinor: 0,
        discountedPayments: null,
      };
}

// ---------------------------------------------------------------------------
// Checking a code at checkout
// ---------------------------------------------------------------------------

function couponTargetsPlan(
  coupon: CouponRow,
  plan: Pick<PlanRow, "publicId" | "entityType" | "entityId">,
): boolean {
  if (coupon.appliesTo === "all") return true;
  if (coupon.planIds.includes(plan.publicId)) return true;
  return plan.entityType === "product"
    ? coupon.productIds.includes(plan.entityId)
    : coupon.communityIds.includes(plan.entityId);
}

async function redemptionCount(
  db: AppDb,
  couponId: string,
  schoolAccountId?: string,
): Promise<number> {
  const rows = await db
    .select({ count: count() })
    .from(schema.couponRedemptions)
    .where(
      and(
        eq(schema.couponRedemptions.couponId, couponId),
        schoolAccountId
          ? eq(schema.couponRedemptions.schoolAccountId, schoolAccountId)
          : undefined,
      ),
    );
  return Number(rows[0]?.count ?? 0);
}

/**
 * Whether a code can be used now, as the state shown to staff. Limits count
 * only purchases that were paid for.
 */
function couponState(
  coupon: CouponRow,
  redemptions: number,
  now: Date,
): Coupon["state"] {
  if (coupon.status === "disabled") return "disabled";
  if (coupon.endsAt && coupon.endsAt.getTime() <= now.getTime()) return "expired";
  if (coupon.maxRedemptions !== null && redemptions >= coupon.maxRedemptions)
    return "used_up";
  if (coupon.startsAt && coupon.startsAt.getTime() > now.getTime()) return "scheduled";
  return "active";
}

/**
 * Find a code and check that it can discount this plan for this learner.
 * The learner is optional: before sign-in, the per-learner limit is checked
 * later, when they pay.
 */
export async function resolveCheckoutCoupon(
  db: AppDb,
  input: {
    schoolId: string;
    code: string;
    plan: PlanRow;
    currency: string;
    schoolAccountId?: string | null;
    /** The gateway that will take the payment, once known. */
    provider?: PaymentProviderName | "free" | null;
  },
  clock: Clock,
): Promise<
  { ok: true; coupon: CouponRow } | { ok: false; reason: CouponRefusalReason }
> {
  const code = normalizeCouponCode(input.code);
  if (!code) return { ok: false, reason: "coupon_not_found" };
  const coupon = (
    await db
      .select()
      .from(schema.coupons)
      .where(
        and(eq(schema.coupons.schoolId, input.schoolId), eq(schema.coupons.code, code)),
      )
      .limit(1)
  )[0];
  if (!coupon) return { ok: false, reason: "coupon_not_found" };
  return checkCoupon(db, coupon, input, clock);
}

/** Check again a code already found, e.g. the one saved on a checkout session. */
export async function checkCoupon(
  db: AppDb,
  coupon: CouponRow,
  input: {
    plan: PlanRow;
    currency: string;
    schoolAccountId?: string | null;
    provider?: PaymentProviderName | "free" | null;
  },
  clock: Clock,
): Promise<
  { ok: true; coupon: CouponRow } | { ok: false; reason: CouponRefusalReason }
> {
  const now = clock.now();
  if (coupon.status === "disabled") return { ok: false, reason: "coupon_disabled" };
  if (coupon.startsAt && coupon.startsAt.getTime() > now.getTime()) {
    return { ok: false, reason: "coupon_not_started" };
  }
  if (coupon.endsAt && coupon.endsAt.getTime() <= now.getTime()) {
    return { ok: false, reason: "coupon_expired" };
  }
  if (
    input.plan.kind === "free" ||
    !couponTargetsPlan(coupon, input.plan) ||
    (coupon.discountType === "fixed" &&
      coupon.currency?.toUpperCase() !== input.currency.toUpperCase())
  ) {
    return { ok: false, reason: "coupon_not_applicable" };
  }
  // Uses count once paid, so an abandoned checkout never holds one. The
  // flip side: learners paying with the last use at the same moment all
  // get the discount, since their gateway payments can't be turned away.
  if (
    coupon.maxRedemptions !== null &&
    (await redemptionCount(db, coupon.id)) >= coupon.maxRedemptions
  ) {
    return { ok: false, reason: "coupon_used_up" };
  }
  if (
    input.schoolAccountId &&
    coupon.maxRedemptionsPerCustomer !== null &&
    (await redemptionCount(db, coupon.id, input.schoolAccountId)) >=
      coupon.maxRedemptionsPerCustomer
  ) {
    return { ok: false, reason: "coupon_customer_limit_reached" };
  }
  // Razorpay subscriptions charge one fixed plan amount, so a discount on
  // only some payments can't be expressed there.
  if (input.provider === "razorpay") {
    const pricing = priceCheckout(input.plan, input.currency, coupon);
    if (
      !pricing.free &&
      pricing.discountedPayments !== null &&
      pricing.discountAmountMinor > 0
    ) {
      return { ok: false, reason: "coupon_gateway_unsupported" };
    }
  }
  return { ok: true, coupon };
}

/**
 * A fully discounted purchase whose code ran out before it was granted.
 * Thrown to roll the grant back.
 */
export class CouponLimitReachedError extends Error {
  constructor(readonly reason: CouponRefusalReason) {
    super(reason);
  }
}

/**
 * Check a code's limits again inside the transaction that grants a fully
 * discounted purchase, holding the code so two grants can't both take its
 * last use. Nothing was charged, so unlike a gateway payment the purchase can
 * still be refused.
 */
export async function assertCouponUsesLeft(
  tx: AppDb,
  input: { couponId: string | null; schoolAccountId: string | null },
): Promise<void> {
  if (!input.couponId) return;
  const [coupon] = await tx
    .select()
    .from(schema.coupons)
    .where(eq(schema.coupons.id, input.couponId))
    .limit(1)
    .for("update");
  if (!coupon) return;
  if (
    coupon.maxRedemptions !== null &&
    (await redemptionCount(tx, coupon.id)) >= coupon.maxRedemptions
  ) {
    throw new CouponLimitReachedError("coupon_used_up");
  }
  if (
    input.schoolAccountId &&
    coupon.maxRedemptionsPerCustomer !== null &&
    (await redemptionCount(tx, coupon.id, input.schoolAccountId)) >=
      coupon.maxRedemptionsPerCustomer
  ) {
    throw new CouponLimitReachedError("coupon_customer_limit_reached");
  }
}

/**
 * Count a purchase against its code. Called once its first payment succeeds
 * (or a fully discounted purchase is granted); a repeat for the same
 * checkout counts nothing.
 */
export async function recordCouponRedemption(
  db: AppDb,
  input: {
    schoolId: string;
    couponId: string | null;
    schoolAccountId: string | null;
    entityType: "product" | "community";
    checkoutPublicId: string;
    currency: string;
    amountMinor: number;
    discountAmountMinor: number;
  },
  clock: Clock,
): Promise<void> {
  if (!input.couponId) return;
  await db
    .insert(schema.couponRedemptions)
    .values({
      id: uuidv7(clock),
      schoolId: input.schoolId,
      couponId: input.couponId,
      schoolAccountId: input.schoolAccountId,
      entityType: input.entityType,
      checkoutPublicId: input.checkoutPublicId,
      currency: input.currency,
      amountMinor: input.amountMinor,
      discountAmountMinor: input.discountAmountMinor,
      createdAt: clock.now(),
    })
    .onConflictDoNothing({ target: schema.couponRedemptions.checkoutPublicId });
}

// ---------------------------------------------------------------------------
// Staff management
// ---------------------------------------------------------------------------

type CouponStats = {
  redemptions: number;
  revenueMinor: number;
  discountGivenMinor: number;
};

async function couponStats(
  db: AppDb,
  schoolId: string,
  couponIds: string[],
): Promise<Map<string, CouponStats>> {
  const stats = new Map<string, CouponStats>(
    couponIds.map((id) => [
      id,
      { redemptions: 0, revenueMinor: 0, discountGivenMinor: 0 },
    ]),
  );
  if (couponIds.length === 0) return stats;
  const redemptions = await db
    .select({ couponId: schema.couponRedemptions.couponId, count: count() })
    .from(schema.couponRedemptions)
    .where(
      and(
        eq(schema.couponRedemptions.schoolId, schoolId),
        inArray(schema.couponRedemptions.couponId, couponIds),
      ),
    )
    .groupBy(schema.couponRedemptions.couponId);
  for (const row of redemptions) {
    const entry = stats.get(row.couponId);
    if (entry) entry.redemptions = Number(row.count);
  }
  // Revenue as the revenue report counts it: succeeded payments, less any
  // partial refunds.
  const productPayments = await db
    .select({
      couponId: schema.storefrontCheckoutAttempts.couponId,
      revenue: sum(
        sql`${schema.storefrontPayments.amountMinor} - ${schema.storefrontPayments.refundedAmountMinor}`,
      ),
      discount: sum(schema.storefrontPayments.discountAmountMinor),
    })
    .from(schema.storefrontPayments)
    .innerJoin(
      schema.storefrontCheckoutAttempts,
      eq(schema.storefrontCheckoutAttempts.id, schema.storefrontPayments.checkoutId),
    )
    .where(
      and(
        eq(schema.storefrontCheckoutAttempts.schoolId, schoolId),
        isNotNull(schema.storefrontCheckoutAttempts.couponId),
        inArray(schema.storefrontCheckoutAttempts.couponId, couponIds),
        eq(schema.storefrontPayments.status, "succeeded"),
      ),
    )
    .groupBy(schema.storefrontCheckoutAttempts.couponId);
  const communityPayments = await db
    .select({
      couponId: schema.communityCheckoutAttempts.couponId,
      revenue: sum(
        sql`${schema.communityPayments.amountMinor} - ${schema.communityPayments.refundedAmountMinor}`,
      ),
      discount: sum(schema.communityPayments.discountAmountMinor),
    })
    .from(schema.communityPayments)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communityPayments.checkoutId),
    )
    .where(
      and(
        eq(schema.communityCheckoutAttempts.schoolId, schoolId),
        isNotNull(schema.communityCheckoutAttempts.couponId),
        inArray(schema.communityCheckoutAttempts.couponId, couponIds),
        eq(schema.communityPayments.status, "succeeded"),
      ),
    )
    .groupBy(schema.communityCheckoutAttempts.couponId);
  for (const row of [...productPayments, ...communityPayments]) {
    const entry = row.couponId ? stats.get(row.couponId) : undefined;
    if (!entry) continue;
    entry.revenueMinor += Number(row.revenue ?? 0);
    entry.discountGivenMinor += Number(row.discount ?? 0);
  }
  return stats;
}

function couponToDto(coupon: CouponRow, stats: CouponStats, now: Date): Coupon {
  return {
    id: coupon.publicId,
    code: coupon.code,
    discountType: coupon.discountType,
    percentOff: coupon.percentOff,
    amountOffMinor: coupon.amountOffMinor,
    currency: coupon.currency,
    appliesTo: coupon.appliesTo,
    productIds: coupon.productIds,
    communityIds: coupon.communityIds,
    planIds: coupon.planIds,
    startsAt: coupon.startsAt ? serializeDate(coupon.startsAt) : null,
    endsAt: coupon.endsAt ? serializeDate(coupon.endsAt) : null,
    maxRedemptions: coupon.maxRedemptions,
    maxRedemptionsPerCustomer: coupon.maxRedemptionsPerCustomer,
    duration: coupon.duration,
    durationPayments: coupon.durationPayments,
    status: coupon.status,
    state: couponState(coupon, stats.redemptions, now),
    redemptions: stats.redemptions,
    revenueMinor: stats.revenueMinor,
    discountGivenMinor: stats.discountGivenMinor,
    createdAt: serializeDate(coupon.createdAt),
    updatedAt: serializeDate(coupon.updatedAt),
  };
}

function canRead(ctx: CouponContext): boolean {
  return Boolean(ctx.tenantId && ctx.permissions.has("commerce:read"));
}

function canManage(ctx: CouponContext): boolean {
  return Boolean(ctx.tenantId && ctx.permissions.has("commerce:manage"));
}

async function schoolCurrency(db: AppDb, schoolId: string): Promise<string> {
  const rows = await db
    .select({ currency: schema.schools.currency })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  return (rows[0]?.currency ?? "USD").toUpperCase();
}

type CouponFields = Omit<
  CouponRow,
  "id" | "publicId" | "schoolId" | "createdBy" | "createdAt" | "updatedAt"
>;

/**
 * Check a whole code: the shape the database enforces, plus that what it
 * targets belongs to the school. Returns a reason the admin can show.
 */
async function validateCoupon(
  db: AppDb,
  schoolId: string,
  fields: CouponFields,
): Promise<{ ok: true; value: CouponFields } | { ok: false; error: PlatformError }> {
  const value: CouponFields = {
    ...fields,
    productIds: [...new Set(fields.productIds)],
    communityIds: [...new Set(fields.communityIds)],
    planIds: [...new Set(fields.planIds)],
  };
  if (value.discountType === "percent") {
    if (!value.percentOff)
      return failure("validation_failed", "coupon_percent_required");
    value.amountOffMinor = null;
    value.currency = null;
  } else {
    if (!value.amountOffMinor)
      return failure("validation_failed", "coupon_amount_required");
    value.percentOff = null;
    const currency = await schoolCurrency(db, schoolId);
    // A fixed amount must be chargeable in the school currency's price steps.
    const step = 10 ** (currencyExponent(currency) - priceDecimals(currency));
    if (value.amountOffMinor % step !== 0) {
      return failure("validation_failed", "coupon_amount_invalid");
    }
    if (value.amountOffMinor > MAX_AMOUNT_MINOR) {
      return failure("validation_failed", "coupon_amount_too_large");
    }
    value.currency = currency;
  }
  if (value.duration === "repeating") {
    if (!value.durationPayments) {
      return failure("validation_failed", "coupon_duration_payments_required");
    }
  } else {
    value.durationPayments = null;
  }
  if (
    value.startsAt &&
    value.endsAt &&
    value.endsAt.getTime() <= value.startsAt.getTime()
  ) {
    return failure("validation_failed", "coupon_window_invalid");
  }
  if (value.appliesTo === "all") {
    value.productIds = [];
    value.communityIds = [];
    value.planIds = [];
  } else {
    if (
      value.productIds.length + value.communityIds.length + value.planIds.length ===
      0
    ) {
      return failure("validation_failed", "coupon_targets_required");
    }
    if (value.productIds.length > 0) {
      const found = await db
        .select({ id: schema.products.publicId })
        .from(schema.products)
        .where(
          and(
            eq(schema.products.schoolId, schoolId),
            inArray(schema.products.publicId, value.productIds),
          ),
        );
      if (found.length !== value.productIds.length) {
        return failure("validation_failed", "coupon_product_not_found");
      }
    }
    if (value.communityIds.length > 0) {
      const found = await db
        .select({ id: schema.communities.publicId })
        .from(schema.communities)
        .where(
          and(
            eq(schema.communities.schoolId, schoolId),
            inArray(schema.communities.publicId, value.communityIds),
          ),
        );
      if (found.length !== value.communityIds.length) {
        return failure("validation_failed", "coupon_community_not_found");
      }
    }
    if (value.planIds.length > 0) {
      const found = await db
        .select({ id: schema.storefrontPlans.publicId })
        .from(schema.storefrontPlans)
        .where(
          and(
            eq(schema.storefrontPlans.schoolId, schoolId),
            inArray(schema.storefrontPlans.publicId, value.planIds),
          ),
        );
      if (found.length !== value.planIds.length) {
        return failure("validation_failed", "coupon_plan_not_found");
      }
    }
  }
  return { ok: true, value };
}

function dateOrNull(value: string | null | undefined): Date | null {
  return value ? new Date(value) : null;
}

async function loadCoupon(db: AppDb, schoolId: string, publicId: string) {
  return (
    await db
      .select()
      .from(schema.coupons)
      .where(
        and(
          eq(schema.coupons.schoolId, schoolId),
          eq(schema.coupons.publicId, publicId),
        ),
      )
      .limit(1)
  )[0];
}

function isDuplicateCode(caught: unknown): boolean {
  const text = String(caught);
  const cause = (caught as { cause?: unknown })?.cause;
  return (
    text.includes("coupons_school_code_uidx") ||
    String(cause).includes("coupons_school_code_uidx")
  );
}

async function audit(
  db: AppDb,
  ctx: CouponContext,
  action: string,
  publicId: string,
  clock: Clock,
) {
  await db.insert(schema.auditEvents).values({
    id: uuidv7(clock),
    schoolId: ctx.tenantId!,
    actorId: ctx.principalId,
    action,
    resourceType: "coupon",
    resourceId: publicId,
    requestId: ctx.requestId,
    createdAt: clock.now(),
  });
}

export async function listCoupons(
  db: AppDb,
  ctx: CouponContext,
  clock: Clock,
): Promise<{ ok: true; value: Coupon[] } | { ok: false; error: PlatformError }> {
  if (!canRead(ctx)) return failure("forbidden");
  const rows = await db
    .select()
    .from(schema.coupons)
    .where(eq(schema.coupons.schoolId, ctx.tenantId!))
    .orderBy(desc(schema.coupons.createdAt));
  const stats = await couponStats(
    db,
    ctx.tenantId!,
    rows.map((row) => row.id),
  );
  const now = clock.now();
  return {
    ok: true,
    value: rows.map((row) => couponToDto(row, stats.get(row.id)!, now)),
  };
}

export async function getCoupon(
  db: AppDb,
  ctx: CouponContext,
  couponPublicId: string,
  clock: Clock,
): Promise<{ ok: true; value: Coupon } | { ok: false; error: PlatformError }> {
  if (!canRead(ctx)) return failure("forbidden");
  const row = await loadCoupon(db, ctx.tenantId!, couponPublicId);
  if (!row) return failure("not_found");
  const stats = await couponStats(db, ctx.tenantId!, [row.id]);
  return { ok: true, value: couponToDto(row, stats.get(row.id)!, clock.now()) };
}

export async function createCoupon(
  db: AppDb,
  ctx: CouponContext,
  input: CreateCouponBody,
  clock: Clock,
): Promise<{ ok: true; value: Coupon } | { ok: false; error: PlatformError }> {
  if (!canManage(ctx)) return failure("forbidden");
  const checked = await validateCoupon(db, ctx.tenantId!, {
    code: normalizeCouponCode(input.code),
    discountType: input.discountType,
    percentOff: input.percentOff ?? null,
    amountOffMinor: input.amountOffMinor ?? null,
    currency: null,
    appliesTo: input.appliesTo,
    productIds: input.productIds,
    communityIds: input.communityIds,
    planIds: input.planIds,
    startsAt: dateOrNull(input.startsAt),
    endsAt: dateOrNull(input.endsAt),
    maxRedemptions: input.maxRedemptions ?? null,
    maxRedemptionsPerCustomer: input.maxRedemptionsPerCustomer ?? null,
    duration: input.duration,
    durationPayments: input.durationPayments ?? null,
    status: input.status,
  });
  if (!checked.ok) return checked;
  const now = clock.now();
  const row: CouponRow = {
    ...checked.value,
    id: uuidv7(clock),
    publicId: createPublicId("cpn", clock),
    schoolId: ctx.tenantId!,
    createdBy: ctx.principalId,
    createdAt: now,
    updatedAt: now,
  };
  try {
    await db.transaction(async (tx) => {
      await tx.insert(schema.coupons).values(row);
      await audit(tx as unknown as AppDb, ctx, "coupon.created", row.publicId, clock);
    });
  } catch (caught) {
    if (isDuplicateCode(caught)) return failure("conflict", "coupon_code_taken");
    throw caught;
  }
  return {
    ok: true,
    value: couponToDto(
      row,
      { redemptions: 0, revenueMinor: 0, discountGivenMinor: 0 },
      now,
    ),
  };
}

export async function updateCoupon(
  db: AppDb,
  ctx: CouponContext,
  couponPublicId: string,
  input: UpdateCouponBody,
  clock: Clock,
): Promise<{ ok: true; value: Coupon } | { ok: false; error: PlatformError }> {
  if (!canManage(ctx)) return failure("forbidden");
  const existing = await loadCoupon(db, ctx.tenantId!, couponPublicId);
  if (!existing) return failure("not_found");
  const checked = await validateCoupon(db, ctx.tenantId!, {
    code: input.code !== undefined ? normalizeCouponCode(input.code) : existing.code,
    discountType: input.discountType ?? existing.discountType,
    percentOff: input.percentOff !== undefined ? input.percentOff : existing.percentOff,
    amountOffMinor:
      input.amountOffMinor !== undefined
        ? input.amountOffMinor
        : existing.amountOffMinor,
    currency: existing.currency,
    appliesTo: input.appliesTo ?? existing.appliesTo,
    productIds: input.productIds ?? existing.productIds,
    communityIds: input.communityIds ?? existing.communityIds,
    planIds: input.planIds ?? existing.planIds,
    startsAt:
      input.startsAt !== undefined ? dateOrNull(input.startsAt) : existing.startsAt,
    endsAt: input.endsAt !== undefined ? dateOrNull(input.endsAt) : existing.endsAt,
    maxRedemptions:
      input.maxRedemptions !== undefined
        ? input.maxRedemptions
        : existing.maxRedemptions,
    maxRedemptionsPerCustomer:
      input.maxRedemptionsPerCustomer !== undefined
        ? input.maxRedemptionsPerCustomer
        : existing.maxRedemptionsPerCustomer,
    duration: input.duration ?? existing.duration,
    durationPayments:
      input.durationPayments !== undefined
        ? input.durationPayments
        : existing.durationPayments,
    status: input.status ?? existing.status,
  });
  if (!checked.ok) return checked;
  const now = clock.now();
  const row: CouponRow = { ...existing, ...checked.value, updatedAt: now };
  try {
    await db.transaction(async (tx) => {
      await tx
        .update(schema.coupons)
        .set({ ...checked.value, updatedAt: now })
        .where(eq(schema.coupons.id, existing.id));
      await audit(
        tx as unknown as AppDb,
        ctx,
        "coupon.updated",
        existing.publicId,
        clock,
      );
    });
  } catch (caught) {
    if (isDuplicateCode(caught)) return failure("conflict", "coupon_code_taken");
    throw caught;
  }
  const stats = await couponStats(db, ctx.tenantId!, [row.id]);
  return { ok: true, value: couponToDto(row, stats.get(row.id)!, now) };
}

/**
 * Delete a code. Purchases made with it keep the code and the amount it took
 * off on their checkout, payments and invoices.
 */
export async function deleteCoupon(
  db: AppDb,
  ctx: CouponContext,
  couponPublicId: string,
  clock: Clock,
): Promise<{ ok: true; value: { id: string } } | { ok: false; error: PlatformError }> {
  if (!canManage(ctx)) return failure("forbidden");
  const existing = await loadCoupon(db, ctx.tenantId!, couponPublicId);
  if (!existing) return failure("not_found");
  await db.transaction(async (tx) => {
    await tx.delete(schema.coupons).where(eq(schema.coupons.id, existing.id));
    await audit(
      tx as unknown as AppDb,
      ctx,
      "coupon.deleted",
      existing.publicId,
      clock,
    );
  });
  return { ok: true, value: { id: existing.publicId } };
}

/** What checkout shows about an applied code. */
export function checkoutCouponDto(coupon: CouponRow | null) {
  return coupon
    ? {
        code: coupon.code,
        discountType: coupon.discountType,
        percentOff: coupon.percentOff,
        amountOffMinor: coupon.amountOffMinor,
        duration: coupon.duration,
        durationPayments: coupon.durationPayments,
      }
    : null;
}

/**
 * Price a checkout, with the code the learner gave if any. A code that can't
 * be used refuses the checkout, so the learner never pays a price they
 * didn't see.
 */
export async function priceCheckoutWithCode(
  db: AppDb,
  input: {
    schoolId: string;
    plan: PlanRow;
    currency: string;
    couponCode?: string | null;
    schoolAccountId: string;
    provider: PaymentProviderName | null;
  },
  clock: Clock,
): Promise<{ ok: true; value: CheckoutPricing } | { ok: false; error: PlatformError }> {
  if (!input.couponCode?.trim()) {
    return { ok: true, value: priceCheckout(input.plan, input.currency, null) };
  }
  const resolved = await resolveCheckoutCoupon(
    db,
    {
      schoolId: input.schoolId,
      code: input.couponCode,
      plan: input.plan,
      currency: input.currency,
      schoolAccountId: input.schoolAccountId,
      provider: input.provider,
    },
    clock,
  );
  if (!resolved.ok) return couponRefused(resolved.reason);
  return {
    ok: true,
    value: priceCheckout(input.plan, input.currency, resolved.coupon),
  };
}

/**
 * What the payment gateway is asked to charge. A discount on every payment
 * (or on a one-time plan's only payment) is simply a lower price; one that
 * ends after some payments is sent as a discount the gateway applies to
 * those payments only.
 */
export function gatewayPricing(pricing: CheckoutPricing): {
  amountMinor: number;
  discount?: { code: string; amountOffMinor: number; payments: number };
} {
  if (
    pricing.coupon &&
    pricing.discountedPayments !== null &&
    pricing.discountAmountMinor > 0
  ) {
    return {
      amountMinor: pricing.subtotalAmountMinor,
      discount: {
        code: pricing.coupon.code,
        amountOffMinor: pricing.discountAmountMinor,
        payments: pricing.discountedPayments,
      },
    };
  }
  return { amountMinor: pricing.amountMinor };
}
