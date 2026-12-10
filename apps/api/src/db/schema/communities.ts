import type { CommunityProfileField, MediaRef } from "@courselit/api-contract";
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth.generated.js";
import { schoolAccounts, schools } from "./schools.js";

export const communities = pgTable(
  "communities",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    description: text("description").notNull().default(""),
    banner: text("banner").notNull().default(""),
    featuredImage: jsonb("featured_image").$type<MediaRef | null>(),
    autoAcceptMembers: boolean("auto_accept_members").notNull().default(true),
    joiningReasonText: text("joining_reason_text").notNull().default(""),
    // Like main, a community stays hidden from learners until it is enabled.
    enabled: boolean("enabled").notNull().default(false),
    /** The member directory, off until the owner turns it on. */
    directoryEnabled: boolean("directory_enabled").notNull().default(false),
    /**
     * Whether members may filter the directory by plan. Off by default, since
     * a plan can reveal what someone pays; the school's team always can.
     */
    directoryPlanFilter: boolean("directory_plan_filter").notNull().default(false),
    /** Owner-defined fields members may fill in on their profile. */
    profileFields: jsonb("profile_fields")
      .$type<CommunityProfileField[]>()
      .notNull()
      .default([]),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    schoolSlug: uniqueIndex("communities_school_slug_uidx").on(
      table.schoolId,
      table.slug,
    ),
    schoolSingleton: uniqueIndex("communities_school_uidx")
      .on(table.schoolId)
      .where(sql`${table.deletedAt} is null`),
  }),
);

export const communityPosts = pgTable(
  "community_posts",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    communityId: uuid("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id").references(() => schoolAccounts.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    content: text("content").notNull().default(""),
    spaceId: uuid("space_id"),
    /** External GIF links picked from GIF search; never media-library items. */
    gifUrls: jsonb("gif_urls").$type<string[]>().notNull().default([]),
    /** YouTube embed links pasted into the post; never media-library items. */
    videoUrls: jsonb("video_urls").$type<string[]>().notNull().default([]),
    pinned: boolean("pinned").notNull().default(false),
    /** Set when the author changes the post, for its "Edited" label. */
    editedAt: timestamp("edited_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    feed: index("community_posts_feed_idx").on(
      table.communityId,
      table.createdAt,
      table.id,
    ),
    listing: index("community_posts_listing_idx").on(
      table.communityId,
      table.pinned,
      table.createdAt,
      table.id,
    ),
    accountFeed: index("community_posts_account_feed_idx").on(
      table.schoolId,
      table.updatedAt,
      table.createdAt,
      table.id,
    ),
    /** Full-text search over the title and the body's text (community-search.ts). */
    search: index("community_posts_search_idx").using(
      "gin",
      sql`to_tsvector('simple', "title" || ' ' || community_search_text("content"))`,
    ),
  }),
);

export const communityComments = pgTable(
  "community_comments",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    communityId: uuid("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    postId: uuid("post_id")
      .notNull()
      .references(() => communityPosts.id, { onDelete: "cascade" }),
    parentCommentId: uuid("parent_comment_id"),
    schoolAccountId: uuid("school_account_id").references(() => schoolAccounts.id, {
      onDelete: "set null",
    }),
    content: text("content").notNull(),
    /** Set when the author changes the comment, for its "Edited" label. */
    editedAt: timestamp("edited_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    post: index("community_comments_post_idx").on(
      table.postId,
      table.createdAt,
      table.id,
    ),
    /** Full-text search over the comment's text (community-search.ts). */
    search: index("community_comments_search_idx").using(
      "gin",
      sql`to_tsvector('simple', community_search_text("content"))`,
    ),
  }),
);

export const communityReactions = pgTable(
  "community_reactions",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    communityId: uuid("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    entityType: text("entity_type").$type<"post" | "comment" | "reply">().notNull(),
    entityId: uuid("entity_id").notNull(),
    emoji: text("emoji").notNull(),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
  },
  (table) => ({
    accountReaction: uniqueIndex("community_reactions_account_uidx").on(
      table.communityId,
      table.entityType,
      table.entityId,
      table.emoji,
      table.schoolAccountId,
    ),
  }),
);

export const communityPostSubscribers = pgTable(
  "community_post_subscribers",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    communityId: uuid("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    postId: uuid("post_id")
      .notNull()
      .references(() => communityPosts.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
  },
  (table) => ({
    accountSubscriber: uniqueIndex("community_subscribers_account_uidx").on(
      table.postId,
      table.schoolAccountId,
    ),
  }),
);

/**
 * Who has been told they were @mentioned in a post or comment: at most once
 * per person and post or comment, so an edit only notifies newly mentioned
 * people. `content_id` is the post's id, or the comment's.
 */
export const communityMentions = pgTable(
  "community_mentions",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    postId: uuid("post_id")
      .notNull()
      .references(() => communityPosts.id, { onDelete: "cascade" }),
    commentId: uuid("comment_id").references(() => communityComments.id, {
      onDelete: "cascade",
    }),
    contentId: uuid("content_id").notNull(),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    contentAccount: uniqueIndex("community_mentions_content_account_uidx").on(
      table.contentId,
      table.schoolAccountId,
    ),
    account: index("community_mentions_account_idx").on(
      table.schoolId,
      table.schoolAccountId,
    ),
  }),
);

export const communityReports = pgTable(
  "community_reports",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    communityId: uuid("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    contentType: text("content_type").$type<"post" | "comment" | "reply">().notNull(),
    contentId: uuid("content_id").notNull(),
    contentParentId: uuid("content_parent_id"),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    status: text("status")
      .$type<"pending" | "accepted" | "rejected">()
      .notNull()
      .default("pending"),
    rejectionReason: text("rejection_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    accountReport: uniqueIndex("community_reports_account_uidx").on(
      table.communityId,
      table.contentType,
      table.contentId,
      table.schoolAccountId,
    ),
  }),
);

/**
 * A member's profile in one community: whether they show in its member
 * directory (opt-in, off by default) and their answers to the community's
 * profile fields.
 */
export const communityMemberProfiles = pgTable(
  "community_member_profiles",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    communityId: uuid("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    showInDirectory: boolean("show_in_directory").notNull().default(false),
    /** Field id to answer, for the community's `profileFields`. */
    customFields: jsonb("custom_fields")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    communityAccount: uniqueIndex("community_member_profiles_account_uidx").on(
      table.communityId,
      table.schoolAccountId,
    ),
    accountLookup: index("community_member_profiles_school_account_idx").on(
      table.schoolId,
      table.schoolAccountId,
    ),
  }),
);
