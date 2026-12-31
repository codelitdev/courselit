import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { communities } from "./communities.js";
import { communityCheckoutAttempts } from "./community-commerce.js";
import { products } from "./products.js";
import { schools } from "./schools.js";
import { storefrontCheckoutAttempts, storefrontPlans } from "./storefront.js";

/**
 * An add-on a creator offers at checkout for one plan: another product, at
 * its own price or a special one, with the creator's headline and
 * description. Which plan of the add-on product is sold is decided when
 * checkout is priced (its active one-time plan), so replacing that plan
 * keeps the offer working.
 */
export const checkoutOffers = pgTable(
  "checkout_offers",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    sourcePlanId: uuid("source_plan_id")
      .notNull()
      .unique()
      .references(() => storefrontPlans.id, { onDelete: "cascade" }),
    addOnProductId: uuid("add_on_product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    /** Replaces the add-on plan's price inside this offer; null keeps it. */
    specialAmountMinor: bigint("special_amount_minor", { mode: "number" }),
    /** School content, in the school's language; null shows the default. */
    headline: text("headline"),
    description: text("description"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    specialAmountCheck: check(
      "checkout_offers_special_amount_check",
      sql`${table.specialAmountMinor} IS NULL OR ${table.specialAmountMinor} > 0`,
    ),
  }),
);

/**
 * One line of a product or community checkout: the main item the learner
 * came to buy, and at most one add-on. The attempt still holds the total,
 * the status and the main item's membership; an item only adds what differs
 * per line. Payments belong to the attempt and are split across its items by
 * each item's share of the charge.
 */
export const checkoutItems = pgTable(
  "checkout_items",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    storefrontCheckoutId: uuid("storefront_checkout_id").references(
      () => storefrontCheckoutAttempts.id,
      { onDelete: "cascade" },
    ),
    communityCheckoutId: uuid("community_checkout_id").references(
      () => communityCheckoutAttempts.id,
      { onDelete: "cascade" },
    ),
    role: text("role").$type<"main" | "add_on">().notNull(),
    entityType: text("entity_type").$type<"product" | "community">().notNull(),
    productId: uuid("product_id").references(() => products.id, {
      onDelete: "cascade",
    }),
    communityId: uuid("community_id").references(() => communities.id, {
      onDelete: "cascade",
    }),
    planId: uuid("plan_id")
      .notNull()
      .references(() => storefrontPlans.id, { onDelete: "restrict" }),
    /** The offer an add-on item was sold through. */
    offerId: uuid("offer_id").references(() => checkoutOffers.id, {
      onDelete: "set null",
    }),
    /** The add-on's own membership; the main item's stays on the attempt. */
    membershipId: uuid("membership_id"),
    currency: text("currency").notNull(),
    /** The plan's price when checkout started. */
    listAmountMinor: bigint("list_amount_minor", { mode: "number" }).notNull(),
    /** What this line costs before a discount code. */
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    /** What a discount code took off this line. */
    discountAmountMinor: bigint("discount_amount_minor", { mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    checkoutCheck: check(
      "checkout_items_checkout_check",
      sql`(${table.storefrontCheckoutId} IS NOT NULL) <> (${table.communityCheckoutId} IS NOT NULL)`,
    ),
    entityCheck: check(
      "checkout_items_entity_check",
      sql`(${table.entityType} = 'product' AND ${table.productId} IS NOT NULL AND ${table.communityId} IS NULL) OR (${table.entityType} = 'community' AND ${table.communityId} IS NOT NULL AND ${table.productId} IS NULL)`,
    ),
    roleCheck: check(
      "checkout_items_role_check",
      sql`${table.role} IN ('main', 'add_on')`,
    ),
    amountCheck: check(
      "checkout_items_amount_check",
      sql`${table.amountMinor} >= 0 AND ${table.listAmountMinor} >= 0 AND ${table.discountAmountMinor} >= 0`,
    ),
    // One main item and at most one add-on per checkout.
    storefrontRole: uniqueIndex("checkout_items_storefront_role_uidx")
      .on(table.storefrontCheckoutId, table.role)
      .where(sql`${table.storefrontCheckoutId} IS NOT NULL`),
    communityRole: uniqueIndex("checkout_items_community_role_uidx")
      .on(table.communityCheckoutId, table.role)
      .where(sql`${table.communityCheckoutId} IS NOT NULL`),
    product: index("checkout_items_product_idx").on(table.productId),
  }),
);
