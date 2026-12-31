import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { Bundle } from "@courselit/migration-bundle";
import * as schema from "../db/schema/index.js";
import { parseStoredPaymentSettings } from "../payments.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "../runtime.js";
import { isV0WebhookUrl, paymentSettingsFromV0 } from "./payment-settings.js";
import { importSchoolBundle } from "./school-import.js";

const DOMAIN_ID = "65a000000000000000000001";
const V0_URL = "https://moved-school.v0.example/api/payment/webhook";

function bundle(settings: Record<string, unknown>): Bundle {
  return {
    header: {
      format: "courselit-v0-bundle",
      version: 1,
      createdAt: "2026-12-19T00:00:00.000Z",
      writtenBy: "test",
      source: { domainId: DOMAIN_ID, name: "moved-school" },
    },
    collections: new Map<string, unknown[]>([
      [
        "domains",
        [
          {
            _id: { $oid: DOMAIN_ID },
            name: "moved-school",
            customDomain: "learn.example.org",
            email: "owner@example.com",
            settings: { title: "Moved School", ...settings },
          },
        ],
      ],
      ["users", []],
    ]),
    summary: {},
  } as Bundle;
}

type Call = { method: string; url: string; body?: string };

const originalFetch = globalThis.fetch;
let calls: Call[];
let respond: (call: Call) => Response;
const openRuntimes: Runtime[] = [];

beforeEach(() => {
  process.env.INTEGRATIONS_ENCRYPTION_KEY = "test-secret-that-is-at-least-thirty-two-characters";
  process.env.WEB_ORIGIN = "https://admin.example.com";
  calls = [];
  respond = () => new Response("{}", { status: 500 });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = {
      method: init?.method ?? "GET",
      url: String(input),
      body: init?.body ? String(init.body) : undefined,
    };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
});

afterEach(async () => {
  // Newest first: each runtime restores the `fetch` it wrapped.
  for (const runtime of openRuntimes.splice(0).reverse()) await runtime.close();
  globalThis.fetch = originalFetch;
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function run(
  settings: Record<string, unknown>,
  options: { mode?: "dry_run" | "apply"; paymentWebhooks?: boolean } = {},
) {
  const clock = freezeRuntimeClock(new Date("2026-12-19T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
  openRuntimes.push(runtime);
  const report = await importSchoolBundle(runtime.db, {
    bundle: bundle(settings),
    clock,
    mode: options.mode ?? "apply",
    oneSchool: true,
    paymentWebhooks: options.paymentWebhooks ?? true,
  });
  const [school] = await runtime.db.select().from(schema.schools);
  return {
    report,
    stored: school ? parseStoredPaymentSettings(school.paymentSettingsEncrypted) : null,
    codes: report.warnings.map((warning) => warning.code),
    counts: report.steps.find((step) => step.name === "payments")?.counts,
  };
}

const STRIPE = { paymentMethod: "stripe", stripeKey: "pk_test_abc", stripeSecret: "sk_test_abc" };

describe("v0 payment settings", () => {
  it("reads Stripe and Razorpay keys, without v0's webhook secrets", () => {
    expect(
      paymentSettingsFromV0({
        settings: { ...STRIPE, stripeWebhookSecret: "whsec_v0", razorpayKey: "rzp_k", razorpaySecret: "rzp_s" },
      }),
    ).toEqual({
      method: "stripe",
      settings: {
        provider: "stripe",
        stripe: { publishableKey: "pk_test_abc", secretKey: "sk_test_abc" },
        razorpay: { keyId: "rzp_k", keySecret: "rzp_s" },
      },
    });
    expect(paymentSettingsFromV0({ settings: { paymentMethod: "lemonsqueezy" } })).toEqual({
      method: "lemonsqueezy",
      settings: {},
    });
  });

  it("recognizes only v0's webhook for this school", () => {
    const domain = { name: "moved-school", customDomain: "learn.example.org" };
    expect(isV0WebhookUrl(V0_URL, domain)).toBe(true);
    expect(isV0WebhookUrl("https://learn.example.org/api/payment/webhook/", domain)).toBe(true);
    expect(isV0WebhookUrl("https://other-school.v0.example/api/payment/webhook", domain)).toBe(false);
    expect(isV0WebhookUrl("https://moved-school.v0.example/api/other", domain)).toBe(false);
    expect(isV0WebhookUrl("not a url", domain)).toBe(false);
  });

  it("moves the keys in a dry run without asking the provider", async () => {
    const { report, stored, counts } = await run(STRIPE, { mode: "dry_run" });
    expect(report.status).toBe("checked");
    expect(stored).toBeNull();
    expect(counts).toEqual({ providers: 1 });
    expect(calls).toEqual([]);
  });

  it("registers 1.0's Stripe webhook and deletes v0's", async () => {
    respond = ({ method, url }) => {
      if (method === "GET") {
        return json({
          data: [
            { id: "we_v0", url: V0_URL },
            { id: "we_other", url: "https://other.example/hook" },
          ],
        });
      }
      if (method === "POST") return json({ id: "we_new", secret: "whsec_new" });
      if (method === "DELETE" && url.endsWith("/we_v0")) return json({ deleted: true });
      return json({}, 500);
    };
    const { report, stored, counts, codes } = await run(STRIPE);
    expect(report.status).toBe("imported");
    expect(codes).toEqual([]);
    expect(counts).toEqual({ providers: 1, webhooksRegistered: 1, v0WebhooksReplaced: 1 });
    expect(calls.filter((call) => call.method !== "GET").map((call) => `${call.method} ${call.url}`)).toEqual([
      "POST https://api.stripe.com/v1/webhook_endpoints",
      "DELETE https://api.stripe.com/v1/webhook_endpoints/we_v0",
    ]);
    expect(calls.find((call) => call.method === "POST")?.body).toContain(
      encodeURIComponent("https://admin.example.com/api/v1/storefront/webhooks/stripe"),
    );
    expect(stored?.provider).toBe("stripe");
    expect(stored?.stripe).toMatchObject({
      secretKey: "sk_test_abc",
      webhookSecret: "whsec_new",
      webhookEndpointId: "we_new",
      webhookUrl: "https://admin.example.com/api/v1/storefront/webhooks/stripe",
    });
  });

  it("points v0's Razorpay webhook at 1.0 in place", async () => {
    respond = ({ method }) =>
      method === "GET"
        ? json({ items: [{ id: "wh_v0", url: "https://learn.example.org/api/payment/webhook" }] })
        : json({ id: "wh_v0" });
    const { counts, stored } = await run({
      paymentMethod: "razorpay",
      razorpayKey: "rzp_test_k",
      razorpaySecret: "rzp_s",
    });
    expect(counts).toEqual({ providers: 1, webhooksRegistered: 1, v0WebhooksReplaced: 1 });
    expect(calls.filter((call) => call.method !== "GET").map((call) => `${call.method} ${call.url}`)).toEqual([
      "PUT https://api.razorpay.com/v1/webhooks/wh_v0",
    ]);
    expect(stored?.razorpay?.webhookEndpointId).toBe("wh_v0");
    expect(stored?.razorpay?.webhookSecret).toBeTruthy();
  });

  it("keeps the school imported when the provider refuses the key", async () => {
    respond = () => json({ error: { message: "Invalid API Key provided" } }, 401);
    const { report, stored, codes, counts } = await run(STRIPE);
    expect(report.status).toBe("imported");
    expect(codes).toEqual(["payment_webhook_not_registered"]);
    expect(report.warnings[0]?.message).toContain("saved again");
    expect(counts).toEqual({ providers: 1, webhooksRegistered: 0, v0WebhooksReplaced: 0 });
    expect(stored?.stripe?.secretKey).toBe("sk_test_abc");
    expect(stored?.stripe?.webhookError).toBeTruthy();
    expect(stored?.stripe?.webhookSecret).toBeUndefined();
  });

  it("doesn't call a provider for a key Stripe would refuse, or an unsupported provider", async () => {
    const publishable = await run({ ...STRIPE, stripeSecret: "pk_live_wrong" });
    expect(publishable.codes).toEqual(["payment_keys_rejected"]);
    expect(publishable.report.warnings[0]?.message).toContain("publishable key");
    const lemon = await run({ paymentMethod: "lemonsqueezy", lemonsqueezyKey: "k" });
    expect(lemon.codes).toEqual(["payment_provider_unsupported"]);
    expect(lemon.stored).toEqual({});
    expect(calls).toEqual([]);
  });

  it("leaves the providers alone with --skip-payment-webhooks", async () => {
    const { codes, stored } = await run(STRIPE, { paymentWebhooks: false });
    expect(codes).toEqual(["payment_webhooks_skipped"]);
    expect(stored?.stripe?.secretKey).toBe("sk_test_abc");
    expect(calls).toEqual([]);
  });
});
