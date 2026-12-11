---
title: Payment plans
description: Add free, one-time, subscription or instalment plans to a product and choose which plan learners see first.
nav_order: 90
---

A **payment plan** tells learners how they can get a product. A product can have several plans, and learners pick one at checkout. A product needs at least one active plan before it can [go live](/docs/products/publish-and-visibility).

You manage plans on the product's **Settings** tab, in the **Payment plans** card. On a draft product, the card is marked **Needed to go live**.

## Plan types

| Payment type | What the learner pays |
| --- | --- |
| Free | Nothing. The learner gets access straight away. |
| One time | A single payment. |
| Subscription | A recurring payment, **Monthly** or **Yearly**. |
| EMI / installments | A fixed number of monthly payments, from 2 to 60. |

Prices use your school's currency, which you set when you created the school. The plan dialog reminds you that currency is managed centrally in the school settings. Amounts must be greater than zero, and use as many decimal places as the currency allows.

## Before you add a paid plan

Free plans work without any setup. To add a **One time**, **Subscription** or **EMI / installments** plan, you first need to connect a payment provider for your school. Until then, those options are disabled and the dialog says "Configure a payment method in School settings to enable paid plans." On a product that has a paid plan but no connected provider, the **Payment plans** card shows **Connect payments to charge for paid plans** with a **Payment settings** button. See [Settings](/docs/settings) for payment setup.

Learner payments go to your own payment account, not through CourseLit.

To sell a paid plan for less for a while, for a launch or a sale, create a [discount code](/docs/sales/discount-codes) instead of changing the plan's price.

To let learners try a subscription before they pay, add a [free trial](/docs/sales/free-trials) to the plan.

## Add a plan

<Steps>

<Step>

### Open the plan dialog

On the **Settings** tab, in **Payment plans**, select **Add a plan**. The dialog **New payment plan** opens.

</Step>

<Step>

### Name the plan

Enter a **Name** and an optional **Description**. Both are shown to learners at checkout.

</Step>

<Step>

### Choose the pricing

Pick a **Payment type** and fill in the amount.

- **One time**: enter the **One-time Amount**.
- **Subscription**: pick a **Subscription Type** (**Monthly** or **Yearly**) and enter the amount. To offer a trial, turn on **Free trial** and enter the **Length (days)**. See [Free trials](/docs/sales/free-trials).
- **EMI / installments**: enter the number of payments and the amount of each one. The dialog shows the **Total**.

</Step>

<Step>

### Save

Select **Save**. The plan appears in the list with its price and type.

</Step>

</Steps>

If the same payment type and frequency already exists on the product, you see "A payment plan with this type and frequency already exists."

## Choose the plan shown first

When a product has more than one plan, the starred plan is shown first on the sales page. Select the star next to a plan to make it the default. The plan carries a **Shown first** badge.

## Edit or archive a plan

Select a plan's name to edit it. To retire a plan, select the archive icon and confirm **Archive**. Archiving a plan stops it being offered to new learners, but people already on it keep access. Archiving cannot be undone.

You cannot archive the default plan. Make another plan the default first. Archived plans are not shown in the list, and a plan is never deleted so your payment history stays intact.

## Offer an add-on at checkout (order bump)

An **order bump** offers one more product at checkout. Learners tick a box to add it, and pay for both in one payment. For example, offer a workbook download to everyone buying the course.

Order bumps work on **One time** plans. Each plan can carry one offer.

<Steps>

<Step>

### Open the offer

On the **Settings** tab, in **Payment plans**, select the order bump icon on a one-time plan. The **Order bump** dialog opens.

</Step>

<Step>

### Pick the product to offer

In **Product to offer**, pick a live course or download other than this product. The product needs an active one-time plan: that plan's price is what learners pay, unless you set a special price.

</Step>

<Step>

### Set the price and the pitch (optional)

- **Special price**: a lower price for buyers of this plan. Leave it empty to charge the product's own one-time price. It can't be higher than that price. At checkout, the usual price is struck through next to the special one.
- **Headline**: the text next to the checkbox. Left empty, learners see "Add *product* to your order", in your school's language.
- **Description**: a sentence or two on why it's worth adding.

Learners see your headline and description exactly as you write them, so write them in your school's language.

</Step>

<Step>

### Save

Keep **Show this offer at checkout** on and select **Save**. The plan row shows **Order bump:** with the offered product and its price.

</Step>

</Steps>

To pause the offer, turn off **Show this offer at checkout**. The plan row marks it **(off)**. To delete it, open the dialog and select **Remove**.

The plan row marks an offer **(not shown)** when learners can't see it right now, for example because the offered product was taken offline or has no one-time plan left. Hover over it to see why.

### What learners see

The offer appears under the plans on the checkout page, unticked. Ticking it adds a line for the product to the order summary and updates the total. Learners who already have access to the offered product don't see the offer.

After paying, the learner gets access to both products, and the receipt and their **Purchases** page list both items.

### How an order bump is doing

Once a plan has an offer, the product's **Overview** shows two more figures for the period you choose:

- **Order bump take rate**: the share of checkouts that showed the offer and ended in a paid order that includes the add-on, with the counts underneath, for example "3 of 12 checkouts that showed it". A checkout counts once, however often the learner reloads it.
- **Order bump revenue**: what learners paid for the add-on, less refunds. A fully refunded order no longer counts as taken.

The product's own **Sales** figure counts only its share of each order, so the add-on's price isn't credited to it. The add-on's share appears in the add-on product's **Sales**.

### Discount codes and refunds

- A [discount code](/docs/sales/discount-codes) applies only to the plan being bought, never to the add-on.
- A full refund or a dispute of the payment ends access to both products. A partial refund keeps access to both.
- To take back only the add-on, refund its amount in your payment provider's dashboard, then remove the learner's access to the add-on product from its [customers](/docs/products/customers) list.

## What learners see

On the sales page, learners see the price of the plan shown first, and a button: **Start learning for free** for a free plan, **Buy now** for a paid one, or **Start free trial** for a subscription with a [free trial](/docs/sales/free-trials). When there are several plans, they can switch between them by name before they continue to checkout.

## Plans and other features

- A **lead magnet** needs exactly one plan, and it must be free. See [Lead magnets](/docs/products/lead-magnets).
- A community plan can include courses, so members receive them automatically. Product plans cannot include other products. See [Communities](/docs/communities).
