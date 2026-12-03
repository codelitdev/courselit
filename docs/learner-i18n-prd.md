# PRD: Learner-Side Internationalization (i18n)

**Status:** Draft
**Owner:** Rajat
**Last updated:** 2026-11-26

---

## 1. Summary

Let a school run its learner experience in a language other than English. The
school picks one language from a fixed list. Everything CourseLit itself writes
on the learner side (storefront, checkout, sign-in, learner dashboard, course
viewer, communities, learner emails and notifications) then appears in that
language, and dates, numbers and
prices are formatted for it.

v1 ships **English (`en`), Spanish (`es`), French (`fr`), German (`de`),
Brazilian Portuguese (`pt-BR`) and Italian (`it`)**. All are left-to-right
Latin-script languages, so there is no right-to-left or font work.

The admin app stays English-only.

## 2. Goals

- A school owner picks the learner language at onboarding and can change it in
  Settings.
- No English left in the learner flow, apart from what the school wrote.
- Dates, relative times, numbers, prices and plurals follow the language.
- Learner emails arrive in the school's language.
- CI fails when a string is missing from any language.
- A new language later is one message file plus one list entry.

## 3. Non-Goals

- Translating school-written content (pages, products, lessons, blog posts,
  broadcasts, sequences, email templates). The school writes these in its own
  language.
- A per-learner language choice (§6.1).
- Translating the admin app or emails to school staff.
- Right-to-left languages and non-Latin scripts (§11).
- Locale-prefixed URLs and `hreflang`.
- Translating generated legal pages (`apps/api/src/legal-templates.ts`);
  machine-translated legal text is a liability, and schools can edit them.
- Translating REST/MCP error messages for API clients.
- SendLit's unsubscribe pages and email footer links. They stay English in v1
  (§11).

## 4. Background: what exists today

- **A language setting with no effect.** `schools.locale`
  ([apps/api/src/db/schema/schools.ts](../apps/api/src/db/schema/schools.ts))
  defaults to `"en"`, and onboarding asks for it ("For your site and learner
  emails"). Nothing reads it, and it can't be changed after onboarding
  (`updateSchoolBodySchema` has no `locale`).
- **The storefront never receives it.** The storefront reads
  `publicSiteSettingsSchema` (`/v1/public/:schoolId/site/settings`), which has
  no `locale`.
- **Any value is accepted.** The contract allows any 2–35 character string,
  and the classic-app import
  ([apps/api/src/migrations/domains.ts](../apps/api/src/migrations/domains.ts))
  copies the old value as is (`en-US`, `pt`, `hi`, ...).
- **The onboarding list is wrong** for this plan: `en, es, fr, de, hi, pt` in
  [flow.ts](../apps/admin/components/onboarding/wizard/flow.ts). Hindi goes,
  Italian comes in.
- **No translation library.** All text is hard-coded English.
- **English formatting is hard-coded.** The storefront sets `lang="en"`;
  receipts format money with `"en-US"`
  ([purchase-notifications.ts](../apps/api/src/purchase-notifications.ts));
  other formatting uses whatever the server or browser defaults to.
- **Notifications are stored as finished English text**
  (`createLearnerNotification`, 6 callers).
- **The storefront shows raw server error messages** in about 50 places. The
  API has stable error codes for most errors, but some learner paths return only
  a message (quiz validation returns `"too many answers"`).
- **Shared packages have English built in:** `@frontlit/text-editor` (community
  post composer), `@frontlit/media-uploader`, `@frontlit/page-builder`,
  `@codelitdev/design-system`.
- **SendLit's unsubscribe pages and email footer are English**, and SendLit has
  no language setting. Out of scope for v1.
- **Storefront settings are cached for 60 seconds**
  ([courselit-public.ts](../apps/storefront/lib/courselit-public.ts)), so a
  language change shows up within about a minute, like any other setting.
- **`Intl` works in production.** The `oven/bun:1.4.4-alpine` image formats
  German currency, Brazilian Portuguese dates, French plurals and Italian
  relative times correctly.
- **`main` has nothing to copy**: only English string constants.

| Surface | Approximate size |
|---|---|
| Storefront | 95 `.tsx` files, ~500–700 strings |
| Page blocks | runtime strings only (~1.6k lines) |
| Learner emails | sign-in code, product invite, lead magnet, community invite, receipt / renewal / free access, notification emails |
| Learner notifications | 6 call sites |
| Shared packages | 4 need a labels option |

## 5. Use cases

- A Spanish-speaking creator picks Español at onboarding, writes their content
  in Spanish, and their learners never see an English button, email or error.
- A German creator switches to Deutsch in Settings; within a minute the
  storefront and all new emails are German.
- A learner gets a receipt formatted the way they expect (`1.234,56 €`).

## 6. Product requirements

### 6.1 One language per school

Every learner of a school sees the school's language. The school's own content
is in one language, so a per-learner choice would put Spanish buttons around
English course text. It also keeps caching simple: the language is school data,
never read from headers or cookies, so there are no extra cache variants. A
per-learner choice can come later if schools ask.

### 6.2 Languages

| Code | Language |
|---|---|
| `en` | English (default and fallback) |
| `es` | Español (neutral Latin American) |
| `fr` | Français |
| `de` | Deutsch (informal `du`) |
| `pt-BR` | Português (Brasil) |
| `it` | Italiano |

The code is also the `Intl` locale for formatting.

### 6.3 Choosing and changing the language

- **Onboarding** offers the six languages, each shown in its own language,
  prefilled from the browser when supported (`pt-*` → `pt-BR`, `es-*` → `es`),
  else English.
- **Website settings** gets a Language tab: "The language learners
  see on your site and in emails. Your own content is not translated."
- **API:** `createSchoolBodySchema` and `updateSchoolBodySchema` accept only
  the six codes. This extends the existing `updateSchool` operation, so REST and
  MCP stay in step with no new tool; update its description in
  `operation-descriptions.ts`.
- Emails and notifications already sent keep their language.

### 6.4 What is translated

- **Storefront:** all text CourseLit writes: navigation, catalog and product
  pages, checkout, sign-in and join, dashboard,
  account and purchases, course viewer (drip, quiz, SCORM, downloads,
  discussions), communities, certificates, toasts, empty and error states,
  accessibility labels, page titles, `<html lang>`, `og:locale`
  and the RSS `<language>`.
- **Page blocks:** text the block adds at runtime ("Sold out", "/month",
  login-block labels, counts, dates). Text the school typed is never touched.
- **Learner emails:** the emails listed in §4, with `<html lang>`.
- **Learner notifications:** title and body from the 6 callers.
- **Errors:** every error a learner can hit shows a translated message chosen by
  error code, with a translated generic fallback. Raw server messages are never
  shown to learners.
- **Shared packages:** their learner-visible labels.

### 6.5 Formatting

Dates, relative times, numbers and prices go through one set of
formatters with the school's language, so server and client output match.
Currency stays the school's setting; only its formatting changes. Plurals use
ICU rules.

### 6.6 Writing messages

- Whole sentences only; never join translated fragments.
- Plurals and choices with ICU `plural` / `select`.
- Names, titles and other user or school values are passed as arguments, never
  put into the message text.
- Neutral wording about the learner (we don't know their gender).

### 6.7 Translations

- English is written first, by whoever builds the feature.
- `bun run i18n:draft` fills missing keys in the other languages with Claude,
  using a short glossary (course, lesson, community, space, membership,
  sign-in code). Maintainers run it for external
  contributors who can't.
- There are no native speakers of these languages on the team, so review is
  done by AI too. Before launch, a separate review pass (a fresh Claude session
  that didn't write the draft) checks checkout, sign-in, payment errors and
  emails in each language. It compares each message with the English, checks
  the glossary terms and the tone, and translates the result back into English
  to catch changes in meaning. Its fixes go in like any other change.
- Everything is then corrected from feedback (Discord, support).

## 7. Architecture

### 7.1 Shared package `@courselit/learner-i18n`

```
locales.ts                    the six codes, labels, resolveLearnerLocale(value), ogLocaleFor(value)
messages/<locale>/<ns>.json   ICU catalogues, one file per namespace
catalogues.ts                 generated import map (bun run i18n:catalogues)
messages.ts                   getLearnerMessages (English fallback), key types
translator.ts                 createLearnerTranslator(locale): t + format, for server and non-React code
```

- Messages are ICU MessageFormat JSON, namespaced (`account`, `auth`, `blocks`,
  `catalog`, `certificates`, `checkout`, `common`, `community`, `course`,
  `dashboard`, `editor`, `emails`, `errors`, `layout`).
- Key types come from the English catalogues (use-intl `AppConfig`), so a wrong
  key fails `typecheck`.
- The language list is the single source for the contract, onboarding and
  Settings.
- `resolveLearnerLocale(value)` turns any stored value into a supported code:
  exact match, simple prefix alias (`pt*` → `pt-BR`, `en-US` → `en`), else `en`.
  Every reader uses it, which covers imported and old values without a data
  migration.
- Catalogues are loaded from a fixed map of the six codes, never from a path
  built from the stored value.

### 7.2 Storefront

- Add `locale` to `publicSiteSettingsSchema`. The storefront already fetches
  these settings for every page, so the language costs no extra request.
- Use **use-intl** directly, without locale routing. (next-intl's request
  config didn't fit our per-school layout, so we took the fallback planned in
  §12.) The locale comes from the school's site settings, never from headers or
  cookies.
- The school layout is the root layout and renders `<html lang={locale}>`.
- `getStorefrontTranslator(schoolId)` in server code; `useTranslations` in
  client components under one `IntlProvider` in the school layout, passing only
  the namespaces client components need.
- All formatting goes through use-intl's formatter instead of bare
  `toLocaleString()`.
- A missing key falls back to English, never to the key name.

### 7.3 Page blocks

Blocks use the storefront's provider (`blocks` namespace). The admin app also
renders blocks, and `useTranslations` throws without a provider, so each admin
place needs one:

- the page editor (`components/content/website-page-editor.tsx`): the school's
  language, so previews match the live site
- the onboarding previews (`components/onboarding/wizard/previews.tsx`): the
  language picked in the wizard
- the admin login page (`app/login/page.tsx`): English

### 7.4 API

- `createLearnerTranslator(locale)` (on `use-intl`'s `createTranslator`)
  renders learner email subjects, HTML and text, and notification text, with
  the same messages and formatters as the storefront. The `"en-US"` money
  format goes.
- Notifications are rendered in the school's language when created and stored
  as today.

### 7.5 Escaping

- Values are passed as ICU arguments, so a title with `{` can't break a message.
- The storefront uses use-intl's rich-text API (`t.rich`, `t.markup`) for messages with a link or
  bold word; never `dangerouslySetInnerHTML` on a translated string.
- Email HTML escapes every argument with the existing `escapeHtml` before
  translating.

### 7.6 Errors

The storefront maps error codes to `errors` keys with a helper
(`learnerErrorMessage(t, error)`), with a translated generic fallback for
unknown codes or errors without one.

### 7.7 Shared packages (upstream first)

Add an optional `labels` prop with English defaults to `@frontlit/text-editor`,
`@frontlit/media-uploader`, `@frontlit/page-builder` and
`@codelitdev/design-system`, release, upgrade here, and pass translated labels.
Existing callers are unaffected.

### 7.8 Data model

No schema change. `schools.locale` stays `text default 'en'`; the contract
validates writes and `resolveLearnerLocale` handles reads.

## 8. Testing

- **Catalogue test:** every language has the keys of the English catalogue, every message
  parses, arguments match English.
- **Untranslated-string check** on `apps/storefront` and `packages/page-blocks`
  JSX text, with an allowlist.
- **Unit tests:** `resolveLearnerLocale` (codes, aliases, junk); formatters per
  language; each learner email in a non-English language, including a title
  with `<script>` and `{`; the error-code fallback; the contract rejecting
  unsupported codes; public site settings returning the locale.
- **E2E smoke** (local, then QA), for each language: sign up, sign in with a
  code, buy a free and a paid product, open a lesson, take a quiz, post in a
  community, check the emails. Then change the
  language in Settings and check the storefront follows.

## 9. Documentation

In `frontlit/docs`: a "Site language" section in school settings (with a
screenshot, the one-minute delay, and that sent emails keep their language), a
note in the onboarding guide, and a clear statement that school-written content
isn't translated.

## 10. Phasing and effort

Engineer-days for one engineer familiar with the codebase.

| # | Work | Days | Depends on |
|---|---|---|---|
| 1 | `@courselit/learner-i18n`: languages, resolver, catalogues, types, formatters, catalogue test, draft script | 2 | |
| 2 | Language setting: contract, `updateSchool`, public site settings, admin picker, onboarding list | 1 | 1 |
| 3 | Storefront: use-intl wiring, `<html lang>`, metadata, string extraction | 4–5 | 1, 2 |
| 4 | Page-block strings and admin preview provider | 1 | 3 |
| 5 | API: learner emails, notifications, receipt formatting | 2 | 1 |
| 6 | Error-code mapping and missing codes | 1 | 3 |
| 7 | Labels in the 4 shared packages, release, upgrade | 2 | |
| 8 | Glossary, drafts for 5 languages, AI review pass | 1 | 3–7 |
| 9 | Untranslated-string check, e2e smoke local and QA, docs | 2 | all |
| | **Total** | **~16–17** | |

Steps 3, 5 and 7 can run in parallel once 1 and 2 land: about two weeks split
up, about three for one engineer.

## 11. Future work

- More languages when users ask: Japanese and Turkish are just catalogues;
  Hindi needs a Devanagari font stack; Arabic and Hebrew need right-to-left
  support across the page-builder primitives.
- A per-learner language, if schools with mixed audiences ask.
- SendLit unsubscribe pages and footer in the school's language (a per-team
  language in SendLit, set by CourseLit).
- Codes for learner errors that return only a message today (quiz validation,
  SSO failures, upload limits), so they get specific messages instead of the
  generic one.
- School overrides of individual words ("Community" → "Club").
- Multi-language content, admin translation, Turnstile widget language, and
  starter content generated in the school's language.

## 12. Risks

| Risk | Mitigation |
|---|---|
| Strings slip through | Catalogue test, untranslated-string check, e2e per language |
| Bad translation in checkout or emails | Separate AI review pass with back-translation for that scope; fixes from learner and school feedback |
| Longer German or French text breaks layouts | Checked in e2e; fixed in page-builder primitives, not per string |
| next-intl doesn't fit Next 16 / Bun | Happened: we use `use-intl` directly with a small provider (§7.2) |
| Shared-package releases block this repo | Start step 7 early; English defaults keep everything working meanwhile |

## 13. Decisions

- One language per school (§6.1).
- Translations are drafted and reviewed by AI; the trust-critical scope gets a
  separate review pass (§6.7).
- Language changes appear within about a minute, the same as every other site
  setting; no extra cache invalidation.
- Per-school word overrides are future work, with nothing built for them now.
- `use-intl` directly instead of next-intl (§7.2).

## 14. Success criteria

- With any of the six languages, the e2e flow (§8) shows no CourseLit-written
  English.
- Learner emails arrive in the school's language with
  correct price and date formats.
- CI fails on a missing translation or an untranslated storefront string.
- After launch: share of schools on a non-English language, and requests for
  languages we don't support yet.
