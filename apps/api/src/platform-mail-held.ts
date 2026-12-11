import { type Clock, uuidv7 } from "@codelitdev/platform";
import { and, count, eq, gte } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { createAdminNotification } from "./notifications.js";
import type { AppDb } from "./types.js";

/**
 * Platform mail a school's daily cap held back, so the cap is never silent:
 * every held email is counted, and the school's owners get one admin
 * notification a UTC day that keeps the day's counts up to date.
 *
 * - `skipped`: a notification email over the notification cap; the learner
 *   still has it in the app.
 * - `throttled`: a broadcast notification email (a new post, a like) held
 *   back once the day's notification mail reached broadcast's share of the
 *   cap, to keep room for replies, mentions, messages and digests
 *   (notification-email-policy.ts). The learner still has it in the app.
 * - `deferred`: transactional mail over its cap, sent the next UTC day.
 * - `expired`: time-bound mail (an event reminder or cancellation) that
 *   could only have gone out after it stopped being useful, so it was dropped.
 */
export type HeldMailOutcome = "skipped" | "throttled" | "deferred" | "expired";

export const HELD_MAIL_SCOPE = "platform_mail_held";

/** The staff notification type of the daily "emails held back" notice. */
export const MAIL_LIMIT_NOTIFICATION_TYPE = "platform_mail_limit_reached";

export type HeldMailCounts = Record<HeldMailOutcome, number>;

function startOfUtcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

/** How many of the school's emails were held back since the UTC day began. */
export async function heldMailToday(
  db: AppDb,
  schoolId: string,
  now: Date,
): Promise<HeldMailCounts> {
  const rows = await db
    .select({ action: schema.rateLimitEvents.action, count: count() })
    .from(schema.rateLimitEvents)
    .where(
      and(
        eq(schema.rateLimitEvents.schoolId, schoolId),
        eq(schema.rateLimitEvents.scope, HELD_MAIL_SCOPE),
        gte(schema.rateLimitEvents.createdAt, startOfUtcDay(now)),
      ),
    )
    .groupBy(schema.rateLimitEvents.action);
  const counts: HeldMailCounts = { skipped: 0, throttled: 0, deferred: 0, expired: 0 };
  for (const row of rows) {
    const outcome = row.action.split(":")[1] as HeldMailOutcome | undefined;
    if (outcome && outcome in counts) counts[outcome] += Number(row.count);
  }
  return counts;
}

/** The notice's body for the day's counts. */
export function heldMailNoticeBody(counts: HeldMailCounts): string {
  const parts: string[] = [];
  const emails = (n: number) => `${n} ${n === 1 ? "email" : "emails"}`;
  const were = (n: number) => (n === 1 ? "wasn't" : "weren't");
  if (counts.throttled > 0) {
    parts.push(
      `${emails(counts.throttled)} about new posts and likes ${were(counts.throttled)} sent, to keep room for replies, mentions and messages (learners still see them in the app)`,
    );
  }
  if (counts.skipped > 0) {
    parts.push(
      `${emails(counts.skipped)} about community activity ${were(counts.skipped)} sent (learners still see them in the app)`,
    );
  }
  if (counts.deferred > 0) {
    parts.push(`${emails(counts.deferred)} will go out tomorrow instead`);
  }
  if (counts.expired > 0) {
    parts.push(
      `${emails(counts.expired)} about events ${were(counts.expired)} sent because they would have arrived too late`,
    );
  }
  const reached =
    counts.skipped + counts.deferred + counts.expired > 0
      ? "Your school reached today's email limit for its plan."
      : "Your school has used most of today's email limit for its plan.";
  return `${reached} So far today: ${parts.join("; ")}. The limit resets at midnight UTC.`;
}

/**
 * The notice's email. It goes out once, when the first email of the day is
 * held back, while the in-app notice keeps counting; so the email gives no
 * count that would soon be wrong, and points to the notice instead.
 */
export const HELD_MAIL_NOTICE_EMAIL = {
  paragraphs: [
    "Your school is reaching today's email limit for its plan, so some emails are being held back.",
    "Open the notification in your admin dashboard for today's up-to-date count. The limit resets at midnight UTC.",
  ],
  steps: [],
};

/**
 * Counts one held email and creates or refreshes the day's notice to the
 * school's owners. Never throws: a failure here must not stop the email
 * pipeline that called it.
 */
export async function recordHeldPlatformMail(
  db: AppDb,
  input: { schoolId: string; stream: string; outcome: HeldMailOutcome },
  clock: Clock,
): Promise<void> {
  try {
    // A savepoint when called inside the caller's transaction, so a failure
    // here never aborts it.
    await db.transaction(async (rawTx) => {
      await recordHeld(rawTx as unknown as AppDb, input, clock);
    });
  } catch (error) {
    console.warn(
      JSON.stringify({
        msg: "could not record held platform mail",
        schoolId: input.schoolId,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

async function recordHeld(
  db: AppDb,
  input: { schoolId: string; stream: string; outcome: HeldMailOutcome },
  clock: Clock,
): Promise<void> {
  const now = clock.now();
  await db.insert(schema.rateLimitEvents).values({
    id: uuidv7(clock),
    schoolId: input.schoolId,
    userId: "system",
    scope: HELD_MAIL_SCOPE,
    action: `${input.stream}:${input.outcome}`,
    subjectId: input.schoolId,
    fingerprint: null,
    createdAt: now,
  });
  const body = heldMailNoticeBody(await heldMailToday(db, input.schoolId, now));
  const updated = await db
    .update(schema.notifications)
    .set({ body })
    .where(
      and(
        eq(schema.notifications.schoolId, input.schoolId),
        eq(schema.notifications.type, MAIL_LIMIT_NOTIFICATION_TYPE),
        gte(schema.notifications.createdAt, startOfUtcDay(now)),
      ),
    )
    .returning({ id: schema.notifications.id });
  if (updated.length > 0) return;
  const owners = await db
    .select({ schoolAccountId: schema.memberships.schoolAccountId })
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.schoolId, input.schoolId),
        eq(schema.memberships.isOwner, true),
      ),
    );
  for (const owner of owners) {
    if (!owner.schoolAccountId) continue;
    await createAdminNotification(
      db,
      { schoolId: input.schoolId, schoolAccountId: owner.schoolAccountId },
      {
        type: MAIL_LIMIT_NOTIFICATION_TYPE,
        title: "Some emails were held back today",
        body,
        href: "/account/billing",
        email: HELD_MAIL_NOTICE_EMAIL,
      },
      clock,
    );
  }
}
