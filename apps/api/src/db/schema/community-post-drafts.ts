import type { CommunityPostDraftPoll } from "@courselit/api-contract";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { communities } from "./communities.js";
import { schoolAccounts, schools } from "./schools.js";
import { spaces } from "./spaces.js";

/**
 * A community post the team is still writing (draft) or has scheduled. It lives
 * apart from `community_posts`, so learners' feeds, search, notifications and
 * data exports never see it. Publishing copies it into `community_posts` and
 * then deletes it, or, for a weekly post, moves `scheduled_at` a week on
 * (community-post-drafts.ts; the worker publishes the due ones).
 */
export const communityPostDrafts = pgTable(
  "community_post_drafts",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    communityId: uuid("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    /** Null once the space is deleted; a due post then goes back to a draft. */
    spaceId: uuid("space_id").references(() => spaces.id, { onDelete: "set null" }),
    /** The team member it is posted as. */
    schoolAccountId: uuid("school_account_id").references(() => schoolAccounts.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull().default(""),
    content: text("content").notNull().default(""),
    mediaIds: jsonb("media_ids").$type<string[]>().notNull().default([]),
    gifUrls: jsonb("gif_urls").$type<string[]>().notNull().default([]),
    videoUrls: jsonb("video_urls").$type<string[]>().notNull().default([]),
    /** The poll to publish with it; it closes `durationDays` after publishing. */
    poll: jsonb("poll").$type<CommunityPostDraftPoll | null>(),
    status: text("status").$type<"draft" | "scheduled">().notNull().default("draft"),
    /** UTC; set while scheduled. */
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    /** The IANA time zone it was scheduled in; a weekly post keeps its wall-clock time. */
    timeZone: text("time_zone"),
    repeat: text("repeat").$type<"none" | "weekly">().notNull().default("none"),
    /** Why the worker could not publish it and turned it back into a draft. */
    failureReason: text("failure_reason"),
    /** The post a weekly schedule published last. */
    lastPublishedPostId: text("last_published_post_id"),
    lastPublishedAt: timestamp("last_published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    schoolListing: index("community_post_drafts_school_idx").on(
      table.schoolId,
      table.updatedAt,
      table.id,
    ),
    /** The worker's scan: scheduled posts that are due. */
    due: index("community_post_drafts_due_idx").on(table.status, table.scheduledAt),
    statusCheck: check(
      "community_post_drafts_status_check",
      sql`${table.status} IN ('draft', 'scheduled')`,
    ),
    repeatCheck: check(
      "community_post_drafts_repeat_check",
      sql`${table.repeat} IN ('none', 'weekly')`,
    ),
    scheduleCheck: check(
      "community_post_drafts_schedule_check",
      sql`(${table.status} = 'scheduled') = (${table.scheduledAt} IS NOT NULL AND ${table.timeZone} IS NOT NULL)`,
    ),
    // Leads with the account so deleting one (GDPR erasure, its cascades) uses it.
    account: index("community_post_drafts_account_idx").on(table.schoolAccountId),
  }),
);
