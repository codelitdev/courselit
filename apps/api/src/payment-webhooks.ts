import { randomBytes } from "node:crypto";
import { PAYMENT_WEBHOOK_EVENTS } from "@courselit/api-contract";
import type { PaymentProviderName, StoredPaymentSettings } from "./payments.js";

/**
 * Payment webhooks are registered on the school's own provider account when
 * the creator saves their keys, so the creator never copies URLs or secrets
 * around.
 */

export const PAYMENT_WEBHOOK_PROVIDERS = ["stripe", "razorpay"] as const satisfies readonly PaymentProviderName[];

const PROVIDER_LABELS: Record<PaymentProviderName, string> = {
  stripe: "Stripe",
  razorpay: "Razorpay",
};

/** The Stripe API version webhook payloads are pinned to. */
const STRIPE_WEBHOOK_API_VERSION = "2025-03-31.basil";

/**
 * Where providers deliver a school's payment events. One URL serves every
 * school: the school is read from the event's checkout metadata.
 * `PAYMENT_WEBHOOK_BASE_URL` overrides the default (the admin origin's API
 * proxy) where that origin isn't reachable from the internet, e.g. in
 * development behind a tunnel.
 */
export function paymentWebhookUrl(provider: PaymentProviderName): string {
  const base = (
    process.env.PAYMENT_WEBHOOK_BASE_URL ??
    `${process.env.WEB_ORIGIN ?? "http://localhost:3000"}/api`
  ).replace(/\/+$/, "");
  return `${base}/v1/storefront/webhooks/${provider}`;
}

export type RegisteredWebhook = {
  endpointId: string;
  secret: string;
  url: string;
};

export class WebhookRegistrationError extends Error {}

function failure(provider: string, status: number, detail?: string): WebhookRegistrationError {
  if (status === 401) {
    return new WebhookRegistrationError(`${provider} rejected the API key.`);
  }
  if (status === 403) {
    return new WebhookRegistrationError(
      `This ${provider} API key isn't allowed to manage webhooks. Use a key with webhook write access.`,
    );
  }
  return new WebhookRegistrationError(
    `Couldn't register the webhook with ${provider}${detail ? `: ${detail}` : ` (HTTP ${status})`}.`,
  );
}

/**
 * Why Stripe rejected a secret key, when the key's shape explains it: a key
 * copied without its `sk_`/`rk_` prefix, or a publishable key in the secret field.
 */
export function stripeSecretKeyProblem(secretKey: string): string | null {
  const key = secretKey.trim();
  if (/^(sk|rk)_(test|live)_/.test(key)) return null;
  if (key.startsWith("pk_")) {
    return "Stripe rejected the API key. That's the publishable key: the secret key starts with sk_.";
  }
  return "Stripe rejected the API key. Secret keys start with sk_ or rk_; check you copied the whole key.";
}

function stripeFailure(secretKey: string, status: number, detail?: string): WebhookRegistrationError {
  const problem = status === 401 ? stripeSecretKeyProblem(secretKey) : null;
  return problem ? new WebhookRegistrationError(problem) : failure("Stripe", status, detail);
}

async function errorDetail(response: Response): Promise<string | undefined> {
  const body = (await response.json().catch(() => null)) as
    | {
        error?: { message?: unknown; description?: unknown };
      }
    | null;
  const message = body?.error?.message ?? body?.error?.description;
  return typeof message === "string" ? message : undefined;
}

async function registerStripeWebhook(
  settings: NonNullable<StoredPaymentSettings["stripe"]>,
  schoolId: string,
): Promise<RegisteredWebhook> {
  const secretKey = settings.secretKey;
  if (!secretKey) throw new WebhookRegistrationError("Add the Stripe secret key first.");
  const headers = {
    authorization: `Bearer ${secretKey}`,
    "content-type": "application/x-www-form-urlencoded",
  };
  const url = paymentWebhookUrl("stripe");

  // Replace this school's earlier endpoints rather than piling up
  // duplicates: Stripe never shows a secret again, so an old endpoint is of
  // no use. Endpoints of other schools or apps on the account stay.
  const list = await fetch("https://api.stripe.com/v1/webhook_endpoints?limit=100", { headers });
  if (!list.ok) throw stripeFailure(secretKey, list.status, await errorDetail(list));
  const existing = ((await list.json()) as { data?: Array<{ id: string; metadata?: Record<string, string> }> }).data ?? [];
  const stale = existing.filter(
    (endpoint) =>
      endpoint.id === settings.webhookEndpointId ||
      endpoint.metadata?.courselit_school_id === schoolId,
  );

  const body = new URLSearchParams({
    url,
    api_version: STRIPE_WEBHOOK_API_VERSION,
    description: "CourseLit payments",
    "metadata[courselit_school_id]": schoolId,
  });
  PAYMENT_WEBHOOK_EVENTS.stripe.forEach((event, index) =>
    body.append(`enabled_events[${index}]`, event),
  );
  const created = await fetch("https://api.stripe.com/v1/webhook_endpoints", {
    method: "POST",
    headers,
    body,
  });
  if (!created.ok) throw stripeFailure(secretKey, created.status, await errorDetail(created));
  const endpoint = (await created.json()) as { id?: string; secret?: string };
  if (!endpoint.id || !endpoint.secret) throw failure("Stripe", created.status);

  for (const old of stale) {
    await fetch(`https://api.stripe.com/v1/webhook_endpoints/${encodeURIComponent(old.id)}`, {
      method: "DELETE",
      headers,
    }).catch(() => undefined);
  }
  return { endpointId: endpoint.id, secret: endpoint.secret, url };
}

async function registerRazorpayWebhook(
  settings: NonNullable<StoredPaymentSettings["razorpay"]>,
): Promise<RegisteredWebhook> {
  const { keyId, keySecret } = settings;
  if (!keyId || !keySecret) {
    throw new WebhookRegistrationError("Add the Razorpay key and secret key first.");
  }
  const headers = {
    authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
    "content-type": "application/json",
  };
  const url = paymentWebhookUrl("razorpay");

  // Razorpay's API creates and updates webhooks but can't delete them, so
  // the school's earlier webhook (or one already at this URL) is updated in
  // place rather than left behind with a secret nobody knows.
  const list = await fetch("https://api.razorpay.com/v1/webhooks", { headers });
  if (!list.ok) throw failure("Razorpay", list.status, await errorDetail(list));
  const existing = ((await list.json()) as { items?: Array<{ id: string; url?: string }> }).items ?? [];
  const reuse =
    existing.find((webhook) => webhook.id === settings.webhookEndpointId) ??
    existing.find((webhook) => webhook.url === url);

  const secret = randomBytes(20).toString("hex");
  const saved = await fetch(
    `https://api.razorpay.com/v1/webhooks${reuse ? `/${encodeURIComponent(reuse.id)}` : ""}`,
    {
      method: reuse ? "PUT" : "POST",
      headers,
      body: JSON.stringify({
        url,
        secret,
        // Razorpay replaces the whole event set, so name each one.
        events: Object.fromEntries(PAYMENT_WEBHOOK_EVENTS.razorpay.map((event) => [event, true])),
      }),
    },
  );
  if (!saved.ok) throw failure("Razorpay", saved.status, await errorDetail(saved));
  const webhook = (await saved.json()) as { id?: unknown };
  if (typeof webhook.id !== "string") throw failure("Razorpay", saved.status);
  return { endpointId: webhook.id, secret, url };
}

/**
 * Whether the school's registered webhook still exists and is live at the
 * provider. It can be deleted or disabled on the provider's dashboard, which
 * CourseLit isn't told about. Answers true when the provider can't be asked,
 * so a flaky check never replaces a working webhook.
 */
export async function paymentWebhookIsLive(
  provider: PaymentProviderName,
  settings: StoredPaymentSettings,
): Promise<boolean> {
  try {
    switch (provider) {
      case "stripe": {
        const { secretKey, webhookEndpointId, webhookUrl } = settings.stripe ?? {};
        if (!secretKey || !webhookEndpointId) return false;
        const response = await fetch(
          `https://api.stripe.com/v1/webhook_endpoints/${encodeURIComponent(webhookEndpointId)}`,
          { headers: { authorization: `Bearer ${secretKey}` } },
        );
        if (response.status === 404) return false;
        if (!response.ok) return true;
        const endpoint = (await response.json()) as { status?: string; url?: string };
        return endpoint.status !== "disabled" && endpoint.url === webhookUrl;
      }
      case "razorpay": {
        const { keyId, keySecret, webhookEndpointId, webhookUrl } = settings.razorpay ?? {};
        if (!keyId || !keySecret || !webhookEndpointId) return false;
        const response = await fetch("https://api.razorpay.com/v1/webhooks", {
          headers: {
            authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
          },
        });
        if (!response.ok) return true;
        const items =
          ((await response.json()) as { items?: Array<{ id: string; url?: string; active?: boolean }> })
            .items ?? [];
        const webhook = items.find((item) => item.id === webhookEndpointId);
        return Boolean(webhook && webhook.active !== false && webhook.url === webhookUrl);
      }
    }
  } catch {
    return true;
  }
}

/** Register (or replace) the provider's webhook for a school. */
export async function registerPaymentWebhook(
  provider: PaymentProviderName,
  settings: StoredPaymentSettings,
  schoolId: string,
): Promise<RegisteredWebhook> {
  try {
    switch (provider) {
      case "stripe":
        return await registerStripeWebhook(settings.stripe ?? {}, schoolId);
      case "razorpay":
        return await registerRazorpayWebhook(settings.razorpay ?? {});
    }
  } catch (error) {
    if (error instanceof WebhookRegistrationError) throw error;
    throw new WebhookRegistrationError(
      `Couldn't reach ${PROVIDER_LABELS[provider]} to register the webhook. Try again.`,
    );
  }
}
