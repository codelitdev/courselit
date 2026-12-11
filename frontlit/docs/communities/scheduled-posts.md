---
title: Drafts and scheduled posts
description: Write community posts ahead of time, keep them as drafts, schedule them for a set date and time, or repeat them every week.
nav_order: 65
---

Plan your community's content ahead instead of being online when it goes out. Write a post now, keep it as a draft until it is ready, or schedule it for a set date and time, such as a weekly prompt every Monday at 9:00.

Drafts and scheduled posts are visible only to your team. Members don't see them in any feed, they don't show up in search, and nobody is notified until the post is published. Then it goes out like any other post: members following the space are notified (or get it in their daily digest), people you @mention are told, and it appears in the space and on everyone's **Home** feed.

Open **Community** and then the **Posts** tab. You need the `communities:moderate` permission. The list shows scheduled posts first, soonest first, then drafts. Filter it with **All**, **Scheduled** and **Drafts**.

## Write a post

1. Click **New post**.
2. Pick the **Space** to post in, add a **Title** and write the post. Images work as in any post.
   To ask members to vote, click **Add a poll** and fill in the options. **Voting lasts** sets how many days the poll stays open after the post is published (1 to 90); leave it empty to keep it open until you end it. A weekly post gets a fresh poll each week.
3. Under **When**, choose:
   - **Keep as a draft** to save it without publishing. A draft can be saved half-written.
   - **Schedule** to publish it later. Pick the **Date and time** and the **Time zone** you mean it in. The time zone starts as your [school's time zone](/docs/settings/time-zone), or your computer's when the school has none.
4. Click **Save draft** or **Schedule**.

A scheduled post needs a title and some text. The time must be in the future.

## Repeat a post every week

When you schedule a post, tick **Repeat every week at this time**. After each publish the post is scheduled again a week later, at the same local time in its time zone, so 9:00 stays 9:00 when the clocks change. It keeps repeating until you delete it or switch it back to a draft.

Each week publishes a new copy of the post. Edit it in the **Posts** tab to change what the next one says.

## Publish now

Click the send icon on a post in the list, or **Publish now** in the composer, and confirm. The post goes out right away as the team member who wrote it. A draft or one-off scheduled post then leaves the list; a weekly post stays scheduled for its next time.

## Edit, unschedule or delete

- Click the pencil icon to change the space, title, text or schedule. A scheduled post keeps its schedule unless you change it.
- To stop a schedule but keep the post, edit it, choose **Keep as a draft** and save.
- Click the bin icon to delete a draft or scheduled post. Posts it already published stay in the community.

## When a scheduled post can't go out

Scheduled posts are published within about a minute of their time. If one can't be published, it goes back to being a draft and the list says why:

- **Its space was deleted.** Pick another space and schedule it again. When you delete a space and move its posts to another space, its drafts and scheduled posts move with them.
- **The team member it posts as left the team.** Publish it yourself.
- **It had no title or text.**

## Use the API

The drafts endpoints live under `/v1/community-post-drafts`:

| Operation | Endpoint | Tool for AI assistants |
| --- | --- | --- |
| List | `GET /v1/community-post-drafts` (`?status=draft` or `scheduled`) | `list_community_post_drafts` |
| Create | `POST /v1/community-post-drafts` | `create_community_post_draft` |
| Read | `GET /v1/community-post-drafts/{draftId}` | `get_community_post_draft` |
| Edit | `PATCH /v1/community-post-drafts/{draftId}` | `update_community_post_draft` |
| Delete | `DELETE /v1/community-post-drafts/{draftId}` | `delete_community_post_draft` |
| Schedule | `POST /v1/community-post-drafts/{draftId}/schedule` with `scheduledAt`, `timeZone` and `repeat` (`none` or `weekly`) | `schedule_community_post_draft` |
| Unschedule | `POST /v1/community-post-drafts/{draftId}/unschedule` | `unschedule_community_post_draft` |
| Publish now | `POST /v1/community-post-drafts/{draftId}/publish` | `publish_community_post_draft` |

They need `communities:moderate`, or `products:write` for a course's discussion space, the same as [posting in a space](/docs/communities/spaces). Scheduling and publishing notify members, so AI assistants ask you to confirm first.
