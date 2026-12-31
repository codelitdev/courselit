---
title: Moderate your community
description: Review reported posts and comments, and ban, suspend or mute members who break your rules.
nav_order: 80
---

Members can report any post, comment or reply written by someone else. Reports collect on the **Reports** tab of the community screen, where you decide whether the content stays or goes. When a member keeps causing trouble, you can also [ban, suspend or mute them](#ban-suspend-or-mute-a-member).

A number on the tab shows how many reports are waiting for review. You need the `communities:moderate` permission to see the tab.

When a member reports something, you and everyone with `communities:moderate` get a notification, in the app and by email, according to the **Reported posts, comments and replies** setting on your [notification settings](/docs/settings/notifications) page.

## Review a report

The tab lists reports with a filter above them:

| Filter | Shows |
| --- | --- |
| To review | Reports nobody has handled yet. This is the default. |
| Removed | Reports where you removed the content. |
| Kept | Reports where you decided the content stays. |
| All | Everything. |

Each report shows:

- The type of content: **Post**, **Comment**, **Reply** or **Direct message**, and how long ago it was reported.
  For a direct message, you see only the reported message, never the rest of the conversation. See [Direct messages](/docs/communities/direct-messages).
- The reason the member gave, after **Reported for**.
- The author and the reported content, including its images, videos, attachments, YouTube videos and GIFs.

If the content has been deleted since, the report says that it is no longer available.

## Keep or remove the content

For a report in **To review**, choose one of:

- **Remove post**, **Remove comment** or **Remove reply**: the content is hidden from members right away. The report moves to **Removed**.
- **Keep post**, **Keep comment** or **Keep reply**: the content stays. A dialog titled **Keep this post?** asks you to note why it stays up. Enter the note and click **Keep it**. The note is stored with the report for your team, and the report moves to **Kept**.

The author is not told who reported their content.

If you change your mind, click **Review again** on a handled report to send it back to **To review**.

## Turn off comments on a post

An announcement, or a thread that is getting heated, can stay up without taking any more comments. On a report about a post, click **Turn off comments**. The post stays visible and keeps its comments and replies, but members can't add new ones: they see **Comments are turned off** in place of the comment box. Members can still react to the post and its comments, and edit comments they already wrote. Team members with `communities:moderate` and the community's moderators can still comment and reply on the website, for example to leave a closing note. Click **Turn on comments** to open the post again. Turning comments off doesn't change the report, so you still keep or remove the post as usual.

Moderators, and the school owner, can do the same from the community itself, see [Moderators in the community](#moderators-in-the-community).

## End a poll early

The author of a post with a poll, and moderators, can click **End voting** under the poll. Members can no longer vote or change their vote, and everyone sees the results. A poll can't be reopened. See [Polls](/docs/communities/member-experience#polls).

## Ban, suspend or mute a member

On the **Members** tab, open the actions menu (three dots) next to a member. You need the `communities:moderate` permission. The menu offers:

| Action | What happens |
| --- | --- |
| **Mute…** | The member can still read the community, but can't post, comment, reply or react. Leave **Days (optional)** empty to mute them until you unmute them, or enter a number of days for the mute to end on its own. |
| **Suspend…** | The member loses access to the community right away, for the number of **Days** you enter. Access comes back on its own when the suspension ends. |
| **Ban…** | The member loses access to the community right away, until you unban them. |
| **Remove all posts and comments…** | Every post and comment the member wrote in the community is removed, along with the replies under their posts. They stay a member. |
| **Unmute**, **Unban** or **End suspension** | Lifts the mute, ban or suspension. A lifted ban or suspension brings back the membership the member had before. |
| **Moderation history** | Everything done to this member: what, when, by whom, why and until when. |

Each action takes an optional **Reason**. Only your team sees it, in the member's moderation history. When you ban or suspend, tick **Also remove all their posts and comments** to clean up at the same time.

Days can be from 1 to 3,650. The **Status** column shows **Banned**, **Suspended until** a date, or **Muted**, and the **Banned** filter lists banned and suspended members.

### A banned or suspended member can't come back

While a ban or suspension lasts, the member can't rejoin the community in any way: not by joining a free plan, not by checking out a paid plan and not through an invite. This holds for their account and for their email address, so signing up again with the same email doesn't get them in.

The member sees a message that they were banned from the community, or suspended until a date, instead of the community. A muted member sees that they are muted, and until when, in place of the comment box.

### Course discussions stay open

Banning, suspending and muting apply to the community only. The member keeps the courses they have access to, and can still read and post in the discussions of those courses.

### Billing keeps running

Banning, suspending or muting a member never stops or refunds their payments. If the member has a community subscription, the dialog warns you that it keeps renewing. To stop it, cancel the subscription with your payment provider; the dialog links to your payment settings. Products included in the member's plan are not changed either.

### Who can moderate whom

| Who | Can act on |
| --- | --- |
| The school owner, and team members with `communities:moderate` | Any member except the owner |
| Members with the **Moderator** role | Ordinary members only, not team members or other moderators |

Nobody can moderate the school owner or themselves.

## Moderators in the community

Members with the **Moderator** role can act on content directly in the community, without opening the admin: they can pin posts to the top of a feed, turn comments off on a post, and delete other members' posts and comments.

To turn comments off, open the post and choose **Turn off comments** in its actions menu (three dots). The post stays visible with its comments, a crossed-out speech bubble at the top of the post shows that comments are off, and members see **Comments are turned off** in place of the comment box until someone chooses **Turn on comments**. Moderators, and team members with `communities:moderate`, keep the comment box, with a note that comments are turned off for members, so they can still comment and reply, for example to explain why the thread is closed.

They can also act on the author of a post or comment: in the actions menu (three dots), **Moderate author** opens a dialog to mute, suspend for some days, ban, remove all posts and comments, unmute, or lift a ban or suspension, with an optional reason. What they do shows in the member's moderation history on the **Members** tab, under their name.

See [Manage members](/docs/communities/manage-members) to give someone this role.

## Reports about course discussions

Reports about the discussion of a course do not appear here. They are on the course's own settings, under **Discussions**, in a **Reports** list that works the same way. See [Products](/docs/products).

## What members see when they report

A member opens the actions menu (three dots) on someone else's post, comment or reply and chooses **Report**. A **Report content** dialog asks them to describe why the content should be reviewed. Members cannot report their own content.
