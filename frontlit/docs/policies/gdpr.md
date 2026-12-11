---
title: GDPR and privacy
description: How CourseLit helps your school meet the GDPR, from the data processing agreement and where data is stored to handling learners' requests about their data.
nav_order: 40
---

If your school has learners in the European Union, the United Kingdom or Switzerland, data protection laws such as the GDPR apply to the personal data you collect about them. This page explains who is responsible for what, and which CourseLit features help you meet your obligations.

<Callout type="info" title="Not legal advice">

This page explains how CourseLit works. It isn't legal advice. Your school is responsible for its own compliance.

</Callout>

## Who is responsible for what

- **Your school is the controller** of your learners' data. You decide what you collect, why, and what you tell learners in your own privacy policy.
- **CodeLit is your processor.** CodeLit runs hosted CourseLit and processes your learners' data only to provide the service to you, under our [Data Processing Agreement](/dpa) (DPA).
- **For your own account**, such as your name, email address and billing details, CodeLit is the controller. Our [privacy policy](/privacy) covers that.

Self-hosted CourseLit is different: you run the servers, so CodeLit never receives your data and there's no DPA.

## The Data Processing Agreement

The GDPR requires a contract between you and any processor you use. Our [Data Processing Agreement](/dpa) covers:

- what data we process and why;
- the security measures we keep;
- the subprocessors we use, and 30 days' notice before we add a new one;
- notifying you of a personal data breach within 48 hours;
- deleting your data within 30 days after you close your account;
- the Standard Contractual Clauses for transfers out of the EU, the UK and Switzerland.

The DPA applies automatically to every school on courselit.app. To get a countersigned copy, email [hi@codelit.dev](mailto:hi@codelit.dev).

## Where your data is stored

- **Your school, its learners and backups:** Amazon Web Services, US East region.
- **Uploaded files:** Amazon Web Services, US East region.
- **Email delivery:** Amazon SES, Asia Pacific (Singapore) region.
- **Error tracking and product analytics for your team:** PostHog, United States. Learner data isn't sent to it.

CodeLit is based in India. We don't offer hosting in the EU at the moment. Transfers from the EU, the UK and Switzerland are covered by the Standard Contractual Clauses in the DPA. The [security page](/security#where-data-is-stored) lists every location.

Your payment provider, such as Stripe or Razorpay, processes payments under its own agreement with you, so it isn't our subprocessor.

## How long operational data is kept

CourseLit deletes records it only needs for a while. Posts, comments, purchases, invoices, points and the audit log aren't affected.

- **In-app notifications:** read notifications are deleted after 90 days, and every notification after a year.
- **Daily digest entries:** deleted 30 days after the digest email went out.
- **Email and background job records:** deleted 30 days after the job finished.
- **Rate-limit and email-cap counters:** deleted after 7 days.
- **Expired sign-in codes, sign-in links, sessions and download links:** deleted 7 days after they expired.

## Handling learners' requests

Learners can ask you for a copy of their data, or to correct or delete it. You answer these requests; we give you the tools.

- **See a copy or take it elsewhere:** learners can download everything CourseLit holds about them from **Your data** in their account, as a zip with a JSON file and a spreadsheet for each list. You can export the same file from their contact page. See [Export a learner's data](/docs/learners/export-learner-data).
- **Correct:** learners can edit their own profile, and you can correct the rest. See [Correct a learner's data](/docs/learners/correct-learner-data).
- **Delete:** learners can ask for deletion from **Your data** in their account, and you're notified. Removing a contact erases their personal data from CourseLit and from email, and keeps their payment records without personal data for tax purposes. See [Delete a learner](/docs/learners/delete-learner).
- **Stop marketing email:** every marketing email has an unsubscribe link, and you can unsubscribe a contact yourself. See [Contacts and learners](/docs/learners/manage-learners).

If a learner contacts us directly about your school's data, we pass the request to you.

## Cookies

CourseLit's storefront uses only the cookies and browser storage it needs to sign learners in and to remember their choices, such as light or dark mode. It doesn't use advertising or analytics cookies, so CourseLit itself adds nothing that needs a cookie consent banner.

If you add your own scripts to your website, such as an analytics tool or an advertising pixel, the [cookie consent banner](/docs/website/cookie-consent) asks visitors before they run. It's on by default, and it shows only when a script needs consent.

- You choose a category for each script: **Necessary**, **Preferences**, **Analytics** or **Marketing**. A script waits until the visitor accepts its category. Mark a script **Necessary** only if your site can't work without it.
- The visitor's choice is kept in a cookie for 182 days. They're asked again when the banner's content changes, and can change their choice from the **Cookie settings** link in your footer.
- Each choice is logged with a random consent ID, the categories accepted, the banner's wording, the IP address with the last part removed and the browser. Entries are deleted after 12 months.
- When a visitor signs in, their choices are linked to their contact. They're in the learner's data export, and stay as anonymous entries when you delete the learner.

If you turn the banner off, your scripts run as soon as a page loads, and you're responsible for any consent they need.

## Marketing email consent

- Sign-up forms never pre-check the box for marketing email. Learners opt in themselves.
- You can turn on [double opt-in](/docs/marketing/marketing-settings#double-opt-in-for-newsletter-signups) for newsletter signups on your website. People are then subscribed only after they confirm from an email, and the record shows that they confirmed by email.
- Signing in, buying or being invited doesn't subscribe anyone to marketing email.
- Each opt-in and opt-out is recorded with where and when it happened, the wording shown and, for changes the person made, their IP address and browser. Admins see this on the contact's page and it is in the learner's data export. See [Subscriptions and unsubscribing](/docs/marketing/subscriptions-and-unsubscribing#consent-records).
- Every marketing email includes an unsubscribe link, and unsubscribed and bounced addresses aren't emailed again.
- Sign-in codes, receipts and other transactional emails are sent regardless of marketing consent, because the learner needs them to use your school.

## Security

Data is encrypted in transit and at rest, each school's data is kept separate, and access to production is limited to authorised CodeLit administrators with multi-factor authentication. See our [security page](/security) for details. To report a vulnerability, email [support@courselit.app](mailto:support@courselit.app).

## Related pages

- [Export a learner's data](/docs/learners/export-learner-data)
- [Delete a learner](/docs/learners/delete-learner)
- [Correct a learner's data](/docs/learners/correct-learner-data)
- [Cookie consent banner](/docs/website/cookie-consent)
- [Acceptable use policy](/docs/policies/acceptable-use-policy)
