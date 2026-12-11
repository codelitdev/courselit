import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { communities } from "./communities.js";
import { schoolAccounts, schools } from "./schools.js";
import { spaces } from "./spaces.js";

/** What a ledger row was earned (or taken back) for. */
export type CommunityPointLedgerAction =
  | "post"
  | "comment"
  | "reaction_received"
  | "poll_vote"
  | "event_rsvp"
  | "challenge_bonus";

/**
 * The community points ledger (#993): append-only, one row per point award
 * and one per award taken back. A member's points are the sum of their rows,
 * so totals are auditable and can be recomputed at any time; nothing keeps a
 * running counter.
 *
 * An award names its source (the post, comment, reaction, poll's post, event
 * or challenge) and the school-time-zone day it was earned. Taking it back
 * adds a row with the negated points, the same source and day, and
 * `revokes_id` pointing at the award, so the leaderboard of the week it was
 * earned in drops it. Each award is taken back at most once.
 */
export const communityPointEvents = pgTable(
  "community_point_events",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    communityId: uuid("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    /** Who earned the points. Their ledger goes with their account. */
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    action: text("action").$type<CommunityPointLedgerAction>().notNull(),
    /** The internal id of what earned it; no foreign key, the ledger outlives it. */
    sourceId: uuid("source_id").notNull(),
    /** Positive for an award, negative when one is taken back. */
    points: integer("points").notNull(),
    /** Set on a row that takes an award back: the award's id. */
    revokesId: uuid("revokes_id"),
    /** The day (school time zone) the points were earned; kept on a take-back. */
    day: date("day", { mode: "string" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    /** Leaderboards: a community's points by day and member. */
    leaderboard: index("community_point_events_leaderboard_idx").on(
      table.communityId,
      table.day,
      table.schoolAccountId,
    ),
    /** Finding a member's award for a source, and their reaction points of a day. */
    accountSource: index("community_point_events_account_source_idx").on(
      table.schoolAccountId,
      table.action,
      table.sourceId,
    ),
    /** Every award of a removed post or comment, whoever earned it. */
    source: index("community_point_events_source_idx").on(table.sourceId),
    revokes: uniqueIndex("community_point_events_revokes_uidx")
      .on(table.revokesId)
      .where(sql`${table.revokesId} is not null`),
    actionCheck: check(
      "community_point_events_action_check",
      sql`${table.action} IN ('post', 'comment', 'reaction_received', 'poll_vote', 'event_rsvp', 'challenge_bonus')`,
    ),
  }),
);

/**
 * A time-boxed challenge the school's team sets: `goal_count` posts or
 * comments (optionally in one space) between `starts_at` and `ends_at`.
 */
export const communityChallenges = pgTable(
  "community_challenges",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    communityId: uuid("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    goal: text("goal").$type<"posts" | "comments">().notNull(),
    goalCount: integer("goal_count").notNull(),
    /** Only posts or comments in this space count; null for any space. */
    spaceId: uuid("space_id").references(() => spaces.id, { onDelete: "set null" }),
    bonusPoints: integer("bonus_points").notNull().default(0),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    community: index("community_challenges_community_idx").on(
      table.communityId,
      table.endsAt,
    ),
    goalCheck: check(
      "community_challenges_goal_check",
      sql`${table.goal} IN ('posts', 'comments')`,
    ),
  }),
);

/** A member who joined a challenge, and when they completed it. */
export const communityChallengeParticipants = pgTable(
  "community_challenge_participants",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    challengeId: uuid("challenge_id")
      .notNull()
      .references(() => communityChallenges.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => ({
    challengeAccount: uniqueIndex("community_challenge_participants_uidx").on(
      table.challengeId,
      table.schoolAccountId,
    ),
    // Account first, so deleting an account (and its cascades) can use it;
    // the school stays in it for index-only reads.
    account: index("community_challenge_participants_account_idx").on(
      table.schoolAccountId,
      table.schoolId,
    ),
  }),
);
