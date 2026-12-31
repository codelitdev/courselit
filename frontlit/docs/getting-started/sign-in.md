---
title: Sign in to the admin dashboard
description: Sign in to CourseLit with a one-time code sent to your email address or with Google, with no password to remember.
nav_order: 30
---

You sign in to the CourseLit admin dashboard with your email address and a six-digit code, or with your Google account. There is no password.

## Sign in with an email code

<Steps>

<Step>

### Enter your email

Open the sign-in page, which is https://dash.courselit.app on CourseLit Cloud or your own admin address if you self-host. Type your email address in **Email** and select **Send sign-in code**. A short bot check runs when you submit the form.

To create a new account, use your work or personal email. Disposable (temporary) email addresses are refused with "Disposable or temporary email addresses can't be used to sign up. Use your work or personal email."

</Step>

<Step>

### Enter the code

Check your inbox for the code, type it in **Sign-in code** and select **Sign in**. If the code is wrong or has expired, you see "That code is invalid or expired." Request a new one and try again.

</Step>

</Steps>

## Sign in with Google

Select **Continue with Google** below the email form and choose your account. If you already use an email code with the same address, you get into the same CourseLit account. You can switch between the two at any time. A new address creates a new account, and the rule about disposable addresses applies here too.

If you cancel or something goes wrong, you return to the sign-in page with a message. If it says the Google account couldn't be linked, sign in with an email code once, then try Google again.

On a self-hosted install, the button appears only when [Google sign-in is set up](/docs/self-hosting/configuration#google-sign-in).

## After you sign in

You land on the Overview page of your active school. If your account has no school yet, CourseLit starts the setup wizard so you can [create your school](/docs/getting-started/create-a-school).

## Sign in as a team member

If a school owner invites you to their team, open the invitation link from your email. Once you accept, you sign in the same way and land in that school. Team members do not see the setup wizard for schools they were invited to.

## Learners sign in somewhere else

Learners do not use the admin dashboard. They sign in on your school's website, also with an email address and a code, usually while signing up for a course or checking out. See [Quickstart](/docs/getting-started/quickstart) for what that looks like.
