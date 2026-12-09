# Payment adapter fixtures

Webhook payloads the shared adapter contract suite
(`../payment-adapter-contract.test.ts`) runs every adapter against. Each key is
one event, exactly as the provider posts it.

They follow the providers' documented payload shapes:

- Stripe: [events](https://docs.stripe.com/api/events/object),
  [subscriptions](https://docs.stripe.com/api/subscriptions/object),
  [invoices](https://docs.stripe.com/api/invoices/object),
  [Checkout sessions](https://docs.stripe.com/api/checkout/sessions/object).
- Razorpay: [subscription webhooks](https://razorpay.com/docs/webhooks/subscriptions/)
  and [payment webhooks](https://razorpay.com/docs/webhooks/payments/).

Replace them with payloads recorded in each provider's test mode when they're
available (docs/trial-period-during-checkouts.md, Phase 1 step 7). Scrub
account names, emails and hosted URLs before committing a recording.
