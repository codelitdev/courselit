import { randomUUID } from "node:crypto";
import {
  MARKETING_PREFERENCE_WORDING,
  type MarketingPreference,
} from "@courselit/api-contract";
import {
  type Clock,
  createPlatformError,
  type PlatformError,
} from "@codelitdev/platform";
import type { Observability } from "@codelitdev/observability";
import { and, asc, eq, gt, ne, sql } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { rateLimitedError, windowRetryAfterSeconds } from "./rate-limit-retry.js";
import {
  createSendLitContact,
  type FetchLike,
  getSendLitContact,
  SendLitApiError,
  type SendLitConfig,
  type SendLitContact,
  updateSendLitContact,
} from "./sendlit-client.js";
import { MAIL_STREAM_KEY_ENV } from "./system-mail.js";
import type { AppDb } from "./types.js";

/**
 * CourseLit's own product news for people who use the dashboard. They opt in
 * themselves and become contacts of a mailing team CourseLit owns, with their
 * billing status. Contacts never come from the `user` table on their own: it
 * also holds learners and unverified addresses that schools added.
 */

const MARKETING_KEY_ENV = "SENDLIT_PLATFORM_MARKETING_TEAM_API_KEY";
export const PLATFORM_MARKETING_INTERVAL_MS = 5 * 60_000;
export const MARKETING_CHANGES_PER_HOUR = 10;
const HOUR = 60 * 60_000;

type Environment = Record<string, string | undefined>;
type Logger = Observability["logger"];
type MarketingDeps = {
  db: AppDb;
  clock: Clock;
  billingMode: "cloud" | "oss";
  config: SendLitConfig;
  logger?: Logger;
  env?: Environment;
  fetcher?: FetchLike;
};
type MarketingFields = { billing_status: BillingStatus; plan: string };
type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

/**
 * A spam complaint blocks an address for its whole team, so news sent from the
 * team of the system mail could cost someone their sign-in codes.
 */
function marketingKeyIsReused(env: Environment): boolean {
  const key = env[MARKETING_KEY_ENV]?.trim();
  return (
    Boolean(key) &&
    ["SENDLIT_PLATFORM_TEAM_API_KEY", ...Object.values(MAIL_STREAM_KEY_ENV)].some(
      (name) => env[name]?.trim() === key,
    )
  );
}

/** The marketing team's key, or null when this installation sends no news. */
export function platformMarketingKey(
  billingMode: "cloud" | "oss",
  env: Environment = process.env,
): string | null {
  if (billingMode !== "cloud" || marketingKeyIsReused(env)) return null;
  return env[MARKETING_KEY_ENV]?.trim() || null;
}

export function warnReusedMarketingKey(
  logger: Pick<Logger, "error">,
  env: Environment = process.env,
): void {
  if (!marketingKeyIsReused(env)) return;
  logger.error(
    { setting: MARKETING_KEY_ENV },
    "product news is off: its team key also sends system mail, give it a team of its own",
  );
}

// Worst to best.
const BILLING_STATUSES = ["none", "cancelled", "trialing", "paying"] as const;
type BillingStatus = (typeof BILLING_STATUSES)[number];
const PLANS = ["none", "pro", "business"];

function schoolFields(lastPlan: unknown): MarketingFields {
  const plan = (lastPlan ?? {}) as { kind?: string; plan?: string; reason?: string };
  // Trials cached before checkout trials have no plan; they ran on Business.
  if (plan.kind === "trial")
    return { billing_status: "trialing", plan: plan.plan ?? "business" };
  if (plan.kind === "paid")
    return { billing_status: "paying", plan: plan.plan ?? "none" };
  if (plan.kind === "none" && plan.reason === "expired")
    return { billing_status: "cancelled", plan: "none" };
  return { billing_status: "none", plan: "none" };
}

/** The contact fields of someone who owns schools with these `last_plan`s. */
export function marketingFields(
  lastPlans: readonly unknown[],
  previousStatus?: string,
): MarketingFields {
  if (lastPlans.length === 0) {
    const status = previousStatus === "cancelled" ? "cancelled" : "none";
    return { billing_status: status, plan: "none" };
  }
  const rank = (fields: MarketingFields) =>
    BILLING_STATUSES.indexOf(fields.billing_status) * PLANS.length +
    PLANS.indexOf(fields.plan);
  return lastPlans.map(schoolFields).reduce((a, b) => (rank(b) > rank(a) ? b : a));
}

export function marketingContactName(name: string): string {
  return name
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ")
    .trim()
    .slice(0, 100)
    .trim();
}

async function ownedPlans(db: AppDb, userId: string): Promise<unknown[]> {
  const rows = await db
    .select({ lastPlan: schema.schools.lastPlan })
    .from(schema.memberships)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.memberships.schoolAccountId),
    )
    .innerJoin(schema.schools, eq(schema.schools.id, schema.memberships.schoolId))
    .where(
      and(
        eq(schema.schoolAccounts.userId, userId),
        eq(schema.memberships.isOwner, true),
        ne(schema.schools.status, "deleted"),
      ),
    );
  return rows.map((row) => row.lastPlan);
}

async function findUser(db: AppDb, userId: string) {
  const [user] = await db
    .select({
      email: schema.user.email,
      name: schema.user.name,
      emailVerified: schema.user.emailVerified,
    })
    .from(schema.user)
    .where(eq(schema.user.id, userId))
    .limit(1);
  return user;
}

async function findRow(db: AppDb, userId: string) {
  const [row] = await db
    .select()
    .from(schema.platformMarketingContacts)
    .where(eq(schema.platformMarketingContacts.userId, userId))
    .limit(1);
  return row;
}

/** Runs one person's changes one at a time, across requests and workers. */
function withPersonLock<T>(
  db: AppDb,
  userId: string,
  run: (tx: AppDb) => Promise<T>,
): Promise<T> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as AppDb;
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`platform-marketing:${userId}`}))`,
    );
    return run(tx);
  });
}

/** The contact, or null when it no longer exists. */
async function readContact(
  key: string,
  contactId: string,
  options: { config: SendLitConfig; fetcher?: FetchLike },
): Promise<SendLitContact | null> {
  try {
    return await getSendLitContact(key, contactId, options);
  } catch (error) {
    if (error instanceof SendLitApiError && error.status === 404) return null;
    throw error;
  }
}

const logFields = (userId: string, error: unknown) => ({
  user_id: userId,
  status: error instanceof SendLitApiError ? error.status : undefined,
  code: error instanceof SendLitApiError ? error.code : undefined,
  error: error instanceof Error ? error.name : "unknown",
});

const OFF: MarketingPreference = {
  available: false,
  answered: false,
  subscribed: false,
};

export async function getMarketingPreference(
  deps: MarketingDeps,
  userId: string,
): Promise<MarketingPreference> {
  const key = platformMarketingKey(deps.billingMode, deps.env);
  if (!key || !(await findUser(deps.db, userId))?.emailVerified) return OFF;
  const row = await findRow(deps.db, userId);
  let subscribed = row?.subscribed ?? false;
  if (row?.sendlitContactId) {
    try {
      const contact = await readContact(key, row.sendlitContactId, deps);
      subscribed = contact?.subscribed ?? false;
    } catch (error) {
      deps.logger?.warn(logFields(userId, error), "could not read a news subscription");
    }
  }
  return { available: true, answered: Boolean(row), subscribed };
}

/** Counts a change in `verification`, like the sign-in code limits do. */
async function changeRefusal(
  db: AppDb,
  userId: string,
  now: Date,
): Promise<PlatformError | null> {
  const id = randomUUID();
  const identifier = `marketing-preference:${userId}`;
  // Added before counting, so requests sent at the same time all see each other.
  await db.insert(schema.verification).values({
    id,
    identifier,
    value: "1",
    expiresAt: new Date(now.getTime() + HOUR),
    createdAt: now,
    updatedAt: now,
  });
  const counted = await db
    .select({ id: schema.verification.id, createdAt: schema.verification.createdAt })
    .from(schema.verification)
    .where(
      and(
        eq(schema.verification.identifier, identifier),
        gt(schema.verification.expiresAt, now),
      ),
    )
    .orderBy(asc(schema.verification.createdAt));
  if (counted.length <= MARKETING_CHANGES_PER_HOUR) return null;
  await db.delete(schema.verification).where(eq(schema.verification.id, id));
  return rateLimitedError(
    "marketing_preference_limit",
    windowRetryAfterSeconds(
      counted.filter((row) => row.id !== id).map((row) => new Date(row.createdAt)),
      MARKETING_CHANGES_PER_HOUR,
      HOUR,
      now,
    ),
  );
}

async function subscribe(
  key: string,
  deps: MarketingDeps,
  user: { email: string; name: string },
  contactId: string | null | undefined,
  fields: MarketingFields,
): Promise<SendLitContact> {
  const consent = {
    source: "courselit-dashboard",
    wording: MARKETING_PREFERENCE_WORDING,
    actor: "contact" as const,
  };
  const name = marketingContactName(user.name);
  const contact =
    (contactId ? await readContact(key, contactId, deps) : null) ??
    // Returns the contact unchanged when the address already has one.
    (await createSendLitContact(
      key,
      { email: user.email, ...(name ? { name } : {}), customFields: fields, consent },
      deps,
    ));
  const current = contact.customFields ?? {};
  if (
    contact.subscribed &&
    current.billing_status === fields.billing_status &&
    current.plan === fields.plan
  ) {
    return contact;
  }
  return updateSendLitContact(
    key,
    contact.contactId,
    {
      customFields: { ...current, ...fields },
      ...(contact.subscribed ? {} : { subscribed: true, consent }),
    },
    deps,
  );
}

async function unsubscribe(key: string, deps: MarketingDeps, contactId: string) {
  try {
    await updateSendLitContact(
      key,
      contactId,
      {
        subscribed: false,
        consent: { source: "courselit-dashboard", actor: "contact" },
      },
      deps,
    );
  } catch (error) {
    // Already gone: there is nobody left to unsubscribe.
    if (!(error instanceof SendLitApiError && error.status === 404)) throw error;
  }
}

const NOT_SAVED = "could not save a news subscription";

/** Saves the signed-in person's own answer. Nothing is saved when it fails. */
export async function updateMarketingPreference(
  deps: MarketingDeps,
  userId: string,
  subscribed: boolean,
): Promise<Result<MarketingPreference>> {
  const conflict = (reason: string) =>
    createPlatformError("conflict", { safeDetails: { reason } });
  // The setup wizard doesn't tell the person, so every failure must be logged.
  const refuse = (reason: string, error = conflict(reason)) => {
    deps.logger?.warn({ user_id: userId, reason }, NOT_SAVED);
    return { ok: false as const, error };
  };
  const key = platformMarketingKey(deps.billingMode, deps.env);
  if (!key) return refuse("marketing_not_available");
  const user = await findUser(deps.db, userId);
  if (!user?.emailVerified) return refuse("email_not_verified");
  const limited = await changeRefusal(deps.db, userId, deps.clock.now());
  if (limited) return refuse("too_many_changes", limited);
  try {
    return await withPersonLock(deps.db, userId, async (tx) => {
      const row = await findRow(tx, userId);
      const answer: typeof schema.platformMarketingContacts.$inferInsert = {
        userId,
        subscribed: false,
        answeredAt: deps.clock.now(),
      };
      if (subscribed) {
        const fields = marketingFields(
          await ownedPlans(tx, userId),
          row?.billingStatus,
        );
        const contact = await subscribe(key, deps, user, row?.sendlitContactId, fields);
        // Stays false for an address that is blocked after a spam complaint.
        answer.subscribed = contact.subscribed;
        answer.sendlitContactId = contact.contactId;
        answer.billingStatus = fields.billing_status;
        answer.plan = fields.plan;
      } else if (row?.sendlitContactId) {
        await unsubscribe(key, deps, row.sendlitContactId);
      }
      const { userId: _, ...changes } = answer;
      await tx
        .insert(schema.platformMarketingContacts)
        .values(answer)
        .onConflictDoUpdate({
          target: schema.platformMarketingContacts.userId,
          set: changes,
        });
      return {
        ok: true as const,
        value: { available: true, answered: true, subscribed: answer.subscribed },
      };
    });
  } catch (error) {
    if (!(error instanceof SendLitApiError)) throw error;
    deps.logger?.error(logFields(userId, error), NOT_SAVED);
    return { ok: false, error: conflict("mail_unavailable") };
  }
}

/**
 * Sends the billing status and plan of subscribed people whose values changed.
 * It never sends `subscribed`, so it can't undo an unsubscribe. A failure is
 * tried again on the next run.
 */
export async function syncPlatformMarketing(
  deps: MarketingDeps,
): Promise<{ updated: number }> {
  const key = platformMarketingKey(deps.billingMode, deps.env);
  if (!key) return { updated: 0 };
  const table = schema.platformMarketingContacts;
  // The join skips people whose login is gone.
  const people = await deps.db
    .select({ userId: table.userId })
    .from(table)
    .innerJoin(schema.user, eq(schema.user.id, table.userId))
    .where(eq(table.subscribed, true));
  let updated = 0;
  for (const { userId } of people) {
    try {
      const pending = await changedFields(deps.db, userId);
      if (!pending) continue;
      const sent = await withPersonLock(deps.db, userId, async (tx) => {
        // Read again: another worker or the person may have been first.
        const change = await changedFields(tx, userId);
        if (!change) return false;
        const contact = await readContact(key, change.contactId, deps);
        if (!contact?.subscribed) {
          await tx
            .update(table)
            .set({ subscribed: false })
            .where(eq(table.userId, userId));
          return false;
        }
        await updateSendLitContact(
          key,
          change.contactId,
          { customFields: { ...contact.customFields, ...change.fields } },
          deps,
        );
        await tx
          .update(table)
          .set({
            billingStatus: change.fields.billing_status,
            plan: change.fields.plan,
          })
          .where(eq(table.userId, userId));
        return true;
      });
      if (sent) updated += 1;
    } catch (error) {
      deps.logger?.error(logFields(userId, error), "could not update a news contact");
    }
  }
  return { updated };
}

/** What to send for a subscribed person, or null when nothing changed. */
async function changedFields(db: AppDb, userId: string) {
  const row = await findRow(db, userId);
  if (!row?.subscribed || !row.sendlitContactId) return null;
  const fields = marketingFields(await ownedPlans(db, userId), row.billingStatus);
  if (fields.billing_status === row.billingStatus && fields.plan === row.plan)
    return null;
  return { contactId: row.sendlitContactId, fields };
}
