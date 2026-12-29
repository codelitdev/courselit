import type { BillingEngine } from "@codelitdev/billing/workflows";
import { type Clock, uuidv7 } from "@codelitdev/platform";
import { and, eq, isNull, notInArray } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { queueSchoolEmail, renderSchoolEmail } from "./school-emails.js";
import { schoolPlan } from "./school-plan.js";
import { recordCheckoutTrial } from "./school-trials.js";
import { formatMoney } from "@courselit/api-contract/money";
import { ProductEvent, trackSchoolEvent } from "./product-events.js";
import type { AppDb } from "./types.js";

const DAY = 24 * 60 * 60 * 1000;

/** How long a school stays read-only before it may be deleted (section 3). */
export const GRACE_DAYS = 15;
/** How long a school waits for its owner's first checkout (S27). */
export const PENDING_CHECKOUT_DAYS = 7;

export type LifecycleDeps = {
  db: AppDb;
  /** `publicCatalog`, when given, puts the price in the trial reminder. */
  billing: Pick<BillingEngine, "commercialState"> & {
    publicCatalog?: BillingEngine["publicCatalog"];
  };
  mode: "cloud" | "oss";
  clock: Clock;
};

export type LifecycleAction =
  | "skipped"
  | "unknown"
  | "activated"
  | "trial_closed"
  | "read_only"
  | "warned"
  | "expired_pending"
  | "trial_reminder"
  | "unchanged";

export function adminOrigin(): string {
  return (process.env.WEB_ORIGIN ?? "http://localhost:3000").replace(/\/+$/, "");
}

export async function ownerEmail(db: AppDb, schoolId: string): Promise<string | null> {
  const [owner] = await db
    .select({ email: schema.schoolAccounts.email })
    .from(schema.memberships)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.memberships.schoolAccountId),
    )
    .where(and(eq(schema.memberships.schoolId, schoolId), eq(schema.memberships.isOwner, true)))
    .limit(1);
  return owner?.email ?? null;
}

/**
 * Emails the owner once per notice and grace period. The notice is recorded
 * in `rate_limit_events`, in one transaction with the queued email, so running
 * the job again never sends it twice and a crash never loses it.
 */
async function noticeOwnerOnce(
  deps: LifecycleDeps,
  input: {
    schoolId: string;
    schoolName: string;
    notice: "read_only" | "deletion_7d" | "deletion_1d" | "trial_ending";
    /** The date the notice is about; one notice per school and date. */
    graceEndsAt: Date;
    subject: string;
    lines: string[];
    button?: { label: string; url: string };
  },
): Promise<boolean> {
  const marker = `${input.schoolId}:${input.graceEndsAt.toISOString()}`;
  const [sent] = await deps.db
    .select({ id: schema.rateLimitEvents.id })
    .from(schema.rateLimitEvents)
    .where(
      and(
        eq(schema.rateLimitEvents.scope, "lifecycle_notice"),
        eq(schema.rateLimitEvents.action, input.notice),
        eq(schema.rateLimitEvents.subjectId, marker),
      ),
    )
    .limit(1);
  if (sent) return false;
  const to = await ownerEmail(deps.db, input.schoolId);
  if (!to) return false;
  const rendered = renderSchoolEmail({
    schoolName: input.schoolName,
    paragraphs: input.lines,
    button: input.button ?? { label: "Choose a plan", url: `${adminOrigin()}/account/billing` },
    footer: { text: "You're receiving this because you own this school." },
  });
  await deps.db.transaction(async (transaction) => {
    const tx = transaction as unknown as AppDb;
    await tx.insert(schema.rateLimitEvents).values({
      id: uuidv7(deps.clock),
      schoolId: input.schoolId,
      userId: "system",
      scope: "lifecycle_notice",
      action: input.notice,
      subjectId: marker,
      fingerprint: null,
      createdAt: deps.clock.now(),
    });
    await queueSchoolEmail(
      tx,
      input.schoolId,
      {
        to,
        subject: input.subject,
        ...rendered,
        idempotencyKey: `lifecycle:${input.notice}:${marker}`,
      },
      deps.clock,
      "staff",
    );
  });
  return true;
}

/** How long before a checkout trial's first charge its owner is reminded. */
export const TRIAL_REMINDER_DAYS = 3;

/**
 * Whether a checkout trial's reminder is due: the trial ends within
 * `TRIAL_REMINDER_DAYS` and a charge will follow (not set to cancel).
 */
export function trialReminderDue(
  state: { trialEndsAt: Date | null; cancelAtPeriodEnd: boolean },
  now: Date,
): boolean {
  if (!state.trialEndsAt || state.cancelAtPeriodEnd) return false;
  const left = state.trialEndsAt.getTime() - now.getTime();
  return left > 0 && left <= TRIAL_REMINDER_DAYS * DAY;
}

/** The first payment after a checkout trial, as the reminder states it. */
export function trialReminderLines(input: {
  schoolName: string;
  planName: string;
  endsOn: string;
  price: string | null;
}): string[] {
  const charge = input.price
    ? `On ${input.endsOn} your card is charged ${input.price} for the ${input.planName} plan, and the plan carries on.`
    : `On ${input.endsOn} your card is charged for the ${input.planName} plan, and the plan carries on.`;
  return [
    `Your free trial of CourseLit for ${input.schoolName} ends on ${input.endsOn}.`,
    charge,
    "Nothing to do if you'd like to keep going. To stop, cancel the plan from Billing and plan before then, and you won't be charged.",
  ];
}

/**
 * Emails the owner once, `TRIAL_REMINDER_DAYS` before a checkout trial's
 * first charge, with the amount, the date and where to cancel.
 */
async function remindTrialEnding(
  deps: LifecycleDeps,
  input: { schoolId: string; schoolName: string; plan: "pro" | "business"; endsAt: Date },
): Promise<boolean> {
  const state = await deps.billing.commercialState(input.schoolId);
  if (
    !trialReminderDue(
      { trialEndsAt: input.endsAt, cancelAtPeriodEnd: state.cancelAtPeriodEnd },
      deps.clock.now(),
    )
  ) {
    return false;
  }
  let price: string | null = null;
  try {
    const catalog = await deps.billing.publicCatalog?.();
    const offer = catalog?.offers.find(
      (entry) => entry.plan === input.plan && entry.interval === state.billingInterval,
    );
    if (offer) {
      price = `${formatMoney(offer.amountMinor, offer.currency)} a ${offer.interval === "year" ? "year" : "month"}`;
    }
  } catch {
    // The reminder still goes out without the price.
  }
  const planName = input.plan === "pro" ? "Pro" : "Business";
  const endsOn = formatDate(input.endsAt);
  return noticeOwnerOnce(deps, {
    schoolId: input.schoolId,
    schoolName: input.schoolName,
    notice: "trial_ending",
    graceEndsAt: input.endsAt,
    subject: `Your CourseLit trial for ${input.schoolName} ends on ${endsOn}`,
    lines: trialReminderLines({ schoolName: input.schoolName, planName, endsOn, price }),
    button: { label: "Manage your plan", url: `${adminOrigin()}/account/billing` },
  });
}

const formatDate = (date: Date) =>
  new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: "UTC" }).format(date);

/** Lifecycle changes worth a product event; the rest change nothing visible. */
const TRACKED_LIFECYCLE_ACTIONS: ReadonlySet<LifecycleAction> = new Set([
  "activated",
  "trial_closed",
  "read_only",
  "expired_pending",
]);

/**
 * Moves a school through its lifecycle from its plan (docs/wip/plan-limits.md,
 * section 3). Safe to run any number of times. Does nothing when billing
 * can't be read (S23) or while the school is suspended or under maintenance.
 */
export async function evaluateSchoolLifecycle(
  deps: LifecycleDeps,
  schoolId: string,
): Promise<LifecycleAction> {
  const action = await applySchoolLifecycle(deps, schoolId);
  if (TRACKED_LIFECYCLE_ACTIONS.has(action)) {
    await trackSchoolEvent(deps.db, schoolId, {
      event: ProductEvent.SCHOOL_LIFECYCLE_CHANGED,
      properties: { action },
    });
  }
  return action;
}

async function applySchoolLifecycle(
  deps: LifecycleDeps,
  schoolId: string,
): Promise<LifecycleAction> {
  const [school] = await deps.db
    .select({
      name: schema.schools.name,
      status: schema.schools.status,
      graceEndsAt: schema.schools.graceEndsAt,
      createdAt: schema.schools.createdAt,
    })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  if (
    !school ||
    school.status === "suspended" ||
    school.status === "maintenance" ||
    school.status === "migrating" ||
    school.status === "deleted"
  ) {
    return "skipped";
  }
  const plan = await schoolPlan(deps, schoolId);
  const now = deps.clock.now();

  if (plan.kind === "unknown") return "unknown";

  if (plan.kind === "paid" || plan.kind === "oss" || plan.kind === "trial") {
    let action: LifecycleAction = "unchanged";
    if (plan.kind === "trial" && plan.source === "checkout") {
      // The account's one trial is now used, even if this school is deleted.
      await recordCheckoutTrial(deps.db, { schoolId, endsAt: plan.endsAt }, deps.clock);
      if (
        plan.endsAt &&
        (await remindTrialEnding(deps, {
          schoolId,
          schoolName: school.name,
          plan: plan.plan,
          endsAt: plan.endsAt,
        }))
      ) {
        action = "trial_reminder";
      }
    }
    if (plan.kind === "paid") {
      // A purchase ends the trial (S18).
      const closed = await deps.db
        .update(schema.schoolTrials)
        .set({ endedAt: now, endReason: "purchased" })
        .where(and(eq(schema.schoolTrials.schoolId, schoolId), isNull(schema.schoolTrials.endedAt)))
        .returning({ id: schema.schoolTrials.id });
      if (closed.length) action = "trial_closed";
    }
    if (school.status !== "active") {
      // Paying brings back a read-only, pending or imported school (S27).
      await deps.db
        .update(schema.schools)
        .set({ status: "active", graceEndsAt: null, updatedAt: now })
        .where(eq(schema.schools.id, schoolId));
      action = "activated";
    }
    return action;
  }

  // No plan: pending checkout, imported, or a confirmed lapse.
  if (plan.reason === "imported") return "unchanged";
  if (plan.reason === "pending_checkout") {
    if (now.getTime() - school.createdAt.getTime() >= PENDING_CHECKOUT_DAYS * DAY) {
      // Its owner may be paying right now. Checkouts expire, so this only
      // puts the removal off.
      const { pendingCheckout } = await deps.billing.commercialState(schoolId);
      if (pendingCheckout) return "unchanged";
      // It never paid and holds nothing: remove it.
      await deps.db
        .update(schema.schools)
        .set({ status: "deleted", updatedAt: now })
        .where(eq(schema.schools.id, schoolId));
      return "expired_pending";
    }
    return "unchanged";
  }

  if (school.status === "active") {
    const graceEndsAt = new Date(now.getTime() + GRACE_DAYS * DAY);
    // Together: once the school is read-only, nothing sends this notice again.
    const changed = await deps.db.transaction(async (transaction) => {
      const tx = transaction as unknown as AppDb;
      const closed = await tx
        .update(schema.schools)
        .set({ status: "read_only", graceEndsAt, updatedAt: now })
        .where(and(eq(schema.schools.id, schoolId), eq(schema.schools.status, "active")))
        .returning({ id: schema.schools.id });
      // Another worker got here first, and told the owner.
      if (closed.length === 0) return false;
      await tx
        .update(schema.schoolTrials)
        .set({ endedAt: now, endReason: "expired" })
        .where(and(eq(schema.schoolTrials.schoolId, schoolId), isNull(schema.schoolTrials.endedAt)));
      await noticeOwnerOnce({ ...deps, db: tx }, {
        schoolId,
        schoolName: school.name,
        notice: "read_only",
        graceEndsAt,
        subject: `${school.name} is now read-only`,
        lines: [
          `${school.name} no longer has a CourseLit plan, so it's read-only: learners can still reach what they have, but nobody can buy or join, and nothing can be changed.`,
          `Pick Pro or Business before ${formatDate(graceEndsAt)} to bring everything back. After that date the school and all of its data, including your learners' access, can be permanently deleted at any time.`,
        ],
      });
      return true;
    });
    return changed ? "read_only" : "unchanged";
  }

  if (school.status === "read_only" && school.graceEndsAt) {
    const left = school.graceEndsAt.getTime() - now.getTime();
    const notice = left <= DAY ? "deletion_1d" : left <= 7 * DAY ? "deletion_7d" : null;
    if (notice) {
      const sent = await noticeOwnerOnce(deps, {
        schoolId,
        schoolName: school.name,
        notice,
        graceEndsAt: school.graceEndsAt,
        subject:
          notice === "deletion_1d"
            ? `${school.name} can be deleted from tomorrow`
            : `${school.name} can be deleted in 7 days`,
        lines: [
          `${school.name} has been read-only since its plan ended. After ${formatDate(school.graceEndsAt)}, the school and all of its data can be permanently deleted at any time, and your learners will lose access.`,
          "Pick Pro or Business before then to keep it.",
        ],
      });
      return sent ? "warned" : "unchanged";
    }
  }
  return "unchanged";
}

/** Every school the lifecycle sweep looks at. */
export async function schoolsForLifecycleSweep(db: AppDb): Promise<string[]> {
  const rows = await db
    .select({ id: schema.schools.id })
    .from(schema.schools)
    .where(notInArray(schema.schools.status, ["deleted", "maintenance", "migrating"]));
  return rows.map((row) => row.id);
}

