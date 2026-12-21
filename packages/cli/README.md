# courselit

Install [CourseLit](https://courselit.app) on your own server with one command.

On a fresh Linux server, this installs what's missing (Docker, Docker Compose
and Node.js), then starts the installer:

```sh
curl -fsSL https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/packages/cli/install.sh | bash
```

If Docker and Node.js 24 are already there:

```sh
npx courselit@next install
```

The installer asks a few questions, then sets everything up and starts it. When
it finishes, you open the address it prints, sign in, and create your school.

> This is a pre-release of CourseLit 1.0. Expect rough edges, and keep backups.
> Pre-releases are published under npm's `next` tag, so the commands here say
> `courselit@next`. Without it, `npx` runs an older placeholder package.

## Before you start

You need:

- **A Linux server** that the internet can reach, with these free:
  - ports **80** and **443** (open them in your firewall or cloud provider's
    security settings);
  - at least **2 CPUs, 4 GB of memory and 20 GB of disk**. If you keep
    uploaded files on the server itself, use at least 4 CPUs, 8 GB and 40 GB.
- **Docker** with Docker Compose 2.20 or later, and **Node.js 24** or later.
  The setup script above installs them, with `sudo`, on Ubuntu, Debian,
  Amazon Linux, Fedora, CentOS, RHEL, Rocky Linux, AlmaLinux, Oracle Linux
  and Alpine 3.23 or later (run `apk add bash curl` there first).
  Elsewhere, see Docker's
  [install guide](https://docs.docker.com/engine/install/) and
  [nodejs.org](https://nodejs.org).
- **An email account that can send over SMTP**, such as from Amazon SES,
  Postmark, Resend, SendGrid, Mailgun or your email host. CourseLit uses it
  for sign-in codes, receipts and your school's newsletters. You'll need its
  host, username and password, and an address you're allowed to send from.
  The port must support STARTTLS (usually **587** or **2525**). Port 465
  doesn't work.
- **A domain name** (optional). Without one, the installer gives you a free
  address based on your server's IP, which is fine for trying CourseLit.

## Install

1. Connect to your server and run:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/packages/cli/install.sh | bash
   ```

   It installs Docker, Docker Compose and Node.js if they're missing, adds
   your user to the `docker` group, and starts the installer. Pass options
   to the installer after `bash -s --`, such as `bash -s -- --local-certs`.

2. Answer the questions. Press Enter to accept the suggested answer shown in
   grey.

   | Question | What to enter |
   | --- | --- |
   | Installation name | Any short name. Keep `courselit` if you only have one. |
   | Domain | Your domain, such as `example.com`, without `https://`. Leave it empty if you don't have one. |
   | Admin email | Your email. Only this account can create the school. |
   | Where should uploaded files live? | **Managed MediaLit** if you have a MediaLit API key. **On this server, storing files on its disk** is the simplest choice otherwise. Pick the S3 option to keep files in AWS S3 or Cloudflare R2: create two buckets first, a private one and a public one that anyone can read, and an access key that can read, write and delete in both. The installer has MediaLit try them with a small test file and says what to fix if something doesn't work. The storage must be reachable from Docker containers, so don't use `localhost` or `127.0.0.1` as its address. |
   | SMTP host, port, username, password | From your email provider's SMTP settings. |
   | From name and address | How your emails are signed, such as `My School` and `no-reply@example.com`. |

3. **If you entered a domain,** add two DNS records at your domain registrar,
   both pointing at your server's IP address:

   | Type | Name | Value |
   | --- | --- | --- |
   | A | `example.com` (often written `@`) | your server's IP |
   | A | `*.example.com` (often written `*`) | your server's IP |

   The installer prints these too. DNS changes can take a few minutes to
   work.

4. Wait while the installer downloads CourseLit and starts it. The first
   start takes a few minutes. It also sends a test email to your admin
   email.

5. Open the admin address it prints, such as `https://admin.example.com`.
   Sign in with your admin email, and create your school.

You can press **Ctrl+C** at any time before the files are written. Nothing is
changed until then.

## Where things are

Everything for an installation lives in `~/.courselit/<name>/`:

| File | What it is |
| --- | --- |
| `docker-compose.yml` | The services that make up CourseLit |
| `.env` | Passwords and keys. Only your user can read it. **Keep it safe and back it up.** |
| `Caddyfile` | The web server's settings, which get HTTPS certificates for you |
| `courselit.json` | Your answers, so a re-run can offer them again |

The installer rewrites these files each time it runs. If you add your own
settings to `.env`, they're kept.

## Everyday tasks

Run these from the installation's folder: `cd ~/.courselit/courselit`
(change `courselit` if you chose another name).

| To | Run |
| --- | --- |
| See what's running | `docker compose ps` |
| See the logs | `docker compose logs -f` (Ctrl+C to stop watching) |
| Stop CourseLit | `docker compose down` |
| Start it again | `docker compose up -d --wait` |
| Change an answer, such as the SMTP password | `npx courselit@next install`, then change that answer |

## Back up

Copy these somewhere off the server, regularly:

```sh
cd ~/.courselit/courselit
docker compose exec -T postgres pg_dumpall -U postgres > courselit-backup.sql
cp .env courselit-backup.env
```

The database holds your school, and `.env` holds the keys that unlock parts
of it, so you need both to restore. If you keep uploaded files on the server,
they're in the Docker volume `courselit-<name>_storage-data`; back that up as
well.

## Move a school from CourseLit 0.74

`migrate` moves one school from a CourseLit 0.74 server into a fresh
installation. Install first, using the MediaLit server and API key the 0.74
school used, and its owner email as the admin email, and **don't create a
school**: `migrate` creates it. Then check what would move. This only reads the
0.74 database and writes nothing:

```sh
COURSELIT_MONGO_URI='mongodb://user:password@host:27017/courselit' \
  npx courselit@next migrate --school <0.74 school name>
```

Fix what the report says, stop CourseLit 0.74 (or block writes to it), then
import:

```sh
COURSELIT_MONGO_URI='…' npx courselit@next migrate --school <0.74 school name> --apply
```

It backs up the databases first, then imports, and saves a report in the
installation's `migrations` folder. With the school's Stripe or Razorpay keys,
it registers CourseLit's payment webhook on that account and removes the 0.74
one, so payments keep being recorded. To rehearse on a test server, add
`--skip-payment-webhooks` so your payment account isn't touched. Everyone then
signs in with a code sent to their 0.74 email. Keep CourseLit 0.74 stopped but
intact until the school works. The full guide is at
https://courselit.app/docs/migrate/from-v0.74.x-to-v0.80. Run
`npx courselit@next --help` for every option.

## Update

Run the installer again. `@next` picks the newest pre-release:

```sh
npx courselit@next install
```

It keeps your passwords and answers, and moves CourseLit to the version of
the installer. Before it changes anything, it backs up the databases and
`.env` into the `backups` folder of the installation, and prints where. If
the backup fails, nothing is changed. Uploaded files kept on the server
aren't part of it.

To go back to the version before the update, write its files again, stop
CourseLit, and restore its backup into the database alone before starting
everything (use the file names the installer printed):

```sh
npx courselit@<old version> install --no-start
cd ~/.courselit/courselit
docker compose down --remove-orphans
docker compose up -d --wait postgres
gunzip -c backups/<time>-<old version>.sql.gz | docker compose exec -T postgres psql -U postgres
docker compose up -d --wait
```

`psql` reports that it can't drop or create the `postgres` role. That's
expected.

## Something went wrong?

- **"Docker isn't installed" or "its daemon isn't running":** run the
  setup script from [Install](#install), which installs and starts Docker.
  Or start it yourself with `sudo systemctl start docker`. If your user can't
  use Docker, add it to the `docker` group, then sign out and back in.
- **The address doesn't answer, on a laptop or a computer at home:** the
  internet can't reach a computer behind a home or office router. To try
  CourseLit on it, run
  `npx courselit@next install --local-certs --domain 127.0.0.1` and open
  `https://admin.127-0-0-1.sslip.io`. Browsers warn about the certificate
  until you trust Caddy's root certificate, which is in the `caddy` container
  at `/data/caddy/pki/authorities/local/root.crt`.
- **"Port 80 (or 443) is in use":** another web server is running. Stop it,
  or use a server that doesn't run one.
- **"The SMTP server didn't accept a test email":** check the SMTP settings
  with your email provider, then run `npx courselit@next install` again and fix
  them. Use port 587 or 2525, not 465.
- **"The address doesn't answer yet":** CourseLit is running, but your browser
  can't reach it. Check that the DNS records point at this server and that
  ports 80 and 443 are open in your firewall. HTTPS certificates are fetched
  on the first visit, so the first page can take a few seconds.
- **"Couldn't upload to …" or "Couldn't download a test file …":** MediaLit
  tried your S3 buckets with a test file. The message names the step that
  failed and what to fix, such as the keys, a bucket name, or a public URL
  that doesn't serve the public bucket. Fix it with your storage provider,
  then answer the questions again.
- **"Couldn't run MediaLit's storage check":** Docker couldn't download or
  start the MediaLit image. Check your internet connection and run the
  installer again.
- **"Couldn't back up the databases before updating":** nothing was changed.
  Fix what the message says and run the installer again. If you have a
  backup of your own, `--no-backup` updates without one.
- **"These services didn't start":** the message shows the end of their logs.
  See more with `docker compose logs <service>` in the installation's folder.

Every problem can be fixed and the installer run again: it picks up where
things stand.

## For scripts, CI and AI agents

The installer only asks questions when a person is at a terminal. Otherwise,
or with `--no-input`, it never asks: every answer must be a flag, and it stops
with a list of any that are missing. Passwords and keys come from environment
variables, so they stay out of your shell history:

```sh
COURSELIT_SMTP_PASSWORD='…' npx courselit@next install --no-input --json \
  --domain example.com --admin-email owner@example.com --media rustfs \
  --smtp-host smtp.example.com --smtp-user apikey \
  --email-from-address no-reply@example.com
```

| Environment variable | When |
| --- | --- |
| `COURSELIT_SMTP_PASSWORD` | Always, if your SMTP server needs a password |
| `COURSELIT_MEDIALIT_APIKEY` | With `--media existing` |
| `COURSELIT_S3_ACCESS_KEY`, `COURSELIT_S3_SECRET_KEY` | With `--media s3` |

`--json` prints the result as JSON on stdout. Everything else goes to stderr.

Exit codes:

| Code | Meaning |
| --- | --- |
| 0 | Done |
| 1 | Failed. The message says why |
| 2 | CourseLit is running, but the test email or the admin address check failed |
| 130 | Stopped with Ctrl+C |

Run `npx courselit@next install --help` for every flag.

## License

AGPL-3.0-only
