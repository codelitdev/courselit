# CourseLit CLI: `install` and `migrate`

Status: `install` is being built in `packages/cli` (build order step 3): it writes the installation's files, starts the services, sets up email in SendLit and checks the admin address; checks S3 providers before saving them, and backs up the databases before an upgrade. `publish-packages.yaml` publishes it to npm; pre-releases go out by hand under the `next` tag. For `migrate`, the bundle format, the export and `courselit-internal import` exist (step 4); the `migrate` command itself doesn't yet. Last updated 2026-12-19.

This document plans the `courselit` command-line tool for self-hosted CourseLit 1.0. It has two jobs:

- **`courselit install`** sets up a complete, self-hosted CourseLit 1.0 on one server.
- **`courselit migrate`** moves a school from CourseLit v0 (MongoDB, the `main` branch) to a CourseLit 1.0 deployment.

CourseLit Cloud uses the same importer as `migrate` for its own on-demand migrations of v0 schools. The Cloud-only steps around it are described in [Cloud migrations](#46-cloud-migrations).

Related documents:

- [platform-based-rewrite.md](./platform-based-rewrite.md), sections 11 (data architecture and migration) and 16 (rollout)
- [platform-rewrite-parity-ledger.md](./platform-rewrite-parity-ledger.md)
- The self-hosting docs in [`frontlit/docs/self-hosting/`](../frontlit/docs/self-hosting/), and the v0 move guide in [`frontlit/docs/migrate/from-v0-74-x-to-v0-80.md`](../frontlit/docs/migrate/from-v0-74-x-to-v0-80.md)

## 1. Scope

The CLI is kept lean on purpose. The first release has exactly two commands, `install` and `migrate`. Other commands (`doctor`, `upgrade`, `backup`, `start`, `stop`, `logs`, …) are out of scope until there is a reason to add them.

Words used here:

- **v0**: the pre-rewrite CourseLit on `main`, backed by MongoDB. On Cloud it stays at `classic.courselit.app`.
- **1.0**: the rewrite on `platform-based-rewrite`, backed by PostgreSQL. On Cloud it runs at `dash.courselit.app` and takes all new signups.
- `migrate` means moving a v0 school. Database schema migrations are not a user command: `install` runs them.

## 2. Package and versioning

- The npm package is `courselit`. The name is reserved with a placeholder release, `0.0.1`.
- The code lives in **`packages/cli`**. Unlike the other workspace packages, which stay at `0.0.0`, it is published, so it carries the product version.
- It runs on **Node 24 LTS or later**, so `npx courselit …` works without Bun.
- **`packages/cli/install.sh`** gets a fresh Linux server ready, then runs `npx courselit@next install`: `curl -fsSL https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/packages/cli/install.sh | bash` (the URL moves to `main` with the rewrite).. With `sudo` when not root, it installs what's missing:
  - **Docker:** Docker's `get.docker.com` script on Ubuntu, Debian and Fedora; Docker's repository on RHEL, CentOS, Rocky, AlmaLinux and Oracle Linux; the distribution's package on Amazon Linux (which `get.docker.com` doesn't support) and Alpine 3.23 or later, the first with Node.js 24 in its packages. Alpine has no `bash` or `curl` until `apk add bash curl`. It starts the daemon and adds the user to the `docker` group, running the installer through `sg docker` so that no new sign-in is needed.
  - **Docker Compose 2.20 or later:** from Docker's GitHub releases into `/usr/local/lib/docker/cli-plugins`, checked against the published SHA-256, when the packages don't bring a new enough one (Amazon Linux's don't).
  - **Node.js 24:** nodejs.org's build, checked against `SHASUMS256.txt` and unpacked into `/usr/local`; `apk` on Alpine.
  - Under `curl | bash` it gives the installer the terminal (`</dev/tty`); with no terminal it prints the command instead. Arguments after `bash -s --` go to `install`. `COURSELIT_CLI_PACKAGE` picks another CLI version.
  - `test/install-script/run.sh` runs it in fresh Ubuntu, Debian, Amazon Linux 2023, Fedora, Rocky and Alpine 3.23 containers (and as a sudo user), against the host's Docker daemon. It is slow, so it isn't part of `bun test`.
- It is published together with the `codelit/courselit-*` images, at the same version. `npx courselit@0.80.0-alpha.N install` installs exactly that release. Until the rewrite is released, CI builds the `0.80.0-alpha.N` images from a `v0.80.0-alpha.N` tag (see the Releases section of `AGENTS.md`).
- Each CLI release pins the image versions it installs: CourseLit, MediaLit, SendLit, RustFS, Postgres, Redis and Caddy. The MediaLit and SendLit versions are a set known to work with that CourseLit release.

Pins for development:

| Image | Tag |
| --- | --- |
| `codelit/medialit` | `v0.10.3` |
| `codelit/sendlit` | `v0.0.0` |
| `codelit/courselit-api`, `-admin`, `-storefront` | `0.80.0-alpha.12`. `0.80.0-alpha.0` was the first build with one school per self-hosted installation; `0.80.0-alpha.2` is the first whose `migrate` reads the school back and brings data from skipped 0.74 migrations up to date; `0.80.0-alpha.3` counts moved sales in revenue and keeps page builder sample copy off moved pages; `0.80.0-alpha.4` waits out MediaLit's rate limit when checking a school's files; `0.80.0-alpha.5` opens the admin's community screen for schools with deleted communities; `0.80.0-alpha.6` opens moved files that have no MediaLit group and redirects v0's `/p/<page>` links; `0.80.0-alpha.7` is the first built by CI from its tag instead of by hand; `0.80.0-alpha.8` tells learners when a purchase ends and stops iOS from zooming into the admin's fields; `0.80.0-alpha.9` refuses to send an unedited Blank email; `0.80.0-alpha.10` keeps subscriptions, refunds and access in step, and recovers background jobs after a restart or an outage; `0.80.0-alpha.12` adds Google sign-in to the dashboard, image uploads in the email editor and a script that deletes lapsed schools |

### Publishing

Like MediaLit, SendLit and FrontLit, the npm package is published by `.github/workflows/publish-packages.yaml`, with **npm trusted publishing**: the job has `id-token: write` and uses Node 24, with no npm token stored as a secret. CourseLit versions with release-please instead of changesets, so:

- `release-please-config.json` bumps `packages/cli/package.json` together with the root version.
- `publish-packages.yaml` publishes the version in `packages/cli/package.json`, after the CLI's typecheck and tests, with `npm publish --provenance`. A version already on npm is skipped.
- It runs on a push to `main` that changes `packages/cli/package.json`, that is, a merged release PR, and by hand. Until the rewrite has releases, it runs only by hand, after the images of that version are pushed: `gh workflow run publish-packages.yaml --ref platform-based-rewrite`. It never touches release-please.
- Pre-releases are published under a `next` dist-tag. Like the images, they never become `latest`, so the docs and the CLI's own messages say `npx courselit@next` (`NPX` in `src/pins.ts`). `latest` holds a `0.0.1` placeholder until the first stable release.
- One-time setup on npmjs.com (by the package owner): add a trusted publisher for `courselit` with the GitHub repository `codelitdev/courselit` and the workflow `publish-packages.yaml`.

### Where the code runs

The npm package and the database schema can be at different versions: `npx courselit@next` fetches the newest CLI, while the database belongs to the deployed images. So the CLI never writes to a database itself:

| Runs in the npm package (host) | Runs inside the deployed API image |
| --- | --- |
| Wizard, pre-checks, writing files, `docker compose` calls | Schema migrations |
| Reading v0 MongoDB and writing a bundle (`migrate`) | Importing a bundle, the dry run, verification |

The CLI calls the image with `docker compose run --rm api courselit-internal <command>`, so imports always run with the code of the deployed version. The image refuses a bundle format it doesn't know.

`courselit-internal` is on the API image's `PATH` (`apps/api/src/internal-cli.ts`). Every command prints one JSON object (`{"ok": true, …}` or `{"ok": false, "error": …}` with a non-zero exit):

- `migrate` applies the schema migrations under a Postgres advisory lock and reports how many it `applied`.
- `version` prints the image version and the bundle formats `import` accepts (none until the importers ship), so the CLI can check what it talks to.

The image doesn't ship the importers yet; `import`, its dry run and `verify` come with the bundle format ([section 6](#6-build-order), step 4). `scripts/migrate.mjs` stays for deployments that call it directly.

## 3. `courselit install`

```
npx courselit install                       # interactive wizard
npx courselit install --no-input --name prod \
  --domain example.com --admin-email … …    # no prompts; secrets come from environment variables
npx courselit install --no-start             # write the files only
npx courselit install --no-backup            # update without backing up the databases first
npx courselit install --local-certs          # certificates from Caddy's own authority, for a machine the internet can't reach; re-runs keep it until --no-local-certs
```

`courselit install` replaces v0's `deployment/install.sh` on `main`, a bash script that asks for the domain and the super admin email, writes `.env` and a Caddyfile, and leaves the rest to the user.

### One school per self-hosted installation

A self-hosted installation (`BILLING_MODE=oss`) serves **exactly one school**, as a self-hosted v0 did by default. Hosting many schools is what Cloud (`BILLING_MODE=cloud`) is for, so no separate flag is needed: the billing mode decides. v0's `SUPER_ADMIN_EMAIL` keeps its meaning:

- In `oss` mode, `SUPER_ADMIN_EMAIL` is **required**: the API refuses to start without it, with a clear message, as v0 did.
- Only the signed-in user with that verified email can create a school, through the normal onboarding. This closes the race in which a stranger reaches the admin first after the server goes live.
- Once a school exists, `POST /v1/schools` refuses for everyone (`403`, reason `school_limit_reached`); a deleted school doesn't count. `GET /v1/schools` returns `canCreateSchool`, so the admin hides "New school" and tells a user with no school to ask for an invitation. The check is `selfHostedSchoolCreationRefusal` in `apps/api/src/schools.ts`, next to the Cloud-only `schoolCreationRefusal`; internal callers such as imports skip it.
- Signup itself stays open, so invited teammates sign up the normal way. Strangers can create an account but get nothing with it.
- In `cloud` mode `SUPER_ADMIN_EMAIL` is ignored, and nothing changes.

The installer writes the wizard's admin email to `SUPER_ADMIN_EMAIL`. This rule ships in the `0.80.0-alpha.0` images; earlier builds let anyone sign up and create schools with no limits, so the CLI never installs them.

Running `install` again with the same name reconfigures that installation in place. It keeps the existing secrets and any variables added to `.env` by hand. Upgrading is also done this way: run `install` again with a newer CLI.

When a re-run changes any image version, the CLI first backs up, before writing the new files: it starts PostgreSQL with the old `docker-compose.yml`, streams `pg_dumpall --clean --if-exists` (CourseLit's, SendLit's and MediaLit's databases and their roles) through gzip into `~/.courselit/<name>/backups/<time>-<old version>.sql.gz`, and copies the old `.env` beside it (both mode 600, the folder 700). It prints both paths. An installation that never started (no PostgreSQL container and no `postgres-data` volume) has nothing to back up; a stopped one, after `docker compose down`, is still backed up, and when Docker cannot tell, the update stops. If the backup fails, nothing is changed and the CLI says so; `--no-backup` updates without one. Uploaded files in RustFS are not included. The new images then start as usual; if they fail, the dump can be restored by hand (see the package README). This happens inside `install`; there is no separate backup command.

### 3.1 Steps

1. **Pre-checks:** Docker and Compose v2 are installed and the daemon is running, ports 80 and 443 are free, and the server meets the sizing in [3.7](#37-server-size). Problems below the sizing are warnings; the others stop the install.
2. **Questions:**
   1. Installation name. Files go in `~/.courselit/<name>/`.
   2. Domain, for example `example.com`. Without one, the installer uses `<ip>.sslip.io` (for example `203-0-113-5.sslip.io`): sslip.io resolves that name and every name under it to the IP in it, so the usual hostnames and real certificates work with no DNS setup. Leaving the domain empty asks for the server's public IP, offering the one `api.ipify.org` reports; giving an IP as `--domain` does the same. It is meant for trying CourseLit: links in sent emails and stored media URLs keep the sslip.io name, so a move to a real domain later breaks them. sslip.io isn't on the Public Suffix List, so Let's Encrypt counts all sslip.io names against one shared weekly limit; when it refuses, Caddy falls back to ZeroSSL.
   3. Admin email. It becomes `SUPER_ADMIN_EMAIL`.
   4. Media storage: one of three options, see [3.3](#33-media-storage).
   5. SMTP settings, see [3.4](#34-email).
3. **Write files:** `docker-compose.yml`, `.env` with generated secrets, a `Caddyfile`, and `courselit.json` (CLI metadata: version, choices).
4. **Start Postgres, create the databases, and run the schema migrations** of CourseLit, MediaLit and SendLit from their images.
5. **Start everything.** One-off `init` steps create the storage buckets and register the bootstrap API keys.
6. **Email:** the installer registers the SMTP server with SendLit and sends a test email to the admin email (see [3.4](#34-email)). A refused test email is a warning: the services stay up, and running `install` again after fixing the settings retries.
7. **Post-check:** the admin address answers over HTTPS from the server, retried for a minute. If it doesn't, the installer warns about DNS and ports 80 and 443, and still finishes.
8. **Print the admin URL.** The admin signs up there with the admin email and creates the school through the normal onboarding. The installer doesn't create a school. To move a v0 school instead, skip onboarding and run `migrate`.

### 3.2 Services

| Service | Image | Notes |
| --- | --- | --- |
| Postgres | `postgres:17` | One container with three databases: `courselit`, `medialit`, `sendlit` |
| CourseLit API | `codelit/courselit-api` | `BILLING_MODE=oss` |
| CourseLit worker | `codelit/courselit-api` | Started with the worker command |
| CourseLit admin | `codelit/courselit-admin` | |
| CourseLit storefront | `codelit/courselit-storefront` | |
| Caddy | `caddy` | The only service published on ports 80 and 443 |
| MediaLit API | `codelit/medialit` | Media options 2 and 3. `MEDIALIT_DEPLOYMENT_MODE=oss` |
| MediaLit worker | `codelit/medialit` | Media options 2 and 3. Image and video processing |
| RustFS | `rustfs/rustfs` | Media option 2 |
| SendLit API | `codelit/sendlit` | Always. Its queues run in the same process |
| Redis | `redis:7` | Always, for SendLit, with append-only persistence |

Left out:

- The MediaLit and SendLit dashboards. CourseLit talks to both through API keys, and schools manage everything in the CourseLit admin.
- MediaLit transcription. It needs about 2 CPUs and 3 GiB of memory on its own; it can be offered later as an opt-in.

### 3.3 Media storage

The wizard offers three options:

1. **An existing MediaLit server.** Either hosted MediaLit (file storage, HLS and image optimisation, run by us), or a MediaLit server the user already runs, for example the one their v0 school used. The wizard asks for the server URL (hosted MediaLit is the default) and an API key, and checks the key by calling the server. No media containers are added. Moving a v0 school requires this option, with the server and API key v0 used, so its media IDs stay valid (see [4.5](#45-moving-a-self-hosted-v0-school)).
2. **Self-hosted S3 storage.** The installer adds the MediaLit API, the MediaLit worker and **RustFS**. RustFS stores the files on the server's disk. A one-off step creates the private and public buckets and makes the public one readable. Nothing is asked; all credentials are generated.
3. **Hosted S3 storage**, for example AWS S3 or Cloudflare R2. The installer adds the MediaLit API and worker. The wizard asks for the endpoint, region, key, secret, private and public bucket names, and the public URL or CDN base. Before saving, it runs MediaLit's own storage check (`bun apps/api/scripts/check-storage.ts --json`) in a one-off container of the pinned MediaLit image, with the answers as MediaLit's `CLOUD_*` settings. That check lives in MediaLit, so MediaLit self-hosters get it too, and it runs where MediaLit will run, so an address only the host can reach fails it. It puts a tagged test object in each bucket, downloads the private one with a signed URL and the public one from the public URL, warns when the private bucket can be read without a signature, and deletes both. A failed step names what to fix, and the wizard asks the S3 questions again; without a terminal the CLI stops. If the provider refuses object tags, the CLI sets `DISABLE_TAGGING`, and re-runs keep that. `--skip-checks` skips this check too.

For options 2 and 3, MediaLit's owner and API key are created at first start from `EMAIL` and `MEDIALIT_BOOTSTRAP_API_KEY`. The installer generates the key and gives the same value to CourseLit as `MEDIALIT_APIKEY`.

**What MediaLit needs from storage:** presigned download URLs signed with the public storage address, multipart uploads (including listing and aborting them), copy, head, delete, optional object tagging, and two buckets, one private and one public.

**Why RustFS:** MinIO is no longer an option. RustFS is built as a MinIO replacement, so MediaLit's existing setup carries over almost unchanged (environment, bucket creation, public bucket policy), and it runs as one container. It reached 1.0 in September 2026. SeaweedFS is the more proven project, but it is built for very large clusters and doesn't support the bucket policy API, so a public bucket needs a separate anonymous-read identity. To limit the risk of a young project, the CLI pins an exact RustFS version, and MediaLit's integration tests must pass against it. Because MediaLit only uses plain S3, a server can later move to option 3 by copying its buckets.

### 3.4 Email

SendLit is always installed, as a bundled service. There is no hosted SendLit option for self-hosters, and no mode without SendLit.

- **SendLit** sends the schools' marketing email: contacts, broadcasts and sequences.
- **CourseLit's own email** (sign-in codes, receipts, invitations, notifications including drip unlocks) goes **straight over SMTP** through `EMAIL_*`. No SendLit team key is set, so sign-in keeps working if SendLit is down.

**The wizard asks for one set of SMTP credentials and uses it for both.** SendLit's email provider settings are SMTP settings for every provider it supports: host, port, TLS, username, password, From name and address (`upsertEspConfigBodySchema` in SendLit's `packages/api-contract/src/schemas/esp.ts`). So the wizard asks:

1. SMTP host, port, username and password. The port must offer STARTTLS (usually 587 or 2525): CourseLit and SendLit don't use implicit TLS, so the wizard refuses 465.
2. From name and From address.

The server is treated as a plain SMTP server whoever runs it: the wizard doesn't ask for the provider, and SendLit gets it as its `smtp` provider. SendLit then learns nothing about bounces and complaints, and the provider's own open and click tracking stays as the provider sets it. Naming the provider (SES, Postmark, Resend, SendGrid, Mailgun) would turn on SendLit's bounce reports and switch off double tracking, but Postmark and Resend then need their webhooks connected before SendLit sends, so it's left for later.

The CLI writes them to CourseLit's `EMAIL_*` and creates the same SMTP server in SendLit. The user enters their credentials once.

SendLit setup, without its dashboard:

1. The installer generates `BOOTSTRAP_ORGANIZATION_OWNER_EMAIL`, `BOOTSTRAP_DELIVERY_SETUP_API_KEY` and `BOOTSTRAP_TEAM_PROVISIONING_API_KEY`. SendLit's `init` step registers them.
2. With the delivery setup key (`esps:manage`, `delivery:manage`), the CLI calls SendLit's API from inside the SendLit container (`docker compose exec sendlit bun -e …`, with the request and key on stdin), so the API needs no public route for it. SendLit has no endpoint that tells an organization key its organization, so the CLI reads the organization ID from the line `sendlit-init` logs on every run. Then it:
   - creates the SMTP server, named `CourseLit SMTP`, as SendLit's `smtp` provider: `POST /organizations/:organizationId/esps`. On a re-run it updates that server instead (`PATCH …/esps/:espId`);
   - tests it by sending to the admin email: `POST /organizations/:organizationId/esps/:espId/test`;
   - activates it, unless it already is: `POST …/esps/:espId/activate`;
   - makes it the organisation's default and turns on `autoGrantDefaultEsp`, so every school's team uses it.
3. The team provisioning key has exactly the scopes CourseLit needs (`organization:read`, `teams:*`, `usage:read`), so it becomes CourseLit's `SENDLIT_ORGANIZATION_API_KEY`. CourseLit then provisions a SendLit team for each school, as it does on Cloud.
4. SendLit's own settings: `API_PUBLIC_URL` and `DOMAIN` point at `mail.example.com`, and its media settings point at the media service chosen in [3.3](#33-media-storage). `SENDLIT_DEPLOYMENT_MODE` stays unset (self-hosted).

**Bounce and complaint reports** aren't set up: a plain SMTP server can't report them to SendLit, so SendLit still sends, but doesn't learn about bounces.

**Sending domain:** CourseLit has no sending domain per school. Every school's marketing email goes out from the installation's one sending address, with the school's name as the sender name and replies going to the school's owner (see `apps/api/src/sendlit-sender.ts`). Domain verification is therefore done once per installation: the installer prints the DKIM, SPF and DMARC records for the From domain.

### 3.5 Hostnames, DNS and TLS

The user creates **two DNS A records** that point at the server: `example.com` and `*.example.com`. Everything else is derived:

| Hostname | Service |
| --- | --- |
| `example.com` | A permanent redirect to `admin.example.com`, written into the Caddyfile. No CourseLit code change: the API resolves no school for the bare platform domain. |
| `admin.example.com` | Admin |
| `api.example.com` | API: REST, MCP and OAuth |
| `media.example.com` | MediaLit API, where browsers upload (media options 2 and 3) |
| `files.example.com` | File downloads (media option 2) |
| `mail.example.com` | SendLit's tracking, unsubscribe and provider webhook URLs |
| `<school>.example.com` | The school |
| `sites.example.com` | The CNAME target for schools' custom domains |

Why one hostname is not enough:

- Several services must share ports 80 and 443.
- Admin and storefront are separate apps, both at `/`.
- The storefront chooses the school by hostname.
- Download URLs are signed for an exact host and path, so they can't sit behind a path prefix.

Putting everything on one hostname would need path prefixes in three apps and a single-school mode. That is not planned.

A school can still use `example.com` itself later, as its custom domain from the admin. That needs the verification TXT record and `CUSTOM_DOMAIN_A_RECORDS` set to the server's IP; the installer sets the variable, but the user adds the record after onboarding, and the redirect is then removed by running `install` again.

**TLS:** Caddy uses on-demand certificates. Before it gets a certificate for a hostname, it asks the API through the existing `GET /v1/public/resolve-host?host=…` (200 or 404). Caddy's `ask` sends the hostname as `?domain=`, so the Caddyfile has a small route on `localhost:5555`, reachable only inside the Caddy container, that renames the parameter and forwards to the API; the API needs no change. This covers school subdomains and verified custom domains without a wildcard certificate or DNS provider keys. Fixed hostnames such as `admin.` and `api.` get certificates directly.

Containers reach the public hostnames (`media.`, `files.`, …) through network aliases on the Caddy service, over HTTPS with the real certificates. MediaLit needs this because it signs download URLs with the public storage address.

The proxy also keeps the original `Host` header for the storefront, and sets `X-Forwarded-For` (see [domains-and-proxy.md](../frontlit/docs/self-hosting/domains-and-proxy.md)).

### 3.6 Generated files

```
~/.courselit/<name>/
  docker-compose.yml
  .env              # generated secrets and the wizard's answers
  Caddyfile
  courselit.json    # CLI version, pinned image versions, choices made
```

- `docker-compose.yml` holds every setting that isn't a credential, including the hostnames and pinned images, and reads the rest from `.env`. It is rewritten on each run; local changes go in a `docker-compose.override.yml`.
- `.env` (mode `600`) holds the generated secrets and the credentials the user entered. A re-run keeps the secrets and any variable added by hand.
- `courselit.json` holds the answers without credentials; a re-run offers them as defaults, and re-runs without questions need only the flags that change.
- Each product gets its own database and login role in the one Postgres container, created by a `db-init` step that is safe to run again.

Credentials are passed as environment variables instead of flags, so they don't end up in shell history: `COURSELIT_SMTP_PASSWORD`, `COURSELIT_MEDIALIT_APIKEY` (option 1), and `COURSELIT_S3_ACCESS_KEY` and `COURSELIT_S3_SECRET_KEY` (option 3).

### 3.7 Server size

These are estimates from production resource limits, not measurements:

- Everything bundled (media option 2 or 3): about **4 vCPU and 8 GB RAM**, plus disk for files and for video processing (the MediaLit worker can use up to 12 GB of temporary disk).
- With an existing MediaLit server (option 1): about **2 vCPU and 4 GB RAM**.

Video encoding in the MediaLit worker is the largest load.

### 3.8 Before `install` can ship

| Item | Where |
| --- | --- |
| ~~One school per self-hosted installation, created only by `SUPER_ADMIN_EMAIL`~~ ([one school per installation](#one-school-per-self-hosted-installation)). Done in `0.80.0-alpha.0`. | CourseLit API and admin |
| A fixed image tag to pin: `0.80.0-alpha.0`, built and pushed by hand from the commit that sets that version (no release until the rewrite is done). | Maintainers |
| A tested set of compatible MediaLit and SendLit versions. Development started from MediaLit `v0.10.1` and SendLit `v0.0.0`; MediaLit is now at `v0.10.3`, which adds the storage check; `v0.10.2` was the first release that works with RustFS ([section 2](#2-package-and-versioning)). | All three repositories |
| MediaLit's integration tests passing against RustFS, and MediaLit's own self-host compose switched from MinIO to RustFS. | MediaLit repository |
| The trusted publisher for `courselit` on npmjs.com. | Package owner; release checklist |

Generic parts of the CLI (compose and Caddy templates, secret generation, the wizard framework) may later move into a `@codelitdev` Platform package, so MediaLit and SendLit can ship their own installers. The first version lives in this repository.

## 4. `courselit migrate`

```
COURSELIT_MONGO_URI=mongodb://… npx courselit migrate [--school <name>]           # dry run and report
COURSELIT_MONGO_URI=mongodb://… npx courselit migrate [--school <name>] --apply   # import
COURSELIT_MONGO_URI=mongodb://… npx courselit migrate --out school.bundle         # export only
npx courselit migrate --in school.bundle [--apply]                                # import a bundle made elsewhere
… --apply --skip-payment-webhooks                                                  # rehearse without touching Stripe or Razorpay
```

**Goal: the move should be as seamless as possible, and move as much data as possible.** A school owner should find their school working on 1.0 the way they left it on v0, with a short report of what changed. Two things don't need copying:

- **Media files stay where they are, in MediaLit.** v0 already stores them there, so only the references move ([4.7](#47-current-state), media catalog). This requires the 1.0 installation to use the MediaLit server and API key v0 used (media option 1). Files aren't copied between MediaLit servers; that may come later if self-hosters ask for it.
- **Email data moves into the school's own SendLit team,** the one CourseLit provisions for each school. See [4.4](#44-import-order) for what is included.

It works on the 1.0 installation made by `install`, picked with `--name` and `--dir` as there. The MongoDB connection string comes from `COURSELIT_MONGO_URI`, so its password stays out of shell history; `--mongo-uri` also works, and at a terminal the CLI asks for it as a secret. `--school` picks the v0 domain record by name; a single-tenant v0 server has only one. `--subdomain` sets the 1.0 address when v0's name can't be one or is taken; v0's name stays the MediaLit group of the school's files.

A self-hosted installation holds one school, so `migrate` refuses when the installation already has one, and says why. A v0 server run with `MULTITENANT=true` needs one 1.0 installation per school, or the schools can move to Cloud.

### 4.1 Flow

1. **Export (host).** Read the school's documents from v0 MongoDB, every collection filtered by its domain, and write a bundle. MongoDB is only ever read, so v0 stays untouched and remains the way back until the move is confirmed.
2. **Check (image, dry run).** Run every importer against the bundle without writing, and print the report.
3. **Apply (image).** Import in one ordered pass. A failure before the end discards that school's imported rows (they cascade from the school, plus their mapping rows) and leaves the installation as it was.
4. **Verify (image).** Read the school back, inside the import's transaction, and compare it with the bundle ([4.7](#47-current-state)). A difference blocks the import, so an apply rolls back and a dry run reports it.
5. **Report.** Print the owner report and save it with the operator report next to the installation. Exit with code 1 when anything blocks the import.

### 4.2 Bundle

- The format lives in `packages/migration-bundle`, shared by the export (in the CLI) and the import (in the API image). Format 1 is gzip-compressed JSON lines: a header (format, version, the CLI version that wrote it, the v0 school's ID and subdomain), one line per v0 document (`{"c":"<collection>","d":<document>}`, in relaxed Extended JSON, the shape the importers read), and a trailer with each collection's count and SHA-256. A bundle with no trailer, or one whose documents don't match it, is refused.
- The export (`packages/cli/src/migrate/export.ts`) takes every collection whose documents carry the school's `domain`, including ones no importer reads yet, so nothing is lost on the way. Sign-in state, linked sign-in accounts (`accounts`, with their provider tokens), API keys, rate limits and logs stay behind. It reads MongoDB only, writes the file with mode `600` under a `.partial` name and renames it once complete, and never overwrites a file. It uses MongoDB driver 6, which supports the MongoDB versions v0 ran on.
- A bundle is a frozen snapshot. It can be rehearsed against more than once, and a self-hoster can send a redacted one for support.
- A bundle holds the school's personal data and secrets (payment provider keys, webhook secrets, SSO settings). The CLI writes it readable by the current user only (mode `600`), says so when it finishes, and deletes the bundles it made itself after a successful `--apply`. On import, the secrets are encrypted with the installation's secrets. They never appear in a report.

### 4.3 What moves: salvage, not 1:1

1.0 is a new design, so not everything translates 1:1. The rule is to move as much as possible, and never drop anything silently. Each item is in one of four groups:

| Group | Meaning | Examples |
| --- | --- | --- |
| **Moved** | Same meaning in 1.0 | Products, lessons, learners, memberships, progress, plans, invoices, community posts, media references |
| **Adapted** | Moved and changed, with a warning in the report | Drip delay rounded up to whole seconds, so a section never unlocks earlier; a custom domain that isn't a hostname → left out, and the school moves on its subdomain; lesson content v0 stored as a string → read as JSON or as plain-text paragraphs; lesson content that can't be read (or a broken quiz) → an empty draft lesson, so the rest of the course still moves; deleted creator → school owner; missing slug made from the title; community categories → spaces; drip email → the standard translated unlock notification; v0 page widgets → the matching page-builder block, or left out with a warning; v0 custom themes → the same theme in 1.0; featured products → a grid of product cards; v0's email footer → SendLit's managed footer; a sent broadcast → a draft; a live sequence → a draft to start; blog-type courses → blog posts; a published but unlisted post → a draft (1.0 has no unlisted posts); v0's `course:manage`, limited to a person's own courses → all products (1.0 has no per-product ownership); several communities → one community with a space each; a v0 payment provider 1.0 doesn't support (PayPal, Paytm, Lemon Squeezy) → no provider, with a warning to set one up |
| **Left behind** | No place in 1.0 yet | The raw document is kept in an archive and listed in the report, and the owner can download it |
| **Blocking** | Can't be moved without a decision | Host already taken; no identifiable owner; two different people who would merge under one email; a paid membership or subscription whose product or plan can't be imported |

Rules for adapting:

- Access and money are never changed. A paid membership, a progress record or an invoice either moves exactly or blocks.
- Broken references point at a sensible default (the owner, a "General" space, an "Untitled" title) instead of rejecting the parent record.
- A feature with no direct equivalent maps to the nearest one.

Items left behind keep their legacy IDs in `migration_mappings`. A later CLI release can then **top up** an already-moved school with items it learned to import, adding new records only and never overwriting what the school has changed since.

The **owner report** is in plain language. For example: "Moved 12 courses, 340 learners, 1 community. Adjusted 3 drip schedules and 1 theme. Not moved: 2 page widgets (download them here)." The operator report has the codes, counts and checksums.

### 4.4 Import order

school → admin team → learners → media catalog → products and lessons → payment plans → memberships and progress → invoices and subscriptions → certificates → communities → product discussions → pages, blogs and themes → notifications → email data

The school's SendLit team must exist before the email step. On a fresh 1.0 installation it is provisioned when the school is imported, so the email step waits for it.

**Email data** goes into the school's SendLit team:

| v0 data | Into SendLit as |
| --- | --- |
| Subscribers, their subscription state and consent | Contacts, with their consent history. **Unsubscribes and suppressions must carry over exactly:** sending to someone who unsubscribed on v0 is not acceptable. Done by the learners step. |
| Tags | Contact tags |
| User segments (`UserSegment`) | Segments. Filters are translated: a product by its ID, a community to membership of the school's one community, a v0 permission to the matching 1.0 one, and v0's default `or`. A condition 1.0 can't express (a course that didn't move, `course:enroll`) is left out with `filter_condition_dropped` |
| Email templates (`EmailTemplate`) | Templates |
| Sequences (`Sequence`) and their emails | Sequences, as drafts, with their emails in order, delays, tag actions, audience and trigger (a product purchase or community join becomes 1.0's event trigger). A trigger on something that didn't move is reported with `trigger_not_moved` and left at the default |
| Subscribers in the middle of a sequence (`OngoingSequence`) | Not moved: SendLit can't take positions, and every sequence arrives as a draft the owner starts, so no one continues mid-sequence. The positions stay in the archive |
| Broadcasts | Drafts. A broadcast's title is its subject in SendLit, so it takes v0's subject. One v0 sent keeps its subject and is reported with `broadcast_sent_kept_as_draft`, since SendLit can't record a broadcast as sent |
| Delivery history (`EmailDelivery`, `EmailEvent`) | Kept in the archive: SendLit has no import for past deliveries |

Nothing is started. SendLit starts a broadcast or sequence only with the team's mailing address, which takes a country code that v0's free-text address doesn't give, so the owner adds it and starts what was live on v0 (`sequence_not_started`). Every email is checked against SendLit's write format first: v0's own footer, the text block with `{{address}}` and `{{unsubscribe_link}}`, gives way to SendLit's managed footer with its alignment, size and colours, and styles v0 lacked come from SendLit's blank template.

### 4.5 Moving a self-hosted v0 school

This becomes the guide in [`frontlit/docs/migrate/from-v0-74-x-to-v0-80.md`](../frontlit/docs/migrate/from-v0-74-x-to-v0-80.md):

1. Upgrade v0 to its latest 0.x release and apply its migrations. The CLI checks for the v0 data shapes it supports and refuses otherwise, naming the v0 migration to run.
2. Install 1.0 with `courselit install`. Choose media option 1 with the MediaLit server v0 used (hosted MediaLit, or your own) and its API key, so the media IDs stay valid without uploading anything again. This is required: the dry run asks that server for each file the school uses and refuses when none are there. Any MediaLit that works with the latest v0 works with 1.0, whether it stores its data in MongoDB or Postgres. A self-hosted MediaLit can keep running where it is. To move it as well, keep its database and storage bucket, and follow MediaLit's self-hosting and upgrade guides. **Don't create a school in onboarding:** `migrate` creates the school, with v0's owner as its owner, and refuses if a school already exists. Use v0's owner email as the admin email, so the owner is also `SUPER_ADMIN_EMAIL`.
3. Run `courselit migrate` (dry run) while v0 is still running, and fix what the report says.
4. Stop v0, or block writes at its proxy. Run `courselit migrate --apply`. The school keeps its v0 subdomain on the new domain, or takes `--subdomain`.
5. Point the domain at the 1.0 server.
6. Everyone signs in again with an emailed code, the owner included, using their v0 email. Sessions don't move.
7. Keep v0 and its MongoDB stopped but intact until the school is confirmed working.

### 4.6 Cloud migrations

Cloud uses the same `courselit-internal` import from the 1.0 image, run by staff for one school at a time on request. Cloud adds steps around it:

1. **Preflight:** export and dry run, then send the report to the owner with a planned time.
2. **Freeze the school on v0:** a maintenance page, and its writes and queue jobs stop. This is a small change on `main`.
3. **Import, verify, smoke-test** on a preview hostname, together with the owner.
4. **Promote:** move the school's hostnames from the v0 backend to the 1.0 backend in the edge hostname map, replay payment events received meanwhile, and email the owner and learners to sign in again.
5. **Abort before promotion** removes the imported school and lifts the freeze. After promotion, fixes are forward-only, and v0's MongoDB stays read-only for a set period.

The school's CourseLit plan: on Cloud the import creates the school as `imported`, not `active`. It is offline and the lifecycle check leaves it alone, so nothing makes it read-only or warns its owner about deletion. Its owner and team can sign in and set it up, and the owner's first payment for a plan makes it `active`. The import also marks the owner's free trial as used, because they already are a customer: their plan starts in full at checkout. Promote the school only after the owner has paid. A self-hosted import (`BILLING_MODE=oss`) is not affected: its school is `active` at once.

While v0 still serves the school, import with `--skip-payment-webhooks`. Otherwise the import takes over the payment provider's webhook and v0 stops recording its payments. Save the payment settings in the admin when promoting, to register 1.0's webhook.

Routing: v0 and 1.0 share `*.courselit.app` and custom domains, so one edge routes by hostname. The list of v0 hostnames is frozen when v0 signups close, and it only shrinks. Every hostname not on it goes to 1.0. v0 custom domains CNAME to `<school>.courselit.app`, so they follow the wildcard and need no DNS change from school owners.

Cloud-only items, outside the CLI:

- close signups on v0 and send them to `dash.courselit.app`
- an endpoint on v0 that answers whether a subdomain belongs to a v0 school. 1.0's `LEGACY_SCHOOL_CHECK_URL` expects one, and `main` has none yet.
- the per-school freeze on v0
- the edge hostname map and the promotion command
- each subscriber's classic price, given as a discount code at their first checkout

### 4.7 Current state

**Exists** in `apps/api/src/migrations/`, with dry-run and apply modes and safe re-runs:

- domains → schools, marked as set up (no setup wizard or checklist), a custom domain waiting for its owner to add the TXT record, with their SendLit team queued, the owner's selected school set, and v0's title, subtitle, currency and logo
- learners, with their newsletter choice (`subscribedToUpdates`) sent to the school's SendLit team exactly, unsubscribes included, and a consent record saying it came from v0. Every v0 user comes in as a contact, admins included; the owner's v0 user is linked to the account made with the school. Someone who signed up on v0 comes in as a learner; someone v0 knew only from a newsletter or free-download form (its `lead`) comes in as a newsletter-only contact, unless they hold an enrolment or a community membership, which makes them a learner
- the admin team: v0 users with any permission beyond `course:enroll` and `media:manage` (which every v0 learner has) become members with the `custom` preset and the 1.0 permissions that match theirs (`V0_PERMISSION_GRANTS` in `apps/api/src/migrations/team.ts`). A deactivated admin, or one whose permissions match nothing in 1.0, stays a contact, with a rejection in the report. Members are then found as the authors of what they made
- products and lessons (including lesson pages), with their cover images, lesson files, SCORM packages and the images in lesson text; a lesson v0 lists but no longer has is skipped with a warning
- images in lesson text: v0's editor kept only an uploaded image's URL, and MediaLit serves a file at `…/<MediaLit ID>/main.<extension>`, so the ID comes from the URL. Such an image becomes an image block on the catalog entry, checked on MediaLit like the rest. Unsplash images stay as they are, and other external images become links (`external_image_linked`), as before
- media: each v0 file a product, lesson or the logo uses becomes a media catalog entry under its v0 MediaLit ID. Nothing is uploaded again. v0 uploaded under the school's subdomain as the MediaLit group, which the entry records (`media.media_lit_group`), so 1.0's group checks accept it. Media that is missing or doesn't fit its block is left out with a warning, not the whole product. When the installation's MediaLit server is given, the import then asks it for each file: none found, a rejected key, an unreachable server, or no MediaLit server configured blocks the import; a few missing files are a `media_missing` warning. A file MediaLit reports under another group keeps that group, and a public file keeps the URL MediaLit gives, never the bundle's. On an installation with several schools, whose files share one MediaLit app, a file must be in the v0 school's group or in none, and not be another school's; one that isn't counts as missing
- blog posts, from v0's blog-type courses: body, excerpt (its first paragraph), tags, cover image and author. A published, public post is published; a published but unlisted one becomes a draft with a warning, since 1.0 has no unlisted posts. A post whose slug is taken gets a suffix. v0's payment plans for posts are counted and not imported, since posts have no price
- payment plans. v0's internal free plan, which put staff and hand-added learners on a course, isn't one: their access moves without a plan
- communities, with their plans, memberships, posts, comments, reactions and files. v0 never recorded who made a community, so the owner is named as its creator. Plans are priced from the amount field their type uses, and the plan the community named as default stays the default. Members keep their v0 role (`comment`, `post` or `moderate`). Staff memberships on v0's internal free plan come in without a plan, like a creator's own membership in 1.0. Whether learners could use the community (`enabled`) moves too
- the community's address: 1.0 serves a school's one community at `/join`, which finds it by the slug `community`, so the community takes that slug in place of v0's; a deleted v0 community keeps its own, with `-deleted-<id>` added
- several communities in one school: 1.0 has one per school, so they merge into the oldest enabled one, each becoming a space named after it with its posts (its categories don't split it further). Someone in several is one member, active if they were active in any, with the highest role of those they were active in. Someone who moderated only a joined community posts in the one they became, since a moderator in 1.0 moderates every space (`moderator_role_reduced`). Two communities with the same name get spaces with different ones ("Cohort", "Cohort (2)"). All plans move to the one community, and only the base community's stay offered; members keep the plan they were on. The report warns with `communities_merged`. When any of them charges, every community's plans stay on sale, except the free ones of a community that approved its members. The space of a community that charged, or approved its members, opens only for its own plans. The space of a joined community that was off, or that had no plan to join by, is open to the staff only (`space_closed`). A member holds one plan, so someone in several such communities for free gets one plan that opens all their spaces, which isn't offered to others; with a paid one, they keep the paid one's space. A member who loses a space they had, or had no plan for it, is reported with `space_access_lost`
- certificate templates: each course's v0 template becomes the product's certificate template, with the same title, subtitle, description and signer, and its signature image and logo cataloged. It runs before enrolments, so moved certificates use it. A template whose course didn't move is rejected with `product_mapping_missing`
- enrolments and progress: v0's course memberships become product memberships with their status and plan. Access a community plan gave to a course comes in under the learner's community membership, as 1.0 gives it; when the learner has no such membership, it comes in expired with an `included_without_community` warning. Completed lessons (`User.purchases`) keep their per-lesson record, dated by the purchase's last update since v0 didn't date each lesson; lessons deleted in v0 are skipped with `lesson_not_found`. SCORM state, quiz attempts (counted against the lesson's current quiz) and issued certificates (their v0 ID stays the verification ID) move too. Gateway subscriptions are not recreated: a membership that had one keeps its status and plan, with a `subscription_not_moved` warning. Past drip unlocks don't email again, since drip email only goes out for unlocks after the import
- invoices, as payment history: each paid v0 invoice becomes a paid checkout, a succeeded payment and a paid invoice on the membership it was for, a product's or the community's, so revenue and the learner's purchases show it. The payment keeps the provider's transaction ID, so a refund the provider reports later finds it. Nothing is charged, granted or emailed. Pending and failed invoices (checkouts that never took money) are counted as `notPaid` and not moved. Invoices from a provider 1.0 doesn't support are rejected with `provider_unsupported`
- the website: pages, the theme and menus. v0's page builder is where 1.0's started, so blocks keep their name and settings. The shared header keeps its links (a button link stays a button), without 1.0's join button, and the footer's sections become columns. Site pages keep their address, except where 1.0 has a page of its own there (`/products`, `/blog` and so on), which moves the page aside with `page_slug_changed`. v0 served site pages at `/p/<id>`, where 1.0 serves sales pages, so links to a moved site page in blocks, rich text and menus (including absolute links on the school's own address) are pointed at its 1.0 address. Links from outside the school still arrive at `/p/<id>`, so the storefront redirects them to the page's address when no product or community has that slug; a page moved aside with `page_slug_changed` isn't found that way. v0's home, terms and privacy pages fill 1.0's. A product's or community's v0 page becomes its sales page: v0's banner is the product (or community) block, and its content block is the course curriculum. Every product and community without a v0 page gets 1.0's standard sales page. Rich text stays rich text where the 1.0 block takes it; FAQ answers, grid cards and pricing tiers take plain text. Font sizes and per-block colours are dropped, since 1.0 styles blocks from the theme. v0's featured-products block becomes a grid with a card for each published product it named, linking to its sales page (`featured_products_adapted`), since 1.0's offers block lists every offer and only on the home page. Blocks 1.0 has no match for are left out with `block_dropped`. Files on pages are cataloged like the rest. Custom themes move as they are (v0 and 1.0 share the theme format), and the school keeps the theme it used
- course discussions, into the course's discussion space in the school's community: comments become posts (a lesson's titled after the lesson, since the space is the course's), replies their comments, nested replies included, likes 👍 reactions, reports community reports, and a subscription to the course's or a lesson's discussion a follow of the space. A course with discussions on gets its space even when nobody wrote in it. Whether discussions are on moves as it was, so a course that had them off keeps its comments in a space learners don't see. A school with no v0 community gets the hidden community every new 1.0 school has
- notifications. v0's course discussion notifications become the community ones 1.0 sends for a discussion space; v0's preferences for them aren't needed, since a discussion space is followed or not, and are counted as skipped
- email data, last (`email-data.ts`): templates, segments, broadcasts and sequences, and the tags on people, translated as in [4.4](#44-import-order). The import plans it all in its transaction and reports what it adapted; with `--apply` it queues one `import_sendlit_email_data` job, which the worker runs once the school's SendLit team is ready and its contacts have synced (`email-data-job.ts`). Each thing created is recorded in `migration_mappings`, so a retry carries on without duplicates; what SendLit refuses is a `sendlit_refused` rejection under the run, and the run's counts say how much was created
- payment settings: v0's Stripe and Razorpay keys, encrypted like keys saved in the admin, and its payment provider when it's one of those. v0's webhook secrets stay behind, since they belong to v0's endpoints. v0's providers send events to `<school host>/api/payment/webhook`, which 1.0 doesn't serve, so once an apply is committed the import registers 1.0's webhook on the school's provider account with `registerPaymentWebhook` (`apps/api/src/payment-webhooks.ts`, the code a save of the payment settings runs). v0's endpoint, found by its path on the school's v0 subdomain or custom domain, is handed over as the school's earlier one: Stripe deletes it once 1.0's exists; Razorpay, whose API can't delete webhooks, has it pointed at 1.0 in place. A provider that refuses keeps the school imported, with the reason in its payment settings and `payment_webhook_not_registered` in the report, which asks the owner to save working keys. A Stripe secret key of the wrong shape (a publishable key, say) is reported as `payment_keys_rejected` without asking Stripe, and an unsupported v0 provider as `payment_provider_unsupported`. A dry run never calls a provider. `--skip-payment-webhooks` moves the keys without touching the provider account, for rehearsing on a test server (`payment_webhooks_skipped`)

They share the ledger tables `migration_runs`, `migration_mappings` and `migration_rejections`.

**Verify** (`verify.ts`): after the last step, inside the same transaction, the import reads the school back and compares it with the bundle, so the dry run shows it too. Every mapping must point at a row in the school; every v0 learner, course, lesson, enrolment, community membership, quiz attempt, certificate and paid invoice must be mapped or rejected; an active membership must be active (unless warned `included_without_community`); each learner's completed lessons must be there; each paid invoice and its payment must keep amount and currency, and the totals per currency must match; and everyone with `subscribedToUpdates: false` must be queued as unsubscribed. A failure is reported by check with v0 IDs and codes only (`verification` in the report) and blocks with `verification_failed`. The owner report says how many records were compared.

**Older data** (`v0-upgrade.ts`): before any importer runs, a school that skipped some of v0's own data migrations (`apps/web/.migrations` on `main`) is brought up to the shapes the importers read, in memory, as those scripts would have: plans listed on their course or community get it as their entity; a school with neither course memberships nor course plans (from before memberships) gets a plan per course and an active membership per purchase; purchases become invoices on that membership, paid when the purchase succeeded (v0's script left them all pending) and dropped when v0 already made one; lessons without `published` are published; communities without a slug take their page's; likes become ❤️ reactions; plain-text sequence emails become a text block; header links to `/courses` point at `/products`; a homepage hero's bare YouTube ID becomes its link; a page's shared newsletter block takes the shared settings; and v0's sample homepage video goes. The scripts that change nothing 1.0 reads aren't repeated. What changed is the report's `older_data` step; a school that ran every script gets none.

**One pass over a bundle** (`school-import.ts`): `courselit-internal import` reads a bundle from stdin and runs the importers above in order, in one transaction. Without `--apply` it rolls back at the end, so the dry run's report is the one an apply would give. An apply that's blocked (the installation already has a school, the school's address is taken, the bundle names another school or holds records of one, or the school has no owner) rolls back too. It creates the owner's account from v0's user when the installation doesn't have it yet. The report lists each step's counts, rejection codes and warning codes, and the documents per collection that no importer reads yet (`notImported`).

**The command** (`packages/cli/src/migrate/command.ts`): `courselit migrate` exports the school into the installation's `migrations/` folder (mode `700`), checks that the installed API image reads its bundle format (`courselit-internal version`), and streams the bundle to `courselit-internal import` in the API image for the dry run. With `--apply`, once the check passes, it asks to confirm at a terminal (`--yes` skips that), backs up every database as `install` does (`--no-backup` skips it), then imports. It saves the owner report (`<time>-report.txt`) and the full report (`<time>-report.json`), both mode `600`, and deletes the bundle it made after an import. A blocked check imports nothing and exits 1. DNS TXT records for custom domains are shown only after an import, since a dry run's are made again.

**Fixtures** (`packages/migration-bundle/src/fixtures.ts`): made-up v0 databases, with no real data: a single-tenant one, a multi-tenant one (two live schools, a deleted one, data of no school, and one learner in two schools), and the single-tenant school from before v0's data migrations. `packages/cli/test/migrate-fixtures.test.ts` runs the export over them; `apps/api/src/migrations/fixtures.test.ts` imports their bundles, checks the read-back, and that the school from before the migrations moves to the same school.

## 5. Testing

**`install`**

- **During development:** an end-to-end test that runs a real `courselit install --no-input` inside Docker-in-Docker. It then checks the whole path: sign up as the admin, create a school through onboarding, upload a file, sign in as a learner with an emailed code (caught by a local mail catcher), and send a marketing email. It runs once for each media option. Option 1 is tested against a separately started MediaLit server, and against hosted MediaLit only when a key is available.
- **Before each release:** the same test on a throwaway VM with a real domain and real certificates, which Docker-in-Docker can't check.
- Re-running `install` is tested too: no changes, a changed setting, and a version change (the dump is taken and the installation is still working afterwards).
- The one-school rule: only the admin email can create the school; no one can create a second one; `migrate` refuses when a school exists; Cloud mode is unchanged.

**`migrate`**

- Fixtures: a single-tenant v0 database, a multi-tenant one, and one with v0 migrations skipped. They are synthetic and contain no real data. Each is exported, imported and read back in CI.
- Rehearsals on production-shaped snapshots: the dry run over every school, then `--apply` and `verify` on a sample. They give the share of data moved, adapted and left behind, and the time taken. Only these totals are recorded, never the data.
- After a move, a browser check of the moved school: an admin, a learner with progress, a paid product, a community, and a sequence ready to start.

## 6. Build order

1. **API and admin:** one school per self-hosted installation, created only by `SUPER_ADMIN_EMAIL`.
2. **API image:** `courselit-internal` with schema migrations; MediaLit and SendLit image pins; RustFS validated.
3. **CLI:** `install`, pinned to the `0.80.0-alpha.N` images of its own version.
4. **Migration:** the bundle format, the export, and one-pass orchestration over the existing importers.
5. **Migration:** the missing importers, most valuable first: memberships and progress, admin team, invoices and subscriptions, certificates, then the rest. Each one is its own pull request.
6. **CLI:** `migrate`.
7. **Cloud:** the v0 freeze, the school-check endpoint, the edge hostname map and promotion. Our own school is the first rehearsal.

With steps 3 and 6, update the self-hosting docs in `frontlit/docs/self-hosting/` and the v0 move guide in `frontlit/docs/migrate/from-v0-74-x-to-v0-80.md`.

## 7. Decisions

| Decision | Date |
| --- | --- |
| On demand, per school: v0 on `classic.courselit.app`, 1.0 on `app.courselit.app` with all new signups | 2026-12-15 |
| Self-hosters and Cloud use the same importer | 2026-12-15 |
| Salvage instead of 1:1: adapt and warn, never drop silently | 2026-12-15 |
| A lean npm CLI, `courselit`, with only `install` and `migrate` | 2026-12-16 |
| Node 24 LTS or later | 2026-12-16 |
| Three media options: an existing MediaLit server (hosted or your own), self-hosted S3 with RustFS, or hosted S3 | 2026-12-16 |
| SendLit is always bundled, with no hosted SendLit option and no mode without it | 2026-12-16 |
| CourseLit's own email goes straight over SMTP on self-hosted installs | 2026-12-16 |
| Two DNS records (`example.com`, `*.example.com`); Caddy with on-demand TLS | 2026-12-16 |
| The first school is created through onboarding, not by the installer | 2026-12-16 |
| Code in `packages/cli`; published by the release workflow with npm trusted publishing, like MediaLit | 2026-12-16 |
| A `pg_dump` of all databases before any re-run of `install` that changes versions | 2026-12-16 |
| One set of SMTP credentials, used for CourseLit's own email and as SendLit's provider | 2026-12-16 |
| The bare domain redirects to the admin | 2026-12-16 |
| The installer may name MediaLit, SendLit and RustFS. Its user is the person running the server, who is responsible for these services. This is an exception to the AGENTS.md rule, which still applies to everything schools, learners and visitors see. | 2026-12-16 |
| `install` is tested in Docker-in-Docker during development, and on a throwaway VM before release | 2026-12-16 |
| `migrate` aims for a seamless move of as much data as possible; media files stay in MediaLit; email data moves into the school's SendLit team | 2026-12-16 |
| A self-hosted installation (`BILLING_MODE=oss`) serves one school, created only by `SUPER_ADMIN_EMAIL` (required in `oss` mode, as in v0). No `MULTITENANT` flag: the billing mode decides | 2026-12-17 |
| Moved schools get their payment webhooks registered again by the import, and v0's endpoints are cleaned up; no compatibility route for v0's webhook path | 2026-12-17 |
| 1.0 runs on `dash.courselit.app` instead of `app.courselit.app` | 2026-12-26 |
