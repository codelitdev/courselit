---
title: Free trials
description: Add a free trial to a subscription plan of a product or your community, and learn what learners see, which emails they get and how Stripe and Razorpay differ.
nav_order: 30
---

A **free trial** lets a learner try a subscription before they pay, for example "7-day free trial, then $29/month". The learner starts the trial at checkout, gets full access straight away and pays nothing that day. Your payment provider takes the first payment when the trial ends, unless the learner cancels first.

You add a trial to a subscription plan, on a product or on your community.

## Which plans can have a trial

- Only **Subscription** plans, monthly or yearly. **Free**, **One time** and **EMI / installments** plans can't have a trial.
- A trial is 1 to 90 days long.
- Your school needs a connected payment provider. See [Set up payments](/docs/settings/payments).
- A community plan can have a trial only when **Who gets in** lets everyone in. A community that approves its members can't offer trials. See [Trials and community approval](#trials-and-community-approval).

A trial is always free. Paid trials, such as "$1 for 7 days", are not available.

## Add a free trial to a plan

<Steps>

<Step>

### Open the plan

For a product, open the **Settings** tab and find the **Payment plans** card. For your community, open the **Plans** card on the **Details** tab. Select **Add a plan**, or select a plan's name to edit it. See [Payment plans](/docs/products/payment-plans) and [Community plans](/docs/communities/plans).

</Step>

<Step>

### Choose a subscription

Set **Payment type** to **Subscription** and enter the price. The **Free trial** switch shows under the price.

</Step>

<Step>

### Turn on the trial

Turn on **Free trial** and enter the **Length (days)**. The length starts at 7 days.

</Step>

<Step>

### Choose whether learners need a card (Stripe only)

With Stripe, **Require a card to start the trial** is on by default. Turn it off to let learners start the trial without a card. A learner who doesn't add a card before the trial ends loses access when the trial ends.

With Razorpay, this option isn't shown, because Razorpay always needs a payment method. See [Stripe and Razorpay](#stripe-and-razorpay).

</Step>

<Step>

### Save

Select **Save**. The plan in the list now reads, for example, "7-day free trial, then $29.00/month".

</Step>

</Steps>

To remove a trial, open the plan, turn off **Free trial** and save.

### Changes apply to new sign-ups only

When you change a trial's length or remove the trial, only learners who start checkout after that get the new terms. Learners who are already in a trial keep their trial end date.

The same applies to the price. A learner in a trial pays the price that checkout showed when they started the trial, even if you change the plan's price during the trial.

### Your first trial updates the payment webhook

When you save the first trial in your school, CourseLit updates your provider's [payment confirmation webhook](/docs/settings/payments#the-payment-confirmation-webhook), so that it also sends the events that trials need. You don't have to do anything.

If the update fails, the plan isn't saved, and you see "Free trials need your payment provider's webhook, and it couldn't be updated." with the provider's reason. Open **Settings** then **Payments**, check your keys and the webhook card, then save the plan again.

### Errors when you save a plan

| Message | What to do |
| --- | --- |
| "Trial length must be a whole number of days from 1 to 90." | Enter a whole number in **Length (days)**. |
| "Free trials are only for subscription plans." | Set **Payment type** to **Subscription**, or turn off the trial. |
| "Your payment provider can't offer free trials." | Connect Stripe or Razorpay in [Set up payments](/docs/settings/payments). |
| "Your payment provider needs a card to start a trial." | Turn on **Require a card to start the trial**. |
| "Free trials need the community to let everyone in. Turn off member approval, or turn off the trial." | See [Trials and community approval](#trials-and-community-approval). |

## When checkout sells a plan without its trial

Sometimes a plan has a trial that checkout can't offer. Then checkout sells the plan at its normal price, without the trial, and the sales page doesn't mention a trial. The plan list shows a warning on the plan that says why:

| Warning | Cause and fix |
| --- | --- |
| "Your payment provider can't offer free trials, so checkout sells this plan without the trial." | Your school has no provider that supports trials, for example after a [reset of the payment method](/docs/settings/payments#reset-the-payment-method). Connect Stripe or Razorpay again. |
| "Your payment provider needs a card to start a trial, so checkout sells this plan without the trial. Require a card to offer it." | The plan lets learners start without a card, and you switched from Stripe to Razorpay. Open the plan, turn **Free trial** off and back on, then save. Razorpay trials always need a card, so the trial is saved with one. |
| "Your payment provider can't offer a trial this long, so checkout sells this plan without the trial. Shorten the trial to offer it." | Shorten the trial. |
| "This community approves new members, so checkout sells this plan without the trial." | See [Trials and community approval](#trials-and-community-approval). |

When your provider can't offer trials at all, the plan dialog says, for example, "This plan has a 7-day free trial your payment provider can't offer, so checkout sells it without the trial." Select **Remove the trial** and save to remove it.

You can still edit the other details of a plan with a warning. Saving them doesn't turn the trial back on.

## Trials and community approval

A trial gives access straight away, so it doesn't fit a community that approves each new member. When **Who gets in** is set to **Only people I approve**, the plan dialog says "This community approves new members, so it can't offer free trials. Let everyone in under Who gets in to offer one." and you can't turn on a trial.

If you turn on approval after a plan already has a trial, the trial stays on the plan but checkout sells the plan without it, and the plan shows a warning. To offer the trial again, let everyone in under **Who gets in**. See [Community details](/docs/communities/details).

## One trial per learner

Each learner gets one free trial per product and one per community, whatever the plan. The trial is used up when the learner:

- started a trial for that product or community before, or
- paid for that product or community before, on any paid plan.

Access that a learner got only as part of a community plan's [included products](/docs/communities/included-products) doesn't use up the trial for those products.

A learner whose trial is used up sees "Your free trial has already been used." at checkout, and pays the normal price straight away.

## What learners see

On the sales page, a plan with a trial shows **Start free trial** and, for example, "Free for 7 days, then $29 a month".

At checkout, learners see:

- the plan's price, for example "Free for 7 days, then $29.00 / month";
- **Due today**: 0;
- the date of the first payment, for example "First charge on 16 Dec 2026";
- "Cancel any time before then and you won't be charged.";
- "No card needed to start your trial.", when you turned off **Require a card to start the trial**;
- a **Start free trial** button instead of **Complete Purchase**.

After the trial starts, the page says "Your free trial has started!" and the learner has full access. Learners who join from inside your community are sent to the checkout page, so they see the trial's terms before they start.

To learn what learners see after the trial starts, and how they cancel, see [Free trials](/docs/learners/purchases#free-trials) in Checkout and purchases.

### Discount codes and order bumps

- A learner can't use a [discount code](/docs/sales/discount-codes) together with a trial. While the learner can still start a trial, a code is refused with "This code can't be used with a free trial." The learner can start the trial without the code. A code in a link is removed when the learner signs in. A learner whose trial is used up pays the normal price and can use a code as usual.
- [Order bumps](/docs/products/payment-plans#offer-an-add-on-at-checkout-order-bump) exist only on one-time plans, so a trial checkout never shows one.

## What happens during and after the trial

| What happens | Result |
| --- | --- |
| The learner starts the trial | Full access straight away, the same as a paid subscription. No payment, invoice or revenue is recorded. |
| The first payment succeeds | The trial converts into a normal subscription. Access continues, and the learner gets a receipt. |
| The learner cancels during the trial | The learner isn't charged. Access continues until the trial ends, then stops. |
| You remove the learner during the trial | Access stops at once. The subscription is cancelled at once and never charged. |
| The first payment fails | The same as a failed renewal. Access stops while the provider tries again, and comes back if a later try succeeds. Razorpay works slightly differently; see [Stripe and Razorpay](#stripe-and-razorpay). |
| A trial without a card ends | The learner didn't add a card, so access stops. Nothing is charged. |
| The learner opens checkout again during the trial | The learner keeps access and doesn't get a second trial. This includes a trial they cancelled that hasn't ended yet. |

Learners cancel a product trial with **Cancel subscription** on their **Products** page, and a community trial by leaving the community.

## Emails learners get

Emails come from your school.

| When | Email |
| --- | --- |
| The trial starts | "Your free trial of *name* has started": what's included, the end date, the price after the trial and how to cancel. A trial without a card also asks the learner to add a payment method before the trial ends. Learners get this email instead of the usual welcome. |
| 3 days before the trial ends | A reminder with the date and amount of the first payment, and a link to cancel. A trial without a card gets a link to add a card. |
| The first payment succeeds | The normal payment receipt: "Your free trial of *name* has ended and your subscription has started." |
| The trial ends without a payment | "Your free trial of *name* has ended", with a link to subscribe. |

Trials of 3 days or fewer don't get the reminder. Their "trial started" email gives the date and amount of the first payment instead.

You and your team get the usual new-member and sale notifications. A notification for a new trial is marked as a trial, and the first payment after a trial is marked as converted from a trial.

## See your trials

- **Customers and Members.** A learner in a trial has a **Trial** badge with the end date, for example "Trial · ends 16 Dec", on a product's [Customers](/docs/products/customers) page and on the community's [Members](/docs/communities/manage-members) tab. A learner whose trial turned into a paid subscription shows "Converted from trial". To list only learners in a trial, choose **On a free trial** in the Customers filter, or **On trial** in the Members filter.
- **Overview.** The school's **Overview** page and a product's **Overview** tab show **Trials started**, **Trials converted** and **Trial conversion rate** for the period you choose. These figures show only when trials started or converted in that period.

A trial counts as revenue only after it converts, so a trial never adds to your sales figures by itself.

## Stripe and Razorpay

| | Stripe | Razorpay |
| --- | --- | --- |
| Longest trial | 90 days | 90 days |
| Trial without a card | Yes. Turn off **Require a card to start the trial**. | No. A payment method is always needed. |
| What the learner does at checkout | Enters a card, or nothing for a trial without a card. Nothing is charged. | Approves a ₹5 payment that Razorpay refunds straight away. This checks the payment method. |
| First payment fails | Access stops while Stripe tries again, and comes back if a later try succeeds. | Access stays while Razorpay tries again, and stops when Razorpay stops trying. This is the same as for a failed Razorpay renewal. |
| A trial without a card ends | Stripe cancels the subscription and access stops. | Not available. |

### Razorpay's ₹5 check

Razorpay has no trial setting of its own. CourseLit creates a subscription whose first payment is on the trial's end date. To confirm the payment method, the learner approves a ₹5 payment that Razorpay refunds straight away. On a school that charges in Indian rupees, checkout says "A refundable ₹5 check confirms your payment method."

Razorpay offers UPI for a subscription only when the plan's price is under Razorpay's UPI limit. This is the same for every Razorpay subscription, with or without a trial.

## Who can manage trials

A trial is part of a plan, so the plan permissions apply. See [Payment plans](/docs/products/payment-plans) and [Community plans](/docs/communities/plans). Trials can also be set with the [REST API](/docs/developers) and by [AI assistants](/docs/settings/ai-assistants), with the `trialDays` and `trialRequiresPaymentMethod` fields on a plan.
