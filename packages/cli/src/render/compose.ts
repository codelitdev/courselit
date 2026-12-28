import { hostnames, type InstallConfig } from "../config.ts";
import { CLI_VERSION, type ImageSet } from "../pins.ts";

/** A variable from `.env` that must be set. */
const req = (key: string) => `\${${key}:?${key} is missing from .env}`;
/** A variable from `.env` that may be empty. */
const opt = (key: string) => `\${${key}:-}`;
/** A YAML double-quoted scalar. JSON strings are valid YAML. */
const q = (value: string | number) => JSON.stringify(String(value));

type Env = [key: string, value: string][];

function envBlock(entries: Env, indent: number): string {
  const pad = " ".repeat(indent);
  return entries.map(([key, value]) => `${pad}${key}: ${q(value)}`).join("\n");
}

const pgUrl = (user: string, passwordKey: string) =>
  `postgres://${user}:${req(passwordKey)}@postgres:5432/${user}`;

const emailEnv: Env = [
  ["EMAIL_HOST", req("EMAIL_HOST")],
  ["EMAIL_PORT", req("EMAIL_PORT")],
  ["EMAIL_USER", opt("EMAIL_USER")],
  ["EMAIL_PASS", opt("EMAIL_PASS")],
  ["EMAIL_FROM", `${req("EMAIL_FROM_NAME")} <${req("EMAIL_FROM_ADDRESS")}>`],
];

/**
 * With \`--local-certs\`, Caddy signs the public hostnames with its own
 * authority. Services that call those hostnames (the API calls MediaLit,
 * MediaLit calls the storage) trust its root certificate. Only root can read
 * it in Caddy's data volume, so \`local-ca\` copies it to a volume they can read.
 */
const LOCAL_ROOT_CERT = "/local-ca/root.crt";

function trustLocal(config: InstallConfig): Env {
  return config.localCerts ? [["NODE_EXTRA_CA_CERTS", LOCAL_ROOT_CERT]] : [];
}

function courselitEnv(config: InstallConfig): Env {
  const host = hostnames(config);
  return [
    ["NODE_ENV", "production"],
    ["DATABASE_URL", pgUrl("courselit", "COURSELIT_DB_PASSWORD")],
    ["AUTH_SECRET", req("AUTH_SECRET")],
    ["API_KEY_PEPPER", req("API_KEY_PEPPER")],
    ["INTEGRATIONS_ENCRYPTION_KEY", req("INTEGRATIONS_ENCRYPTION_KEY")],
    // After staff change a school, the API has the storefront drop its cached
    // copy of the school's public data.
    ["STOREFRONT_INTERNAL_URL", "http://storefront:3001"],
    ["STOREFRONT_REVALIDATE_SECRET", req("STOREFRONT_REVALIDATE_SECRET")],
    ["PUBLIC_API_URL", `https://${host.api}`],
    ["WEB_ORIGIN", `https://${host.admin}`],
    ["PLATFORM_SITE_DOMAIN", config.domain],
    ...(config.serverIp ? ([["CUSTOM_DOMAIN_A_RECORDS", config.serverIp]] as Env) : []),
    ["BILLING_MODE", "oss"],
    ["SUPER_ADMIN_EMAIL", config.adminEmail],
    // Browsers upload to this address, so it is the public one.
    ...(config.media.kind === "existing"
      ? ([
          ["MEDIALIT_SERVER", req("MEDIALIT_SERVER")],
          ["MEDIALIT_APIKEY", req("MEDIALIT_APIKEY")],
        ] as Env)
      : ([
          ["MEDIALIT_SERVER", `https://${host.media}`],
          ["MEDIALIT_APIKEY", req("MEDIALIT_BOOTSTRAP_API_KEY")],
        ] as Env)),
    ...emailEnv,
    ["SENDLIT_SERVER", "http://sendlit:4000"],
    ["SENDLIT_ORGANIZATION_API_KEY", req("SENDLIT_TEAM_PROVISIONING_API_KEY")],
    ...trustLocal(config),
  ];
}

function medialitEnv(config: InstallConfig): Env {
  const host = hostnames(config);
  const storage: Env =
    config.media.kind === "rustfs"
      ? [
          // The public address, because MediaLit signs download URLs with
          // it. Inside this network it reaches RustFS through Caddy.
          ["CLOUD_ENDPOINT", `https://${host.files}`],
          ["CLOUD_ENDPOINT_PUBLIC", `https://${host.files}`],
          ["CLOUD_REGION", "us-east-1"],
          ["CLOUD_KEY", req("STORAGE_ACCESS_KEY")],
          ["CLOUD_SECRET", req("STORAGE_SECRET_KEY")],
          ["CLOUD_BUCKET_NAME", "medialit"],
          ["CLOUD_PUBLIC_BUCKET_NAME", "medialit-public"],
          ["CDN_ENDPOINT", `https://${host.files}/medialit-public`],
        ]
      : [
          ["CLOUD_ENDPOINT", req("S3_ENDPOINT")],
          ["CLOUD_ENDPOINT_PUBLIC", req("S3_ENDPOINT")],
          ["CLOUD_REGION", req("S3_REGION")],
          ["CLOUD_KEY", req("S3_ACCESS_KEY")],
          ["CLOUD_SECRET", req("S3_SECRET_KEY")],
          ["CLOUD_BUCKET_NAME", req("S3_PRIVATE_BUCKET")],
          ["CLOUD_PUBLIC_BUCKET_NAME", req("S3_PUBLIC_BUCKET")],
          ["CDN_ENDPOINT", req("S3_PUBLIC_URL")],
          ["DISABLE_TAGGING", opt("S3_DISABLE_TAGGING")],
        ];
  return [
    ["NODE_ENV", "production"],
    ["EMAIL", config.adminEmail],
    ["MEDIALIT_BOOTSTRAP_API_KEY", req("MEDIALIT_BOOTSTRAP_API_KEY")],
    ["DATABASE_URL", pgUrl("medialit", "MEDIALIT_DB_PASSWORD")],
    ["BETTER_AUTH_SECRET", req("MEDIALIT_AUTH_SECRET")],
    ...storage,
    ["PATH_PREFIX", "courselit"],
    ["TEMP_FILE_DIR_FOR_UPLOADS", "/tmp"],
    ["PORT", "8000"],
    ["MEDIALIT_DEPLOYMENT_MODE", "oss"],
    ["PUBLIC_API_URL", `https://${host.media}`],
    // The MediaLit dashboard isn't installed; schools manage media in CourseLit.
    ["WEB_ORIGIN", `https://${host.media}`],
    ["AUTH_COOKIE_DOMAIN", host.media!],
    ["ENABLE_TRUST_PROXY", "true"],
    ...emailEnv,
    ...trustLocal(config),
  ];
}

function sendlitEnv(config: InstallConfig, bootstrap: boolean): Env {
  const host = hostnames(config);
  return [
    ["NODE_ENV", "production"],
    ["PORT", "4000"],
    ["DB_CONNECTION_STRING", pgUrl("sendlit", "SENDLIT_DB_PASSWORD")],
    ["REDIS_HOST", "redis"],
    ["REDIS_PORT", "6379"],
    ["BETTER_AUTH_SECRET", req("SENDLIT_AUTH_SECRET")],
    ["PIXEL_SIGNING_SECRET", req("SENDLIT_PIXEL_SIGNING_SECRET")],
    ["ESP_CREDENTIALS_ENCRYPTION_KEY", req("SENDLIT_ESP_CREDENTIALS_ENCRYPTION_KEY")],
    ["SUPPRESSION_HASH_KEY", req("SENDLIT_SUPPRESSION_HASH_KEY")],
    ["BOOTSTRAP_ORGANIZATION_OWNER_EMAIL", config.adminEmail],
    // Registered once by sendlit-init; the API itself doesn't need them.
    [
      "BOOTSTRAP_DELIVERY_SETUP_API_KEY",
      bootstrap ? req("SENDLIT_DELIVERY_SETUP_API_KEY") : "",
    ],
    [
      "BOOTSTRAP_TEAM_PROVISIONING_API_KEY",
      bootstrap ? req("SENDLIT_TEAM_PROVISIONING_API_KEY") : "",
    ],
    ["SENDLIT_DEPLOYMENT_MODE", "oss"],
    ["API_PUBLIC_URL", `https://${host.mail}`],
    // The SendLit dashboard isn't installed; schools manage email in CourseLit.
    ["WEB_CLIENT", `https://${host.mail}`],
    ["PROTOCOL", "https"],
    ["DOMAIN", host.mail],
    ["ENABLE_TRUST_PROXY", "true"],
    ...emailEnv,
    // sendlit-init calls no public hostname, and has no copy of the certificate.
    ...(bootstrap ? [] : trustLocal(config)),
  ];
}

const bunHealthcheck = (port: number, path: string) => `    healthcheck:
      test:
        - CMD
        - bun
        - -e
        - ${q(`fetch('http://127.0.0.1:${port}${path}').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))`)}
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 20s`;

const completed = (service: string) =>
  `      ${service}:\n        condition: service_completed_successfully`;
const healthy = (service: string) =>
  `      ${service}:\n        condition: service_healthy`;

/** Creates a login role and a database it owns, and sets the role's password. */
const DB_INIT_SCRIPT = `ensure() {
  psql -v ON_ERROR_STOP=1 -q -d postgres -v name="$$1" -v pw="$$2" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN', :'name') WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'name')
\\gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', :'name', :'pw')
\\gexec
SELECT format('CREATE DATABASE %I OWNER %I', :'name', :'name') WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'name')
\\gexec
SQL
}`;

const STORAGE_INIT_SCRIPT = `rc alias set local http://storage:9000 "$$RUSTFS_ACCESS_KEY" "$$RUSTFS_SECRET_KEY"
rc bucket create --ignore-existing local/medialit
rc bucket create --ignore-existing local/medialit-public
rc bucket anonymous set download local/medialit-public
for bucket in medialit medialit-public; do
  rc bucket cors set "local/$$bucket" - <<'CORS'
<CORSConfiguration><CORSRule><AllowedOrigin>*</AllowedOrigin><AllowedMethod>GET</AllowedMethod><AllowedMethod>HEAD</AllowedMethod><AllowedHeader>*</AllowedHeader><ExposeHeader>Content-Length</ExposeHeader><ExposeHeader>Content-Range</ExposeHeader><ExposeHeader>ETag</ExposeHeader><MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule></CORSConfiguration>
CORS
done`;

const indentBlock = (text: string, indent: number) =>
  text
    .split("\n")
    .map((line) => (line ? " ".repeat(indent) + line : line))
    .join("\n");

export function renderCompose(config: InstallConfig, images: ImageSet): string {
  const host = hostnames(config);
  const bundledMedia = config.media.kind !== "existing";
  const rustfs = config.media.kind === "rustfs";
  const databases = ["courselit", "sendlit", ...(bundledMedia ? ["medialit"] : [])];
  const aliases = [host.admin, host.api, host.mail, host.media, host.files].filter(
    (name): name is string => Boolean(name),
  );

  // With --local-certs: Caddy's root certificate, and waiting until it exists.
  const trustVolume = config.localCerts
    ? "    volumes:\n      - local-ca:/local-ca:ro\n"
    : "";
  const afterCaddy = config.localCerts ? `\n${completed("local-ca")}` : "";

  const parts: string[] = [];
  parts.push(`# Generated by \`courselit install\` ${CLI_VERSION}. Running \`courselit install\`
# again rewrites this file. Keep your own settings in .env, or in a
# docker-compose.override.yml next to this file, which Docker Compose reads too.
name: ${q(`courselit-${config.name}`)}

services:
  postgres:
    image: ${q(images.postgres)}
    restart: unless-stopped
    environment:
      POSTGRES_PASSWORD: ${q(req("POSTGRES_PASSWORD"))}
    volumes:
      - postgres-data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 5s
      timeout: 5s
      retries: 12

  # Creates a database and a login role for each product. Safe to run again.
  db-init:
    image: ${q(images.postgres)}
    restart: "no"
    depends_on:
${healthy("postgres")}
    environment:
      PGHOST: postgres
      PGUSER: postgres
      PGPASSWORD: ${q(req("POSTGRES_PASSWORD"))}
${envBlock(
  databases.map((db) => [
    `${db.toUpperCase()}_DB_PASSWORD`,
    req(`${db.toUpperCase()}_DB_PASSWORD`),
  ]),
  6,
)}
    entrypoint: /bin/sh
    command:
      - -ec
      - |
${indentBlock(DB_INIT_SCRIPT, 8)}
${databases.map((db) => `        ensure ${db} "$$${db.toUpperCase()}_DB_PASSWORD"`).join("\n")}

  redis:
    image: ${q(images.redis)}
    restart: unless-stopped
    command: ["redis-server", "--appendonly", "yes"]
    volumes:
      - redis-data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 12

  courselit-migrate:
    image: ${q(images.courselitApi)}
    restart: "no"
    command: ["courselit-internal", "migrate"]
    environment:
      DATABASE_URL: ${q(pgUrl("courselit", "COURSELIT_DB_PASSWORD"))}
    depends_on:
${completed("db-init")}

  api:
    image: ${q(images.courselitApi)}
    restart: unless-stopped
    environment: &courselit-env
${envBlock(courselitEnv(config), 6)}
${trustVolume}    depends_on:
${completed("courselit-migrate")}${afterCaddy}
${bunHealthcheck(4000, "/ready")}

  # Background jobs. Same image and settings as the API.
  worker:
    image: ${q(images.courselitApi)}
    restart: unless-stopped
    command: ["bun", "apps/api/src/worker.ts"]
    environment: *courselit-env
    # Lets running jobs finish before the worker stops.
    stop_grace_period: 30s
${trustVolume}    depends_on:
${completed("courselit-migrate")}${afterCaddy}

  admin:
    image: ${q(images.courselitAdmin)}
    restart: unless-stopped
    environment:
      API_URL: "http://api:4000"
    depends_on:
${healthy("api")}

  storefront:
    image: ${q(images.courselitStorefront)}
    restart: unless-stopped
    environment:
      API_URL: "http://api:4000"
      STOREFRONT_REVALIDATE_SECRET: ${q(req("STOREFRONT_REVALIDATE_SECRET"))}
    depends_on:
${healthy("api")}

  # Runs the database migrations and registers the API keys the installer
  # generated: one for setting up the email provider, and one CourseLit uses
  # to give each school its own email team.
  sendlit-init:
    image: ${q(images.sendlit)}
    restart: "no"
    command: ["/bin/sh", "-c", "bun apps/api/src/db/migrate.ts && bun apps/api/src/bootstrap-cli.ts"]
    environment:
${envBlock(sendlitEnv(config, true), 6)}
    depends_on:
${completed("db-init")}
${healthy("redis")}

  # Marketing email: contacts, broadcasts and sequences. Its queues run in
  # the same process.
  sendlit:
    image: ${q(images.sendlit)}
    restart: unless-stopped
    environment:
${envBlock(sendlitEnv(config, false), 6)}
${trustVolume}    depends_on:
${completed("sendlit-init")}${afterCaddy}
${bunHealthcheck(4000, "/ready")}
`);

  if (bundledMedia) {
    const mediaDeps = [
      completed("medialit-migrate"),
      ...(rustfs ? [completed("storage-init")] : []),
    ];
    parts.push(`  medialit-migrate:
    image: ${q(images.medialit)}
    restart: "no"
    command: ["bun", "apps/api/src/db/migrate.ts"]
    environment:
      DATABASE_URL: ${q(pgUrl("medialit", "MEDIALIT_DB_PASSWORD"))}
    depends_on:
${completed("db-init")}

  # File storage, image optimisation and video processing.
  medialit:
    image: ${q(images.medialit)}
    restart: unless-stopped
    environment: &medialit-env
${envBlock(medialitEnv(config), 6)}
${trustVolume}    depends_on:
${mediaDeps.join("\n")}${afterCaddy}

  # Background jobs: publishing files, video posters and encodes, cleanup.
  medialit-worker:
    image: ${q(images.medialit)}
    restart: unless-stopped
    command: ["bun", "apps/api/src/worker.ts"]
    environment: *medialit-env
    # Lets running jobs finish before the worker stops.
    stop_grace_period: 15s
${trustVolume}    depends_on:
${mediaDeps.join("\n")}${afterCaddy}
`);
  }

  if (rustfs) {
    parts.push(`  # S3-compatible storage for the files, on this server's disk.
  storage:
    image: ${q(images.rustfs)}
    restart: unless-stopped
    environment: &storage-env
      RUSTFS_ACCESS_KEY: ${q(req("STORAGE_ACCESS_KEY"))}
      RUSTFS_SECRET_KEY: ${q(req("STORAGE_SECRET_KEY"))}
    volumes:
      - storage-data:/data
    healthcheck:
      test: ["CMD", "curl", "-sf", "http://127.0.0.1:9000/health/ready"]
      interval: 5s
      timeout: 5s
      retries: 12

  # Creates the private and public buckets, lets anyone read the public one,
  # and lets browsers read both from any origin (video players fetch
  # segments). Signed URLs still guard private files.
  storage-init:
    image: ${q(images.rustfs)}
    restart: "no"
    environment: *storage-env
    depends_on:
${healthy("storage")}
    entrypoint: /bin/sh
    command:
      - -ec
      - |
${indentBlock(STORAGE_INIT_SCRIPT, 8)}
`);
  }

  parts.push(`  # The only service on ports 80 and 443. The aliases let the other
  # containers reach the public hostnames through it.
  caddy:
    image: ${q(images.caddy)}
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
      - caddy-config:/config
${
  config.localCerts
    ? `    healthcheck:
      test: ["CMD", "test", "-f", "/data/caddy/pki/authorities/local/root.crt"]
      interval: 2s
      timeout: 3s
      retries: 30
`
    : ""
}    networks:
      default:
        aliases:
${aliases.map((alias) => `          - ${q(alias)}`).join("\n")}
${
  config.localCerts
    ? `
  # Copies Caddy's root certificate where the services that trust it can read it.
  local-ca:
    image: ${q(images.caddy)}
    restart: "no"
    command: ["/bin/sh", "-c", "cp /data/caddy/pki/authorities/local/root.crt /local-ca/ && chmod 644 /local-ca/root.crt"]
    volumes:
      - caddy-data:/data:ro
      - local-ca:/local-ca
    depends_on:
${healthy("caddy")}
`
    : ""
}
volumes:
  postgres-data:
  redis-data:
  caddy-data:
  caddy-config:
${rustfs ? "  storage-data:\n" : ""}${config.localCerts ? "  local-ca:\n" : ""}`);

  return parts.join("\n");
}
