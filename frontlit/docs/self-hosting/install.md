---
title: Install on one server
description: Install a self-hosted CourseLit on one Linux server with one command, then keep it running, backed up and up to date.
nav_order: 15
---

The `courselit` installer sets up everything CourseLit needs on one Linux server: the database, the API, the admin, the storefront, media storage, email and HTTPS certificates. It asks a few questions, starts the services and prints the address where you create your school.

On a fresh server, this one command installs what's missing (Docker, Docker Compose and Node.js), then starts the installer:

```bash
curl -fsSL https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/packages/cli/install.sh | bash
```

If Docker and Node.js 24 are already there, run the installer directly:

```bash
npx courselit@next install
```

<Callout type="warning" title="This is a pre-release">

CourseLit 0.80 is in pre-release, so expect rough edges and keep backups. Pre-releases of the installer are published under npm's `next` tag, which is why the commands on this page say `courselit@next`. Without it, `npx` runs an older placeholder package.

</Callout>

## Before you start

You need:

- **A Linux server** that the internet can reach, with ports **80** and **443** free and open in your firewall or your cloud provider's security settings.
- **Enough room to run it.** At least 2 CPUs, 4 GB of memory and 20 GB of disk. If you keep uploaded files on the server itself, at least 4 CPUs, 8 GB of memory and 40 GB of disk. Video processing is the largest load.
- **Docker** with Docker Compose 2.20 or later, and **Node.js 24** or later. The setup script installs them if they're missing, on Ubuntu, Debian, Amazon Linux, Fedora, CentOS, RHEL, Rocky Linux, AlmaLinux, Oracle Linux and Alpine 3.23 or later (run `apk add bash curl` there first). Elsewhere, install them yourself: see Docker's [install guide](https://docs.docker.com/engine/install/) and [nodejs.org](https://nodejs.org).
- **A user that can use `sudo`**, or root, if the script has something to install.
- **An email account that can send over SMTP**, such as from Amazon SES, Postmark, Resend, SendGrid, Mailgun or your email host. CourseLit uses it for sign-in codes, receipts and your school's newsletters. You need its host, username and password, and an address you're allowed to send from. The port must support STARTTLS, usually **587** or **2525**. Port 465 doesn't work.
- **A domain name**, optional. Without one, the installer gives you a free address based on your server's IP address, such as `203-0-113-5.sslip.io`. That's fine for trying CourseLit, but links in sent emails and uploaded files keep that address, so pick your real domain before you invite learners.

<Callout type="info" title="One school per installation">

A self-hosted installation runs one school. Only the admin email you give the installer can create it. Hosting many schools is what CourseLit's hosted service is for.

</Callout>

## Install

<Steps>

<Step>

### Run the installer

Connect to your server and run:

```bash
curl -fsSL https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/packages/cli/install.sh | bash
```

The script checks for Docker, Docker Compose and Node.js, and installs what's missing with `sudo`: Docker from Docker's own packages or your distribution's, and Node.js from nodejs.org, checked against its published checksums. It adds your user to the `docker` group, so that you can use Docker without `sudo`; that group can control Docker, which amounts to root access on the server. Then it starts the installer.

Pass options to the installer after `bash -s --`, such as `curl -fsSL … | bash -s -- --local-certs`. If Docker and Node.js are already there, `npx courselit@next install` does the same.

</Step>

<Step>

### Answer the questions

Press Enter to accept the suggested answer shown in grey.

| Question | What to enter |
| --- | --- |
| Installation name | Any short name. Keep `courselit` if you only have one. |
| Domain | Your domain, such as `example.com`, without `https://`. Leave it empty if you don't have one. |
| Admin email | Your email. Only this account can create the school. |
| Where should uploaded files live? | See [Where uploaded files live](#where-uploaded-files-live). |
| SMTP host, port, username, password | From your email provider's SMTP settings. |
| From name and address | How your emails are signed, such as `My School` and `no-reply@example.com`. |

At the end, the installer lists your answers. Choose **Install** to go on, or **Change answers** to go through the questions again with your answers filled in. You can press **Ctrl+C** at any time before you choose **Install**. Nothing changes until then.

</Step>

<Step>

### Add two DNS records

If you entered a domain, add two DNS records at your domain registrar, both pointing at your server's IP address:

| Type | Name | Value |
| --- | --- | --- |
| A | `example.com`, often written `@` | Your server's IP address |
| A | `*.example.com`, often written `*` | Your server's IP address |

The installer prints these too. DNS changes can take a few minutes to work. CourseLit uses these subdomains of your domain:

| Address | What it serves |
| --- | --- |
| `admin.example.com` | The admin, where you manage your school. `example.com` redirects here. |
| `api.example.com` | The API |
| `<school>.example.com` | Your school's website |
| `media.example.com`, `files.example.com` | Uploads and downloads, when files are stored by this server |
| `mail.example.com` | Links in marketing emails, such as unsubscribe links |

</Step>

<Step>

### Wait for it to start

The installer downloads CourseLit and starts it. The first start takes a few minutes. It then sends a test email to your admin email and checks that the admin address answers.

</Step>

<Step>

### Create your school

Open the admin address the installer prints, such as `https://admin.example.com`. Sign in with your admin email, using the code that arrives by email, and create your school.

</Step>

</Steps>

## Where uploaded files live

The installer offers three places for uploaded files such as videos, PDFs and images.

| Option | When to pick it |
| --- | --- |
| **On this server, storing files on its disk** | The simplest choice. Nothing to set up; the files are kept in a Docker volume on the server. |
| **On this server, storing files in AWS S3, Cloudflare R2 or another S3 service** | You want the files kept off the server. Create two buckets first, a private one and a public one that anyone can read, and an access key that can read, write and delete in both. |
| **Managed MediaLit** | You have an API key for managed MediaLit, or for a MediaLit server you already run, such as the one your CourseLit v0 school used. The installer asks for the server address, offering managed MediaLit's, and the key. Nothing else is installed for media. |

For S3 storage, the installer asks for the endpoint, region, keys, both bucket names and the public address of the public bucket. Before it saves them, it tries both buckets with a small test file and tells you what to fix if something doesn't work. The storage must be reachable from Docker containers, so don't use `localhost` or `127.0.0.1` as its address.

## Where things are

Everything for an installation lives in `~/.courselit/<name>/`.

| File | What it is |
| --- | --- |
| `docker-compose.yml` | The services that make up CourseLit |
| `.env` | Passwords and keys. Only your user can read it. Keep it safe and back it up. |
| `Caddyfile` | The web server's settings, which get HTTPS certificates for you |
| `courselit.json` | Your answers, so that a re-run can offer them again |

The installer rewrites these files each time it runs. Settings you add to `.env` yourself are kept, and changes to the services go in a `docker-compose.override.yml` next to `docker-compose.yml`. The variables you can add are listed in [Configuration](/docs/self-hosting/configuration).

## Everyday tasks

Run these from the installation's folder, such as `cd ~/.courselit/courselit`.

| To | Run |
| --- | --- |
| See what's running | `docker compose ps` |
| See the logs | `docker compose logs -f`. Press Ctrl+C to stop watching. |
| Stop CourseLit | `docker compose down` |
| Start it again | `docker compose up -d --wait` |
| Change an answer, such as the SMTP password | `npx courselit@next install`, then change that answer |

## Back up

Copy these somewhere off the server, regularly:

```bash
cd ~/.courselit/courselit
docker compose exec -T postgres pg_dumpall -U postgres > courselit-backup.sql
cp .env courselit-backup.env
```

The database holds your school, and `.env` holds the keys that unlock parts of it, so you need both to restore. If you keep uploaded files on the server, they're in the Docker volume `courselit-<name>_storage-data`. Back that up as well.

## Update

Run the installer again. `@next` picks the newest pre-release:

```bash
npx courselit@next install
```

It keeps your passwords and answers, and moves CourseLit to the installer's version. Before it changes anything, it backs up the databases and `.env` into the installation's `backups` folder and prints where. If the backup fails, nothing changes. Uploaded files kept on the server aren't part of this backup.

To go back to the version before an update, write its files again, stop CourseLit, and restore its backup into the database alone before starting everything. Use the file names the installer printed:

```bash
npx courselit@<old version> install --no-start
cd ~/.courselit/courselit
docker compose down --remove-orphans
docker compose up -d --wait postgres
gunzip -c backups/<time>-<old version>.sql.gz | docker compose exec -T postgres psql -U postgres
docker compose up -d --wait
```

`psql` reports that it can't drop or create the `postgres` role. That's expected.

## Something went wrong?

Every problem can be fixed and the installer run again. It picks up where things stand.

| Message | What to do |
| --- | --- |
| Docker isn't installed, or its daemon isn't running | Run the setup script from [Install](#install), which installs and starts Docker. Or start it yourself with `sudo systemctl start docker`. If your user can't use Docker, add it to the `docker` group, then sign out and back in. |
| The address doesn't answer, on a laptop or a computer at home | The internet can't reach a computer behind a home or office router. To try CourseLit on it, run `npx courselit@next install --local-certs --domain 127.0.0.1` and open `https://admin.127-0-0-1.sslip.io`. Browsers warn about the certificate until you trust Caddy's root certificate, which the installation keeps in the `caddy` container at `/data/caddy/pki/authorities/local/root.crt`. |
| Port 80 (or 443) is in use | Another web server is running. Stop it, or use a server that doesn't run one. |
| The SMTP server didn't accept a test email | Check the SMTP settings with your email provider, then run the installer again and fix them. Use port 587 or 2525, not 465. |
| Port 80 answers, but HTTPS on port 443 doesn't | The server's firewall lets HTTP through but blocks HTTPS. Open TCP port 443 in the firewall or in your cloud provider's network settings. Amazon Lightsail, for one, opens only ports 22 and 80 by default: add an HTTPS rule under the instance's **Networking** tab. The certificate arrives on the first visit after that; there's no need to run the installer again. |
| The address doesn't answer yet | CourseLit is running, but it can't be reached from outside. Check that the DNS records point at this server and that ports 80 and 443 are open. HTTPS certificates are fetched on the first visit, so the first page can take a few seconds. |
| Couldn't upload to … or Couldn't download a test file … | Your S3 buckets didn't work with a test file. The message names the step that failed and what to fix, such as the keys, a bucket name, or a public address that doesn't serve the public bucket. Fix it with your storage provider, then answer the questions again. |
| Couldn't run MediaLit's storage check | Docker couldn't download or start the image that checks S3 storage. Check your internet connection and run the installer again. |
| Couldn't back up the databases before updating | Nothing changed. Fix what the message says and run the installer again. If you have a backup of your own, `--no-backup` updates without one. |
| These services didn't start | The message shows the end of their logs. See more with `docker compose logs <service>` in the installation's folder. |

## Install from a script or an AI agent

The installer asks questions only when a person is at a terminal. Otherwise, or with `--no-input`, it never asks: every answer must be a flag, and it stops with a list of any that are missing. Passwords and keys come from environment variables, so they stay out of your shell history.

```bash
COURSELIT_SMTP_PASSWORD='…' npx courselit@next install --no-input --json \
  --domain example.com --admin-email owner@example.com --media rustfs \
  --smtp-host smtp.example.com --smtp-user apikey \
  --email-from-address no-reply@example.com
```

| Environment variable | When |
| --- | --- |
| `COURSELIT_SMTP_PASSWORD` | When your SMTP server needs a password |
| `COURSELIT_MEDIALIT_APIKEY` | With `--media existing` |
| `COURSELIT_S3_ACCESS_KEY`, `COURSELIT_S3_SECRET_KEY` | With `--media s3` |

`--json` prints the result as JSON on standard output, and everything else goes to standard error. The exit code is `0` when it's done, `1` when it failed (the message says why), `2` when CourseLit is running but the test email or the admin address check failed, and `130` when stopped with Ctrl+C.

Run `npx courselit@next install --help` for every flag.

## Run the services yourself

The installer is the simplest way to run CourseLit. To run the services with your own tools instead, such as Kubernetes or a managed database, see [Deploy the services](/docs/self-hosting/deploy).
