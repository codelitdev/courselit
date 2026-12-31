import { boolean, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Who answered whether CourseLit may email them product news: people who use
 * the dashboard, never learners. One row per answer.
 */
export const platformMarketingContacts = pgTable("platform_marketing_contacts", {
  /** No foreign key: the mailing contact must be findable after its login is deleted. */
  userId: text("user_id").primaryKey(),
  subscribed: boolean("subscribed").notNull(),
  answeredAt: timestamp("answered_at", { withTimezone: true }).notNull(),
  sendlitContactId: text("sendlit_contact_id"),
  /** The two contact fields as they were last sent. */
  billingStatus: text("billing_status").notNull().default("none"),
  plan: text("plan").notNull().default("none"),
});
