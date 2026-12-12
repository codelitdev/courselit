---
title: Marketing settings
description: Add the mailing address that every marketing email needs, turn on double opt-in for newsletter signups, and learn what the delivery notice means.
nav_order: 100
---

Anti-spam law requires a postal address in every marketing email. CourseLit asks for it the first time you open **Marketing**.

## Get ready to send email

Until your school has a mailing address, **Broadcasts**, **Sequences**, **Templates** and **Settings** under **Marketing** show a **Get ready to send email** screen instead of their content.

<Steps>

<Step>

### Enter your address

Fill in **Street address**, **Address line 2** (optional), **City**, **State or region** (optional), **Postal code** and **Country**. A PO box or business address works too, if you'd rather not share your home address.

The preview beside the form, **Where your address appears**, is a marketing email rendered exactly as it is sent, so its footer shows your address the way recipients will see it: one part per line, then the **View in browser** and **Unsubscribe** links.

</Step>

<Step>

### Save

Click **Save and continue**. The screen you opened appears. **Street address**, **City** and **Postal code** are required.

</Step>

</Steps>

## Change your mailing address

Open **Marketing** then **Settings** in the sidebar. The screen is titled **Mail settings**; its **Mail delivery** tab shows the same fields and preview, filled in with your saved address. Change what you need and click **Save**. **Mailing address saved.** confirms it. You need the `contacts:write` permission.

CourseLit puts this address in the footer of every marketing email through the `{{ address }}` merge tag.

<Callout type="warning" title="You can't send without it">

Until a mailing address is saved, broadcasts can't be sent and sequences can't be activated. The broadcast and sequence editors show an **Add mailing address** banner, and sending or activating opens a dialog with an **Open mail settings** button that brings you here.

</Callout>

## Double opt-in for newsletter signups

By default, anyone who submits a **Newsletter signup** block on your website is subscribed straight away. With double opt-in, they get an email with a confirmation link first and are subscribed only after they click it and press **Confirm subscription**. This keeps mistyped addresses, fake signups and spam traps off your list, which protects your sender reputation. Some countries' laws, such as Germany's, expect it.

To turn it on, open **Marketing** then **Settings**, go to the **Signups** tab and check **Double opt-in**. You need the `contacts:write` permission.

- The confirmation email is sent from your school, with your school's name, and its link opens a confirmation page on your own website. Nothing happens until the visitor presses **Confirm subscription** there, so email security scanners that open links can't subscribe anyone.
- The email and the confirmation page are in your [site language](/docs/website/site-language). A **Confirmation message** you wrote yourself in the block stays as you wrote it.
- The person's consent is recorded, marked as double opt-in, when they confirm: where they signed up, the text they saw, and the IP address and browser they confirmed from. It appears in the contact's [Consent history](/docs/marketing/contact-details#consent-history).
- You can't turn double opt-in on until your school can send email. The tab tells you if it can't.
- After signing up, visitors see the block's **Confirmation message** instead of its **Success message**. Change both in the block's settings in the page editor.
- The link is valid for three days. Someone who doesn't confirm is never subscribed and gets no marketing email.
- Someone who is already subscribed doesn't get another confirmation email, and no address gets more than two a day.
- A person who signs up appears in [Contacts](/docs/marketing/contacts) as **Newsletter only**, and shows as **Subscribed** once they confirm.

Double opt-in applies only to newsletter signup blocks. It doesn't change how learners subscribe from their account profile or how you subscribe a contact by hand.

## Email opt-in at checkout

Checkout, and the **Enroll** button of free courses, show an **Email me about other courses from** your school box. Choose how it shows in **Marketing** then **Settings**, on the **Signups** tab, under **Email opt-in at checkout**. You need the `school:write` permission.

| Option | What buyers see | Who is subscribed |
| --- | --- | --- |
| **Show it ticked** (default) | The box, already ticked | Every buyer who leaves it ticked |
| **Show it unticked** | The box, empty | Only buyers who tick it |
| **Don't show it** | No box | Nobody is subscribed at checkout |

The ticked box lets you email the people who bought from you about your other courses, which EU and UK rules allow for your own customers as long as they could say no when they bought and every email has an unsubscribe link. CourseLit adds that link to every marketing email. If your customers are elsewhere or you want explicit consent, show the box unticked.

Unticking the box never unsubscribes someone who opted in before. Each subscription is kept in the contact's [Consent history](/docs/marketing/contact-details#consent-history), with whether the box was shown ticked or unticked.

## The delivery notice

If your school's mailing service isn't set up, a banner reading "Your school's mailing service isn't set up" appears on the Settings screen and on the broadcasts, sequences and templates screens. It means:

- Purchase receipts, access emails and notifications are still delivered, but from CourseLit's default sender instead of your school.
- Broadcasts and sequences can't be sent until the mailing service is ready.

See [Subscriptions and unsubscribing](/docs/marketing/subscriptions-and-unsubscribing) for how subscriptions affect who receives your emails.
