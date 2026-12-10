---
title: Delete a learner
description: Remove a learner from your school, see exactly what is erased and what is kept for tax law, and what happens to their subscriptions and community posts.
nav_order: 130
---

You can delete a learner, for example when they ask you to remove their personal data. Deleting a learner is permanent.

Learners can ask for this from their account, with **Request deletion** under **Your data**. You and every team member with `contacts:delete` are then notified, and the learner's contact page shows a **Deletion requested** badge and, at the top, a banner with the date of the request and **Export data** and **Remove contact** buttons. Nothing is deleted until you remove the contact. If the learner cancels the request, you are notified and the badge and banner disappear. See [Learner account](/docs/learners/account#your-data).

To suspend a learner without deleting anything, turn off **Portal access** instead. See [Contacts and learners](/docs/learners/manage-learners).

## Before you start

- You need the `contacts:delete` permission.
- If the learner has asked for a copy of their data, export it before you delete them. See [Export a learner's data](/docs/learners/export-learner-data).
- You cannot delete the owner of the school. Transfer ownership first.
- If the learner has running subscriptions, CourseLit cancels them with your payment provider first. If the provider cannot be reached, nothing is deleted and you can try again later.

## Remove a contact

<Steps>

<Step>

### Open the contact

Go to **Contacts** and click the learner.

</Step>

<Step>

### Click Remove contact

In the **Danger zone** at the bottom of the page, click **Remove contact**.

</Step>

<Step>

### Confirm

The dialog **Remove this contact?** says that this starts a coordinated removal of the contact from the school, including their profile, learning records, tags and subscription settings, and that it cannot be undone. Click **Remove contact** to continue.

</Step>

</Steps>

You return to the **Contacts** list.

## What happens

Removal happens in two stages.

**Immediately**

- The learner is signed out everywhere and cannot sign in again.
- Their subscriptions, for products and for the community, are cancelled with the payment provider.
- They no longer receive your emails.

**A little later, in the background**

- The contact is deleted from your mailing list.
- Everything listed under **What is erased** is deleted.
- If anything fails along the way, CourseLit changes nothing and tries again, so you never end up with a half-removed learner.

## What is erased

- **Their profile.** Name, email address, bio, headline, location, links and profile photo, and their community profile: whether they show in the member directory and their answers to your profile fields.
- **Their login.** The sign-in record for their email address is deleted too, unless the same person still has an account at another school on the platform or is part of a school team. In that case only your school's account is deleted.
- **Their learning records.** Memberships, lesson progress, quiz results, certificates, download links, notifications and notification settings.
- **Their community activity.** Their reactions are deleted. Their comments are deleted. If other people replied to a comment, it stays as the placeholder "This comment was deleted" so the replies keep their context. A post nobody else commented on is deleted. If others commented on the post, the thread stays, with the title **Deleted post**, the text "This post was deleted" and no attachments.
- **Their direct messages.** Every [direct message](/docs/communities/direct-messages) conversation they were in is deleted for both people, with any reports about its messages, and so are the blocks they made or received.
- **Their uploads.** The files they uploaded, such as their profile photo and community attachments, are deleted from storage. Files you uploaded yourself are never touched.
- **Emails and records about them.** Queued and sent emails to them, their sign-in codes, the records used to limit how often they can request codes or upload files, and any pending team invitation to their address are deleted. Their name or email address is removed from your notifications, such as a sale alert, from queued staff emails and from the stored payment provider webhooks.
- **Their activity history.** Entries such as sign-ups and enrolments stay as anonymous counts, so your overview figures do not change, but they no longer say who did what.

## What is kept

- **Payments, invoices and subscriptions.** Tax law requires you to keep your sales records, so they stay, with their amounts and dates, and so does your revenue. They are detached from the person: they carry no name, email address or other personal data, and nothing links them to a contact any more. Invoices issued by your payment provider stay in your provider's account, which is yours to manage.
- **Other people's posts and comments.** Replies to the learner stay as their authors wrote them.
- **Security logs.** The audit log keeps an opaque identifier for the removed contact. It no longer maps to anyone.
- **Cookie banner choices.** The [consent log](/docs/website/cookie-consent#the-consent-log) keeps their entries as anonymous records, no longer linked to them: the random consent ID, the categories, the IP address with the last part removed and the browser. They are deleted 12 months after they were made.
- **Backups.** Database backups made before the removal still hold the learner's data until they age out, which takes at most 10 days. Backups are used only to restore the platform after a failure, and the removed data is not restored from them.

<Callout type="warning" title="This cannot be undone">

There is no way to restore a removed learner. If they come back, they are a new learner with no history and must be given access again.

</Callout>

## Related pages

- [Contacts and learners](/docs/learners/manage-learners)
- [Export a learner's data](/docs/learners/export-learner-data)
- [Membership statuses](/docs/learners/membership-status)
