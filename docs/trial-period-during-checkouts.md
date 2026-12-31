# Free Trials on Subscription Plans: PRD and Implementation Plan

## Document Control

- Status: Proposed
- Last updated: December 9, 2026 (provider behaviour checked against the Stripe and Razorpay docs)
- Issue: [#637](https://github.com/codelitdev/courselit/issues/637)
- Related: [#839](https://github.com/codelitdev/courselit/issues/839) (discount codes), [#841](https://github.com/codelitdev/courselit/issues/841) (order bumps, see `docs/order-bump-at-checkout.md`), [#984](https://github.com/codelitdev/courselit/issues/984) (paid community plans), [#989](https://github.com/codelitdev/courselit/issues/989) (analytics)
- Workspaces: `apps/api`, `packages/api-contract`, `packages/learner-i18n`, `apps/admin`, `apps/storefront`, `frontlit/docs`

## Summary

A creator can add a free trial to a subscription plan, for a product or a community: "7-day free trial, then $29/month". The learner starts the trial at checkout, gets full access straight away and pays nothing that day. The gateway charges the first payment when the trial ends, unless the learner cancels first.

A free trial is how most paid communities and subscription courses get sign-ups (Skool, Circle, Kajabi and Teachable all offer one). In our 40-persona run, two course sellers (a EUR 12/month Spanish course and a USD 29/month exam-prep course) couldn't launch without it. Stripe and Razorpay both support trials with plain API keys, so self-hosters don't need Stripe Connect.

The work has two halves:

1. **The product**: plan settings, the trial at checkout, one trial per learner, access during and after the trial, emails and admin visibility.
2. **The payment adapter contract.** Learner payments already go through one contract, `PaymentProvider` in `apps/api/src/payments.ts`, which `StripePayment` and `RazorpayPayment` implement. Trials **extend that contract**. They don't add a new layer, and commerce code has no provider-specific trial logic. The contract must be clear enough that a future gateway can first be **evaluated** against it (does it fit CourseLit's trial model?) and then **built** by implementing it, with no changes to commerce code.

## Goals

1. Let creators offer a free trial on subscription plans for products and communities.
2. Grant access at once, charge nothing at checkout, and charge the plan price when the trial ends.
3. One trial per learner per product or community, enforced on the server.
4. A trial contract on `PaymentProvider` that Stripe and Razorpay implement, that a new gateway can be checked against before it's built, and that a shared test suite verifies.
5. Trial settings configurable in the admin, over REST and over MCP.

## Non-goals

- Trials on one-time, installment (EMI) or free plans.
- Paid trials ("$1 for 7 days").
- Extending or granting a trial for one learner.
- Order bumps together with a trial. Add-ons only exist on one-time plans today (see `docs/order-bump-at-checkout.md`).
- Trials on communities that require join approval (see [Decision 4](#4-no-trials-on-communities-that-require-approval)).
- Combining a discount code with a trial (see [Decision 8](#8-no-discount-codes-with-a-trial-in-v1)).
- Trial analytics beyond simple counts (later, with #989).

## Terminology

| Term | Meaning |
| --- | --- |
| Trial | The free period at the start of a subscription, `trialDays` long. |
| Trialing | A subscription whose `trialEndsAt` is in the future and that hasn't converted. |
| Unconverted trial | A subscription with `trialEndsAt` set and `trialConvertedAt` null, whether or not the trial end has passed. The first charge always comes after `trialEndsAt` (Stripe about an hour later, retries days later), so conversion is detected on unconverted trials, not on trialing ones. |
| Conversion | The first successful charge after the trial. |
| Trial usage | The record that a learner has used their trial for a product or community. |
| Capability | What a gateway's adapter declares it can do for trials. |

## Product Requirements

### Creator: plan settings

Two new fields on subscription plans, in both plan APIs (`/v1/products/{id}/plans`, `/v1/communities/{id}/plans`, `PATCH /v1/plans/{id}`, `PATCH /v1/community-plans/{id}`):

| Field | Type | Default | Rules |
| --- | --- | --- | --- |
| `trialDays` | integer, nullable | `null` (no trial) | 1–90, and at most the provider's `maxDays`. Only when `kind` is `subscription`; otherwise 400 `validation_failed`. |
| `trialRequiresPaymentMethod` | boolean | `true` | `false` only when the provider's capability is `paymentMethod: "optional"`; otherwise 400 `validation_failed`. |

- In the plan editor, under the price: a "Free trial" toggle, then "Length (days)" and "Require a card to start the trial". The card option is hidden when the provider always needs a card (both do for now: #1372, #1406), and the whole toggle is hidden when the provider doesn't support trials.
- The plan card reads "7-day free trial, then $29/month".
- Changing `trialDays` affects new sign-ups only, never learners already in a trial.
- A trial on a plan of a community that requires approval is refused (409 `conflict`, reason `trial_needs_open_community`), and the admin explains why. If the community starts requiring approval after the plan has a trial, checkout drops the trial (as for a provider that can't honour it) and the admin shows a warning on the plan.
- Turning on a school's first trial re-syncs its webhook endpoint so it receives the events trials need (see [Webhook events](#7-webhook-events)). If that fails, the save fails with the provider's reason, as saving payment settings does today.

### Learner: checkout

- The plan picker and checkout show "Free for 7 days, then $29/month", the first charge date ("First charge on 16 Dec 2026") and "Cancel any time before then and you won't be charged".
- The button reads **"Start free trial"** instead of "Complete purchase".
- "Due today: 0" is a display value only. The checkout attempt's `amountMinor` stays the **post-trial price**, since that's what the conversion charge is checked against.
- On Razorpay the learner authorises a ₹5 payment that Razorpay refunds straight away. Checkout says so ("A refundable ₹5 check confirms your payment method"). Razorpay only offers UPI when the plan's price is under its UPI limit (₹15,000), as for any subscription.
- The learner pays the price shown when they started the trial, even if the creator changes the plan's price during the trial. This matches renewals today: the price is fixed per checkout (Stripe inline `price_data`, a Razorpay plan per checkout), and later price edits apply only to new sign-ups.
- If the learner has already used their trial, checkout says "Your free trial has already been used" and charges the normal price straight away.
- If the plan has a trial the school's current provider can't honour (for example after switching provider), the storefront doesn't advertise the trial and sells the plan without it. The admin shows a warning on the plan.

### One trial per learner

- A learner gets one trial per **product** or per **community**, whatever the plan. A previous trial, or a previous paid direct membership of the same product or community, uses it up. Access that came only as included access (a product included in a community plan) doesn't count.
- A learner is **not eligible** when either of these exists for the school, the learner's `school_account_id` and the product or community:
  - a `learner_trial_usages` row whose status isn't `released`;
  - a checkout attempt (`storefront_checkout_attempts.product_id` or `community_checkout_attempts.community_id`) with status `paid`, `refunded`, `disputed` or `trial_started`, on a plan whose `kind` isn't `free`.

  Checkout attempts are the durable record: they're never deleted, while the membership row is reused and overwritten. Included access never has a checkout attempt of its own, so it doesn't count.
- Checkout always needs a signed-in learner (`startLearnerCheckout`), so trials are matched by learner, not by email.
- The public plan endpoint is anonymous, so it always advertises the trial. Whether the trial is still available is shown on the checkout session, and in the signed-in plan picker where the learner is known.
- Erasing an account deletes its trial usages, so a person who erases their account and signs up again gets a new trial. That's accepted.

### Coupons

- In v1 a discount code can't be combined with a trial. When the learner's trial is available (`trialAvailable`), applying a code is refused with "This code can't be used with a free trial", and the learner can start the trial without it. A learner whose trial is used up pays the normal price, so they can use a code as usual. See [Decision 8](#8-no-discount-codes-with-a-trial-in-v1).
- The `trialDiscounts` capability stays in the contract, so a provider can turn this on later without changing commerce code.

### Access during and after the trial

| Step | What the learner sees |
| --- | --- |
| Trial starts | Full access straight away, the same as a paid subscription. |
| Trial converts | Nothing changes; a normal receipt. |
| Learner cancels during the trial | Access continues until the trial ends, then stops. No charge. This applies to products (cancel subscription) and communities (leave community). |
| Admin removes a trialing member | Access stops at once; the subscription is cancelled at once and never charged. |
| First charge fails | The same as a failed renewal: access stops while the provider retries, and comes back if a retry succeeds. |
| Trial ends unpaid (no card, or cancelled) | Access stops; "your trial has ended" email with a link to subscribe. |
| Learner reopens checkout during the trial | Access is kept; no second trial. This includes a trial the learner has cancelled but whose end hasn't passed (on Razorpay the provider subscription is already cancelled by then). |

### Emails

| When | To | Content |
| --- | --- | --- |
| Trial starts | Learner | "Your free trial of {name} has started": what's included, the end date, the price after, how to cancel. Replaces "You're in" for trial sign-ups. Trials of 3 days or fewer also carry the first charge date and amount here, since they get no reminder. |
| 3 days before the end | Learner | "Your trial ends on {date}": the amount and date of the first charge and a link to cancel, or to add a card for no-card trials. Always on. Card-network and consumer-protection rules on trial reminders vary by region, so check the timing before release. |
| Trial converts | Learner | The normal payment receipt. |
| Trial ends unpaid | Learner | "Your trial has ended", with a link to subscribe. |
| Trial starts / converts | Owner | The existing new-member and sale notifications, marked "trial" and "converted from trial". |

Learner email copy is in the six learner catalogues in `packages/learner-i18n`, and emails come from the school, never the admin.

### Admin visibility

- Customers and community Members tables: a "Trial" badge with the end date, and a filter for trialing members.
- Sales overview: trials started, trials converted and the conversion rate, as new fields on the existing `getSchoolOverview` response (and per product on `getProductAnalytics`). A trial never counts as revenue until it converts.

### REST and MCP

- Plan schemas get `trialDays` and `trialRequiresPaymentMethod`.
- Membership, customer and subscription responses get `trialEndsAt`, `trialConvertedAt` and a derived `trialing` flag.
- Public plan and checkout-session responses get `trialDays` and `firstChargeAt`, and the checkout session gets `trialAvailable`.
- The admin can read the trial capability (for example on the payment settings response) so it can hide options.
- The reminder email's cancel link goes to the learner's subscription management: `/dashboard/products#product-<id>` for products and `/dashboard` for communities.
- Regenerate `apps/api/openapi.json`. New fields get MCP tool descriptions (REST and MCP parity).
- `updatePlan` joins `MCP_HIGH_IMPACT_OPERATIONS` (`updateCommunityPlan` is already there): trial settings change what learners are charged and when, which AGENTS.md counts as high-impact.

## Payment Adapter Contract

This section is the contract a gateway must meet to support trials. Today `PaymentProvider` has `createCheckout`, `cancelSubscription`, `validateSubscription`, `refundPayment`, `verifyWebhook`, `parseWebhook` and `completeWebhookEvent`, and adapters map provider webhooks to normalised `payment.*` and `subscription.*` events. The trial work adds the following.

### 1. Capability

```ts
type TrialCapability =
  | { supported: false; reason: string }
  | {
      supported: true;
      /** "always": the gateway can't start a trial without a payment method. */
      paymentMethod: "always" | "optional";
      /** The gateway's own limit, capped at 90. */
      maxDays: number;
      /** The gateway can start a coupon's discount at the first paid invoice after the trial. */
      trialDiscounts: boolean;
    };
```

- The data lives in `@courselit/api-contract`, keyed by provider name, next to `payment-readiness.ts`. `PaymentProvider` lives in `apps/api` and the admin can't import it.
- Each adapter exposes it as `trials`, taken from that shared table. The API validates plans against it, and the admin reads it to hide options.
- In v1 both Stripe and Razorpay declare `trialDiscounts: false`.

### 2. Checkout input

- `PaymentCheckoutInput` gets an optional `trial: { days: number; requirePaymentMethod: boolean }`. It's set only for subscription plans, only when the capability allows it, and never together with `addOn`.
- `trial` and `discount` are never set together while `trialDiscounts` is false. When a provider turns it on, `discount.payments` counts **paid** invoices after the trial, and the adapter must apply it that way.
- CourseLit computes `trialEndsAt`, and the adapter confirms it in `subscription.trial_started`. `PaymentCheckoutResult` doesn't change.

### 3. Normalised events

The contract adds **one** event:

| Event | Meaning | Required fields |
| --- | --- | --- |
| `subscription.trial_started` | The provider created a subscription in a free trial. | Provider subscription id, `trialEndsAt`, whether a payment method is on file, and the checkout metadata CourseLit sent. |

Adapters are stateless, because `parseWebhook` has no database access. They can't tell the first charge after a trial from a renewal, so they don't report "converted" or "ended unpaid". Commerce works those out from its own trial state (see [Lifecycle](#lifecycle)).

Every adapter must follow these rules:

- **A trial checkout's own completion is not a payment.** Map it to `payment.ignored`. Adapters recognise a trial checkout from the metadata CourseLit sends (`courselit_trial_days`), not from the payment status. Stripe reports a trial checkout as `payment_status: paid` with `amount_total: 0`, because it counts the $0 trial invoice as paid. Today that maps to `payment.succeeded`, then fails the amount check with `payment_amount_mismatch` and retries forever.
- **Authorisation-only payments are ignored**, failures included. An example is Razorpay's refundable ₹5 authorisation. They map to `payment.ignored`, so they never reach the `payment.failed` path.
- **Charges that are part of the subscription carry its id.** Commerce matches a charge to a trialing subscription by provider subscription id, never by amount.
- **Trial mapping applies only to trial checkouts.** An event is mapped to `subscription.trial_started` only when it carries CourseLit's trial metadata, so subscriptions without a trial behave exactly as today.
- **Every real charge uses the existing events**, including the first charge after a trial: `payment.succeeded` and `payment.failed`, and `subscription.active`, `cancel_scheduled`, `cancelled`, `expired`, `past_due` and `failed`.
- **`validateSubscription` returns true while the subscription is in its trial.** Today both adapters accept only `status === "active"`. A trialing learner who reopened checkout would then lose access and could start a second trial.

### 4. Cancelling during a trial

`cancelSubscription` already takes `atPeriodEnd`. During a trial, the adapter must guarantee **no charge** in both forms:

- `atPeriodEnd: true` may cancel at the trial end or immediately, whichever the gateway supports before the first charge.
- The immediate cancel must not create an invoice.

CourseLit, not the gateway, keeps access until `trialEndsAt` (see the trial-end job). An adapter that can't guarantee "no charge" doesn't support trials.

### 5. What stays in CourseLit

The adapter doesn't own any of these:

- the trial end date and access until then;
- the reminder email;
- one trial per learner, and the trial state;
- emails and admin badges.

In particular, the reminder email doesn't use gateway events: Stripe has `trial_will_end`, Razorpay doesn't. Every gateway then behaves the same.

### 6. Evaluating a new gateway

A gateway supports CourseLit trials only if it can do all of the following. If it can't, its capability is `supported: false` with the reason.

1. Start a subscription whose first charge is N days in the future.
2. Collect or authorise a payment method at checkout, and say whether it can skip that.
3. Report these through webhooks, or through an API that `completeWebhookEvent` can query, each with the subscription id and CourseLit's metadata:
   - a subscription created in a trial;
   - every charge, and every charge failure;
   - cancellation.
4. Cancel during the trial with no charge.
5. Report the subscription's state, so that `validateSubscription` can tell "in trial" from "lapsed".

Optional: starting a coupon at the first paid invoice (`trialDiscounts`).

The `PaymentProvider` type's doc comment links to this checklist.

### 7. Webhook events

`PAYMENT_WEBHOOK_EVENTS` in `packages/api-contract/src/payment-webhooks.ts` lists what each provider must send. Webhooks are registered only when payment settings are saved.

- New events that a provider needs for trials are added to that list, for example Razorpay's `subscription.authenticated`.
- Existing schools get the new events through the re-sync when they turn on their first trial.

### 8. Shared adapter tests

One contract test suite runs against every adapter, using recorded webhook fixtures. It covers:

- the shape of the capability;
- the checkout input mapping with a trial, and that no discount is sent with a trial while `trialDiscounts` is false;
- `subscription.trial_started`;
- that a $0 completion isn't recorded as a payment;
- that authorisation payments are ignored;
- that the first charge after a trial arrives as `payment.succeeded`;
- `validateSubscription` during a trial;
- cancelling during a trial.

A new gateway is done when it passes this suite.

### Stripe

Capability: `supported: true`, `paymentMethod: "optional"`, `maxDays: 90`, `trialDiscounts: false` in v1.

- **Checkout:** a Checkout Session in `mode: subscription`, with `subscription_data.trial_period_days = trialDays` and the metadata `courselit_trial_days`. With `trialRequiresPaymentMethod: false`, also set `payment_method_collection: "if_required"` and `subscription_data.trial_settings.end_behavior.missing_payment_method = "cancel"`. ([free trials](https://docs.stripe.com/billing/subscriptions/trials/free-trials))
- **Trial start:** `customer.subscription.created` with `status: trialing` → `subscription.trial_started`. That event carries `trial_end`, `default_payment_method` and the metadata.
- **Trial checkout completion:** `checkout.session.completed` for a trial session arrives with `payment_status: paid` and a $0 total ([session object](https://docs.stripe.com/api/checkout/sessions/object)). It maps to `payment.ignored`, recognised by the metadata and its $0 total. A trial session that was charged after all (the trial wasn't applied) stays a `payment.succeeded`, which commerce handles as a normal first payment.
- **The $0 trial invoice:** Stripe creates it when the subscription starts. Its `invoice.paid` must stay `payment.ignored`. Today that relies on `billing_reason: subscription_create`; the adapter also ignores any `invoice.paid` with a total of 0.
- **First charge:** at the trial end Stripe creates an invoice and charges it about an hour later. That `invoice.paid` (`billing_reason: subscription_cycle`) is a `payment.succeeded`, as for renewals.
- **No card at trial end:** Stripe cancels the subscription and sends `customer.subscription.deleted` → `subscription.cancelled`.
- **`validateSubscription`** accepts `trialing`.
- **Not used:** `customer.subscription.trial_will_end`, since CourseLit sends its own reminder.

Stripe's docs label `trial_period_days` "legacy" and point to Trial Offers, which Checkout supports only in private preview ([trials](https://docs.stripe.com/billing/subscriptions/trials)). See [Decision 7](#7-stripe-uses-trial_period_days).

### Razorpay

Capability: `supported: true`, `paymentMethod: "always"`, `maxDays: 90`, `trialDiscounts: false` in v1.

Razorpay has no trial setting on plans. A trial is a subscription with a future `start_at` ([FAQs](https://razorpay.com/docs/payments/subscriptions/faqs/)).

- **Checkout:** create the subscription with `start_at` = now + `trialDays`, with no upfront amount and no addons (addons are charged and not refunded, which would make it a paid trial). The learner authorises ₹5, which Razorpay refunds straight away, and the subscription moves from `created` to `authenticated` ([workflow](https://razorpay.com/docs/payments/subscriptions/workflow/), [states](https://razorpay.com/docs/payments/subscriptions/states/)).
- **Trial start:** `subscription.authenticated` → `subscription.trial_started`, only when the subscription's notes carry `courselit_trial_days`. Otherwise it's ignored, as today.
- **The ₹5 authorisation:** Razorpay's docs disagree on whether it sends payment webhooks. The webhook reference shows payment events with `invoice_id: null`; the test guide says none fire. The adapter maps any payment on a trial checkout without an `invoice_id` to `payment.ignored`, including `payment.failed` and the refund. Payment events carry no subscription, so the trial checkout returns its notes in `checkoutData.notes` and the storefront passes them to Checkout.js, which attaches them to the authorisation payment.
- **Trial end:** at `start_at` the subscription becomes `active` (Razorpay sends `subscription.activated`, which CourseLit doesn't subscribe to) and charges the card. The charge is `subscription.charged` with an `invoice_id` → `payment.succeeded`, as today, and that's what converts the trial.
- **Failed first charge:** Razorpay sends `subscription.pending` on each failed retry, then `subscription.halted` when retries run out. CourseLit subscribes only to `halted` today, so access is kept while Razorpay retries and ends at `halted`, exactly as for a Razorpay renewal. Subscribing to `pending` would change that for every Razorpay school, so it's out of scope.
- **Cancelling during the trial:** only an immediate cancel works. `cancel_at_cycle_end` fails with "no billing cycle is going on" ([cancel](https://razorpay.com/docs/api/payments/subscriptions/cancel-subscription/)). No invoice exists yet, so nothing is charged. The adapter cancels immediately even when asked for `atPeriodEnd`, and returns `endsAt: null`; CourseLit keeps access until `trialEndsAt`.
- **Abandoned checkout:** a subscription not authenticated by `start_at` expires on its own.
- **`validateSubscription`** accepts `authenticated`.
- **Webhook events to add:** only `subscription.authenticated`.
- **Discounts:** Razorpay offers are applied "immediately" and the docs don't say whether that means the ₹5 authorisation or the first real charge ([offers](https://razorpay.com/docs/payments/subscriptions/offers/)). Hence `trialDiscounts: false`.

## Data Model

### Where trial state lives

- **`learner_memberships.status` stays `active` during a trial.** No new membership status: the status check constraint and the many `status = 'active'` access queries stay as they are.
- **Subscription status stays `active` during a trial.** Existing logic that acts on active subscriptions then covers trials too, such as cancelling them on account erasure. Adding a `trialing` status would have missed those paths.
- **"Trialing" is derived**: `trialEndsAt` is set and in the future, and `trialConvertedAt` is null.

### `storefront_plans` (changed)

Both product and community plans live here.

- `trial_days` integer, nullable, check `1–90`.
- `trial_requires_payment_method` boolean, not null, default `true`.
- A check that `trial_days` is null unless `kind = 'subscription'`.

### `storefront_subscriptions` and `community_subscriptions` (changed)

- `trial_ends_at` timestamp, nullable.
- `trial_converted_at` timestamp, nullable.
- `trial_reminder_sent_at` timestamp, nullable. The reminder job's sent marker.
- An index on `(trial_ends_at)`, partial, `WHERE trial_ends_at IS NOT NULL AND trial_converted_at IS NULL`, for the jobs.

### `storefront_checkout_attempts` and `community_checkout_attempts` (changed)

- `trial_days` integer, nullable: set when the attempt was started as a trial. It marks the attempt as a trial checkout for every later step.
- `trial_ends_at` timestamp, nullable: the end CourseLit computed at checkout start. When `subscription.trial_started` reports a different end, the provider's value wins and is copied to the subscription row.
- A new status, `trial_started`, alongside `pending | paid | failed | cancelled | refunded | disputed`. It's final like `paid`, but there was no payment.
- Every code path that treats only `paid` as final must treat `trial_started` as final too. The main example is the `payment.failed` handler, which revokes the membership and cancels the subscription for any non-`paid` attempt.
- The status is carried everywhere attempt status is visible:
  - the attempt status enums in `@courselit/api-contract`;
  - the checkout session, which becomes `completed` when its attempt is `paid` **or** `trial_started` (today only `paid`), so the storefront's checkout page and thank-you page (`public-checkout-session.tsx`, `lib/checkout-thank-you.ts`) show success, with trial wording, instead of "processing";
  - the learner's Purchases page, which is built from payments today, so a trial has no row: it gets a "Free trial, ends {date}" row with the same "Manage subscription" action as a paid subscription;
  - revenue and analytics, which keep counting only payments, so a trial adds nothing until it converts.
- **No pending invoice for a trial checkout.** Today checkout start inserts a `pending` invoice that the first payment marks paid. A trial checkout skips it; the conversion creates the invoice, so the first-payment path must create one when none exists.

### `learner_trial_usages` (new)

| Column | Notes |
| --- | --- |
| `id` | uuid |
| `school_id` | FK `schools`, cascade |
| `school_account_id` | FK `school_accounts`, cascade (deleted on erasure) |
| `entity_type` | `product` \| `community` |
| `entity_id` | The product or community public id |
| `status` | `reserved` \| `used` \| `released` |
| `storefront_checkout_id` / `community_checkout_id` | The attempt that reserved it; exactly one is set |
| `created_at`, `updated_at` | |

- There's a unique index on `(school_id, school_account_id, entity_type, entity_id)` where `status <> 'released'`.
- A row is **reserved** in the same transaction that creates the checkout attempt. There's at most one live row per learner and product or community, enforced by the unique index.
- **A new attempt takes over the reservation.** Attempts have no expiry of their own, so a learner who closes Stripe Checkout or the Razorpay window leaves a `pending` attempt behind. When the same learner starts another trial checkout and the reservation is still `reserved`, it moves to the new attempt. A second browser tab therefore also gets a trial checkout, and only one of them can start the trial.
- It becomes `used` when the trial starts, and the first trial to start wins: a `reserved` usage held by another attempt moves to it, and with no live usage (released by an expired session) a `used` row is inserted if the learner is still eligible. If `subscription.trial_started` arrives for an attempt that doesn't hold the reservation and the usage is already `used` (the learner completed two tabs), commerce cancels that second provider subscription at once, with no charge, and marks the attempt `cancelled`.
- It's `released` when the attempt fails or is cancelled, or when its checkout session expires without the trial starting.
- It's personal data: add it to `LEARNER_DATA_COVERAGE` (`apps/api/src/learner-data-coverage.ts`, which a test enforces) and to the learner data export.
- It's separate from `learner_memberships` because a membership row is unique per learner and entity and is reused when the learner signs up again, so it can't remember a past trial.
- A previous paid direct membership also uses up the trial. That's checked from the checkout attempts when the checkout starts (see [One trial per learner](#one-trial-per-learner)).

### Migration

- A new migration after `0004_checkout_offers.sql`, generated with `bun run db:generate` and checked by hand.
- No backfill is needed: every existing plan has no trial and every existing subscription has no `trial_ends_at`.

## Lifecycle

All of this lives in `commerce.ts` and `community-commerce.ts`. It's driven only by normalised events and has no provider names.

| Step | Trigger | What happens |
| --- | --- | --- |
| Checkout starts | `startLearnerCheckout` / `startLearnerCommunityCheckout` | Check trial eligibility, reserve the trial usage, and pass `trial` to `createCheckout`. If the learner isn't eligible, the checkout is a normal paid one. |
| Trial starts | `subscription.trial_started` | All of the following happen once; a repeat of the event changes nothing:<br>• the attempt becomes `trial_started`;<br>• the subscription row is created with `trialEndsAt`;<br>• the membership is activated and linked to it;<br>• the trial usage becomes `used`;<br>• the learner gets the "trial started" email;<br>• the owner gets the new-member notification, marked "trial".<br>No invoice, payment, `PURCHASED` activity or revenue is recorded. |
| Converts | The first `payment.succeeded` on an unconverted trial | The existing first-payment path, since the attempt isn't `paid` yet: the amount check against the post-trial price, creating the invoice, the `PURCHASED` activity, and the attempt `trial_started` → `paid` with `completedAt` set to the conversion time (analytics filter on it). Trial-aware differences: `trialConvertedAt` is set; the learner gets a payment receipt, not the first-purchase welcome; the owner gets only a "converted from trial" sale alert, not a second new-member alert; for communities, `activateCommunityPlan` must not re-send the welcome or re-grant what the trial start already granted. |
| Learner cancels during the trial | Product: cancel subscription (`cancelLearnerProductSubscription`). Community: leave (`leaveCommunity` → `scheduleCommunitySubscriptionsCancellation`). | The adapter's `cancelSubscription(…, { atPeriodEnd: true })`. CourseLit sets `cancelAt = trialEndsAt` (and `cancelAtPeriodEnd` for products) before calling the provider, restoring the previous values if the call fails, whatever end date the provider reports, and the response's `accessEndsAt` is `trialEndsAt`. Access stays until then, and the trial-end job ends it. A `subscription.cancelled` that arrives before `trialEndsAt` for a subscription with `cancelAt` set doesn't end access early (Razorpay cancels immediately). |
| Admin removes a trialing member | The existing remove path | The provider subscription is cancelled at once (already the case today), and access is removed at once. |
| First charge fails | `payment.failed` / `subscription.past_due` on a trialing or just-ended trial | The same as a failed renewal: access is removed at `past_due`. It never goes through the checkout attempt's "payment failed" path. |
| A retry succeeds | `payment.succeeded` after `past_due` | Access comes back and the trial converts. For a trial this is the first-payment path above, which re-activates everything. Today's renewal recovery has a gap that this work fixes for renewals too: for products, `payment.succeeded` restores the membership but leaves the subscription row `past_due`. (For communities, the gap that included products aren't restored by `payment.succeeded` matters mainly on Razorpay; on Stripe the following `subscription.active` restores them.) |
| Trial ends unpaid | `subscription.cancelled` / `expired` / `failed` before `trialConvertedAt`, or the trial-end job | Access ends, the trial usage stays `used`, and the learner gets the "trial ended" email. |
| Creator changes the plan's price | Plan update | Nothing changes for learners already in a trial: the provider charges the price fixed at checkout, and the amount check compares against the attempt. |

**Reopening checkout.** Before asking the adapter's `validateSubscription`, checkout treats a membership whose subscription is an unconverted trial with `trialEndsAt` in the future as still valid, even if the learner cancelled it. Otherwise a cancelled Razorpay trial (already cancelled at the provider) would expire the membership and lose the rest of the trial.

**Ordering.** Provider events can arrive in any order.

- `subscription.trial_started` is idempotent.
- A `subscription.*` or `payment.*` event whose attempt is a trial checkout (`trial_days` set) that is still `pending` is retried (by throwing), not applied, so it can't act before the trial is recorded. This applies only to trial attempts: for normal subscriptions, those events still create the subscription row when it's missing, as today.
- The wait lasts at most 24 hours from the attempt's creation; after that the event is processed as for a normal checkout, so a provider that never sends the trial start doesn't fail the school's webhook forever. A late `subscription.trial_started` still starts the trial.
- A `payment.succeeded` with a positive amount for a pending trial attempt means the provider charged instead of starting the trial. It's processed at once as a normal first payment: the attempt's trial fields are cleared and its trial usage is released. A later `subscription.trial_started` for that (now `paid`) attempt is ignored.
- In particular, Stripe's `customer.subscription.updated` with `status: trialing` maps to `subscription.active`, and for communities that event grants access. For a trial attempt it waits for `subscription.trial_started` the same way.

### Jobs

There are two new interval jobs in `apps/api/src/worker.ts`, next to the drip timer:

- **Trial end:** ends access for trials whose subscription the learner cancelled before the trial end (`cancelAt` set, at or before `trialEndsAt`) or the provider already cancelled or expired, once `trialEndsAt` has passed and the subscription never converted. It uses the existing revoke helpers (`revokeStorefrontAccess`, `revokeCommunityAccess`) with `cancelSubscription: false`.
- **Trial reminder:** sends the reminder 3 days before `trialEndsAt` to trials longer than 3 days. It sets `trial_reminder_sent_at` in the same update that claims the row, so each reminder is sent once.

## Implementation Plan

Each phase ships on its own and leaves checkout working. Phases 1 and 2 change nothing visible: no plan can have a trial until Phase 3 exposes the settings. Every phase gets unit tests for each changed branch, plus a local end-to-end check.

### Phase 1: Adapter contract (no visible change)

1. Add the `TrialCapability` table to `@courselit/api-contract`, and `trials` on `PaymentProvider`. Add the evaluation checklist to the type's doc comment.
2. Add `trial` to `PaymentCheckoutInput`, and implement it in `StripePayment` and `RazorpayPayment`.
3. Event mapping, all gated on CourseLit's trial metadata: add `subscription.trial_started`; map trial checkout completions, $0 invoices and authorisation payments to `payment.ignored`. Razorpay cancels immediately when asked for `atPeriodEnd` during a trial.
4. `validateSubscription` accepts subscriptions in their trial.
5. Add `subscription.authenticated` to Razorpay's `PAYMENT_WEBHOOK_EVENTS`.
6. Write the shared adapter contract suite, with recorded Stripe and Razorpay fixtures.
7. Record the fixtures from test mode, which also settles the points the docs leave open:
   - Stripe: the trial session's `payment_status`, the $0 invoice's `billing_reason`, and the trial-end invoice;
   - Razorpay: which webhooks the ₹5 authorisation sends and what they contain, `subscription.authenticated` → `charged`, and an immediate cancel of an authenticated subscription.

Nothing sets `trial` yet, and every new mapping needs trial metadata, so live schools see no change.

### Phase 2: Data model and trial-aware commerce (no visible change)

1. Migration: the plan, subscription and attempt columns, the `trial_started` status, and `learner_trial_usages`. The plan columns aren't exposed in the API yet.
2. `trial_started` through the contract enums, the checkout session status, the storefront checkout and thank-you pages, and the learner Purchases page.
3. Eligibility and the trial-usage reservation (take-over, release on failure and session expiry) in both checkout starts. Skip the pending invoice for trial checkouts.
4. Commerce: `subscription.trial_started`, conversion through the first-payment path, trial ends unpaid, the second-tab cancel, the narrowed retry rule, `trial_started` treated as final wherever `paid` is, and the reopen-checkout rule.
5. Self-cancel (products and communities) and admin removal during a trial, with access kept until `trialEndsAt`.
6. The trial-end job, and the "trial started" and "trial ended" learner emails (all six locales), since access after a cancel depends on the job.
7. Fix product renewal recovery: `payment.succeeded` after `past_due` sets the subscription row back to `active`.
8. `learner_trial_usages` in `LEARNER_DATA_COVERAGE` and the data export.

Tests drive this phase through commerce directly, since no plan can be given a trial through the API yet.

### Phase 3: Plan settings and checkout (turns trials on)

1. Contract: `trialDays` and `trialRequiresPaymentMethod` on the plan schemas, and the capability on the payment settings response. Then policies, dispatch wiring, MCP descriptions, `updatePlan` in `MCP_HIGH_IMPACT_OPERATIONS`, and regenerated OpenAPI.
2. Validation: subscription plans only, the 1–90 and `maxDays` limits, the payment-method rule, and the refusal for communities that require approval.
3. Re-sync the webhook endpoint when a school turns on its first trial.
4. Admin: the trial controls in the plan editor, hidden by capability, the plan card copy, and the warning when a plan's trial can't be honoured.
5. Storefront: `trialAvailable`, `trialDays` and `firstChargeAt` on the checkout session and plan picker; the trial copy (all six locales), the Razorpay ₹5 note and the "Start free trial" button. Checkout drops the trial when the provider can't honour it or the community now requires approval.
6. Refuse discount codes on trial checkouts while the trial is available.

Decisions made while building Phase 3:

- **Plan errors.** Besides the reasons above, a trial on a plan that isn't a subscription is refused with `trial_needs_subscription`. Changing a plan's kind away from subscription clears its trial, unless the same request also sets one. A failed webhook re-sync is a 409 with reason `payment_webhook_failed` and the provider's own words in `details.message`.
- **Unchanged trials aren't checked again.** The rules run only when the trial length or card setting changes. After a provider switch, or once a community starts requiring approval, other edits still save; the staff plan list flags the problem in `trialIssue`, and checkout drops the trial. The admin sends trial fields only when the creator touched the trial controls, so a rename never turns a dropped trial back on, while turning the trial off and on again in one save re-sends it.
- **The webhook re-sync** runs before the plan is saved and outside the database transaction. It writes back only the provider's webhook fields, re-read under a row lock, and skips the write if the provider or its keys changed meanwhile.
- **A code applied before sign-in.** A link code (`?coupon=`) waits until the learner is known. If a signed-in learner whose trial is available views or starts a session that carries a code, the code is removed and the trial kept, and the page says "This code can't be used with a free trial". The session shows `trialAvailable: false` with `trialDays` set only when the learner really used the trial; when the trial is dropped for another reason, `trialDays` is null, so the storefront never says "already used" wrongly.
- **Razorpay's ₹5 check** comes from the capability table (`verification`), and the checkout session carries it as `trialVerificationAmountMinor` (only in INR).
- **Order bumps** never show on a trial checkout. Bumps exist only on one-time plans, and the session hides them when a trial is offered.
- **Joining from inside a community** sends a plan with a trial to the checkout page, so the learner sees the trial's terms first.
- **The sales page blocks** (product banner and community plans) say "Start free trial" and "Free for 7 days, then $29 a month".

### Phase 4: Reminder and admin visibility

1. The trial-reminder job and email.
2. Owner notifications marked "trial" and "converted from trial".
3. The "Trial" badge and filter in the Customers and community Members tables.
4. Trial counts on `getSchoolOverview` and `getProductAnalytics`.
5. `trialEndsAt`, `trialConvertedAt` and `trialing` on the membership, customer and subscription responses.

Decisions made while building Phase 4:

- **Who is "trialing".** An unconverted trial whose end is ahead, that the provider hasn't expired and that staff haven't ended early (`cancelAt` already passed). A learner who cancels during the trial stays trialing until its end. Customer and member rows also need an active membership.
- **The reminder** goes 3 days before the end, once (`trial_reminder_sent_at` claimed under a row lock in the transaction that queues the email), only for trials longer than 3 days, and not for trials the learner cancelled before the end. A no-card trial's reminder asks for a payment method instead of naming a charge.
- **Owner notifications** needed no change: Phase 2 already sends "New trial" and "Trial converted" alerts.
- **Trial counts** use the period's start: `trialsStarted` counts subscriptions with a trial created in the period, `trialsConverted` those of them that have converted, and `trialConversionRate` is null when none started. A trial adds no revenue until its first payment.
- **Filters.** `trialing=true` on `listProductCustomers` and `listCommunityMembers`. The admin's Customers table has an "On a free trial" filter and the Members table an "On trial" tab.

### Phase 5: Docs and verification

1. User docs in `frontlit/docs`: setting up a trial, what learners see, and the Stripe and Razorpay notes.
2. End-to-end test on the local stack with Stripe test mode (card 4242, a no-card trial, cancel during the trial, the first charge using test clocks). Then Razorpay test mode. Then QA.

## Tests

- **Plan validation:** a trial is refused on non-subscription plans, outside 1–90 or the provider's `maxDays`, and on communities that require approval. `trialRequiresPaymentMethod: false` is refused for providers that always need a card.
- **One trial per learner:**
  - a second trial for the same product or community is refused;
  - two concurrent checkouts can't both reserve;
  - the reservation is released when an attempt fails or expires;
  - included access doesn't count.
- **Lifecycle:**
  - the trial start records no invoice and no revenue;
  - conversion comes from the first `payment.succeeded`;
  - cancelling during the trial keeps access until `trialEndsAt`, and the trial-end job then ends it;
  - a failed first charge follows renewal handling;
  - a learner's cancel during a Razorpay trial (immediate at the provider) keeps access until `trialEndsAt`;
  - `payment.failed` on a `trial_started` attempt doesn't revoke;
  - admin removal cancels at once;
  - events that arrive out of order are retried.
- **Reopening checkout during a trial** keeps access and doesn't start a second trial, including after the learner cancelled a Razorpay trial.
- **Reservations:** a new attempt takes over a `reserved` usage; completing a second tab's trial cancels that subscription with no charge; a session expiring releases the usage.
- **Ordering:** events for a pending trial attempt are retried; events for normal subscriptions still create the subscription row as today.
- **Conversion:** the attempt moves `trial_started` → `paid` with `completedAt` at conversion, an invoice is created, and the learner and owner get the conversion messages, not the first-purchase ones.
- **Checkout session and pages:** a `trial_started` attempt shows as completed with trial wording; the Purchases page lists the trial.
- **Data coverage:** `learner_trial_usages` is covered and exported.
- **Coupons:** a discount code on a trial checkout is refused while the trial is available; a learner whose trial is used up can use a code.
- **Renewal recovery:** after `past_due`, a successful charge sets the product subscription back to `active`.
- **Price changes:** editing a plan's price during a trial doesn't change what the trialing learner is charged, and the conversion passes the amount check.
- **Eligibility:** a past paid or refunded checkout for the product or community makes the learner ineligible; a free plan or included access doesn't.
- **Jobs:** the reminder is sent once; short trials skip it; the trial-end job ends only cancelled trials that are past their end.
- **The shared adapter contract suite** for Stripe and Razorpay.

## Acceptance Criteria

- [ ] A creator can add a 7-day trial to a monthly community plan and a yearly product plan.
- [ ] A learner can start the trial with Stripe test card 4242, gets access straight away, and pays nothing today. No invoice or revenue is recorded until the first charge.
- [ ] With "Require a card" off (Stripe), a learner can start a trial without a card, and loses access at the trial end unless they add one.
- [ ] The reminder arrives 3 days before the end. The first charge happens on the stated date and shows as a normal sale marked "converted from trial".
- [ ] Cancelling during the trial means no charge, and access ends at `trialEndsAt`.
- [ ] Reopening checkout during a trial doesn't remove access or start a second trial.
- [ ] The same learner can't start a second trial for the same product or community.
- [ ] It works on a Razorpay school, with a payment method required.
- [ ] The Stripe and Razorpay adapters both pass the shared trial contract suite, and `commerce.ts` and `community-commerce.ts` contain no provider-specific trial code.
- [ ] The gateway evaluation checklist is in this document and linked from `PaymentProvider`.

## Decisions

### 1. Trials extend `PaymentProvider`; no new layer

**Decision:** trials add a capability, a checkout input, one event and a few rules to the existing contract.

Stripe and Razorpay already implement `PaymentProvider`, and commerce already reacts only to normalised events. A separate trial adapter would split one gateway's behaviour across two places.

### 2. One new event; commerce works out conversion

**Decision:** adapters report only `subscription.trial_started`. "Converted" and "ended unpaid" are worked out by commerce.

`parseWebhook` has no database access. The first charge after a trial looks the same as a renewal on both Stripe (`billing_reason: subscription_cycle`) and Razorpay (`subscription.charged`). Keeping it a `payment.succeeded` also keeps the whole payment path: the amount check, invoice, coupon, `PURCHASED` activity and sale notification.

### 3. No new membership or subscription status

**Decision:** status stays `active`. "Trialing" is derived from `trialEndsAt` and `trialConvertedAt`.

The membership status has a check constraint, and many access queries test `status = 'active'`. Account erasure cancels only `active` and `past_due` subscriptions, so a new subscription status would leave trials being charged after erasure.

### 4. No trials on communities that require approval

**Decision:** refused in v1.

Paid join requests can't be approved until a payment arrives (`communityRequestsAwaitingPayment`). A trial would sit in that queue while its clock runs. This matches order bumps, which also skip communities that require approval.

### 5. CourseLit owns the trial end and the reminder

**Decision:** CourseLit ends access at `trialEndsAt` and sends the reminder from its own jobs.

Razorpay may not support cancelling at the cycle end before activation, and it has no "trial will end" event. Owning both makes every gateway behave the same, and it lowers the bar for new gateways.

### 6. A separate trial-usage table

**Decision:** `learner_trial_usages`, reserved when the checkout starts.

The membership row is reused across sign-ups, so it can't remember a past trial. Reserving at checkout creation stops two tabs from both starting a trial.

### 7. Stripe uses `trial_period_days`

**Decision:** use `subscription_data.trial_period_days` on Checkout Sessions.

Stripe's docs label it "legacy" and recommend Trial Offers, but Checkout supports Trial Offers only in private preview. `trial_period_days` is generally available and fully supported. Moving to Trial Offers later changes only the Stripe adapter.

### 8. No discount codes with a trial in v1

**Decision:** a discount code can't be used on a trial checkout. Both providers declare `trialDiscounts: false`.

Neither provider gives a clean way to start a discount at the first paid invoice after a trial:
- Stripe: a `once` coupon may be used up by the $0 trial invoice, and a `repeating` coupon's months count from when it's applied, so the trial eats some of them ([coupons](https://docs.stripe.com/billing/subscriptions/coupons)). The alternatives are subscription schedules or attaching the coupon when the trial ends, both more moving parts.
- Razorpay: the docs don't say whether an offer applies to the ₹5 authorisation or to the first charge.

The capability flag keeps the door open: a provider can turn it on once its adapter handles it, with no change to commerce code.

### 9. The price is fixed when the trial starts

**Decision:** a trialing learner pays the price shown at checkout, even if the plan's price changes during the trial.

That's how renewals already work: Stripe uses inline `price_data` per checkout and Razorpay creates a plan per checkout, so existing subscribers keep their price, and the amount check compares with the checkout attempt.

## Open Questions

1. Razorpay's docs disagree on whether the ₹5 authorisation sends payment webhooks. The adapter ignores them either way; Phase 1's test-mode fixtures settle what actually arrives.
2. How long the reminder should come before the end, by region (card-network rules, and EU and Indian consumer rules).

## Later Phases

- Trials on communities that require approval.
- Paid trials and trials on installment plans.
- Extending a trial for one learner.
- Order bumps with a trial (needs recurring add-ons, see `docs/order-bump-at-checkout.md`).
- Discount codes with a trial (Stripe subscription schedules or attaching the coupon at the trial end; Razorpay offers once their behaviour with a future `start_at` is confirmed).
- Trial analytics with #989.
