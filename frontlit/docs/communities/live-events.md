---
title: Live events
description: Schedule webinars, cohort calls and workshops on an outside meeting link, choose who can attend, collect RSVPs and send reminders automatically.
nav_order: 75
---

Live events are sessions you hold at a set time on a meeting link of your choice: Zoom, Google Meet, YouTube Live or any other URL. Use them for webinars, cohort calls, office hours and workshops. Learners see the events they can attend on their dashboard, answer whether they are going, add them to their own calendar and get reminder emails before they start.

Open **Events** in the left-hand navigation. You need `products:read` or `communities:read` to see it. Which events you can create and change depends on who they are for:

| Who can attend | Permission to manage |
| --- | --- |
| Anyone | `products:write` or `communities:write` |
| Community members | `communities:write` |
| Learners of a product | `products:write` |

The list has three tabs: **Upcoming** (events that have not ended yet, soonest first), **Past** and **Drafts**. Each row shows the event's time in your own time zone, who can attend, its status and how many people are going.

## Create an event

1. Click **New event**.
2. Fill in the form:

   | Field | What it does |
   | --- | --- |
   | Title | Required. Shown on the event page, in calendars and in emails. |
   | Description | What the session is about and how to prepare. |
   | Starts, Ends | The date and time in the event's time zone. An event can last up to 14 days. |
   | Time zone | The zone you schedule in. It starts as your [school's time zone](/docs/settings/time-zone), or your computer's when the school has none. Learners see the time in their own zone, with yours noted next to it. |
   | Join link | The meeting URL. Learners only get it close to the start, see below. |
   | Recording link (optional) | Shown to attendees once the event has ended. |
   | Who can attend | **Anyone**, **Community members** or **Learners of a product**. |

3. Click **Create draft**. Drafts are visible only to your team.
4. Click **Publish** when you are ready. The event then shows on the site for its audience, learners can RSVP, and reminders start.

## Choose who can attend

- **Anyone** makes a public event. It is listed on your site's events page at `/events`, where visitors can see it without signing in. Answering RSVP needs a learner account.
- **Community members** opens the event to active members of your community. Tick one or more community plans to limit it to members on those plans, the same way [space access](/docs/communities/spaces) works. With no plan ticked, every member can attend. The event also shows on the community.
- **Learners of a product** opens the event to everyone with active access to the product, whether they bought it, were given access, or got it as part of a community plan. The event also shows on the course page.

Access is checked every time: when a membership ends, or you change the audience, people who can no longer attend stop seeing the event and get no more reminders.

## The join link

The join link is never shown early. People who can attend get it from 15 minutes before the start until the end; before that, the event page says when it will appear. It is not included in calendar files or reminder emails, which link to the event page instead. The link of a cancelled event is never shown.

## RSVPs

Learners answer **Going** or **Not going** on the event page until the event ends. The event page in the admin lists the answers, with the learner's name, email and when they answered. Filter the list by answer. Each name links to the learner's contact.

## Reminder emails

Everyone who said they are going gets a reminder 24 hours before the start and another one hour before. Each reminder goes out once. Someone who answers after a reminder's time skips that one: a learner who says yes three hours ahead only gets the one-hour reminder. The emails come from your school's name, in your school's language, and show the time in the event's time zone.

If you move the start time of a published event, the reminders are sent again for the new time. Attendees are not told about the change otherwise, so mention it in the description or in a community post.

## Cancel or delete an event

- **Cancel event** keeps the event, marked as cancelled, and emails everyone who said they are going. Nobody is emailed when the event has already ended. A cancelled event cannot be published again; create a new one instead.
- **Delete** removes the event and its RSVPs permanently, without emailing anyone. Cancel first if people are expecting it.

## What learners see

Learners open **Events** on their dashboard for upcoming and past events they can attend. The event page shows the time in their own time zone, the description, the RSVP buttons, **Add to calendar** (a Google Calendar link or an `.ics` file for Apple Calendar, Outlook and others), the join button when the link is available, and the recording after the event.

## Manage events through the API or an AI assistant

Every admin action is available in the REST API under `/v1/events` and as tools for AI assistants: `list_events`, `create_event`, `get_event`, `update_event`, `publish_event`, `cancel_event`, `delete_event` and `list_event_rsvps`. Publishing, cancelling and deleting ask for confirmation, because they show the event to learners or email them.
