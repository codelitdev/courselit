---
title: Add code to every page
description: Add code snippets such as analytics tags or chat widgets to the head or body of every page on your website.
nav_order: 80
---

Code snippets let you add your own HTML, JavaScript or CSS to every page of your website. People use them for analytics, tracking pixels, chat widgets and site verification tags. Each snippet has a name, its code, where it goes on the page and the cookie category it waits for.

## Add a snippet

<Steps>

<Step>

### Open Code Injection

Go to **Website** then **Settings** and open the **Code Injection** tab.

</Step>

<Step>

### Click Add snippet

Click **Add snippet**. A dialog opens.

</Step>

<Step>

### Name it and paste the code

- **Name**: what the code is, for example "Google Analytics". Visitors see this name in the cookie banner, as a service under the snippet's category.
- **Code**: paste the snippet your provider gave you.

</Step>

<Step>

### Choose a location

- **Head** adds the code to the end of the page's head. Most analytics, pixel and verification tags go here.
- **Body** adds the code to the end of the page's body, for example a chat widget.

**Head** is selected for you.

</Step>

<Step>

### Choose a cookie category

**Cookie category** decides what the code waits for before it runs: **Preferences**, **Analytics** or **Marketing** wait until a visitor accepts that category in the cookie banner. **Necessary** runs at once, without asking. Code that tracks visitors or sets non-essential cookies must not be **Necessary**. No category is selected for you. See [Cookie consent banner](/docs/website/cookie-consent).

</Step>

<Step>

### Save

Click **Add snippet**. The snippet is saved and goes live at once; **Snippet added.** confirms it.

</Step>

</Steps>

## Manage your snippets

The **Code snippets** list shows each snippet's name, a **Head** or **Body** badge and its cookie category.

- **Edit** opens the same dialog. Click **Save snippet** to save your changes.
- **Delete** asks you to confirm, then removes the snippet from every page.

Snippets run in the order they are listed. You can add up to 30, each with up to 16,384 characters of code.

## Cookie consent

Each snippet waits for visitors' consent to its category. The cookie banner asks them, lists your snippets' names as the services in each category, and the **Cookie banner** section on the same tab lets you change its text or turn it off. See [Cookie consent banner](/docs/website/cookie-consent).

## During a free trial

During a trial, your snippets run only for you, the owner, when you're signed in to your own site. The tab shows the note "During your free trial, this code runs only for you, the owner, when you're signed in to your site. It goes live for everyone with a paid plan." Use it to test your snippets before you pick a plan. See [Billing and plan](/docs/settings/billing-and-plan).

## Things to know

<Callout type="warning" title="Only add code you trust">

Snippets run on every page that your visitors and learners open. A faulty or malicious script can break your site or leak visitor data. Use snippets only from providers you trust.

</Callout>

- You need the `school:write` permission to change code snippets.
- API keys can't change code snippets. They are reachable from the dashboard and from an AI assistant connected through your own sign-in.
