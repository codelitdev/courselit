---
title: Site language
description: Choose the language learners see on your website, at checkout, in their dashboard and in the emails your school sends.
nav_order: 87
---

Your school has one language for everything learners see. CourseLit writes its own text in that language: buttons, menus, checkout, sign-in, messages and the emails your school sends to learners. You choose it when you [create your school](/docs/getting-started/create-a-school) and can change it at any time.

## Languages

| Language | Notes |
| --- | --- |
| English | The default |
| Español | Neutral Latin American Spanish, addressing learners as "tú" |
| Français | Addresses learners as "vous" |
| Deutsch | Addresses learners as "du" |
| Português (Brasil) | Brazilian Portuguese |
| Italiano | Addresses learners as "tu" |

## Change the language

1. Go to **Website**, then **Settings**, and open the **Language** tab.
2. Pick a language. It saves as soon as you choose it.

Your website can take about a minute to switch. See [How quickly changes appear](/docs/website#how-quickly-changes-appear). Emails and notifications already sent stay in the language they were sent in.

You need the `school:write` permission. See [Permissions](/docs/settings/permissions). AI assistants and API clients can change it too, through the `updateSchool` operation (`update_school` over MCP) with a `locale` of `en`, `es`, `fr`, `de`, `pt-BR` or `it`.

## What changes

- **Your website:** the links CourseLit adds to your header, such as **Products** and **Blog**, the products and blog pages, sales pages, and the text that blocks add on their own, such as "Buy now", "Free" or "/month".
- **Checkout and sign-in:** every step, including payment messages and errors.
- **The learner dashboard:** courses, the lesson viewer, quizzes, downloads, certificates, purchases, account and notifications.
- **Your community:** buttons, menus, counts and messages.
- **Learner emails:** sign-in codes, receipts, access emails and notifications.
- **Formatting:** dates, numbers and prices follow the language. Your currency doesn't change; only how prices are written does, for example `€1,234.50` in English and `1.234,50 €` in German.
- **For search engines and link previews:** the page language, the link preview language and your blog's RSS feed language.

## What stays as you wrote it

CourseLit doesn't translate your own content. Page text, product and lesson titles, descriptions, blog posts, community posts and the emails you write yourself all appear exactly as you typed them. Write them in the language you choose here, so learners don't see a mix of two languages.

These also stay in English:

- The admin dashboard.
- Emails to you and your team.

<Callout type="info" title="Translations">

The translations were written and reviewed with AI. If a word reads wrong in your language, tell us on Discord or through support and we'll fix it.

</Callout>
