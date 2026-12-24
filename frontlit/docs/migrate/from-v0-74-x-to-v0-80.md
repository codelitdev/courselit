---
title: Move from CourseLit 0.74
description: Move a self-hosted CourseLit 0.74 school to CourseLit 0.80 with the courselit command. Install 0.80, check what would move, import, and switch your domain.
nav_title: From CourseLit 0.74
nav_order: 10
---

CourseLit 0.80 is a rewrite. Among other changes, it stores your school in **PostgreSQL** instead of **MongoDB**, so a school can't be upgraded in place from CourseLit 0.74 or earlier. Instead, the `courselit migrate` command copies your school from the 0.74 database into a new 0.80 installation.

The move is safe to try:

- The 0.74 database is **only ever read**. Your 0.74 school keeps working, and stays your way back until you're happy with 0.80.
- Every run first **checks** what would move, writing nothing, and shows you a report.
- An import either finishes or leaves the 0.80 installation as it was.

<Callout type="info" title="On CourseLit Cloud?">

If your school runs on CourseLit Cloud, you don't need this guide. Ask us in the [CourseLit community on Discord](https://discord.com/invite/GR4bQsN) and we'll move it for you.

</Callout>

## What you need

- Your 0.74 school on its **latest 0.74.x release**. If you skipped some of 0.74's data migrations along the way, you don't need to run them now: the import brings that data up to date itself.
- The **MongoDB connection string** of the 0.74 database, including the database name, for example `mongodb://user:password@host:27017/courselit`. The server running the command must be able to reach it.
- The **MediaLit server and API key** your 0.74 school used, whether that's managed MediaLit or your own. Your files stay where they are, and 0.80 uses the same server, so nothing is uploaded again.
- A Linux server for 0.80, as described in [Install on one server](/docs/self-hosting/install).
- A quiet time for the switch. Changes made on 0.74 after the import don't move.

One 0.80 installation holds **one school**. If your 0.74 server hosts several schools, install 0.80 once for each school, or ask us about moving them to CourseLit Cloud.

## 1. Install CourseLit 0.80

Follow [Install on one server](/docs/self-hosting/install), with two differences:

- When the installer asks about media storage, choose **Managed MediaLit** (`--media existing`), and give the MediaLit server and API key your 0.74 school used. This keeps every file link working. The import checks that the server has your school's files and refuses to continue when it has none of them.
- Use **your 0.74 owner email** as the admin email.

When the installer finishes, **don't create a school in the admin**. `migrate` creates your school, with your 0.74 owner as its owner, and refuses to run when the installation already has a school.

## 2. Check what would move

Run the check on the 0.80 server while 0.74 is still running:

```bash
COURSELIT_MONGO_URI='mongodb://user:password@host:27017/courselit' \
  npx courselit@next migrate --school my-school
```

- `--school` is your school's name on 0.74, the part before your 0.74 domain (`my-school` for `my-school.example.com`). A 0.74 server with one school doesn't need it.
- Passing the connection string in `COURSELIT_MONGO_URI` keeps the password out of your shell history. Without it, the command asks for it.
- If the installer used a name other than the default, add `--name` (and `--dir`) as you did for `install`.

The command reads your school from 0.74, checks every part of it against 0.80, and prints what would move. **Nothing is written.** Run it as often as you like.

## 3. Read the report

Each run saves two reports in the installation's `migrations/` folder, which only your user can read:

| File | For |
| --- | --- |
| `<time>-report.txt` | You and the school's owner: what moves, what changes on the way, and what's left out |
| `<time>-report.json` | Whoever runs the server: every count, code and detail |

The report has up to six parts:

- **Older 0.74 data brought up to date.** Shown only when your school skipped some of 0.74's data migrations: what the import converted, as those migrations would have. For example, access from before memberships becomes the learner's membership, purchases become paid invoices, and likes become ❤️ reactions.
- **Blocking.** Problems that stop the import, such as the installation already having a school, the school's address being taken, or no owner being found. Fix them and run the check again.
- **What moves**, step by step: the school, payment settings, files, learners, the team, products, plans, memberships, communities, pages and email. Items left out of a step are counted with the reason, for example `2 invalid email` for learners whose email address isn't one.
- **Changed on the way.** Things that moved but work a little differently in 0.80. See [What changes](#what-changes).
- **Not imported by this version.** Data in your 0.74 school that 0.80 doesn't use yet. It isn't lost: 0.74 keeps it, and a later release may import it.
- **Read back and compared.** After importing, the command reads your school back and compares it with 0.74: that every learner, course, lesson, enrolment, quiz attempt and certificate moved or was left out with a reason, that active learners kept their access and their completed lessons, that each paid invoice kept its amount, and that everyone who unsubscribed on 0.74 stays unsubscribed. Any difference stops the import, so nothing is imported, and the JSON report lists it. Please [report it to us](https://github.com/codelitdev/courselit/issues) if that happens.

## 4. Import

When the check is clean:

1. **Stop 0.74**, or block writes to it at your proxy, so nothing changes during the move.
2. Run the same command with `--apply`:

   ```bash
   COURSELIT_MONGO_URI='mongodb://user:password@host:27017/courselit' \
     npx courselit@next migrate --school my-school --apply
   ```

The command checks once more, asks you to confirm, backs up the 0.80 databases, and imports your school in one go. If anything fails, nothing is imported. Afterwards it deletes the copy of your school it made on the way, since that copy held your learners' personal data.

| Option | Use |
| --- | --- |
| `--subdomain <name>` | Give the school a different address on 0.80, when its 0.74 name is taken or can't be used as one |
| `--yes` | Don't ask to confirm |
| `--no-backup` | Don't back up the 0.80 databases first |
| `--skip-payment-webhooks` | Move your payment keys without touching your Stripe or Razorpay account. Use it to rehearse on a test server, never for the real move |
| `--out <file>`, `--in <file>` | Export the school to a file on one machine, then check or import it on another |

The command exits with `0` when the check passed or the import finished, and `1` when something blocked it.

## 5. Switch over

1. **Point your domain at the 0.80 server**, as in [Domains and reverse proxy](/docs/self-hosting/domains-and-proxy). Your school keeps its 0.74 address on the new domain.
2. **Custom domain:** the report lists a DNS TXT record for it. Add the record, then verify the domain in the admin under **Website** > **Settings**.
3. **Payments:** the import moves your Stripe or Razorpay keys and connects your provider account to 0.80, replacing the 0.74 webhook. If the provider refused, the report says so: open the payment settings in the admin and save working keys.
4. **Signing in:** sessions don't move. Everyone, you included, signs in again with a code sent to their 0.74 email address.
5. **Email:** add your mailing address in the admin under **Marketing** > **Settings**, then start the broadcasts and sequences you want to send.
6. Keep 0.74 and its database stopped but intact until you've confirmed the school works on 0.80.

## What moves

- **Your school:** its name, subtitle, logo, currency and payment settings.
- **People:** learners, with their newsletter choice and unsubscribes carried over exactly, and your team, with permissions that match their 0.74 ones.
- **Products:** courses and downloads with their sections, lessons, files, quizzes and SCORM packages, and their payment plans and certificate templates.
- **Learners' progress:** enrolments, completed lessons, quiz attempts, SCORM progress and issued certificates.
- **Payment history:** paid invoices, with their provider transaction IDs, so revenue and refunds work.
- **Community:** members and their roles, plans, posts, comments, reactions and files. Course discussions become a discussion space for each course.
- **Website:** pages, the theme, menus and blog posts.
- **Email:** contacts, tags, segments, templates, broadcasts and sequences.

## What changes

CourseLit 0.80 is a new design, so some things move in a slightly different shape. The report lists each one.

- **Several communities** become one community, with a space for each. The spaces of paid communities, and of those where you approved members, stay open only to their own plans.
- **Broadcasts and sequences** arrive as drafts. A broadcast 0.74 already sent keeps its subject, and nothing is sent again until you start it.
- **Recurring payments** keep their learner's access and plan, but 0.80 doesn't take over the subscription at your provider. The report lists each one so you can check it there.
- **Pages:** blocks keep their content, but take their colours and font sizes from the theme. A block with no match in 0.80 is left out. A page whose address 0.80 uses itself, such as `/products` or `/blog`, gets a new address, and links to it are updated.
- **Blog posts** that were published but unlisted become drafts.
- **Lesson content** that can't be read becomes an empty draft lesson, so the rest of the course still moves.
- **A drip delay** is rounded up to whole seconds, so a section never unlocks earlier than on 0.74.

## What doesn't move

- **Sessions, API keys and sign-in codes.** Everyone signs in again.
- **Pending and failed invoices**, since they never took money.
- **Email delivery history**, and subscribers' place in a running sequence.
- **Payment providers 0.80 doesn't support** (PayPal, Paytm and Lemon Squeezy). Set up Stripe or Razorpay in the admin.
- **Learners whose email address isn't valid**, and notification settings 0.80 has no match for.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| There's no CourseLit installation | Install 0.80 first, or pick the installation with `--name` and `--dir`. |
| The installed CourseLit can't import 0.74 schools yet | Update the installation by running `npx courselit@next install` again. |
| The installation already has a school | `migrate` only imports into an installation with no school. Install again with a new name for a clean one. |
| Your files can't be found | The installation's MediaLit server or API key isn't the one 0.74 used. Run `install` again and give that one. |
| The school's address is taken | Choose another with `--subdomain`. |

Questions? Ask in the [CourseLit community on Discord](https://discord.com/invite/GR4bQsN).
