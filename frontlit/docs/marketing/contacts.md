---
title: Find and segment contacts
description: Browse your contacts, narrow them down with filters and save useful filters as segments.
nav_order: 20
---

The **Contacts** screen lists everyone in your school's audience: learners, people who bought something, and people who only signed up for your newsletter. Open it from **Contacts** in the sidebar. You need the `contacts:read` permission.

## Read the list

Contacts are listed 50 per page with **Previous** and **Next** buttons. Each row shows the contact's name and email, and these labels:

| Label | Meaning |
| --- | --- |
| Subscribed or Not subscribed | Whether they receive your marketing emails. |
| Learner | They have an account on your school and can sign in. |
| Suspended | They have an account but their portal access is turned off. |
| Newsletter only | They gave you their email but have no learner account. |

Below the name you can see the contact's tags, or **No tags**, and the date they joined. Click a row to open the contact. See [Contact details](/docs/marketing/contact-details).

New contacts appear on their own when someone registers, gets access to a product or signs up through a newsletter form. To bring in people you already have, import them from a CSV file, as described below.

## Import contacts from a CSV file

Click **Import** at the top of the Contacts screen to add contacts from a CSV file, such as an export from beehiiv, Mailchimp, Substack or Kit. You need the `contacts:write` permission.

<Steps>

<Step>

### Choose the file

The first row must name the columns, and one column has to hold the email address.

</Step>

<Step>

### Check the columns

Each column is matched to a field: email, name, first and last name, tags, subscription status, signup date or opt-in date. Columns that don't match become custom fields. Change any match, or choose **Don't import**. Exactly one column must be the email.

If the file has no status column, choose the status of everyone in it. Mailchimp exports one file per status, so import its unsubscribed and cleaned files with the matching status.

</Step>

<Step>

### Choose the options

- **Add tags to every contact**: for example `imported-2026-12`, so you can find this import later.
- **Import contacts who never confirmed**: people marked Pending or Needs approval are skipped unless you tick this. Ticked, they are imported unsubscribed and tagged `pending`.
- **These people agreed to receive marketing email from us**: required when anyone would be imported as subscribed. It's kept in each contact's consent history.

</Step>

<Step>

### Import

Keep the window open while the contacts are imported. The summary shows how many contacts were created, updated, unchanged, suppressed and skipped, and lists each skipped line with the reason.

</Step>

</Steps>

Contacts are matched by email, so importing the same file again updates them instead of adding duplicates. An import never re-subscribes anyone: unsubscribed people stay unsubscribed, and bounced or spam-complaint contacts are suppressed so they aren't emailed. Contacts who are being deleted are skipped.

## Filter contacts

The filter bar above the list narrows the contacts. Add one or more filters and the list, together with the count next to it, updates after a short pause. If you add several, choose whether contacts must match any or all of them.

| Filter | Conditions |
| --- | --- |
| Email | is exactly, contains, does not contain |
| Tag | has, does not have |
| Subscription | is Subscribed, is Not subscribed |
| Product | has access to, does not have access to a product you choose |
| Community | is a member, is not a member |
| Last active | before, after, on a date |
| Signed up | before, after, on a date |
| Permission | has, does not have a team permission |

For **Tag**, search the list of your tags by any part of the name and pick one. Each filter holds one tag; add another filter to use several.

If no contact matches, the list says **No matching contacts** and offers **Clear filters**.

## Save a segment

A segment is a saved filter you can reuse.

<Steps>

<Step>

### Build the filter

Add the filters you want, so the count shows the right people.

</Step>

<Step>

### Save it as a segment

Choose to save a new segment, give it a name and save. The segment is selected right away.

</Step>

<Step>

### Use it again

Open the **Segments** menu on the filter bar and pick the segment to apply its filters. You can delete a segment from the same menu. Deleting a segment doesn't delete any contacts.

</Step>

</Steps>

Saving and deleting segments needs the `contacts:write` permission.

Segments are for you to find people quickly. When you send a broadcast or build a sequence, you set the audience with the same filters on that screen. See [Broadcasts](/docs/marketing/broadcasts).

## Manage tags

Click **Manage tags** at the top of the Contacts screen to rename or delete tags. See [Tags](/docs/marketing/tags).
