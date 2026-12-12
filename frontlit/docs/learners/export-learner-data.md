---
title: Export a learner's data
description: Download everything your school holds about one learner, in a machine-readable zip, to answer a data access or portability request, and see what is and is not in it.
nav_order: 127
---

Data protection laws such as the GDPR give people the right to ask what a school holds about them, and to receive it in a format they can reuse. When a learner asks, you can download all of it from their contact page as one zip file.

Learners can also download the same zip themselves, from **Download data** under **Your data** on the **Profile** tab of their account. See [Learner account](/docs/learners/account). They can do this up to five times an hour.

## Before you start

- You need the `contacts:export` permission. It is separate from `contacts:read`, because the export gathers far more than the contact page shows. Only the owner and people with Full access have it by default. See [Permissions](/docs/settings/permissions).
- Check that the request comes from the learner. Send the file to the email address on the contact, not to one the requester gives you.

## Export the data

<Steps>

<Step>

### Open the contact

Go to **Contacts** and click the learner.

</Step>

<Step>

### Click Export data

In the **Export data** card, click **Export data**. Your browser downloads a file named `learner-data-<contact id>-<date>.zip`.

</Step>

</Steps>

Every export is recorded in the school's audit log as **Contact data exported**, with who did it and the contact's opaque id. The log holds no name or email address. When learners download their own data, the event is recorded the same way, with the learner as the actor.

## What is in the zip

- `data.json` is the complete export: the profile, every list and notes about anything left out.
- One `.csv` file per list that has rows, for spreadsheets, for example `payments.csv` or `communityPosts.csv`.
- `README.txt` explains the format.

Dates are in ISO 8601 (UTC). Amounts are in the currency's smallest unit, such as cents. In the CSV files, text that begins with `=`, `+`, `-` or `@` has a leading apostrophe so a spreadsheet does not run it as a formula; `data.json` has the exact text.

| List | What it holds |
| --- | --- |
| Profile (in `data.json`) | Name, email address, bio, headline, location, profile links, profile photo, status, sign-up date and source, marketing subscription, tags and custom fields, the history of subscribing and unsubscribing, and when they last asked for their account to be deleted. |
| `memberships` | Access to each product and to the community, with plan, status, role and dates. |
| `orders`, `payments`, `invoices`, `subscriptions`, `refunds`, `checkoutSessions` | Purchases, with amounts, dates and statuses. No card details and no payment links. |
| `lessonProgress`, `quizResults`, `scorm`, `certificates`, `downloads`, `dripEmails` | Lessons started and completed, the result of each quiz attempt with the IDs of the options chosen, SCORM data, certificates, download requests and the emails that unlocked course sections. |
| `communityPosts`, `communityComments`, `communityReactions`, `communityPollVotes`, `communityReports`, `communityPostSubscriptions`, `savedPosts`, `communityMentions`, `spaceFollows`, `spaceUnfollows`, `feedVisits` | What the learner posted (with any poll they added), commented, reacted to, voted for in polls, reported, follows (and the spaces they stopped following), subscribed to and saved, the posts and comments they were @mentioned in, and when they last opened each feed. Other people's votes are never included. |
| `directMessageConversations`, `directMessages`, `memberBlocks` | The learner's [direct message](/docs/communities/direct-messages) conversations, with whom and when they last read each one, the messages they sent (and whether a moderator removed one), and the members they blocked. Messages the other person sent are never included. |
| `communityPoints`, `communityChallenges` | Every point the learner earned or had taken back (what for, how many, the day and whether it was a take-back), and the challenges they joined, with when they joined and completed each. |
| `communityProfiles` | Whether the learner shows in the community's member directory, and their answers to its profile fields, one row per answer. |
| `notifications`, `notificationPreferences`, `notificationSettings`, `notificationDigest` | Which notifications they got and when, how they chose to receive them, and which ones went out in a daily digest email. |
| `uploads` | Name, type, size, date and link of each file they uploaded. |
| `marketingConsent` | Each time they opted in to or out of marketing email: where and when it happened, who made the change, the wording they agreed to, their IP address and browser, and whether they confirmed by email. The same records appear as the consent history in the profile. |
| `emails`, `marketingEmails`, `marketingEvents` | Emails sent to them: the subject, kind, status and time of those sent through CourseLit, the broadcasts and sequences your mailing list sent them, and the events recorded for them there. |
| `loginMethods`, `signInSessions`, `ssoIdentities`, `ssoSignInEvents` | How they sign in and when they signed in. |
| `cookieConsents` | Each choice they made in your website's [cookie banner](/docs/website/cookie-consent): when, the categories they accepted, how, the wording the banner showed, their IP address with the last part removed, and their browser. |
| `activity` | A timeline of their actions, such as joining or completing a lesson. |
| `teamRole`, `teamNotificationPreferences`, `teamInvitations`, `blogPosts` | Only for people who are also on your team: their role, notification settings, invitations to join, and blog posts they wrote. |

## What is not in it

- **Other people's data.** A reply to the learner's comment is not included, only the id of the comment it answers. Other learners' names and emails never appear. The text of notifications is left out because it can name other people.
- **Secrets.** No sign-in codes or session tokens, no password data, no API keys, and no payment links or provider credentials. The text of emails is left out too, because some contain one-time sign-in codes.
- **Files.** The zip lists each upload with a link but does not contain the files. For a private file, send it from your media library.
- **Answers to old quiz attempts.** Attempts made before CourseLit kept quiz answers have only their result (passed, score, pass mark). A note in `data.json` (`notices`) says so.
- **Raw provider records.** The payment provider keeps its own records of the payments, in your provider account. Your school's records of them are in the export.
- **Anything the mailing service could not provide.** If your mailing service is not connected or does not answer, the profile has no subscription status or tags, and the email history and consent records are missing. A note in `data.json` (`notices`) says so. Try the export again later.
- **Very long lists.** A list is cut at 50,000 rows and a note says so.

## Use the API or an assistant

The same export is available as the `exportContactData` operation, `POST /v1/contacts/{contactId}/data-export`, with `{ "format": "json" }` (the default, the whole export as JSON) or `{ "format": "zip" }` (the zip, base64 encoded). The API key needs `contacts:export`. Over MCP it is the `export_contact_data` tool, which asks for confirmation because it returns personal data. See [Permissions and scopes](/docs/developers/permissions-and-scopes).

## Related pages

- [Contacts and learners](/docs/learners/manage-learners)
- [Correct a learner's data](/docs/learners/correct-learner-data)
- [Delete a learner](/docs/learners/delete-learner)
