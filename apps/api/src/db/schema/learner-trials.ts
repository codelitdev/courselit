import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { communityCheckoutAttempts } from "./community-commerce.js";
import { schoolAccounts, schools } from "./schools.js";
import { storefrontCheckoutAttempts } from "./storefront.js";

/**
 * That a learner has had (or is about to start) their one free trial of a
 * product or community. Reserved with the checkout attempt, `used` when the
 * trial starts, and `released` when the attempt fails or its session expires.
 * Separate from `learner_memberships`, whose row is reused across sign-ups
 * and so can't remember a past trial.
 */
export const learnerTrialUsages = pgTable(
  "learner_trial_usages",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    entityType: text("entity_type").$type<"product" | "community">().notNull(),
    /** The product or community public id. */
    entityId: text("entity_id").notNull(),
    status: text("status").$type<"reserved" | "used" | "released">().notNull(),
    /** The attempt holding the reservation; exactly one is set. */
    storefrontCheckoutId: uuid("storefront_checkout_id").references(
      () => storefrontCheckoutAttempts.id,
      { onDelete: "set null" },
    ),
    communityCheckoutId: uuid("community_checkout_id").references(
      () => communityCheckoutAttempts.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    liveUsage: uniqueIndex("learner_trial_usages_live_uidx")
      .on(table.schoolId, table.schoolAccountId, table.entityType, table.entityId)
      .where(sql`${table.status} <> 'released'`),
    entityTypeCheck: check(
      "learner_trial_usages_entity_type_check",
      sql`${table.entityType} IN ('product', 'community')`,
    ),
    statusCheck: check(
      "learner_trial_usages_status_check",
      sql`${table.status} IN ('reserved', 'used', 'released')`,
    ),
  }),
);
