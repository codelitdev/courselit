import { and, eq, or } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { PaymentProvider } from "./payments.js";
import type { AppDb } from "./types.js";

/**
 * What a payment on a recurring plan means for access, given the subscription
 * recorded for its checkout:
 *
 * - `current`: the subscription runs (or isn't recorded yet, or the payment
 *   completes an installment plan): the payment gives access as usual;
 * - `resumed`: it was recorded as ended, but the provider still runs it (the
 *   learner fixed their card after Razorpay halted it): it is active again;
 * - `ended`: it is over and nothing would ever end the access, so the payment
 *   is recorded without giving any.
 */
export type SubscriptionPaymentEffect = "current" | "resumed" | "ended";

export async function subscriptionPaymentEffect(
  db: AppDb,
  input: {
    checkout: "storefront" | "community";
    attemptId: string;
    plan: Pick<typeof schema.storefrontPlans.$inferSelect, "kind" | "installmentCount">;
    providerPaymentId: string;
    providerSubscriptionId: string | null;
    providerInvoiceId: string | null;
  },
  paymentProvider?: PaymentProvider,
): Promise<SubscriptionPaymentEffect> {
  const { plan } = input;
  if (plan.kind !== "subscription" && plan.kind !== "installment") return "current";
  // The product and community tables have the columns read here in common.
  const [subscriptions, invoices, payments] = (
    input.checkout === "storefront"
      ? [
          schema.storefrontSubscriptions,
          schema.storefrontInvoices,
          schema.storefrontPayments,
        ]
      : [
          schema.communitySubscriptions,
          schema.communityInvoices,
          schema.communityPayments,
        ]
  ) as [
    typeof schema.storefrontSubscriptions,
    typeof schema.storefrontInvoices,
    typeof schema.storefrontPayments,
  ];
  const recorded = await db
    .select({
      providerSubscriptionId: subscriptions.providerSubscriptionId,
      status: subscriptions.status,
    })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.checkoutId, input.attemptId),
        input.providerSubscriptionId
          ? eq(subscriptions.providerSubscriptionId, input.providerSubscriptionId)
          : undefined,
      ),
    );
  if (
    recorded.length === 0 ||
    recorded.some((row) => row.status !== "cancelled" && row.status !== "expired")
  ) {
    return "current";
  }
  if (plan.kind === "installment" && plan.installmentCount) {
    const paid = await db
      .select({ id: invoices.id })
      .from(invoices)
      .where(
        and(eq(invoices.checkoutId, input.attemptId), eq(invoices.status, "paid")),
      );
    const [counted] = await db
      .select({ id: invoices.id })
      .from(invoices)
      .leftJoin(payments, eq(payments.id, invoices.paymentId))
      .where(
        and(
          eq(invoices.checkoutId, input.attemptId),
          eq(invoices.status, "paid"),
          or(
            eq(payments.providerPaymentId, input.providerPaymentId),
            input.providerInvoiceId
              ? eq(invoices.providerInvoiceId, input.providerInvoiceId)
              : undefined,
          ),
        ),
      )
      .limit(1);
    if (paid.length + (counted ? 0 : 1) >= plan.installmentCount) return "current";
  }
  const live = await paymentProvider?.isSubscriptionLive?.(
    recorded[0]!.providerSubscriptionId,
  );
  return live ? "resumed" : "ended";
}
