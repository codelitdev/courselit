/**
 * A v0 school's payment provider keys, and its payment webhooks
 * (docs/cli.md, section 4.7).
 *
 * The keys move with the school, encrypted like keys saved in the admin. v0's
 * providers send events to `<school host>/api/payment/webhook`, which 1.0
 * doesn't serve, so once the import is committed 1.0's webhook is registered
 * on the school's provider account, the same way saving the payment settings
 * does. v0's endpoint is handed to that registration as the school's earlier
 * one: Stripe deletes it once the new one exists, and Razorpay, whose API
 * can't delete webhooks, has it pointed at 1.0 in place.
 */
import { eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import {
  PAYMENT_WEBHOOK_PROVIDERS,
  registerPaymentWebhook,
  stripeSecretKeyProblem,
  WebhookRegistrationError,
} from "../payment-webhooks.js";
import {
  type PaymentProviderName,
  parseStoredPaymentSettings,
  type StoredPaymentSettings,
} from "../payments.js";
import type { AppDb } from "../types.js";
import { encryptIntegrationSecret } from "../utils/integration-secrets.js";

type JsonRecord = Record<string, unknown>;

const V0_WEBHOOK_PATH = "/api/payment/webhook";

const LABELS: Record<string, string> = {
  stripe: "Stripe",
  razorpay: "Razorpay",
  paypal: "PayPal",
  paytm: "Paytm",
  lemonsqueezy: "Lemon Squeezy",
};

export type PaymentNotice = { code: string; message: string };

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function settingsOf(domain: JsonRecord): JsonRecord {
  const settings = domain.settings;
  return settings && typeof settings === "object" && !Array.isArray(settings)
    ? (settings as JsonRecord)
    : {};
}

/**
 * The keys v0 kept for Stripe and Razorpay, as 1.0 stores them. v0's webhook
 * secrets aren't kept: they belong to v0's endpoints, and 1.0 registers its
 * own.
 */
export function paymentSettingsFromV0(domain: JsonRecord): {
  settings: StoredPaymentSettings;
  /** v0's payment method, when it had one. */
  method: string | null;
} {
  const v0 = settingsOf(domain);
  const method = text(v0.paymentMethod)?.toLowerCase() ?? null;
  const settings: StoredPaymentSettings = {};
  const stripe = { publishableKey: text(v0.stripeKey), secretKey: text(v0.stripeSecret) };
  if (stripe.publishableKey || stripe.secretKey) settings.stripe = stripe;
  const razorpay = { keyId: text(v0.razorpayKey), keySecret: text(v0.razorpaySecret) };
  if (razorpay.keyId || razorpay.keySecret) settings.razorpay = razorpay;
  if (method === "stripe" || method === "razorpay") settings.provider = method;
  return { settings, method };
}

function hasCredentials(settings: StoredPaymentSettings, provider: PaymentProviderName) {
  return provider === "stripe"
    ? Boolean(settings.stripe?.secretKey)
    : Boolean(settings.razorpay?.keyId && settings.razorpay?.keySecret);
}

const SAVE_AGAIN = "Save working keys in the admin's payment settings before selling.";

/**
 * Stores the school's v0 keys. Notices for what can't work as it is: a v0
 * provider this version doesn't support, or a key whose shape Stripe would
 * reject. Checks no provider, so it's the same in a dry run.
 */
export async function importLegacyPaymentSettings(
  db: AppDb,
  input: { schoolId: string; domain: JsonRecord },
) {
  const { settings, method } = paymentSettingsFromV0(input.domain);
  const warnings: PaymentNotice[] = [];
  if (method && method !== "stripe" && method !== "razorpay") {
    warnings.push({
      code: "payment_provider_unsupported",
      message: `CourseLit 0.74 took the school's payments with ${LABELS[method] ?? method}, which this version doesn't support. Set up Stripe or Razorpay in the admin's payment settings before selling.`,
    });
  }
  const secretKey = settings.stripe?.secretKey;
  const problem = secretKey ? stripeSecretKeyProblem(secretKey) : null;
  if (problem) {
    warnings.push({ code: "payment_keys_rejected", message: `${problem} ${SAVE_AGAIN}` });
  }
  const providers = PAYMENT_WEBHOOK_PROVIDERS.filter((provider) => settings[provider]).length;
  if (providers > 0) {
    await db
      .update(schema.schools)
      .set({ paymentSettingsEncrypted: encryptIntegrationSecret(JSON.stringify(settings)) })
      .where(eq(schema.schools.id, input.schoolId));
  }
  return {
    counts: { providers },
    rejectionByCode: {},
    rejections: [],
    warnings,
    /** Providers whose webhook can be registered. */
    webhookProviders: PAYMENT_WEBHOOK_PROVIDERS.filter(
      (provider) =>
        hasCredentials(settings, provider) &&
        !(provider === "stripe" && problem),
    ),
  };
}

/** Whether a webhook URL is v0's for this school. */
export function isV0WebhookUrl(url: string | undefined, domain: JsonRecord): boolean {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.pathname.replace(/\/+$/, "") !== V0_WEBHOOK_PATH) return false;
  const host = parsed.hostname.toLowerCase();
  const name = text(domain.name)?.toLowerCase();
  const custom = text(domain.customDomain)?.toLowerCase();
  return Boolean((custom && host === custom) || (name && host.startsWith(`${name}.`)));
}

function basic(keyId: string, keySecret: string) {
  return `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;
}

/** v0's endpoint for this school on the provider account, if it has one. */
async function findV0Webhook(
  provider: PaymentProviderName,
  settings: StoredPaymentSettings,
  domain: JsonRecord,
): Promise<string | null> {
  const response =
    provider === "stripe"
      ? await fetch("https://api.stripe.com/v1/webhook_endpoints?limit=100", {
          headers: { authorization: `Bearer ${settings.stripe?.secretKey}` },
        })
      : await fetch("https://api.razorpay.com/v1/webhooks", {
          headers: {
            authorization: basic(settings.razorpay?.keyId ?? "", settings.razorpay?.keySecret ?? ""),
          },
        });
  // Registration reports a refused key with the provider's own message.
  if (!response.ok) return null;
  const body = (await response.json().catch(() => ({}))) as {
    data?: Array<{ id: string; url?: string }>;
    items?: Array<{ id: string; url?: string }>;
  };
  const found = (body.data ?? body.items ?? []).find((endpoint) =>
    isV0WebhookUrl(endpoint.url, domain),
  );
  return found?.id ?? null;
}

/**
 * Registers 1.0's webhook on each of the school's provider accounts, replacing
 * v0's. Runs after the import is committed. A provider that refuses keeps the
 * reason in the school's payment settings, as a save in the admin would, and
 * the school stays imported.
 */
export async function connectImportedPaymentWebhooks(
  db: AppDb,
  input: {
    schoolId: string;
    schoolPublicId: string;
    domain: JsonRecord;
    providers: readonly PaymentProviderName[];
  },
): Promise<{ counts: { webhooksRegistered: number; v0WebhooksReplaced: number }; warnings: PaymentNotice[] }> {
  const counts = { webhooksRegistered: 0, v0WebhooksReplaced: 0 };
  const warnings: PaymentNotice[] = [];
  if (input.providers.length === 0) return { counts, warnings };
  const [school] = await db
    .select({ paymentSettingsEncrypted: schema.schools.paymentSettingsEncrypted })
    .from(schema.schools)
    .where(eq(schema.schools.id, input.schoolId))
    .limit(1);
  const settings = parseStoredPaymentSettings(school?.paymentSettingsEncrypted);
  for (const provider of input.providers) {
    const group = { ...(settings[provider] ?? {}) } as Record<string, string | undefined>;
    try {
      const v0Webhook = await findV0Webhook(provider, settings, input.domain).catch(() => null);
      if (v0Webhook) group.webhookEndpointId = v0Webhook;
      const webhook = await registerPaymentWebhook(
        provider,
        { ...settings, [provider]: group },
        input.schoolPublicId,
      );
      (settings as Record<string, unknown>)[provider] = {
        ...group,
        webhookSecret: webhook.secret,
        webhookEndpointId: webhook.endpointId,
        webhookUrl: webhook.url,
        webhookError: undefined,
      };
      counts.webhooksRegistered += 1;
      if (v0Webhook) counts.v0WebhooksReplaced += 1;
    } catch (error) {
      const message =
        error instanceof WebhookRegistrationError
          ? error.message
          : `Couldn't register the webhook with ${LABELS[provider]}.`;
      (settings as Record<string, unknown>)[provider] = {
        ...group,
        webhookEndpointId: undefined,
        webhookError: message,
      };
      warnings.push({
        code: "payment_webhook_not_registered",
        message: `${message} Payments won't be recorded until the payment settings are saved again in the admin with working keys.`,
      });
    }
  }
  await db
    .update(schema.schools)
    .set({ paymentSettingsEncrypted: encryptIntegrationSecret(JSON.stringify(settings)) })
    .where(eq(schema.schools.id, input.schoolId));
  return { counts, warnings };
}
