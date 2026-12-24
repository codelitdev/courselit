import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { schoolAccounts, schools } from "./schools.js";

/**
 * The learner's durable access relationship with a product or community.
 *
 * This is intentionally separate from `memberships`, which is the admin
 * user's staff relationship with a school. `entityId` and `paymentPlanId` contain
 * public IDs because a membership can point at either a product plan or a
 * community plan.
 */
export const learnerMemberships = pgTable(
  "learner_memberships",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    entityType: text("entity_type").$type<"product" | "community">().notNull(),
    entityId: text("entity_id").notNull(),
    paymentPlanId: text("payment_plan_id"),
    status: text("status")
      .$type<
        | "active"
        | "payment_failed"
        | "expired"
        | "pending"
        | "rejected"
        | "paused"
        | "banned"
      >()
      .notNull()
      .default("pending"),
    role: text("role").$type<"comment" | "post" | "moderate" | null>(),
    subscriptionId: text("subscription_id"),
    subscriptionMethod: text("subscription_method"),
    joiningReason: text("joining_reason").notNull().default(""),
    rejectionReason: text("rejection_reason"),
    sessionId: text("session_id"),
    /**
     * When the current request to join began: set each time the membership
     * starts waiting for approval or payment. Payments made before it belong
     * to an earlier membership that was already used.
     */
    requestedAt: timestamp("requested_at", { withTimezone: true }),
    isIncludedInPlan: boolean("is_included_in_plan").notNull().default(false),
    parentMembershipId: uuid("parent_membership_id"),
    /**
     * Community moderation. A `banned` membership is a ban until
     * `bannedUntil`, or for good when it is null (a suspension sets it).
     * `statusBeforeBan` is the status the membership goes back to when the
     * ban is lifted; payment events that arrive meanwhile update it instead
     * of `status`, so a renewal never lets a banned member back in.
     */
    bannedUntil: timestamp("banned_until", { withTimezone: true }),
    statusBeforeBan: text("status_before_ban").$type<
      "active" | "payment_failed" | "expired" | "pending" | "rejected" | "paused"
    >(),
    /** A muted member reads but can't post, comment or react, until `mutedUntil` (null: until unmuted). */
    mutedAt: timestamp("muted_at", { withTimezone: true }),
    mutedUntil: timestamp("muted_until", { withTimezone: true }),
    /**
     * Community welcome flow: when the community's welcome email went out
     * (once per membership), when the member closed the in-app welcome
     * message, and when they dismissed the getting-started checklist.
     */
    welcomeEmailSentAt: timestamp("welcome_email_sent_at", { withTimezone: true }),
    welcomeSeenAt: timestamp("welcome_seen_at", { withTimezone: true }),
    onboardingDismissedAt: timestamp("onboarding_dismissed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    directEntity: uniqueIndex("learner_memberships_direct_entity_uidx")
      .on(table.schoolId, table.schoolAccountId, table.entityType, table.entityId)
      .where(sql`${table.isIncludedInPlan} = false`),
    includedEntity: uniqueIndex("learner_memberships_included_entity_uidx")
      .on(
        table.schoolId,
        table.schoolAccountId,
        table.entityType,
        table.entityId,
        table.parentMembershipId,
      )
      .where(sql`${table.isIncludedInPlan} = true`),
    // Account first, so deleting an account (and its cascades) can use it;
    // the school stays in it for index-only reads.
    schoolAccountLookup: index("learner_memberships_school_account_lookup_idx").on(
      table.schoolAccountId,
      table.schoolId,
      table.status,
    ),
    /** Members of one product or community, by status (community analytics). */
    entityLookup: index("learner_memberships_entity_lookup_idx").on(
      table.schoolId,
      table.entityType,
      table.entityId,
      table.status,
    ),
    parentLookup: index("learner_memberships_parent_lookup_idx").on(
      table.parentMembershipId,
      table.status,
    ),
    entityTypeCheck: check(
      "learner_memberships_entity_type_check",
      sql`${table.entityType} IN ('product', 'community')`,
    ),
    statusCheck: check(
      "learner_memberships_status_check",
      sql`${table.status} IN ('active', 'payment_failed', 'expired', 'pending', 'rejected', 'paused', 'banned')`,
    ),
    roleCheck: check(
      "learner_memberships_role_check",
      sql`(
        (${table.entityType} = 'product' AND ${table.role} IS NULL)
        OR
        (${table.entityType} = 'community' AND ${table.role} IN ('comment', 'post', 'moderate'))
      )`,
    ),
    includedParentCheck: check(
      "learner_memberships_included_parent_check",
      sql`${table.isIncludedInPlan} = false OR (${table.entityType} = 'product' AND ${table.parentMembershipId} IS NOT NULL AND ${table.paymentPlanId} IS NOT NULL)`,
    ),
  }),
);
