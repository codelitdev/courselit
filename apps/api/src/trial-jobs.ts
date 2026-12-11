/**
 * The trial jobs. Trial end: ends access for free trials that were cancelled
 * (by the learner, or already at the provider) once their end has passed
 * without a payment, and tells the learner. Trial reminder: emails the
 * learner 3 days before a running trial ends. See "Jobs" in
 * docs/trial-period-during-checkouts.md.
 */
import type { Clock } from "@codelitdev/platform";
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import { revokeStorefrontAccess } from "./commerce.js";
import { revokeCommunityAccess } from "./community-commerce.js";
import * as schema from "./db/schema/index.js";
import {
  queueTrialEndedEmail,
  queueTrialReminderEmail,
  SHORT_TRIAL_DAYS,
} from "./purchase-notifications.js";
import { reportError } from "./telemetry.js";
import type { AppDb } from "./types.js";

type Logger = { warn: (context: object, message: string) => void };

/**
 * Unconverted trials past their end that were cancelled before it, whose access (held by
 * this checkout) is still active. The first conditions match the partial
 * `*_unconverted_trial_idx` index on `trial_ends_at`.
 */
function dueTrialWhere(
  subscriptions:
    | typeof schema.storefrontSubscriptions
    | typeof schema.communitySubscriptions,
  attempts:
    | typeof schema.storefrontCheckoutAttempts
    | typeof schema.communityCheckoutAttempts,
  now: Date,
) {
  return and(
    isNotNull(subscriptions.trialEndsAt),
    isNull(subscriptions.trialConvertedAt),
    lte(subscriptions.trialEndsAt, now),
    // The learner cancelled before the trial end, or the provider already
    // ended it. A `cancelAt` after the trial end (a cancel at a later period
    // end) leaves the trial to convert.
    or(
      and(
        isNotNull(subscriptions.cancelAt),
        lte(subscriptions.cancelAt, subscriptions.trialEndsAt),
      ),
      inArray(subscriptions.status, ["cancelled", "expired"]),
    ),
    eq(schema.learnerMemberships.status, "active"),
    // A later checkout that took over the membership owns that access.
    eq(schema.learnerMemberships.sessionId, attempts.publicId),
  );
}

/**
 * Ends one product trial, if it is still due. The subscription row is locked
 * (skipping one another worker holds), so each trial ends once; the email's
 * claim makes it go out once. The provider subscription is already cancelled
 * or set to cancel, so it isn't touched.
 */
async function endProductTrial(
  db: AppDb,
  subscriptionId: string,
  clock: Clock,
): Promise<boolean> {
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as AppDb;
    const [row] = await tx
      .select({ attempt: schema.storefrontCheckoutAttempts })
      .from(schema.storefrontSubscriptions)
      .innerJoin(
        schema.storefrontCheckoutAttempts,
        eq(
          schema.storefrontCheckoutAttempts.id,
          schema.storefrontSubscriptions.checkoutId,
        ),
      )
      .innerJoin(
        schema.learnerMemberships,
        eq(
          schema.learnerMemberships.id,
          schema.storefrontCheckoutAttempts.membershipId,
        ),
      )
      .where(
        and(
          eq(schema.storefrontSubscriptions.id, subscriptionId),
          dueTrialWhere(
            schema.storefrontSubscriptions,
            schema.storefrontCheckoutAttempts,
            clock.now(),
          ),
        ),
      )
      .limit(1)
      .for("update", { of: schema.storefrontSubscriptions, skipLocked: true });
    if (!row) return false;
    await revokeStorefrontAccess(tx, row.attempt, clock, "expired", {
      cancelSubscription: false,
    });
    await sendTrialEnded(tx, "product", subscriptionId, clock);
    return true;
  });
}

async function endCommunityTrial(
  db: AppDb,
  subscriptionId: string,
  clock: Clock,
): Promise<boolean> {
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as AppDb;
    const [row] = await tx
      .select({
        attempt: schema.communityCheckoutAttempts,
        plan: schema.storefrontPlans,
      })
      .from(schema.communitySubscriptions)
      .innerJoin(
        schema.communityCheckoutAttempts,
        eq(
          schema.communityCheckoutAttempts.id,
          schema.communitySubscriptions.checkoutId,
        ),
      )
      .innerJoin(
        schema.storefrontPlans,
        eq(schema.storefrontPlans.id, schema.communityCheckoutAttempts.planId),
      )
      .innerJoin(
        schema.learnerMemberships,
        eq(schema.learnerMemberships.id, schema.communityCheckoutAttempts.membershipId),
      )
      .where(
        and(
          eq(schema.communitySubscriptions.id, subscriptionId),
          dueTrialWhere(
            schema.communitySubscriptions,
            schema.communityCheckoutAttempts,
            clock.now(),
          ),
        ),
      )
      .limit(1)
      .for("update", { of: schema.communitySubscriptions, skipLocked: true });
    if (!row) return false;
    await revokeCommunityAccess(tx, row.attempt, row.plan, clock, "expired", {
      cancelSubscription: false,
    });
    await sendTrialEnded(tx, "community", subscriptionId, clock);
    return true;
  });
}

/**
 * Queues the "trial ended" email with the access change, so it can't be lost
 * between them. A savepoint keeps an email failure from undoing the revoke.
 */
async function sendTrialEnded(
  tx: AppDb,
  resourceType: "product" | "community",
  subscriptionId: string,
  clock: Clock,
) {
  try {
    await tx.transaction(async (savepoint) => {
      await queueTrialEndedEmail(
        savepoint as unknown as AppDb,
        { resourceType, subscriptionId },
        clock,
      );
    });
  } catch (error) {
    reportError(error, "commerce.trial_ended_notification");
  }
}

/**
 * Ends access for every due trial, products and communities alike, and sends
 * each learner the "trial ended" email. Safe to run from several workers at
 * once. Returns how many trials it ended.
 */
export async function processTrialEnds(
  db: AppDb,
  clock: Clock,
  options: { limit?: number; logger?: Logger } = {},
): Promise<number> {
  const limit = options.limit ?? 100;
  const now = clock.now();
  const products = await db
    .select({ id: schema.storefrontSubscriptions.id })
    .from(schema.storefrontSubscriptions)
    .innerJoin(
      schema.storefrontCheckoutAttempts,
      eq(
        schema.storefrontCheckoutAttempts.id,
        schema.storefrontSubscriptions.checkoutId,
      ),
    )
    .innerJoin(
      schema.learnerMemberships,
      eq(schema.learnerMemberships.id, schema.storefrontCheckoutAttempts.membershipId),
    )
    .where(
      dueTrialWhere(
        schema.storefrontSubscriptions,
        schema.storefrontCheckoutAttempts,
        now,
      ),
    )
    .orderBy(asc(schema.storefrontSubscriptions.trialEndsAt))
    .limit(limit);
  const communities = await db
    .select({ id: schema.communitySubscriptions.id })
    .from(schema.communitySubscriptions)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communitySubscriptions.checkoutId),
    )
    .innerJoin(
      schema.learnerMemberships,
      eq(schema.learnerMemberships.id, schema.communityCheckoutAttempts.membershipId),
    )
    .where(
      dueTrialWhere(
        schema.communitySubscriptions,
        schema.communityCheckoutAttempts,
        now,
      ),
    )
    .orderBy(asc(schema.communitySubscriptions.trialEndsAt))
    .limit(limit);

  let ended = 0;
  const run = async (
    resourceType: "product" | "community",
    subscriptionId: string,
    end: (db: AppDb, id: string, clock: Clock) => Promise<boolean>,
  ) => {
    try {
      if (await end(db, subscriptionId, clock)) ended += 1;
    } catch (error) {
      // One bad row must not hold up the rest; it is retried next run.
      options.logger?.warn(
        {
          resourceType,
          subscriptionId,
          error: error instanceof Error ? error.message : String(error),
        },
        "trial end failed",
      );
      reportError(error, "commerce.trial_end");
    }
  };
  for (const { id } of products) await run("product", id, endProductTrial);
  for (const { id } of communities) await run("community", id, endCommunityTrial);
  return ended;
}

/** How long before a trial's end its reminder goes out. */
export const TRIAL_REMINDER_LEAD_MS = 3 * 86_400_000;

/**
 * Running, unconverted trials longer than `SHORT_TRIAL_DAYS` that end within
 * the reminder lead time and haven't had their reminder. Not for trials the
 * learner cancelled before the end (no charge is coming) or that the provider
 * already ended, and only while this checkout's access is active.
 */
function dueReminderWhere(
  subscriptions:
    | typeof schema.storefrontSubscriptions
    | typeof schema.communitySubscriptions,
  attempts:
    | typeof schema.storefrontCheckoutAttempts
    | typeof schema.communityCheckoutAttempts,
  now: Date,
) {
  return and(
    isNotNull(subscriptions.trialEndsAt),
    isNull(subscriptions.trialConvertedAt),
    isNull(subscriptions.trialReminderSentAt),
    gt(subscriptions.trialEndsAt, now),
    lte(subscriptions.trialEndsAt, new Date(now.getTime() + TRIAL_REMINDER_LEAD_MS)),
    eq(subscriptions.status, "active"),
    // A cancel at a later period end still converts first, so it gets one.
    or(isNull(subscriptions.cancelAt), gt(subscriptions.cancelAt, subscriptions.trialEndsAt)),
    gt(attempts.trialDays, SHORT_TRIAL_DAYS),
    eq(schema.learnerMemberships.status, "active"),
    eq(schema.learnerMemberships.sessionId, attempts.publicId),
  );
}

type ReminderTables = {
  subscriptions:
    | typeof schema.storefrontSubscriptions
    | typeof schema.communitySubscriptions;
  attempts:
    | typeof schema.storefrontCheckoutAttempts
    | typeof schema.communityCheckoutAttempts;
};

function reminderTables(resourceType: "product" | "community"): ReminderTables {
  return resourceType === "product"
    ? {
        subscriptions: schema.storefrontSubscriptions,
        attempts: schema.storefrontCheckoutAttempts,
      }
    : {
        subscriptions: schema.communitySubscriptions,
        attempts: schema.communityCheckoutAttempts,
      };
}

/** The ids of subscriptions whose reminder is due, earliest end first. */
async function dueReminders(
  db: AppDb,
  resourceType: "product" | "community",
  now: Date,
  limit: number,
): Promise<string[]> {
  const { subscriptions, attempts } = reminderTables(resourceType);
  const rows = await db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .innerJoin(attempts, eq(attempts.id, subscriptions.checkoutId))
    .innerJoin(
      schema.learnerMemberships,
      eq(schema.learnerMemberships.id, attempts.membershipId),
    )
    .where(dueReminderWhere(subscriptions, attempts, now))
    .orderBy(asc(subscriptions.trialEndsAt))
    .limit(limit);
  return rows.map((row) => row.id);
}

/**
 * Sends one trial's reminder, if it is still due. The row is locked (skipping
 * one another worker holds) and `trial_reminder_sent_at` is set in the same
 * transaction that queues the email, guarded on it still being null, so the
 * reminder goes out once however many workers run. An email that fails to
 * queue rolls the claim back, and the next run retries it.
 */
async function sendTrialReminder(
  db: AppDb,
  resourceType: "product" | "community",
  subscriptionId: string,
  clock: Clock,
): Promise<boolean> {
  const { subscriptions, attempts } = reminderTables(resourceType);
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as AppDb;
    const now = clock.now();
    const [row] = await tx
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .innerJoin(attempts, eq(attempts.id, subscriptions.checkoutId))
      .innerJoin(
        schema.learnerMemberships,
        eq(schema.learnerMemberships.id, attempts.membershipId),
      )
      .where(and(eq(subscriptions.id, subscriptionId), dueReminderWhere(subscriptions, attempts, now)))
      .limit(1)
      .for("update", { of: subscriptions, skipLocked: true });
    if (!row) return false;
    const claimed = await tx
      .update(subscriptions)
      .set({ trialReminderSentAt: now })
      .where(and(eq(subscriptions.id, subscriptionId), isNull(subscriptions.trialReminderSentAt)))
      .returning({ id: subscriptions.id });
    if (!claimed[0]) return false;
    await queueTrialReminderEmail(tx, { resourceType, subscriptionId }, clock);
    return true;
  });
}

/**
 * Emails every learner whose free trial ends within the next 3 days, products
 * and communities alike, once per trial. Safe to run from several workers at
 * once. Returns how many reminders it claimed.
 */
export async function processTrialReminders(
  db: AppDb,
  clock: Clock,
  options: { limit?: number; logger?: Logger } = {},
): Promise<number> {
  const limit = options.limit ?? 100;
  const now = clock.now();
  let sent = 0;
  for (const resourceType of ["product", "community"] as const) {
    for (const subscriptionId of await dueReminders(db, resourceType, now, limit)) {
      try {
        if (await sendTrialReminder(db, resourceType, subscriptionId, clock)) sent += 1;
      } catch (error) {
        // One bad row must not hold up the rest; it is retried next run.
        options.logger?.warn(
          {
            resourceType,
            subscriptionId,
            error: error instanceof Error ? error.message : String(error),
          },
          "trial reminder failed",
        );
        reportError(error, "commerce.trial_reminder");
      }
    }
  }
  return sent;
}
