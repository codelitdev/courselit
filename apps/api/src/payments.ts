import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createLearnerTranslator, resolveLearnerLocale } from "@courselit/learner-i18n";
import {
  PAYMENT_TRIAL_CAPABILITIES,
  TRIAL_METADATA_KEY,
  trialRefusal,
  type TrialCapability,
} from "@courselit/api-contract";
import { formatMoney } from "@courselit/api-contract/money";
import { paymentWebhookUrl } from "./payment-webhooks.js";
import { decryptIntegrationSecret } from "./utils/integration-secrets.js";
import type { AppDb } from "./types.js";
import * as schema from "./db/schema/index.js";
import { eq } from "drizzle-orm";

export const paymentProviderNames = ["stripe", "razorpay"] as const;
export type PaymentProviderName = (typeof paymentProviderNames)[number];

export function isPaymentProviderName(value: unknown): value is PaymentProviderName {
  return paymentProviderNames.includes(value as PaymentProviderName);
}

/**
 * The school and provider whose webhook secret verified an event. Any school
 * owner can sign events with their own secret, so every checkout, payment,
 * invoice and subscription an event touches must belong to this scope.
 */
export type PaymentWebhookScope = {
  schoolId: string;
  provider: Exclude<PaymentProviderName, "free">;
};

export type StoredPaymentSettings = {
  provider?: PaymentProviderName | null;
  stripe?: {
    publishableKey?: string;
    secretKey?: string;
    webhookSecret?: string;
    /** Set by automatic webhook registration (see payment-webhooks.ts). */
    webhookEndpointId?: string;
    webhookUrl?: string;
    /** Why the last automatic registration failed. */
    webhookError?: string;
  };
  razorpay?: {
    keyId?: string;
    keySecret?: string;
    webhookSecret?: string;
    /** Set by automatic webhook registration (see payment-webhooks.ts). */
    webhookEndpointId?: string;
    webhookUrl?: string;
    /** Why the last automatic registration failed. */
    webhookError?: string;
  };

};

export type PaymentCheckoutInput = {
  paymentPlan: {
    kind: "free" | "one_time" | "subscription" | "installment";
    amountMinor: number;
    billingInterval: "month" | "year" | null;
    installmentCount: number | null;
    providerProductId: string | null;
  };
  /**
   * A discount code that applies to only the first `payments` payments of a
   * subscription or installment plan: `paymentPlan.amountMinor` is then the
   * full price, and the gateway takes `amountOffMinor` off those payments.
   * Discounts on every payment arrive as a lower `amountMinor` instead.
   */
  discount?: { code: string; amountOffMinor: number; payments: number };
  /**
   * The extra product the learner ticked at checkout, charged once on top of
   * `paymentPlan.amountMinor`. Only one-time plans carry one.
   */
  addOn?: { title: string; amountMinor: number };
  /**
   * A free trial: the first charge is `days` days from now. Only subscription
   * plans carry one, only when the provider's `trials` capability allows it,
   * and never with `addOn`, nor with `discount` unless the provider declares
   * `trialDiscounts`. The adapter adds `TRIAL_METADATA_KEY` to the metadata,
   * and maps trial events only for checkouts that carry it.
   */
  trial?: { days: number; requirePaymentMethod: boolean };
  product: { id: string; title: string };
  /**
   * The selling school's name. Hosted pages that allow it show it, since
   * the provider account's own name may be a company the learner doesn't know.
   */
  schoolName?: string;
  customer: { email: string; name: string };
  currency: string;
  /** The school's learner language; hosted checkout pages that can follow it do. */
  locale: string;
  returnUrl: string;
  metadata: Record<string, string>;
};

export type PaymentCheckoutResult = {
  checkoutId: string;
  checkoutUrl: string | null;
  checkoutData: {
    provider: PaymentProviderName;
    publicKey?: string;
    orderId?: string;
    subscriptionId?: string;
    customerEmail?: string;
    customerName?: string;
    /**
     * Notes the in-page checkout attaches to the learner's payment. A Razorpay
     * trial sends CourseLit's trial marker, so the refundable authorisation
     * payment's events can be told apart from charges.
     */
    notes?: Record<string, string>;
  } | null;
};

export type NormalizedPaymentEvent = {
  eventId: string;
  eventType: string;
  data: Record<string, unknown>;
};

export type CancelSubscriptionOptions = {
  /**
   * Stop renewing but keep the subscription (and the learner's access) until
   * the end of the period already paid for. Defaults to an immediate cancel.
   */
  atPeriodEnd?: boolean;
};

export type RefundPaymentInput = {
  /** The provider's payment id, as recorded from the payment webhook. */
  providerPaymentId: string;
  /** What is left to refund, in the currency's minor unit. */
  amountMinor: number;
  currency: string;
  /** Stable per payment, so a retried refund is never sent twice. */
  idempotencyKey: string;
};

export type CancelSubscriptionResult = {
  /** When the provider will end the subscription, if it reports it. */
  endsAt: Date | null;
};

/**
 * A school's payment gateway, as learner commerce uses it. Adapters are
 * stateless and map provider webhooks to normalised `payment.*` and
 * `subscription.*` events.
 *
 * Free trials: `trials` says what the gateway can do. A gateway supports
 * trials only if it meets the checklist in
 * docs/trial-period-during-checkouts.md ("Evaluating a new gateway"):
 *   1. start a subscription whose first charge is N days in the future;
 *   2. collect or authorise a payment method at checkout (and say whether it
 *      can skip that);
 *   3. report a subscription created in a trial, every charge and charge
 *      failure, and cancellation, each with the subscription id and
 *      CourseLit's metadata;
 *   4. cancel during the trial with no charge;
 *   5. report the subscription's state, so `validateSubscription` can tell
 *      "in trial" from "lapsed".
 * For trial checkouts (metadata carries `TRIAL_METADATA_KEY`) an adapter
 * reports `subscription.trial_started` with `trial_ends_at`, maps the trial
 * checkout's own completion, $0 invoices and authorisation-only payments to
 * `payment.ignored`, and reports the first real charge as `payment.succeeded`.
 * A new gateway is done when it passes payment-adapter-contract.test.ts.
 */
export type PaymentProvider = {
  name: PaymentProviderName;
  /** What the gateway can do for free trials (see the checklist above). */
  trials: TrialCapability;
  createCheckout(input: PaymentCheckoutInput): Promise<PaymentCheckoutResult>;
  /**
   * What an in-page checkout needs to open again for a payment that was never
   * finished, on the same order or subscription so it can't be paid twice. A
   * provider with a hosted page leaves it out: its `checkoutUrl` still works.
   */
  resumeCheckout?(input: {
    checkoutId: string;
    recurring: boolean;
    customer: { email: string; name: string };
    notes?: Record<string, string>;
  }): PaymentCheckoutResult["checkoutData"];
  cancelSubscription?(
    providerSubscriptionId: string,
    options?: CancelSubscriptionOptions,
  ): Promise<CancelSubscriptionResult | void>;
  /**
   * Whether a subscription still runs, a failed renewal being retried
   * included. False only when the provider says it is over: one that can't
   * answer counts as still running, or its outage would end a paying
   * learner's access and let them subscribe twice.
   */
  validateSubscription?(providerSubscriptionId: string): Promise<boolean>;
  /**
   * Whether the provider still runs a subscription CourseLit has recorded as
   * ended. Unlike `validateSubscription` it throws when the provider can't be
   * reached, so the event that asked is retried rather than misjudged.
   */
  isSubscriptionLive?(providerSubscriptionId: string): Promise<boolean>;
  /**
   * Gives a learner's payment back in full (whatever is left after earlier
   * partial refunds). Throws when the provider refuses, so nothing is recorded
   * as refunded that wasn't.
   */
  refundPayment?(input: RefundPaymentInput): Promise<void>;
  verifyWebhook(rawBody: string, headers: Record<string, string | undefined>, now: Date): void;
  parseWebhook(rawBody: string, headers: Record<string, string | undefined>): NormalizedPaymentEvent;
  /**
   * Fills in what a verified event leaves out but later events will refer to,
   * by asking the provider. Throws when the provider can't be reached, so the
   * event is retried.
   */
  completeWebhookEvent?(event: NormalizedPaymentEvent): Promise<NormalizedPaymentEvent>;
};

/**
 * The metadata a checkout sends to the provider: CourseLit's own, plus the
 * trial marker for a trial checkout. Throws for a trial the provider can't
 * honour, so a plan can never be sold with a trial the gateway would ignore.
 */
export function trialCheckoutMetadata(
  input: PaymentCheckoutInput,
  capability: TrialCapability,
): Record<string, string> {
  if (!input.trial) return input.metadata;
  if (input.paymentPlan.kind !== "subscription") {
    throw new Error("trial_requires_subscription_plan");
  }
  if (input.addOn) throw new Error("trial_with_add_on");
  if (input.discount && !(capability.supported && capability.trialDiscounts)) {
    throw new Error("trial_with_discount_unsupported");
  }
  const refusal = trialRefusal(capability, input.trial);
  if (refusal) throw new Error(refusal);
  return { ...input.metadata, [TRIAL_METADATA_KEY]: String(input.trial.days) };
}

function hasTrialMetadata(...sources: Record<string, unknown>[]): boolean {
  return sources.some((source) => Boolean(stringValue(source[TRIAL_METADATA_KEY])));
}

function required(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${field}_required`);
  return value.trim();
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function integerValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
}

/** Provider timestamps arrive as Unix seconds (Stripe, Razorpay) or ISO strings. */
function isoDate(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return new Date(value * 1000).toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  return null;
}

function dateOrNull(value: string | null): Date | null {
  return value ? new Date(value) : null;
}

function metadata(value: unknown): Record<string, string> {
  const source = objectValue(value);
  return Object.fromEntries(
    Object.entries(source).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

function form(fields: Record<string, string | number | boolean | undefined>): string {
  return Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join("&");
}

function jsonResponse(body: unknown, provider: string): Record<string, unknown> {
  const object = objectValue(body);
  if (Object.keys(object).length === 0) throw new Error(`${provider}_invalid_response`);
  return object;
}

/** HTTP Basic auth; Stripe takes the secret key as the user and no password. */
function basicAuth(user: string, password = ""): string {
  return `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`;
}

function hmacHex(secret: string, value: string): string {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

function verifyDigest(actualValue: string, expectedValue: string, errorCode: string): void {
  const actual = Buffer.from(actualValue, "utf8");
  const expected = Buffer.from(expectedValue, "utf8");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new Error(errorCode);
  }
}

/**
 * Stripe takes amounts in the currency's minor unit, except ISK and UGX: both
 * have no decimals, yet Stripe still expects them in hundredths (5 ISK is 500).
 * https://docs.stripe.com/currencies#special-cases
 */
const STRIPE_HUNDREDTHS = new Set(["ISK", "UGX"]);

export function toStripeAmount(amountMinor: number, currency: string): number {
  return STRIPE_HUNDREDTHS.has(currency.toUpperCase()) ? amountMinor * 100 : amountMinor;
}

export function fromStripeAmount(amount: number, currency: string): number {
  return STRIPE_HUNDREDTHS.has(currency.toUpperCase()) ? Math.round(amount / 100) : amount;
}

/**
 * What a Stripe refund is created against: the payment intent CourseLit
 * records for payments (see `completeWebhookEvent`), or a charge.
 */
export function stripeRefundTarget(providerPaymentId: string): {
  field: "payment_intent" | "charge";
  id: string;
} {
  if (providerPaymentId.startsWith("pi_")) {
    return { field: "payment_intent", id: providerPaymentId };
  }
  if (providerPaymentId.startsWith("ch_") || providerPaymentId.startsWith("py_")) {
    return { field: "charge", id: providerPaymentId };
  }
  throw new Error("stripe_refund_unsupported_payment");
}

/**
 * Where Stripe sends a learner who finished paying. Without the mark, the
 * learner went back or cancelled, which the checkout page couldn't tell from
 * a payment whose confirmation is late (#1376).
 */
export function paidReturnUrl(returnUrl: string): string {
  const [address, ...fragment] = returnUrl.split("#");
  const marked = `${address}${address!.includes("?") ? "&" : "?"}payment=submitted`;
  return [marked, ...fragment].join("#");
}

/**
 * What an installment plan costs in all, for the provider's payment page: it
 * reads like a subscription without an end otherwise (#1371). With a discount
 * on only the first payments no single price holds, so only their number and
 * the total are named. Null for other plans.
 */
export function installmentTerms(input: PaymentCheckoutInput): string | null {
  const { kind, amountMinor, billingInterval, installmentCount } = input.paymentPlan;
  if (kind !== "installment" || !installmentCount) return null;
  const { t, locale } = createLearnerTranslator(input.locale);
  const money = (minor: number) => formatMoney(minor, input.currency, { locale });
  const { discount } = input;
  const discountTotal = discount
    ? Math.min(discount.amountOffMinor, amountMinor) *
      Math.min(discount.payments, installmentCount)
    : 0;
  const values = {
    interval: billingInterval === "year" ? "year" : "month",
    count: installmentCount,
    total: money(amountMinor * installmentCount - discountTotal),
  };
  return discountTotal > 0
    ? t("checkout.installmentTermsDiscounted", values)
    : t("checkout.installmentTerms", { ...values, price: money(amountMinor) });
}

/**
 * The form fields of a Stripe Checkout session for a school's sale, on the
 * school's own Stripe account. Stripe's page header always shows the account's
 * public business name (a Stripe account setting, not a session field), so the
 * line item carries the product title and the school's name to make clear what
 * is being bought and from whom.
 */
export function stripeCheckoutSessionParams(
  input: PaymentCheckoutInput,
  couponId: string | null = null,
): Record<string, string | number | boolean | undefined> {
  const recurring =
    input.paymentPlan.kind === "subscription" || input.paymentPlan.kind === "installment";
  const schoolName = input.schoolName?.trim();
  const metadata = trialCheckoutMetadata(input, PAYMENT_TRIAL_CAPABILITIES.stripe);
  const terms = installmentTerms(input);
  return {
    mode: recurring ? "subscription" : "payment",
    success_url: paidReturnUrl(input.returnUrl),
    cancel_url: input.returnUrl,
    customer_email: input.customer.email,
    // Stripe Checkout supports every learner language under the same
    // code, so the payment page matches the rest of the school.
    locale: resolveLearnerLocale(input.locale),
    // No `allow_promotion_codes`: a Stripe-side promo code changes the
    // paid amount, and the webhook's strict amount check would then
    // reject a payment the learner already made. CourseLit's own
    // discount codes are priced on the server and arrive as `couponId`.
    ...(couponId ? { "discounts[0][coupon]": couponId } : {}),
    ...(terms ? { "custom_text[submit][message]": terms } : {}),
    "line_items[0][quantity]": 1,
    "line_items[0][price_data][currency]": input.currency.toLowerCase(),
    "line_items[0][price_data][unit_amount]": toStripeAmount(
      input.paymentPlan.amountMinor,
      input.currency,
    ),
    "line_items[0][price_data][product_data][name]": input.product.title,
    // Stripe rejects an empty description, so leave it out without a name.
    ...(schoolName
      ? { "line_items[0][price_data][product_data][description]": schoolName }
      : {}),
    ...(input.addOn && !recurring
      ? {
          "line_items[1][quantity]": 1,
          "line_items[1][price_data][currency]": input.currency.toLowerCase(),
          "line_items[1][price_data][unit_amount]": toStripeAmount(
            input.addOn.amountMinor,
            input.currency,
          ),
          "line_items[1][price_data][product_data][name]": input.addOn.title,
          ...(schoolName
            ? { "line_items[1][price_data][product_data][description]": schoolName }
            : {}),
        }
      : {}),
    ...(recurring
      ? {
          "line_items[0][price_data][recurring][interval]": input.paymentPlan.billingInterval === "year" ? "year" : "month",
          // Renewal invoices only carry the subscription's metadata, so
          // the checkout identifiers must live on the subscription too.
          ...Object.fromEntries(
            Object.entries(metadata).map(([key, value]) => [
              `subscription_data[metadata][${key}]`,
              value,
            ]),
          ),
          ...(input.paymentPlan.installmentCount
            ? { "subscription_data[metadata][courselit_installment_count]": input.paymentPlan.installmentCount }
            : {}),
          ...(input.trial
            ? {
                "subscription_data[trial_period_days]": input.trial.days,
                // Without a card Stripe still starts the trial, and cancels
                // the subscription at the trial end if none was added.
                ...(input.trial.requirePaymentMethod
                  ? {}
                  : {
                      payment_method_collection: "if_required",
                      "subscription_data[trial_settings][end_behavior][missing_payment_method]":
                        "cancel",
                    }),
              }
            : {}),
        }
      : Object.fromEntries(
          // Refund and dispute events carry the charge, not the session.
          Object.entries(metadata).map(([key, value]) => [
            `payment_intent_data[metadata][${key}]`,
            value,
          ]),
        )),
    ...Object.fromEntries(Object.entries(metadata).map(([key, value]) => [`metadata[${key}]`, value])),
  };
}

/** Statuses in which the provider takes no further payment for a subscription. */
const STRIPE_ENDED_STATUSES = new Set([
  "canceled",
  "unpaid",
  "paused",
  "incomplete",
  "incomplete_expired",
]);
const RAZORPAY_ENDED_STATUSES = new Set([
  "cancelled",
  "completed",
  "expired",
  "halted",
  "paused",
  "created",
]);

/** A provider answer worth asking again for, rather than a definite "no". */
function isTemporaryFailure(status: number): boolean {
  return status === 429 || status >= 500;
}

class RazorpayRequestError extends Error {
  constructor(
    readonly status: number,
    reason: string,
  ) {
    super(`razorpay_request_failed_${status}${reason}`);
  }
}

class StripePayment implements PaymentProvider {
  readonly name = "stripe" as const;
  readonly trials: TrialCapability = PAYMENT_TRIAL_CAPABILITIES.stripe;
  constructor(private readonly settings: NonNullable<StoredPaymentSettings["stripe"]>) {}

  /**
   * A single-use Stripe coupon for a discount that ends after some payments.
   * CourseLit has already worked out the amount; Stripe only applies it to
   * the right invoices. A `repeating` coupon counts months, so a yearly plan
   * gets twelve per discounted payment.
   */
  private async createDiscountCoupon(
    input: PaymentCheckoutInput,
    discount: NonNullable<PaymentCheckoutInput["discount"]>,
  ): Promise<string> {
    const secretKey = required(this.settings.secretKey, "stripe_secret_key");
    const monthsPerPayment = input.paymentPlan.billingInterval === "year" ? 12 : 1;
    const response = await fetch("https://api.stripe.com/v1/coupons", {
      method: "POST",
      headers: {
        authorization: basicAuth(secretKey),
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form({
        name: discount.code.slice(0, 40),
        amount_off: toStripeAmount(discount.amountOffMinor, input.currency),
        currency: input.currency.toLowerCase(),
        ...(discount.payments <= 1
          ? { duration: "once" }
          : {
              duration: "repeating",
              duration_in_months: discount.payments * monthsPerPayment,
            }),
        max_redemptions: 1,
        ...Object.fromEntries(
          Object.entries(input.metadata).map(([key, value]) => [
            `metadata[${key}]`,
            value,
          ]),
        ),
      }),
    });
    if (!response.ok) throw new Error(`stripe_coupon_failed_${response.status}`);
    return required(
      jsonResponse(await response.json(), "stripe").id,
      "stripe_coupon_id",
    );
  }

  async createCheckout(input: PaymentCheckoutInput): Promise<PaymentCheckoutResult> {
    const secretKey = required(this.settings.secretKey, "stripe_secret_key");
    // Refuse a trial Stripe can't honour before creating anything there.
    trialCheckoutMetadata(input, this.trials);
    const recurring =
      input.paymentPlan.kind === "subscription" ||
      input.paymentPlan.kind === "installment";
    const couponId =
      input.discount && recurring
        ? await this.createDiscountCoupon(input, input.discount)
        : null;
    const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { authorization: basicAuth(secretKey), "content-type": "application/x-www-form-urlencoded" },
      body: form(stripeCheckoutSessionParams(input, couponId)),
    });
    if (!response.ok) throw new Error(`stripe_checkout_failed_${response.status}`);
    const body = jsonResponse(await response.json(), "stripe");
    return {
      checkoutId: required(body.id, "stripe_checkout_id"),
      checkoutUrl: required(body.url, "stripe_checkout_url"),
      checkoutData: null,
    };
  }

  async cancelSubscription(
    providerSubscriptionId: string,
    options: CancelSubscriptionOptions = {},
  ): Promise<CancelSubscriptionResult> {
    const authorization = basicAuth(required(this.settings.secretKey, "stripe_secret_key"));
    const url = `https://api.stripe.com/v1/subscriptions/${encodeURIComponent(providerSubscriptionId)}`;
    const response = options.atPeriodEnd
      ? await fetch(url, {
          method: "POST",
          headers: { authorization, "content-type": "application/x-www-form-urlencoded" },
          body: form({ cancel_at_period_end: true }),
        })
      : await fetch(url, { method: "DELETE", headers: { authorization } });
    if (!response.ok) {
      // Cancelled before, in the dashboard or by an earlier try. Stripe then
      // answers "not found", as it does for another account's, so it is asked.
      if (!options.atPeriodEnd) {
        const current = await fetch(url, { headers: { authorization } });
        const status = current.ok ? objectValue(await current.json()).status : null;
        if (status === "canceled" || status === "incomplete_expired") return { endsAt: null };
      }
      throw new Error(`stripe_subscription_cancel_failed_${response.status}`);
    }
    const body = objectValue(await response.json().catch(() => ({})));
    return {
      endsAt: options.atPeriodEnd
        ? dateOrNull(isoDate(body.cancel_at) ?? stripePeriodEnd(body))
        : null,
    };
  }

  async refundPayment(input: RefundPaymentInput): Promise<void> {
    const secretKey = required(this.settings.secretKey, "stripe_secret_key");
    const target = stripeRefundTarget(input.providerPaymentId);
    const response = await fetch("https://api.stripe.com/v1/refunds", {
      method: "POST",
      headers: {
        authorization: basicAuth(secretKey),
        "content-type": "application/x-www-form-urlencoded",
        "idempotency-key": input.idempotencyKey,
      },
      body: form({
        [target.field]: target.id,
        amount: toStripeAmount(input.amountMinor, input.currency),
      }),
    });
    if (!response.ok) throw new Error(`stripe_refund_failed_${response.status}`);
  }

  async validateSubscription(providerSubscriptionId: string): Promise<boolean> {
    try {
      const response = await fetch(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(providerSubscriptionId)}`, {
        headers: { authorization: basicAuth(required(this.settings.secretKey, "stripe_secret_key")) },
      });
      if (!response.ok) return true;
      const body = objectValue(await response.json());
      return !STRIPE_ENDED_STATUSES.has(stringValue(body.status) ?? "");
    } catch {
      return true;
    }
  }

  async isSubscriptionLive(providerSubscriptionId: string): Promise<boolean> {
    const response = await fetch(
      `https://api.stripe.com/v1/subscriptions/${encodeURIComponent(providerSubscriptionId)}`,
      {
        headers: {
          authorization: basicAuth(
            required(this.settings.secretKey, "stripe_secret_key"),
          ),
        },
      },
    );
    if (!response.ok) {
      if (isTemporaryFailure(response.status)) {
        throw new Error(`stripe_subscription_failed_${response.status}`);
      }
      return false;
    }
    const body = objectValue(await response.json());
    return body.status === "active" || body.status === "trialing";
  }

  /**
   * A subscription's payments are reported against its invoices: the checkout
   * session (first payment) and, from API version 2025-03-31, renewal
   * invoices carry no payment intent. A refund or dispute, though, names only
   * the payment intent (its charge no longer links to the invoice), so record
   * each invoice payment under the payment intent that paid it.
   */
  async completeWebhookEvent(event: NormalizedPaymentEvent): Promise<NormalizedPaymentEvent> {
    const invoiceId = stringValue(event.data.invoice_id);
    const paymentId = stringValue(event.data.payment_id);
    if (event.eventType !== "payment.succeeded" || !invoiceId || paymentId?.startsWith("pi_")) {
      return event;
    }
    const response = await fetch(
      `https://api.stripe.com/v1/invoice_payments?invoice=${encodeURIComponent(invoiceId)}&limit=10`,
      {
        headers: {
          authorization: basicAuth(required(this.settings.secretKey, "stripe_secret_key")),
          // Invoice payments exist from this version on; pin it so the call
          // works whatever version the account defaults to.
          "stripe-version": "2025-03-31.basil",
        },
      },
    );
    if (!response.ok) throw new Error(`stripe_invoice_payments_failed_${response.status}`);
    const payments = (objectValue(await response.json()).data as unknown[] | undefined) ?? [];
    const paid = payments
      .map(objectValue)
      .find((item) => item.status === "paid" && objectValue(item.payment).type === "payment_intent");
    const paymentIntent = stringValue(objectValue(paid?.payment).payment_intent);
    return paymentIntent
      ? { ...event, data: { ...event.data, payment_id: paymentIntent } }
      : event;
  }

  verifyWebhook(rawBody: string, headers: Record<string, string | undefined>, now: Date): void {
    const signature = required(headers["stripe-signature"], "stripe_signature");
    const secret = required(this.settings.webhookSecret, "stripe_webhook_secret");
    const timestamp = signature.match(/(?:^|,)t=(\d+)/)?.[1];
    if (!timestamp || Math.abs(Math.floor(now.getTime() / 1000) - Number(timestamp)) > 300) {
      throw new Error("stripe_signature_expired");
    }
    const candidates = signature
      .split(",")
      .filter((item) => item.startsWith("v1="))
      .map((item) => item.slice(3));
    const expected = hmacHex(secret, `${timestamp}.${rawBody}`);
    if (!candidates.some((candidate) => {
      try { verifyDigest(candidate, expected, "stripe_signature_invalid"); return true; } catch { return false; }
    })) throw new Error("stripe_signature_invalid");
  }

  parseWebhook(rawBody: string, headers: Record<string, string | undefined>): NormalizedPaymentEvent {
    const event = objectValue(JSON.parse(rawBody));
    const object = objectValue(objectValue(event.data).object);
    const eventName = required(event.type, "stripe_event_type");
    const objectType = stringValue(object.object);
    const isSubscriptionObject =
      objectType === "subscription" || eventName.startsWith("customer.subscription.");
    const isInvoiceObject = objectType === "invoice" || eventName.startsWith("invoice.");
    // Invoices carry subscription metadata in `subscription_details` (and in
    // `parent.subscription_details` from API version 2025-03-31 onwards).
    const subscriptionDetails = {
      ...objectValue(objectValue(object.parent).subscription_details),
      ...objectValue(object.subscription_details),
    };
    const objectMetadata = metadata(object.metadata);
    const subscriptionMetadata = metadata(subscriptionDetails.metadata);
    const trial = hasTrialMetadata(subscriptionMetadata, objectMetadata);
    const periodEnd = isSubscriptionObject ? stripePeriodEnd(object) : null;
    const cancelAt = isSubscriptionObject
      ? isoDate(object.cancel_at) ?? (object.cancel_at_period_end === true ? periodEnd : null)
      : null;
    const stripeCurrency = stringValue(object.currency)?.toUpperCase();
    const rawAmount =
      integerValue(object.amount_total) ??
      integerValue(object.amount_paid) ??
      integerValue(object.amount);
    const stripeAmount =
      rawAmount === null || !stripeCurrency
        ? rawAmount
        : fromStripeAmount(rawAmount, stripeCurrency);
    // A charge reports everything refunded so far, across partial refunds.
    const rawRefunded = integerValue(object.amount_refunded);
    const stripeRefunded =
      rawRefunded === null || !stripeCurrency
        ? rawRefunded
        : fromStripeAmount(rawRefunded, stripeCurrency);
    const data: Record<string, unknown> = {
      ...object,
      metadata: { ...subscriptionMetadata, ...objectMetadata },
      payment_id: stringValue(object.payment_intent) ?? stringValue(object.id),
      subscription_id:
        stringValue(object.subscription) ??
        stringValue(subscriptionDetails.subscription) ??
        (isSubscriptionObject ? stringValue(object.id) : null),
      amount: stripeAmount,
      refunded_amount: stripeRefunded,
      currency: stripeCurrency,
      // A subscription-mode checkout session and the first invoice share the
      // invoice id; a charge carries it as `invoice` on older API versions.
      invoice_id: isInvoiceObject ? stringValue(object.id) : stringValue(object.invoice),
      current_period_end: periodEnd,
      cancel_at: cancelAt,
      trial_ends_at: isSubscriptionObject && trial ? isoDate(object.trial_end) : null,
      payment_method_on_file: isSubscriptionObject && trial
        ? Boolean(
            stringValue(object.default_payment_method) ??
              stringValue(objectValue(object.default_payment_method).id),
          )
        : null,
    };
    return {
      eventId: required(event.id ?? headers["stripe-event-id"], "stripe_event_id"),
      eventType: stripeEventType(eventName, object, { trial, amount: stripeAmount }),
      data,
    };
  }
}

/** Current period end of a Stripe subscription across API versions. */
function stripePeriodEnd(subscription: Record<string, unknown>): string | null {
  const firstItem = objectValue(
    (objectValue(subscription.items).data as unknown[] | undefined)?.[0],
  );
  return isoDate(subscription.current_period_end) ?? isoDate(firstItem.current_period_end);
}

/**
 * Map a Stripe event to a normalised payment event. Each charge is counted
 * once: the checkout session completion is the first payment of a
 * subscription, so the `invoice.paid` for that same first invoice
 * (`billing_reason: subscription_create`) is ignored and only renewals
 * (`subscription_cycle`, etc.) count from `invoice.paid`.
 *
 * A trial checkout (its metadata carries `TRIAL_METADATA_KEY`) is not a
 * payment: Stripe completes its session as `paid` with a $0 total, and pays a
 * $0 trial invoice. The trial's first real charge is a `subscription_cycle`
 * invoice, reported like any renewal.
 */
function stripeEventType(
  eventName: string,
  object: Record<string, unknown>,
  context: { trial: boolean; amount: number | null } = { trial: false, amount: null },
): string {
  if (
    eventName === "customer.subscription.created" &&
    context.trial &&
    object.status === "trialing"
  ) {
    return "subscription.trial_started";
  }
  switch (eventName) {
    case "checkout.session.completed":
      // A trial starts with a $0 completion; a charged one means the trial
      // was not applied, and the payment counts as usual.
      if (context.trial && context.amount === 0) return "payment.ignored";
      // Delayed payment methods complete the session before the money moves;
      // `async_payment_succeeded` follows once it does.
      return object.payment_status === "unpaid" ? "payment.processing" : "payment.succeeded";
    case "checkout.session.async_payment_succeeded":
      return "payment.succeeded";
    case "invoice.paid":
      return object.billing_reason === "subscription_create" ||
        (context.trial && context.amount === 0)
        ? "payment.ignored"
        : "payment.succeeded";
    case "checkout.session.async_payment_failed":
    case "invoice.payment_failed":
      return "payment.failed";
    case "charge.refunded":
      // Partial refunds keep access; only a fully refunded charge revokes it.
      return object.refunded === false ? "payment.partially_refunded" : "payment.refunded";
    case "charge.dispute.created":
      return "payment.disputed";
    case "customer.subscription.deleted":
      return "subscription.cancelled";
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.paused":
    case "customer.subscription.resumed":
      switch (object.status) {
        case "active":
        case "trialing":
          return object.cancel_at_period_end === true || object.cancel_at
            ? "subscription.cancel_scheduled"
            : "subscription.active";
        case "past_due":
        case "unpaid":
        case "paused":
          return "subscription.past_due";
        case "canceled":
          return "subscription.cancelled";
        case "incomplete_expired":
          return "subscription.expired";
        default:
          return "payment.ignored";
      }
    default:
      return "payment.ignored";
  }
}

/** Deterministic dedupe key derived from the signed raw body only. */
function signedBodyKey(provider: string, rawBody: string): string {
  return `${provider}:body:${createHash("sha256").update(rawBody).digest("hex")}`;
}

class RazorpayPayment implements PaymentProvider {
  readonly name = "razorpay" as const;
  readonly trials: TrialCapability = PAYMENT_TRIAL_CAPABILITIES.razorpay;
  constructor(private readonly settings: NonNullable<StoredPaymentSettings["razorpay"]>) {}

  private async request(path: string, init: RequestInit): Promise<Record<string, unknown>> {
    const keyId = required(this.settings.keyId, "razorpay_key_id");
    const keySecret = required(this.settings.keySecret, "razorpay_key_secret");
    const response = await fetch(`https://api.razorpay.com/v1${path}`, {
      ...init,
      headers: { authorization: basicAuth(keyId, keySecret), "content-type": "application/json", ...(init.headers ?? {}) },
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        error?: { description?: unknown };
      } | null;
      const reason =
        typeof body?.error?.description === "string"
          ? `: ${body.error.description}`
          : "";
      throw new RazorpayRequestError(response.status, reason);
    }
    return jsonResponse(await response.json(), "razorpay");
  }

  /**
   * `cancel_at_cycle_end: 1` keeps the subscription active until the current
   * billing cycle ends; Razorpay sends `subscription.cancelled` at that point.
   *
   * A subscription still in its free trial (`authenticated`: no charge yet)
   * has no billing cycle, and Razorpay refuses a cycle-end cancel. It is then
   * cancelled at once, which charges nothing; CourseLit keeps access until the
   * trial ends.
   */
  async cancelSubscription(
    providerSubscriptionId: string,
    options: CancelSubscriptionOptions = {},
  ): Promise<CancelSubscriptionResult> {
    const path = `/subscriptions/${encodeURIComponent(providerSubscriptionId)}`;
    const cancel = (atCycleEnd: boolean) =>
      this.request(`${path}/cancel`, {
        method: "POST",
        body: JSON.stringify({ cancel_at_cycle_end: atCycleEnd ? 1 : 0 }),
      });
    if (!options.atPeriodEnd) {
      try {
        await cancel(false);
      } catch (caught) {
        // Razorpay refuses to cancel one that is already over.
        const current = await this.request(path, { method: "GET" }).catch(() => null);
        if (!["cancelled", "completed", "expired"].includes(String(current?.status))) throw caught;
      }
      return { endsAt: null };
    }
    let subscription: Record<string, unknown>;
    try {
      subscription = await cancel(true);
    } catch (caught) {
      const current = await this.request(path, { method: "GET" }).catch(() => null);
      const inTrial =
        current?.status === "authenticated" && hasTrialMetadata(objectValue(current.notes));
      if (!inTrial) throw caught;
      await cancel(false);
      return { endsAt: null };
    }
    return { endsAt: dateOrNull(isoDate(subscription.current_end)) };
  }

  async refundPayment(input: RefundPaymentInput): Promise<void> {
    await this.request(`/payments/${encodeURIComponent(input.providerPaymentId)}/refund`, {
      method: "POST",
      body: JSON.stringify({
        amount: input.amountMinor,
        receipt: input.idempotencyKey.slice(0, 40),
      }),
    });
  }

  async validateSubscription(providerSubscriptionId: string): Promise<boolean> {
    try {
      const subscription = await this.request(`/subscriptions/${encodeURIComponent(providerSubscriptionId)}`, {
        method: "GET",
      });
      return !RAZORPAY_ENDED_STATUSES.has(stringValue(subscription.status) ?? "");
    } catch {
      return true;
    }
  }

  async isSubscriptionLive(providerSubscriptionId: string): Promise<boolean> {
    try {
      const subscription = await this.request(
        `/subscriptions/${encodeURIComponent(providerSubscriptionId)}`,
        {
          method: "GET",
        },
      );
      return (
        subscription.status === "active" || subscription.status === "authenticated"
      );
    } catch (caught) {
      if (
        caught instanceof RazorpayRequestError &&
        !isTemporaryFailure(caught.status)
      ) {
        return false;
      }
      throw caught;
    }
  }

  async createCheckout(input: PaymentCheckoutInput): Promise<PaymentCheckoutResult> {
    const keyId = required(this.settings.keyId, "razorpay_key_id");
    // A Razorpay subscription charges one plan amount every time; checkout
    // refuses codes that discount only some payments before this point.
    if (input.discount) throw new Error("razorpay_partial_discount_unsupported");
    const notes = trialCheckoutMetadata(input, this.trials);
    if (input.paymentPlan.kind === "one_time") {
      const order = await this.request("/orders", {
        method: "POST",
        // One order for everything: the plan and, when ticked, the add-on.
        body: JSON.stringify({
          amount: input.paymentPlan.amountMinor + (input.addOn?.amountMinor ?? 0),
          currency: input.currency.toUpperCase(),
          notes,
        }),
      });
      const orderId = required(order.id, "razorpay_order_id");
      return {
        checkoutId: orderId,
        checkoutUrl: null,
        checkoutData: { provider: this.name, publicKey: keyId, orderId, customerEmail: input.customer.email, customerName: input.customer.name },
      };
    }
    const period = input.paymentPlan.billingInterval === "year" ? "yearly" : "monthly";
    const plan = await this.request("/plans", {
      method: "POST",
      body: JSON.stringify({ period, interval: 1, item: { name: input.product.title, amount: input.paymentPlan.amountMinor, currency: input.currency.toUpperCase(), description: input.product.title }, notes }),
    });
    const subscription = await this.request("/subscriptions", {
      method: "POST",
      body: JSON.stringify({
        plan_id: required(plan.id, "razorpay_plan_id"),
        total_count:
          input.paymentPlan.installmentCount ??
          (input.paymentPlan.billingInterval === "year" ? 10 : 120),
        customer_notify: 1,
        // A trial is a subscription whose first charge is in the future. No
        // upfront amount or addons: Razorpay would charge them now.
        ...(input.trial
          ? { start_at: Math.floor(Date.now() / 1000) + input.trial.days * 86_400 }
          : {}),
        notes,
      }),
    });
    const subscriptionId = required(subscription.id, "razorpay_subscription_id");
    return {
      checkoutId: subscriptionId,
      checkoutUrl: null,
      checkoutData: {
        provider: this.name,
        publicKey: keyId,
        subscriptionId,
        customerEmail: input.customer.email,
        customerName: input.customer.name,
        ...(input.trial ? { notes } : {}),
      },
    };
  }

  resumeCheckout(
    input: Parameters<NonNullable<PaymentProvider["resumeCheckout"]>>[0],
  ): PaymentCheckoutResult["checkoutData"] {
    return {
      provider: this.name,
      publicKey: required(this.settings.keyId, "razorpay_key_id"),
      ...(input.recurring
        ? { subscriptionId: input.checkoutId }
        : { orderId: input.checkoutId }),
      customerEmail: input.customer.email,
      customerName: input.customer.name,
      ...(input.notes ? { notes: input.notes } : {}),
    };
  }

  verifyWebhook(rawBody: string, headers: Record<string, string | undefined>, _now: Date): void {
    verifyDigest(required(headers["x-razorpay-signature"], "razorpay_signature"), hmacHex(required(this.settings.webhookSecret, "razorpay_webhook_secret"), rawBody), "razorpay_signature_invalid");
  }

  parseWebhook(rawBody: string, headers: Record<string, string | undefined>): NormalizedPaymentEvent {
    const event = objectValue(JSON.parse(rawBody));
    const payload = objectValue(event.payload);
    const payment = objectValue(objectValue(payload.payment).entity);
    const order = objectValue(objectValue(payload.order).entity);
    const subscription = objectValue(objectValue(payload.subscription).entity);
    const source = Object.keys(order).length > 0 ? order : subscription;
    const notes = objectValue(source.notes);
    const name = required(event.event, "razorpay_event");
    const refund = objectValue(objectValue(payload.refund).entity);
    const dispute = objectValue(objectValue(payload.dispute).entity);
    const hasSubscription = Object.keys(subscription).length > 0;
    // The authorisation payment carries the notes Checkout.js attached to it.
    const trial = hasTrialMetadata(notes, objectValue(payment.notes));
    const remainingCount = integerValue(subscription.remaining_count);
    const data: Record<string, unknown> = {
      ...source,
      metadata: metadata(notes),
      // Every Razorpay charge, including the first one of a subscription,
      // has one payment id; `order.paid` and `subscription.charged` for the
      // same charge therefore collapse onto one recorded payment.
      payment_id:
        stringValue(payment.id) ??
        stringValue(refund.payment_id) ??
        stringValue(dispute.payment_id) ??
        stringValue(source.id),
      subscription_id: stringValue(subscription.id) ?? (hasSubscription ? stringValue(source.id) : null),
      checkout_id: stringValue(notes.courselit_checkout_id),
      invoice_id: stringValue(payment.invoice_id),
      amount: integerValue(payment.amount) ?? integerValue(source.amount),
      // Everything refunded so far on the payment, across partial refunds.
      refunded_amount: integerValue(payment.amount_refunded) ?? integerValue(refund.amount),
      currency: stringValue(payment.currency) ?? stringValue(source.currency),
      current_period_end: hasSubscription ? isoDate(subscription.current_end) : null,
      // `end_at` is the planned end after `total_count` charges, not a
      // cancellation, so it is deliberately not reported as `cancel_at`.
      cancel_at: null,
      // Razorpay ends a subscription itself after `total_count` charges.
      subscription_completed:
        subscription.status === "completed" || remainingCount === 0,
      // Only a trial subscription's `start_at` is its trial end; it is set
      // to the first charge, after the learner authorised a payment method.
      trial_ends_at: hasSubscription && trial ? isoDate(subscription.start_at) : null,
      payment_method_on_file: hasSubscription && trial ? true : null,
    };
    // Dedupe only on signed body fields: headers are outside the signature.
    const createdAt = integerValue(event.created_at);
    const entityIds = [refund.id, dispute.id, payment.id, source.id]
      .map(stringValue)
      .filter((id): id is string => Boolean(id));
    const bodyEventId = stringValue(event.id);
    const eventId = bodyEventId
      ? `razorpay:${bodyEventId}`
      : createdAt !== null && entityIds.length > 0
        ? `razorpay:${name}:${entityIds.join(":")}:${stringValue(payment.status) ?? ""}:${stringValue(payment.refund_status) ?? ""}:${createdAt}`
        : signedBodyKey("razorpay", rawBody);
    return {
      eventId,
      eventType: razorpayEventType(name, payment, refund, { trial }),
      data,
    };
  }
}

/**
 * Map a Razorpay event to a normalised payment event. `subscription.charged`
 * fires once per charge including the first; `order.paid` fires for one-time
 * orders. `payment.captured` / `payment.authorized` are ignored so a charge is
 * never counted from two events with different ids.
 *
 * A trial checkout (notes carry `TRIAL_METADATA_KEY`) starts with
 * `subscription.authenticated`, after the learner authorises ₹5 that Razorpay
 * refunds at once. That authorisation has no invoice; its payment, failure
 * and refund events are not charges. The first real charge is
 * `subscription.charged`, as for any subscription.
 */
function razorpayEventType(
  name: string,
  payment: Record<string, unknown>,
  refund: Record<string, unknown>,
  context: { trial: boolean } = { trial: false },
): string {
  const authorisationOnly =
    context.trial && Object.keys(payment).length > 0 && !stringValue(payment.invoice_id);
  if (authorisationOnly && name !== "subscription.authenticated") return "payment.ignored";
  switch (name) {
    case "subscription.authenticated":
      return context.trial ? "subscription.trial_started" : "payment.ignored";
    case "order.paid":
    case "subscription.charged":
      return "payment.succeeded";
    case "payment.failed":
      return "payment.failed";
    case "refund.processed": {
      // Judge by the total refunded so far: a second partial refund can
      // complete the first.
      if (payment.refund_status === "full") return "payment.refunded";
      const paymentAmount = integerValue(payment.amount);
      const refunded =
        integerValue(payment.amount_refunded) ?? integerValue(refund.amount);
      const full =
        paymentAmount !== null && refunded !== null && refunded >= paymentAmount;
      return full ? "payment.refunded" : "payment.partially_refunded";
    }
    case "payment.dispute.created":
      return "payment.disputed";
    case "subscription.cancelled":
    case "subscription.halted":
      return "subscription.cancelled";
    case "subscription.completed":
      return "subscription.expired";
    default:
      return "payment.ignored";
  }
}

export function parseStoredPaymentSettings(value: string | null | undefined): StoredPaymentSettings {
  if (!value) return {};
  try {
    const parsed = objectValue(JSON.parse(decryptIntegrationSecret(value)));
    return {
      ...(isPaymentProviderName(parsed.provider) ? { provider: parsed.provider } : {}),
      ...(parsed.stripe ? { stripe: objectValue(parsed.stripe) } : {}),
      ...(parsed.razorpay ? { razorpay: objectValue(parsed.razorpay) } : {}),
    } as StoredPaymentSettings;
  } catch {
    return {};
  }
}

export function paymentProviderFromSettings(settings: StoredPaymentSettings): PaymentProvider | null {
  if (settings.provider === "stripe") return new StripePayment(settings.stripe ?? {});
  if (settings.provider === "razorpay") return new RazorpayPayment(settings.razorpay ?? {});
  return null;
}

export async function getConfiguredPaymentProvider(
  db: AppDb,
  schoolId: string,
  expectedName?: PaymentProviderName,
  override?: PaymentProvider,
): Promise<PaymentProvider | null> {
  if (override && (!expectedName || override.name === expectedName)) return override;
  const rows = await db
    .select({ paymentSettingsEncrypted: schema.schools.paymentSettingsEncrypted })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  const settings = parseStoredPaymentSettings(rows[0]?.paymentSettingsEncrypted);
  // A purchase stays with the provider that took it: after a school switches
  // provider, renewals, refunds and cancellations of earlier purchases still
  // go through the old one while its credentials are kept.
  if (expectedName) return paymentProviderNamed(settings, expectedName);
  return paymentProviderFromSettings(settings);
}

/**
 * The provider that took a purchase, by the name recorded on it (see
 * getConfiguredPaymentProvider); null when its credentials are gone.
 */
export async function getPurchasePaymentProvider(
  db: AppDb,
  schoolId: string,
  name: string | null,
  override?: PaymentProvider,
): Promise<PaymentProvider | null> {
  if (!isPaymentProviderName(name)) return null;
  return getConfiguredPaymentProvider(db, schoolId, name, override);
}

/** The in-page checkout of an attempt still waiting for its payment, if it has one. */
export async function resumedCheckoutData(
  db: AppDb,
  attempt: Pick<
    typeof schema.storefrontCheckoutAttempts.$inferSelect,
    | "schoolId"
    | "publicId"
    | "provider"
    | "status"
    | "providerCheckoutId"
    | "providerCheckoutUrl"
    | "trialDays"
  >,
  planKind: PaymentCheckoutInput["paymentPlan"]["kind"],
  customer: { email: string; name: string },
  override?: PaymentProvider,
): Promise<PaymentCheckoutResult["checkoutData"]> {
  if (
    attempt.status !== "pending" ||
    !attempt.providerCheckoutId ||
    attempt.providerCheckoutUrl ||
    !isPaymentProviderName(attempt.provider)
  ) {
    return null;
  }
  const provider = await getConfiguredPaymentProvider(
    db,
    attempt.schoolId,
    attempt.provider,
    override,
  );
  return (
    provider?.resumeCheckout?.({
      checkoutId: attempt.providerCheckoutId,
      recurring: planKind === "subscription" || planKind === "installment",
      customer,
      ...(attempt.trialDays !== null
        ? {
            notes: {
              courselit_checkout_id: attempt.publicId,
              [TRIAL_METADATA_KEY]: String(attempt.trialDays),
            },
          }
        : {}),
    }) ?? null
  );
}

function paymentProviderNamed(
  settings: StoredPaymentSettings,
  name: PaymentProviderName,
): PaymentProvider | null {
  const credentials = settings[name];
  if (!credentials || !Object.values(credentials).some((value) => Boolean(value))) {
    return null;
  }
  return paymentProviderFromSettings({ ...settings, provider: name });
}

export async function getPaymentProvider(
  db: AppDb,
  schoolId: string,
  override?: PaymentProvider,
): Promise<PaymentProvider | null> {
  if (override) return override;
  const rows = await db.select({ paymentSettingsEncrypted: schema.schools.paymentSettingsEncrypted }).from(schema.schools).where(eq(schema.schools.id, schoolId)).limit(1);
  const configured = paymentProviderFromSettings(parseStoredPaymentSettings(rows[0]?.paymentSettingsEncrypted));
  if (configured) return configured;
  return null;
}

function webhookStatus(
  provider: PaymentProviderName,
  group:
    | { webhookSecret?: string; webhookUrl?: string; webhookError?: string }
    | undefined,
) {
  const url = paymentWebhookUrl(provider);
  return {
    url,
    // A webhook registered for another URL (the school moved domains) no
    // longer receives events.
    connected: Boolean(group?.webhookSecret) && group?.webhookUrl === url,
    error: group?.webhookError ?? null,
  };
}

export function providerSettingsDto(settings: StoredPaymentSettings) {
  return {
    provider: settings.provider ?? null,
    stripe: {
      publishableKey: settings.stripe?.publishableKey ?? "",
      secretConfigured: Boolean(settings.stripe?.secretKey),
      webhook: webhookStatus("stripe", settings.stripe),
    },
    razorpay: {
      keyId: settings.razorpay?.keyId ?? "",
      secretConfigured: Boolean(settings.razorpay?.keySecret),
      webhook: webhookStatus("razorpay", settings.razorpay),
    },
  };
}
