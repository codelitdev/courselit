import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { listLearnerPurchases } from "./learner-purchases.js";
import {
  DAY,
  recordConversion,
  setUpTrials,
  signUpLearner,
  startTrial,
} from "./test-trial-fixtures.js";
import { dispatch } from "./test-learner-auth.js";

describe.serial("learner purchases: free trials", () => {
  it("lists each unconverted trial, products and communities, with its end", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(
      setup.runtime,
      setup.world,
      "trial@example.com",
    );
    const other = await signUpLearner(setup.runtime, setup.world, "other@example.com");
    const product = await startTrial(setup, "product", learner.schoolAccountId);
    setup.clock.advance(1000);
    const community = await startTrial(setup, "community", learner.schoolAccountId, {
      trialDays: 14,
      cancelAt: new Date(setup.clock.now().getTime() + 14 * DAY),
    });
    await startTrial(setup, "product", other.schoolAccountId);

    const response = await dispatch(setup.runtime, {
      method: "GET",
      path: "/v1/learner/purchases",
      headers: learner.headers,
    });
    expect(response.status).toBe(200);
    const items = (response.body as { items: Array<Record<string, unknown>> }).items;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      orderId: community.attemptPublicId,
      paymentId: null,
      resourceType: "community",
      resourceId: setup.community.publicId,
      planName: "Members",
      planKind: "subscription",
      amountMinor: 0,
      status: "trialing",
      trialEndsAt: community.trialEndsAt.toISOString(),
      trialEndedAt: null,
    });
    expect(items[1]).toMatchObject({
      orderId: product.attemptPublicId,
      resourceType: "product",
      resourceId: setup.product.publicId,
      productSlug: setup.product.slug,
      status: "trialing",
      trialEndsAt: product.trialEndsAt.toISOString(),
    });
    await setup.runtime.close();
  });

  it("shows a trial whose access was removed early, or taken over, as ended then", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(setup.runtime, setup.world, "gone@example.com");
    const product = await startTrial(setup, "product", learner.schoolAccountId);
    const community = await startTrial(setup, "community", learner.schoolAccountId);
    setup.clock.advance(2 * DAY);
    const removedAt = setup.clock.now();
    // Staff removed the product trial; a later checkout took the community over.
    await setup.runtime.db
      .update(schema.learnerMemberships)
      .set({ status: "expired", updatedAt: removedAt })
      .where(eq(schema.learnerMemberships.id, product.membershipId));
    await setup.runtime.db
      .update(schema.learnerMemberships)
      .set({ sessionId: "chk_later", updatedAt: removedAt })
      .where(eq(schema.learnerMemberships.id, community.membershipId));

    const items = await listLearnerPurchases(setup.runtime.db, {
      schoolId: setup.world.schoolA.id,
      schoolAccountId: learner.schoolAccountId,
      now: setup.clock.now(),
    });
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.status).toBe("trialing");
      expect(item.trialEndedAt).toBe(removedAt.toISOString());
    }

    // Revoked by the trial-end job after the end: it ended at the trial end.
    setup.clock.advance(10 * DAY);
    await setup.runtime.db
      .update(schema.learnerMemberships)
      .set({ updatedAt: setup.clock.now() })
      .where(eq(schema.learnerMemberships.id, product.membershipId));
    const later = await listLearnerPurchases(setup.runtime.db, {
      schoolId: setup.world.schoolA.id,
      schoolAccountId: learner.schoolAccountId,
      now: setup.clock.now(),
    });
    expect(
      later.find((item) => item.orderId === product.attemptPublicId)?.trialEndedAt,
    ).toBe(product.trialEndsAt.toISOString());
    await setup.runtime.close();
  });

  it("shows a converted trial as its payments only", async () => {
    const setup = await setUpTrials();
    const learner = await signUpLearner(setup.runtime, setup.world, "paid@example.com");
    const trial = await startTrial(setup, "product", learner.schoolAccountId);
    setup.clock.advance(7 * DAY);
    await recordConversion(setup, "product", trial, "pay_converted");

    const items = await listLearnerPurchases(setup.runtime.db, {
      schoolId: setup.world.schoolA.id,
      schoolAccountId: learner.schoolAccountId,
      now: setup.clock.now(),
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      orderId: trial.attemptPublicId,
      status: "paid",
      amountMinor: 2900,
      trialEndsAt: null,
    });
    expect(items[0]!.paymentId).not.toBeNull();
    await setup.runtime.close();
  });
});
