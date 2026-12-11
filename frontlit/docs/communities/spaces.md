---
title: Spaces
description: Organise your community into spaces, decide who can post in each one and control which plans or product buyers can access it.
nav_order: 60
---

A space is a discussion area inside your community, like a channel. Posts always belong to a space, and members see the spaces they can access in the sidebar of their dashboard, under **Spaces**. Their **Home** page combines the posts from all of them.

Your community starts with one space called **General**. Open the **Spaces** tab of the community screen to add more or change how each one works. You need the `communities:write` permission.

## The space list

Each space shows:

- Its name.
- Who can post: **Members post** or **Admins post**.
- **Auto-follow** when the space is followed automatically.
- Who has access: **All community members**, a number of community plans, a product's members or "Staff only" when no rule is set.
- **Hidden from other plans** when members on other plans don't see the space (see [Show locked spaces to other plans](#show-locked-spaces-to-other-plans)).

## Create a space

1. Click **New space**.
2. Fill in the **New space** dialog:

   | Field | What it does |
   | --- | --- |
   | Name | Required. Shown in the sidebar and on posts. |
   | Description | A short line about the space. |
   | Icon | Click the button to open a grid of icons and pick one, such as a megaphone for announcements or a light bulb for ideas. Members see it next to the space's name in the learner sidebar. It starts as speech bubbles. |
   | Who can post | **Members** lets every member who can access the space post. **Admin** limits posting to admins. |
   | Auto-follow on join | When on, new members follow the space automatically when they join, or when a plan change opens the space for them, and are notified of its new posts. Turning it on doesn't change existing members, and a member who stops following the space is never made to follow it again. |
   | Access | **All community members**, or **Selected plans or products**. |

3. Click **Save**.

To post in a space where only admins post, such as an announcements space, post from your learner dashboard as a team member, or call `POST /v1/spaces/{spaceId}/posts` (the `create_space_post` tool for AI assistants). This needs the `communities:moderate` permission, or `products:write` for a course's discussion space. The space's followers are notified. To write a post ahead of time or publish it at a set time, see [Drafts and scheduled posts](/docs/communities/scheduled-posts).

## Control who can access a space

Set **Access** to **Selected plans or products** to open a space only to part of your audience. Two kinds of rule are available. You pick at least one.

### Community payment plans

Members on any of the plans you tick get access. Use **Select all** or **Deselect all** to tick every plan at once. Plans you archived are shown with an **Archived** label.

### Product access

Tick a product, and then choose what counts:

- **Any product membership** includes direct purchases and access bundled with another plan.
- **Selected direct-purchase plans** limits access to buyers of specific plans of that product.

A learner gets access when any selected community plan or any product rule matches their active membership. This is the way to create a space for the students of one course, or a members-only space for a premium plan.

<Callout type="note" title="Staff only">

A space with no access rule can only be seen by staff.

</Callout>

### Show locked spaces to other plans

When a space is open only to some community plans, members on your other plans still see it in their sidebar, with a lock icon. Opening it shows the space's name and description, says their plan doesn't include it, and offers an **Upgrade to** button for each selected plan that is on sale, with its price. The button takes them to checkout for that plan. They never see the space's posts until they upgrade.

To keep a space out of sight instead, turn off **Show to members on other plans** under **Selected plans or products**. The setting is on for new spaces. It is also available as `showWhenLocked` on `POST /v1/spaces` and `PATCH /v1/spaces/{spaceId}` (the `create_space` and `update_space` tools for AI assistants).

Spaces opened only by buying a product are not shown to members who haven't bought it, as there is no community plan to upgrade to.

## Edit a space

Click **Edit** on a space to change any of its settings.

## Delete a space

Click **Delete** on a space. The **Delete** button is disabled while the community has only one space, so you always keep at least one. In the confirmation dialog choose a space under **Move existing posts to**, then click **Delete space**. Posts, with their comments, reactions, reports and media, are kept under the space you chose, and so are [drafts and scheduled posts](/docs/communities/scheduled-posts). The space itself, its followers and its access rules are deleted permanently.

## Course discussions

Courses with discussions switched on have their own discussion space. It is managed by the course, and it does not appear on this tab. See [Taking a course](/docs/learners/learning-experience).
