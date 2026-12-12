// Payment webhooks are registered on the school's own provider account when
// the creator saves their keys.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { parseStoredPaymentSettings } from "./payments.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { missingPaymentKey, updateSchoolPaymentSettings } from "./schools.js";
import { seedWorld } from "./seed.js";
import { stripeSecretKeyProblem } from "./payment-webhooks.js";

type Call = { method: string; url: string; body: string };

const WEBHOOK_URL_BASE = "https://school.example/api";

describe.serial("automatic payment webhooks", () => {
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const originalFetch = globalThis.fetch;
  let runtime: Awaited<ReturnType<typeof createPgliteRuntime>>;
  let school: { id: string; publicId: string };
  let calls: Call[];
  let respond: (call: Call) => Response;

  beforeEach(async () => {
    process.env.INTEGRATIONS_ENCRYPTION_KEY = "test-secret-that-is-at-least-thirty-two-characters";
    process.env.PAYMENT_WEBHOOK_BASE_URL = WEBHOOK_URL_BASE;
    runtime = await createPgliteRuntime({ clock });
    school = (await seedWorld(runtime, clock)).schoolA;
    calls = [];
    globalThis.fetch = (async (input, init) => {
      const call = {
        method: init?.method ?? "GET",
        url: String(input),
        body: String(init?.body ?? ""),
      };
      calls.push(call);
      return respond(call);
    }) as typeof fetch;
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    delete process.env.PAYMENT_WEBHOOK_BASE_URL;
    await runtime.close();
  });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  const save = (settings: Parameters<typeof updateSchoolPaymentSettings>[1]["settings"]) =>
    updateSchoolPaymentSettings(
      runtime.db,
      { schoolId: school.id, actorId: "actor", settings },
      clock,
    );

  async function stored() {
    const [row] = await runtime.db
      .select({ settings: schema.schools.paymentSettingsEncrypted })
      .from(schema.schools)
      .where(eq(schema.schools.id, school.id));
    return parseStoredPaymentSettings(row!.settings);
  }

  it("refuses a save that leaves the chosen provider without a key (#1164)", async () => {
    respond = () => json({});
    const noSecret = await save({ provider: "stripe", stripe: { publishableKey: "pk_test_1" } });
    expect(noSecret.ok).toBe(false);
    if (!noSecret.ok) {
      expect(noSecret.error.code).toBe("validation_failed");
      expect(noSecret.error.safeDetails).toMatchObject({
        reason: "payment_keys_required",
        field: "stripe.secretKey",
      });
    }
    const noKeyId = await save({ provider: "razorpay", razorpay: { keySecret: "rzp_secret" } });
    expect(!noKeyId.ok && noKeyId.error.safeDetails).toMatchObject({
      field: "razorpay.keyId",
    });
    // Nothing was saved and no webhook was registered.
    expect((await stored()).provider ?? null).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("registers a Stripe webhook when the secret key is saved", async () => {
    respond = (call) => {
      if (call.method === "GET") {
        return json({
          data: [
            { id: "we_old", metadata: { courselit_school_id: school.publicId } },
            { id: "we_other_app", metadata: {} },
          ],
        });
      }
      if (call.method === "POST") return json({ id: "we_new", secret: "whsec_new" });
      return json({ deleted: true });
    };

    const result = await save({ provider: "stripe", stripe: { publishableKey: "pk_test_1", secretKey: "sk_test_1" } });

    expect(result.ok).toBe(true);
    const created = calls.find((call) => call.method === "POST")!;
    const body = new URLSearchParams(created.body);
    expect(body.get("url")).toBe(`${WEBHOOK_URL_BASE}/v1/storefront/webhooks/stripe`);
    expect(body.get("api_version")).toBe("2025-03-31.basil");
    expect(body.get("metadata[courselit_school_id]")).toBe(school.publicId);
    expect(body.getAll("enabled_events[0]")).toEqual(["checkout.session.completed"]);
    expect(body.get("enabled_events[11]")).toBe("customer.subscription.resumed");
    // Only this school's earlier endpoint is replaced.
    expect(calls.filter((call) => call.method === "DELETE").map((call) => call.url)).toEqual([
      "https://api.stripe.com/v1/webhook_endpoints/we_old",
    ]);
    expect((await stored()).stripe?.webhookSecret).toBe("whsec_new");
    expect(result.ok && result.value.stripe.webhook).toEqual({
      url: `${WEBHOOK_URL_BASE}/v1/storefront/webhooks/stripe`,
      connected: true,
      error: null,
    });

    // Saving again without new keys checks the webhook is still live and
    // leaves it alone.
    calls = [];
    respond = () =>
      json({ id: "we_new", status: "enabled", url: `${WEBHOOK_URL_BASE}/v1/storefront/webhooks/stripe` });
    await save({ provider: "stripe", stripe: { publishableKey: "pk_test_1" } });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET https://api.stripe.com/v1/webhook_endpoints/we_new",
    ]);
    expect((await stored()).stripe?.webhookSecret).toBe("whsec_new");
  });

  it("registers the Stripe webhook again when it was deleted at Stripe", async () => {
    respond = (call) =>
      call.method === "GET" ? json({ data: [] }) : json({ id: "we_1", secret: "whsec_1" });
    await save({ provider: "stripe", stripe: { publishableKey: "pk_test_1", secretKey: "sk_test_1" } });
    // The creator resets the payment method; the keys and webhook are kept
    // for earlier purchases.
    await save({ provider: null });

    calls = [];
    respond = (call) => {
      if (call.url.endsWith("/webhook_endpoints/we_1")) {
        return json({ error: { message: "No such webhook endpoint" } }, 404);
      }
      if (call.method === "GET") return json({ data: [] });
      return json({ id: "we_2", secret: "whsec_2" });
    };
    const result = await save({ provider: "stripe", stripe: { publishableKey: "pk_test_1", secretKey: "sk_test_1" } });

    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    const settings = await stored();
    expect(settings.provider).toBe("stripe");
    expect(settings.stripe?.webhookEndpointId).toBe("we_2");
    expect(settings.stripe?.webhookSecret).toBe("whsec_2");
    expect(result.ok && result.value.stripe.webhook.connected).toBe(true);
  });

  it("registers the Stripe webhook again when Stripe disabled it", async () => {
    respond = (call) =>
      call.method === "GET" ? json({ data: [] }) : json({ id: "we_1", secret: "whsec_1" });
    await save({ provider: "stripe", stripe: { publishableKey: "pk_test_1", secretKey: "sk_test_1" } });

    calls = [];
    respond = (call) => {
      if (call.url.endsWith("/webhook_endpoints/we_1") && call.method === "GET") {
        return json({ id: "we_1", status: "disabled", url: `${WEBHOOK_URL_BASE}/v1/storefront/webhooks/stripe` });
      }
      if (call.method === "GET") return json({ data: [{ id: "we_1", metadata: {} }] });
      if (call.method === "POST") return json({ id: "we_2", secret: "whsec_2" });
      return json({ deleted: true });
    };
    await save({ stripe: {} });

    expect((await stored()).stripe?.webhookEndpointId).toBe("we_2");
    expect(calls.some((call) => call.method === "DELETE" && call.url.endsWith("/we_1"))).toBe(true);
  });

  it("keeps a webhook it can't check", async () => {
    respond = (call) =>
      call.method === "GET" ? json({ data: [] }) : json({ id: "we_1", secret: "whsec_1" });
    await save({ provider: "stripe", stripe: { publishableKey: "pk_test_1", secretKey: "sk_test_1" } });

    calls = [];
    respond = () => json({ error: { message: "Server error" } }, 500);
    await save({ stripe: {} });

    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
    expect((await stored()).stripe?.webhookEndpointId).toBe("we_1");
  });

  it("keeps the keys and reports why a registration failed, then retries", async () => {
    respond = () => json({ error: { message: "Invalid API Key provided" } }, 401);
    const failed = await save({ provider: "stripe", stripe: { publishableKey: "pk_test_1", secretKey: "sk_test_bad" } });

    expect(failed.ok).toBe(true);
    expect((await stored()).stripe?.secretKey).toBe("sk_test_bad");
    expect(failed.ok && failed.value.stripe.webhook).toMatchObject({
      connected: false,
      error: "Stripe rejected the API key.",
    });

    respond = (call) =>
      call.method === "GET" ? json({ data: [] }) : json({ id: "we_1", secret: "whsec_1" });
    const retried = await save({ stripe: {} });
    expect(retried.ok && retried.value.stripe.webhook).toMatchObject({
      connected: true,
      error: null,
    });
  });

  it("says why Stripe rejected a secret key missing its prefix (#1116)", async () => {
    respond = () => json({ error: { message: "Invalid API Key provided" } }, 401);
    const failed = await save({ provider: "stripe", stripe: { publishableKey: "pk_test_1", secretKey: "51PgW2QCabc" } });
    expect(failed.ok && failed.value.stripe.webhook).toMatchObject({
      connected: false,
      error: "Stripe rejected the API key. Secret keys start with sk_ or rk_; check you copied the whole key.",
    });
  });

  it("registers a Razorpay webhook and updates it in place", async () => {
    respond = (call) => {
      if (call.method === "GET") {
        return json({ items: [{ id: "wh_qa", url: "https://elsewhere.example/hook" }] });
      }
      return json({ id: "wh_1" });
    };

    const result = await save({
      provider: "razorpay",
      razorpay: { keyId: "rzp_test", keySecret: "rzp_secret" },
    });
    const created = calls.find((call) => call.method === "POST")!;
    expect(created.url).toBe("https://api.razorpay.com/v1/webhooks");
    expect(created.body).not.toContain("payment.refunded");
    const body = JSON.parse(created.body);
    expect(body.url).toBe(`${WEBHOOK_URL_BASE}/v1/storefront/webhooks/razorpay`);
    expect(body.events["refund.processed"]).toBe(true);
    expect(body.events["subscription.charged"]).toBe(true);
    expect((await stored()).razorpay?.webhookSecret).toBe(body.secret);
    expect(result.ok && result.value.razorpay.webhook).toEqual({
      url: `${WEBHOOK_URL_BASE}/v1/storefront/webhooks/razorpay`,
      connected: true,
      error: null,
    });

    // Razorpay can't delete webhooks, so a new secret key rewrites the
    // school's webhook rather than adding another.
    respond = (call) =>
      call.method === "GET"
        ? json({ items: [{ id: "wh_1", url: body.url }] })
        : json({ id: "wh_1" });
    calls = [];
    await save({ razorpay: { keySecret: "rzp_secret_2" } });
    const updated = calls.find((call) => call.method !== "GET")!;
    expect(updated).toMatchObject({ method: "PUT", url: "https://api.razorpay.com/v1/webhooks/wh_1" });
    expect((await stored()).razorpay?.webhookSecret).toBe(JSON.parse(updated.body).secret);
  });
});

describe("stripeSecretKeyProblem", () => {
  it("accepts secret and restricted keys in either mode", () => {
    for (const key of ["sk_test_1", "sk_live_1", "rk_test_1", " rk_live_1 "]) {
      expect(stripeSecretKeyProblem(key)).toBeNull();
    }
  });

  it("points at a publishable key in the secret field", () => {
    expect(stripeSecretKeyProblem("pk_test_1")).toContain("publishable key");
  });

  it("points at a key copied without its prefix", () => {
    expect(stripeSecretKeyProblem("51PgW2QC")).toContain("start with sk_ or rk_");
  });
});

describe("missingPaymentKey", () => {
  it("names the first key the chosen provider lacks after the save", () => {
    expect(
      missingPaymentKey(
        { provider: "stripe", stripe: { publishableKey: "pk" } },
        { provider: "stripe" },
      ),
    ).toBe("stripe.secretKey");
    expect(
      missingPaymentKey({ provider: "razorpay", razorpay: { keySecret: "s" } }, { razorpay: {} }),
    ).toBe("razorpay.keyId");
  });

  it("accepts complete keys, no provider, and saves that touch neither", () => {
    expect(
      missingPaymentKey(
        { provider: "stripe", stripe: { publishableKey: "pk", secretKey: "sk" } },
        { provider: "stripe" },
      ),
    ).toBeNull();
    expect(missingPaymentKey({ provider: null }, { provider: null })).toBeNull();
    // A save that changes nothing about the provider or its keys is left
    // alone, even for a school saved before this rule.
    expect(
      missingPaymentKey({ provider: "stripe", stripe: { publishableKey: "pk" } }, {}),
    ).toBeNull();
  });
});
