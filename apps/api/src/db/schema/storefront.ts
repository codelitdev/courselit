import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth.generated.js";
import { communities } from "./communities.js";
import { coupons } from "./coupons.js";
import { products } from "./products.js";
import { schoolAccounts, schools } from "./schools.js";

/**
 * What a discount code did to a purchase, kept on its checkout. `amountMinor`
 * is then the first payment after the discount; `subtotalAmountMinor` the
 * plan's price before it.
 */
export function checkoutDiscountColumns() {
  return {
    couponId: uuid("coupon_id").references(() => coupons.id, { onDelete: "set null" }),
    /** The code as the learner used it; kept after the code is deleted. */
    couponCode: text("coupon_code"),
    subtotalAmountMinor: bigint("subtotal_amount_minor", { mode: "number" }),
    /** Taken off each discounted payment. */
    discountAmountMinor: bigint("discount_amount_minor", { mode: "number" }).notNull().default(0),
    /** How many payments are discounted; null when every payment is. */
    discountedPayments: integer("discounted_payments"),
  };
}

/**
 * `trial_started`: a free trial began. Final like `paid`, but nothing was
 * charged; the first payment after the trial moves it to `paid`.
 */
export type CheckoutAttemptStatus =
  | "pending"
  | "paid"
  | "trial_started"
  | "failed"
  | "cancelled"
  | "refunded"
  | "disputed";

/** Set when a checkout attempt was started as a free trial. */
export function checkoutTrialColumns() {
  return {
    /** The trial length offered; marks the attempt as a trial checkout. */
    trialDays: integer("trial_days"),
    /** The end CourseLit computed at checkout start; the provider's wins. */
    trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
  };
}

/** Trial state of a subscription; "trialing" is derived from it. */
export function subscriptionTrialColumns() {
  return {
    trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
    /** The first successful charge after the trial. */
    trialConvertedAt: timestamp("trial_converted_at", { withTimezone: true }),
    /** The reminder job's sent marker. */
    trialReminderSentAt: timestamp("trial_reminder_sent_at", { withTimezone: true }),
  };
}

/** The code a payment (or its invoice) was discounted by, and by how much. */
export function paymentDiscountColumns() {
  return {
    couponCode: text("coupon_code"),
    discountAmountMinor: bigint("discount_amount_minor", { mode: "number" }).notNull().default(0),
  };
}

export const storefrontPlans = pgTable(
  "storefront_plans",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    /** The entity this plan sells, represented by its public ID. */
    entityType: text("entity_type")
      .$type<"product" | "community">()
      .notNull(),
    entityId: text("entity_id").notNull(),
    name: text("name").notNull(),
    // CourseLit's production PaymentPlan.description is string-backed.
    // Keep that field as text instead of treating it as rich document JSON.
    description: text("description").notNull().default(""),
    includedProducts: text("included_products").array().notNull().default([]),
    /** Community plans only: every published product, including future ones. */
    includesAllProducts: boolean("includes_all_products").notNull().default(false),
    providerProductId: text("provider_product_id"),
    kind: text("kind")
      .$type<"free" | "one_time" | "subscription" | "installment">()
      .notNull(),
    // These fields mirror CourseLit's production PaymentPlan model. The
    // amountMinor/billingInterval columns below are retained as a derived
    // checkout representation for the target payment adapter.
    oneTimeAmount: numeric("one_time_amount", { mode: "number" }),
    emiAmount: numeric("emi_amount", { mode: "number" }),
    emiTotalInstallments: integer("emi_total_installments"),
    subscriptionMonthlyAmount: numeric("subscription_monthly_amount", {
      mode: "number",
    }),
    subscriptionYearlyAmount: numeric("subscription_yearly_amount", {
      mode: "number",
    }),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    billingInterval: text("billing_interval").$type<"month" | "year" | null>(),
    installmentCount: integer("installment_count"),
    /** A free trial before the first charge; subscription plans only. */
    trialDays: integer("trial_days"),
    trialRequiresPaymentMethod: boolean("trial_requires_payment_method")
      .notNull()
      .default(true),
    status: text("status").$type<"active" | "archived">().notNull().default("active"),
    isDefault: boolean("is_default").notNull().default(false),
    /**
     * Community plans only: the creator badged this plan "Recommended" on the
     * join page. Unlike `isDefault` (the plan shown first, set automatically
     * on the first plan), it is only ever set by the creator.
     */
    recommended: boolean("recommended").notNull().default(false),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    activeFreeType: uniqueIndex("storefront_plans_active_free_type_uidx")
      .on(table.entityType, table.entityId)
      .where(
        sql`${table.entityType} = 'product' AND ${table.status} = 'active' AND ${table.kind} = 'free'`,
      ),
    activeOneTimeType: uniqueIndex("storefront_plans_active_one_time_type_uidx")
      .on(table.entityType, table.entityId)
      .where(
        sql`${table.entityType} = 'product' AND ${table.status} = 'active' AND ${table.kind} = 'one_time'`,
      ),
    activeInstallmentType: uniqueIndex("storefront_plans_active_installment_type_uidx")
      .on(table.entityType, table.entityId)
      .where(
        sql`${table.entityType} = 'product' AND ${table.status} = 'active' AND ${table.kind} = 'installment'`,
      ),
    activeSubscriptionMonthly: uniqueIndex(
      "storefront_plans_active_subscription_monthly_uidx",
    )
      .on(table.entityType, table.entityId)
      .where(
        sql`${table.entityType} = 'product' AND ${table.status} = 'active' AND ${table.kind} = 'subscription' AND ${table.subscriptionMonthlyAmount} IS NOT NULL`,
      ),
    activeSubscriptionYearly: uniqueIndex(
      "storefront_plans_active_subscription_yearly_uidx",
    )
      .on(table.entityType, table.entityId)
      .where(
        sql`${table.entityType} = 'product' AND ${table.status} = 'active' AND ${table.kind} = 'subscription' AND ${table.subscriptionYearlyAmount} IS NOT NULL`,
      ),
    activeDefault: uniqueIndex("storefront_plans_active_default_uidx")
      .on(table.entityType, table.entityId)
      .where(sql`${table.status} = 'active' AND ${table.isDefault} = true`),
    amountCheck: check("storefront_plans_amount_check", sql`${table.amountMinor} >= 0`),
    entityTypeCheck: check(
      "storefront_plans_entity_type_check",
      sql`${table.entityType} IN ('product', 'community')` as any,
    ),
    entityIdCheck: check(
      "storefront_plans_entity_id_check",
      sql`length(trim(${table.entityId})) > 0`,
    ),
    kindCheck: check(
      "storefront_plans_kind_check",
      sql`${table.kind} IN ('free', 'one_time', 'subscription', 'installment')`,
    ),
    statusCheck: check(
      "storefront_plans_status_check",
      sql`${table.status} IN ('active', 'archived')`,
    ),
    trialDaysCheck: check(
      "storefront_plans_trial_days_check",
      sql`${table.trialDays} IS NULL OR (${table.trialDays} BETWEEN 1 AND 90 AND ${table.kind} = 'subscription')`,
    ),
    shapeCheck: check(
      "storefront_plans_shape_check",
      sql`(
        (${table.kind} = 'free' AND ${table.amountMinor} = 0 AND ${table.billingInterval} IS NULL AND ${table.installmentCount} IS NULL)
        OR (${table.kind} = 'one_time' AND ${table.amountMinor} > 0 AND ${table.billingInterval} IS NULL AND ${table.installmentCount} IS NULL)
        OR (${table.kind} = 'subscription' AND ${table.amountMinor} > 0 AND ${table.billingInterval} IN ('month', 'year') AND ${table.installmentCount} IS NULL)
        OR (${table.kind} = 'installment' AND ${table.amountMinor} > 0 AND ${table.billingInterval} IN ('month', 'year') AND ${table.installmentCount} >= 2)
      )`,
    ),
  }),
);

export const storefrontCheckoutAttempts = pgTable(
  "storefront_checkout_attempts",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    /**
     * The buyer. Null once the learner is erased: payments and invoices are
     * kept for tax law, but are detached from the person.
     */
    schoolAccountId: uuid("school_account_id").references(() => schoolAccounts.id, {
      onDelete: "set null",
    }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    planId: uuid("plan_id")
      .notNull()
      .references(() => storefrontPlans.id, { onDelete: "restrict" }),
    membershipId: uuid("membership_id"),
    provider: text("provider").$type<"free" | "stripe" | "razorpay">().notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    providerCheckoutId: text("provider_checkout_id"),
    providerCheckoutUrl: text("provider_checkout_url"),
    status: text("status")
      .$type<CheckoutAttemptStatus>()
      .notNull()
      .default("pending"),
    currency: text("currency").notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    ...checkoutDiscountColumns(),
    ...checkoutTrialColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => ({
    schoolIdempotency: uniqueIndex("storefront_checkout_school_idempotency_uidx").on(
      table.schoolId,
      table.idempotencyKey,
    ),
    providerCheckout: uniqueIndex("storefront_checkout_provider_checkout_uidx")
      .on(table.providerCheckoutId)
      .where(sql`${table.providerCheckoutId} IS NOT NULL`),
    // Leads with the account so deleting one (GDPR erasure, its cascades) uses it.
    account: index("storefront_checkout_attempts_account_idx").on(table.schoolAccountId),
  }),
);

/**
 * A short-lived, public checkout intent. It deliberately does not contain
 * payment credentials or learner identity. The learner is bound only when
 * the authenticated checkout endpoint consumes the intent.
 */
export const storefrontCheckoutSessions = pgTable(
  "storefront_checkout_sessions",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    entityType: text("entity_type")
      .$type<"product" | "community">()
      .notNull(),
    productId: uuid("product_id")
      .references(() => products.id, { onDelete: "cascade" }),
    communityId: uuid("community_id").references(() => communities.id, {
      onDelete: "cascade",
    }),
    planId: uuid("plan_id")
      .notNull()
      .references(() => storefrontPlans.id, { onDelete: "restrict" }),
    schoolAccountId: uuid("school_account_id").references(() => schoolAccounts.id, {
      onDelete: "set null",
    }),
    checkoutId: uuid("checkout_id").references(() => storefrontCheckoutAttempts.id, {
      onDelete: "set null",
    }),
    // Community checkouts use their own attempt table because their
    // fulfillment and payment records are separate from product commerce.
    communityCheckoutId: uuid("community_checkout_id"),
    /** The discount code the learner applied, checked again when they pay. */
    couponId: uuid("coupon_id").references(() => coupons.id, { onDelete: "set null" }),
    /**
     * The order bump offer while the learner has it ticked. Not a foreign
     * key: an offer deleted meanwhile is simply no longer offered.
     */
    orderBumpOfferId: uuid("order_bump_offer_id"),
    /** When the session first showed an order bump, for its take rate. */
    orderBumpShownAt: timestamp("order_bump_shown_at", { withTimezone: true }),
    status: text("status")
      .$type<"open" | "completed" | "expired">()
      .notNull()
      .default("open"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    schoolExpiry: uniqueIndex("storefront_checkout_sessions_school_id_uidx").on(
      table.schoolId,
      table.id,
    ),
    resourceCheck: check(
      "storefront_checkout_sessions_resource_check",
      sql`(${table.entityType} = 'product' AND ${table.productId} IS NOT NULL AND ${table.communityId} IS NULL) OR (${table.entityType} = 'community' AND ${table.productId} IS NULL AND ${table.communityId} IS NOT NULL)`,
    ),
    // Leads with the account so deleting one (GDPR erasure, its cascades) uses it.
    account: index("storefront_checkout_sessions_account_idx").on(table.schoolAccountId),
  }),
);

export const storefrontPayments = pgTable(
  "storefront_payments",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    checkoutId: uuid("checkout_id")
      .notNull()
      .references(() => storefrontCheckoutAttempts.id, { onDelete: "restrict" }),
    membershipId: uuid("membership_id"),
    providerPaymentId: text("provider_payment_id").notNull(),
    kind: text("kind").$type<"one_time" | "subscription" | "installment">().notNull(),
    status: text("status")
      .$type<"succeeded" | "failed" | "refunded" | "disputed">()
      .notNull(),
    currency: text("currency").notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    /** Money given back so far; a partial refund keeps the payment succeeded. */
    refundedAmountMinor: bigint("refunded_amount_minor", { mode: "number" }).notNull().default(0),
    ...paymentDiscountColumns(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    providerPayment: uniqueIndex("storefront_payments_provider_payment_uidx").on(
      table.providerPaymentId,
    ),
  }),
);

export const storefrontInvoices = pgTable(
  "storefront_invoices",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    paymentId: uuid("payment_id")
      .unique()
      .references(() => storefrontPayments.id, { onDelete: "restrict" }),
    checkoutId: uuid("checkout_id")
      .notNull()
      .references(() => storefrontCheckoutAttempts.id, { onDelete: "restrict" }),
    membershipId: uuid("membership_id"),
    providerInvoiceId: text("provider_invoice_id"),
    status: text("status").$type<"pending" | "paid" | "refunded" | "void">().notNull(),
    currency: text("currency").notNull(),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    ...paymentDiscountColumns(),
    pdfUrl: text("pdf_url"),
    hostedInvoiceUrl: text("hosted_invoice_url"),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    providerInvoice: uniqueIndex("storefront_invoices_provider_invoice_uidx")
      .on(table.providerInvoiceId)
      .where(sql`${table.providerInvoiceId} IS NOT NULL`),
  }),
);

export const storefrontSubscriptions = pgTable(
  "storefront_subscriptions",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    checkoutId: uuid("checkout_id")
      .notNull()
      .references(() => storefrontCheckoutAttempts.id, { onDelete: "restrict" }),
    providerSubscriptionId: text("provider_subscription_id").notNull(),
    status: text("status")
      .$type<"active" | "past_due" | "cancelled" | "expired">()
      .notNull(),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    cancelAt: timestamp("cancel_at", { withTimezone: true }),
    /** Renewal stopped; access continues until the paid period ends. */
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    ...subscriptionTrialColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    providerSubscription: uniqueIndex(
      "storefront_subscriptions_provider_subscription_uidx",
    ).on(table.providerSubscriptionId),
    unconvertedTrial: index("storefront_subscriptions_unconverted_trial_idx")
      .on(table.trialEndsAt)
      .where(sql`${table.trialEndsAt} IS NOT NULL AND ${table.trialConvertedAt} IS NULL`),
  }),
);

export const storefrontWebhookEvents = pgTable(
  "storefront_webhook_events",
  {
    id: uuid("id").primaryKey(),
    /**
     * The school whose webhook secret verified the event. Null only on events
     * recorded before the column existed.
     */
    schoolId: uuid("school_id").references(() => schools.id, { onDelete: "cascade" }),
    provider: text("provider").$type<"stripe" | "razorpay">().notNull(),
    providerEventId: text("provider_event_id").notNull(),
    eventType: text("event_type").notNull(),
    payload: text("payload").notNull(),
    status: text("status")
      .$type<"received" | "processed" | "ignored" | "failed">()
      .notNull()
      .default("received"),
    error: text("error"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (table) => ({
    // An event id is only unique within the school's own provider account.
    schoolEvent: uniqueIndex("storefront_webhook_events_school_event_uidx").on(
      table.providerEventId,
      table.provider,
      table.schoolId,
    ),
    unscopedEvent: uniqueIndex("storefront_webhook_events_unscoped_event_uidx")
      .on(table.providerEventId)
      .where(sql`${table.schoolId} IS NULL`),
  }),
);

/** One row per payment whose receipt and sale alert were queued. Claiming the
 * payment here keeps them to exactly one, however often a provider redelivers
 * the webhook. Product and community payments both record here. */
export const paymentNotifications = pgTable("payment_notifications", {
  id: uuid("id").primaryKey(),
  schoolId: uuid("school_id")
    .notNull()
    .references(() => schools.id, { onDelete: "cascade" }),
  paymentPublicId: text("payment_public_id").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});
