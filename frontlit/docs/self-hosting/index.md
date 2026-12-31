---
title: Self-hosting
description: Install CourseLit on your own server with one command, or understand the pieces to run them with your own tools.
nav_order: 10
---

You can run CourseLit on your own infrastructure. The platform is open source, and each release publishes ready-made container images.

The simplest way is the installer, which sets up everything on one Linux server with one command, including media storage, email and HTTPS certificates. See [Install on one server](/docs/self-hosting/install).

```bash
npx courselit@next install
```

The rest of this section describes the pieces, the configuration they need and how they fit together, so that you can also deploy them with the tools you already use.

<Callout type="warning" title="CourseLit 0.80 is in pre-release">

Expect details to change between pre-releases, and keep backups.

</Callout>

## What runs

A deployment has five parts.

| Part | Image or service | Default port | Role |
| --- | --- | --- | --- |
| API | `codelit/courselit-api` | 4000 | The REST API, the MCP server, authentication and all business logic |
| Worker | The same `codelit/courselit-api` image, started with another command | none | Background jobs such as drip emails and connecting new schools to the email service |
| Admin | `codelit/courselit-admin` | 3000 | The dashboard where you manage the school |
| Storefront | `codelit/courselit-storefront` | 3001 | The public school websites that learners use |
| PostgreSQL | Your own database | 5432 | The only data store of CourseLit |

The admin and the storefront do not talk to the database. They call the API, at the address you set in `API_URL`.

A self-hosted deployment runs one school, created by the account with the admin email (see [one school per installation](/docs/self-hosting/configuration#one-school-per-installation)). The school gets a subdomain of your platform domain, and can attach a custom domain.

## External services

The API needs two services outside the containers. The installer runs both for you on the same server; when you deploy the services yourself, you provide them.

- **Media storage.** Uploaded files, such as videos, PDFs and images, are stored by a separate media service that the API calls with a server address and an API key. The API does not start without `MEDIALIT_SERVER` and `MEDIALIT_APIKEY`. The worker needs them too.
- **Email delivery.** CourseLit sends sign-in codes, invitations and other system mail either through SMTP or through a team key of an email service. In production the API cannot send mail until you configure one of them, which means nobody can sign in with an emailed code.

Email marketing features such as sequences, broadcasts and segments are powered by a separate email service, which you connect with `SENDLIT_SERVER` and `SENDLIT_ORGANIZATION_API_KEY`. See [Configuration](/docs/self-hosting/configuration).

## Versions and image tags

Images are tagged with the release version, such as `0.80.0-alpha.11`, for the three images `codelit/courselit-api`, `codelit/courselit-admin` and `codelit/courselit-storefront`. Pre-release versions never move the `latest` tag, and `latest` still points at the older 0.x line of CourseLit, which is a different product architecture. Always pin an explicit version tag, and use the same version for all three images.

## Where to go next

<Cards>

<Card title="Install on one server" href="/docs/self-hosting/install" icon="Rocket">

Set up and update everything with one command.

</Card>

<Card title="Deploy the services" href="/docs/self-hosting/deploy" icon="Server">

Run the services with your own tools instead of the installer.

</Card>

<Card title="Configuration" href="/docs/self-hosting/configuration" icon="Settings">

Every environment variable, grouped by service.

</Card>

<Card title="Domains and reverse proxy" href="/docs/self-hosting/domains-and-proxy" icon="Globe">

How hostnames reach the right service, and how custom domains work.

</Card>

<Card title="Single sign-on (SSO)" href="/docs/self-hosting/single-sign-on" icon="KeyRound">

Let learners sign in with a school's identity provider over SAML.

</Card>

</Cards>

If you only need to use CourseLit and not operate it, create a school on the hosted service instead, see [Getting started](/docs/getting-started).
