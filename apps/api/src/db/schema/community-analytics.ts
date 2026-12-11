import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { schoolAccounts, schools } from "./schools.js";

/**
 * The days on which a school account did something in the school's community:
 * posted, commented, reacted, opened a feed, or signed in. One row per account
 * per UTC day, written by database triggers (migration
 * 0018_community_analytics) so no write path can miss one. Community analytics
 * reads daily, weekly and monthly active members from it.
 */
export const communityActivityDays = pgTable(
  "community_activity_days",
  {
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
  },
  (table) => ({
    pk: primaryKey({
      name: "community_activity_days_pk",
      columns: [table.schoolId, table.day, table.schoolAccountId],
    }),
    // Leads with the account so deleting one (GDPR erasure, its cascades) uses it.
    account: index("community_activity_days_account_idx").on(table.schoolAccountId),
  }),
);

/**
 * Every time a community membership starts or stops giving access: `joined`
 * when it becomes active, `left` when an active (or payment failed, or paused)
 * membership ends, whatever ended it (leaving, a cancelled subscription
 * running out, removal or a ban). Written by a trigger on
 * `learner_memberships`, so it is complete whichever code changed the status.
 * Plan-included copies are not community memberships and are left out.
 */
export const communityMembershipChanges = pgTable(
  "community_membership_changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    /** The community's public id, as on the membership. */
    communityId: text("community_id").notNull(),
    /** No foreign key: the history outlives an erased membership. */
    membershipId: uuid("membership_id").notNull(),
    /** Null once the learner is erased; the change still counts. */
    schoolAccountId: uuid("school_account_id").references(() => schoolAccounts.id, {
      onDelete: "set null",
    }),
    /** The membership's plan (public id) when it changed. */
    planId: text("plan_id"),
    change: text("change").$type<"joined" | "left">().notNull(),
    /** The membership's status after the change, e.g. `expired` or `banned`. */
    status: text("status").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    schoolDate: index("community_membership_changes_school_date_idx").on(
      table.schoolId,
      table.communityId,
      table.occurredAt,
    ),
    changeCheck: check(
      "community_membership_changes_change_check",
      sql`${table.change} IN ('joined', 'left')`,
    ),
    // Leads with the account so deleting one (GDPR erasure, its cascades) uses it.
    account: index("community_membership_changes_account_idx").on(table.schoolAccountId),
  }),
);
