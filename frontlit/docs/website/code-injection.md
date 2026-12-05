---
title: Add code to every page
description: Paste scripts such as analytics or chat widgets into the head or body of every page on your website.
nav_order: 80
---

Code injection lets you add your own HTML, JavaScript or CSS to every page of your website. People use it for analytics, tracking pixels, chat widgets and site verification tags.

## Add code

<Steps>

<Step>

### Open Code Injection

Go to **Website** then **Settings** and open the **Code Injection** tab.

</Step>

<Step>

### Paste your code

There are two boxes:

- The box labelled `Code Injection in <head>` is for code that belongs in the head of the page, such as analytics or verification tags.
- The box labelled `Code Injection in <body>` is for code that belongs in the body of the page, such as a chat widget.

Paste your snippet into the right box.

</Step>

<Step>

### Choose a cookie category

Under each box, **Cookie category** decides what its code waits for before it runs. The default, **Analytics and marketing**, keeps the code from running until a visitor accepts both in the cookie banner. Choose **Necessary** only for code your site needs to work. See [Cookie consent banner](/docs/website/cookie-consent).

</Step>

<Step>

### Save

Click **Save**. The button is enabled only after you change something. **Code injection saved.** confirms it.

</Step>

</Steps>

## Cookie consent

Your code waits for visitors' consent by default. The cookie banner asks them, and the **Cookie banner** section on the same tab lets you change its text or turn it off. See [Cookie consent banner](/docs/website/cookie-consent).

## During a free trial

During a trial, your code runs only for you, the owner, when you're signed in to your own site. The tab shows the note "During your free trial, this code runs only for you, the owner, when you're signed in to your site. It goes live for everyone with a paid plan." Use it to test your snippets before you pick a plan. See [Billing and plan](/docs/settings/billing-and-plan).

## Things to know

<Callout type="warning" title="Only add code you trust">

Injected code runs on every page that your visitors and learners open. A faulty or malicious script can break your site or leak visitor data. Use snippets only from providers you trust.

</Callout>

- You need the `school:write` permission to change code injection.
- API keys can't change code injection. It is reachable from the dashboard and from an AI assistant connected through your own sign-in.
