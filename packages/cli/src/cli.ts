import { parseArgs } from "node:util";
import { ConfigError } from "./config.ts";
import { type InstallFlags, install, SECRET_ENV } from "./install.ts";
import { type MigrateFlags, MONGO_URI_ENV, migrate } from "./migrate/command.ts";
import { CLI_VERSION, NPX } from "./pins.ts";

const HELP = `courselit ${CLI_VERSION}

Usage:
  ${NPX} install       Set up or update a self-hosted CourseLit
  ${NPX} migrate       Move a school from CourseLit 0.74 into it
  ${NPX} --version

install asks its questions at a terminal. Each question has a flag, and
answers given as flags aren't asked. Without a terminal (a script, CI or an
AI agent) it never asks: every answer must be a flag, and it stops with a
list of the missing ones.

  --no-input                  Don't ask even at a terminal
  --json                      Print the result as JSON on stdout. Everything
                              else goes to stderr
  --name <name>               Installation name (default: courselit). Files go
                              in ~/.courselit/<name>/
  --dir <path>                Use <path> instead of ~/.courselit
  --domain <domain>           The platform domain, such as example.com. Without
                              a domain, give the server's IPv4 address to use
                              a free <ip>.sslip.io name
  --admin-email <email>       The only account that can create the school
  --server-ip <ipv4>          Shown to schools as the A record for apex domains
  --media <existing|rustfs|s3>
  --medialit-server <url>     With --media existing (default: hosted MediaLit)
  --s3-endpoint <url>         With --media s3, and:
  --s3-region <region>
  --s3-private-bucket <name>
  --s3-public-bucket <name>
  --s3-public-url <url>       The public bucket's URL, or its CDN
  --smtp-host <host>
  --smtp-port <port>          A STARTTLS port (default: 587)
  --smtp-user <user>
  --email-from-name <name>    (default: CourseLit)
  --email-from-address <email>
  --skip-checks               Skip the Docker, port, server size and S3 checks
  --no-start                  Write the files without starting CourseLit
  --local-certs               Use certificates from Caddy's own authority instead
                              of Let's Encrypt, to try CourseLit on a machine
                              the internet can't reach. Re-runs keep it
  --no-local-certs            Go back to Let's Encrypt certificates
  --no-backup                 Update without backing up the databases first

Credentials are read from environment variables, so they stay out of your
shell history:
  ${SECRET_ENV.smtpPassword}       SMTP password
  ${SECRET_ENV.medialitApiKey}     With --media existing
  ${SECRET_ENV.s3AccessKey}       With --media s3
  ${SECRET_ENV.s3SecretKey}       With --media s3

Running install again with the same name updates that installation. It keeps
its secrets, and the previous answers are the defaults, so a re-run needs only
the flags that change. When the update changes the versions, every database
is first backed up into the installation's backups/ folder.

Exit codes:
  0    Done
  1    Failed. The message says why; fix it and run install again
  2    CourseLit is running, but the test email or the admin address failed.
       The warnings say what to fix
  130  Stopped with Ctrl+C

Example, without questions:
  ${SECRET_ENV.smtpPassword}=… ${NPX} install --no-input --json \\
    --domain example.com --admin-email owner@example.com --media rustfs \\
    --smtp-host smtp.example.com --smtp-user apikey \\
    --email-from-address no-reply@example.com

migrate reads one school from the 0.74 MongoDB (read only), checks what would
move, and imports it into this installation with --apply. Without --apply
nothing is written. An installation holds one school.

  --no-input, --json, --name, --dir   As for install
  --mongo-uri <uri>           The 0.74 MongoDB, with the database name. Better:
                              set ${MONGO_URI_ENV}, which keeps the password
                              out of your shell history
  --school <name>             Which school, when the database has several
  --subdomain <name>          The school's new address, when its 0.74 name can't
                              be one or is taken (default: its 0.74 name)
  --apply                     Import after the check passes. Back up the
                              databases first and stop writes to CourseLit 0.74
  --yes                       With --apply, don't ask to confirm
  --no-backup                 With --apply, don't back up the databases first
  --skip-payment-webhooks     With --apply, move the payment keys but don't
                              register CourseLit's webhook with Stripe or
                              Razorpay, or replace the 0.74 one. Use it to
                              rehearse on a test server. Saving the payment
                              settings in the admin registers it later
  --out <file>                Only export the school to a bundle file. Needs
                              no installation
  --in <file>                 Import a bundle made with --out

Reports go in the installation's migrations/ folder: a readable one for the
school's owner and the full JSON. Exit codes: 0 done or checked, 1 blocked or
failed (nothing was imported), 130 stopped.

Example:
  ${MONGO_URI_ENV}=mongodb://… ${NPX} migrate --school my-school
  ${MONGO_URI_ENV}=mongodb://… ${NPX} migrate --school my-school --apply
`;

const INSTALL_OPTIONS = {
  "no-input": { type: "boolean" },
  json: { type: "boolean" },
  dir: { type: "string" },
  name: { type: "string" },
  domain: { type: "string" },
  "admin-email": { type: "string" },
  "server-ip": { type: "string" },
  media: { type: "string" },
  "medialit-server": { type: "string" },
  "s3-endpoint": { type: "string" },
  "s3-region": { type: "string" },
  "s3-private-bucket": { type: "string" },
  "s3-public-bucket": { type: "string" },
  "s3-public-url": { type: "string" },
  "smtp-host": { type: "string" },
  "smtp-port": { type: "string" },
  "smtp-user": { type: "string" },
  "email-from-name": { type: "string" },
  "email-from-address": { type: "string" },
  "skip-checks": { type: "boolean" },
  "no-start": { type: "boolean" },
  "no-backup": { type: "boolean" },
  "local-certs": { type: "boolean" },
  "no-local-certs": { type: "boolean" },
} as const;

const MIGRATE_OPTIONS = {
  "no-input": { type: "boolean" },
  json: { type: "boolean" },
  dir: { type: "string" },
  name: { type: "string" },
  "mongo-uri": { type: "string" },
  school: { type: "string" },
  subdomain: { type: "string" },
  apply: { type: "boolean" },
  yes: { type: "boolean" },
  "no-backup": { type: "boolean" },
  "skip-payment-webhooks": { type: "boolean" },
  out: { type: "string" },
  in: { type: "string" },
} as const;

const camel = (flag: string) =>
  flag.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());

export function parseInstallFlags(args: string[]): InstallFlags {
  const { values } = parseArgs({ args, options: INSTALL_OPTIONS, strict: true });
  const flags: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) flags[camel(key)] = value;
  return flags as InstallFlags;
}

export function parseMigrateFlags(args: string[]): MigrateFlags {
  const { values } = parseArgs({ args, options: MIGRATE_OPTIONS, strict: true });
  const flags: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) flags[camel(key)] = value;
  return flags as MigrateFlags;
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === "help" || command === "--help" || command === "-h") {
    process.stdout.write(HELP);
    return command ? 0 : 1;
  }
  if (command === "--version" || command === "-v" || command === "version") {
    console.log(CLI_VERSION);
    return 0;
  }
  if (command !== "install" && command !== "migrate") {
    console.error(`Unknown command "${command}". Run \`${NPX} --help\`.`);
    return 1;
  }
  if (rest.includes("--help") || rest.includes("-h")) {
    process.stdout.write(HELP);
    return 0;
  }
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 24 && !process.versions.bun) {
    console.error(
      `courselit needs Node.js 24 or later; this is ${process.versions.node}.`,
    );
    return 1;
  }
  let flags: InstallFlags | MigrateFlags;
  try {
    flags = command === "migrate" ? parseMigrateFlags(rest) : parseInstallFlags(rest);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      String(error.code).startsWith("ERR_PARSE_ARGS")
    ) {
      console.error(`${error.message}. Run \`${NPX} --help\`.`);
      return 1;
    }
    throw error;
  }
  try {
    if (command === "migrate") {
      const result = await migrate(flags as MigrateFlags);
      if (flags.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return result.status === "blocked" ? 1 : 0;
    }
    const result = await install(flags as InstallFlags);
    if (flags.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.status === "warnings" ? 2 : 0;
  } catch (error) {
    if (error instanceof ConfigError) {
      if (!error.shown) console.error(error.message);
      if (flags.json) {
        process.stdout.write(
          `${JSON.stringify({ status: "failed", error: error.message }, null, 2)}\n`,
        );
      }
      return 1;
    }
    throw error;
  }
}
