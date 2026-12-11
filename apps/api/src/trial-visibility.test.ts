import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./test-learner-auth.js";
import {
  DAY,
  recordConversion,
  setUpTrials,
  signUpLearner,
  startTrial,
  type TrialSetup,
} from "./test-trial-fixtures.js";
import { trialStats } from "./trial-stats.js";

function adminHeaders(setup: TrialSetup) {
  return {
    cookie: setup.world.owner.sessionCookie,
    "x-school-id": setup.world.schoolA.publicId,
  };
}

async function adminGet(setup: TrialSetup, path: string) {
  return dispatch(setup.runtime, {
    method: "GET",
    path,
    headers: adminHeaders(setup),
  });
}

type TrialRow = {
  email?: string;
  trialing: boolean;
  trialEndsAt: string | null;
  trialConvertedAt: string | null;
};

/**
 * Four learners of one kind: on a trial, converted, cancelled by the learner
 * (still trialing until the end), and removed by staff.
 */
async function trialMix(setup: TrialSetup, resourceType: "product" | "community") {
  const learners = await Promise.all(
    ["trialing", "converted", "quit", "removed"].map((name) =>
      signUpLearner(setup.runtime, setup.world, `${name}@example.com`),
    ),
  );
  const now = setup.clock.now();
  const endsAt = new Date(now.getTime() + 7 * DAY);
  const trialing = await startTrial(setup, resourceType, learners[0]!.schoolAccountId);
  const converted = await startTrial(setup, resourceType, learners[1]!.schoolAccountId);
  await recordConversion(setup, resourceType, converted, `pay_${resourceType}_conv`);
  const quit = await startTrial(setup, resourceType, learners[2]!.schoolAccountId, {
    cancelAt: endsAt,
    status: "cancelled",
  });
  const removed = await startTrial(setup, resourceType, learners[3]!.schoolAccountId, {
    cancelAt: now,
    status: "cancelled",
  });
  await setup.runtime.db
    .update(schema.learnerMemberships)
    .set({ status: "expired" })
    .where(eq(schema.learnerMemberships.id, removed.membershipId));
  return { learners, trialing, converted, quit, removed, endsAt };
}

describe.serial("trial fields and the trialing filter", () => {
  it("marks product customers on a trial, and filters to them", async () => {
    const setup = await setUpTrials();
    const { endsAt } = await trialMix(setup, "product");
    const nonTrial = await signUpLearner(
      setup.runtime,
      setup.world,
      "plain@example.com",
    );
    await setup.runtime.db.insert(schema.learnerMemberships).values({
      id: crypto.randomUUID(),
      publicId: "mem_plain",
      schoolId: setup.world.schoolA.id,
      schoolAccountId: nonTrial.schoolAccountId,
      entityType: "product",
      entityId: setup.product.publicId,
      status: "active",
      createdAt: setup.clock.now(),
      updatedAt: setup.clock.now(),
    });

    const all = await adminGet(
      setup,
      `/v1/products/${setup.product.publicId}/customers`,
    );
    expect(all.status).toBe(200);
    const rows = new Map(
      (all.body as { items: TrialRow[] }).items.map((row) => [row.email, row]),
    );
    const iso = endsAt.toISOString();
    expect(rows.get("trialing@example.com")).toMatchObject({
      trialing: true,
      trialEndsAt: iso,
      trialConvertedAt: null,
      subscription: { trialing: true, trialEndsAt: iso },
    });
    expect(rows.get("converted@example.com")).toMatchObject({
      trialing: false,
      trialEndsAt: iso,
      trialConvertedAt: setup.clock.now().toISOString(),
    });
    expect(rows.get("quit@example.com")).toMatchObject({ trialing: true });
    expect(rows.get("removed@example.com")).toMatchObject({ trialing: false });
    expect(rows.get("plain@example.com")).toMatchObject({
      trialing: false,
      trialEndsAt: null,
      trialConvertedAt: null,
      subscription: null,
    });

    const filtered = await adminGet(
      setup,
      `/v1/products/${setup.product.publicId}/customers?trialing=true&limit=1`,
    );
    expect(filtered.status).toBe(200);
    const body = filtered.body as { items: TrialRow[]; total: number };
    expect(body.total).toBe(2);
    expect(body.items.map((row) => row.email)).toEqual(["quit@example.com"]);
    const unfiltered = await adminGet(
      setup,
      `/v1/products/${setup.product.publicId}/customers?trialing=false`,
    );
    expect((unfiltered.body as { total: number }).total).toBe(5);
    const invalid = await adminGet(
      setup,
      `/v1/products/${setup.product.publicId}/customers?trialing=yes`,
    );
    expect(invalid.status).toBe(400);

    // Once the trial end passes, no one is trialing.
    setup.clock.advance(8 * DAY);
    const later = await adminGet(
      setup,
      `/v1/products/${setup.product.publicId}/customers?trialing=true`,
    );
    expect((later.body as { total: number }).total).toBe(0);
    await setup.runtime.close();
  });

  it("marks community members on a trial, and filters to them", async () => {
    const setup = await setUpTrials();
    const { trialing, converted, quit, removed, endsAt } = await trialMix(
      setup,
      "community",
    );
    const path = `/v1/communities/${setup.community.publicId}/members`;
    const all = await adminGet(setup, path);
    expect(all.status).toBe(200);
    const rows = new Map(
      (all.body as { items: Array<TrialRow & { id: string }> }).items.map((row) => [
        row.id,
        row,
      ]),
    );
    const publicId = (membershipId: string) => `mem_${membershipId.slice(-12)}`;
    expect(rows.get(publicId(trialing.membershipId))).toMatchObject({
      trialing: true,
      trialEndsAt: endsAt.toISOString(),
      trialConvertedAt: null,
    });
    expect(rows.get(publicId(converted.membershipId))).toMatchObject({
      trialing: false,
      trialConvertedAt: setup.clock.now().toISOString(),
    });
    expect(rows.get(publicId(quit.membershipId))).toMatchObject({ trialing: true });
    expect(rows.get(publicId(removed.membershipId))).toMatchObject({ trialing: false });
    // Members without a subscription (the owner) aren't on a trial.
    const others = [...rows.values()].filter(
      (row) =>
        ![trialing, converted, quit, removed]
          .map((trial) => publicId(trial.membershipId))
          .includes(row.id),
    );
    for (const row of others) {
      expect(row).toMatchObject({ trialing: false, trialEndsAt: null });
    }

    const filtered = await adminGet(setup, `${path}?trialing=true`);
    expect(filtered.status).toBe(200);
    expect(
      (filtered.body as { items: Array<{ id: string }> }).items
        .map((row) => row.id)
        .sort(),
    ).toEqual([publicId(trialing.membershipId), publicId(quit.membershipId)].sort());
    expect((await adminGet(setup, `${path}?trialing=yes`)).status).toBe(400);

    // An updated member keeps its trial fields, so a filtered list stays right.
    const updated = await dispatch(setup.runtime, {
      method: "PATCH",
      path: `/v1/community-memberships/${publicId(trialing.membershipId)}`,
      headers: adminHeaders(setup),
      body: { role: "moderator" },
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ role: "moderator", trialing: true });
    await setup.runtime.close();
  });

  it("shows the learner the trial on their product subscription and community billing", async () => {
    const setup = await setUpTrials();
    await setup.runtime.db
      .update(schema.products)
      .set({ status: "published" })
      .where(eq(schema.products.id, setup.product.id));
    const learner = await signUpLearner(setup.runtime, setup.world, "me@example.com");
    const product = await startTrial(setup, "product", learner.schoolAccountId);
    await startTrial(setup, "community", learner.schoolAccountId);

    const products = await dispatch(setup.runtime, {
      method: "GET",
      path: "/v1/learner/products",
      headers: learner.headers,
    });
    expect(products.status).toBe(200);
    const [item] = (products.body as { items: Array<{ subscription: TrialRow }> })
      .items;
    expect(item!.subscription).toMatchObject({
      trialing: true,
      trialEndsAt: product.trialEndsAt.toISOString(),
      trialConvertedAt: null,
    });

    const communities = await dispatch(setup.runtime, {
      method: "GET",
      path: "/v1/learner/communities",
      headers: learner.headers,
    });
    expect(communities.status).toBe(200);
    const [community] = (
      communities.body as { items: Array<{ billing: TrialRow | null }> }
    ).items;
    expect(community!.billing).toMatchObject({
      trialing: true,
      trialConvertedAt: null,
    });
    await setup.runtime.close();
  });
});

describe.serial("trial figures on the overview and product analytics", () => {
  it("counts trials started and converted, with no revenue before conversion", async () => {
    const setup = await setUpTrials();
    const learners = await Promise.all(
      ["s1", "s2", "s3"].map((name) =>
        signUpLearner(setup.runtime, setup.world, `${name}@example.com`),
      ),
    );
    const productTrial = await startTrial(
      setup,
      "product",
      learners[0]!.schoolAccountId,
    );
    await startTrial(setup, "product", learners[1]!.schoolAccountId);
    const communityTrial = await startTrial(
      setup,
      "community",
      learners[2]!.schoolAccountId,
    );
    const overviewPath = "/v1/school/overview?range=30d";
    const analyticsPath = `/v1/products/${setup.product.publicId}/analytics?range=30d`;

    const before = await adminGet(setup, overviewPath);
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({
      sales: { amountMinor: 0 },
      trialsStarted: 3,
      trialsConverted: 0,
      trialConversionRate: 0,
    });
    const productBefore = await adminGet(setup, analyticsPath);
    expect(productBefore.status).toBe(200);
    expect(productBefore.body).toMatchObject({
      sales: { amountMinor: 0 },
      trialsStarted: 2,
      trialsConverted: 0,
      trialConversionRate: 0,
    });

    // Product sales are read through the checkout's items.
    await setup.runtime.db.insert(schema.checkoutItems).values({
      id: crypto.randomUUID(),
      publicId: "itm_conv_product",
      schoolId: setup.world.schoolA.id,
      storefrontCheckoutId: productTrial.attemptId,
      role: "main",
      entityType: "product",
      productId: setup.product.id,
      planId: setup.productPlan.id,
      currency: "USD",
      listAmountMinor: 2900,
      amountMinor: 2900,
      createdAt: setup.clock.now(),
    });
    setup.clock.advance(7 * DAY);
    await recordConversion(setup, "product", productTrial, "pay_conv_product");
    await recordConversion(setup, "community", communityTrial, "pay_conv_community");
    const after = await adminGet(setup, overviewPath);
    expect(after.body).toMatchObject({
      trialsStarted: 3,
      trialsConverted: 2,
      trialConversionRate: 2 / 3,
    });
    expect((after.body as { sales: { amountMinor: number } }).sales.amountMinor).toBe(
      2900 + 1200,
    );
    const productAfter = await adminGet(setup, analyticsPath);
    expect(productAfter.body).toMatchObject({
      sales: { amountMinor: 2900 },
      trialsStarted: 2,
      trialsConverted: 1,
      trialConversionRate: 0.5,
    });

    // Trials that started before the period aren't counted in it.
    setup.clock.advance(30 * DAY);
    expect((await adminGet(setup, "/v1/school/overview?range=7d")).body).toMatchObject({
      trialsStarted: 0,
      trialsConverted: 0,
      trialConversionRate: null,
    });
    await setup.runtime.close();
  });

  it("has a null rate when no trial started", () => {
    expect(trialStats([])).toEqual({
      trialsStarted: 0,
      trialsConverted: 0,
      trialConversionRate: null,
    });
    expect(
      trialStats([{ trialConvertedAt: new Date() }, { trialConvertedAt: null }]),
    ).toEqual({ trialsStarted: 2, trialsConverted: 1, trialConversionRate: 0.5 });
  });
});
