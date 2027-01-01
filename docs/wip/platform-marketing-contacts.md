# Marketing contacts for school owners and team members

Status (2027-01-01): live in production since `0.80.0-alpha.12`.
Code: `apps/api/src/platform-marketing.ts`.

People who use the courselit.app dashboard can opt in to product news. Those
who do become contacts in a SendLit team that CourseLit owns, with their
billing status, so we can email them from SendLit.

## Setup

One setting for the API and the worker:
`SENDLIT_PLATFORM_MARKETING_TEAM_API_KEY`. The feature is on when the key is
set **and** the billing mode is `cloud`. Self-hosted servers (`oss` mode)
ignore the key: no question is shown and nothing is sent.

**The team must not be the one that sends system mail.** SendLit blocks an
address for the whole team after a spam complaint, so a complaint about a
newsletter would also stop that person's sign-in codes. If the key equals
another SendLit platform key, the feature stays off and an error is logged.

QA uses its own team and key.

## Opting in

"Send me CourseLit news and tips. You can unsubscribe at any time."

| Who | Where |
|---|---|
| Someone with no school yet | An unticked box on the setup wizard's first step (`AboutStep`), under their email |
| Existing owners and invited team members | A card on the Overview page: "Yes, keep me posted" or "No thanks" |
| Anyone, later | A switch in account settings |

Leaving the box unticked, "No thanks" and closing the card all mean no. We
don't ask again after an answer.

Two operations, for the signed-in user only:

- `getMarketingPreference` says whether the feature is on, whether the person
  has answered, and whether they are subscribed. If they have a contact, the
  last one is read from SendLit, so an unsubscribe by email shows up.
- `updateMarketingPreference` takes `{ subscribed }`.
  - **Yes:** the API creates the SendLit contact with the consent wording, or
    resubscribes the existing one, and then saves the answer.
  - **No:** it unsubscribes the contact, if there is one, and saves the answer.
    Without a contact, nothing is sent to SendLit.

If SendLit can't be reached, no answer is saved. The wizard carries on and the
card asks later; the card and the switch show an error. The API logs every
answer it couldn't save as "could not save a news subscription".

## Data

One table, `platform_marketing_contacts`: `user_id`, `subscribed`,
`answered_at`, `sendlit_contact_id`, and the `billing_status` and `plan` last
sent. SendLit keeps the consent history.

The contact has an email, a name and two custom fields:

| Field | Values |
|---|---|
| `billing_status` | `none`, `trialing`, `paying`, `cancelled` |
| `plan` | The internal plan ID, or `none` |

Both come from `schools.last_plan` of the schools the person owns. CourseLit
already keeps it current on every billing change and in an hourly sweep.

- Paid is `paying`, a trial is `trialing`, an expired plan is `cancelled`, and
  anything else is `none`. A cancelled plan counts as `paying` until its paid
  period ends.
- With several schools, the best one counts: `paying`, `trialing`,
  `cancelled`, `none`, and then the higher plan.
- Someone who owns no school is `none`, but stays `cancelled` if they were.

## Keeping it up to date

A worker task runs every 5 minutes. It works out both fields for everyone who
is subscribed, and for each person whose values changed:

1. reads the contact from SendLit, and if they have unsubscribed, saves that
   and stops;
2. updates the two fields, keeping any others the contact has;
3. saves what was sent. A failure is tried again on the next run.

It never changes whether someone is subscribed, so it can't undo an
unsubscribe. One person's changes run one at a time, across workers and
requests. A contact that was deleted in SendLit counts as unsubscribed and is
not created again.

SendLit can start a sequence when a contact is created or when a field
changes, such as `billing_status` becoming `cancelled`.

## Security

- **Only the person can opt themselves in.** Both operations need a browser
  session and act on that session's user. They take no user ID or email, and
  can't be called with an API key, OAuth or MCP. The email must be verified.
- **Nobody is imported.** The `user` table also holds learners and unverified
  addresses that schools added, so contacts never come from it.
- **School websites can't change it.** They share the dashboard's domain, so
  the dashboard proxy's existing origin check must cover the update.
- **The key stays on the server.** It can export and email the whole list, so
  it is never sent to the browser or logged. Give the team a sending quota.
- **Little data is shared.** No school names, amounts or learner data. Logs
  have the user ID, not the email.
- **Limits.** 10 changes an hour per account. Names are trimmed to 100
  characters, without line breaks.

Erasing a person is designed separately. Until it is built, delete the contact
in SendLit by hand when someone asks to be erased. The table has no foreign key to `user`, so the contact can
still be found after a login is deleted. The task skips people whose login is
gone.

## Build order

1. Table, the two operations and the SendLit calls.
2. Wizard box, Overview card and account switch.
3. Worker task.
4. Privacy policy: mention billing status and plan.
5. Test locally, then in QA.

Tests:

- the billing status rules, including several schools;
- an unsubscribe in SendLit survives the task;
- other custom fields survive an update;
- a "no" sends nothing to SendLit;
- `oss` mode, and a reused key, turn everything off;
- an API key, an OAuth token and a storefront page can't change the setting.
