---
title: Cookie consent banner
description: Ask visitors for consent before your analytics, ad pixels and other added code run, choose a category for each code box, and see the consent log CourseLit keeps for you.
nav_order: 82
published: false
---

If you add analytics, advertising pixels or chat widgets to your website through [code injection](/docs/website/code-injection), the law in the EU and the UK usually requires you to ask visitors before those scripts set cookies. CourseLit's cookie banner does this for you: your code waits until a visitor agrees to its category, and every choice is logged so you can prove it.

<Callout type="info" title="Not legal advice">

This page explains how the banner works. It isn't legal advice. Your school decides which scripts it adds and what it tells visitors.

</Callout>

## When the banner shows

The banner appears only when your code needs consent. A site with no added code, or with code you marked **Necessary**, shows no banner and sets no consent cookie.

When it shows, visitors see a box at the bottom right of the page (a bar along the bottom on phones) in your site's theme, with:

- a title and a short description;
- a link to your privacy policy;
- three buttons of equal weight: **Accept all**, **Reject all** and **Manage preferences**.

The site stays usable while the banner is open. Until a visitor chooses, nothing that waits for consent runs, and the banner shows on every page.

**Manage preferences** opens a list of the categories your code uses, each with its description, the services it covers and an on/off switch. Switches start off. **Necessary** is listed first, marked **Always active**.

## Categories

| Category | Use it for |
| --- | --- |
| **Necessary** | Code your site can't work without. It runs at once and is never asked about. |
| **Preferences** | Code that remembers a visitor's choices, such as language or region. |
| **Analytics** | Code that measures visits, such as Google Analytics or Plausible. |
| **Marketing** | Advertising and tracking pixels, such as the Meta Pixel or Google Ads. |

The banner lists only the categories your code uses. CourseLit's own sign-in and theme cookies are necessary and never need consent.

## Choose a category for each code box

Go to **Website** then **Settings** and open the **Code Injection** tab. Under each code box, the **Cookie category** setting decides what that box's code waits for:

- **Analytics and marketing** (the default): runs only after a visitor accepts both analytics and marketing.
- **Analytics**, **Marketing** or **Preferences**: runs after a visitor accepts that category.
- **Necessary**: runs at once, without asking. Choose it only for code your site needs to work.

Scripts, iframes, images, `noscript` blocks, embedded objects and stylesheets or fonts loaded from another site all wait. Inline styles and `meta` tags, such as a site verification tag, always load.

### Mixed code: tag each snippet

When one box holds snippets of different kinds, tag each snippet with the category it needs. This is the same markup common consent tools use, so snippets written for them work unchanged:

```html
<script type="text/plain" data-category="analytics" data-src="https://www.googletagmanager.com/gtag/js?id=G-XXXX"></script>
<script type="text/plain" data-category="marketing">
  // your pixel code
</script>
```

- `type="text/plain"` stops the browser from running the script until the visitor accepts its category.
- `data-category` names the category: `necessary`, `preferences`, `analytics` or `marketing`. The names other tools use also work: `essential`, `functional`, `statistics`, `advertising` and `ads`.
- Use `data-src` instead of `src` for an external script, iframe or image, and `data-type="module"` for a module script.
- `data-category="!analytics"` runs the snippet only when the visitor has **not** accepted analytics, for example a fallback.

Tagged snippets wait for their own category instead of the box's, and the categories they name are added to the banner.

## Google Consent Mode

When the banner is on, your site tells Google tags that consent is denied before any of your code runs, and updates them after each choice (Google Consent Mode v2):

| Visitor accepts | Google consent signals granted |
| --- | --- |
| Analytics | `analytics_storage` |
| Marketing | `ad_storage`, `ad_user_data`, `ad_personalization` |
| Preferences | `functionality_storage`, `personalization_storage` |

Google tags still load only after the visitor accepts their category.

## Customise the banner

The **Cookie banner** section of the **Code Injection** tab holds:

- **Ask visitors for consent**: on by default. Turn it off and all of your code runs as soon as a page loads, as it did before. A warning reminds you that you're then responsible for getting consent another way.
- **Title** and **Description** of the banner. Leave them empty to use the default text, which follows your [site language](/docs/website/site-language).
- **Privacy policy link**: a path on your site, such as `/privacy`, or a full link. Empty links your **Privacy policy** page once it is published.
- For each category your code uses: its **Description** and **Services used**, for example "Google Analytics, Meta Pixel".

Click **Save**. You need the `school:write` permission.

## When visitors are asked again

A visitor's choice lasts 182 days. CourseLit also asks every visitor again whenever what the banner shows changes: the categories your code uses, the title, the description, a category's description or services, the privacy policy link or the site language. Editing your code without changing its categories doesn't ask anyone again.

## Changing a choice later

Visitors change their choice from a **Cookie settings** link in your site's footer, next to the legal links. You can add the same link anywhere, for example in a page-builder footer: make a link whose address is `#cookie-settings`.

When a visitor turns a category off, the page reloads so the code that already ran stops.

## The consent log

CourseLit keeps a record of each choice, so you can show what a visitor agreed to and when:

- a random consent ID, also stored in the visitor's consent cookie;
- the date and time;
- the categories they accepted, and whether they clicked **Accept all**, **Reject all** or chose categories themselves;
- the banner revision, with the exact wording, categories, services and privacy policy link the banner showed;
- their IP address with the last part removed (the last two numbers of an IPv4 address, most of an IPv6 address), and their browser.

When a visitor signs in, their earlier choices on the same browser are linked to their account. You see a learner's choices on their contact page, in the **Cookie consent** card.

Entries are deleted 12 months after they were made.

- A learner's [data export](/docs/learners/export-learner-data) includes their entries.
- When you [delete a learner](/docs/learners/delete-learner), their entries stay as anonymous records, no longer linked to them.

## Related pages

- [Add code to every page](/docs/website/code-injection)
- [GDPR and privacy](/docs/policies/gdpr)
- [Site language](/docs/website/site-language)
