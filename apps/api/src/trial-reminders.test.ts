import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  DAY,
  emailsTo,
  setUpTrials,
  signUpLearner,
  startTrial,
} from "./test-trial-fixtures.js";
import { processTrialReminders } from "./trial-jobs.js";

function reminders(emails: Awaited<ReturnType<typeof emailsTo>>) {
  return emails.filter((email) => email.idempotencyKey.startsWith("trial-reminder:"));
}

async function reminderSentAt(
  setup: Awaited<ReturnType<typeof setUpTrials>>,
  resourceType: "product" | "community",
  subscriptionId: string,
) {
  const table =
    resourceType === "product"
      ? schema.storefrontSubscriptions
      : schema.communitySubscriptions;
  const [row] = await setup.runtime.db
    .select({ sentAt: table.trialReminderSentAt })
    .from(table)
    .where(eq(table.id, subscriptionId));
  return row?.sentAt ?? null;
}

describe.serial("processTrialReminders", () => {
  it("reminds a product trial 3 days before its end, once, with the first charge and a cancel link", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(setup.runtime, setup.world, "ana@example.com");
    const trial = await startTrial(setup, "product", learner.schoolAccountId);

    // Four days left: too early.
    setup.clock.advance(3 * DAY);
    expect(await processTrialReminders(setup.runtime.db, setup.clock)).toBe(0);
    expect(reminders(await emailsTo(setup.runtime, "ana@example.com"))).toEqual([]);

    setup.clock.advance(1 * DAY);
    expect(await processTrialReminders(setup.runtime.db, setup.clock)).toBe(1);
    const [email, ...rest] = reminders(
      await emailsTo(setup.runtime, "ana@example.com"),
    );
    expect(rest).toEqual([]);
    expect(email!.subject).toContain(
      "Your free trial of Exam prep ends on April 8, 2026",
    );
    expect(email!.text).toContain(
      "Unless you cancel, your first payment of $29.00 will be taken on April 8, 2026.",
    );
    expect(email!.text).toContain("$29.00 a month");
    expect(email!.text).toContain("Cancel before April 8, 2026");
    expect(email!.text).toContain(
      `/dashboard/products#product-${setup.product.publicId}`,
    );
    // From the school, never the admin.
    expect(email!.fromName).toBe("School A");
    expect(email!.text).not.toContain(setup.world.owner.email);
    expect(await reminderSentAt(setup, "product", trial.subscriptionId!)).toEqual(
      setup.clock.now(),
    );

    // Later runs send nothing more.
    setup.clock.advance(1 * DAY);
    expect(await processTrialReminders(setup.runtime.db, setup.clock)).toBe(0);
    expect(reminders(await emailsTo(setup.runtime, "ana@example.com"))).toHaveLength(1);
    await setup.runtime.close();
  });

  it("reminds a community trial with a link to the dashboard", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(setup.runtime, setup.world, "ben@example.com");
    await startTrial(setup, "community", learner.schoolAccountId, { trialDays: 14 });
    setup.clock.advance(11 * DAY);
    expect(await processTrialReminders(setup.runtime.db, setup.clock)).toBe(1);
    const [email] = reminders(await emailsTo(setup.runtime, "ben@example.com"));
    expect(email!.subject).toContain(
      `Your free trial of ${setup.community.name} ends on April 15, 2026`,
    );
    expect(email!.text).toContain("your first payment of $12.00");
    expect(email!.text).toMatch(/\/dashboard(\s|$)/);
    expect(email!.text).not.toContain("/dashboard/products");
    await setup.runtime.close();
  });

  it("still reminds a trial whose job ran late, while the trial runs", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(setup.runtime, setup.world, "late@example.com");
    await startTrial(setup, "product", learner.schoolAccountId);
    setup.clock.advance(6.5 * DAY);
    expect(await processTrialReminders(setup.runtime.db, setup.clock)).toBe(1);
    // Past its end: too late for a reminder.
    const other = await signUpLearner(setup.runtime, setup.world, "gone@example.com");
    await startTrial(setup, "community", other.schoolAccountId, { trialDays: 5 });
    setup.clock.advance(6 * DAY);
    expect(await processTrialReminders(setup.runtime.db, setup.clock)).toBe(0);
    expect(reminders(await emailsTo(setup.runtime, "gone@example.com"))).toEqual([]);
    await setup.runtime.close();
  });

  it("skips trials of 3 days or fewer, whose start email named the charge", async () => {
    const setup = await setUpTrials();
    const a = await signUpLearner(setup.runtime, setup.world, "short1@example.com");
    const b = await signUpLearner(setup.runtime, setup.world, "short2@example.com");
    await startTrial(setup, "product", a.schoolAccountId, { trialDays: 3 });
    await startTrial(setup, "community", b.schoolAccountId, { trialDays: 1 });
    for (let hour = 0; hour < 4 * 24; hour += 6) {
      await processTrialReminders(setup.runtime.db, setup.clock);
      setup.clock.advance(DAY / 4);
    }
    expect(reminders(await emailsTo(setup.runtime, "short1@example.com"))).toEqual([]);
    expect(reminders(await emailsTo(setup.runtime, "short2@example.com"))).toEqual([]);
    await setup.runtime.close();
  });

  it("skips converted, cancelled and ended trials, and access a later checkout took over", async () => {
    const setup = await setUpTrials();
    const emails = ["conv", "quit", "gone", "took", "later"].map(
      (name) => `${name}@example.com`,
    );
    const learners = await Promise.all(
      emails.map((email) => signUpLearner(setup.runtime, setup.world, email)),
    );
    const endsAt = new Date(setup.clock.now().getTime() + 7 * DAY);
    await startTrial(setup, "product", learners[0]!.schoolAccountId, {
      trialConvertedAt: setup.clock.now(),
    });
    // The learner cancelled: no charge is coming.
    await startTrial(setup, "community", learners[1]!.schoolAccountId, {
      cancelAt: endsAt,
    });
    await startTrial(setup, "product", learners[2]!.schoolAccountId, {
      status: "cancelled",
    });
    const took = await startTrial(setup, "community", learners[3]!.schoolAccountId);
    await setup.runtime.db
      .update(schema.learnerMemberships)
      .set({ sessionId: "chk_someother" })
      .where(eq(schema.learnerMemberships.id, took.membershipId));
    // A cancel at a later period end converts first, so it is reminded.
    await startTrial(setup, "product", learners[4]!.schoolAccountId, {
      cancelAt: new Date(endsAt.getTime() + 30 * DAY),
    });

    setup.clock.advance(4 * DAY);
    expect(await processTrialReminders(setup.runtime.db, setup.clock)).toBe(1);
    for (const email of emails.slice(0, 4)) {
      expect(reminders(await emailsTo(setup.runtime, email))).toEqual([]);
    }
    expect(reminders(await emailsTo(setup.runtime, emails[4]!))).toHaveLength(1);
    await setup.runtime.close();
  });

  it("sends each reminder once when workers run at the same time", async () => {
    const setup = await setUpTrials();
    const a = await signUpLearner(setup.runtime, setup.world, "race1@example.com");
    const b = await signUpLearner(setup.runtime, setup.world, "race2@example.com");
    await startTrial(setup, "product", a.schoolAccountId);
    await startTrial(setup, "community", b.schoolAccountId);
    setup.clock.advance(5 * DAY);
    const counts = await Promise.all(
      [1, 2, 3].map(() => processTrialReminders(setup.runtime.db, setup.clock)),
    );
    expect(counts.reduce((total, count) => total + count, 0)).toBe(2);
    expect(reminders(await emailsTo(setup.runtime, "race1@example.com"))).toHaveLength(
      1,
    );
    expect(reminders(await emailsTo(setup.runtime, "race2@example.com"))).toHaveLength(
      1,
    );
    await setup.runtime.close();
  });

  it("doesn't send a reminder whose claim another worker already made", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(
      setup.runtime,
      setup.world,
      "taken@example.com",
    );
    const trial = await startTrial(setup, "product", learner.schoolAccountId);
    setup.clock.advance(5 * DAY);
    await setup.runtime.db
      .update(schema.storefrontSubscriptions)
      .set({ trialReminderSentAt: setup.clock.now() })
      .where(eq(schema.storefrontSubscriptions.id, trial.subscriptionId!));
    expect(await processTrialReminders(setup.runtime.db, setup.clock)).toBe(0);
    expect(reminders(await emailsTo(setup.runtime, "taken@example.com"))).toEqual([]);
    await setup.runtime.close();
  });

  it("tells a trial without a card to add one, not about a charge", async () => {
    const setup = await setUpTrials();
    await setup.runtime.db
      .update(schema.storefrontPlans)
      .set({ trialRequiresPaymentMethod: false })
      .where(eq(schema.storefrontPlans.id, setup.productPlan.id));
    const learner = await signUpLearner(
      setup.runtime,
      setup.world,
      "nocard@example.com",
    );
    await startTrial(setup, "product", learner.schoolAccountId);
    setup.clock.advance(5 * DAY);
    expect(await processTrialReminders(setup.runtime.db, setup.clock)).toBe(1);
    const [email] = reminders(await emailsTo(setup.runtime, "nocard@example.com"));
    expect(email!.text).toContain(
      "To keep your access after April 8, 2026, add a payment method before your trial ends.",
    );
    expect(email!.text).not.toContain("Your first payment");
    expect(email!.text).not.toContain("Unless you cancel");
    expect(email!.text).toContain(
      `/dashboard/products#product-${setup.product.publicId}`,
    );
    await setup.runtime.close();
  });

  it("sends the school's learner language", async () => {
    const setup = await setUpTrials();
    await setup.runtime.db
      .update(schema.schools)
      .set({ locale: "de" })
      .where(eq(schema.schools.id, setup.world.schoolA.id));
    const learner = await signUpLearner(setup.runtime, setup.world, "lena@example.com");
    await startTrial(setup, "product", learner.schoolAccountId);
    setup.clock.advance(5 * DAY);
    expect(await processTrialReminders(setup.runtime.db, setup.clock)).toBe(1);
    const [email] = reminders(await emailsTo(setup.runtime, "lena@example.com"));
    expect(email!.subject).toContain(
      "Deine kostenlose Testphase für Exam prep endet am 8. April 2026",
    );
    expect(email!.text).toContain("Wenn du nicht kündigst");
    await setup.runtime.close();
  });

  it("claims the reminder but sends nothing to an erased learner", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(
      setup.runtime,
      setup.world,
      "erase@example.com",
    );
    const trial = await startTrial(setup, "community", learner.schoolAccountId);
    await setup.runtime.db
      .update(schema.schoolAccounts)
      .set({ status: "deletion_pending" })
      .where(eq(schema.schoolAccounts.id, learner.schoolAccountId));
    setup.clock.advance(5 * DAY);
    await processTrialReminders(setup.runtime.db, setup.clock);
    expect(reminders(await emailsTo(setup.runtime, "erase@example.com"))).toEqual([]);
    expect(
      await reminderSentAt(setup, "community", trial.subscriptionId!),
    ).not.toBeNull();
    await setup.runtime.close();
  });
});
