---
title: The school app and push notifications
description: Learn how learners install your school's website as an app on their phone or computer, and turn on push notifications so they come back when something new happens.
nav_order: 122
---

Your school's website works as an app. Learners can add it to the home screen of their phone, tablet or computer and open it like any other app, without an app store. Once it is installed, or in any browser that supports it, they can also get push notifications: system notifications that arrive even when the site is closed.

There is nothing to set up. Every school's app carries the school's name, logo and theme colors.

## What the app looks like

- **Name:** your school's title. On the home screen, a long title is shortened to its first word.
- **Icon:** your logo, centered on your theme's background color. A logo in PNG, JPEG or SVG works best. When the logo can't be used for an icon (for example a WebP or GIF file), the icon shows the first letter of your school's title on your theme's accent color.
- **Opens on:** the learner's dashboard. Learners who are signed out see the sign-in page first.
- **Shortcuts:** on Android and desktop, pressing and holding the icon offers **Dashboard** and **Notifications**.

If a page can't load because the device is offline, the app shows a short "You're offline" page with a **Try again** button instead of the browser's error page.

## How learners install it

When the browser supports installing, the learner's dashboard shows a card called **Get the [school] app** with an **Install app** button.

| Device | How to install |
| --- | --- |
| Android (Chrome, Edge, Samsung Internet) | **Install app** on the dashboard card, or **Add to Home screen** in the browser menu. |
| Windows, macOS, ChromeOS (Chrome, Edge) | **Install app** on the dashboard card, or the install icon in the address bar. |
| iPhone and iPad (Safari) | The card explains the steps: tap the **Share** button, then **Add to Home Screen**. |

**Not now** hides the card for 30 days on that browser.

## Push notifications

Push notifications use the same activities as the in-app notifications under the bell icon. Each activity whose **App** switch is on in the learner's [notification settings](/docs/learners/account#notifications) is also sent to every device the learner turned push on for. Turning **App** off for an activity stops both.

Learners turn push on in either of two places:

- On the dashboard, once the app is installed (or straight away where installing isn't offered), a **Turn on notifications** card appears. **Turn on** asks the browser for permission.
- Under **Account** > **Notifications**, the **This device** card has a **Push notifications on this device** switch.

Push is per device: a learner who uses a phone and a laptop turns it on on each. Signing out turns push off for that device, so a shared computer doesn't keep showing a previous learner's notifications. Tapping a notification opens the page it is about.

| Device | Push notifications |
| --- | --- |
| Android, Windows, macOS, ChromeOS, Linux | In Chrome, Edge, Firefox and Safari, installed or not. |
| iPhone and iPad | Only in the app added to the Home Screen, on iOS and iPadOS 16.4 or later. In Safari itself, the switch explains this. |

If a learner blocked notifications for your site in the browser, the switch can't be turned on and says so; they need to allow notifications for the site in the browser's settings first.

On a self-hosted installation, push notifications need a key pair in the API's configuration. See [Configuration](/docs/self-hosting/configuration#optional-integrations). Without it, installing still works and the push switches are hidden.
