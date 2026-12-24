---
title: Community details
description: Edit the name, featured image, description, welcome banner, welcome message and sales page of your community.
nav_order: 30
---

The **Details** tab is the first tab of the community screen. Each card saves on its own, and a card shows its own save buttons once you edit text in it. If you leave the page with unsaved changes, you are warned first.

You need the `communities:write` permission.

## Name, image and description

| Field | What it does |
| --- | --- |
| Community name | Shown on your sales page and at the top of the community. Required, up to 200 characters. |
| Featured image | Click **Add image** to choose a JPEG, PNG, GIF or WebP file, **Replace** to change it, or remove it. Saved immediately. |
| Description | A rich-text description of what members get from joining. It is shown on the sales page. |

Click **Save details** to save the name and description, or **Discard** to go back to what was saved.

## Edit the sales page

The name, image and description headline your community's sales page, which is a page on your website at `/join`. Click **Edit sales page** to open the page editor (you need the `storefront:write` permission), where you can add testimonials, FAQs, a video or any other sections around the community block. See [Website](/docs/website).

## Welcome banner

The **Welcome banner** card has a switch, **Show welcome banner**. Turn it on to pin a message to the top of Home, where members land after joining. Write the **Message** and click **Save message**.

Change the message for launches, events or breaks. Members always see the newest version. Turning the switch off removes the banner from Home.

## Welcome new members

The **Welcome new members** card greets people as they join. Unlike the welcome banner, which everyone sees all the time, it is for new members only.

**Welcome message** is plain text, up to 5,000 characters. Leave a blank line between paragraphs. Click **Save message**. Once it is saved:

- Each new member is emailed the message when they join, from your school, with a **Go to the community** button. The email goes out once per member: leaving and joining again doesn't send it again. A member who needs your approval gets it when you approve them. Someone you [invite](/docs/communities/manage-members#invite-someone) gets the message in the invite email instead, so they don't receive two emails at once. During a trial, links are left out of the emailed message.
- It is shown once on Home the first time they visit, until they click **Got it**.

Leave the message empty to send and show nothing. Members who joined before you wrote it are not emailed.

**Show a getting-started checklist** is on by default. New members see three steps on Home, ticked off as they do them:

1. Add a photo and a short bio to their profile, with an **Edit profile** button.
2. Introduce themselves in a post, with a **Write a post** button.
3. Leave their first comment on a post.

The checklist goes away when all three are done, or when the member dismisses it. With the switch off, members whose profile has no photo or bio still get a reminder to complete it, which they can dismiss too.

Members who joined before the welcome flow existed don't see the message or the checklist.

### A "Start here" post for each space

To give each space an introduction, write a post in it, for example "Start here: how this space works", and pin it. Pinned posts stay at the top of their space's page, above newer posts. On Home, which mixes all spaces, they are marked as pinned but keep their place by date. To pin a post, open it on your school's website and choose **Pin post** from its menu. This needs a member of your team or a moderator, see [Moderation](/docs/communities/moderation).

## Who gets in

This card holds the same choice as at setup: **Everyone who joins** or **Only people I approve**, plus the **Question to ask** that applies to approval. The switch between the two saves immediately. A change of the question needs **Save question**.

## Plans

The **Plans** card lists your plans. See [Community plans](/docs/communities/plans).

## Preview

The right-hand side shows a preview of Home, the page members land on after joining. Use the desktop and mobile buttons to switch between **Desktop preview** and **Mobile preview**, and **Open sales page** to open your live sales page in a new tab. The preview updates as you type, before you save.
