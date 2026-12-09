# Order Bump at Checkout: PRD and Implementation Plan

## Document Control

- Status: In progress (Phases 1 to 3 done)
- Last updated: December 8, 2026
- Issue: [#841](https://github.com/codelitdev/courselit/issues/841)
- Related: [#426](https://github.com/codelitdev/courselit/issues/426) (post-purchase upsells on the payment-success page)
- Workspaces: `apps/api`, `packages/api-contract`, `packages/learner-i18n`, `apps/admin`, `apps/storefront`, `frontlit/docs`

## Summary

A creator can attach one add-on offer to a product plan or community plan, for example "Add the workbook for $19". On the checkout page the learner sees the offer under the order summary as a checkbox. Ticking it updates the total, and one payment buys both items. Each item then gets its own learner membership, its own line on the invoice, and its own revenue in reports.

We are **not** building a shopping cart. Learners usually come to checkout to buy one product, and course platforms grow order value with order bumps and upsells. A cart would add a lot of UI and edge cases this issue doesn't need: a cart that persists across sessions, add-to-cart buttons, a cart page, mixed currencies, mixed plan types, and coupons spread over several items.

What we do build properly is a **multi-item checkout**. Today every layer of storefront checkout assumes one item:

- the checkout session and the checkout attempt;
- `PaymentCheckoutInput` and Stripe's `line_items[0]`;
- the coupon check and the webhook's amount check;
- receipts and staff sale alerts;
- every revenue query, which uses `attempt.productId`;
- refunds, which revoke only `attempt.membershipId`.

This plan adds checkout line items. Order bumps are the first feature that uses them, and a cart could later be built as UI on top.

## Goals

1. Raise average order value with one optional add-on at checkout.
2. Pay for both items in a single payment, using the school's own Stripe or Razorpay credentials.
3. Give each item its own membership, invoice line and revenue attribution.
4. Make the offer configurable in the admin app, over REST and over MCP.

## Non-goals

- A shopping cart, add-to-cart buttons or a cart page.
- More than one add-on per plan.
- Post-purchase upsells on the payment-success page (#426).
- Refunding one item of a checkout on its own (see [Decision 6](#6-no-per-item-refunds-in-v1)).
- Recurring add-ons, meaning a subscription or installment plan as the add-on (see [Later phases](#later-phases)).
- Community plans as the add-on item. The add-on is always a product in v1; the main item can be a product or a community plan.
- A/B testing of offers.

## Terminology

| Term | Meaning |
| --- | --- |
| Main item | The plan the learner opened checkout for. |
| Order bump / add-on | The optional extra item offered at checkout. |
| Offer | A creator's configuration: which add-on, at what price, with what copy. |
| Checkout item | One line of a checkout attempt: main or add-on. |
| Special price | An optional bump price that replaces the add-on plan's price inside this offer only. |
| Item share | An item's part of the checkout's charge: the item's amount after discount ÷ the attempt's total. A single-item checkout has a share of 1. |

## Product Requirements

### Creator: setting up an offer

- Every product plan and community plan can have **at most one** offer.
- An offer has:
  - **Add-on product** (required): a product in the same school with an active `one_time` plan. In v1 the offer always uses that product's active one-time plan, which the schema already limits to one per product.
  - **Special price** (optional): a price in the school currency, greater than 0 and lower than or equal to the add-on plan's price. If left empty, the learner pays the plan's price.
  - **Headline** (optional, up to 80 characters), for example "Add the workbook". If left empty, the storefront shows a translated default (see [Language](#language)).
  - **Description** (optional, up to 280 characters, plain text).
  - **Enabled** toggle, so the creator can pause an offer without losing it.
- Validation:
  - The add-on product must belong to the same school as the plan. Look it up scoped to the caller's school, never by id alone; otherwise a learner could pay one school and get access to another school's product.
  - The add-on product can't be the main product.
  - The main plan must be `one_time` in v1. Free, subscription and installment main plans can't have an offer. See [Decision 2](#2-which-main-plans-can-carry-an-offer).
  - A community plan can only have an offer if the community accepts members automatically (`autoAcceptMembers`). See [Decision 7](#7-no-offers-on-communities-that-need-approval).
- When an offer is saved but can't be shown, it stays saved, is **not shown** at checkout, and the admin plan list shows a warning on that plan. This happens when:
  - the add-on product is unpublished, or has no active one-time plan;
  - the main plan stops being `one_time`;
  - the community starts requiring approval.
- The admin app edits the offer from the plan list. For products that's the "Pricing" section (`PaymentPlanList` in `apps/admin/components/products/product-settings.tsx`). For communities it's `apps/admin/components/communities/community-details.tsx`. Both use `payment-plan-list.tsx`: each eligible plan (or one that already has an offer) gets an "Order bump" button that opens `order-bump-dialog.tsx`, so one component change covers both. The offer has its own dialog rather than a section in `payment-plan-dialog.tsx`, because it saves through its own operations.
- Under each plan that has an offer, the plan list shows a small line with the add-on's title and the price the learner pays, for example "Order bump: Workbook, $19".

### Learner: checkout

- The offer card shows under the order summary on `/checkout?session=…` with:
  - an unticked checkbox, the headline, the description and the add-on's price;
  - the add-on's list price struck through when a special price applies.
- Ticking or unticking re-quotes the session on the server, the same way the coupon field does today, and the summary updates straight away:
  - a line for the main item;
  - a line for the add-on when ticked;
  - the discount line, if a coupon is applied;
  - the total.
- The client never computes the total. It shows what the server returns.
- Once payment has started for a session, the checkbox is locked, like the coupon field. The server refuses the toggle with `checkout_session_started`. Without this, a learner who comes back from Stripe and ticks the box would be sent to the old Stripe page and charged the old total.
- The offer is **not shown** when:
  - it can't be shown for any of the reasons in the creator section, or it is disabled;
  - the signed-in learner already has active access to the add-on product, directly or through a community plan that includes it.
- How the "already owns it" check works:
  - The public `getCheckoutSession` call already receives the signed-in learner's id when there is one (`apps/api/src/dispatch.ts`, ~1162). The server leaves `orderBump` out of the response when that learner owns the add-on.
  - When the learner signs in on the checkout page, the storefront fetches the session again, so the offer disappears if they own the add-on.
  - The same check runs again when payment starts. If it fails there, the server refuses with `order_bump_already_owned`. The UI then unticks the box, re-quotes and shows a short note. The server never silently changes the amount it charges.
- After payment, the status view lists both items and links to each.
- The receipt email and the learner's purchase history (`apps/storefront/components/account/learner-purchases.tsx`) list each item with its own amount.

### Language

This follows the rules in [learner-i18n-prd.md](./learner-i18n-prd.md): every learner of a school sees the school's language (`schools.locale`), and text the school writes is never translated.

- **Headline and description are school content.** The creator writes them in the school's language, like product titles and plan names. They are stored as one plain string each. There are no per-locale columns, no machine translation and no fallback chain. If a school changes its language, the creator edits the offer, as they would edit their products.
- **Everything CourseLit writes around the offer is translated** through `@courselit/learner-i18n` and must exist in all six catalogues:
  - `checkout.json`, a new `orderBump` group:
    - `defaultHeadline` ("Add {product} to your order"), used when the headline is empty;
    - `checkboxLabel` (accessibility label for the checkbox);
    - `addOnLine` (the summary line for the add-on);
    - `specialPrice` (the accessibility text for the struck-through list price, e.g. "Was {listPrice}, now {price}");
    - `alreadyOwned` and `unavailable` (the notes shown for those two errors).
  - `errors.json`: `order_bump_already_owned` and `order_bump_unavailable`, picked by error code through `learnerErrorMessage`, never the raw server message.
  - `emails.json`: receipt lines for several items, and a subject for a receipt with more than one item. Today's `receipt.subjectPaid` ("Your receipt for {item}") only names one item, so add a plural form such as "Your receipt for {item} and {count, plural, one {# more item} other {# more items}}".
- **Whole sentences only.** The default headline is one ICU message with the product title as a placeholder, never "Add" + title + "to your order" joined in code.
- **Prices** are formatted with the existing locale-aware price helpers (`Intl`, school locale and currency), never `toLocaleString()` without a locale.
- **Not translated:** the staff sale alert (staff emails stay English, per the i18n PRD) and REST/MCP error messages.
- **Admin form:** the headline field's placeholder shows what the storefront will display, for example "Add Workbook to your order" in the school's language. That way the creator sees the default before deciding to write their own.

### Coupons

- In v1 a coupon applies **only to the main item**, using today's rules (`couponTargetsPlan`). The add-on is always charged at its offer price.
- Reason: discounting two items needs an allocation rule and per-item checks, for little benefit. The offer price already is the discount.
- A 100% coupon on the main item plus a ticked add-on leaves a total above 0, so the checkout goes to the gateway, not the free path. `pricing.free` must be computed from the total, not from the main item.
- The attempt's `subtotalAmountMinor` is the total of all items before the coupon. `paymentDiscount` calculates the discount as subtotal minus the amount charged, so a main-item-only subtotal would show a negative or wrong discount on receipts and in reports.

### Fulfilment

- A successful payment activates a learner membership for **each** checkout item in the same transaction:
  - The main item keeps today's behaviour, including plan-included products for community plans.
  - The add-on gets an ordinary product membership (`isIncludedInPlan = false`, `paymentPlanId` = the add-on plan, no `parentMembershipId`).
- If a community starts requiring approval after the learner began checkout, the existing flow may leave the main membership pending, or reject it and refund the payment. In that case the add-on follows the same rule as a refund (see below). We don't add extra handling for this case.

### Refunds and disputes

- **Full refund or dispute of the payment:** revoke every item's membership. This extends today's behaviour, which only revokes `attempt.membershipId`. It applies to:
  - provider webhooks;
  - refunds CourseLit starts for the whole payment, such as `refundCommunityPaymentsAtProvider` (`community-billing.ts`) when a community member is rejected or removed.
- **Partial refund from the provider dashboard** (webhook): keep all access, as today. The refund is recorded on the payment (`refundedAmountMinor`), and reports split it across items by their share, like the rest of the payment.
- To take away only the add-on, a creator refunds the amount in their gateway dashboard and removes the learner's access to the add-on product from the product customers view (`removeProductCustomerAccess`). Both already exist.

### Invoices and reporting

- An invoice lists its checkout items, each with title, plan name, amount and discount. The invoice total stays on the invoice.
- **Revenue still comes from payments.** Each payment is split across its checkout's items by their item share. An item's revenue is the sum over the attempt's payments of `(amount − refunded) × share`. Use the largest-remainder method so the item amounts add up exactly to the payment.
  - A single-item checkout (every checkout before this feature, and every checkout without the add-on) has a share of 1, so existing reports give the same numbers as today, including for subscription and installment plans with many payments.
  - A bump checkout is always one-time in v1, so it has exactly one payment.
- Reports that move to this rule are the ones that credit money or buyers to one product: product analytics, the product list's sales column and product customer counts. Before this change they credited the whole payment to `attempt.productId`, which would credit the add-on's price to the main product. School revenue and coupon stats count whole payments and stay as they are.
- New product analytics numbers, shown on the main product's analytics page:
  - **Order bump take rate**: paid checkouts with the add-on ÷ checkout sessions where the offer was shown.
  - **Order bump revenue**.

### Gateways

| Gateway | Main `one_time` + add-on |
| --- | --- |
| Stripe | Checkout Session in `payment` mode with two `line_items`. Each line has its own `price_data` and product name, so the Stripe receipt shows both. |
| Razorpay | One `/orders` call with the total amount. The item breakdown goes into `notes`, which Razorpay limits to 15 keys of up to 256 characters each, so store item public ids rather than titles. |
| Free | Not applicable: a checkout with a ticked add-on is never free. |

Webhook metadata keeps `courselit_checkout_id` (or `courselit_community_checkout_id`), which already ties the provider event to our attempt. Items are loaded from our database, not from metadata.

### REST and MCP

New operations (contract in `packages/api-contract/src/index.ts`):

| operationId | Method and path | Auth | MCP |
| --- | --- | --- | --- |
| `setPlanOrderBump` | `PUT /v1/plans/:planId/order-bump` | `products:write` | Tool, high-impact (changes what learners pay) |
| `removePlanOrderBump` | `DELETE /v1/plans/:planId/order-bump` | `products:write` | Tool, destructive |
| `setCommunityPlanOrderBump` | `PUT /v1/community-plans/:planId/order-bump` | `communities:write` | Tool, high-impact |
| `removeCommunityPlanOrderBump` | `DELETE /v1/community-plans/:planId/order-bump` | `communities:write` | Tool, destructive |
| `setCheckoutSessionOrderBump` | `POST /v1/public/:schoolId/checkout-sessions/:sessionId/order-bump` | public | Exempt: browser checkout flow, like the coupon operations |
| `removeCheckoutSessionOrderBump` | `DELETE …/order-bump` | public | Exempt: browser checkout flow |

Read shapes:

- `storefrontPlanSchema` (used for product and community plans) gains an optional `orderBump` (`planOrderBumpSchema`): `{ id, addOnProductId, addOnProductTitle, addOnPlanId, listAmountMinor, specialAmountMinor, amountMinor, headline, description, enabled, available, unavailableReason, createdAt, updatedAt } | null`. `available` is false when the offer can't be shown, and `unavailableReason` (`plan_not_eligible`, `add_on_unavailable`, `community_requires_approval`) lets the admin UI explain why. It is filled on the staff plan lists only; public plan reads leave it out, because learners get the offer through the checkout session.
- `storefrontCheckoutSessionSchema` gains:
  - `orderBump: { headline, description, product { id, title, imageUrl }, listAmountMinor, amountMinor, selected } | null`;
  - `items: [{ kind: "main" | "add_on", title, planName, amountMinor, discountAmountMinor }]`.
  The existing total fields stay, so older clients keep working.
- `learnerPurchaseSchema` and the invoice schemas gain `items`.

Separate operations, not a new field on `updatePlan`, because:

- `updatePlan` isn't high-impact, and changing what learners pay should need `confirm: true` on MCP, as `createCoupon` does;
- product and community plans have different permissions.

The staff operations look up the plan and the add-on product scoped to the caller's school.

Setting or removing an offer writes an `audit_events` row (`checkout_offer.set` or `checkout_offer.removed`, with the actor and the offer), as plan changes already do in `storefront.ts`. `audit_events` has no metadata column, so the old and new price aren't recorded; the offer's current state is on the plan.

Every new tool needs an entry in `apps/api/src/mcp-tools/operation-descriptions.ts`, a policy in `apps/api/src/auth/operation-policy.ts`, an entry in `MCP_HIGH_IMPACT_OPERATIONS` where marked above, and a regenerated `apps/api/openapi.json`.

## Data Model

### `checkout_items` (new)

One row per line of a checkout attempt. Both product and community attempts use it.

| Column | Notes |
| --- | --- |
| `id`, `public_id` | `cki_…` |
| `school_id` | FK `schools`, cascade |
| `storefront_checkout_id` | FK `storefront_checkout_attempts`, nullable |
| `community_checkout_id` | FK `community_checkout_attempts`, nullable |
| `role` | `main` \| `add_on` |
| `entity_type` | `product` \| `community` |
| `product_id` / `community_id` | Exactly one, matching `entity_type` |
| `plan_id` | FK `storefront_plans`, restrict |
| `offer_id` | FK `checkout_offers`, set null. Set for `add_on` rows. Added in Phase 2 with the offers table. |
| `membership_id` | The add-on's membership. Null for the main item, whose membership stays on the attempt. |
| `currency` | Same as the attempt |
| `list_amount_minor` | The plan's price when checkout started |
| `amount_minor` | Charged before coupon: the special price for an add-on, the plan price for the main item |
| `discount_amount_minor` | The coupon share. In v1 only the main item has one. |
| `created_at` | Items never change after they are written. |

Constraints:

- A check that exactly one of `storefront_checkout_id` and `community_checkout_id` is set.
- A check that the entity columns match `entity_type`.
- A unique index on `(storefront_checkout_id, role)` and on `(community_checkout_id, role)`, giving one main and at most one add-on per attempt in v1. Drop these indexes if a cart ever comes.
- An index on `(product_id)` for revenue queries.

An item's share is calculated from `amount_minor − discount_amount_minor` and the attempt's total, never stored. Items have no status and no refunded amount: in v1 every item of a checkout shares its fate, so the status stays on the attempt and refunds stay on the payment.

The attempt tables keep their existing `productId`/`communityId`/`planId`/`membershipId` columns, which describe the main item. This keeps old code paths and idempotency working while queries move over, and avoids a large rewrite. The attempt's `amountMinor` stays the total charged.

### `checkout_offers` (new)

| Column | Notes |
| --- | --- |
| `id`, `public_id` | `cof_…` |
| `school_id` | FK `schools`, cascade |
| `source_plan_id` | FK `storefront_plans`, cascade, **unique** (one offer per plan) |
| `add_on_product_id` | FK `products`, cascade |
| `special_amount_minor` | Nullable, > 0 |
| `headline`, `description` | Nullable plain text, school content in the school's language |
| `enabled` | boolean, default true |
| `created_at`, `updated_at` | |

The add-on plan isn't stored on the offer. It's resolved when checkout is priced (the product's active one-time plan), so replacing that plan doesn't break the offer. The checkout item records the plan actually used.

### `storefront_checkout_sessions` (changed)

- Add `order_bump_offer_id` (nullable FK `checkout_offers`, set null). It is set while the learner has the box ticked.
- Add `order_bump_shown_at` (nullable timestamp) for the take-rate metric. It is set the first time `createCheckoutSession` or `getCheckoutSession` returns an offer, with `UPDATE … WHERE order_bump_shown_at IS NULL`. Writing from a public read is deliberate: it's a single idempotent column on a short-lived row, and it's the only point that knows the offer was actually shown.

### Migration

- `apps/api/drizzle/0003_checkout_items.sql` (Phase 1) and a later migration for `checkout_offers` (Phase 2), generated with `bun run db:generate` and checked by hand, following `0002_discount_codes.sql`.
- **Backfill**: insert one `main` checkout item for every existing product and community attempt, copying the product or community, plan, currency and amounts, and the discount from the attempt. The item reuses the attempt's id (and `cki_` plus that id as its public id), so re-running the backfill inserts nothing new. Every backfilled checkout has one item with a share of 1, so revenue queries can read items only, with no fallback to the attempt.
- The backfill is a single `INSERT … SELECT` per attempt table, so it runs inside the migration.

## Implementation Plan

Each phase ships on its own and leaves checkout working.

### Phase 1: Checkout items (no visible change) — done

1. `checkout_items` schema (`apps/api/src/db/schema/checkout-items.ts`) and migration `0003_checkout_items.sql` with backfill.
2. A `main` item is written whenever an attempt is created: `startLearnerCheckout` (`commerce.ts`) and `startLearnerCommunityCheckout` (`community-commerce.ts`), right after the attempt insert, so the free paths are covered too.
3. `apps/api/src/checkout-items.ts`:
   - `splitAmountByItems(amount, items)`: an item's share of a payment, by largest remainder;
   - `productSales(db, { schoolId, productIds, currency, from? })`: succeeded payments from product and community checkouts that include one of the products, split across their items.
4. Reads moved to items, which are the places that attribute money or buyers to one product:
   - product analytics sales (`product-analytics.ts`);
   - the product list's sales column (`products.ts`);
   - erased buyers in product customer counts (`analytics-metrics.ts`).

   Unchanged on purpose:
   - school revenue (`revenue.ts`) and coupon stats (`coupons.ts`) count whole payments, so the total is right with any number of items;
   - learner purchases and receipts move to items in Phase 3, when there is a second item to show;
   - contacts, data export and erasure work per person or per checkout, not per product.
5. Tests in `checkout-items.test.ts`: the split helper, main items on new product and community checkouts (including a coupon), product sales split across a main item and an add-on (product and community checkouts, refunds, other currencies), and the backfill run twice.

### Phase 2: Offer configuration — done

1. `checkout_offers` schema and migration, plus `checkout_items.offer_id` and the two session columns.
2. Contract operations, policies, dispatch wiring, MCP descriptions, high-impact entries, and regenerated OpenAPI.
3. Handlers in a new `apps/api/src/checkout-offers.ts`:
   - validation (same school, add-on ≠ main product, add-on has an active one-time plan, special price within range, main plan is `one_time`, community auto-accepts members);
   - an audit event on set and remove;
   - `orderBump` on the plan read shapes, with `available` computed.
4. Admin: `order-bump-dialog.tsx`, opened from the plan row in `payment-plan-list.tsx`, with a product picker (live courses and downloads other than the plan's own product), special price, headline (with the default in the school's language as placeholder), description, the enabled toggle and Remove. The plan row shows the summary line, "(off)" when paused and "(not shown)" when unavailable. Shared helpers and refusal copy live in `apps/admin/lib/order-bump.ts`; the length limits come from `@courselit/api-contract/order-bump`, a subpath the admin can import values from.
   - `checkout.orderBump.defaultHeadline` was added to the six learner catalogues in this phase, for that placeholder.
5. Tests:
   - `checkout-offers.test.ts`: each validation rule, including an add-on from another school (refused) and an approval-only community (refused), and `available` turning false when the add-on is unpublished or the community starts requiring approval;
   - `operation-permissions.test.ts`, `mcp-api.test.ts`, `openapi.test.ts`.

### Phase 3: Checkout with an add-on — done

What shipped differs from the plan below in these ways:

- **Layout.** The offer card sits under the plan list, above the button, not under the order summary. The summary lists one line per item once the add-on is ticked.
- **Messages.** The headline is the checkbox's label, so there is no separate `checkboxLabel`; `specialPrice` is a badge next to the struck-through list price. The receipt names both items (`subjectPaidWithAddOn`, `paidBodyWithAddOn`, `itemWithAmount`) instead of a plural count, since there are only ever two. `toggleFailed`, `status.addOnIncluded`/`addOnInOrder` and the purchase history lines (`account.purchases.itemLine`, `addOnItemLine`) were added too.
- **Who is buying.** `createCheckoutSession` now takes the signed-in learner, like `getCheckoutSession`, so an owner never sees the offer.
- **Refused start.** On `order_bump_already_owned` or `order_bump_unavailable` the storefront takes the add-on off the session (`DELETE …/order-bump`) and shows the note; the learner then pays for the main item at the price shown.
- **Status view.** It names the add-on ("You also have access to …") instead of linking to it: once bought, the session no longer carries the add-on's product.
- **Activity.** A paid add-on records its own `PURCHASED` activity for the add-on product.
- **Stripe.** A 100% coupon on the main item plus the add-on sends a $0.00 main line; Stripe accepts it (checked with a real test payment).
- **Take rate and revenue** (`getProductAnalytics` → `orderBump`, shown as two cards on the product overview when the product has an offer or had activity in the period):
  - **Shown** is counted from a `checkout.order_bump_shown` audit event written the first time a session shows the offer, not from `order_bump_shown_at`: checkout deletes expired sessions, which would have shrunk the denominator over time. The school's audit log leaves these events out.
  - **Taken** counts succeeded product-checkout payments that include an add-on item; **revenue** is the add-on's share of them, split like `productSales`. A full refund removes both.
  - The rate is capped at 100%, since a learner can see the offer in one period and pay in the next.
  - Only product checkouts count; community plans with an offer have no analytics page of their own yet.


1. **Pricing.** A new `priceCheckoutItems(mainPlan, addOn | null, coupon)` wraps `priceCheckout` (`coupons.ts`, ~126). It applies the coupon to the main item only, adds the add-on, and returns totals plus per-item amounts. `free` is computed from the total, and `subtotalAmountMinor` covers both items. The attempt stores the total and per-item amounts when checkout starts. `acceptedPaymentAmounts` (~158) keeps checking against the stored `attempt.amountMinor`, never against a re-price from the live offer. Otherwise a creator changing the special price while a learner is on the Stripe page would make a correct payment fail the check, and the learner would pay without getting access.
2. **Session.**
   - `createCheckoutSession` and `getCheckoutSession` return `orderBump` when the offer can be shown and the signed-in learner (if any) doesn't own the add-on. They set `order_bump_shown_at` the first time.
   - `setCheckoutSessionOrderBump` and `removeCheckoutSessionOrderBump` toggle `order_bump_offer_id` and return the re-quoted session. They reuse the rate limiting of `applyCheckoutSessionCoupon` (`commerce.ts`, ~505) and its `checkout_session_started` guard.
3. **Start.** `startCheckoutSession` passes the selected offer through. `startLearnerCheckout` and `startLearnerCommunityCheckout`:
   - check that the offer can still be shown, else fail with `order_bump_unavailable`;
   - check that the learner doesn't own the add-on (`activeProductMembership` in `learner-memberships.ts`, ~157), else fail with `order_bump_already_owned`;
   - stage a pending membership for the add-on as well as the main item;
   - write the `add_on` checkout item.
   If the provider refuses the checkout, unstage both memberships.
4. **Gateways** (`apps/api/src/payments.ts`):
   - `PaymentCheckoutInput` gains `items: { title, amountMinor }[]`.
   - Stripe `stripeCheckoutSessionParams` (~259) writes `line_items[n]`. A coupon discount on the main item is applied by lowering that line's `unit_amount` (one-time payments already go through `gatewayPricing`). Check whether Stripe accepts a zero-price line, which a 100% coupon on the main item plus an add-on produces; if it doesn't, leave that line out.
   - Razorpay sends the total and puts item public ids in `notes`.
5. **Fulfilment.** On `payment.succeeded`, activate every item's membership in the same transaction, and set the add-on item's `membership_id` when it is staged. Pull the per-item activation into a shared `fulfillCheckoutItems` used by the product path, the community path and both free paths.
6. **Full refund or dispute.** Revoke every item's membership. Extend `revokeStorefrontAccess`, `revokeCommunityAccess` and the whole-payment refund in `refundCommunityPaymentsAtProvider`.
7. **Notifications** (`purchase-notifications.ts`): the receipt lists each item, and the sale alert names the add-on ("… and added *Workbook*"). `learner-purchases.ts` and the invoice reads return `items`.
8. **Storefront** (`apps/storefront/components/public-checkout-session.tsx`):
   - a new `CheckoutOrderBump` component under the summary, built only from `@frontlit/page-builder` primitives (`PageCard`, checkbox, text, price);
   - item lines in the summary;
   - fetch the session again after the learner signs in on the page;
   - handling for both error codes;
   - status view links for both items.
   Put the pure render logic in `apps/storefront/lib/` with unit tests, like `checkout-coupon.test.ts`. Add the new `checkout`, `errors` and `emails` messages to all six catalogues in `packages/learner-i18n`; its catalogue tests fail if one is missing.
9. Tests:
   - pricing with and without a coupon, including a 100% coupon plus add-on, checking `subtotalAmountMinor` and the discount recorded on the payment;
   - the offer left out of the session for a signed-in learner who owns the add-on;
   - `order_bump_already_owned` when a learner who owns the add-on signs in after ticking it;
   - the offer disabled between quote and start;
   - toggling the add-on after payment has started (refused);
   - Stripe params with two lines and the Razorpay amount;
   - webhook success granting two memberships;
   - a correct payment still accepted after the creator changes the special price mid-checkout;
   - full refund or dispute revoking both, including a community rejection or removal refund;
   - a partial refund keeping both and splitting revenue by share;
   - idempotent retries.

### Phase 4: Docs and verification

1. Product docs in `frontlit/docs` (see the `frontlit-docs` skill):
   - `products/payment-plans.md` and `communities/plans.md`: setting up an order bump, and that community offers need automatic member acceptance;
   - `sales/index.md`: take rate;
   - `sales/discount-codes.md`: coupons apply to the main item only;
   - how to take away only the add-on (refund in the gateway dashboard, then remove access).
   Add screenshots of the admin dialog and of the checkout with the add-on ticked.
2. Update `docs/memberships.md` with checkout items and how refunds affect them.
3. Browser smoke test on local, then on QA:
   - set up an offer on a product plan and on a community plan;
   - check out with and without the add-on on Stripe and on Razorpay test credentials;
   - apply a coupon;
   - sign in as a learner who owns the add-on;
   - full refund;
   - check the reports.

## Decisions

### 1. Which add-on items are allowed

**Decision:** a product's active one-time plan only.

Community add-ons would bring approval-only joins, included products and subscriptions into the add-on path. Product add-ons cover the issue's examples (workbook, templates, mini-course).

### 2. Which main plans can carry an offer

**Decision:** `one_time` only in v1.

- Free main plan: adding a paid item turns a free join into a paid checkout, which needs a separate UX.
- Subscription and installment main plans: Stripe can add a one-time line to the first invoice of a subscription, and Razorpay subscriptions support an upfront `addons` amount. But the coupon, amount-check and refund rules differ per gateway, so this is better as a later phase.

### 3. Coupons

**Decision:** main item only (see [Coupons](#coupons)).

### 4. How offers are stored

**Decision:** a separate `checkout_offers` table, not a JSON column on `storefront_plans`. It has proper foreign keys to the add-on product, simple uniqueness for one offer per plan, and room for analytics or several offers later.

### 5. Checkout items instead of a second attempt

**Decision:** one attempt with several items. The other option is a second "linked" attempt for the add-on. That would break the "one payment" requirement at the gateway and double the idempotency and webhook paths.

### 6. No per-item refunds in v1

**Decision:** refunds stay per payment. A full refund or dispute revokes both items; a partial refund keeps access and is split across items in reports by share.

A staff action to refund one item would need a refund status and the gateway's refund id on each item, matching of the webhook that follows, and a new admin action, because product checkouts have no staff refund today. A creator who wants to take back only the add-on can already refund that amount in their gateway dashboard and remove the learner's access to the add-on product.

### 7. No offers on communities that need approval

**Decision:** a community plan can only carry an offer when the community accepts members automatically.

For approval-only communities, a paid member stays pending until staff approve them. The add-on would then either unlock before approval or need to wait for it, and a rejection refunds the whole payment. Leaving these communities out avoids that whole branch.

### 8. Hiding the offer from learners who own the add-on

**Decision:** the server leaves the offer out of the checkout session when the signed-in learner owns the add-on. It re-checks when payment starts.

The public session read already receives the signed-in learner's id, so no new endpoint is needed. A learner who isn't signed in sees the offer; if they sign in and own it, the session is fetched again and the offer disappears.

## Later Phases

- Refunding one item of a checkout on its own.
- Recurring add-ons and subscription or installment main plans. This needs per-payment item allocation (`payment_items`) so each renewal knows which items it covers.
- Offers on approval-only community plans.
- Community plans as add-ons.
- Coupons that apply to the add-on.
- Several offers per plan, or one offer reused across plans.
- A cart, if demand appears. Drop the per-role unique indexes on `checkout_items` and build the UI on top.
