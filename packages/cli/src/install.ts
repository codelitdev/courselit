import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { backup, needsBackup } from "./backup.ts";
import { composeIn } from "./compose.ts";
import {
  ConfigError,
  checkBucket,
  checkConfig,
  checkDomain,
  checkEmail,
  checkHost,
  checkLine,
  checkMediaKind,
  checkName,
  checkPort,
  checkUrl,
  HOSTED_MEDIALIT_SERVER,
  hostnames,
  type InstallConfig,
  type MediaChoice,
  type MediaKind,
  sslipDomain,
  sslipIp,
} from "./config.ts";
import { type EnvMap, parseEnvFile } from "./env-file.ts";
import { checkS3 } from "./medialit-storage-check.ts";
import { CLI_VERSION, IMAGES, NPX } from "./pins.ts";
import {
  type CheckResult,
  checkDocker,
  checkPorts,
  checkSize,
  findPublicIp,
  readResources,
} from "./prechecks.ts";
import { renderCaddyfile } from "./render/caddyfile.ts";
import { renderCompose } from "./render/compose.ts";
import { renderEnv } from "./render/env.ts";
import {
  buildMetadata,
  type InstallMetadata,
  renderMetadata,
} from "./render/metadata.ts";
import { ensureSecrets } from "./secrets.ts";
import { start } from "./start.ts";
import { ClackUi, canAsk, PlainUi, type Ui } from "./ui.ts";

/** `install` flags. Credentials come from environment variables instead. */
export interface InstallFlags {
  /** Never ask, even at a terminal. */
  noInput?: boolean;
  json?: boolean;
  dir?: string;
  name?: string;
  domain?: string;
  adminEmail?: string;
  serverIp?: string;
  media?: string;
  medialitServer?: string;
  s3Endpoint?: string;
  s3Region?: string;
  s3PrivateBucket?: string;
  s3PublicBucket?: string;
  s3PublicUrl?: string;
  smtpHost?: string;
  smtpPort?: string;
  smtpUser?: string;
  emailFromName?: string;
  emailFromAddress?: string;
  skipChecks?: boolean;
  noStart?: boolean;
  noBackup?: boolean;
  localCerts?: boolean;
  /** Back to Let's Encrypt after an install with `--local-certs`. */
  noLocalCerts?: boolean;
}

/** `--local-certs` sticks to an installation until `--no-local-certs`. */
function localCerts(flags: InstallFlags, meta: InstallMetadata | null | undefined) {
  if (flags.noLocalCerts) return false;
  return Boolean(flags.localCerts ?? meta?.localCerts);
}

/** The credentials `install` reads from the environment, so they stay out of shell history. */
export const SECRET_ENV = {
  medialitApiKey: "COURSELIT_MEDIALIT_APIKEY",
  s3AccessKey: "COURSELIT_S3_ACCESS_KEY",
  s3SecretKey: "COURSELIT_S3_SECRET_KEY",
  smtpPassword: "COURSELIT_SMTP_PASSWORD",
} as const;

export const DEFAULT_NAME = "courselit";

export function defaultBaseDir() {
  return path.join(os.homedir(), ".courselit");
}

export interface Previous {
  metadata: InstallMetadata | null;
  env: EnvMap;
}

export async function loadPrevious(dir: string): Promise<Previous> {
  const read = (file: string) =>
    readFile(path.join(dir, file), "utf8").catch(() => null);
  const [json, env] = await Promise.all([read("courselit.json"), read(".env")]);
  let metadata: InstallMetadata | null = null;
  if (json) {
    try {
      metadata = JSON.parse(json);
    } catch {
      throw new ConfigError(
        `${path.join(dir, "courselit.json")} isn't valid JSON. Fix or remove it.`,
      );
    }
  }
  return { metadata, env: env ? parseEnvFile(env) : new Map() };
}

/**
 * The configuration without questions: each value from its flag, or else from the
 * previous install, so a re-run needs only the flags that change.
 */
export function configFromFlags(
  name: string,
  flags: InstallFlags,
  env: Record<string, string | undefined>,
  previous: Previous,
): InstallConfig {
  const meta = previous.metadata;
  const missing: string[] = [];
  const need = (value: string | undefined, flag: string): string => {
    if (value === undefined || value === "") missing.push(flag);
    return value ?? "";
  };
  const fromEnv = (key: string, previousKey: string) =>
    env[key] || previous.env.get(previousKey);

  const givenKind = need(flags.media ?? meta?.media.kind, "--media");
  // A missing --media is listed with the rest; RustFS needs no other flags.
  const kind = givenKind ? checkMediaKind(givenKind) : "rustfs";
  const prevMedia = meta?.media.kind === kind ? meta.media : undefined;
  let media: MediaChoice;
  if (kind === "existing") {
    media = {
      kind,
      server: flags.medialitServer ?? prevMedia?.server ?? HOSTED_MEDIALIT_SERVER,
      apiKey: need(
        fromEnv(SECRET_ENV.medialitApiKey, "MEDIALIT_APIKEY"),
        SECRET_ENV.medialitApiKey,
      ),
    };
  } else if (kind === "s3") {
    media = {
      kind,
      endpoint: need(flags.s3Endpoint ?? prevMedia?.endpoint, "--s3-endpoint"),
      region: need(flags.s3Region ?? prevMedia?.region, "--s3-region"),
      accessKey: need(
        fromEnv(SECRET_ENV.s3AccessKey, "S3_ACCESS_KEY"),
        SECRET_ENV.s3AccessKey,
      ),
      secretKey: need(
        fromEnv(SECRET_ENV.s3SecretKey, "S3_SECRET_KEY"),
        SECRET_ENV.s3SecretKey,
      ),
      privateBucket: need(
        flags.s3PrivateBucket ?? prevMedia?.privateBucket,
        "--s3-private-bucket",
      ),
      publicBucket: need(
        flags.s3PublicBucket ?? prevMedia?.publicBucket,
        "--s3-public-bucket",
      ),
      publicUrl: need(flags.s3PublicUrl ?? prevMedia?.publicUrl, "--s3-public-url"),
      // Kept from the last check, for re-runs with --skip-checks.
      ...(prevMedia?.disableTagging ? { disableTagging: true } : {}),
    };
  } else {
    media = { kind };
  }

  const prevEmail = meta?.email;
  const config: InstallConfig = {
    name,
    domain: need(flags.domain ?? meta?.domain, "--domain"),
    adminEmail: need(flags.adminEmail ?? meta?.adminEmail, "--admin-email"),
    ...((flags.serverIp ?? meta?.serverIp)
      ? { serverIp: flags.serverIp ?? meta?.serverIp }
      : {}),
    ...(localCerts(flags, meta) ? { localCerts: true } : {}),
    media,
    smtp: {
      host: need(flags.smtpHost ?? prevEmail?.host, "--smtp-host"),
      port: Number(flags.smtpPort ?? meta?.email.port ?? 587),
      user: flags.smtpUser ?? prevEmail?.user ?? "",
      pass: fromEnv(SECRET_ENV.smtpPassword, "EMAIL_PASS") ?? "",
      fromName: flags.emailFromName ?? meta?.email.fromName ?? "CourseLit",
      fromAddress: need(
        flags.emailFromAddress ?? meta?.email.fromAddress,
        "--email-from-address",
      ),
    },
  };
  if (missing.length > 0) {
    throw new ConfigError(
      `Missing answers: ${missing.join(", ")}. Without a terminal to ask on, every answer is a flag and every credential an environment variable; see \`${NPX} install --help\`.`,
    );
  }
  return checkConfig(config);
}

type S3Media = Extract<MediaChoice, { kind: "s3" }>;

/** Runs the S3 check behind a spinner. Returns the settings with its findings. */
async function verifyS3(ui: Ui, media: S3Media): Promise<S3Media> {
  const spin = ui.spinner();
  spin.start("Checking the S3 buckets with MediaLit and a test file");
  let result: Awaited<ReturnType<typeof checkS3>>;
  try {
    result = await checkS3(media, IMAGES.medialit);
  } catch (error) {
    spin.error("The S3 check failed");
    throw error;
  }
  spin.stop("The S3 buckets work");
  for (const warning of result.warnings) ui.warn(warning);
  if (result.disableTagging) {
    ui.info("This S3 service doesn't support object tags, so MediaLit won't use them.");
  }
  const { disableTagging: _, ...rest } = media;
  return result.disableTagging ? { ...rest, disableTagging: true } : rest;
}

/** The wizard's steps: installation, domain, files, email, review. */
const STEPS = 5;

/**
 * Asks every question, offering flags and the previous answers as defaults.
 * Credentials in `env` win over the previous ones.
 */
export async function askConfig(
  ui: Ui,
  name: string,
  flags: InstallFlags,
  previous: Previous,
  env: NodeJS.ProcessEnv = process.env,
): Promise<InstallConfig> {
  const meta = previous.metadata;
  ui.step(2, STEPS, "Domain and admin");
  let domain = await ui.text("Domain", {
    default: flags.domain ?? meta?.domain,
    placeholder: "example.com, or leave empty if you don't have one",
    check: (v) => (v ? checkDomain(v) : ""),
  });
  if (!domain) {
    domain = await ui.text("This server's public IPv4 address", {
      default: flags.serverIp ?? (await findPublicIp()),
      check: sslipDomain,
    });
    ui.warn(
      `Using ${domain}, a free sslip.io name for this server's IP.\nIt's fine for trying CourseLit. Moving to a real domain later breaks links already sent.`,
    );
  }
  const adminEmail = await ui.text("Admin email", {
    default: flags.adminEmail ?? meta?.adminEmail,
    placeholder: "only this account can create the school",
    check: (v) => checkEmail(v),
  });

  ui.step(3, STEPS, "Uploaded files");
  const kind = await ui.choose<MediaKind>(
    "Where should uploaded files live?",
    [
      { value: "existing", label: "Managed MediaLit" },
      {
        value: "s3",
        label:
          "On this server, storing files in AWS S3, Cloudflare R2 or another S3 service",
      },
      { value: "rustfs", label: "On this server, storing files on its disk" },
    ],
    (flags.media as MediaKind | undefined) ?? meta?.media.kind ?? "rustfs",
  );
  const prevMedia = meta?.media.kind === kind ? meta.media : undefined;
  let media: MediaChoice;
  if (kind === "existing") {
    const server = await ui.text("MediaLit server URL", {
      default: flags.medialitServer ?? prevMedia?.server ?? HOSTED_MEDIALIT_SERVER,
      check: (v) => checkUrl(v, "MediaLit server URL", { allowHttp: true }),
    });
    const apiKey = await ui.secret("MediaLit API key", {
      keep: env[SECRET_ENV.medialitApiKey] || previous.env.get("MEDIALIT_APIKEY"),
    });
    media = { kind, server, apiKey };
  } else if (kind === "s3") {
    // Asked again with the answers given until the buckets pass the check.
    let answers: Partial<S3Media> = {
      endpoint: flags.s3Endpoint ?? prevMedia?.endpoint,
      region: flags.s3Region ?? prevMedia?.region ?? "auto",
      accessKey: env[SECRET_ENV.s3AccessKey] || previous.env.get("S3_ACCESS_KEY"),
      secretKey: env[SECRET_ENV.s3SecretKey] || previous.env.get("S3_SECRET_KEY"),
      privateBucket: flags.s3PrivateBucket ?? prevMedia?.privateBucket,
      publicBucket: flags.s3PublicBucket ?? prevMedia?.publicBucket,
      publicUrl: flags.s3PublicUrl ?? prevMedia?.publicUrl,
      disableTagging: prevMedia?.disableTagging,
    };
    for (;;) {
      const s3: S3Media = {
        kind,
        endpoint: await ui.text("S3 endpoint URL", {
          default: answers.endpoint,
          placeholder: "https://…",
          check: (v) => checkUrl(v, "S3 endpoint"),
        }),
        region: await ui.text("Region", {
          default: answers.region,
          check: (v) => checkLine(v, "region"),
        }),
        accessKey: await ui.secret("Access key", { keep: answers.accessKey }),
        secretKey: await ui.secret("Secret key", { keep: answers.secretKey }),
        privateBucket: await ui.text("Private bucket", {
          default: answers.privateBucket,
          check: checkBucket,
        }),
        publicBucket: await ui.text("Public bucket", {
          default: answers.publicBucket,
          placeholder: "readable by anyone",
          check: checkBucket,
        }),
        publicUrl: await ui.text("Public bucket's URL", {
          default: answers.publicUrl,
          placeholder: "or its CDN's",
          check: (v) => checkUrl(v, "public files URL"),
        }),
        ...(answers.disableTagging ? { disableTagging: true } : {}),
      };
      if (flags.skipChecks) {
        media = s3;
        break;
      }
      try {
        media = await verifyS3(ui, s3);
        break;
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        ui.error(error.message);
        ui.info("Check the S3 settings and try again.");
        answers = s3;
      }
    }
  } else {
    media = { kind };
  }

  ui.step(4, STEPS, "Email");
  ui.info(
    "One SMTP account sends everything: sign-in codes, receipts and the schools' marketing email.",
  );
  const prevEmail = meta?.email;
  const smtp = {
    host: await ui.text("SMTP host", {
      default: flags.smtpHost ?? prevEmail?.host,
      placeholder: "smtp.example.com",
      check: (v) => checkHost(v),
    }),
    port: await ui.text("SMTP port (STARTTLS)", {
      default: flags.smtpPort ?? String(meta?.email.port ?? 587),
      check: checkPort,
    }),
    user: await ui.text("SMTP username", {
      default: flags.smtpUser ?? prevEmail?.user,
      placeholder: "leave empty if the server needs no sign-in",
      check: (v) => checkLine(v, "SMTP username", { optional: true }),
    }),
    pass: await ui.secret("SMTP password", {
      keep: env[SECRET_ENV.smtpPassword] || previous.env.get("EMAIL_PASS"),
      optional: true,
    }),
    fromName: await ui.text("From name", {
      default: flags.emailFromName ?? meta?.email.fromName ?? "CourseLit",
      check: (v) => checkLine(v, "From name"),
    }),
    fromAddress: await ui.text("From address", {
      default: flags.emailFromAddress ?? meta?.email.fromAddress,
      hint: "an address your SMTP server lets you send from",
      placeholder: "no-reply@example.com",
      check: (v) => checkEmail(v, "From address", "no-reply@example.com"),
    }),
  };

  return checkConfig({
    name,
    domain,
    adminEmail,
    media,
    smtp,
    ...((flags.serverIp ?? meta?.serverIp)
      ? { serverIp: flags.serverIp ?? meta?.serverIp }
      : {}),
    ...(localCerts(flags, meta) ? { localCerts: true } : {}),
  });
}

export interface InstallFiles {
  "docker-compose.yml": string;
  ".env": string;
  Caddyfile: string;
  "courselit.json": string;
}

export function renderFiles(config: InstallConfig, previous: Previous): InstallFiles {
  const secrets = ensureSecrets(config.media.kind, previous.env);
  return {
    "docker-compose.yml": renderCompose(config, IMAGES),
    ".env": renderEnv(config, secrets, previous.env),
    Caddyfile: renderCaddyfile(config),
    "courselit.json": renderMetadata(buildMetadata(config, IMAGES)),
  };
}

/** Writes each file in full or not at all; `.env` is readable by its owner only. */
export async function writeFiles(dir: string, files: InstallFiles) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(dir, name);
    const temp = `${target}.tmp-${process.pid}`;
    const mode = name === ".env" ? 0o600 : 0o644;
    await writeFile(temp, content, { mode });
    await chmod(temp, mode);
    await rename(temp, target);
  }
}

function report(result: CheckResult, ui: Ui) {
  for (const warning of result.warnings) ui.warn(warning);
  for (const error of result.errors) ui.error(error);
  return result.errors.length === 0;
}

/** What `--json` prints. */
export interface InstallResult {
  /** `warnings`: CourseLit runs, but a check after starting it failed. */
  status: "done" | "warnings";
  dir: string;
  urls: { admin: string; api: string };
  started: boolean;
  /** Whether SendLit sent the test email. Null without starting. */
  emailWorks: boolean | null;
  /** Whether the admin answered on its public address. Null without starting. */
  reachable: boolean | null;
  warnings: string[];
}

export async function install(
  flags: InstallFlags,
  ask = !flags.noInput && canAsk(),
  ui: Ui = ask ? new ClackUi() : new PlainUi(),
): Promise<InstallResult> {
  const baseDir = path.resolve(flags.dir ?? defaultBaseDir());
  try {
    if (ask) {
      ui.intro(`CourseLit installer ${CLI_VERSION}`);
      ui.step(1, STEPS, "Installation");
    }
    const name = !ask
      ? checkName(flags.name ?? DEFAULT_NAME)
      : await ui.text("Installation name", {
          default: flags.name ?? DEFAULT_NAME,
          check: checkName,
        });
    const dir = path.join(baseDir, name);
    const previous = await loadPrevious(dir);
    if (previous.metadata) {
      ui.info(`Updating ${dir}. Its secrets and the variables you added are kept.`);
    }

    if (!flags.skipChecks) {
      const docker = await checkDocker();
      // A running installation holds ports 80 and 443 itself.
      const ports = previous.metadata
        ? { errors: [], warnings: [] }
        : await checkPorts();
      if (!report(docker, ui) || !report(ports, ui)) {
        throw new ConfigError("Fix the problems above, then run the installer again.");
      }
      ui.success(
        previous.metadata
          ? "Docker and Docker Compose are ready"
          : "Docker and Docker Compose are ready, and ports 80 and 443 are free",
      );
    }

    const checkServerSize = async (config: InstallConfig) => {
      if (flags.skipChecks) return;
      report(
        checkSize(await readResources(baseDir), config.media.kind !== "existing"),
        ui,
      );
    };
    let config: InstallConfig;
    if (ask) {
      // Asked again with the answers given until they're accepted.
      let answers = { flags, previous, env: process.env };
      for (;;) {
        config = await askConfig(
          ui,
          name,
          answers.flags,
          answers.previous,
          answers.env,
        );
        ui.step(5, STEPS, "Review");
        await checkServerSize(config);
        ui.note(summarize(config, dir), "Your answers");
        const next = await ui.choose(
          "Install CourseLit with these answers?",
          [
            { value: "install", label: "Install" },
            {
              value: "change",
              label: "Change answers",
              hint: "asks again, with these filled in",
            },
          ],
          "install",
        );
        if (next === "install") break;
        answers = {
          flags: {
            skipChecks: flags.skipChecks,
            localCerts: flags.localCerts,
            noLocalCerts: flags.noLocalCerts,
          },
          previous: answersAsPrevious(config, previous),
          // The credentials just reviewed, not the environment's.
          env: {},
        };
      }
    } else {
      config = configFromFlags(name, flags, process.env, previous);
      if (config.media.kind === "s3" && !flags.skipChecks) {
        config = { ...config, media: await verifyS3(ui, config.media) };
      }
      await checkServerSize(config);
    }

    if (!flags.noBackup && needsBackup(previous.metadata, IMAGES)) {
      const spin = ui.spinner();
      spin.start(`Backing up the databases of CourseLit ${previous.metadata.cli}`);
      try {
        const saved = await backup(dir, previous.metadata);
        spin.stop(
          saved
            ? `Backed up the databases to ${saved.dump}, and .env to ${saved.env}`
            : "No databases to back up yet",
        );
        if (saved && config.media.kind === "rustfs") {
          ui.info(
            "The backup doesn't include uploaded files; they stay in the storage-data volume.",
          );
        }
      } catch (error) {
        spin.error("The backup failed");
        throw error;
      }
    }

    const files = renderFiles(config, previous);
    await writeFiles(dir, files);
    ui.success(
      `Wrote docker-compose.yml, .env, Caddyfile and courselit.json to ${dir}`,
    );
    showDns(config, ui);
    const host = hostnames(config);
    const result: InstallResult = {
      status: "done",
      dir,
      urls: { admin: `https://${host.admin}`, api: `https://${host.api}` },
      started: false,
      emailWorks: null,
      reachable: null,
      warnings: ui.warnings,
    };
    const signIn = `sign in at https://${host.admin} with ${config.adminEmail} and create your school.`;
    if (flags.noStart) {
      ui.note(`cd ${dir} && docker compose up -d --wait`, "Start CourseLit");
      ui.outro(`Then ${signIn}`);
    } else {
      const started = await start(composeIn(dir), config, ui, {
        deliverySetupKey:
          parseEnvFile(files[".env"]).get("SENDLIT_DELIVERY_SETUP_API_KEY") ?? "",
      });
      Object.assign(result, { started: true, ...started });
      if (!started.reachable || !started.emailWorks) result.status = "warnings";
      ui.outro(
        started.reachable && started.emailWorks
          ? `CourseLit is running. ${signIn[0]!.toUpperCase()}${signIn.slice(1)}`
          : `CourseLit is running, with the problems above. Once they're fixed, ${signIn}`,
      );
    }
    return result;
  } catch (error) {
    if (error instanceof ConfigError && ui.fail(error.message)) error.shown = true;
    throw error;
  } finally {
    ui.close();
  }
}

/** The answers, for the review step. Secrets stay out. */
export function summarize(config: InstallConfig, dir: string): string {
  const media = config.media;
  const smtp = config.smtp;
  const rows: [string, string][] = [
    ["Directory", dir],
    ["Admin", `https://${hostnames(config).admin}`],
    ["Admin email", config.adminEmail],
    [
      "Files",
      media.kind === "existing"
        ? `MediaLit at ${media.server}`
        : media.kind === "s3"
          ? `S3 buckets ${media.privateBucket} and ${media.publicBucket} at ${media.endpoint}`
          : "On this server's disk",
    ],
    ["Email", `${smtp.host}:${smtp.port}${smtp.user ? ` as ${smtp.user}` : ""}`],
    ["Sent from", `${smtp.fromName} <${smtp.fromAddress}>`],
    [
      "HTTPS",
      config.localCerts
        ? "Local certificates (not trusted by browsers)"
        : "Let's Encrypt",
    ],
  ];
  return rows.map(([label, value]) => `${label.padEnd(12)}${value}`).join("\n");
}

/** Offers the answers just given, secrets included, as the defaults to change. */
function answersAsPrevious(config: InstallConfig, previous: Previous): Previous {
  const env = new Map(previous.env);
  const keep = (name: string, value: string | undefined) => {
    if (value) env.set(name, value);
  };
  const media = config.media;
  if (media.kind === "existing") keep("MEDIALIT_APIKEY", media.apiKey);
  if (media.kind === "s3") {
    keep("S3_ACCESS_KEY", media.accessKey);
    keep("S3_SECRET_KEY", media.secretKey);
  }
  keep("EMAIL_PASS", config.smtp.pass);
  return { metadata: buildMetadata(config, IMAGES), env };
}

function showDns(config: InstallConfig, ui: Ui) {
  const ip = sslipIp(config.domain);
  ui.note(
    ip
      ? `${config.domain} and the names under it already point at ${ip}.`
      : `Point two A records at this server:\n  ${config.domain}\n  *.${config.domain}`,
    "DNS",
  );
}
