import type { Clock } from "@codelitdev/platform";
import { type SQL, sql } from "drizzle-orm";
import { SIGN_IN_ADDRESS_SCOPE } from "./mail-abuse-limits.js";
import type { AppDb } from "./types.js";

/**
 * Retention of operational rows that would otherwise grow forever (worker,
 * hourly). Nothing with value to a person or the business is touched: points,
 * posts, RSVPs, memberships, payments, invoices, audit events, activities and
 * analytics stay. Learner erasure (learner-erasure.ts) deletes a person's rows
 * at once; this only ages out rows nobody reads any more.
 *
 * Defaults, in days:
 * - notifications: read ones after 90, every one after 365;
 * - daily digest items, once sent in a digest: 30;
 * - finished background jobs (`done` or `failed`, by last update): 30. A
 *   school's `provision_sendlit` job is kept, since it is the school's one
 *   provisioning record, and so are a failed `erase_sendlit_contact` and
 *   `delete_media_asset`, which still need someone to look at them;
 * - rate-limit and mail-cap counter rows: 7 (the longest window that reads them
 *   is one day). Only the scopes in {@link COUNTER_RATE_LIMIT_SCOPES}: other
 *   scopes are one-off markers (a usage or lifecycle notice was sent) that must
 *   stay;
 * - where a learner last signed in from (a digest, `sign_in_address`): 90;
 * - expired sign-in codes, sign-in tickets and requests, learner sessions and
 *   download links: 7 after they expired.
 *
 * Rows go in batches of {@link RetentionPolicy.batchSize}, each its own short
 * statement, so no lock is held for long; batches lock their rows with
 * `FOR UPDATE SKIP LOCKED`, so several workers can run the pass at once and
 * never wait on each other. A pass stops a rule after `maxBatchesPerRule`
 * batches and carries on next time. Running it again deletes nothing new.
 */
export type RetentionPolicy = {
  readNotificationDays: number;
  notificationDays: number;
  digestItemDays: number;
  finishedJobDays: number;
  counterDays: number;
  signInAddressDays: number;
  expiredCredentialDays: number;
  batchSize: number;
  maxBatchesPerRule: number;
};

export const DEFAULT_RETENTION_POLICY: RetentionPolicy = {
  readNotificationDays: 90,
  notificationDays: 365,
  digestItemDays: 30,
  finishedJobDays: 30,
  counterDays: 7,
  signInAddressDays: 90,
  expiredCredentialDays: 7,
  batchSize: 1_000,
  maxBatchesPerRule: 100,
};

export const DATA_RETENTION_INTERVAL_MS = 60 * 60 * 1000;

/**
 * `rate_limit_events` scopes that are sliding-window counters (a day at most),
 * so old rows mean nothing. A new counter scope belongs here; a marker scope
 * (whose row records that something happened once) must not.
 */
export const COUNTER_RATE_LIMIT_SCOPES = [
  "triggered_mail",
  "platform_mail",
  "platform_mail_held",
  "invite",
  "learner_upload",
  "learner_quiz",
  "learner_sso",
  "cookie_consent",
  "checkout_coupon",
  "checkout_order_bump",
  "learner_data",
] as const;

/** Job types whose finished rows are kept regardless of age. */
const KEPT_JOB_TYPES = ["provision_sendlit"];

/** Unfinished erasures: their failed jobs are the only record of what is left. */
const KEPT_FAILED_JOB_TYPES = ["erase_sendlit_contact", "delete_media_asset"];

type RetentionRule = { name: string; table: string; where: SQL };

const DAY_MS = 24 * 60 * 60 * 1000;

function before(now: Date, days: number): SQL {
  return sql`${new Date(now.getTime() - days * DAY_MS).toISOString()}::timestamptz`;
}

function textList(values: readonly string[]): SQL {
  return sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
}

/** The rules a pass applies, for `now`. Exported for tests. */
export function retentionRules(now: Date, policy: RetentionPolicy): RetentionRule[] {
  return [
    {
      name: "read_notifications",
      table: "notifications",
      where: sql`read_at IS NOT NULL AND created_at < ${before(now, policy.readNotificationDays)}`,
    },
    {
      name: "old_notifications",
      table: "notifications",
      where: sql`created_at < ${before(now, policy.notificationDays)}`,
    },
    {
      name: "digested_notification_items",
      table: "learner_notification_digest_items",
      where: sql`digest_id IS NOT NULL AND digested_at < ${before(now, policy.digestItemDays)}`,
    },
    {
      name: "finished_jobs",
      table: "integration_outbox_jobs",
      where: sql`status IN ('done', 'failed')
        AND updated_at < ${before(now, policy.finishedJobDays)}
        AND type NOT IN (${textList(KEPT_JOB_TYPES)})
        AND NOT (type IN (${textList(KEPT_FAILED_JOB_TYPES)}) AND status = 'failed')`,
    },
    {
      name: "rate_limit_counters",
      table: "rate_limit_events",
      where: sql`created_at < ${before(now, policy.counterDays)}
        AND scope IN (${textList(COUNTER_RATE_LIMIT_SCOPES)})`,
    },
    {
      name: "sign_in_addresses",
      table: "rate_limit_events",
      where: sql`created_at < ${before(now, policy.signInAddressDays)}
        AND scope = ${SIGN_IN_ADDRESS_SCOPE}`,
    },
    {
      name: "expired_login_codes",
      table: "school_login_codes",
      where: sql`expires_at < ${before(now, policy.expiredCredentialDays)}`,
    },
    {
      name: "expired_auth_tickets",
      table: "school_auth_tickets",
      where: sql`expires_at < ${before(now, policy.expiredCredentialDays)}`,
    },
    {
      name: "expired_login_requests",
      table: "school_login_requests",
      where: sql`expires_at < ${before(now, policy.expiredCredentialDays)}`,
    },
    {
      name: "expired_school_sessions",
      table: "school_sessions",
      where: sql`expires_at < ${before(now, policy.expiredCredentialDays)}`,
    },
    {
      name: "expired_download_links",
      table: "download_links",
      where: sql`expires_at < ${before(now, policy.expiredCredentialDays)}`,
    },
  ];
}

/** Deletes up to `batchSize` matching rows; returns how many went. */
async function deleteBatch(db: AppDb, rule: RetentionRule, batchSize: number): Promise<number> {
  const table = sql.identifier(rule.table);
  const result = await db.execute(sql`
    WITH doomed AS (
      SELECT id FROM ${table}
      WHERE ${rule.where}
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED
    ), deleted AS (
      DELETE FROM ${table} WHERE id IN (SELECT id FROM doomed) RETURNING 1
    )
    SELECT count(*)::int AS n FROM deleted
  `);
  const rows = ((result as { rows?: unknown[] }).rows ?? []) as Array<{ n?: number | string }>;
  return Number(rows[0]?.n ?? 0);
}

/**
 * One retention pass. Returns how many rows each rule deleted (rules that
 * deleted nothing are left out).
 */
export async function runDataRetention(
  db: AppDb,
  clock: Clock,
  options: {
    policy?: Partial<RetentionPolicy>;
    logger?: { info(obj: object, msg?: string): void };
  } = {},
): Promise<Record<string, number>> {
  const policy = { ...DEFAULT_RETENTION_POLICY, ...options.policy };
  const deleted: Record<string, number> = {};
  for (const rule of retentionRules(clock.now(), policy)) {
    let total = 0;
    for (let batch = 0; batch < policy.maxBatchesPerRule; batch++) {
      const count = await deleteBatch(db, rule, policy.batchSize);
      total += count;
      // A short batch means nothing is left, or the rest is another worker's.
      if (count < policy.batchSize) break;
    }
    if (total > 0) deleted[rule.name] = total;
  }
  if (Object.keys(deleted).length > 0) {
    options.logger?.info({ deleted }, "data retention pass");
  }
  return deleted;
}
