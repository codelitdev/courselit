---
title: Subscriptions and unsubscribing
description: Understand who receives your marketing emails, how contacts opt in and out, and which emails are sent regardless.
nav_order: 90
---

Every contact has a marketing subscription: either **Subscribed** or **Not subscribed**. Only subscribed contacts receive your broadcasts and sequences. This page explains how contacts become subscribed and how they leave.

## What the subscription controls

- Broadcasts go only to subscribed contacts who match the audience. A broadcast can't be sent if no subscribed contact matches.
- Sequences admit only subscribed contacts who match the audience and don't match the exclude filters.
- Contacts who aren't subscribed don't get broadcasts or sequences, but they still receive sign-in codes and receipts.

You can see each contact's state as a badge on the [Contacts](/docs/marketing/contacts) screen and filter by it with the **Subscription** filter.

## How contacts become subscribed

| How | Result |
| --- | --- |
| A visitor submits a **Newsletter signup** block on your site | They become a contact and are subscribed. With [double opt-in](/docs/marketing/marketing-settings#double-opt-in-for-newsletter-signups) on, they are subscribed only after they click the link in the confirmation email. |
| A visitor claims a free product that asks for their email address | They become a contact and are subscribed. |
| A learner checks out, or enrolls in a free course, with **Email me about other courses from** your school ticked | They are subscribed, whether or not the payment goes through. By default the box starts ticked; you can [show it unticked or hide it](/docs/marketing/marketing-settings#email-opt-in-at-checkout). Unticking it doesn't change an existing subscription. |
| A learner turns on **Newsletter and marketing emails** in their account profile on your site | They are subscribed. |
| You turn on **Mailing subscription** on the contact's page | They are subscribed. |

Signing in, registering or being invited doesn't subscribe a contact by itself. These people are added as **Not subscribed** contacts until they opt in. Buyers who untick the box at checkout are added as **Not subscribed** too. Learners who sign in to check out have already proved they own their address, so the checkout box subscribes them without a confirmation email, even with double opt-in on.

By default the checkout box starts ticked because the people who buy from you are your customers. Data protection rules in the EU and UK let you email customers about your own similar courses, as long as they could say no when they bought (by unticking the box) and every email has an unsubscribe link, which CourseLit adds to every marketing email.

## Consent records

Each time a contact is subscribed or unsubscribed, CourseLit records how it happened:

- where it happened, such as the newsletter block, checkout or the learner's profile
- the wording the person saw, such as the block's title and button
- the time
- their IP address and browser, when they made the change themselves
- the admin, when an admin made the change

Unsubscribes from an email link and stops after a bounce or spam complaint are recorded too. You can see the records on the contact's page under [Consent history](/docs/marketing/contact-details#consent-history), and they are included in a learner's [data export](/docs/learners/export-learner-data).

<Callout type="note" title="Only email people who agreed">

Subscribe a contact by hand only when they have agreed to hear from you. Marketing laws in many countries, including the CAN-SPAM Act, require consent and a working way to opt out.

</Callout>

## How contacts unsubscribe

- Every marketing email has an unsubscribe link in its footer, from the managed footer block or the `{{ unsubscribe_link }}` merge tag. See [The email editor](/docs/marketing/email-editor#the-managed-footer).
- A learner can turn off **Newsletter and marketing emails** in their account profile. The page says that sign-in codes and receipts arrive either way.
- You can turn off **Mailing subscription** on the contact's page. See [Edit a contact](/docs/marketing/contact-details#account-status).

The contact then shows as **Not subscribed**. Their [consent history](/docs/marketing/contact-details#consent-history) tells someone who opted out apart from someone who never opted in.

## Emails that are always sent

Some emails are not marketing and are not affected by the subscription: sign-in codes, purchase receipts, access emails and notifications. These go out from your school's mailing service if it is set up, and from CourseLit's default sender if it is not. See [Marketing settings](/docs/marketing/marketing-settings).

## Your address in every email

Marketing emails must include your postal address. CourseLit adds it to the footer from your [mailing address setting](/docs/marketing/marketing-settings) and won't send a broadcast or activate a sequence until you have set it.
