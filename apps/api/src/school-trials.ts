import { type Clock, uuidv7 } from "@codelitdev/platform";
import { and, asc, eq, gte, or } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { AppDb } from "./types.js";

/** How long a CourseLit trial lasts by default (docs/wip/plan-limits.md, section 3). */
export const TRIAL_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

/**
 * How many days the trial at checkout lasts: `SCHOOL_TRIAL_DAYS` when it is a
 * whole number of 0 or more (0 turns trials off), otherwise 14.
 */
export function schoolTrialDays(
  value: string | undefined = process.env.SCHOOL_TRIAL_DAYS,
): number {
  if (value === undefined || !/^\s*\d+\s*$/.test(value)) return TRIAL_DAYS;
  return Number.parseInt(value, 10);
}

/**
 * How many schools one account may create in a day (S15), by default.
 *
 * Every new school waits for checkout and is deleted after 7 unpaid days;
 * only an account's first checkout includes a trial. The limit stops a script from burning
 * subdomains and lifecycle jobs with throwaway schools, not people running
 * several brands: 10 a day covers an agency setting up a batch of clients.
 * `SCHOOL_CREATIONS_PER_DAY` overrides it.
 */
export const SCHOOL_CREATIONS_PER_DAY = 10;

/** The daily school creation limit, from `SCHOOL_CREATIONS_PER_DAY` when set. */
export function schoolCreationsPerDay(
  value: string | undefined = process.env.SCHOOL_CREATIONS_PER_DAY,
): number {
  const parsed = value === undefined ? Number.NaN : Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : SCHOOL_CREATIONS_PER_DAY;
}

/** The window the school creation limit counts over. */
export const SCHOOL_CREATION_WINDOW_MS = DAY;

/**
 * The owner's email as a trial is keyed on: lowercased, `+tags` stripped, and
 * for Gmail the dots ignored, so one mailbox can't claim several trials.
 */
export function normalizeTrialEmail(email: string): string {
  const [rawLocal = "", rawDomain = ""] = email.trim().toLowerCase().split("@");
  const domain = rawDomain === "googlemail.com" ? "gmail.com" : rawDomain;
  let local = rawLocal.split("+", 1)[0] ?? "";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}

/** Whether the account, or its mailbox, has ever had a trial. */
export async function hasUsedTrial(db: AppDb, userId: string, email: string): Promise<boolean> {
  const [row] = await db
    .select({ id: schema.schoolTrials.id })
    .from(schema.schoolTrials)
    .where(
      or(
        eq(schema.schoolTrials.userId, userId),
        eq(schema.schoolTrials.normalizedEmail, normalizeTrialEmail(email)),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * The trial days a checkout by `payer` for a school owned by `owner` gets:
 * `schoolTrialDays()` when neither account, nor either mailbox, has had a
 * trial (one trial per account), otherwise 0.
 */
export async function checkoutTrialDays(
  db: AppDb,
  accounts: Array<{ userId: string; email: string }>,
  days: number = schoolTrialDays(),
): Promise<number> {
  if (days <= 0) return 0;
  for (const { userId, email } of accounts) {
    if (await hasUsedTrial(db, userId, email)) return 0;
  }
  return days;
}

/** The school owner's account, whose one trial a checkout uses. */
export async function schoolOwnerAccount(
  db: AppDb,
  schoolId: string,
): Promise<{ userId: string; email: string } | null> {
  const [owner] = await db
    .select({
      userId: schema.schoolAccounts.userId,
      email: schema.schoolAccounts.email,
    })
    .from(schema.memberships)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.memberships.schoolAccountId),
    )
    .where(
      and(
        eq(schema.memberships.schoolId, schoolId),
        eq(schema.memberships.isOwner, true),
      ),
    )
    .limit(1);
  return owner ?? null;
}

/**
 * Records that the school's owner used their one trial, when a subscription
 * started with a trial at checkout. The row only marks the trial as used: it
 * is closed at once (`purchased`), because billing, not this table, runs a
 * checkout trial. The v0 importer also uses it, for an owner who already is a
 * customer. Does nothing when the account or mailbox already has one.
 */
export async function recordCheckoutTrial(
  db: AppDb,
  input: { schoolId: string; endsAt: Date | null },
  clock: Clock,
): Promise<boolean> {
  const owner = await schoolOwnerAccount(db, input.schoolId);
  if (!owner) return false;
  if (await hasUsedTrial(db, owner.userId, owner.email)) return false;
  const now = clock.now();
  const inserted = await db
    .insert(schema.schoolTrials)
    .values({
      id: uuidv7(clock),
      userId: owner.userId,
      normalizedEmail: normalizeTrialEmail(owner.email),
      schoolId: input.schoolId,
      startedAt: now,
      endsAt: input.endsAt ?? now,
      endedAt: now,
      endReason: "purchased",
    })
    .onConflictDoNothing()
    .returning({ id: schema.schoolTrials.id });
  return Boolean(inserted[0]);
}

/**
 * Starts a cardless CourseLit trial for the school and queues the lifecycle
 * job for its end, when no billing event will fire. New schools no longer get
 * one (their trial starts at checkout); only the local seed does. Returns false when the account or
 * mailbox already has a trial (including a race with another school).
 */
export async function startTrial(
  db: AppDb,
  input: { userId: string; email: string; schoolId: string },
  clock: Clock,
): Promise<{ started: true; endsAt: Date } | { started: false }> {
  if (await hasUsedTrial(db, input.userId, input.email)) return { started: false };
  const now = clock.now();
  const endsAt = new Date(now.getTime() + TRIAL_DAYS * DAY);
  const inserted = await db
    .insert(schema.schoolTrials)
    .values({
      id: uuidv7(clock),
      userId: input.userId,
      normalizedEmail: normalizeTrialEmail(input.email),
      schoolId: input.schoolId,
      startedAt: now,
      endsAt,
    })
    .onConflictDoNothing()
    .returning({ id: schema.schoolTrials.id });
  if (!inserted[0]) return { started: false };
  await enqueueLifecycleEvaluation(db, input.schoolId, endsAt, clock);
  return { started: true, endsAt };
}

/** Queues `evaluate_school_lifecycle` for a school, to run at `at`. */
export async function enqueueLifecycleEvaluation(
  db: AppDb,
  schoolId: string,
  at: Date,
  clock: Clock,
): Promise<void> {
  const now = clock.now();
  await db.insert(schema.integrationOutboxJobs).values({
    id: uuidv7(clock),
    schoolId,
    provider: "platform",
    type: "evaluate_school_lifecycle",
    payload: {},
    status: "pending",
    attempts: 0,
    revision: 1,
    nextAttemptAt: at,
    createdAt: now,
    updatedAt: now,
  });
}

/**
 * When the account created its schools as owner in the last day (S15),
 * oldest first.
 */
export async function schoolCreationsToday(
  db: AppDb,
  userId: string,
  clock: Clock,
): Promise<Date[]> {
  const rows = await db
    .select({ createdAt: schema.schools.createdAt })
    .from(schema.memberships)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.memberships.schoolAccountId),
    )
    .innerJoin(schema.schools, eq(schema.schools.id, schema.memberships.schoolId))
    .where(
      and(
        eq(schema.memberships.isOwner, true),
        eq(schema.schoolAccounts.userId, userId),
        gte(schema.schools.createdAt, new Date(clock.now().getTime() - DAY)),
      ),
    )
    .orderBy(asc(schema.schools.createdAt));
  return rows.map((row) => new Date(row.createdAt));
}
