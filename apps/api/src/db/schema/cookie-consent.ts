import type { CookieCategory, CookieConsentSnapshot } from "@courselit/api-contract";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { schoolAccounts, schools } from "./schools.js";

/**
 * What a school's cookie banner showed at each revision: the exact title,
 * description, categories, their descriptions and services, and the privacy
 * policy link. Consent log entries point at one, so the school can prove what
 * a visitor agreed to.
 */
export const cookieConsentRevisions = pgTable(
  "cookie_consent_revisions",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    snapshot: jsonb("snapshot").$type<CookieConsentSnapshot>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    // A constraint, not just an index: log entries reference it.
    schoolRevision: unique("cookie_consent_revisions_school_revision_unique").on(
      table.schoolId,
      table.revision,
    ),
  }),
);

/**
 * The consent log: one row per cookie banner decision a visitor made on the
 * storefront (Cookiebot's fields). The visitor is known by the random id in
 * their consent cookie, and by their school account once they sign in.
 * Entries are deleted 12 months after they were made.
 */
export const cookieConsentLog = pgTable(
  "cookie_consent_log",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    consentId: text("consent_id").notNull(),
    /** The learner, once known. Null for anonymous visitors and after erasure. */
    schoolAccountId: uuid("school_account_id").references(() => schoolAccounts.id, {
      onDelete: "set null",
    }),
    revision: integer("revision").notNull(),
    /** Accepted categories, always including `necessary`. */
    categories: text("categories").array().$type<CookieCategory[]>().notNull(),
    action: text("action").$type<"accept_all" | "reject_all" | "custom">().notNull(),
    /** The visitor's IP address with the last 16 (IPv4) or 96 (IPv6) bits zeroed. */
    anonymizedIp: text("anonymized_ip"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    revisionRef: foreignKey({
      name: "cookie_consent_log_revision_fk",
      columns: [table.schoolId, table.revision],
      foreignColumns: [
        cookieConsentRevisions.schoolId,
        cookieConsentRevisions.revision,
      ],
    }),
    consentLookup: index("cookie_consent_log_consent_idx").on(
      table.schoolId,
      table.consentId,
    ),
    // Account first, so deleting an account (and its cascades) can use it;
    // the school stays in it for index-only reads.
    accountLookup: index("cookie_consent_log_school_account_idx").on(
      table.schoolAccountId,
      table.schoolId,
    ),
    createdAt: index("cookie_consent_log_created_at_idx").on(table.createdAt),
    actionCheck: check(
      "cookie_consent_log_action_check",
      sql`${table.action} IN ('accept_all', 'reject_all', 'custom')`,
    ),
  }),
);
