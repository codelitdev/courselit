// Phase 3 of free trials: trial settings on product and community plans
// (validation, staff vs public responses, the webhook re-sync on a school's
// first trial), the trial capability on payment settings, the trial on
// checkout sessions, and discount codes on trial checkouts.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import {
  PAYMENT_TRIAL_CAPABILITIES,
  type TrialCapability,
} from "@courselit/api-contract";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { parseStoredPaymentSettings } from "./payments.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";
import { signUpLearner } from "./test-trial-fixtures.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

const NOW = new Date("2026-05-01T00:00:00.000Z");
const DAY = 86_400_000;

process.env.AUTH_SECRET ??= "integration-test-auth-secret";

const originalFetch = globalThis.fetch;

/**
 * Every runtime `setup` creates, closed after each test. An open runtime keeps
 * its PGlite instance and auth server alive, and its `fetch` wrapper chains
 * every earlier runtime into memory, so leaking them adds gigabytes.
 */
const openRuntimes: Runtime[] = [];

afterEach(async () => {
  // Newest first: each runtime restores the `fetch` it wrapped.
  for (const runtime of openRuntimes.splice(0).reverse()) await runtime.close();
  globalThis.fetch = originalFetch;
});

type Env = Awaited<ReturnType<typeof setup>>;

/**
 * A school with a published course and an enabled community. With `provider`
 * the app runs on a test payment provider; without, the school's saved
 * payment settings decide.
 */
async function setup(options: { provider?: MemoryPaymentProvider | null } = {}) {
  const clock = freezeRuntimeClock(NOW);
  const provider =
    options.provider === null
      ? undefined
      : (options.provider ?? new MemoryPaymentProvider());
  const runtime = await createPgliteRuntime({ clock, paymentProvider: provider });
  openRuntimes.push(runtime);
  const world = await seedWorld(runtime, clock);
  const admin = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  const product = await dispatch(runtime, {
    method: "POST",
    path: "/v1/products",
    headers: admin,
    body: { kind: "course", title: "Exam prep", description: "" },
  });
  expect(product.status).toBe(201);
  const productId = (product.body as { id: string }).id;
  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community!.id));
  return { clock, runtime, world, admin, provider, productId, community: community! };
}

const SUBSCRIPTION = {
  name: "Monthly",
  type: "subscription",
  subscriptionMonthlyAmount: 29,
  billingInterval: "month",
};

/** Creates a product plan, then publishes the product (which needs a plan). */
async function createProductPlan(env: Env, body: Record<string, unknown>) {
  const created = await dispatch(env.runtime, {
    method: "POST",
    path: `/v1/products/${env.productId}/plans`,
    headers: env.admin,
    body,
  });
  if (created.status === 201) {
    await ensureLiveLesson(env.runtime, env.productId);
    const published = await dispatch(env.runtime, {
      method: "PATCH",
      path: `/v1/products/${env.productId}`,
      headers: env.admin,
      body: { status: "published" },
    });
    expect(published.status).toBe(200);
  }
  return created;
}

async function createCommunityPlan(env: Env, body: Record<string, unknown>) {
  return dispatch(env.runtime, {
    method: "POST",
    path: `/v1/communities/${env.community.publicId}/plans`,
    headers: env.admin,
    body,
  });
}

async function patchPlan(env: Env, planId: string, body: Record<string, unknown>) {
  return dispatch(env.runtime, {
    method: "PATCH",
    path: `/v1/plans/${planId}`,
    headers: env.admin,
    body,
  });
}

function reason(response: { body: unknown }) {
  return (response.body as { details?: { reason?: string } }).details?.reason;
}

function idOf(response: { body: unknown }) {
  return (response.body as { id: string }).id;
}

async function requireApproval(env: Env) {
  await env.runtime.db
    .update(schema.communities)
    .set({ autoAcceptMembers: false })
    .where(eq(schema.communities.id, env.community.id));
}

async function storedPlan(env: Env, publicId: string) {
  const [row] = await env.runtime.db
    .select()
    .from(schema.storefrontPlans)
    .where(eq(schema.storefrontPlans.publicId, publicId));
  return row!;
}

describe("plan trial settings", () => {
  it("saves a trial on a product subscription plan and changes it for new sign-ups", async () => {
    const env = await setup();
    const created = await createProductPlan(env, { ...SUBSCRIPTION, trialDays: 7 });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      trialDays: 7,
      trialRequiresPaymentMethod: true,
    });
    const planId = idOf(created);

    // A provider that takes trials without a card.
    const noCard = await patchPlan(env, planId, {
      trialDays: 14,
      trialRequiresPaymentMethod: false,
    });
    expect(noCard.status).toBe(200);
    expect(noCard.body).toMatchObject({
      trialDays: 14,
      trialRequiresPaymentMethod: false,
    });
    expect(await storedPlan(env, planId)).toMatchObject({
      trialDays: 14,
      trialRequiresPaymentMethod: false,
    });

    // Removing the trial.
    const removed = await patchPlan(env, planId, { trialDays: null });
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ trialDays: null });
  });

  it("keeps a started trial's length when the plan's trial changes", async () => {
    const env = await setup();
    const planId = idOf(
      await createProductPlan(env, { ...SUBSCRIPTION, trialDays: 7 }),
    );
    const learner = await signUpLearner(env.runtime, env.world, "early@example.com");
    const session = await openSession(
      env,
      { productId: env.productId },
      planId,
      learner.headers,
    );
    const started = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/checkout-sessions/${session.id}/checkout`,
      headers: learner.headers,
      body: { returnUrl: "http://localhost:3000/checkout" },
    });
    expect(started.status).toBe(201);
    expect((await patchPlan(env, planId, { trialDays: 30 })).status).toBe(200);
    const [attempt] = await env.runtime.db
      .select()
      .from(schema.storefrontCheckoutAttempts)
      .where(
        eq(schema.storefrontCheckoutAttempts.schoolAccountId, learner.schoolAccountId),
      );
    expect(attempt).toMatchObject({
      trialDays: 7,
      trialEndsAt: new Date(NOW.getTime() + 7 * DAY),
    });
  });

  it("refuses a trial on plans that aren't subscriptions", async () => {
    const env = await setup();
    const oneTime = await createProductPlan(env, {
      name: "Once",
      type: "onetime",
      oneTimeAmount: 50,
      trialDays: 7,
    });
    expect(oneTime.status).toBe(400);
    expect(reason(oneTime)).toBe("trial_needs_subscription");

    const planId = idOf(
      await createProductPlan(env, { ...SUBSCRIPTION, trialDays: 7 }),
    );
    // Changing the kind away and asking for a trial in the same request.
    const refused = await patchPlan(env, planId, {
      type: "onetime",
      oneTimeAmount: 50,
      trialDays: 7,
    });
    expect(refused.status).toBe(400);
    expect(reason(refused)).toBe("trial_needs_subscription");
    // Changing the kind away clears the trial.
    const changed = await patchPlan(env, planId, {
      type: "onetime",
      oneTimeAmount: 50,
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ kind: "one_time", trialDays: null });
    expect((await storedPlan(env, planId)).trialDays).toBeNull();
  });

  it("refuses trials outside 1-90 days or the provider's limit", async () => {
    const provider = new MemoryPaymentProvider();
    const env = await setup({ provider });
    for (const trialDays of [0, 91, 2.5]) {
      const response = await createProductPlan(env, { ...SUBSCRIPTION, trialDays });
      expect(response.status).toBe(400);
      expect((response.body as { code: string }).code).toBe("validation_failed");
    }
    provider.trials = { ...PAYMENT_TRIAL_CAPABILITIES.stripe, maxDays: 30 };
    const tooLong = await createProductPlan(env, { ...SUBSCRIPTION, trialDays: 31 });
    expect(tooLong.status).toBe(400);
    expect(reason(tooLong)).toBe("trial_days_out_of_range");
    expect(
      (await createProductPlan(env, { ...SUBSCRIPTION, trialDays: 30 })).status,
    ).toBe(201);
  });

  it("refuses a no-card trial when the provider always needs a card", async () => {
    const provider = new MemoryPaymentProvider();
    provider.trials = PAYMENT_TRIAL_CAPABILITIES.razorpay;
    const env = await setup({ provider });
    const response = await createProductPlan(env, {
      ...SUBSCRIPTION,
      trialDays: 7,
      trialRequiresPaymentMethod: false,
    });
    expect(response.status).toBe(400);
    expect(reason(response)).toBe("trial_requires_payment_method");
    const withCard = await createProductPlan(env, { ...SUBSCRIPTION, trialDays: 7 });
    expect(withCard.status).toBe(201);
  });

  it("refuses a trial when the provider doesn't support trials", async () => {
    const provider = new MemoryPaymentProvider();
    provider.trials = { supported: false, reason: "no_payment_provider" };
    const env = await setup({ provider });
    const response = await createProductPlan(env, { ...SUBSCRIPTION, trialDays: 7 });
    expect(response.status).toBe(400);
    expect(reason(response)).toBe("trial_unsupported");
    // A plan without a trial still saves.
    expect((await createProductPlan(env, SUBSCRIPTION)).status).toBe(201);
  });

  it("keeps an existing trial the provider can no longer honour when other fields change", async () => {
    const provider = new MemoryPaymentProvider();
    const env = await setup({ provider });
    const planId = idOf(
      await createProductPlan(env, {
        ...SUBSCRIPTION,
        trialDays: 7,
        trialRequiresPaymentMethod: false,
      }),
    );
    provider.trials = PAYMENT_TRIAL_CAPABILITIES.razorpay;
    const renamed = await patchPlan(env, planId, { name: "Monthly plus" });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({
      trialDays: 7,
      trialRequiresPaymentMethod: false,
    });
    // A new trial setting is checked again.
    const changed = await patchPlan(env, planId, { trialDays: 10 });
    expect(changed.status).toBe(400);
    expect(reason(changed)).toBe("trial_requires_payment_method");
  });

  it("validates community plan trials and refuses them while the community requires approval", async () => {
    const env = await setup();
    const created = await createCommunityPlan(env, { ...SUBSCRIPTION, trialDays: 7 });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      trialDays: 7,
      trialRequiresPaymentMethod: true,
    });
    const planId = idOf(created);
    const oneTime = await createCommunityPlan(env, {
      name: "Lifetime",
      type: "onetime",
      oneTimeAmount: 100,
      trialDays: 7,
    });
    expect(oneTime.status).toBe(400);
    expect(reason(oneTime)).toBe("trial_needs_subscription");

    await requireApproval(env);
    const refused = await dispatch(env.runtime, {
      method: "PATCH",
      path: `/v1/community-plans/${planId}`,
      headers: env.admin,
      body: { trialDays: 14 },
    });
    expect(refused.status).toBe(409);
    expect(reason(refused)).toBe("trial_needs_open_community");
    const yearly = await createCommunityPlan(env, {
      name: "Yearly",
      type: "subscription",
      subscriptionYearlyAmount: 290,
      billingInterval: "year",
      trialDays: 7,
    });
    expect(yearly.status).toBe(409);
    expect(reason(yearly)).toBe("trial_needs_open_community");
    // Other edits of the plan still save; the trial is kept and flagged.
    const renamed = await dispatch(env.runtime, {
      method: "PATCH",
      path: `/v1/community-plans/${planId}`,
      headers: env.admin,
      body: { name: "Members plus" },
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ trialDays: 7 });
  });
});

describe("plan trial responses", () => {
  it("gives staff the setting and why checkout can't offer it; visitors only the offered trial", async () => {
    const provider = new MemoryPaymentProvider();
    const env = await setup({ provider });
    const productPlanId = idOf(
      await createProductPlan(env, {
        ...SUBSCRIPTION,
        trialDays: 7,
        trialRequiresPaymentMethod: false,
      }),
    );
    const communityPlanId = idOf(
      await createCommunityPlan(env, { ...SUBSCRIPTION, trialDays: 10 }),
    );
    const oneTimeId = idOf(
      await createProductPlan(env, {
        name: "Once",
        type: "onetime",
        oneTimeAmount: 50,
      }),
    );
    const staffProduct = async () =>
      (
        (
          await dispatch(env.runtime, {
            method: "GET",
            path: `/v1/products/${env.productId}/plans`,
            headers: env.admin,
          })
        ).body as { items: Array<Record<string, unknown>> }
      ).items;
    const publicProduct = async () =>
      (
        (
          await dispatch(env.runtime, {
            method: "GET",
            path: `/v1/public/${env.world.schoolA.publicId}/products/${env.productId}/plans`,
            headers: {},
          })
        ).body as { items: Array<Record<string, unknown>> }
      ).items;
    const staffCommunity = async () =>
      (
        (
          await dispatch(env.runtime, {
            method: "GET",
            path: `/v1/communities/${env.community.publicId}/plans`,
            headers: env.admin,
          })
        ).body as { items: Array<Record<string, unknown>> }
      ).items;
    const publicCommunity = async () =>
      (
        (
          await dispatch(env.runtime, {
            method: "GET",
            path: `/v1/public/${env.world.schoolA.publicId}/communities/${env.community.publicId}/plans`,
            headers: {},
          })
        ).body as { items: Array<Record<string, unknown>> }
      ).items;
    const find = (items: Array<Record<string, unknown>>, id: string) =>
      items.find((item) => item.id === id);

    expect(find(await staffProduct(), productPlanId)).toMatchObject({
      trialDays: 7,
      trialRequiresPaymentMethod: false,
      trialIssue: null,
    });
    expect(find(await staffProduct(), oneTimeId)).toMatchObject({
      trialDays: null,
      trialIssue: null,
    });
    const offered = find(await publicProduct(), productPlanId)!;
    expect(offered).toMatchObject({ trialDays: 7, trialRequiresPaymentMethod: false });
    expect("trialIssue" in offered).toBe(false);
    expect(find(await publicCommunity(), communityPlanId)).toMatchObject({
      trialDays: 10,
    });

    // After a switch to a provider that always needs a card, the no-card
    // trial can't be honoured: staff see why, visitors see no trial.
    provider.trials = PAYMENT_TRIAL_CAPABILITIES.razorpay;
    expect(find(await staffProduct(), productPlanId)).toMatchObject({
      trialDays: 7,
      trialIssue: "trial_requires_payment_method",
    });
    expect(find(await publicProduct(), productPlanId)).toMatchObject({
      trialDays: null,
    });
    expect(find(await publicCommunity(), communityPlanId)).toMatchObject({
      trialDays: 10,
    });

    provider.trials = { supported: false, reason: "no_payment_provider" };
    expect(find(await staffProduct(), productPlanId)).toMatchObject({
      trialIssue: "trial_unsupported",
    });

    // A community that starts requiring approval drops its trials.
    provider.trials = PAYMENT_TRIAL_CAPABILITIES.stripe;
    await requireApproval(env);
    expect(find(await staffCommunity(), communityPlanId)).toMatchObject({
      trialDays: 10,
      trialIssue: "trial_needs_open_community",
    });
    expect(find(await publicCommunity(), communityPlanId)).toMatchObject({
      trialDays: null,
    });
  });
});

describe("payment settings trials", () => {
  it("reports the trial capability of the selected provider", async () => {
    const env = await setup({ provider: null });
    const read = async () =>
      (
        await dispatch(env.runtime, {
          method: "GET",
          path: "/v1/school/payment-settings",
          headers: env.admin,
        })
      ).body as { trials: TrialCapability };
    expect((await read()).trials).toEqual({
      supported: false,
      reason: "no_payment_provider",
    });
    await env.runtime.db
      .update(schema.schools)
      .set({
        paymentSettingsEncrypted: encryptIntegrationSecret(
          JSON.stringify({
            provider: "razorpay",
            razorpay: { keyId: "k", keySecret: "s" },
          }),
        ),
      })
      .where(eq(schema.schools.id, env.world.schoolA.id));
    expect((await read()).trials).toEqual({
      supported: true,
      paymentMethod: "always",
      maxDays: 90,
      trialDiscounts: false,
      verification: { amountMinor: 500, currency: "INR" },
    });
    await env.runtime.db
      .update(schema.schools)
      .set({
        paymentSettingsEncrypted: encryptIntegrationSecret(
          JSON.stringify({ provider: "stripe", stripe: { secretKey: "sk" } }),
        ),
      })
      .where(eq(schema.schools.id, env.world.schoolA.id));
    expect((await read()).trials).toMatchObject({
      supported: true,
      paymentMethod: "always",
    });
  });
});

// ---------------------------------------------------------------------------
// Webhook re-sync on a school's first trial.
// ---------------------------------------------------------------------------

let stripeCalls: Array<{ method: string; url: string }> = [];
let stripeFails = false;
/** Runs while the provider registers the endpoint (a save landing meanwhile). */
let duringRegistration: (() => Promise<void>) | null = null;

describe("webhook re-sync on the first trial", () => {
  beforeEach(() => {
    stripeCalls = [];
    stripeFails = false;
    duringRegistration = null;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (!url.startsWith("https://api.stripe.com/")) return originalFetch(input, init);
      const method = (init?.method ?? "GET").toUpperCase();
      stripeCalls.push({ method, url });
      if (stripeFails && method === "POST") {
        return new Response(JSON.stringify({ error: { message: "Key revoked" } }), {
          status: 400,
        });
      }
      if (url.endsWith("/v1/webhook_endpoints?limit=100")) {
        return Response.json({ data: [{ id: "we_old", metadata: {} }] });
      }
      if (url.endsWith("/v1/webhook_endpoints") && method === "POST") {
        await duringRegistration?.();
        return Response.json({
          id: `we_new_${stripeCalls.length}`,
          secret: "whsec_new",
        });
      }
      return Response.json({});
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  async function stripeSchool() {
    const env = await setup({ provider: null });
    await env.runtime.db
      .update(schema.schools)
      .set({
        paymentSettingsEncrypted: encryptIntegrationSecret(
          JSON.stringify({
            provider: "stripe",
            stripe: {
              publishableKey: "pk_test",
              secretKey: "sk_test",
              webhookSecret: "whsec_old",
              webhookEndpointId: "we_old",
              webhookUrl: "http://localhost:3000/api/v1/storefront/webhooks/stripe",
            },
          }),
        ),
      })
      .where(eq(schema.schools.id, env.world.schoolA.id));
    return env;
  }

  async function storedSettings(runtime: Runtime, schoolId: string) {
    const [school] = await runtime.db
      .select({ settings: schema.schools.paymentSettingsEncrypted })
      .from(schema.schools)
      .where(eq(schema.schools.id, schoolId));
    return parseStoredPaymentSettings(school!.settings);
  }

  const registrations = () =>
    stripeCalls.filter(
      (call) => call.method === "POST" && call.url.endsWith("/v1/webhook_endpoints"),
    );

  it("re-registers the webhook when the school's first trial is turned on, and only then", async () => {
    const env = await stripeSchool();
    const planId = idOf(await createProductPlan(env, SUBSCRIPTION));
    expect(registrations()).toHaveLength(0);

    const turnedOn = await patchPlan(env, planId, { trialDays: 7 });
    expect(turnedOn.status).toBe(200);
    expect(registrations()).toHaveLength(1);
    const settings = await storedSettings(env.runtime, env.world.schoolA.id);
    expect(settings.stripe).toMatchObject({
      secretKey: "sk_test",
      webhookSecret: "whsec_new",
      webhookEndpointId: expect.stringMatching(/^we_new_/),
    });
    // The school's old endpoint is replaced.
    expect(
      stripeCalls.some(
        (call) => call.method === "DELETE" && call.url.endsWith("/we_old"),
      ),
    ).toBe(true);

    // Later trials, and changes to this one, don't re-register.
    expect((await patchPlan(env, planId, { trialDays: 14 })).status).toBe(200);
    expect(
      (await createCommunityPlan(env, { ...SUBSCRIPTION, trialDays: 7 })).status,
    ).toBe(201);
    expect(registrations()).toHaveLength(1);
  });

  async function saveSettings(runtime: Runtime, schoolId: string, settings: unknown) {
    await runtime.db
      .update(schema.schools)
      .set({
        paymentSettingsEncrypted: encryptIntegrationSecret(JSON.stringify(settings)),
      })
      .where(eq(schema.schools.id, schoolId));
  }

  it("keeps a payment-settings save that lands during the re-sync", async () => {
    const env = await stripeSchool();
    const planId = idOf(await createProductPlan(env, SUBSCRIPTION));
    duringRegistration = async () => {
      const current = await storedSettings(env.runtime, env.world.schoolA.id);
      await saveSettings(env.runtime, env.world.schoolA.id, {
        ...current,
        stripe: { ...current.stripe, publishableKey: "pk_changed" },
        razorpay: { keyId: "rzp_saved", keySecret: "rzp_secret" },
      });
    };
    expect((await patchPlan(env, planId, { trialDays: 7 })).status).toBe(200);
    const settings = await storedSettings(env.runtime, env.world.schoolA.id);
    // Only the webhook fields changed on top of the newer save.
    expect(settings.stripe).toMatchObject({
      publishableKey: "pk_changed",
      secretKey: "sk_test",
      webhookSecret: "whsec_new",
      webhookEndpointId: expect.stringMatching(/^we_new_/),
    });
    expect(settings.razorpay).toMatchObject({ keyId: "rzp_saved" });
  });

  it("doesn't write the new endpoint over a provider or account switched meanwhile", async () => {
    for (const switched of [
      {
        provider: "razorpay",
        stripe: { secretKey: "sk_test" },
        razorpay: { keyId: "rzp", keySecret: "s" },
      },
      {
        provider: "stripe",
        stripe: { secretKey: "sk_other", webhookSecret: "whsec_other" },
      },
    ]) {
      const env = await stripeSchool();
      const planId = idOf(await createProductPlan(env, SUBSCRIPTION));
      duringRegistration = () =>
        saveSettings(env.runtime, env.world.schoolA.id, switched);
      expect((await patchPlan(env, planId, { trialDays: 7 })).status).toBe(200);
      expect(await storedSettings(env.runtime, env.world.schoolA.id)).toEqual(
        parseStoredPaymentSettings(encryptIntegrationSecret(JSON.stringify(switched))),
      );
    }
  });

  it("re-registers on a first trial set when a plan is created", async () => {
    const env = await stripeSchool();
    expect(
      (await createCommunityPlan(env, { ...SUBSCRIPTION, trialDays: 7 })).status,
    ).toBe(201);
    expect(registrations()).toHaveLength(1);
  });

  it("fails the save with the provider's reason when the re-sync fails", async () => {
    const env = await stripeSchool();
    const planId = idOf(await createProductPlan(env, SUBSCRIPTION));
    stripeFails = true;
    const refused = await patchPlan(env, planId, { trialDays: 7 });
    expect(refused.status).toBe(409);
    expect(
      (refused.body as { details: Record<string, unknown> }).details,
    ).toMatchObject({
      reason: "payment_webhook_failed",
      provider: "stripe",
      message: expect.stringContaining("Key revoked"),
    });
    expect((await storedPlan(env, planId)).trialDays).toBeNull();
    // The working webhook is left as it was.
    expect(
      (await storedSettings(env.runtime, env.world.schoolA.id)).stripe,
    ).toMatchObject({
      webhookSecret: "whsec_old",
      webhookEndpointId: "we_old",
    });
    const created = await createProductPlan(env, {
      ...SUBSCRIPTION,
      name: "Yearly",
      subscriptionMonthlyAmount: undefined,
      subscriptionYearlyAmount: 290,
      billingInterval: "year",
      trialDays: 7,
    });
    expect(created.status).toBe(409);
    expect(reason(created)).toBe("payment_webhook_failed");
  });
});

// ---------------------------------------------------------------------------
// Checkout sessions and discount codes.
// ---------------------------------------------------------------------------

type SessionBody = {
  trialDays: number | null;
  trialAvailable: boolean;
  firstChargeAt: string | null;
  trialRequiresPaymentMethod: boolean;
  trialVerificationAmountMinor: number | null;
  orderBump: unknown;
  amountMinor: number;
};

async function openSession(
  env: Env,
  target: { productId: string } | { communityId: string },
  planId: string,
  headers: Record<string, string> = {},
) {
  const created = await dispatch(env.runtime, {
    method: "POST",
    path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions`,
    headers,
    body: { ...target, planId },
  });
  expect(created.status).toBe(201);
  return created.body as SessionBody & { id: string };
}

async function readSession(
  env: Env,
  sessionId: string,
  headers: Record<string, string>,
) {
  const response = await dispatch(env.runtime, {
    method: "GET",
    path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions/${sessionId}`,
    headers,
  });
  expect(response.status).toBe(200);
  return response.body as SessionBody;
}

async function applyCode(
  env: Env,
  sessionId: string,
  code: string,
  headers: Record<string, string>,
) {
  return dispatch(env.runtime, {
    method: "POST",
    path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions/${sessionId}/coupon`,
    headers,
    body: { code },
  });
}

async function useTrial(
  env: Env,
  schoolAccountId: string,
  entity: { entityType: "product" | "community"; entityId: string },
) {
  await env.runtime.db.insert(schema.learnerTrialUsages).values({
    id: uuidv7(env.clock),
    schoolId: env.world.schoolA.id,
    schoolAccountId,
    ...entity,
    status: "used",
    storefrontCheckoutId: null,
    communityCheckoutId: null,
    createdAt: NOW,
    updatedAt: NOW,
  });
}

async function createCode(env: Env) {
  const coupon = await dispatch(env.runtime, {
    method: "POST",
    path: "/v1/coupons",
    headers: env.admin,
    body: { code: "SAVE20", discountType: "percent", percentOff: 20 },
  });
  expect(coupon.status).toBe(201);
}

describe("checkout session trials", () => {
  it("offers the trial to an eligible learner, with the first charge date", async () => {
    const env = await setup();
    const planId = idOf(
      await createProductPlan(env, { ...SUBSCRIPTION, trialDays: 7 }),
    );
    const learner = await signUpLearner(env.runtime, env.world, "eligible@example.com");
    const session = await openSession(
      env,
      { productId: env.productId },
      planId,
      learner.headers,
    );
    expect(session).toMatchObject({
      trialDays: 7,
      trialAvailable: true,
      firstChargeAt: new Date(NOW.getTime() + 7 * DAY).toISOString(),
      trialRequiresPaymentMethod: true,
      trialVerificationAmountMinor: null,
      orderBump: null,
      // Still the price after the trial.
      amountMinor: 2900,
    });
  });

  it("shows the trial as unavailable to anonymous visitors and learners who used theirs", async () => {
    const env = await setup();
    const planId = idOf(
      await createProductPlan(env, { ...SUBSCRIPTION, trialDays: 7 }),
    );
    const anonymous = await openSession(env, { productId: env.productId }, planId);
    expect(anonymous).toMatchObject({
      trialDays: 7,
      trialAvailable: false,
      firstChargeAt: null,
    });
    const learner = await signUpLearner(env.runtime, env.world, "used@example.com");
    const [product] = await env.runtime.db
      .select()
      .from(schema.products)
      .where(eq(schema.products.publicId, env.productId));
    await useTrial(env, learner.schoolAccountId, {
      entityType: "product",
      entityId: product!.publicId,
    });
    expect(await readSession(env, anonymous.id, learner.headers)).toMatchObject({
      trialDays: 7,
      trialAvailable: false,
      firstChargeAt: null,
      trialVerificationAmountMinor: null,
    });
  });

  it("drops the trial the provider can't honour, and on communities that require approval", async () => {
    const provider = new MemoryPaymentProvider();
    const env = await setup({ provider });
    const productPlanId = idOf(
      await createProductPlan(env, {
        ...SUBSCRIPTION,
        trialDays: 7,
        trialRequiresPaymentMethod: false,
      }),
    );
    const communityPlanId = idOf(
      await createCommunityPlan(env, { ...SUBSCRIPTION, trialDays: 7 }),
    );
    const learner = await signUpLearner(env.runtime, env.world, "dropped@example.com");
    provider.trials = PAYMENT_TRIAL_CAPABILITIES.razorpay;
    expect(
      await openSession(
        env,
        { productId: env.productId },
        productPlanId,
        learner.headers,
      ),
    ).toMatchObject({ trialDays: null, trialAvailable: false, firstChargeAt: null });

    provider.trials = PAYMENT_TRIAL_CAPABILITIES.stripe;
    await requireApproval(env);
    expect(
      await openSession(
        env,
        { communityId: env.community.publicId },
        communityPlanId,
        learner.headers,
      ),
    ).toMatchObject({ trialDays: null, trialAvailable: false });
  });

  it("shows Razorpay's refundable verification amount on an INR checkout", async () => {
    const provider = new MemoryPaymentProvider();
    provider.trials = PAYMENT_TRIAL_CAPABILITIES.razorpay;
    const env = await setup({ provider });
    await env.runtime.db
      .update(schema.schools)
      .set({ currency: "INR" })
      .where(eq(schema.schools.id, env.world.schoolA.id));
    const planId = idOf(
      await createProductPlan(env, { ...SUBSCRIPTION, trialDays: 7 }),
    );
    const learner = await signUpLearner(env.runtime, env.world, "upi@example.com");
    const session = await openSession(
      env,
      { productId: env.productId },
      planId,
      learner.headers,
    );
    expect(session).toMatchObject({
      trialAvailable: true,
      trialVerificationAmountMinor: 500,
    });
    const anonymous = await openSession(env, { productId: env.productId }, planId);
    expect(anonymous.trialVerificationAmountMinor).toBeNull();
  });

  it("offers a community trial and shows it on the started checkout", async () => {
    const env = await setup();
    const planId = idOf(
      await createCommunityPlan(env, { ...SUBSCRIPTION, trialDays: 5 }),
    );
    const learner = await signUpLearner(env.runtime, env.world, "member@example.com");
    const session = await openSession(
      env,
      { communityId: env.community.publicId },
      planId,
      learner.headers,
    );
    expect(session).toMatchObject({ trialDays: 5, trialAvailable: true });
    const started = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/checkout-sessions/${session.id}/checkout`,
      headers: learner.headers,
      body: { returnUrl: "http://localhost:3000/checkout" },
    });
    expect(started.status).toBe(201);
    expect(env.provider!.checkouts.at(-1)?.trial).toEqual({
      days: 5,
      requirePaymentMethod: true,
    });
    expect(await readSession(env, session.id, learner.headers)).toMatchObject({
      trialDays: 5,
      trialAvailable: true,
      firstChargeAt: new Date(NOW.getTime() + 5 * DAY).toISOString(),
    });
  });
});

describe("discount codes on trial checkouts", () => {
  it("refuses a code while the learner's trial is available, and sends no code with the trial", async () => {
    const env = await setup();
    await createCode(env);
    const planId = idOf(
      await createProductPlan(env, { ...SUBSCRIPTION, trialDays: 7 }),
    );
    const learner = await signUpLearner(
      env.runtime,
      env.world,
      "trialcode@example.com",
    );
    const session = await openSession(
      env,
      { productId: env.productId },
      planId,
      learner.headers,
    );
    const refused = await applyCode(env, session.id, "SAVE20", learner.headers);
    expect(refused.status).toBe(409);
    expect(reason(refused)).toBe("coupon_trial_unsupported");
    // An unknown code is refused the same way: the trial comes first.
    expect(reason(await applyCode(env, session.id, "NOPE", learner.headers))).toBe(
      "coupon_trial_unsupported",
    );
    const started = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/checkout-sessions/${session.id}/checkout`,
      headers: learner.headers,
      body: { returnUrl: "http://localhost:3000/checkout" },
    });
    expect(started.status).toBe(201);
    const sent = env.provider!.checkouts.at(-1)!;
    expect(sent.trial).toEqual({ days: 7, requirePaymentMethod: true });
    expect(sent.discount).toBeUndefined();
  });

  it("accepts codes as before once the learner's trial is used up", async () => {
    const env = await setup();
    await createCode(env);
    const planId = idOf(
      await createProductPlan(env, { ...SUBSCRIPTION, trialDays: 7 }),
    );
    const learner = await signUpLearner(env.runtime, env.world, "usedcode@example.com");
    await useTrial(env, learner.schoolAccountId, {
      entityType: "product",
      entityId: env.productId,
    });
    const session = await openSession(
      env,
      { productId: env.productId },
      planId,
      learner.headers,
    );
    expect(session.trialAvailable).toBe(false);
    const applied = await applyCode(env, session.id, "SAVE20", learner.headers);
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({
      trialDays: 7,
      trialAvailable: false,
      discountAmountMinor: 580,
    });
  });

  it("accepts codes on plans without a trial", async () => {
    const env = await setup();
    await createCode(env);
    const planId = idOf(await createProductPlan(env, SUBSCRIPTION));
    const learner = await signUpLearner(env.runtime, env.world, "plain@example.com");
    const session = await openSession(
      env,
      { productId: env.productId },
      planId,
      learner.headers,
    );
    expect((await applyCode(env, session.id, "SAVE20", learner.headers)).status).toBe(
      200,
    );
  });
});

describe("discount codes applied before sign-in", () => {
  async function anonymousSessionWithCode(env: Env) {
    await createCode(env);
    const planId = idOf(
      await createProductPlan(env, { ...SUBSCRIPTION, trialDays: 7 }),
    );
    const session = await openSession(env, { productId: env.productId }, planId);
    // Nobody is signed in, so whose trial it is isn't known: the code applies.
    const applied = await applyCode(env, session.id, "SAVE20", {});
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({ discountAmountMinor: 580 });
    return session;
  }

  async function startSession(
    env: Env,
    sessionId: string,
    headers: Record<string, string>,
  ) {
    return dispatch(env.runtime, {
      method: "POST",
      path: `/v1/learner/checkout-sessions/${sessionId}/checkout`,
      headers,
      body: { returnUrl: "http://localhost:3000/checkout" },
    });
  }

  async function sessionCouponId(env: Env, sessionId: string) {
    const [row] = await env.runtime.db
      .select({ couponId: schema.storefrontCheckoutSessions.couponId })
      .from(schema.storefrontCheckoutSessions)
      .where(eq(schema.storefrontCheckoutSessions.publicId, sessionId));
    return row!.couponId;
  }

  it("gives way to the trial of a learner who signs in with theirs available", async () => {
    const env = await setup();
    const session = await anonymousSessionWithCode(env);
    const learner = await signUpLearner(env.runtime, env.world, "linkcode@example.com");
    // Signed in, the session drops the code and offers the trial: never
    // "already used".
    expect(await readSession(env, session.id, learner.headers)).toMatchObject({
      trialDays: 7,
      trialAvailable: true,
      firstChargeAt: new Date(NOW.getTime() + 7 * DAY).toISOString(),
      coupon: null,
      discountAmountMinor: 0,
      amountMinor: 2900,
    });
    expect(await sessionCouponId(env, session.id)).toBeNull();
    // Applying it again says why.
    expect(reason(await applyCode(env, session.id, "SAVE20", learner.headers))).toBe(
      "coupon_trial_unsupported",
    );
    const started = await startSession(env, session.id, learner.headers);
    expect(started.status).toBe(201);
    const sent = env.provider!.checkouts.at(-1)!;
    expect(sent.trial).toEqual({ days: 7, requirePaymentMethod: true });
    expect(sent.discount).toBeUndefined();
  });

  it("refuses to start a page that still shows the code, and drops it for the trial", async () => {
    const env = await setup();
    const session = await anonymousSessionWithCode(env);
    const learner = await signUpLearner(env.runtime, env.world, "stale@example.com");
    // The page showed the discounted price: it neither charges it, skipping
    // the learner's trial, nor starts a trial the page didn't show.
    const refused = await startSession(env, session.id, learner.headers);
    expect(refused.status).toBe(409);
    expect(reason(refused)).toBe("coupon_trial_unsupported");
    expect(env.provider!.checkouts).toHaveLength(0);
    expect(await sessionCouponId(env, session.id)).toBeNull();
    expect(await readSession(env, session.id, learner.headers)).toMatchObject({
      trialDays: 7,
      trialAvailable: true,
      coupon: null,
    });
    const started = await startSession(env, session.id, learner.headers);
    expect(started.status).toBe(201);
    expect(env.provider!.checkouts.at(-1)!.trial).toEqual({
      days: 7,
      requirePaymentMethod: true,
    });
  });

  it("keeps the code for a learner whose trial is used, and charges it", async () => {
    const env = await setup();
    const session = await anonymousSessionWithCode(env);
    const learner = await signUpLearner(env.runtime, env.world, "usedlink@example.com");
    await useTrial(env, learner.schoolAccountId, {
      entityType: "product",
      entityId: env.productId,
    });
    expect(await readSession(env, session.id, learner.headers)).toMatchObject({
      trialDays: 7,
      trialAvailable: false,
      coupon: { code: "SAVE20" },
      discountAmountMinor: 580,
    });
    const started = await startSession(env, session.id, learner.headers);
    expect(started.status).toBe(201);
    const sent = env.provider!.checkouts.at(-1)!;
    expect(sent.trial).toBeUndefined();
    expect(sent.discount).toMatchObject({ code: "SAVE20" });
    // The started checkout says the trial is used: it was.
    expect(await readSession(env, session.id, learner.headers)).toMatchObject({
      trialDays: 7,
      trialAvailable: false,
    });
  });

  it("keeps a code the provider can combine with a trial, offering both", async () => {
    const provider = new MemoryPaymentProvider();
    provider.trials = { ...PAYMENT_TRIAL_CAPABILITIES.stripe, trialDiscounts: true };
    const env = await setup({ provider });
    const session = await anonymousSessionWithCode(env);
    const learner = await signUpLearner(env.runtime, env.world, "combo@example.com");
    expect(await readSession(env, session.id, learner.headers)).toMatchObject({
      trialDays: 7,
      trialAvailable: true,
      coupon: { code: "SAVE20" },
    });
  });
});

describe("order bumps on trial checkouts", () => {
  it("never shows or ticks an add-on on a checkout that offers a trial", async () => {
    const env = await setup();
    const planId = idOf(
      await createProductPlan(env, { ...SUBSCRIPTION, trialDays: 7 }),
    );
    const learner = await signUpLearner(env.runtime, env.world, "bump@example.com");
    const session = await openSession(
      env,
      { productId: env.productId },
      planId,
      learner.headers,
    );
    expect(session.orderBump).toBeNull();
    const ticked = await dispatch(env.runtime, {
      method: "POST",
      path: `/v1/public/${env.world.schoolA.publicId}/checkout-sessions/${session.id}/order-bump`,
      headers: learner.headers,
      body: {},
    });
    expect(ticked.status).toBe(409);
    expect(reason(ticked)).toBe("order_bump_unavailable");
    const [row] = await env.runtime.db
      .select({ offer: schema.storefrontCheckoutSessions.orderBumpOfferId })
      .from(schema.storefrontCheckoutSessions)
      .where(
        and(
          eq(schema.storefrontCheckoutSessions.publicId, session.id),
          eq(schema.storefrontCheckoutSessions.schoolId, env.world.schoolA.id),
        ),
      );
    expect(row!.offer).toBeNull();
  });
});
