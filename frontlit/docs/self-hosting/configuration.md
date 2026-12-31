---
title: Configuration
description: Reference for the environment variables of the CourseLit API, worker, admin and storefront, with what is required and what has a default.
nav_order: 30
---

CourseLit is configured with environment variables. The API and the worker share one set, and the admin and the storefront each need only the address of the API.

The tables mark a variable as **Required** when the process will not start, or cannot do its core job, without it.

## API and worker

The worker is the API image started with `bun apps/api/src/worker.ts`. Give it the same variables as the API.

### Core

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | Required | none | PostgreSQL connection string |
| `AUTH_SECRET` | Required | none | Secret for sessions and tokens. At least 32 characters. |
| `API_KEY_PEPPER` | Required | none | Secret mixed into the stored hash of every school API key. Use a long random value and keep it. |
| `PUBLIC_API_URL` | Recommended | `http://127.0.0.1:` followed by `PORT` | The public address of the API. It is the OAuth issuer and the base of the MCP server address, so it must be the address clients really use, including `https`. |
| `WEB_ORIGIN` | Recommended | `http://localhost:3000` | The public origin of the admin. Used for sign-in redirects, trusted origins and the default payment webhook address. |
| `PORT` | Optional | `4000` | The port the API listens on |
| `NODE_ENV` | Optional | `production` in the image | Set to `production` for deployments. In other modes, system mail is printed to the log instead of sent. |
| `INTEGRATIONS_ENCRYPTION_KEY` | Recommended | `AUTH_SECRET` | Key that encrypts credentials that schools save, such as payment provider keys. Use a dedicated random value. |
| `BILLING_MODE` | Recommended | `cloud` | Use `oss` for a self-hosted deployment. It runs one school and makes every plan feature available to it, including [single sign-on](/docs/self-hosting/single-sign-on). `cloud` is for CourseLit's hosted service and requires its billing provider settings. |
| `SUPER_ADMIN_EMAIL` | Required with `oss` | none | The email of the account that creates the installation's school. The API and the worker don't start in `oss` mode without it. See [one school per installation](#one-school-per-installation). |
| `SEED` | Do not set | unset | Seeds sample data for development. Leave it unset. |

### One school per installation

A self-hosted installation (`BILLING_MODE=oss`) runs one school. Only the account that signs in with `SUPER_ADMIN_EMAIL` can create it, and once it exists nobody can create another. If that school is deleted, the super admin can create a new one.

Anyone can still sign in. Others join the school when its owner invites them to the team; until then the admin tells them to ask for an invitation. Hosting many schools is what CourseLit's hosted service is for.

### Domains

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `PLATFORM_SITE_DOMAIN` | Required in production | `localhost` in development | The domain whose subdomains serve school websites, for example `example.com`. Some checks fall back to `courselit.app` when it is unset, so always set it. |
| `STOREFRONT_PORT` | Optional | none | Only for non-standard storefront ports, such as local setups. Added to storefront addresses the API builds. |
| `CUSTOM_DOMAIN_CNAME_TARGET` | Optional | `sites.` followed by `PLATFORM_SITE_DOMAIN` | The hostname schools point their custom domain to |
| `CUSTOM_DOMAIN_TXT_RECORD_NAME` | Optional | `_courselit-verification` | The name of the DNS TXT record that proves a school owns its domain |
| `CUSTOM_DOMAIN_A_RECORDS` | Optional | none | Comma-separated IP addresses shown to schools as A records for apex domains |
| `PAYMENT_WEBHOOK_BASE_URL` | Optional | `WEB_ORIGIN` followed by `/api` | The public address payment providers call with events. Set it when the admin origin cannot be reached from the internet. |

### Proxy and website cache

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `TRUST_PROXY` | Needed when your proxy has a public address | Private and loopback addresses | Which proxies the API trusts to report a visitor's address. Set a number of hops, such as `1`, or a comma-separated list of addresses and subnets. Without it, all visitors behind a proxy with a public address count as one address for rate limits. |
| `STOREFRONT_INTERNAL_URL` | Recommended | none | The address at which the API reaches the storefront, for example `http://storefront:3001`. The API uses it to tell the storefront that a website changed. |
| `STOREFRONT_REVALIDATE_SECRET` | Recommended | none | A long random value shared with the storefront. Without both this and `STOREFRONT_INTERNAL_URL`, website changes appear only when the storefront's one-minute cache runs out. It also gives the storefront its own request limit, so filling its page cache isn't limited like a single visitor. |

### Media storage

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `MEDIALIT_SERVER` | Required | none | The address of the media storage service |
| `MEDIALIT_APIKEY` | Required | none | Its API key. It stays on the server and is never sent to browsers. |

### Email

System mail covers sign-in codes, team invitations and other essential messages. Use one of the two transports. If both are set, the team key wins.

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `SENDLIT_PLATFORM_TEAM_API_KEY` | One transport is required | none | Sends system mail through the email service. Needs `SENDLIT_SERVER`. |
| `EMAIL_HOST` | One transport is required | none | SMTP host |
| `EMAIL_PORT` | Optional | `587` | SMTP port |
| `EMAIL_USER` | Optional | none | SMTP user |
| `EMAIL_PASS` | Optional | none | SMTP password |
| `EMAIL_FROM` | Optional | the SMTP server's default | The sender address |

Email marketing, contacts and segments use the email service for each school.

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `SENDLIT_SERVER` | Needed for email marketing | none | The address of the email service |
| `SENDLIT_ORGANIZATION_API_KEY` | Needed for email marketing | none | An organization key that lets the worker provision an email team for each new school and set its sending limits. Give it the scopes `organization:read`, `teams:provision`, `teams:read`, `teams:manage`, `teams:keys` and `usage:read`. |

In the email service, give the organization a default email provider and turn on granting it to new teams automatically. Each school then sends its marketing email through that provider, under the school's name, with replies going to the school's owner.

### Optional integrations

| Variable | Purpose |
| --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Turn on Google sign-in for learners and for your team. Set both, and add two redirect addresses to the Google OAuth client. See [Google sign-in](#google-sign-in). |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Turn on Cloudflare Turnstile on sign-in and public forms. Set both. |
| `TERMS_URL`, `PRIVACY_URL` | Full `https` addresses of your terms of service and privacy policy. The sign-in page for connected apps then says that people who continue agree to the terms and acknowledge the policy. Set either or both, and give the admin the same values. |
| `UNSPLASH_ACCESS_KEY` | Turn on the Unsplash image search in the media picker |
| `GIPHY_API_KEY` | Turn on GIF search in community posts |
| `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY` | Turn on [push notifications](/docs/learners/install-app#push-notifications) for learners. Generate the pair once with `bunx web-push generate-vapid-keys` and keep it: a new pair breaks every existing push subscription, and learners must turn push on again. |
| `WEB_PUSH_VAPID_SUBJECT` | A `mailto:` address or `https:` URL that push services can use to contact you about your server's pushes. Defaults to `mailto:support@courselit.app`; set your own. |

### Google sign-in

Create an OAuth client of the type **Web application** in the Google Cloud console and add both of these under **Authorized redirect URIs**:

| Address | Used for |
| --- | --- |
| `PUBLIC_API_URL` followed by `/api/auth/callback/google` | Learners on school websites, and connecting apps such as AI assistants |
| `WEB_ORIGIN` followed by `/api/auth/callback/google` | School owners and team members on the admin sign-in page |

For example, `https://api.example.com/api/auth/callback/google` and `https://admin.example.com/api/auth/callback/google`. If the admin and the API share one address, you need only that one.

People must open the admin at the exact address in `WEB_ORIGIN`. If your proxy changes the `Host` header on the way to the admin, have it send the original in `X-Forwarded-Host`. Otherwise Google sign-in returns to the wrong address and fails. Without the keys, neither sign-in page shows a Google button.

### Limits and logging

| Variable | Default | Purpose |
| --- | --- | --- |
| `RATE_LIMIT_PER_MINUTE` | `1200` per address in production, 10,000 otherwise | Requests per client address per minute. See [Rate limits and retries](/docs/developers/rate-limits-and-retries). |
| `SYSTEM_EMAIL_CONCURRENCY` | `8` | How many system emails each worker sends at the same time, from 1 to 50 |
| `SIGNUP_BLOCK_DISPOSABLE` | `true` | Refuse new admin accounts on disposable (temporary) email domains. Set to `false` to allow them. Existing accounts and learners are not affected. |
| `LOG_LEVEL` | `info` | Log verbosity |
| `POSTHOG_API_KEY`, `POSTHOG_HOST` | unset; host `https://us.i.posthog.com` | Send product analytics (sign-up, school setup, billing and learner milestones, grouped by school), error reports and logs to PostHog |
| `OTLP_LOGS_ENDPOINT`, `OTLP_LOGS_AUTHORIZATION` | PostHog's logs endpoint when `POSTHOG_API_KEY` is set | Send logs to another OpenTelemetry endpoint instead |
| `DEPLOY_ENV` | `NODE_ENV` | A label for the environment, passed to analytics, error reports and logs |

Payment provider keys for learner purchases are not environment variables. Each school enters its own Stripe or Razorpay credentials in the admin, and CourseLit stores them encrypted in the database.

## Admin

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `API_URL` | Required | `http://127.0.0.1:4000` | The address of the API that the admin server calls. It is read at runtime. |
| `PORT` | Optional | `3000` in the image | The listening port |
| `TERMS_URL`, `PRIVACY_URL` | Optional | unset | The same values as on the API. The admin sign-in page then shows the same notice. |
| `POSTHOG_API_KEY`, `POSTHOG_HOST` | Optional | unset | Browser analytics, browser errors and server rendering errors |
| `DEPLOY_ENV` | Optional | none | A label for the environment, passed to analytics |

## Storefront

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `API_URL` | Required | `http://127.0.0.1:4000` | The address of the API that the storefront server calls |
| `PORT` | Optional | `3001` in the image | The listening port |
| `STOREFRONT_REVALIDATE_SECRET` | Recommended | none | The same value as on the API. Without it, website changes wait for the one-minute cache. |
| `SCORM_CACHE_DIR` | Optional | A `courselit-scorm` folder in the system temp directory | Where SCORM packages are unpacked for learners |
| `POSTHOG_API_KEY`, `POSTHOG_HOST` | Optional | unset | Server rendering error reports. Learners' browsers are never tracked. |
| `DEPLOY_ENV` | Optional | none | A label for the environment, passed to error reports |
