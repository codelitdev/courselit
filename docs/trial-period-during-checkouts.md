# Free Trials on Subscription Plans: PRD and Implementation Plan

## Document Control

- Status: Proposed
- Last updated: December 9, 2026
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
- Trial analytics beyond simple counts (later, with #989).

## Terminology

| Term | Meaning |
| --- | --- |
| Trial | The free period at the start of a subscription, `trialDays` long. |
| Trialing | A subscription whose `trialEndsAt` is in the future and that hasn't converted. |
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

- In the plan editor, under the price: a "Free trial" toggle, then "Length (days)" and "Require a card to start the trial". The card option is hidden when the provider always needs a card, and the whole toggle is hidden when the provider doesn't support trials.
- The plan card reads "7-day free trial, then $29/month".
- Changing `trialDays` affects new sign-ups only, never learners already in a trial.
- A trial on a plan of a community that requires approval is refused (409 `conflict`, reason `trial_needs_open_community`), and the admin explains why.
- Turning on a school's first trial re-syncs its webhook endpoint so it receives the events trials need (see [Webhook events](#7-webhook-events)). If that fails, the save fails with the provider's reason, as saving payment settings does today.

### Learner: checkout

- The plan picker and checkout show "Free for 7 days, then $29/month", the first charge date ("First charge on 16 Dec 2026") and "Cancel any time before then and you won't be charged".
- The button reads **"Start free trial"** instead of "Complete purchase".
- "Due today: 0" is a display value only. The checkout attempt's `amountMinor` stays the **post-trial price**, since that's what the conversion charge is checked against.
- If the learner has already used their trial, checkout says "Your free trial has already been used" and charges the normal price straight away.
- If the plan has a trial the school's current provider can't honour (for example after switching provider), the storefront doesn't advertise the trial and sells the plan without it. The admin shows a warning on the plan.

### One trial per learner

- A learner gets one trial per **product** or per **community**, whatever the plan. A previous trial, or a previous paid direct membership of the same product or community, uses it up. Access that came only as included access (a product included in a community plan) doesn't count.
- Checkout always needs a signed-in learner (`startLearnerCheckout`), so trials are matched by learner, not by email.
- The public plan endpoint is anonymous, so it always advertises the trial. Whether the trial is still available is shown on the checkout session, and in the signed-in plan picker where the learner is known.
- Erasing an account deletes its trial usages, so a person who erases their account and signs up again gets a new trial. That's accepted.

### Coupons

- A coupon applies to the first paid invoice or invoices after the trial, never to the trial itself, and the checkout summary says so.
- A coupon counts as used when the trial starts, so a trial can't hold a limited-use code forever. It's released if the trial ends unpaid.
- If the provider can't start a discount at the first paid invoice (capability `trialDiscounts: false`), checkout refuses a coupon on a trial plan with a clear message.

### Access during and after the trial

| Step | What the learner sees |
| --- | --- |
| Trial starts | Full access straight away, the same as a paid subscription. |
| Trial converts | Nothing changes; a normal receipt. |
| Learner cancels during the trial | Access continues until the trial ends, then stops. No charge. |
| Admin removes a trialing member | Access stops at once; the subscription is cancelled at once and never charged. |
| First charge fails | The same as a failed renewal today. |
| Trial ends unpaid (no card, or cancelled) | Access stops; "your trial has ended" email with a link to subscribe. |
| Learner reopens checkout during the trial | Access is kept; no second trial. |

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
- Sales overview: trials started, trials converted and the conversion rate. A trial never counts as revenue until it converts.

### REST and MCP

- Plan schemas get `trialDays` and `trialRequiresPaymentMethod`.
- Membership, customer and subscription responses get `trialEndsAt`, `trialConvertedAt` and a derived `trialing` flag.
- Public plan and checkout-session responses get `trialDays` and `firstChargeAt`, and the checkout session gets `trialAvailable`.
- The admin can read the trial capability (for example on the payment settings response) so it can hide options.
- Regenerate `apps/api/openapi.json`. New fields get MCP tool descriptions (REST and MCP parity).
- `updateCommunityPlan` is already in `MCP_HIGH_IMPACT_OPERATIONS`; `updatePlan` isn't. See [Open questions](#open-questions).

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

### 2. Checkout input

- `PaymentCheckoutInput` gets an optional `trial: { days: number; requirePaymentMethod: boolean }`. It's set only for subscription plans, only when the capability allows it, and never together with `addOn`.
- With a trial, `discount.payments` counts **paid** invoices after the trial, and the adapter must apply it that way.
- CourseLit computes `trialEndsAt`, and the adapter confirms it in `subscription.trial_started`. `PaymentCheckoutResult` doesn't change.

### 3. Normalised events

The contract adds **one** event:

| Event | Meaning | Required fields |
| --- | --- | --- |
| `subscription.trial_started` | The provider created a subscription in a free trial. | Provider subscription id, `trialEndsAt`, whether a payment method is on file, and the checkout metadata CourseLit sent. |

Adapters are stateless, because `parseWebhook` has no database access. They can't tell the first charge after a trial from a renewal, so they don't report "converted" or "ended unpaid". Commerce works those out from its own trial state (see [Lifecycle](#lifecycle)).

Every adapter must follow these rules:

- **A trial checkout's own completion is not a payment.** Map it to `payment.ignored`. Today Stripe's `checkout.session.completed` with `payment_status: no_payment_required` maps to `payment.succeeded`, then fails the amount check with `payment_amount_mismatch` and retries forever.
- **Authorisation-only payments are ignored**, failures included. An example is Razorpay's authorisation transaction. They map to `payment.ignored`, so they never reach the `payment.failed` path.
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

- New events that a provider needs for trials are added to that list, for example Razorpay's `subscription.authenticated` and `subscription.activated`.
- Existing schools get the new events through the re-sync when they turn on their first trial.

### 8. Shared adapter tests

One contract test suite runs against every adapter, using recorded webhook fixtures. It covers:

- the shape of the capability;
- the checkout input mapping with a trial, with and without a discount;
- `subscription.trial_started`;
- that a $0 completion isn't recorded as a payment;
- that authorisation payments are ignored;
- that the first charge after a trial arrives as `payment.succeeded`;
- `validateSubscription` during a trial;
- cancelling during a trial.

A new gateway is done when it passes this suite.

### Stripe

Capability: `supported: true`, `paymentMethod: "optional"`, `trialDiscounts: true`.

- **Checkout:** a Checkout Session in `mode: subscription`, with `subscription_data.trial_period_days = trialDays`. With `trialRequiresPaymentMethod: false`, also set `payment_method_collection: "if_required"` and `subscription_data.trial_settings.end_behavior.missing_payment_method = "cancel"`.
- **Trial start:** `customer.subscription.created` with `status: trialing` → `subscription.trial_started`. That event carries `trial_end`, `default_payment_method` and the metadata.
- **Trial checkout completion:** `checkout.session.completed` with `payment_status: no_payment_required` for a trial session (marked in the metadata) → `payment.ignored`.
- **First charge:** the first charge after the trial is an `invoice.paid` with `billing_reason: subscription_cycle`, so it's already a `payment.succeeded`. Check two things:
  - the $0 trial invoice (`subscription_create`) stays ignored;
  - a `once` coupon isn't used up by that $0 invoice.
- **Coupons:** `repeating` coupons count months from when the subscription was created, so a trial would eat discounted months. The adapter has to make up for that: add the trial's length to `duration_in_months`, or attach the coupon when the trial ends.
- **`validateSubscription`** accepts `trialing`.

### Razorpay

Capability: `supported: true`, `paymentMethod: "always"`. `trialDiscounts` is to be confirmed; Razorpay already rejects partial discounts.

- **Checkout:** create the subscription with a future `start_at` (now + `trialDays`), plus an authorisation transaction at checkout to collect the payment method.
- **Events:**
  - `subscription.authenticated` → `subscription.trial_started`;
  - the authorisation payment → `payment.ignored`;
  - `subscription.charged` → `payment.succeeded`, as today.
- **Cancelling:** during the trial the subscription has no `current_end`, and `cancel_at_cycle_end` may not work before activation. So cancelling during the trial is an immediate cancel, and CourseLit keeps access until `trialEndsAt`.
- **`validateSubscription`** accepts `authenticated`.
- Confirm each of these against Razorpay's subscription docs before building.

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

- A new status, `trial_started`, alongside `pending | paid | failed | cancelled | refunded | disputed`. It's final like `paid`, but there was no payment.
- Every code path that treats only `paid` as final must treat `trial_started` as final too. The main example is the `payment.failed` handler, which revokes the membership and cancels the subscription for any non-`paid` attempt.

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
- A row is **reserved** in the same transaction that creates the checkout attempt, so two browser tabs can't both start a trial.
- It becomes `used` when the trial starts, and `released` when the attempt fails or expires without starting the trial.
- It's separate from `learner_memberships` because a membership row is unique per learner and entity and is reused when the learner signs up again, so it can't remember a past trial.
- A previous paid direct membership also uses up the trial. That's checked from the membership and payment history when the checkout starts.

### Migration

- A new migration after `0004_checkout_offers.sql`, generated with `bun run db:generate` and checked by hand.
- No backfill is needed: every existing plan has no trial and every existing subscription has no `trial_ends_at`.

## Lifecycle

All of this lives in `commerce.ts` and `community-commerce.ts`. It's driven only by normalised events and has no provider names.

| Step | Trigger | What happens |
| --- | --- | --- |
| Checkout starts | `startLearnerCheckout` / `startLearnerCommunityCheckout` | Check trial eligibility, reserve the trial usage, and pass `trial` to `createCheckout`. If the learner isn't eligible, the checkout is a normal paid one. |
| Trial starts | `subscription.trial_started` | All of the following happen once; a repeat of the event changes nothing:<br>• the attempt becomes `trial_started`;<br>• the subscription row is created with `trialEndsAt`;<br>• the membership is activated and linked to it;<br>• the trial usage becomes `used`;<br>• the coupon is counted;<br>• the learner gets the "trial started" email;<br>• the owner gets the new-member notification, marked "trial".<br>No invoice, payment, `PURCHASED` activity or revenue is recorded. |
| Converts | The first `payment.succeeded` on a trialing subscription | The normal renewal path: the amount check against the post-trial price, the invoice, the receipt, the `PURCHASED` activity, and the sale notification marked "converted from trial". `trialConvertedAt` is also set. |
| Learner cancels during the trial | Learner self-cancel | The adapter's `cancelSubscription(…, { atPeriodEnd: true })`. Access stays until `trialEndsAt`, whatever end date the provider reports, and the trial-end job then ends it. |
| Admin removes a trialing member | The existing remove path | The provider subscription is cancelled at once (already the case today), and access is removed at once. |
| First charge fails | `payment.failed` / `subscription.past_due` on a trialing or just-ended trial | The same as a failed renewal today: access is removed at `past_due`, and a later successful retry behaves as it does for renewals. It never goes through the checkout attempt's "payment failed" path. |
| Trial ends unpaid | `subscription.cancelled` / `expired` / `failed` before `trialConvertedAt`, or the trial-end job | Access ends, the trial usage stays `used`, the coupon is released, and the learner gets the "trial ended" email. |

**Ordering.** Provider events can arrive in any order.

- `subscription.trial_started` is idempotent.
- A `subscription.*` or `payment.*` event for a subscription that CourseLit hasn't recorded yet is retried (by throwing), not applied, so it can't act before the trial is recorded.
- Today Stripe's `customer.subscription.updated` with `status: trialing` maps to `subscription.active`, and for communities that event already grants access. It must wait for the trial to be recorded the same way.

### Jobs

There are two new interval jobs in `apps/api/src/worker.ts`, next to the drip timer:

- **Trial end:** ends access for trials that were cancelled (by the learner, or at once by the provider) after `trialEndsAt` has passed.
- **Trial reminder:** sends the reminder 3 days before `trialEndsAt` to trials longer than 3 days. It sets `trial_reminder_sent_at` in the same update that claims the row, so each reminder is sent once.

## Implementation Plan

Each phase ships on its own and leaves checkout working. Every phase gets unit tests for each changed branch, plus a local end-to-end check.

### Phase 1: Adapter contract (no visible change)

1. Add the `TrialCapability` table to `@courselit/api-contract`, and `trials` on `PaymentProvider`. Add the evaluation checklist to the type's doc comment.
2. Add `trial` to `PaymentCheckoutInput`, and implement it in `StripePayment` and `RazorpayPayment`, including discounts that count paid invoices only.
3. Event mapping: add `subscription.trial_started`. Map trial checkout completions and authorisation payments to `payment.ignored`.
4. `validateSubscription` accepts subscriptions in their trial.
5. Add the trial events to `PAYMENT_WEBHOOK_EVENTS`.
6. Write the shared adapter contract suite, with recorded Stripe and Razorpay fixtures.

No plan can have a trial yet, so `trial` is never set and nothing changes for live schools.

### Phase 2: Data model and plan settings

1. Migration: the plan columns, the subscription columns, the attempt status and `learner_trial_usages`.
2. Contract: `trialDays` and `trialRequiresPaymentMethod` on the plan schemas, and the capability on the payment settings response. Then:
   - policies;
   - dispatch wiring;
   - MCP descriptions;
   - the high-impact decision for `updatePlan`;
   - regenerating OpenAPI.
3. Validation: subscription plans only, the 1–90 and `maxDays` limits, the payment-method rule, and the refusal for communities that require approval.
4. Re-sync the webhook endpoint when a school turns on its first trial.
5. Admin: the trial controls in the plan editor, hidden by capability, and the plan card copy. Show a warning when the provider can't honour a plan's trial.

### Phase 3: Checkout and lifecycle

1. Eligibility and reserving the trial usage, in both checkout starts.
2. The checkout session gets `trialAvailable`, `trialDays` and `firstChargeAt`. Storefront checkout and plan picker copy (`packages/learner-i18n`, all six locales). The "Start free trial" button.
3. Commerce handling of `subscription.trial_started`, conversion, and trial ends unpaid. Treat `trial_started` as a final status everywhere `paid` is. Retry events for subscriptions not yet recorded.
4. Coupons: count them at trial start, release them if the trial ends unpaid, and refuse them when `trialDiscounts` is false.
5. Self-cancel and admin removal during a trial.

### Phase 4: Jobs, emails and admin visibility

1. The trial-end and trial-reminder jobs.
2. Learner emails: trial started, reminder and trial ended. Owner notifications marked "trial" and "converted from trial".
3. The "Trial" badge and filter in the Customers and community Members tables, and the trial counts in the sales overview.
4. `trialEndsAt`, `trialConvertedAt` and `trialing` on the membership, customer and subscription responses.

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
  - a failed first charge follows renewal handling, including what a successful retry after `past_due` does;
  - `payment.failed` on a `trial_started` attempt doesn't revoke;
  - admin removal cancels at once;
  - events that arrive out of order are retried.
- **Reopening checkout during a trial** keeps access and doesn't start a second trial.
- **Coupons:** counted at the trial start, released if the trial ends unpaid, and applied to the first paid invoice or invoices.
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

## Open Questions

1. Should `updatePlan` join `MCP_HIGH_IMPACT_OPERATIONS`? Trial settings change what learners are charged and when. `updateCommunityPlan` is already there, for a different reason.
2. Razorpay: confirm `cancel_at_cycle_end` before activation, the authorisation transaction's events, and whether a discount can start at the first paid invoice.
3. How long the reminder should come before the end, by region (card-network rules, and EU and Indian consumer rules).

## Later Phases

- Trials on communities that require approval.
- Paid trials and trials on installment plans.
- Extending a trial for one learner.
- Order bumps with a trial (needs recurring add-ons, see `docs/order-bump-at-checkout.md`).
- Trial analytics with #989.
