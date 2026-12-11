import { sql } from "drizzle-orm";
import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { communityCheckoutAttempts } from "./community-commerce.js";
import { subscriptionTrialColumns } from "./storefront.js";

export const communitySubscriptions = pgTable(
  "community_subscriptions",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    checkoutId: uuid("checkout_id")
      .notNull()
      .references(() => communityCheckoutAttempts.id, { onDelete: "restrict" }),
    membershipId: uuid("membership_id"),
    providerSubscriptionId: text("provider_subscription_id").notNull(),
    status: text("status")
      .$type<"active" | "past_due" | "cancelled" | "expired">()
      .notNull(),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    cancelAt: timestamp("cancel_at", { withTimezone: true }),
    /**
     * The checkout that moved the member to another plan and so replaced this
     * subscription. Its later events never change the membership, and it is
     * cancelled at the provider once the new plan is paid for.
     */
    supersededByCheckoutId: uuid("superseded_by_checkout_id").references(
      () => communityCheckoutAttempts.id,
      { onDelete: "set null" },
    ),
    ...subscriptionTrialColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    providerSubscription: uniqueIndex(
      "community_subscriptions_provider_subscription_uidx",
    ).on(table.providerSubscriptionId),
    unconvertedTrial: index("community_subscriptions_unconverted_trial_idx")
      .on(table.trialEndsAt)
      .where(sql`${table.trialEndsAt} IS NOT NULL AND ${table.trialConvertedAt} IS NULL`),
  }),
);
