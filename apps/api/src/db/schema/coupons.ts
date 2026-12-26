import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth.generated.js";
import { schoolAccounts, schools } from "./schools.js";

/**
 * A discount code a school offers on its products and communities. The price
 * it gives is always worked out on the server, from the plan, never from the
 * browser. A code is used up only by payments that succeed (see
 * `coupon_redemptions`).
 */
export const coupons = pgTable(
  "coupons",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    /** What learners type, stored upper case: codes are matched ignoring case. */
    code: text("code").notNull(),
    discountType: text("discount_type").$type<"percent" | "fixed">().notNull(),
    /** Percent codes: 1 to 100. */
    percentOff: integer("percent_off"),
    /** Fixed codes: the amount taken off each discounted payment, in `currency`. */
    amountOffMinor: bigint("amount_off_minor", { mode: "number" }),
    /** Fixed codes: the school currency the amount was set in. */
    currency: text("currency"),
    /** `all`: every plan of the school; `selected`: the plans, products and communities below. */
    appliesTo: text("applies_to").$type<"all" | "selected">().notNull().default("all"),
    /** Public ids of products whose every plan the code applies to. */
    productIds: text("product_ids").array().notNull().default([]),
    /** Public ids of communities whose every plan the code applies to. */
    communityIds: text("community_ids").array().notNull().default([]),
    /** Public ids of single plans the code applies to. */
    planIds: text("plan_ids").array().notNull().default([]),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    /** How many purchases may use the code in total. Null is unlimited. */
    maxRedemptions: integer("max_redemptions"),
    /** How many purchases one learner may use it for. Null is unlimited. */
    maxRedemptionsPerCustomer: integer("max_redemptions_per_customer"),
    /**
     * Subscription and installment plans: which payments are discounted. The
     * first only (`once`), the first `durationPayments` (`repeating`), or all
     * of them (`forever`). One-time plans have one payment anyway.
     */
    duration: text("duration")
      .$type<"once" | "repeating" | "forever">()
      .notNull()
      .default("once"),
    durationPayments: integer("duration_payments"),
    status: text("status").$type<"active" | "disabled">().notNull().default("active"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    schoolCode: uniqueIndex("coupons_school_code_uidx").on(table.schoolId, table.code),
    discountTypeCheck: check(
      "coupons_discount_type_check",
      sql`(${table.discountType} = 'percent' AND ${table.percentOff} BETWEEN 1 AND 100 AND ${table.amountOffMinor} IS NULL)
        OR (${table.discountType} = 'fixed' AND ${table.amountOffMinor} > 0 AND ${table.currency} IS NOT NULL AND ${table.percentOff} IS NULL)`,
    ),
    appliesToCheck: check(
      "coupons_applies_to_check",
      sql`${table.appliesTo} IN ('all', 'selected')`,
    ),
    durationCheck: check(
      "coupons_duration_check",
      sql`(${table.duration} IN ('once', 'forever') AND ${table.durationPayments} IS NULL)
        OR (${table.duration} = 'repeating' AND ${table.durationPayments} >= 2)`,
    ),
    statusCheck: check(
      "coupons_status_check",
      sql`${table.status} IN ('active', 'disabled')`,
    ),
    limitsCheck: check(
      "coupons_limits_check",
      sql`(${table.maxRedemptions} IS NULL OR ${table.maxRedemptions} > 0)
        AND (${table.maxRedemptionsPerCustomer} IS NULL OR ${table.maxRedemptionsPerCustomer} > 0)`,
    ),
    windowCheck: check(
      "coupons_window_check",
      sql`${table.startsAt} IS NULL OR ${table.endsAt} IS NULL OR ${table.endsAt} > ${table.startsAt}`,
    ),
  }),
);

/**
 * One row per purchase a code was used for, written when its first payment
 * succeeds (or when a fully discounted purchase is granted). Abandoned
 * checkouts write nothing, so they never use up a limited code.
 */
export const couponRedemptions = pgTable(
  "coupon_redemptions",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    couponId: uuid("coupon_id")
      .notNull()
      .references(() => coupons.id, { onDelete: "cascade" }),
    /** The buyer. Null once the learner is erased; the purchase still counts. */
    schoolAccountId: uuid("school_account_id").references(() => schoolAccounts.id, {
      onDelete: "set null",
    }),
    entityType: text("entity_type").$type<"product" | "community">().notNull(),
    /** Public id of the checkout (order) the code was used for. */
    checkoutPublicId: text("checkout_public_id").notNull().unique(),
    currency: text("currency").notNull(),
    /** What the first payment was, and what the code took off it. */
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    discountAmountMinor: bigint("discount_amount_minor", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    couponIdx: index("coupon_redemptions_coupon_idx").on(
      table.couponId,
      table.schoolAccountId,
    ),
    entityTypeCheck: check(
      "coupon_redemptions_entity_type_check",
      sql`${table.entityType} IN ('product', 'community')`,
    ),
    // Leads with the account so deleting one (GDPR erasure, its cascades) uses it.
    account: index("coupon_redemptions_account_idx").on(table.schoolAccountId),
  }),
);
