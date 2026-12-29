---
title: Checkout and purchases
description: Understand how learners buy or join, what receipts and order history they get, and how subscriptions, refunds and cancellations behave.
nav_order: 110
---

This page explains the buying journey from the learner's side, so that you can support your customers. To set prices, see [Products](/docs/products) for courses and downloads, and [Community plans](/docs/communities/plans) for your community. To connect a payment provider, see [Settings](/docs/settings).

## Checkout

A learner starts checkout from a product page with **Buy now**, or from your community's page with **Join community**. They land on a **Checkout** page with:

- **Personal Information**: the signed-in learner's email and name. A learner who is not signed in uses the same sign-in form described in [Learner sign-in](/docs/learners/sign-in), so they can sign in without leaving checkout.
- **Select Your Plan**: each plan with its name, description, price and the products it includes.
- A question for the learner, on every plan of a community where you approve members yourself.
- An offer to add another product, when the plan has an [order bump](/docs/products/payment-plans#offer-an-add-on-at-checkout-order-bump). Ticking it adds the product to the order.
- An **Order summary** with the item, the plan and the **Total**. With an add-on ticked, it lists both items.

The button at the bottom depends on the plan:

| Situation | Button |
| --- | --- |
| A paid plan | **Complete Purchase** |
| A subscription plan with a [free trial](/docs/sales/free-trials) the learner can still use | **Start free trial** |
| A free course or download | **Get for free** |
| A free community plan that lets everyone in | **Join for free** |
| A free community plan that needs your approval | **Request to join** |

If you published a Terms page, the page says that by submitting the learner accepts the Terms.

A learner who already has access sees "You already have access" with a button to open the course, download or community instead, so nobody is charged twice. A learner whose community request was rejected sees "You have been rejected and cannot proceed with checkout."

### After paying

The page shows **Thank you for your purchase!** and confirms "Payment verified successfully. Your access is ready." once the payment provider confirms it. Until then it says the payment has not been received yet and offers **Check status again**. A learner who leaves the payment page without paying sees **Payment not completed** instead, with **Continue to payment** and a way back to the product. Other outcomes are shown as well: verification failed, payment cancelled, payment refunded, or under review.

<Callout type="note" title="Payments need a connected provider">

Paid plans can only be created and sold when your school has a payment provider configured. If a provider refuses a checkout, the learner sees "This school can't take payments right now. We've let the school know." and your team is notified.

</Callout>

## Emails and notifications

- The learner gets a receipt email for each payment, with the item, amount, date and order number. Free plans get a confirmation email instead. Renewals of subscriptions get a "Payment received" email.
- When a payment is refunded in full, the learner gets an email with the amount and what they can no longer open.
- When a subscription or free trial to a product is cancelled, by the learner or by you, the learner gets an email that says when their access ends. Members who leave a paid community get one too.
- You and team members who manage the product or community get a notification in the admin for a new sale, a full refund, and a subscription or trial the learner cancelled.

## Purchases page

Learners open **Purchases** from the menu at the bottom of the dashboard sidebar. The page is called **Purchases**, with the line "Everything you have bought from this school, with order numbers for your records." Each purchase is a card with:

- The title, the plan name and the plan type: **Free**, **One-time payment**, **Subscription** or **Installments**.
- The date and the **Order** number.
- The amount, and how much was refunded for partly refunded orders.
- A status: **Paid**, **Refunded**, **Disputed**, **Failed**, **Partly refunded** or **Free trial**.
- A button to **Open course**, **Open download** or **Go to the community**, shown for paid purchases.
- **Manage subscription** or **Manage membership** for paid subscriptions that still renew.
- For a subscription whose last payment failed, a note that says so and a **Cancel subscription** button, so the learner can stop it and buy again. Installment plans for a product don't have the button.
- For a cancelled subscription or trial, "Cancelled, access until" and the date. Once it's over, the card says "Subscription ended".

The order number is the reference your learners can quote when they contact you. A learner with no purchases sees "No purchases yet" and a **Browse products** button.

## Subscriptions and installments

| Plan | What the learner can do |
| --- | --- |
| Subscription to a product | On **Products**, the card shows "Subscription active, renews on" and a date. **Cancel subscription** stops future charges and keeps access until the end of the paid period, then access ends. |
| Installments | The card shows how many installments are paid, for example "2 of 6 installments paid". Installment plans cannot be cancelled by the learner. Remaining installments are charged automatically, and once all are paid the learner has lifetime access. |
| Community subscription | Leaving the community stops future charges and keeps access until the end of the paid period, then access ends. If the last payment failed, or the plan is paid in installments, leaving ends it right away. See [What members see](/docs/communities/member-experience). |

You can also cancel a customer's subscription yourself, or remove access, from the product's [Customers](/docs/learners/product-customers) screen.

## Free trials

A subscription plan can have a [free trial](/docs/sales/free-trials). The learner gets full access straight away and pays nothing until the trial ends.

### At checkout

The plan shows the trial, for example "Free for 7 days, then $29.00 / month". The order summary shows **Due today** with no amount to pay, the date of the first payment ("First charge on" and the date), and "Cancel any time before then and you won't be charged." The button reads **Start free trial**.

- With Stripe, the learner enters a card. Nothing is charged.
- With Razorpay, the learner approves a small payment that Razorpay refunds straight away, for example "A refundable ₹5 check confirms your payment method."
- A discount code can't be used together with a trial: "This code can't be used with a free trial."
- A learner who has already had a trial of the same product or community, or has paid for it before, sees "Your free trial has already been used." and pays the normal price straight away.

After checkout, the page says "Your free trial has started!", and the learner gets an email with the trial's end date, the price after the trial and how to cancel.

### Cancel before the first payment

The learner isn't charged if they cancel before the trial ends:

- For a product, they select **Cancel subscription** on the product's card on their **Products** page.
- For a community, they leave the community.

Access continues until the trial ends, then stops. For trials longer than 3 days, a reminder email arrives 3 days before the trial ends, with the date and amount of the first payment and a link to cancel.

If the learner doesn't cancel, the first payment is taken when the trial ends, and the learner gets a normal receipt.

### On the Purchases page

A trial has its own card on **Purchases**, with the status **Free trial** and the line "Free trial, ends" followed by the date. While the trial runs, the card has a button to open the course, download or community, and **Manage subscription** for a product or **Manage membership** for a community. These lead to where the learner cancels.

A trial whose access ended without a payment shows "Free trial, ended" and the date, with a **Trial ended** badge. Once the first payment succeeds, the purchase shows as a normal paid purchase.

## Refunds and failed payments

Refunds are made with your payment provider, not in CourseLit. CourseLit learns about them from the provider and updates the learner's account:

- A full refund or a dispute marks the purchase **Refunded** or **Disputed** and ends access, including to an add-on bought in the same order. The membership becomes **Expired**.
- A partial refund keeps access and shows the refunded amount on the purchase.
- A failed recurring payment sets the membership to **Payment failed**, and the learner has no access until a payment succeeds.

See [Membership statuses](/docs/learners/membership-status).
