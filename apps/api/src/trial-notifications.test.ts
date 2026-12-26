import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  conversionAlertText,
  notifyPaymentSucceeded,
  notifyTrialEnded,
  notifyTrialStarted,
  queueTrialReminderEmail,
  trialAlertText,
} from "./purchase-notifications.js";
import {
  DAY,
  emailsTo,
  ownerNotifications,
  recordConversion,
  setUpTrials,
  signUpLearner,
  startTrial,
} from "./test-trial-fixtures.js";

describe("trial alert texts", () => {
  const product = {
    resourceType: "product" as const,
    title: "Exam prep",
    planName: "Monthly",
  };
  const community = { ...product, resourceType: "community" as const, title: "Club" };

  it("marks a new trial as a trial, with its end and first charge", () => {
    expect(
      trialAlertText({ ...product, trialDays: 7 }, "Ada", "$29.00", "April 8, 2026"),
    ).toEqual({
      title: "New trial: Exam prep",
      body: "Ada started a 7-day free trial of Exam prep (Monthly). It ends on April 8, 2026, when the first payment of $29.00 is due.",
    });
    expect(
      trialAlertText({ ...community, trialDays: 3 }, "Ada", "$12.00", "April 4, 2026"),
    ).toEqual({
      title: "New trial member: Club",
      body: "Ada joined Club on a 3-day free trial of the Monthly plan. It ends on April 4, 2026, when the first payment of $12.00 is due.",
    });
  });

  it("marks the first payment as converted from trial", () => {
    expect(conversionAlertText(product, "Ada", "$29.00").title).toBe(
      "Trial converted: Exam prep",
    );
    expect(conversionAlertText(community, "Ada", "$12.00").body).toBe(
      "Ada's free trial of Club on the Monthly plan converted to a paid subscription. First payment: $12.00.",
    );
  });
});

describe.serial("notifyTrialStarted", () => {
  it("emails the learner the trial start, not a welcome, and alerts the team once", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(setup.runtime, setup.world, "ada@example.com");
    const trial = await startTrial(setup, "product", learner.schoolAccountId);
    const input = { resourceType: "product" as const, checkoutId: trial.attemptId };
    await notifyTrialStarted(setup.runtime.db, input, setup.clock);
    await notifyTrialStarted(setup.runtime.db, input, setup.clock);

    const emails = await emailsTo(setup.runtime, "ada@example.com");
    const started = emails.filter((email) =>
      email.idempotencyKey.startsWith("trial-started:"),
    );
    expect(started).toHaveLength(1);
    expect(started[0]!.subject).toContain("Your free trial of Exam prep has started");
    expect(started[0]!.text).toContain("until April 8, 2026");
    expect(started[0]!.text).toContain("$29.00 a month");
    expect(started[0]!.text).toContain("cancel any time before April 8, 2026");
    // Longer trials get a reminder later, so no first-charge line here.
    expect(started[0]!.text).not.toContain("Your first payment");
    expect(started[0]!.text).toContain(
      `/dashboard/products#product-${setup.product.publicId}`,
    );
    expect(emails.some((email) => email.idempotencyKey.startsWith("receipt:"))).toBe(
      false,
    );

    const alerts = (await ownerNotifications(setup)).filter(
      (row) => row.type === "new_sale",
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.title).toBe("New trial: Exam prep");
    expect(alerts[0]!.href).toBe(`/products/${setup.product.publicId}/customers`);
    await setup.runtime.close();
  });

  it("dates the trial and its reminder in the school's time zone (#1373)", async () => {
    const setup = await setUpTrials();
    try {
      await setup.runtime.db
        .update(schema.schools)
        .set({ timeZone: "Asia/Kolkata" })
        .where(eq(schema.schools.id, setup.world.schoolA.id));
      const learner = await signUpLearner(setup.runtime, setup.world, "asha@example.com");
      const trial = await startTrial(setup, "product", learner.schoolAccountId);
      // 00:30 on April 9 in India, still April 8 in UTC.
      const trialEndsAt = new Date("2026-04-08T19:00:00.000Z");
      const [subscription] = await setup.runtime.db
        .update(schema.storefrontSubscriptions)
        .set({ trialEndsAt })
        .where(eq(schema.storefrontSubscriptions.checkoutId, trial.attemptId))
        .returning();
      const input = { resourceType: "product" as const, checkoutId: trial.attemptId };
      await notifyTrialStarted(setup.runtime.db, input, setup.clock);
      const ended = { resourceType: "product" as const, subscriptionId: subscription!.id };
      await queueTrialReminderEmail(setup.runtime.db, ended, setup.clock);
      setup.clock.advance(8 * DAY);
      await notifyTrialEnded(setup.runtime.db, ended, setup.clock);

      const emails = await emailsTo(setup.runtime, "asha@example.com");
      for (const key of ["trial-started:", "trial-reminder:", "trial-ended:"]) {
        const email = emails.find((sent) => sent.idempotencyKey.startsWith(key));
        expect(email?.text).toContain("April 9, 2026");
        expect(email?.text).not.toContain("April 8, 2026");
      }
      const alert = (await ownerNotifications(setup)).find(
        (row) => row.type === "new_sale",
      );
      expect(alert?.body).toContain("April 9, 2026");
    } finally {
      await setup.runtime.close();
    }
  });

  it("names the first charge for trials of 3 days or fewer", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(
      setup.runtime,
      setup.world,
      "short@example.com",
    );
    const trial = await startTrial(setup, "community", learner.schoolAccountId, {
      trialDays: 3,
    });
    await notifyTrialStarted(
      setup.runtime.db,
      { resourceType: "community", checkoutId: trial.attemptId },
      setup.clock,
    );
    const [email] = await emailsTo(setup.runtime, "short@example.com");
    expect(email!.subject).toContain(
      `Your free trial of ${setup.community.name} has started`,
    );
    expect(email!.text).toContain(
      "Your first payment of $12.00 will be taken on April 4, 2026.",
    );
    expect(email!.text).toContain("/dashboard");
    const alerts = (await ownerNotifications(setup)).filter(
      (row) => row.type === "new_sale",
    );
    expect(alerts.map((row) => row.title)).toEqual([
      `New trial member: ${setup.community.name}`,
    ]);
    await setup.runtime.close();
  });

  it("falls back to the attempt's trial end, and tells no-card trials to add a card", async () => {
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
    const trial = await startTrial(setup, "product", learner.schoolAccountId, {
      trialDays: 2,
      withoutSubscription: true,
    });
    await notifyTrialStarted(
      setup.runtime.db,
      { resourceType: "product", checkoutId: trial.attemptId },
      setup.clock,
    );
    const [email] = await emailsTo(setup.runtime, "nocard@example.com");
    expect(email!.text).toContain("until April 3, 2026");
    expect(email!.text).toContain("add a payment method");
    expect(email!.text).not.toContain("Your first payment");
    await setup.runtime.close();
  });

  it("sends the school's learner language", async () => {
    const setup = await setUpTrials();
    await setup.runtime.db
      .update(schema.schools)
      .set({ locale: "de" })
      .where(eq(schema.schools.id, setup.world.schoolA.id));
    const learner = await signUpLearner(setup.runtime, setup.world, "lena@example.com");
    const trial = await startTrial(setup, "product", learner.schoolAccountId);
    await notifyTrialStarted(
      setup.runtime.db,
      { resourceType: "product", checkoutId: trial.attemptId },
      setup.clock,
    );
    const [email] = await emailsTo(setup.runtime, "lena@example.com");
    expect(email!.subject).toContain(
      "Deine kostenlose Testphase für Exam prep hat begonnen",
    );
    await setup.runtime.close();
  });

  it("does nothing for an attempt that isn't a started trial, and never throws", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(setup.runtime, setup.world, "none@example.com");
    const trial = await startTrial(setup, "product", learner.schoolAccountId);
    await setup.runtime.db
      .update(schema.storefrontCheckoutAttempts)
      .set({ status: "cancelled" })
      .where(eq(schema.storefrontCheckoutAttempts.id, trial.attemptId));
    await notifyTrialStarted(
      setup.runtime.db,
      { resourceType: "product", checkoutId: trial.attemptId },
      setup.clock,
    );
    // Not a uuid: the query fails, and the caller still isn't failed.
    await notifyTrialStarted(
      setup.runtime.db,
      { resourceType: "community", checkoutId: "not-a-uuid" },
      setup.clock,
    );
    expect(await emailsTo(setup.runtime, "none@example.com")).toEqual([]);
    expect(
      (await ownerNotifications(setup)).filter((row) => row.type === "new_sale"),
    ).toEqual([]);
    await setup.runtime.close();
  });
});

describe.serial("notifyTrialEnded", () => {
  it("emails the learner once, with a link to subscribe", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(
      setup.runtime,
      setup.world,
      "ended@example.com",
    );
    const trial = await startTrial(setup, "community", learner.schoolAccountId, {
      cancelAt: new Date(setup.clock.now().getTime() + 7 * DAY),
    });
    setup.clock.advance(8 * DAY);
    const input = {
      resourceType: "community" as const,
      subscriptionId: trial.subscriptionId!,
    };
    await notifyTrialEnded(setup.runtime.db, input, setup.clock);
    await notifyTrialEnded(setup.runtime.db, input, setup.clock);
    const emails = await emailsTo(setup.runtime, "ended@example.com");
    expect(emails).toHaveLength(1);
    expect(emails[0]!.subject).toContain(
      `Your free trial of ${setup.community.name} has ended`,
    );
    expect(emails[0]!.text).toContain("ended on April 8, 2026");
    expect(emails[0]!.text).toContain(`/p/${setup.community.slug}`);
    await setup.runtime.close();
  });

  it("sends nothing for a converted trial", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(setup.runtime, setup.world, "paid@example.com");
    const trial = await startTrial(setup, "product", learner.schoolAccountId, {
      trialConvertedAt: new Date(setup.clock.now().getTime() + 7 * DAY),
    });
    await notifyTrialEnded(
      setup.runtime.db,
      { resourceType: "product", subscriptionId: trial.subscriptionId! },
      setup.clock,
    );
    expect(await emailsTo(setup.runtime, "paid@example.com")).toEqual([]);
    await setup.runtime.close();
  });
});

describe.serial("notifyPaymentSucceeded after a trial", () => {
  for (const resourceType of ["product", "community"] as const) {
    it(`sends a ${resourceType} receipt and a converted-from-trial alert`, async () => {
      const setup = await setUpTrials();
      const learner = await signUpLearner(
        setup.runtime,
        setup.world,
        "convert@example.com",
      );
      const trial = await startTrial(setup, resourceType, learner.schoolAccountId);
      await notifyTrialStarted(
        setup.runtime.db,
        { resourceType, checkoutId: trial.attemptId },
        setup.clock,
      );
      setup.clock.advance(7 * DAY);
      await recordConversion(setup, resourceType, trial, `pay_convert_${resourceType}`);
      await notifyPaymentSucceeded(
        setup.runtime.db,
        { resourceType, providerPaymentId: `pay_convert_${resourceType}` },
        setup.clock,
      );

      const title = resourceType === "product" ? "Exam prep" : setup.community.name;
      const receipts = (await emailsTo(setup.runtime, "convert@example.com")).filter(
        (email) => email.idempotencyKey.startsWith("receipt:"),
      );
      expect(receipts).toHaveLength(1);
      expect(receipts[0]!.subject).toContain(`Your receipt for ${title}`);
      expect(receipts[0]!.text).toContain(
        `Your free trial of ${title} has ended and your subscription has started.`,
      );
      // The receipt, not the first-purchase welcome.
      expect(receipts[0]!.text).not.toContain("You now have access");

      const alerts = (await ownerNotifications(setup)).filter(
        (row) => row.type === "new_sale",
      );
      expect(alerts.map((row) => row.title)).toEqual([
        resourceType === "product"
          ? `New trial: ${title}`
          : `New trial member: ${title}`,
        `Trial converted: ${title}`,
      ]);
      // No first-sale celebration and no second new-member alert.
      expect(
        (await ownerNotifications(setup)).filter((row) => row.type === "first_sale"),
      ).toEqual([]);
      await setup.runtime.close();
    });
  }

  it("treats a later payment as a renewal", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(
      setup.runtime,
      setup.world,
      "renew@example.com",
    );
    const trial = await startTrial(setup, "product", learner.schoolAccountId);
    setup.clock.advance(7 * DAY);
    await recordConversion(setup, "product", trial, "pay_first");
    await notifyPaymentSucceeded(
      setup.runtime.db,
      { resourceType: "product", providerPaymentId: "pay_first" },
      setup.clock,
    );
    setup.clock.advance(30 * DAY);
    await recordConversion(setup, "product", trial, "pay_second");
    await notifyPaymentSucceeded(
      setup.runtime.db,
      { resourceType: "product", providerPaymentId: "pay_second" },
      setup.clock,
    );
    const receipts = (await emailsTo(setup.runtime, "renew@example.com")).filter(
      (email) => email.idempotencyKey.startsWith("receipt:"),
    );
    expect(receipts.map((email) => email.subject.split(" | ")[0])).toEqual([
      "Your receipt for Exam prep",
      "Payment received for Exam prep",
    ]);
    const alerts = (await ownerNotifications(setup)).filter(
      (row) => row.type === "new_sale",
    );
    expect(alerts.map((row) => row.title)).toEqual(["Trial converted: Exam prep"]);
    await setup.runtime.close();
  });
});
