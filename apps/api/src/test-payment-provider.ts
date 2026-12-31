import { createHash } from "node:crypto";
import { PAYMENT_TRIAL_CAPABILITIES, type TrialCapability } from "@courselit/api-contract";
import type {
  CancelSubscriptionOptions,
  CancelSubscriptionResult,
  NormalizedPaymentEvent,
  PaymentCheckoutInput,
  PaymentCheckoutResult,
  PaymentProvider,
  RefundPaymentInput,
} from "./payments.js";

/** A deterministic Stripe-shaped test double for checkout lifecycle tests. */
export class MemoryPaymentProvider implements PaymentProvider {
  readonly name = "stripe" as const;
  /** Also takes trials without a card, which no real provider offers for now (#1372). */
  trials: TrialCapability = {
    ...PAYMENT_TRIAL_CAPABILITIES.stripe,
    paymentMethod: "optional",
  };
  readonly checkouts: PaymentCheckoutInput[] = [];
  readonly cancelledSubscriptions: string[] = [];

  async createCheckout(input: PaymentCheckoutInput): Promise<PaymentCheckoutResult> {
    this.checkouts.push(input);
    const checkoutId = `stripe_checkout_${this.checkouts.length}`;
    return {
      checkoutId,
      checkoutUrl: `https://checkout.test/${checkoutId}`,
      checkoutData: null,
    };
  }

  readonly cancellations: Array<{ id: string; atPeriodEnd: boolean }> = [];

  /** What the provider reports as the end of a period-end cancellation. */
  periodEnd: Date | null = null;

  /** Set to make every cancellation fail, as a gateway outage would. */
  failCancellations = false;

  async cancelSubscription(
    providerSubscriptionId: string,
    options: CancelSubscriptionOptions = {},
  ): Promise<CancelSubscriptionResult> {
    if (this.failCancellations) throw new Error("gateway_unavailable");
    this.cancelledSubscriptions.push(providerSubscriptionId);
    this.cancellations.push({
      id: providerSubscriptionId,
      atPeriodEnd: options.atPeriodEnd === true,
    });
    return { endsAt: options.atPeriodEnd === true ? this.periodEnd : null };
  }

  readonly refunds: RefundPaymentInput[] = [];

  async refundPayment(input: RefundPaymentInput): Promise<void> {
    this.refunds.push(input);
  }

  async validateSubscription(): Promise<boolean> {
    return true;
  }

  verifyWebhook(): void {}

  parseWebhook(rawBody: string, headers: Record<string, string | undefined>): NormalizedPaymentEvent {
    const event = JSON.parse(rawBody) as { id?: unknown; type?: unknown; data?: unknown };
    const data = event.data && typeof event.data === "object" && !Array.isArray(event.data)
      ? event.data as Record<string, unknown>
      : {};
    return {
      eventId:
        typeof headers["stripe-event-id"] === "string"
          ? headers["stripe-event-id"]
          : typeof event.id === "string"
            ? event.id
            : createHash("sha256").update(rawBody).digest("hex"),
      eventType: typeof event.type === "string" ? event.type : "payment.ignored",
      data,
    };
  }
}
