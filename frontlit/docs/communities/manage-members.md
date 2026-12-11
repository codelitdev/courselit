---
title: Manage members
description: Approve or reject join requests, invite people, change member roles and remove members from your community.
nav_order: 50
---

The **Members** tab lists everyone who has joined, asked to join or been removed from your community. You need the `communities:write` permission to see it.

A number on the tab shows how many join requests are waiting for you. When there are more than one page of them, it reads like "10+".

## Read the member list

Use the filter above the list to switch between **All**, **Waiting**, **Active**, **Rejected** and **Banned** members. **On trial** shows only members in a [free trial](/docs/sales/free-trials). A member in a trial has a **Trial** badge with the end date under their status, such as "Trial · ends 16 Dec", and a member whose trial turned into a paid subscription shows "Converted from trial" under their plan. To find someone, type part of their name or email in the search box and click **Search**; the search works together with the filter. **Load more members** shows the next page.

| Column | What it shows |
| --- | --- |
| Member | Name and email. For a waiting request, also the answer to "Why they want to join". For a rejected member, the reason you gave. When the member filled in a profile, also their headline, an **In directory** badge if they show in the [member directory](/docs/communities/member-directory), and **View profile**, which opens their location, bio, links and answers to your profile fields. |
| Plan | The plan they joined on. For paid recurring plans, the payment method and a short subscription ID, with a button to copy the full ID. Shows **Archived plan** if you archived it since. |
| Status | **Active**, **Waiting**, **Rejected**, **Payment failed**, **Expired**, **Paused**, **Banned** or **Suspended until** a date. A muted member also shows **Muted**. See [Membership statuses](/docs/learners/membership-status). |
| Role | **Owner**, **Moderator** or **Member**. |
| Joined | How long ago they joined. |
| Last seen | When they last signed in to your school, or last posted or commented in the community, whichever is later. |
| Posts | How many posts they have in the community, not counting deleted ones. |
| Total paid | What they have paid for the community, minus refunds. |

## Export the member list

Click **Export CSV** to download the list as a spreadsheet file with each member's name, email, status, role, plan, joined date, last seen, posts and total paid. The export uses the filter and search you have applied, and holds up to 10,000 members.

## Act on several members at once

Tick the box next to each member you want, or the box in the header to pick everyone on the page. The list shows 50 members at a time. When more members match your filter or search than are on the page, the bar offers **Select all N members matching this filter**, which selects every one of them, including those you have not loaded. A bar above the list shows how many are selected and what you can do with them:

- **Approve** lets in the selected waiting requests. Requests whose payment is not completed are skipped.
- **Reject** turns down the selected waiting requests. Paid requests are refunded.
- **Remove** takes the selected active members out, and cancels their community subscriptions.

**Reject** and **Remove** ask for one reason, which is shared with everyone you selected. Each member is handled exactly as if you had acted on them alone. Large selections are handled in batches, and the bar shows the progress. If some cannot be changed, the others still are, and a message says how many succeeded, how many failed and how many were skipped.

## Approve or reject a request

Requests appear only when **Who gets in** is set to **Only people I approve**, on free and paid plans alike. See [Community details](/docs/communities/details).

On a paid plan the learner pays first and then waits for you:

- A request that has paid shows a **Paid** badge. Rejecting it refunds the payment in full through your payment provider and cancels any subscription; the button reads **Reject and refund**.
- A request whose checkout was never finished shows **Payment not completed** and has no **Approve** button, so nobody gets in without paying. If the learner pays later, it turns into an ordinary paid request. You can still reject it, and nothing is refunded because nothing was paid.
- If a learner pays after you rejected their request, the payment is refunded automatically and they stay rejected.
- Learners can withdraw a request while it waits. A paid request they withdraw is refunded and its subscription cancelled.

When there are waiting requests, a banner says how many people are waiting, with a **Show requests** button.

- To let someone in, click **Approve**. They become **Active**, and any products included in their plan are granted to them.
- To turn someone down, click **Reject**, write a reason in the **Reason** field and click **Reject request**. A reason is required.

## Invite someone

Community invites share a limit with team and product invites: 50 a school in any rolling 24 hours. Past it, you see "You've sent 50 invites in the last 24 hours, the most a school can send. Try again tomorrow."

Click **Invite** above the list. The button is disabled until the community is live and has at least one active plan.

1. Enter their **Email**, an optional **Name** and choose a **Plan**.
2. Click **Send invite**.

The person joins right away on the plan you chose, together with its included products, and no payment is taken. They get an email, "You're invited to" followed by the community's name, with a **Go to the community** button. If you wrote a [welcome message](/docs/communities/details#welcome-new-members), it is part of this email, and they don't get a separate welcome email. An invite counts as approval, so it works even when you approve members manually.

## Change a role

For an active member, use the **Role** menu to choose:

| Role | What the member can do |
| --- | --- |
| Member | Take part in the spaces they can access: post, comment, react and report. |
| Moderator | Everything a member can, plus pin posts, turn comments off on a post, and delete other members' posts and comments. |

The **Owner** role belongs to the school owner and cannot be changed. You cannot change your own membership, and you cannot demote or remove the last moderator.

## Remove a member

Click **Remove** next to an active member, write a **Reason** and click **Remove member**. A reason is required and is kept with the membership.

The member loses access right away. If they are paying for a community subscription, it is cancelled with the payment provider first, so they are not charged again. If the provider cannot be reached, nothing changes and you can try again. Products that were included in their plan expire with the membership.

Rejected and removed members appear under **Rejected**. Click **Let back in** to reactivate them.

## Ban, suspend or mute a member

The actions menu (three dots) next to a member lets you ban, suspend or mute them, remove everything they wrote, and see their moderation history. See [Moderate your community](/docs/communities/moderation#ban-suspend-or-mute-a-member).

A banned or suspended member can't be removed or let back in from the **Status** controls until you lift the ban. Their subscription, if any, keeps renewing: cancel it with your payment provider.

## Good to know

- Members can also leave on their own. See [What members see](/docs/communities/member-experience).
- If you take the community offline, members cannot get in until you bring it back. See [Take the community offline](/docs/communities/take-offline).
