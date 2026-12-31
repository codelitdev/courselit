---
title: Login providers
description: Choose how learners sign in to your school's website, with email codes, Google or single sign-on, and what happens when you turn a method off.
nav_order: 55
---

Login providers decide how learners sign in to your school's website. Open **Settings** then **Login providers**. Viewing the section needs the `school:read` permission, and turning a method on or off needs `school:write`.

These settings are for learners only. You and your team always sign in to the admin with an email code, or with Google when it is available.

## The sign-in methods

| Method | What learners do |
| --- | --- |
| **Email codes** | Get a one-time code by email. This is on for every new school. |
| **Google** | Sign in with their Google account. |
| **Single sign-on (SSO)** | Sign in through your own identity provider, such as Okta, Microsoft Entra ID or Google Workspace. |

Learners see a button or form for each method that is on. See [Learner sign-in](/docs/learners/sign-in) for what the sign-in page looks like.

If the **Google** row reads "Google sign-in isn't set up on this platform.", its switch is disabled. This happens on a self-hosted install that has no Google keys. See [Configuration](/docs/self-hosting/configuration).

## Turn a method on or off

Use the switch next to **Email codes** or **Google**. Turning a method on takes effect straight away.

To turn a method off, use its switch, then select **Turn off** in the confirmation. Learners who signed in with that method are signed out at once. They can sign in again with another method that is on.

At least one method has to stay on. If turning a method off would leave learners with no way to sign in, the admin shows "At least one sign-in method has to stay on." and nothing changes. An SSO connection that is turned on counts as a method.

Each change is recorded in the [audit log](/docs/settings/audit-log).

## Single sign-on

Single sign-on is part of the Business plan on CourseLit Cloud, and every self-hosted school has it. See [Plans and limits](/docs/getting-started/plans-and-limits).

Only the school owner can set up or change a connection. The owner selects **Set up** in the **Single sign-on (SSO)** row, or **Manage** once a connection exists. Other team members see **View** and the note "Only the school owner can set up or change SSO." The row's badge shows the connection's status.

The setup steps are the same on CourseLit Cloud and on a self-hosted install. Follow [Set up a connection for a school](/docs/self-hosting/single-sign-on#set-up-a-connection-for-a-school), and skip the server preparation at the top of that page, which is only for self-hosting.
