---
title: Points, leaderboard and challenges
description: Reward members for taking part with points, a weekly, monthly and all-time leaderboard, streaks of active days and time-boxed challenges.
nav_order: 87
---

Points, the leaderboard, streaks and challenges give members a reason to come back and take part. They are off until you turn them on.

## Turn points on

1. Open the community and go to its **Details** tab.
2. In **Points and leaderboard**, turn on **Turn on points and the leaderboard**.

Members then see their streak, points and this week's top members on **Home**, and a **Leaderboard** entry in the sidebar.

Turning it off hides all of this from members. The points they earned are kept and show again when you turn it back on. Nothing earned while it is off counts.

## What earns points

| Activity | Points by default |
| --- | --- |
| Starting a post | 5 |
| A comment or reply | 2 |
| A reaction from someone else to the member's post, comment or reply | 1 |
| Voting in someone else's poll | 1 |
| Saying "going" to a community event | 2 |
| Completing a challenge | The challenge's bonus points |

Change any value under **Points for each activity** (0 to 100) and click **Save points**. New values apply from then on; points already earned keep the value they had.

Some rules keep the board fair:

- Reacting to your own content, and voting in your own poll, earn nothing.
- **Most points from reactions a day** caps what a member gets from reactions in one day (20 by default), so a few friends can't push someone to the top.
- Changing a poll vote doesn't earn the vote again.
- Points are taken back when what earned them goes: a deleted or removed post or comment (with the reactions and poll votes on it, and the comments under a post), a removed reaction, a withdrawn poll vote, or an RSVP changed to "not going". If a report is rejected and the content comes back, its author gets the points for it again.

Days are counted in your school's [time zone](/docs/settings/time-zone), or UTC if you haven't set one.

Every award and every take-back is kept as its own record, so a member's points always add up from their history.

## The leaderboard

Members see the leaderboard for **This week** (from Monday), **This month** or **All time**, with their own rank. Members with the same points share a rank.

Only active members who aren't muted are ranked. Banned, suspended and removed members drop off, and come back with their points if they return.

Members show by name and photo only when you've turned on the [member directory](/docs/communities/member-directory) and they chose to show in it. Everyone else keeps their place as **Hidden member**. Members always see themselves.

Your team can read the leaderboard, with every member named, through the API (`GET /v1/communities/{communityId}/leaderboard`).

## Streaks

A member's streak is the number of days in a row they posted, commented or reacted. It shows on **Home** and the **Leaderboard** page, with their longest streak. A streak stays alive until a whole day passes without activity, so it doesn't reset in the morning before they've had a chance to post.

## Challenges

A challenge is a goal with a start and an end, such as "Share three wins this week".

1. In **Challenges** on the **Details** tab, click **New challenge**.
2. Give it a title and, if you like, a description.
3. Pick when it starts and ends.
4. Set the goal: a number of **Posts** or **Comments** (replies count as comments), in **Any space** or one space.
5. Optionally, set **Bonus points** awarded to each member who reaches the goal.
6. Click **Create challenge**.

Members see running and upcoming challenges on **Home** and the **Leaderboard** page, and click **Join**. Posts and comments since the challenge started count, even from before they joined, and deleted ones don't. When a member reaches the goal, the challenge shows **Completed**, they get any bonus points and a notification. A completed challenge stays completed. Members can leave a challenge they haven't completed; nobody can join one that has ended.

The list shows each challenge's status and how many members joined and completed it. Edit a challenge to change its dates, goal, space or bonus; members who already completed it keep their completion and bonus. Deleting a challenge removes it and who joined it, but not bonus points already awarded.

Members see challenges only while points are on, but you can prepare them beforehand.

## Members' data

A member's points history and the challenges they joined are part of their [data export](/docs/learners/export-learner-data) and are deleted with their account. When a member is erased, the points others earned from their reactions and from votes in their polls are taken back.
