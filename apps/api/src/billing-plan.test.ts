import { describe, expect, it } from "bun:test";
import { eq, like } from "drizzle-orm";
import { composeBilling } from "./billing.js";
import * as billingSchema from "./db/schema/billing.generated.js";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";

async function setup() {
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  return { runtime, world, clock };
}

const owner = (world: SeededWorld) => ({
  cookie: world.owner.sessionCookie,
  "x-school-id": world.schoolA.publicId,
});

type Plan = {
  billingAvailable: boolean;
  plan: string | null;
  interval: string | null;
  status: string | null;
  amountMinor: number | null;
  currency: string | null;
  cancelAtPeriodEnd: boolean;
  canCancel: boolean;
  canResume: boolean;
};

describe("billing composition", () => {
  it("refuses to run production cloud billing on the fake provider", async () => {
    const { runtime, clock } = await setup();
    const previous = { nodeEnv: process.env.NODE_ENV, provider: process.env.BILLING_PROVIDER };
    process.env.NODE_ENV = "production";
    delete process.env.BILLING_PROVIDER;
    try {
      await expect(composeBilling(runtime.db, clock, { mode: "cloud" })).rejects.toThrow(
        "billing_provider_required_in_production",
      );
      // OSS needs no provider.
      await composeBilling(runtime.db, clock, { mode: "oss" });
    } finally {
      process.env.NODE_ENV = previous.nodeEnv;
      if (previous.provider === undefined) delete process.env.BILLING_PROVIDER;
      else process.env.BILLING_PROVIDER = previous.provider;
    }
    await runtime.close();
  });
});

describe("school plan", () => {
  it("shows the school's paid plan with its price", async () => {
    const { runtime, world } = await setup();
    const response = await dispatch(runtime, {
      method: "GET",
      path: "/v1/school/billing",
      headers: owner(world),
    });
    expect(response.status).toBe(200);
    expect(response.body as Plan).toMatchObject({
      billingAvailable: true,
      plan: "pro",
      interval: "month",
      status: "active",
      currency: "USD",
      cancelAtPeriodEnd: false,
      canCancel: true,
      canResume: false,
    });
    expect((response.body as Plan).amountMinor).toBeGreaterThan(0);
    await runtime.close();
  });

  it("shows the discounted price to a school that pays with a discount code", async () => {
    const { runtime, world } = await setup();
    const { billing, fake } = runtime.billing;
    const read = async () =>
      (await dispatch(runtime, {
        method: "GET",
        path: "/v1/school/billing",
        headers: owner(world),
      })).body as Plan;
    const list = (await read()).amountMinor!;
    const [subscription] = await runtime.db
      .select({ id: billingSchema.billingSubscriptions.providerSubscriptionId })
      .from(billingSchema.billingSubscriptions)
      .where(eq(billingSchema.billingSubscriptions.billableEntityId, world.schoolA.id));
    const discount = async (codes: string[], type: string) => {
      fake.setSubscriptionDiscounts(subscription!.id, codes);
      await billing.ingestWebhook({
        provider: "fake",
        raw: fake.signWebhook(JSON.stringify({ type, data: { subscription_id: subscription!.id } })),
      });
      await billing.runWebhookInboxBatch({ workerId: "test-webhooks" });
    };

    fake.seedDiscount("CLASSIC", { type: "flat", amount: 1_400 });
    await discount(["CLASSIC"], "subscription.updated");
    expect(await read()).toMatchObject({ amountMinor: list - 1_400, currency: "USD" });

    // A free school shows 0, not the full price.
    fake.seedDiscount("FREE", { amount: 10_000 });
    await discount(["FREE"], "subscription.updated");
    expect((await read()).amountMinor).toBe(0);

    await discount([], "subscription.updated");
    expect((await read()).amountMinor).toBe(list);
    await runtime.close();
  });

  it("cancels at the period end, resumes, and keeps an audit trail", async () => {
    const { runtime, world } = await setup();
    const cancelled = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/billing/cancel",
      headers: owner(world),
      body: {},
    });
    expect(cancelled.status).toBe(200);
    const afterCancel = (cancelled.body as { plan: Plan }).plan;
    expect(afterCancel.plan).toBe("pro");
    expect(afterCancel.cancelAtPeriodEnd).toBe(true);
    expect(afterCancel.canCancel).toBe(false);
    expect(afterCancel.canResume).toBe(true);

    const resumed = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/billing/resume",
      headers: owner(world),
      body: {},
    });
    expect(resumed.status).toBe(200);
    const afterResume = (resumed.body as { plan: Plan }).plan;
    expect(afterResume.cancelAtPeriodEnd).toBe(false);
    expect(afterResume.canCancel).toBe(true);

    const audit = await runtime.db
      .select({ action: schema.auditEvents.action })
      .from(schema.auditEvents)
      .where(like(schema.auditEvents.action, "billing.%"));
    expect(audit.length).toBeGreaterThan(0);
    await runtime.close();
  });

  it("lets a new owner cancel the plan the previous owner pays for, but not resume it", async () => {
    // Handing over a school needs a recent sign-in, stamped with the real time.
    const clock = freezeRuntimeClock(new Date());
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const newOwner = {
      cookie: world.member.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const post = (path: string, headers: Record<string, string>, body: unknown = {}) =>
      dispatch(runtime, { method: "POST", path, headers, body });
    const transferred = await post("/v1/school/team/transfer-ownership", owner(world), {
      targetMemberId: world.member.id,
    });
    expect(transferred.status).toBe(200);

    const cancelled = await post("/v1/school/billing/cancel", newOwner);
    expect(cancelled.status).toBe(200);
    expect((cancelled.body as { plan: Plan }).plan).toMatchObject({
      cancelAtPeriodEnd: true,
      canCancel: false,
      canResume: false,
    });
    const [entry] = await runtime.db
      .select({ actorId: schema.auditEvents.actorId })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.action, "school.plan_cancelled"));
    expect(entry?.actorId).toBe(world.member.id);

    const resumed = await post("/v1/school/billing/resume", newOwner);
    expect(resumed.status).toBe(409);
    expect(resumed.body).toMatchObject({
      details: { reason: "plan_paid_by_previous_owner" },
    });
    await runtime.close();
  });

  it("says when there is no plan to cancel or resume", async () => {
    const { runtime, world } = await setup();
    await runtime.db.delete(billingSchema.billingPlanStates);
    await runtime.db.delete(billingSchema.billingSubscriptions);
    for (const action of ["cancel", "resume"]) {
      const response = await dispatch(runtime, {
        method: "POST",
        path: `/v1/school/billing/${action}`,
        headers: owner(world),
        body: {},
      });
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ details: { reason: "subscription_required" } });
    }
    await runtime.close();
  });

  it("doesn't ask an owner who signed in a while ago to sign in again", async () => {
    // Creators often reach billing long after signing in, for example at the
    // end of onboarding. Sessions are stamped with the real time, so run the
    // API two hours after this owner signed in.
    const clock = freezeRuntimeClock(new Date(Date.now() + 2 * 60 * 60 * 1000));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const cancelled = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/billing/cancel",
      headers: owner(world),
      body: {},
    });
    expect(cancelled.status).toBe(200);
    await runtime.close();
  });

  it("uses each grant once and leaves none behind", async () => {
    const { runtime, world } = await setup();
    await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/billing/cancel",
      headers: owner(world),
      body: {},
    });
    const leftovers = await runtime.db.select().from(schema.verification);
    expect(leftovers.filter((row) => row.identifier.startsWith("billing"))).toHaveLength(0);
    await runtime.close();
  });

  it("is for the owner's browser session only", async () => {
    const { runtime, world } = await setup();
    for (const [method, path] of [
      ["GET", "/v1/school/billing"],
      ["POST", "/v1/school/billing/cancel"],
      ["POST", "/v1/school/billing/resume"],
    ] as const) {
      const viaToken = await dispatch(runtime, {
        method,
        path,
        headers: {
          authorization: `Bearer ${world.owner.oauthToken}`,
          "x-school-id": world.schoolA.publicId,
        },
        ...(method === "POST" ? { body: {} } : {}),
      });
      expect(viaToken.status).toBe(403);
      const anonymous = await dispatch(runtime, {
        method,
        path,
        headers: { "x-school-id": world.schoolA.publicId },
        ...(method === "POST" ? { body: {} } : {}),
      });
      expect(anonymous.status).toBe(401);
    }
    await runtime.close();
  });

  it("reports no billing in OSS", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    const world = await seedWorld(runtime, clock);
    const plan = await dispatch(runtime, {
      method: "GET",
      path: "/v1/school/billing",
      headers: owner(world),
    });
    expect(plan.body as Plan).toMatchObject({ billingAvailable: false, plan: null, canCancel: false });
    const cancel = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/billing/cancel",
      headers: owner(world),
      body: {},
    });
    expect(cancel.status).toBe(400);
    await runtime.close();
  });
});
