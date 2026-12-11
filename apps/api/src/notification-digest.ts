import { type Clock, uuidv7 } from "@codelitdev/platform";
import { and, asc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Logger } from "pino";
import * as schema from "./db/schema/index.js";
import { learnerEmailOffTypes } from "./notification-email-policy.js";
import {
  notificationCapRemaining,
  queueNotificationDigestEmail,
} from "./school-emails.js";
import type { AppDb } from "./types.js";

/**
 * Daily digests of community notification emails.
 *
 * A learner picks `instant` (one email per activity, the default) or `daily`.
 * Digest emails have the last share of the school's daily notification cap
 * to themselves (notification-email-policy.ts), so busy days of new posts
 * never starve them.
 * With `daily`, a community notification whose email is on is stored as a
 * digest item instead of being emailed. The worker's digest pass then sends
 * each learner whose last digest is about a day old one email listing their
 * waiting items, and stamps the items with that digest's id.
 */
export type EmailDelivery = "instant" | "daily";

/**
 * Activity that can wait for the digest. Membership decisions are about the
 * learner's own access, so they are always emailed straight away.
 */
export const DIGEST_NOTIFICATION_TYPES: ReadonlySet<string> = new Set([
  "community_post_created",
  "community_post_liked",
  "community_comment",
  "community_comment_liked",
  "community_reply",
  "community_reply_liked",
  "community_thread_activity",
  "community_mention",
  "community_challenge_completed",
  // Direct messages are throttled per conversation too (community-direct-messages.ts).
  "community_direct_message",
]);

/** How often the worker looks for due digests. */
export const DIGEST_PASS_INTERVAL_MS = 60 * 60 * 1000;

/**
 * How old the last digest must be before the next goes out: a day, less one
 * pass, so that an hourly pass keeps the digest at the same time of day
 * instead of slipping an hour later each day.
 */
export const DIGEST_DUE_AFTER_MS = 24 * 60 * 60 * 1000 - DIGEST_PASS_INTERVAL_MS;

/** Learners handled per query in one pass. */
const DIGEST_BATCH_SIZE = 200;

type Target = { schoolId: string; schoolAccountId: string };

/** Whether a notification is held for the digest instead of emailed now. */
export function holdsForDigest(type: string, delivery: EmailDelivery): boolean {
  return delivery === "daily" && DIGEST_NOTIFICATION_TYPES.has(type);
}

/** Whether a learner whose last digest went out at `lastDigestAt` is due one. */
export function isDigestDue(lastDigestAt: Date | null, now: Date): boolean {
  return !lastDigestAt || now.getTime() - lastDigestAt.getTime() >= DIGEST_DUE_AFTER_MS;
}

/**
 * Splits waiting items into those the digest lists and those it drops because
 * the learner has since turned that activity's email off. Both are taken by
 * the digest, so dropped items never come back.
 */
export function partitionDigestItems<T extends { type: string }>(
  items: readonly T[],
  emailOffTypes: ReadonlySet<string>,
): { included: T[]; dropped: T[] } {
  const included: T[] = [];
  const dropped: T[] = [];
  for (const item of items) {
    (emailOffTypes.has(item.type) ? dropped : included).push(item);
  }
  return { included, dropped };
}

export async function learnerEmailDelivery(
  db: AppDb,
  target: Target,
): Promise<EmailDelivery> {
  const [row] = await db
    .select({ emailDelivery: schema.learnerNotificationSettings.emailDelivery })
    .from(schema.learnerNotificationSettings)
    .where(
      and(
        eq(schema.learnerNotificationSettings.schoolId, target.schoolId),
        eq(schema.learnerNotificationSettings.schoolAccountId, target.schoolAccountId),
      ),
    )
    .limit(1);
  return row?.emailDelivery === "daily" ? "daily" : "instant";
}

export async function getLearnerNotificationSettings(
  db: AppDb,
  target: Target,
): Promise<{ emailDelivery: EmailDelivery }> {
  return { emailDelivery: await learnerEmailDelivery(db, target) };
}

/**
 * Saves the learner's choice. Choosing the digest starts its clock, so the
 * first digest goes out a day later. Going back to instant clears the clock,
 * so items still waiting go out in the next pass instead of a day later.
 */
export async function updateLearnerNotificationSettings(
  db: AppDb,
  target: Target,
  emailDelivery: EmailDelivery,
  clock: Clock,
): Promise<{ emailDelivery: EmailDelivery }> {
  const now = clock.now();
  const table = schema.learnerNotificationSettings;
  await db
    .insert(table)
    .values({
      id: uuidv7(clock),
      schoolId: target.schoolId,
      schoolAccountId: target.schoolAccountId,
      emailDelivery,
      lastDigestAt: emailDelivery === "daily" ? now : null,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [table.schoolId, table.schoolAccountId],
      set: {
        emailDelivery,
        lastDigestAt:
          emailDelivery === "daily"
            ? sql`CASE WHEN ${table.emailDelivery} = 'daily' THEN coalesce(${table.lastDigestAt}, ${now.toISOString()}::timestamptz) ELSE ${now.toISOString()}::timestamptz END`
            : null,
        updatedAt: now,
      },
    });
  return { emailDelivery };
}

/** Holds a notification for the learner's next digest. */
export async function holdNotificationForDigest(
  db: AppDb,
  target: Target,
  notification: {
    notificationId: string;
    type: string;
    title: string;
    body: string;
    href: string | null;
    detail?: string | null;
  },
  clock: Clock,
): Promise<void> {
  await db.insert(schema.learnerNotificationDigestItems).values({
    id: uuidv7(clock),
    schoolId: target.schoolId,
    schoolAccountId: target.schoolAccountId,
    notificationId: notification.notificationId,
    type: notification.type,
    title: notification.title,
    body: notification.body,
    href: notification.href,
    detail: notification.detail ?? null,
    createdAt: clock.now(),
    digestId: null,
    digestedAt: null,
    included: null,
  });
}

/** `held`: the email couldn't be queued (the school's daily notification
 * cap); the items keep waiting for a later pass. */
export type DigestOutcome = "sent" | "empty" | "not_due" | "busy" | "held";

/**
 * How long an item waits for a digest before it is left out. Items wait
 * while the school's notification cap holds digests back; past this they
 * are taken without being emailed, so they never pile up.
 */
export const DIGEST_ITEM_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Sends one learner's digest if it is due, in a single transaction: lock the
 * learner's settings row (skipping it when another worker holds it), check
 * the digest is still due, take every waiting item, queue the email and move
 * the clock. A second worker, or a rerun, finds the items taken and the
 * clock moved, so nothing is sent twice; a failure, or an email the daily
 * cap holds back, leaves the items waiting, so nothing is lost.
 */
export async function sendLearnerDigest(
  db: AppDb,
  target: Target,
  clock: Clock,
): Promise<DigestOutcome> {
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as AppDb;
    const now = clock.now();
    const settingsTable = schema.learnerNotificationSettings;
    // Items are only held for learners with settings, but a missing row must
    // not strand them: create one to lock.
    await tx
      .insert(settingsTable)
      .values({
        id: uuidv7(clock),
        schoolId: target.schoolId,
        schoolAccountId: target.schoolAccountId,
        emailDelivery: "instant",
        lastDigestAt: null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();
    const [settings] = await tx
      .select({ id: settingsTable.id, lastDigestAt: settingsTable.lastDigestAt })
      .from(settingsTable)
      .where(
        and(
          eq(settingsTable.schoolId, target.schoolId),
          eq(settingsTable.schoolAccountId, target.schoolAccountId),
        ),
      )
      .for("update", { skipLocked: true })
      .limit(1);
    if (!settings) return "busy";
    if (!isDigestDue(settings.lastDigestAt, now)) return "not_due";

    const itemsTable = schema.learnerNotificationDigestItems;
    const items = await tx
      .select()
      .from(itemsTable)
      .where(
        and(
          eq(itemsTable.schoolId, target.schoolId),
          eq(itemsTable.schoolAccountId, target.schoolAccountId),
          isNull(itemsTable.digestId),
        ),
      )
      .orderBy(asc(itemsTable.createdAt), asc(itemsTable.id))
      .for("update");
    if (items.length === 0) return "empty";

    const preferenceRows = await tx
      .select({
        type: schema.learnerNotificationPreferences.type,
        emailEnabled: schema.learnerNotificationPreferences.emailEnabled,
      })
      .from(schema.learnerNotificationPreferences)
      .where(
        and(
          eq(schema.learnerNotificationPreferences.schoolId, target.schoolId),
          eq(
            schema.learnerNotificationPreferences.schoolAccountId,
            target.schoolAccountId,
          ),
        ),
      );
    // Off explicitly, or off by default and never turned on.
    const { included, dropped } = partitionDigestItems(
      items,
      learnerEmailOffTypes(preferenceRows),
    );
    const digestId = uuidv7(clock);
    const stamp = async (ids: string[], wasIncluded: boolean) => {
      if (ids.length === 0) return;
      await tx
        .update(itemsTable)
        .set({ digestId, digestedAt: now, included: wasIncluded })
        .where(inArray(itemsTable.id, ids));
    };
    // Items the learner turned email off for are taken either way.
    await stamp(
      dropped.map((item) => item.id),
      false,
    );
    if (included.length === 0) return "empty";

    // Too old to be worth emailing: taken without being listed, so a learner
    // held back by the cap for days gets a digest of recent activity, not a
    // backlog. They stay in the app.
    const staleBefore = now.getTime() - DIGEST_ITEM_MAX_AGE_MS;
    const stale = included.filter((item) => item.createdAt.getTime() < staleBefore);
    const fresh = included.filter((item) => item.createdAt.getTime() >= staleBefore);
    if (fresh.length === 0) {
      await stamp(
        stale.map((item) => item.id),
        false,
      );
      return "empty";
    }

    // Items are only taken once the email is queued. Over the school's daily
    // notification cap the email is skipped, so they stay waiting and roll
    // into the next pass, and the clock stays put so that pass tries again.
    const queued = await queueNotificationDigestEmail(
      tx,
      { ...target, digestId, items: fresh },
      clock,
    );
    if (queued === "skipped" || queued === "deferred") return "held";
    // Undeliverable (the account is being deleted, or the school has no
    // site): taken without an email, as no later pass could send one.
    await stamp(
      fresh.map((item) => item.id),
      queued === "queued",
    );
    await stamp(
      stale.map((item) => item.id),
      false,
    );
    await tx
      .update(settingsTable)
      .set({ lastDigestAt: now, updatedAt: now })
      .where(eq(settingsTable.id, settings.id));
    return queued === "queued" ? "sent" : "empty";
  });
}

/**
 * One digest pass: every learner with waiting items whose digest is due gets
 * one email. Safe to run on several workers at once.
 */
export async function processNotificationDigests(
  db: AppDb,
  clock: Clock,
  options: { logger?: Pick<Logger, "error" | "info">; batchSize?: number } = {},
): Promise<{ sent: number; held: number }> {
  const batchSize = options.batchSize ?? DIGEST_BATCH_SIZE;
  const cutoff = new Date(clock.now().getTime() - DIGEST_DUE_AFTER_MS);
  const items = schema.learnerNotificationDigestItems;
  const settings = schema.learnerNotificationSettings;
  let sent = 0;
  let held = 0;
  // Schools whose daily notification cap has no room left for digests: their
  // other learners would be held too, so they wait for the next pass. A school
  // is only skipped once its cap is actually used up, not because one of its
  // digests was held back.
  const capped = new Set<string>();
  const exhausted = async (schoolId: string) =>
    (await notificationCapRemaining(db, schoolId, "digest", clock.now())) === 0;
  // Walks learners in id order, so a busy or failing one is not picked again
  // in this pass and the loop ends.
  let after: string | null = null;
  for (;;) {
    const due = await db
      .selectDistinct({
        schoolId: items.schoolId,
        schoolAccountId: items.schoolAccountId,
      })
      .from(items)
      .leftJoin(
        settings,
        and(
          eq(settings.schoolId, items.schoolId),
          eq(settings.schoolAccountId, items.schoolAccountId),
        ),
      )
      .where(
        and(
          isNull(items.digestId),
          or(isNull(settings.lastDigestAt), lte(settings.lastDigestAt, cutoff)),
          after ? gt(items.schoolAccountId, after) : undefined,
        ),
      )
      .orderBy(asc(items.schoolAccountId))
      .limit(batchSize);
    if (due.length === 0) break;
    for (const target of due) {
      after = target.schoolAccountId;
      if (capped.has(target.schoolId)) {
        held += 1;
        continue;
      }
      try {
        const outcome = await sendLearnerDigest(db, target, clock);
        if (outcome === "sent") sent += 1;
        if (outcome === "held") {
          held += 1;
          if (await exhausted(target.schoolId)) capped.add(target.schoolId);
        }
      } catch (error) {
        options.logger?.error(
          {
            schoolId: target.schoolId,
            error: error instanceof Error ? error.message : String(error),
          },
          "notification digest failed",
        );
      }
    }
    if (due.length < batchSize) break;
  }
  return { sent, held };
}
