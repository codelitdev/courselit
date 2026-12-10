/**
 * The events each payment provider must send for purchases, renewals, refunds
 * and cancellations to reach CourseLit. Mirrors what the API handles.
 */
export const PAYMENT_WEBHOOK_EVENTS = {
  stripe: [
    "checkout.session.completed",
    "checkout.session.async_payment_succeeded",
    "checkout.session.async_payment_failed",
    "invoice.paid",
    "invoice.payment_failed",
    "charge.refunded",
    "charge.dispute.created",
    "customer.subscription.created",
    "customer.subscription.updated",
    "customer.subscription.deleted",
    "customer.subscription.paused",
    "customer.subscription.resumed",
  ],
  razorpay: [
    "order.paid",
    "payment.failed",
    "refund.processed",
    "payment.dispute.created",
    "subscription.charged",
    // Starts a free trial: the learner authorised a payment method for a
    // subscription whose first charge is in the future.
    "subscription.authenticated",
    "subscription.cancelled",
    "subscription.halted",
    "subscription.completed",
  ],
} as const satisfies Record<"stripe" | "razorpay", readonly string[]>;
