---
title: Direct messages
description: Let community members talk one to one, privately, from their dashboard, and decide whom they may start a conversation with.
nav_order: 57
---

Direct messages let two people in your community have a private conversation from the learner dashboard. A member can write to another member or to someone on your team, and your team can write to any member. Direct messages are off until you turn them on.

## How privacy works

- **Only the two people can read a conversation.** You and your team do not see other people's conversations, not even as an admin.
- **Your team sees a message only when it is reported.** When a member reports a message, that one message appears under **Reports** with the reason. The rest of the conversation stays private. See [Moderate your community](/docs/communities/moderation).
- **No email addresses are shown.** A conversation shows the other person's name and photo, and a link to their profile when they show in the [member directory](/docs/communities/member-directory).

## Turn direct messages on

1. Open **Community** and stay on the **Details** tab.
2. In the **Direct messages** card, turn on **Allow direct messages**.

The change takes effect straight away. Turning the switch off hides **Messages** from every member's dashboard and stops all messages. Conversations are kept for when you turn it back on.

You need the `communities:write` permission to change these settings.

## Choose whom members can message

Once direct messages are on, **Members can message** decides who may start a conversation:

| Option | Who can start a conversation |
| --- | --- |
| Everyone in the community | Members can write to your team, and to any member who shows in the member directory. This is the default. |
| Only your team | Members can write only to people on your team. |

With either option:

- Your team can always start a conversation with any active member.
- Members can always reply to someone on your team who wrote to them.
- Members can only message active members. People whose request is waiting, who left or were removed, or whose membership expired, is paused or has a failed payment can't receive new messages.

## Who can't send messages

- A member who is [banned, suspended or muted](/docs/communities/moderation#ban-suspend-or-mute-a-member) can't send direct messages. A banned or suspended member can't open their messages at all until the ban ends.
- A member who leaves the community can still read their old conversations, but nobody can send new messages in them.
- When one person blocks the other, neither of them can send messages in that conversation until it is unblocked. The blocked person is not told.

## What members see

While direct messages are on, members have a **Messages** entry in the dashboard sidebar, with the number of conversations that have unread messages. It opens their conversations, newest first, with a preview of the last message.

To start a conversation, a member opens someone's profile from **Members** and clicks **Message**. The button appears only when they are allowed to message that person.

In a conversation, members write with the same editor as comments, without attachments. New messages show up while the page is open. From the actions menu (three dots), they can open the other person's profile, or **Block** and **Unblock** them. Each message they received has a **Report** button that sends it to your moderators with a reason.

## Notifications

A new message creates an in-app notification for the person it was sent to, and follows their notification settings, including the daily digest. To avoid a flood of emails, a burst of messages in the same conversation sends one notification. The next one goes out after the person reads the conversation, or after six hours. Members choose how they hear about messages under **Notifications**, with the **Direct messages** setting.

People on your team are told about messages sent to them through their admin notifications, which link to the conversation in the learner dashboard.

## Data export and deletion

A learner's [data export](/docs/learners/export-learner-data) includes their conversations, the messages they sent and the people they blocked. It never includes the other person's messages.

When you [delete a learner](/docs/learners/delete-learner), their conversations are deleted for both people, together with any reports about messages in them.
