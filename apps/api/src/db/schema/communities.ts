import type { CommunityProfileField, MediaRef } from "@courselit/api-contract";

/**
 * A post's poll as saved: option ids are stable, so votes keep pointing at
 * the right option when the question or end date changes.
 */
export type CommunityPostPoll = {
  /** Empty when the post's title is the question. */
  question: string;
  options: Array<{ id: string; label: string }>;
  multipleChoice: boolean;
  /** ISO time voting ends; null to stay open until closed. */
  endsAt: string | null;
  /** ISO time the author or a moderator closed it early. */
  closedAt: string | null;
};
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth.generated.js";
import { learnerMemberships } from "./learner-memberships.js";
import { schoolAccounts, schools } from "./schools.js";

/** Who members may start a direct message with (see `communities.directMessagesPolicy`). */
export type CommunityDirectMessagesPolicy = "everyone" | "team";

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
    /**
     * What new members are told when they join: shown once in the app on
     * their first visit and emailed to them on joining. Plain text; blank
     * lines separate paragraphs. Empty sends and shows nothing.
     */
    welcomeMessage: text("welcome_message").notNull().default(""),
    /** Whether new members see the getting-started checklist on Home. */
    onboardingChecklist: boolean("onboarding_checklist").notNull().default(true),
    /** Points, leaderboards, streaks and challenges (#993); off until the owner turns them on. */
    gamificationEnabled: boolean("gamification_enabled").notNull().default(false),
    /** The owner's point values by action; missing ones use the defaults. */
    gamificationPoints: jsonb("gamification_points")
      .$type<Partial<Record<string, number>>>()
      .notNull()
      .default({}),
    /** The most points a member gets from reactions to their content in one day. */
    reactionPointsDailyCap: integer("reaction_points_daily_cap").notNull().default(20),
    /** Private 1:1 messages between members and with the team; off by default. */
    directMessagesEnabled: boolean("direct_messages_enabled").notNull().default(false),
    /**
     * Who members may message: `everyone` in the community, or only the
     * school's `team`. The team may always message anyone.
     */
    directMessagesPolicy: text("direct_messages_policy")
      .$type<CommunityDirectMessagesPolicy>()
      .notNull()
      .default("everyone"),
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
    /** The post's poll, if any; votes are in `community_poll_votes`. */
    poll: jsonb("poll").$type<CommunityPostPoll | null>(),
    pinned: boolean("pinned").notNull().default(false),
    /** Set by a moderator to stop new comments and replies; the post stays visible. */
    commentsLocked: boolean("comments_locked").notNull().default(false),
    /** When it was posted or last commented on, for the feed's "Latest activity" order. */
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true })
      .notNull()
      .default(sql`date_trunc('milliseconds', now())`),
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
    /** A member's posts by time: streaks and challenge progress (#993). */
    accountCreated: index("community_posts_account_created_idx").on(
      table.schoolAccountId,
      table.createdAt,
    ),
    accountFeed: index("community_posts_account_feed_idx").on(
      table.schoolId,
      table.updatedAt,
      table.createdAt,
      table.id,
    ),
    /** The learner feed's orders (spaces.ts `listLearnerSpaceFeed`). */
    spaceActivity: index("community_posts_space_activity_idx").on(
      table.spaceId,
      table.pinned,
      table.lastActivityAt,
      table.id,
    ),
    spaceCreated: index("community_posts_space_created_idx").on(
      table.spaceId,
      table.pinned,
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
    /** Comments per week for community analytics. */
    /** A member's comments by time: streaks and challenge progress (#993). */
    accountCreated: index("community_comments_account_created_idx").on(
      table.schoolAccountId,
      table.createdAt,
    ),
    communityCreated: index("community_comments_community_created_idx").on(
      table.communityId,
      table.createdAt,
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
    /** Null for reactions made before it was recorded. */
    createdAt: timestamp("created_at", { withTimezone: true }),
  },
  (table) => ({
    /** A member's reactions by time, for streaks (#993). */
    accountCreated: index("community_reactions_account_created_idx").on(
      table.schoolAccountId,
      table.createdAt,
    ),
    accountReaction: uniqueIndex("community_reactions_account_uidx").on(
      table.communityId,
      table.entityType,
      table.entityId,
      table.emoji,
      table.schoolAccountId,
    ),
    // Reactions on a post or comment being deleted or erased.
    entity: index("community_reactions_entity_idx").on(table.entityId),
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
    // Leads with the account so deleting one (GDPR erasure, its cascades) uses it.
    account: index("community_post_subscribers_account_idx").on(table.schoolAccountId),
  }),
);

/**
 * A member's vote in a post's poll: one row per option they picked, so a
 * multiple-choice vote has several. Changing a vote replaces the rows.
 */
export const communityPollVotes = pgTable(
  "community_poll_votes",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    postId: uuid("post_id")
      .notNull()
      .references(() => communityPosts.id, { onDelete: "cascade" }),
    /** The option's id in the post's `poll.options`. */
    optionId: text("option_id").notNull(),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    accountOption: uniqueIndex("community_poll_votes_account_uidx").on(
      table.postId,
      table.schoolAccountId,
      table.optionId,
    ),
    // Account first, so deleting an account (and its cascades) can use it;
    // the school stays in it for index-only reads.
    account: index("community_poll_votes_account_idx").on(
      table.schoolAccountId,
      table.schoolId,
    ),
  }),
);

/**
 * Posts a member saved to read again later. Private to the member: nobody
 * else sees them and saving notifies no one.
 */
export const communitySavedPosts = pgTable(
  "community_saved_posts",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    postId: uuid("post_id")
      .notNull()
      .references(() => communityPosts.id, { onDelete: "cascade" }),
    savedAt: timestamp("saved_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    accountPost: uniqueIndex("community_saved_posts_account_post_uidx").on(
      table.schoolAccountId,
      table.postId,
    ),
    accountSavedAt: index("community_saved_posts_account_saved_idx").on(
      table.schoolAccountId,
      table.savedAt,
      table.id,
    ),
    // Deleting a post cascades by it.
    post: index("community_saved_posts_post_idx").on(table.postId),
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
    // Account first, so deleting an account (and its cascades) can use it;
    // the school stays in it for index-only reads.
    account: index("community_mentions_account_idx").on(
      table.schoolAccountId,
      table.schoolId,
    ),
    // Deleting a post or comment cascades by these.
    post: index("community_mentions_post_idx").on(table.postId),
    comment: index("community_mentions_comment_idx").on(table.commentId),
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
    /** `message` is a direct message (`community_direct_messages`). */
    contentType: text("content_type")
      .$type<"post" | "comment" | "reply" | "message">()
      .notNull(),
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
    // Leads with the account so deleting one (GDPR erasure, its cascades) uses it.
    account: index("community_reports_account_idx").on(table.schoolAccountId),
    // Reports on content being deleted.
    content: index("community_reports_content_idx").on(table.contentId),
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
    // Account first, so deleting an account (and its cascades) can use it;
    // the school stays in it for index-only reads.
    accountLookup: index("community_member_profiles_school_account_idx").on(
      table.schoolAccountId,
      table.schoolId,
    ),
  }),
);

export type CommunityModerationAction =
  | "banned"
  | "suspended"
  | "unbanned"
  | "muted"
  | "unmuted"
  | "content_removed";

/**
 * The moderation history of one community member: who banned, suspended,
 * muted or cleaned up after them, when, why and until when. The school's
 * audit log records the same actions (`community.member_*`); this table
 * holds the reason and expiry, which are about the learner, so it goes with
 * their account on erasure.
 */
export const communityModerationActions = pgTable(
  "community_moderation_actions",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    communityId: uuid("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    membershipId: uuid("membership_id")
      .notNull()
      .references(() => learnerMemberships.id, { onDelete: "cascade" }),
    /** The member the action was taken on. */
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    action: text("action").$type<CommunityModerationAction>().notNull(),
    reason: text("reason"),
    /** When a suspension or mute ends on its own; null for one without an end. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    removedPosts: integer("removed_posts").notNull().default(0),
    removedComments: integer("removed_comments").notNull().default(0),
    /** The team member who acted (their platform user id). */
    actorUserId: text("actor_user_id").references(() => user.id, { onDelete: "set null" }),
    /** The community moderator who acted, when a learner moderator did. */
    actorSchoolAccountId: uuid("actor_school_account_id").references(
      () => schoolAccounts.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    membershipLookup: index("community_moderation_actions_membership_idx").on(
      table.membershipId,
      table.createdAt,
    ),
    // Leads with the account so deleting one (GDPR erasure, its cascades) uses it.
    account: index("community_moderation_actions_account_idx").on(table.schoolAccountId),
    actorAccount: index("community_moderation_actions_actor_account_idx").on(table.actorSchoolAccountId),
  }),
);

/**
 * Emails banned from a community, so a banned person can't come back with a
 * new account under the same address once theirs is deleted. Only a one-way
 * digest of the address is kept (see `communityEmailDigest`).
 */
export const communityEmailBans = pgTable(
  "community_email_bans",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    communityId: uuid("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    emailDigest: text("email_digest").notNull(),
    /** Null for a ban without an end. */
    bannedUntil: timestamp("banned_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    communityEmail: uniqueIndex("community_email_bans_community_email_uidx").on(
      table.communityId,
      table.emailDigest,
    ),
  }),
);

/**
 * A private 1:1 conversation between two school accounts in the community
 * (#988). The pair is stored in a fixed order (`first_account_id` sorts
 * before `second_account_id`), so there is one conversation per pair. Each
 * side's read and notified times live on the row. Nobody else can read it:
 * staff see a message only when it is reported, in the report.
 */
export const communityConversations = pgTable(
  "community_conversations",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    communityId: uuid("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    firstAccountId: uuid("first_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    secondAccountId: uuid("second_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    /** When each side last opened the conversation; null if never. */
    firstReadAt: timestamp("first_read_at", { withTimezone: true }),
    secondReadAt: timestamp("second_read_at", { withTimezone: true }),
    /** When each side was last notified of a new message, to throttle bursts. */
    firstNotifiedAt: timestamp("first_notified_at", { withTimezone: true }),
    secondNotifiedAt: timestamp("second_notified_at", { withTimezone: true }),
    /** Null until the first message, so an opened but empty conversation isn't listed. */
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    pair: uniqueIndex("community_conversations_pair_uidx").on(
      table.communityId,
      table.firstAccountId,
      table.secondAccountId,
    ),
    first: index("community_conversations_first_idx").on(
      table.firstAccountId,
      table.lastMessageAt,
    ),
    second: index("community_conversations_second_idx").on(
      table.secondAccountId,
      table.lastMessageAt,
    ),
  }),
);

/** A message in a direct conversation: rich text like a comment, without attachments. */
export const communityDirectMessages = pgTable(
  "community_direct_messages",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => communityConversations.id, { onDelete: "cascade" }),
    senderAccountId: uuid("sender_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    /** Set when a moderator accepts a report about it. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    conversation: index("community_direct_messages_conversation_idx").on(
      table.conversationId,
      table.createdAt,
      table.id,
    ),
    // Leads with the account so deleting one (GDPR erasure, its cascades) uses it.
    sender: index("community_direct_messages_sender_idx").on(table.senderAccountId),
  }),
);

/**
 * A member blocking another: neither can message the other until the blocker
 * unblocks. Private to the blocker; nobody is told.
 */
export const communityMemberBlocks = pgTable(
  "community_member_blocks",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    blockerAccountId: uuid("blocker_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    blockedAccountId: uuid("blocked_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    pair: uniqueIndex("community_member_blocks_pair_uidx").on(
      table.blockerAccountId,
      table.blockedAccountId,
    ),
    blocked: index("community_member_blocks_blocked_idx").on(table.blockedAccountId),
  }),
);
