import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import { billingCheckoutAttempts } from "./db/schema/billing.generated.js";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import {
  evaluateSchoolLifecycle,
  GRACE_DAYS,
  PENDING_CHECKOUT_DAYS,
  trialReminderDue,
  trialReminderLines,
} from "./school-lifecycle.js";
import {
  accountTrialDays,
  readPublicBillingCatalog,
  startSchoolCheckout,
} from "./school-billing.js";
import { schoolPlan } from "./school-plan.js";
import {
  checkoutTrialDays,
  normalizeTrialEmail,
  SCHOOL_CREATIONS_PER_DAY,
  schoolCreationsPerDay,
  schoolTrialDays,
  startTrial,
  TRIAL_DAYS,
} from "./school-trials.js";
import { createSchool, schoolCreationRefusal } from "./schools.js";
import { seedWorld } from "./seed.js";
import { refuseNewJobs } from "./test-refuse-jobs.js";
import { ssoEnforcementApplies } from "./sign-in-policy.js";
import { importSchool, removeImportedSchool, suspendSchool, unsuspendSchool } from "./staff.js";

const DAY = 86_400_000;
const START = new Date("2026-03-01T00:00:00.000Z");

async function setup() {
  const clock = freezeRuntimeClock(START);
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  // The seeded schools don't count toward today's creation limit.
  await runtime.db.update(schema.schools).set({ createdAt: new Date(START.getTime() - 2 * DAY) });
  const deps = { db: runtime.db, billing: runtime.billing.billing, mode: "cloud" as const, clock };
  return { runtime, world, clock, deps };
}

/** A clock fixed at `at`, for evaluating the lifecycle later in time. */
const at = (date: Date) => freezeRuntimeClock(date);

async function newSchool(
  t: Awaited<ReturnType<typeof setup>>,
  subdomain: string,
  billingMode: "cloud" | "oss" | "internal" = "cloud",
) {
  const created = await createSchool(
    t.runtime.db,
    {
      name: `School ${subdomain}`,
      subdomain,
      locale: "en",
      currency: "USD",
      principalId: t.world.owner.id,
      requestId: `req-${subdomain}`,
      billingMode: billingMode === "internal" ? undefined : billingMode,
    },
    t.clock,
  );
  if (!created.ok) throw new Error(`create failed: ${created.error.safeDetails?.reason ?? created.error.code}`);
  const [row] = await t.runtime.db
    .select()
    .from(schema.schools)
    .where(eq(schema.schools.publicId, created.value.id));
  return row!;
}

/**
 * Checks the school out on `plan` as its owner and completes the payment in
 * the fake provider, then runs the lifecycle as the billing hook's job would.
 */
async function checkout(
  t: Awaited<ReturnType<typeof setup>>,
  schoolId: string,
  plan: "pro" | "business" = "pro",
) {
  const catalog = await readPublicBillingCatalog(t.runtime.billing.billing);
  const started = await startSchoolCheckout({
    db: t.runtime.db,
    billing: t.runtime.billing,
    clock: t.clock,
    principalId: t.world.owner.id,
    schoolInternalId: schoolId,
    plan,
    interval: "month",
    catalogRevision: catalog.catalogRevision!,
    returnUrl: "https://app.test/billing",
    session: { id: `session-${schoolId}`, createdAt: t.clock.now() },
  });
  if (!started.ok) throw new Error(`checkout failed: ${started.error.code}`);
  const attempts = await t.runtime.db
    .select()
    .from(billingCheckoutAttempts)
    .where(eq(billingCheckoutAttempts.billableEntityId, schoolId));
  const attempt = attempts[0]!;
  const paid = await t.runtime.billing.fake.simulatePayment(
    attempt.providerCheckoutSessionId!,
  );
  await t.runtime.billing.billing.ingestWebhook({
    provider: "fake",
    raw: t.runtime.billing.fake.signWebhook(
      JSON.stringify({
        type: "subscription.active",
        data: {
          subscription_id: paid.providerSubscriptionId,
          metadata: { checkoutAttemptId: attempt.attemptId },
        },
      }),
    ),
  });
  await t.runtime.billing.billing.runWebhookInboxBatch({ workerId: "test-webhooks" });
  return evaluateSchoolLifecycle(t.deps, schoolId);
}

/** A school on the cardless trial new schools got before checkout trials. */
async function cardlessTrialSchool(
  t: Awaited<ReturnType<typeof setup>>,
  subdomain: string,
) {
  const school = await newSchool(t, subdomain);
  await t.runtime.db
    .update(schema.schools)
    .set({ status: "active" })
    .where(eq(schema.schools.id, school.id));
  const trial = await startTrial(
    t.runtime.db,
    { userId: t.world.owner.id, email: t.world.owner.email, schoolId: school.id },
    t.clock,
  );
  expect(trial.started).toBe(true);
  return school;
}

async function status(t: Awaited<ReturnType<typeof setup>>, schoolId: string) {
  const [row] = await t.runtime.db
    .select({ status: schema.schools.status, graceEndsAt: schema.schools.graceEndsAt })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId));
  return row!;
}

async function ownerNotices(t: Awaited<ReturnType<typeof setup>>, schoolId: string) {
  const jobs = await t.runtime.db
    .select()
    .from(schema.integrationOutboxJobs)
    .where(
      and(
        eq(schema.integrationOutboxJobs.schoolId, schoolId),
        eq(schema.integrationOutboxJobs.type, "send_system_email"),
      ),
    );
  return jobs.map((job) => (job.payload as { subject: string; stream: string }));
}

describe("normalizeTrialEmail", () => {
  it("folds case, +tags and Gmail dots, so one mailbox gets one trial", () => {
    expect(normalizeTrialEmail(" Maya.Patel+trial2@GoogleMail.com ")).toBe("mayapatel@gmail.com");
    expect(normalizeTrialEmail("maya.patel+x@example.com")).toBe("maya.patel@example.com");
  });
});

describe("one trial per account", () => {
  it("makes every hosted school wait for checkout, with no trial yet", async () => {
    const t = await setup();
    const first = await newSchool(t, "first-school");
    const second = await newSchool(t, "second-school");
    expect(first.status).toBe("pending_checkout");
    expect(second.status).toBe("pending_checkout");
    expect(await t.runtime.db.select().from(schema.schoolTrials)).toHaveLength(0);
    expect(await accountTrialDays(t.runtime.db, t.world.owner.id)).toBe(TRIAL_DAYS);
    await t.runtime.close();
  });

  it("gives the account's first checkout the trial, and charges later ones at once", async () => {
    const t = await setup();
    const first = await newSchool(t, "first-school");
    expect(await checkout(t, first.id, "business")).toBe("activated");
    expect((await status(t, first.id)).status).toBe("active");
    const state = await t.runtime.billing.billing.commercialState(first.id);
    expect(state).toMatchObject({
      activePaidPlan: "business",
      subscriptionStatus: "trialing",
    });
    expect(state.providerTrialEndsAt).toEqual(
      new Date(START.getTime() + TRIAL_DAYS * DAY),
    );
    expect(await schoolPlan(t.deps, first.id)).toEqual({
      kind: "trial",
      plan: "business",
      source: "checkout",
      endsAt: new Date(START.getTime() + TRIAL_DAYS * DAY),
    });
    // The trial is recorded as used, closed, since billing runs it.
    const [trial] = await t.runtime.db
      .select()
      .from(schema.schoolTrials)
      .where(eq(schema.schoolTrials.schoolId, first.id));
    expect(trial).toMatchObject({ userId: t.world.owner.id, endReason: "purchased" });
    expect(await accountTrialDays(t.runtime.db, t.world.owner.id)).toBe(0);

    const second = await newSchool(t, "second-school");
    expect(await checkout(t, second.id)).toBe("activated");
    expect(await t.runtime.billing.billing.commercialState(second.id)).toMatchObject({
      activePaidPlan: "pro",
      subscriptionStatus: "active",
      providerTrialEndsAt: null,
    });
    await t.runtime.close();
  });

  it("doesn't give a new trial after the first school is deleted", async () => {
    const t = await setup();
    const first = await newSchool(t, "first-school");
    await checkout(t, first.id);
    await t.runtime.db
      .update(schema.schools)
      .set({ status: "deleted" })
      .where(eq(schema.schools.id, first.id));
    const again = await newSchool(t, "again-school");
    await checkout(t, again.id);
    expect(
      (await t.runtime.billing.billing.commercialState(again.id)).subscriptionStatus,
    ).toBe("active");
    await t.runtime.close();
  });

  it("doesn't give a checkout trial to an account that had the cardless trial", async () => {
    const t = await setup();
    await cardlessTrialSchool(t, "cardless-school");
    const next = await newSchool(t, "next-school");
    await checkout(t, next.id);
    expect(
      (await t.runtime.billing.billing.commercialState(next.id)).subscriptionStatus,
    ).toBe("active");
    await t.runtime.close();
  });

  it("reads the trial length from SCHOOL_TRIAL_DAYS; 0 turns trials off", async () => {
    expect(schoolTrialDays(undefined)).toBe(TRIAL_DAYS);
    expect(schoolTrialDays("30")).toBe(30);
    expect(schoolTrialDays("0")).toBe(0);
    expect(schoolTrialDays("-3")).toBe(TRIAL_DAYS);
    expect(schoolTrialDays("two weeks")).toBe(TRIAL_DAYS);
    const t = await setup();
    const account = { userId: t.world.owner.id, email: t.world.owner.email };
    expect(await checkoutTrialDays(t.runtime.db, [account], 30)).toBe(30);
    expect(await checkoutTrialDays(t.runtime.db, [account], 0)).toBe(0);
    await t.runtime.close();
  });

  it("limits how many schools one account creates in a day (S15)", async () => {
    const t = await setup();
    expect(SCHOOL_CREATIONS_PER_DAY).toBe(10);
    for (let n = 0; n < SCHOOL_CREATIONS_PER_DAY; n += 1) await newSchool(t, `burst-${n}`);
    await expect(newSchool(t, "one-too-many")).rejects.toThrow(/school_creation_limit/);
    await t.runtime.close();
  });

  it("says when the next school can be created: when the oldest counted one leaves the day", async () => {
    const t = await setup();
    for (let n = 0; n < 3; n += 1) await newSchool(t, `wait-${n}`);
    // The oldest of the three was created 20 hours ago, so 4 hours remain.
    await t.runtime.db
      .update(schema.schools)
      .set({ createdAt: new Date(START.getTime() - 20 * 3_600_000) })
      .where(eq(schema.schools.subdomain, "wait-0"));
    const refused = await schoolCreationRefusal(t.runtime.db, t.world.owner.id, t.clock, 3);
    expect(refused).toMatchObject({
      code: "rate_limited",
      safeDetails: {
        reason: "school_creation_limit",
        retryAfterSeconds: 4 * 3600,
        limit: 3,
        windowHours: 24,
      },
    });
    expect(await schoolCreationRefusal(t.runtime.db, t.world.owner.id, t.clock, 4)).toBeNull();
    await t.runtime.close();
  });

  it("answers a refused school creation with 429, Retry-After and the wait in details", async () => {
    const t = await setup();
    const previous = process.env.SCHOOL_CREATIONS_PER_DAY;
    process.env.SCHOOL_CREATIONS_PER_DAY = "1";
    try {
      const create = (subdomain: string) =>
        dispatch(t.runtime, {
          method: "POST",
          path: "/v1/schools",
          headers: { cookie: t.world.owner.sessionCookie },
          body: { name: `School ${subdomain}`, subdomain },
        });
      expect((await create("first-of-day")).status).toBe(201);
      const refused = await create("second-of-day");
      expect(refused.status).toBe(429);
      expect(refused.headers).toEqual({ "Retry-After": String(24 * 3600) });
      expect(refused.body).toMatchObject({
        code: "rate_limited",
        details: { reason: "school_creation_limit", retryAfterSeconds: 24 * 3600, limit: 1 },
      });
    } finally {
      if (previous === undefined) delete process.env.SCHOOL_CREATIONS_PER_DAY;
      else process.env.SCHOOL_CREATIONS_PER_DAY = previous;
      await t.runtime.close();
    }
  });

  it("reads the daily school creation limit from SCHOOL_CREATIONS_PER_DAY", () => {
    expect(schoolCreationsPerDay(undefined)).toBe(SCHOOL_CREATIONS_PER_DAY);
    expect(schoolCreationsPerDay("25")).toBe(25);
    expect(schoolCreationsPerDay("0")).toBe(SCHOOL_CREATIONS_PER_DAY);
    expect(schoolCreationsPerDay("lots")).toBe(SCHOOL_CREATIONS_PER_DAY);
  });

  it("leaves internal callers (imports, tests) with an active school and no trial", async () => {
    const t = await setup();
    const school = await newSchool(t, "internal-school", "internal");
    expect(school.status).toBe("active");
    expect(
      await t.runtime.db.select().from(schema.schoolTrials).where(eq(schema.schoolTrials.schoolId, school.id)),
    ).toHaveLength(0);
    await t.runtime.close();
  });
});

describe("evaluateSchoolLifecycle", () => {
  it("leaves a running cardless trial alone, then makes the school read-only when it ends unpaid", async () => {
    const t = await setup();
    const school = await cardlessTrialSchool(t, "trial-school");
    expect(await evaluateSchoolLifecycle(t.deps, school.id)).toBe("unchanged");

    const ended = new Date(START.getTime() + (TRIAL_DAYS + 1) * DAY);
    const later = { ...t.deps, clock: at(ended) };
    expect(await evaluateSchoolLifecycle(later, school.id)).toBe("read_only");
    const after = await status(t, school.id);
    expect(after.status).toBe("read_only");
    expect(after.graceEndsAt).toEqual(new Date(ended.getTime() + GRACE_DAYS * DAY));
    const [trial] = await t.runtime.db
      .select()
      .from(schema.schoolTrials)
      .where(eq(schema.schoolTrials.schoolId, school.id));
    expect(trial).toMatchObject({ endReason: "expired" });
    expect(await ownerNotices(t, school.id)).toEqual([
      expect.objectContaining({ subject: "School trial-school is now read-only", stream: "staff" }),
    ]);
    // Running it again changes and sends nothing.
    expect(await evaluateSchoolLifecycle(later, school.id)).toBe("unchanged");
    expect(await ownerNotices(t, school.id)).toHaveLength(1);
    await t.runtime.close();
  });

  it("still tells the owner when the worker stopped before queueing the notice", async () => {
    const t = await setup();
    const school = await cardlessTrialSchool(t, "crash-school");
    const later = {
      ...t.deps,
      clock: at(new Date(START.getTime() + (TRIAL_DAYS + 1) * DAY)),
    };
    const allowJobs = await refuseNewJobs(t.runtime.db);
    try {
      await expect(evaluateSchoolLifecycle(later, school.id)).rejects.toThrow();
    } finally {
      await allowJobs();
    }
    expect((await status(t, school.id)).status).toBe("active");

    expect(await evaluateSchoolLifecycle(later, school.id)).toBe("read_only");
    expect(await ownerNotices(t, school.id)).toHaveLength(1);
    await t.runtime.close();
  });

  it("warns the owner 7 days and 1 day before deletion, once each", async () => {
    const t = await setup();
    const school = await cardlessTrialSchool(t, "warn-school");
    const ended = new Date(START.getTime() + (TRIAL_DAYS + 1) * DAY);
    await evaluateSchoolLifecycle({ ...t.deps, clock: at(ended) }, school.id);
    const grace = (await status(t, school.id)).graceEndsAt!;
    const sevenBefore = { ...t.deps, clock: at(new Date(grace.getTime() - 6 * DAY)) };
    expect(await evaluateSchoolLifecycle(sevenBefore, school.id)).toBe("warned");
    expect(await evaluateSchoolLifecycle(sevenBefore, school.id)).toBe("unchanged");
    const dayBefore = { ...t.deps, clock: at(new Date(grace.getTime() - DAY / 2)) };
    expect(await evaluateSchoolLifecycle(dayBefore, school.id)).toBe("warned");
    const subjects = (await ownerNotices(t, school.id)).map((notice) => notice.subject);
    expect(subjects).toEqual([
      "School warn-school is now read-only",
      "School warn-school can be deleted in 7 days",
      "School warn-school can be deleted from tomorrow",
    ]);
    await t.runtime.close();
  });

  it("brings a read-only school back when it pays, and ends the trial as purchased", async () => {
    const t = await setup();
    // School A is seeded on Pro; make it read-only and give it an open trial.
    await t.runtime.db
      .update(schema.schools)
      .set({ status: "read_only", graceEndsAt: new Date(START.getTime() + DAY) })
      .where(eq(schema.schools.id, t.world.schoolA.id));
    await t.runtime.db.insert(schema.schoolTrials).values({
      id: "01a1aaaa-0000-7000-8000-000000000001",
      userId: "someone",
      normalizedEmail: "someone@example.com",
      schoolId: t.world.schoolA.id,
      startedAt: START,
      endsAt: new Date(START.getTime() + 10 * DAY),
    });
    expect(await evaluateSchoolLifecycle(t.deps, t.world.schoolA.id)).toBe("activated");
    expect(await status(t, t.world.schoolA.id)).toEqual({ status: "active", graceEndsAt: null });
    const [trial] = await t.runtime.db
      .select()
      .from(schema.schoolTrials)
      .where(eq(schema.schoolTrials.schoolId, t.world.schoolA.id));
    expect(trial).toMatchObject({ endReason: "purchased" });
    await t.runtime.close();
  });

  it("removes a school that waited too long for its first checkout", async () => {
    const t = await setup();
    await newSchool(t, "first-school");
    const pending = await newSchool(t, "pending-school");
    expect(await evaluateSchoolLifecycle(t.deps, pending.id)).toBe("unchanged");
    const late = { ...t.deps, clock: at(new Date(START.getTime() + PENDING_CHECKOUT_DAYS * DAY)) };
    // Not while its owner may be paying.
    const paying = {
      ...late,
      billing: {
        commercialState: async (id: string) => ({
          ...(await t.deps.billing.commercialState(id)),
          pendingCheckout: true,
        }),
      },
    };
    expect(await evaluateSchoolLifecycle(paying, pending.id)).toBe("unchanged");
    expect((await status(t, pending.id)).status).toBe("pending_checkout");
    expect(await evaluateSchoolLifecycle(late, pending.id)).toBe("expired_pending");
    expect((await status(t, pending.id)).status).toBe("deleted");
    await t.runtime.close();
  });

  it("does nothing while billing can't be read (S23), or while the school is suspended", async () => {
    const t = await setup();
    const failing = {
      ...t.deps,
      billing: {
        commercialState: async () => {
          throw new Error("billing down");
        },
      },
    };
    expect(await evaluateSchoolLifecycle(failing, t.world.schoolB.id)).toBe("unknown");
    expect((await status(t, t.world.schoolB.id)).status).toBe("active");
    await t.runtime.db
      .update(schema.schools)
      .set({ status: "suspended" })
      .where(eq(schema.schools.id, t.world.schoolB.id));
    expect(await evaluateSchoolLifecycle(t.deps, t.world.schoolB.id)).toBe("skipped");
    await t.runtime.close();
  });
});

describe("ssoEnforcementApplies", () => {
  it("keeps enforcing unless billing confirmed a plan without SSO (S10)", async () => {
    const t = await setup();
    const set = (lastPlan: unknown) =>
      t.runtime.db
        .update(schema.schools)
        .set({ lastPlan })
        .where(eq(schema.schools.id, t.world.schoolB.id));
    expect(await ssoEnforcementApplies(t.runtime.db, t.world.schoolB.id)).toBe(true);
    await set({ kind: "unknown" });
    expect(await ssoEnforcementApplies(t.runtime.db, t.world.schoolB.id)).toBe(true);
    await set({ kind: "paid", plan: "business", status: "active" });
    expect(await ssoEnforcementApplies(t.runtime.db, t.world.schoolB.id)).toBe(true);
    await set({ kind: "paid", plan: "pro", status: "active" });
    expect(await ssoEnforcementApplies(t.runtime.db, t.world.schoolB.id)).toBe(false);
    await set({ kind: "none", reason: "expired" });
    expect(await ssoEnforcementApplies(t.runtime.db, t.world.schoolB.id)).toBe(false);
    await t.runtime.close();
  });
});

describe("staff commands", () => {
  async function auditRows(t: Awaited<ReturnType<typeof setup>>) {
    return t.runtime.db.select().from(schema.platformAuditEvents);
  }

  it("suspends and unsuspends, and records both", async () => {
    const t = await setup();
    expect((await suspendSchool(t.runtime.db, t.clock, { school: "school-b", reason: "phishing", actor: "" })).ok).toBe(false);
    const suspended = await suspendSchool(t.runtime.db, t.clock, {
      school: "school-b",
      reason: "phishing report #12",
      actor: "ops@courselit",
    });
    expect(suspended.ok).toBe(true);
    expect((await status(t, t.world.schoolB.id)).status).toBe("suspended");
    expect((await unsuspendSchool(t.runtime.db, t.clock, { school: "school-b", actor: "ops@courselit" })).ok).toBe(true);
    expect((await status(t, t.world.schoolB.id)).status).toBe("active");
    expect((await auditRows(t)).map((row) => [row.command, row.actor, row.reason])).toEqual([
      ["suspend", "ops@courselit", "phishing report #12"],
      ["unsuspend", "ops@courselit", null],
    ]);
    await t.runtime.close();
  });

  it("imports a school offline with no trial, and removes it", async () => {
    const t = await setup();
    const imported = await importSchool(t.runtime.db, t.clock, {
      ownerEmail: t.world.owner.email,
      name: "Moved School",
      subdomain: "moved-school",
      mainSchool: "main_123",
      actor: "ops@courselit",
    });
    expect(imported.ok).toBe(true);
    const [row] = await t.runtime.db
      .select()
      .from(schema.schools)
      .where(eq(schema.schools.subdomain, "moved-school"));
    expect(row!.status).toBe("imported");
    expect(
      await t.runtime.db.select().from(schema.schoolTrials).where(eq(schema.schoolTrials.schoolId, row!.id)),
    ).toHaveLength(0);
    expect(
      (await importSchool(t.runtime.db, t.clock, {
        ownerEmail: "nobody@example.com",
        name: "X",
        subdomain: "x-school",
        mainSchool: "m",
        actor: "ops",
      })).ok,
    ).toBe(false);
    expect((await removeImportedSchool(t.runtime.db, t.clock, { school: "moved-school", actor: "ops@courselit" })).ok).toBe(true);
    expect((await status(t, row!.id)).status).toBe("deleted");
    await t.runtime.close();
  });
});

describe("onboarding during a trial", () => {
  it("counts a checkout trial as entitled and bought at checkout, with its end", async () => {
    const t = await setup();
    const school = await newSchool(t, "trial-onboarding");
    await checkout(t, school.id);
    const response = await dispatch(t.runtime, {
      method: "GET",
      path: "/v1/school/onboarding",
      headers: { cookie: t.world.owner.sessionCookie, "x-school-id": school.publicId },
    });
    expect(response.status).toBe(200);
    expect((response.body as { billing: unknown }).billing).toEqual({
      required: true,
      entitled: true,
      paid: true,
      trialEndsAt: new Date(START.getTime() + TRIAL_DAYS * DAY).toISOString(),
    });
    await t.runtime.close();
  });
});

describe("trial ending reminder", () => {
  it("is due in the last 3 days of a trial that will be charged", () => {
    const endsAt = new Date(START.getTime() + 14 * DAY);
    const at = (days: number) => new Date(START.getTime() + days * DAY);
    expect(trialReminderDue({ trialEndsAt: endsAt, cancelAtPeriodEnd: false }, at(10))).toBe(false);
    expect(trialReminderDue({ trialEndsAt: endsAt, cancelAtPeriodEnd: false }, at(11))).toBe(true);
    expect(trialReminderDue({ trialEndsAt: endsAt, cancelAtPeriodEnd: false }, at(13.9))).toBe(true);
    expect(trialReminderDue({ trialEndsAt: endsAt, cancelAtPeriodEnd: false }, at(14))).toBe(false);
    // A trial set to cancel is never charged, so it gets no reminder.
    expect(trialReminderDue({ trialEndsAt: endsAt, cancelAtPeriodEnd: true }, at(12))).toBe(false);
    expect(trialReminderDue({ trialEndsAt: null, cancelAtPeriodEnd: false }, at(12))).toBe(false);
  });

  it("states the amount and date, or just the date without a price", () => {
    const lines = trialReminderLines({
      schoolName: "M4",
      planName: "Pro",
      endsOn: "March 15, 2026",
      price: "$29.00 a month",
    });
    expect(lines[0]).toBe("Your free trial of CourseLit for M4 ends on March 15, 2026.");
    expect(lines[1]).toBe(
      "On March 15, 2026 your card is charged $29.00 a month for the Pro plan, and the plan carries on.",
    );
    expect(lines[2]).toContain("cancel the plan from Billing and plan before then");
    expect(
      trialReminderLines({ schoolName: "M4", planName: "Pro", endsOn: "March 15, 2026", price: null })[1],
    ).toBe("On March 15, 2026 your card is charged for the Pro plan, and the plan carries on.");
  });

  it("emails the owner once, 3 days before a checkout trial's first charge", async () => {
    const t = await setup();
    const school = await newSchool(t, "remind-school");
    await checkout(t, school.id);
    const early = { ...t.deps, clock: at(new Date(START.getTime() + 10 * DAY)) };
    await evaluateSchoolLifecycle(early, school.id);
    expect(await ownerNotices(t, school.id)).toHaveLength(0);

    const due = { ...t.deps, clock: at(new Date(START.getTime() + 11.5 * DAY)) };
    expect(await evaluateSchoolLifecycle(due, school.id)).toBe("trial_reminder");
    const notices = await ownerNotices(t, school.id);
    expect(notices).toEqual([
      expect.objectContaining({
        subject: "Your CourseLit trial for School remind-school ends on March 15, 2026",
        stream: "staff",
      }),
    ]);
    const [job] = await t.runtime.db
      .select({ payload: schema.integrationOutboxJobs.payload })
      .from(schema.integrationOutboxJobs)
      .where(
        and(
          eq(schema.integrationOutboxJobs.schoolId, school.id),
          eq(schema.integrationOutboxJobs.type, "send_system_email"),
        ),
      );
    const text = JSON.stringify(job!.payload);
    expect(text).toContain("your card is charged $");
    expect(text).toContain("/account/billing");
    // Running it again sends nothing more.
    expect(await evaluateSchoolLifecycle(due, school.id)).toBe("unchanged");
    expect(await ownerNotices(t, school.id)).toHaveLength(1);
    await t.runtime.close();
  });

  it("never sends it with self-hosted billing (oss)", async () => {
    const t = await setup();
    const school = await newSchool(t, "oss-remind");
    await checkout(t, school.id);
    const oss = {
      ...t.deps,
      mode: "oss" as const,
      clock: at(new Date(START.getTime() + 11.5 * DAY)),
    };
    expect(await evaluateSchoolLifecycle(oss, school.id)).not.toBe("trial_reminder");
    expect(await ownerNotices(t, school.id)).toHaveLength(0);
    await t.runtime.close();
  });
});
