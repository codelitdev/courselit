import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { products } from "./products.js";
import { schoolAccounts, schools } from "./schools.js";
import { storefrontPlans } from "./storefront.js";

/**
 * A scheduled live event: a webinar, a cohort call or a workshop held on an
 * outside meeting link. Who may attend follows the learner membership model:
 * anyone (public), the school's community members (optionally only some
 * plans, see `eventPlans`), or a product's learners.
 */
export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    /** Rich text (an editor document as JSON) or plain text. */
    description: text("description").notNull().default(""),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    /** The IANA time zone the event was scheduled in. */
    timeZone: text("time_zone").notNull(),
    joinUrl: text("join_url"),
    recordingUrl: text("recording_url"),
    status: text("status")
      .$type<"draft" | "published" | "cancelled">()
      .notNull()
      .default("draft"),
    audience: text("audience").$type<"public" | "community" | "product">().notNull(),
    /** The product whose learners may attend; set only for a product event. */
    productId: uuid("product_id").references(() => products.id, {
      onDelete: "cascade",
    }),
    /** The staff user who created it. */
    createdBy: text("created_by").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    schoolListing: index("events_school_starts_idx").on(
      table.schoolId,
      table.startsAt,
      table.id,
    ),
    /** The reminder worker's scan: published events starting soon. */
    statusStart: index("events_status_starts_idx").on(table.status, table.startsAt),
    productLookup: index("events_product_idx").on(table.productId),
    statusCheck: check(
      "events_status_check",
      sql`${table.status} IN ('draft', 'published', 'cancelled')`,
    ),
    audienceCheck: check(
      "events_audience_check",
      sql`${table.audience} IN ('public', 'community', 'product')`,
    ),
    productAudienceCheck: check(
      "events_product_audience_check",
      sql`(${table.audience} = 'product') = (${table.productId} IS NOT NULL)`,
    ),
    timeOrderCheck: check(
      "events_time_order_check",
      sql`${table.endsAt} > ${table.startsAt}`,
    ),
  }),
);

/** The community plans a community event is limited to; none is every member. */
export const eventPlans = pgTable(
  "event_plans",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    paymentPlanId: uuid("payment_plan_id")
      .notNull()
      .references(() => storefrontPlans.id, { onDelete: "restrict" }),
  },
  (table) => ({
    eventPlan: uniqueIndex("event_plans_event_plan_uidx").on(
      table.eventId,
      table.paymentPlanId,
    ),
  }),
);

/**
 * One learner's answer to an event. The reminder columns record which
 * reminder emails went out for the current start time; claiming one is a
 * conditional update, so two workers never send it twice.
 */
export const eventRsvps = pgTable(
  "event_rsvps",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    response: text("response").$type<"going" | "not_going">().notNull(),
    /** When they last said they were going; null while not going. */
    goingSince: timestamp("going_since", { withTimezone: true }),
    reminder24hSentAt: timestamp("reminder_24h_sent_at", { withTimezone: true }),
    reminder1hSentAt: timestamp("reminder_1h_sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    oncePerLearner: uniqueIndex("event_rsvps_event_account_uidx").on(
      table.eventId,
      table.schoolAccountId,
    ),
    // Account first, so deleting an account (and its cascades) can use it;
    // the school stays in it for index-only reads.
    accountLookup: index("event_rsvps_account_idx").on(
      table.schoolAccountId,
      table.schoolId,
    ),
    responseCheck: check(
      "event_rsvps_response_check",
      sql`${table.response} IN ('going', 'not_going')`,
    ),
  }),
);
