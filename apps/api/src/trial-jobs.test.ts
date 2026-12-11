import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  DAY,
  emailsTo,
  membershipStatus,
  setUpTrials,
  signUpLearner,
  startTrial,
} from "./test-trial-fixtures.js";
import { processTrialEnds } from "./trial-jobs.js";

function trialEndedEmails(emails: Awaited<ReturnType<typeof emailsTo>>) {
  return emails.filter((email) => email.idempotencyKey.startsWith("trial-ended:"));
}

describe.serial("processTrialEnds", () => {
  for (const resourceType of ["product", "community"] as const) {
    it(`ends a cancelled ${resourceType} trial once its end passes, once`, async () => {
      const setup = await setUpTrials();
      const learner = await signUpLearner(
        setup.runtime,
        setup.world,
        "quit@example.com",
      );
      const trial = await startTrial(setup, resourceType, learner.schoolAccountId, {
        cancelAt: new Date(setup.clock.now().getTime() + 7 * DAY),
      });

      // Still trialing: access stays.
      setup.clock.advance(6 * DAY);
      expect(await processTrialEnds(setup.runtime.db, setup.clock)).toBe(0);
      expect(await membershipStatus(setup.runtime, trial.membershipId)).toBe("active");

      setup.clock.advance(1 * DAY);
      expect(await processTrialEnds(setup.runtime.db, setup.clock)).toBe(1);
      expect(await membershipStatus(setup.runtime, trial.membershipId)).toBe("expired");
      // The provider subscription was already cancelled; nothing was cancelled again.
      const emails = trialEndedEmails(
        await emailsTo(setup.runtime, "quit@example.com"),
      );
      expect(emails).toHaveLength(1);
      expect(emails[0]!.subject).toContain("has ended");

      // Idempotent: a second run (or a parallel worker) does nothing.
      expect(await processTrialEnds(setup.runtime.db, setup.clock)).toBe(0);
      expect(
        trialEndedEmails(await emailsTo(setup.runtime, "quit@example.com")),
      ).toHaveLength(1);
      await setup.runtime.close();
    });
  }

  it("ends trials the provider already cancelled or expired", async () => {
    const setup = await setUpTrials();
    const a = await signUpLearner(setup.runtime, setup.world, "a@example.com");
    const b = await signUpLearner(setup.runtime, setup.world, "b@example.com");
    const cancelled = await startTrial(setup, "product", a.schoolAccountId, {
      status: "cancelled",
    });
    const expired = await startTrial(setup, "community", b.schoolAccountId, {
      status: "expired",
    });
    setup.clock.advance(8 * DAY);
    expect(await processTrialEnds(setup.runtime.db, setup.clock)).toBe(2);
    expect(await membershipStatus(setup.runtime, cancelled.membershipId)).toBe(
      "expired",
    );
    expect(await membershipStatus(setup.runtime, expired.membershipId)).toBe("expired");
    await setup.runtime.close();
  });

  it("leaves converted, still-running and uncancelled trials alone", async () => {
    const setup = await setUpTrials();
    const learners = await Promise.all(
      ["c1", "c2", "c3", "c4"].map((name) =>
        signUpLearner(setup.runtime, setup.world, `${name}@example.com`),
      ),
    );
    const endsAt = new Date(setup.clock.now().getTime() + 7 * DAY);
    const converted = await startTrial(setup, "product", learners[0]!.schoolAccountId, {
      cancelAt: endsAt,
      trialConvertedAt: endsAt,
    });
    // Not cancelled: the provider charges at the end, so the job keeps out.
    const renewing = await startTrial(setup, "community", learners[1]!.schoolAccountId);
    const longer = await startTrial(setup, "product", learners[2]!.schoolAccountId, {
      trialDays: 30,
      cancelAt: new Date(setup.clock.now().getTime() + 30 * DAY),
    });
    // Access already gone (e.g. the webhook ended it): no second email.
    const revoked = await startTrial(setup, "community", learners[3]!.schoolAccountId, {
      status: "cancelled",
    });
    await setup.runtime.db
      .update(schema.learnerMemberships)
      .set({ status: "expired" })
      .where(eq(schema.learnerMemberships.id, revoked.membershipId));

    setup.clock.advance(8 * DAY);
    expect(await processTrialEnds(setup.runtime.db, setup.clock)).toBe(0);
    for (const trial of [converted, renewing, longer]) {
      expect(await membershipStatus(setup.runtime, trial.membershipId)).toBe("active");
    }
    expect(trialEndedEmails(await emailsTo(setup.runtime, "c4@example.com"))).toEqual(
      [],
    );
    await setup.runtime.close();
  });

  for (const resourceType of ["product", "community"] as const) {
    it(`leaves a ${resourceType} trial set to cancel after its end, which converts first`, async () => {
      const setup = await setUpTrials();
      const learner = await signUpLearner(
        setup.runtime,
        setup.world,
        "later@example.com",
      );
      const endsAt = new Date(setup.clock.now().getTime() + 7 * DAY);
      // A cancel at a later period end: the trial converts before then.
      const trial = await startTrial(setup, resourceType, learner.schoolAccountId, {
        trialEndsAt: endsAt,
        cancelAt: new Date(endsAt.getTime() + 30 * DAY),
      });
      setup.clock.advance(8 * DAY);
      expect(await processTrialEnds(setup.runtime.db, setup.clock)).toBe(0);
      expect(await membershipStatus(setup.runtime, trial.membershipId)).toBe("active");
      await setup.runtime.close();
    });
  }

  it("leaves access a later checkout took over", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(setup.runtime, setup.world, "back@example.com");
    const trial = await startTrial(setup, "product", learner.schoolAccountId, {
      status: "cancelled",
    });
    await setup.runtime.db
      .update(schema.learnerMemberships)
      .set({ sessionId: "chk_later" })
      .where(eq(schema.learnerMemberships.id, trial.membershipId));
    setup.clock.advance(8 * DAY);
    expect(await processTrialEnds(setup.runtime.db, setup.clock)).toBe(0);
    expect(await membershipStatus(setup.runtime, trial.membershipId)).toBe("active");
    await setup.runtime.close();
  });
});
