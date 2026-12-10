---
title: Time zone
description: Set your school's time zone, the one new events and scheduled posts start in.
nav_order: 45
---

Your school's time zone is the one your team schedules in. New [live events](/docs/communities/live-events) and [scheduled posts](/docs/communities/scheduled-posts) start in it, and you can still pick another time zone for each one. Open **Settings** then **Time zone**. You need the `school:write` permission.

## Set the time zone

Pick a zone from **Time zone**, such as Europe/Berlin or America/New York, and click **Save**. The help text reads "New events and scheduled community posts start in this time zone. You can still pick another for each one."

Until you save one, the picker shows your computer's time zone and reads "Not set yet. We picked your browser's time zone; save to use it." While no time zone is saved, events and scheduled posts start in the time zone of whoever creates them.

AI assistants and API clients can set it too, through the `updateSchool` operation (`update_school` over MCP) with a `timeZone` such as `Europe/Berlin`. Only IANA time zone names are accepted, not offsets such as `+05:30`.

Changing the time zone doesn't move anything you already scheduled. Each event and scheduled post keeps the time zone it was saved with.

Learners always see event times in their own time zone. Daily notification digests aren't tied to a time of day: each learner gets one about a day after the last.
