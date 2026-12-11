import {
  boolean,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { memberships, schoolAccounts, schools } from "./schools.js";

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    href: text("href"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    // Account first, so deleting an account (and its cascades) can use it;
    // the school stays in it for index-only reads.
    feed: index("notifications_feed_idx").on(
      table.schoolAccountId,
      table.schoolId,
      table.createdAt,
      table.id,
    ),
    // The unread badge and "mark all read".
    unread: index("notifications_unread_idx").on(table.schoolAccountId, table.schoolId).where(sql`read_at IS NULL`),
    // Retention (data-retention.ts) and recent-notice checks.
    createdAt: index("notifications_created_at_idx").on(table.createdAt),
  }),
);

export const learnerNotificationPreferences = pgTable(
  "learner_notification_preferences",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    appEnabled: boolean("app_enabled").notNull().default(true),
    emailEnabled: boolean("email_enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    accountType: uniqueIndex("learner_notification_preferences_type_uidx").on(
      table.schoolId,
      table.schoolAccountId,
      table.type,
    ),
    // Leads with the account so deleting one (GDPR erasure, its cascades) uses it.
    account: index("learner_notification_preferences_account_idx").on(table.schoolAccountId),
  }),
);

/**
 * A learner's notification settings that apply to every activity: whether
 * community emails go out one per event (`instant`) or once a day as a digest
 * (`daily`). A learner without a row gets instant emails.
 */
export const learnerNotificationSettings = pgTable(
  "learner_notification_settings",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    emailDelivery: text("email_delivery").notNull().default("instant"),
    /** When the last digest went out; the next one is due a day later. Set
     * when the learner chooses the digest, so the first one waits a day. */
    lastDigestAt: timestamp("last_digest_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    account: uniqueIndex("learner_notification_settings_account_uidx").on(
      table.schoolId,
      table.schoolAccountId,
    ),
    // Leads with the account so deleting one (GDPR erasure, its cascades) uses it.
    accountLookup: index("learner_notification_settings_account_idx").on(table.schoolAccountId),
  }),
);

/**
 * A community notification held back for a learner's daily digest email. The
 * worker takes a learner's waiting items (`digest_id` null) in one
 * transaction, sends them as one email and stamps them with that digest's id,
 * so an item is sent once and never dropped.
 */
export const learnerNotificationDigestItems = pgTable(
  "learner_notification_digest_items",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    /** The public id of the notification it mirrors. */
    notificationId: text("notification_id").notNull(),
    type: text("type").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    href: text("href"),
    /** A short quote of what was written (a post's or comment's opening
     * words), listed under the item in the digest. */
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /** The digest that took the item; null while it waits. */
    digestId: uuid("digest_id"),
    digestedAt: timestamp("digested_at", { withTimezone: true }),
    /** False when the learner turned the activity's email off before the
     * digest went out: the item is taken but not listed. */
    included: boolean("included"),
  },
  (table) => ({
    // Account first, so deleting an account (and its cascades) can use it;
    // the school stays in it for index-only reads.
    pending: index("learner_notification_digest_items_pending_idx").on(
      table.schoolAccountId,
      table.schoolId,
      table.digestId,
      table.createdAt,
    ),
    // Retention of items already sent in a digest.
    digested: index("learner_notification_digest_items_digested_idx").on(table.digestedAt).where(sql`digest_id IS NOT NULL`),
  }),
);

export const staffNotificationPreferences = pgTable(
  "staff_notification_preferences",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    membershipId: uuid("membership_id")
      .notNull()
      .references(() => memberships.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    appEnabled: boolean("app_enabled").notNull().default(true),
    emailEnabled: boolean("email_enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    membershipType: uniqueIndex("staff_notification_preferences_type_uidx").on(
      table.schoolId,
      table.membershipId,
      table.type,
    ),
  }),
);

/**
 * A learner's Web Push subscription: one per browser or installed app. The
 * endpoint is the push service URL the browser handed out; p256dh and auth
 * are the keys notifications are encrypted with.
 */
export const learnerPushSubscriptions = pgTable(
  "learner_push_subscriptions",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    endpoint: uniqueIndex("learner_push_subscriptions_endpoint_uidx").on(
      table.schoolId,
      table.endpoint,
    ),
    // Account first, so deleting an account (and its cascades) can use it;
    // the school stays in it for index-only reads.
    account: index("learner_push_subscriptions_account_idx").on(
      table.schoolAccountId,
      table.schoolId,
    ),
  }),
);
