import type { MediaRef } from "@courselit/api-contract";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { schoolAccounts, schools } from "./schools.js";
import { storefrontPlans } from "./storefront.js";

export const spaces = pgTable(
  "spaces",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    description: text("description").notNull().default(""),
    logo: text("logo").notNull().default("MessagesSquare"),
    featuredImage: jsonb("featured_image").$type<MediaRef | null>(),
    follow: boolean("follow").notNull().default(false),
    whoCanPost: text("who_can_post")
      .$type<"members" | "admin">()
      .notNull()
      .default("members"),
    /**
     * Whether members whose plan doesn't open the space still see it listed,
     * locked, with a way to upgrade (issue #985).
     */
    showWhenLocked: boolean("show_when_locked").notNull().default(true),
    position: integer("position").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    schoolSlug: uniqueIndex("spaces_school_slug_uidx").on(table.schoolId, table.slug),
    listing: index("spaces_school_position_idx").on(
      table.schoolId,
      table.position,
      table.id,
    ),
  }),
);

export const spaceUnlocks = pgTable(
  "space_unlocks",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    spaceId: uuid("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    entityType: text("entity_type").$type<"community" | "product">().notNull(),
    /** Public ID of the community or product being used as the unlock target. */
    entityId: text("entity_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    entityOnce: uniqueIndex("space_unlocks_space_entity_uidx").on(
      table.spaceId,
      table.entityType,
      table.entityId,
    ),
    entityLookup: index("space_unlocks_school_entity_idx").on(
      table.schoolId,
      table.entityType,
      table.entityId,
    ),
    entityCheck: check(
      "space_unlocks_entity_check",
      sql`${table.entityType} IN ('community', 'product')`,
    ),
  }),
);

export const spaceUnlockPlans = pgTable(
  "space_unlock_plans",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    unlockId: uuid("unlock_id")
      .notNull()
      .references(() => spaceUnlocks.id, { onDelete: "cascade" }),
    paymentPlanId: uuid("payment_plan_id")
      .notNull()
      .references(() => storefrontPlans.id, { onDelete: "restrict" }),
  },
  (table) => ({
    unlockPlan: uniqueIndex("space_unlock_plans_unlock_plan_uidx").on(
      table.unlockId,
      table.paymentPlanId,
    ),
  }),
);

export const spaceFollowers = pgTable(
  "space_followers",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    spaceId: uuid("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    uniqueFollower: uniqueIndex("space_followers_space_account_uidx").on(
      table.spaceId,
      table.schoolAccountId,
    ),
    // Account first, so deleting an account (and its cascades) can use it;
    // the school stays in it for index-only reads.
    accountLookup: index("space_followers_account_idx").on(
      table.schoolAccountId,
      table.schoolId,
      table.spaceId,
    ),
  }),
);

/**
 * A member's explicit "stop following" of a space. Auto-follow (a space's
 * `follow` setting, applied when someone joins the community or their plan
 * opens the space) never follows a space back while this row exists; following
 * the space again removes it.
 */
export const spaceUnfollows = pgTable(
  "space_unfollows",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    spaceId: uuid("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    uniqueUnfollow: uniqueIndex("space_unfollows_space_account_uidx").on(
      table.spaceId,
      table.schoolAccountId,
    ),
    // Account first, so deleting an account (and its cascades) can use it.
    accountLookup: index("space_unfollows_account_idx").on(
      table.schoolAccountId,
      table.schoolId,
      table.spaceId,
    ),
  }),
);

/**
 * When a member last looked at a feed: the home feed (no space) or one space's.
 * Posts and comments after it show as new to them.
 */
export const spaceFeedVisits = pgTable(
  "space_feed_visits",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    /** Null for the home feed. */
    spaceId: uuid("space_id").references(() => spaces.id, { onDelete: "cascade" }),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    accountFeed: unique("space_feed_visits_account_space_uidx")
      .on(table.schoolAccountId, table.spaceId)
      .nullsNotDistinct(),
  }),
);
