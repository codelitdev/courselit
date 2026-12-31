---
title: Discount codes
description: Create codes that take a percentage or a fixed amount off your plans, share a link that applies one at checkout, and see how much each code has sold.
nav_order: 20
---

A **discount code**, such as `LAUNCH20`, takes money off a paid plan at checkout. Learners type it in the order summary, or follow a link that applies it for them. CourseLit works out the discounted price and sends it to your payment provider, so learners always pay what the checkout showed.

You manage codes under **Sales → Discount codes** in the sidebar.

## Create a code

<Steps>

<Step>

### Open the dialog

On **Discount codes**, select **New code**.

</Step>

<Step>

### Name the code and choose the discount

- **Code**: 3 to 40 letters, digits, `-` or `_`. Codes aren't case sensitive, so `launch20` and `LAUNCH20` are the same code. Each code can be used once per school.
- **Discount**: a **Percentage** (1 to 100) or a **Fixed amount** in your school's currency. A fixed amount never takes a price below zero.

</Step>

<Step>

### Choose what it applies to

**Every paid plan** covers all products and communities, including ones you add later. **Chosen products, communities or plans** limits the code to what you tick. Ticking a product or community covers all its plans; untick it to pick single plans instead.

Codes never apply to free plans.

</Step>

<Step>

### Choose which payments are discounted

This matters for subscriptions and EMI / installment plans:

| Option | What the learner gets |
| --- | --- |
| First payment only | The first payment is discounted; later payments are full price. |
| A number of payments | The first few payments are discounted, for example 3 months of a monthly subscription. |
| Every payment | Every payment of the plan is discounted, for as long as it runs. |

One-time plans have a single payment, so the discount always applies to it.

</Step>

<Step>

### Add limits (optional)

- **Starts** and **Ends**: the code only works between these times.
- **Total uses**: how many purchases can use the code. A use counts once the purchase is paid, so a checkout someone abandons doesn't use one up. If several learners are paying with the code's last use at the same moment, each of them still gets the discount, so the count can go slightly over the limit.
- **Uses per learner**: how many times one learner can use it.

Leave a field empty for no limit, then select **Create code**.

</Step>

</Steps>

A use counts only once a payment succeeds (or, for a 100% discount, once the learner gets access), so abandoned checkouts don't use up a code.

## Share a link that applies the code

Select the copy button next to a code to copy a link such as `https://your-school.com/checkout?coupon=LAUNCH20`. You can also add `?coupon=LAUNCH20` to the address of any page on your site, such as a product's sales page.

Anyone who opens the link has the code applied automatically when they check out within 30 days. They can still remove it or type a different code.

## What learners see

The order summary on the checkout page has a **Discount code** field. Once a code is applied, learners see the original price, the discount and the price they pay. For a subscription or payment plan, the summary also says which payments are discounted and what later payments cost.

If a code can't be used, the field explains why: the code doesn't exist, hasn't started, has expired, has been used up, the learner has already used it, it doesn't apply to the chosen plan, or it leaves less to pay than your payment provider can charge (a code that makes the price zero is fine).

A code that takes the whole price off gives the learner access straight away, without a payment.

A code can't be combined with a [free trial](/docs/sales/free-trials). While the learner can still start the plan's trial, the field says "This code can't be used with a free trial." A learner who has already used their trial pays the normal price and can use a code.

When the learner also adds an [order bump](/docs/products/payment-plans#offer-an-add-on-at-checkout-order-bump), the code discounts only the plan, not the add-on. A code that takes the whole price off the plan still leaves the add-on to pay for, so the learner goes through payment for it.

## Codes and payment providers

| | Stripe | Razorpay |
| --- | --- | --- |
| One-time plans | Yes | Yes |
| Subscriptions and EMI / installments, every payment | Yes | Yes |
| Subscriptions and EMI / installments, first payment or a number of payments | Yes | No |

With Razorpay, a code that discounts only some payments is refused at checkout for subscriptions and payment plans. Choose **Every payment** for codes your learners use on those plans.

## Track a code

The **Discount codes** page lists each code with its status (**Active**, **Scheduled**, **Expired**, **Used up** or **Disabled**), how many times it has been used, the revenue from purchases that used it (minus refunds) and the total discount given.

Payments and invoices keep the code and the amount it took off, so you can see them on a purchase later, even if you delete the code.

## Turn off or delete a code

To stop a code but keep its numbers, edit it and untick **Learners can use this code**. Deleting a code removes it and its use count. Past payments and invoices keep the code's name and discount.

## Who can manage codes

| You want to | You need |
| --- | --- |
| See codes and their numbers | `commerce:read` |
| Create, edit and delete codes | `commerce:manage` |

Codes can also be managed with the [REST API](/docs/developers) and by [AI assistants](/docs/settings/ai-assistants) over MCP.
