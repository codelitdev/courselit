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
import { schools } from "./schools.js";

export const integrationProviders = ["sendlit", "medialit"] as const;
export type IntegrationProvider = (typeof integrationProviders)[number];
/** Outbox jobs also run for the platform's own sender ("system"), which
 * delivers school email when the school has no mailing team. */
export type OutboxProvider = IntegrationProvider | "system" | "platform";

export const integrationStatuses = [
  "pending",
  "provisioning",
  "ready",
  "action_required",
] as const;
export type IntegrationStatus = (typeof integrationStatuses)[number];

export const integrationJobStatuses = [
  "pending",
  "processing",
  "done",
  "failed",
] as const;
export type IntegrationJobStatus = (typeof integrationJobStatuses)[number];

export const integrationJobTypes = [
  "provision_sendlit",
  "sync_sendlit_contact",
  "erase_sendlit_contact",
  "track_sendlit_event",
  "send_school_email",
  "send_system_email",
  "sync_plan_features",
  "evaluate_school_lifecycle",
  "sync_plan_included_products",
  /** Deletes one file at MediaLit, queued when a learner is erased. */
  "delete_media_asset",
  /** Notifies everyone a post, comment or cancelled event concerns
   * (notification-fanout.ts), so the request that caused it never waits. */
  "notification_fanout",
] as const;
export type IntegrationJobType = (typeof integrationJobTypes)[number];

export type SyncSendLitContactPayload = {
  schoolAccountId: string;
  ensureSubscribed?: boolean;
  /** Explicit marketing subscription the contact must end up with. */
  subscribed?: boolean;
  reason?: string;
};

export type EraseSendLitContactPayload = {
  schoolAccountId: string;
  sendlitContactId?: string;
};

/** One mapping per CourseLit school and sister-product provider. Secrets are
 * encrypted before they reach this table; plaintext team keys are never
 * returned by an API or written to an audit event. */
export const schoolIntegrations = pgTable(
  "school_integrations",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    provider: text("provider").$type<IntegrationProvider>().notNull(),
    server: text("server").notNull(),
    externalId: text("external_id").notNull(),
    remoteTeamId: text("remote_team_id"),
    encryptedTeamKey: text("encrypted_team_key"),
    status: text("status").$type<IntegrationStatus>().notNull().default("pending"),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    lastSuccessfulSyncAt: timestamp("last_successful_sync_at", {
      withTimezone: true,
    }),
    lastError: text("last_error"),
    /**
     * Marketing sends (drip) wait until this time after SendLit refused one for
     * quota; set from SendLit's `retryAfter`. Only used on the `sendlit` row.
     */
    marketingPausedUntil: timestamp("marketing_paused_until", { withTimezone: true }),
    /** The SendLit signup form newsletter signups go through when double
     * opt-in is on. Only used on the `sendlit` row. */
    newsletterFormId: text("newsletter_form_id"),
    /** Newsletter signups get a confirmation email and are subscribed only
     * once they click it. Only used on the `sendlit` row. */
    newsletterDoubleOptIn: boolean("newsletter_double_opt_in").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    schoolProvider: uniqueIndex("school_integrations_school_provider_uidx").on(
      table.schoolId,
      table.provider,
    ),
    providerExternal: uniqueIndex("school_integrations_provider_external_uidx").on(
      table.provider,
      table.externalId,
    ),
  }),
);

/** Transactional outbox for sister-product provisioning and reconciliation.
 * The unique key makes school creation idempotent even if its request is
 * retried after the local transaction committed. */
export const integrationOutboxJobs = pgTable(
  "integration_outbox_jobs",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    provider: text("provider").$type<OutboxProvider>().notNull(),
    type: text("type").$type<IntegrationJobType>().notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status").$type<IntegrationJobStatus>().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    revision: integer("revision").notNull().default(1),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull(),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    provisionIdentity: uniqueIndex("integration_outbox_jobs_provision_uidx")
      .on(table.schoolId, table.provider, table.type)
      .where(sql`type = 'provision_sendlit'`),
    contactSyncCoalesce: uniqueIndex("integration_outbox_jobs_contact_sync_uidx")
      .on(
        table.schoolId,
        table.provider,
        table.type,
        sql`(${table.payload}->>'schoolAccountId')`,
      )
      .where(sql`status = 'pending' AND type = 'sync_sendlit_contact'`),
    pending: index("integration_outbox_jobs_pending_idx").on(
      table.status,
      table.nextAttemptAt,
    ),
    // Retention of finished jobs (data-retention.ts).
    finished: index("integration_outbox_jobs_finished_idx").on(table.updatedAt).where(sql`status IN ('done', 'failed')`),
  }),
);
