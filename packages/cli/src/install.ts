import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  checkBucket,
  checkConfig,
  checkDomain,
  checkEmail,
  checkLine,
  checkMediaKind,
  checkName,
  checkPort,
  checkUrl,
  ConfigError,
  EMAIL_PROVIDERS,
  type EmailProvider,
  HOSTED_MEDIALIT_SERVER,
  hostnames,
  type InstallConfig,
  type MediaChoice,
  type MediaKind,
  sslipDomain,
  sslipIp,
} from "./config.ts";
import { type EnvMap, parseEnvFile } from "./env-file.ts";
import { IMAGES } from "./pins.ts";
import {
  type CheckResult,
  checkDocker,
  checkPorts,
  checkSize,
  findPublicIp,
  readResources,
} from "./prechecks.ts";
import { Prompter } from "./prompt.ts";
import { renderCaddyfile } from "./render/caddyfile.ts";
import { renderCompose } from "./render/compose.ts";
import { renderEnv } from "./render/env.ts";
import {
  buildMetadata,
  type InstallMetadata,
  renderMetadata,
} from "./render/metadata.ts";
import { ensureSecrets } from "./secrets.ts";

/** `install` flags. Credentials come from environment variables instead. */
export interface InstallFlags {
  ci?: boolean;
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
  emailProvider?: string;
  smtpHost?: string;
  smtpPort?: string;
  smtpUser?: string;
  emailFromName?: string;
  emailFromAddress?: string;
  skipChecks?: boolean;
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
 * The configuration for `--ci`: each value from its flag, or else from the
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

  const kind = checkMediaKind(need(flags.media ?? meta?.media.kind, "--media"));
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
    };
  } else {
    media = { kind };
  }

  const config: InstallConfig = {
    name,
    domain: need(flags.domain ?? meta?.domain, "--domain"),
    adminEmail: need(flags.adminEmail ?? meta?.adminEmail, "--admin-email"),
    ...((flags.serverIp ?? meta?.serverIp)
      ? { serverIp: flags.serverIp ?? meta?.serverIp }
      : {}),
    media,
    smtp: {
      provider: (flags.emailProvider ??
        meta?.email.provider ??
        "smtp") as EmailProvider,
      host: need(flags.smtpHost ?? meta?.email.host, "--smtp-host"),
      port: Number(flags.smtpPort ?? meta?.email.port ?? 587),
      user: flags.smtpUser ?? meta?.email.user ?? "",
      pass: fromEnv(SECRET_ENV.smtpPassword, "EMAIL_PASS") ?? "",
      fromName: flags.emailFromName ?? meta?.email.fromName ?? "CourseLit",
      fromAddress: need(
        flags.emailFromAddress ?? meta?.email.fromAddress,
        "--email-from-address",
      ),
    },
  };
  if (missing.length > 0) {
    throw new ConfigError(`--ci needs: ${missing.join(", ")}`);
  }
  return checkConfig(config);
}

/** Asks every question, offering flags and the previous answers as defaults. */
export async function askConfig(
  p: Prompter,
  name: string,
  flags: InstallFlags,
  previous: Previous,
): Promise<InstallConfig> {
  const meta = previous.metadata;
  let domain = await p.text(
    "Domain, without https:// (for example example.com). Leave empty if you don't have one",
    {
      default: flags.domain ?? meta?.domain,
      check: (v) => (v ? checkDomain(v) : ""),
    },
  );
  if (!domain) {
    p.say(
      "  CourseLit can use a free sslip.io name that points at this server's IP. It's fine for",
    );
    p.say(
      "  trying CourseLit, but links in emails and pages use it, so moving to a real domain later",
    );
    p.say("  breaks the links already sent.");
    domain = await p.text("This server's public IPv4 address", {
      default: flags.serverIp ?? (await findPublicIp()),
      check: sslipDomain,
    });
    p.say(`  Using ${domain}`);
  }
  const adminEmail = await p.text(
    "Admin email. Only this account can create the school",
    { default: flags.adminEmail ?? meta?.adminEmail, check: (v) => checkEmail(v) },
  );

  p.say();
  const kind = await p.choose<MediaKind>(
    "Where should uploaded files live?",
    [
      {
        value: "existing",
        label:
          "An existing MediaLit server: hosted MediaLit, or your own (choose this when moving a v0 school)",
      },
      { value: "rustfs", label: "On this server: MediaLit with RustFS storage" },
      {
        value: "s3",
        label: "A hosted S3 service, such as AWS S3 or Cloudflare R2, with MediaLit",
      },
    ],
    (flags.media as MediaKind | undefined) ?? meta?.media.kind ?? "rustfs",
  );
  const prevMedia = meta?.media.kind === kind ? meta.media : undefined;
  let media: MediaChoice;
  if (kind === "existing") {
    const server = await p.text("MediaLit server URL", {
      default: flags.medialitServer ?? prevMedia?.server ?? HOSTED_MEDIALIT_SERVER,
      check: (v) => checkUrl(v, "MediaLit server URL", { allowHttp: true }),
    });
    const apiKey = await p.secret("MediaLit API key", {
      keep:
        process.env[SECRET_ENV.medialitApiKey] || previous.env.get("MEDIALIT_APIKEY"),
    });
    media = { kind, server, apiKey };
  } else if (kind === "s3") {
    media = {
      kind,
      endpoint: await p.text("S3 endpoint URL", {
        default: flags.s3Endpoint ?? prevMedia?.endpoint,
        check: (v) => checkUrl(v, "S3 endpoint"),
      }),
      region: await p.text("Region", {
        default: flags.s3Region ?? prevMedia?.region ?? "auto",
        check: (v) => checkLine(v, "region"),
      }),
      accessKey: await p.secret("Access key", {
        keep: process.env[SECRET_ENV.s3AccessKey] || previous.env.get("S3_ACCESS_KEY"),
      }),
      secretKey: await p.secret("Secret key", {
        keep: process.env[SECRET_ENV.s3SecretKey] || previous.env.get("S3_SECRET_KEY"),
      }),
      privateBucket: await p.text("Private bucket", {
        default: flags.s3PrivateBucket ?? prevMedia?.privateBucket,
        check: checkBucket,
      }),
      publicBucket: await p.text("Public bucket, readable by anyone", {
        default: flags.s3PublicBucket ?? prevMedia?.publicBucket,
        check: checkBucket,
      }),
      publicUrl: await p.text("Public URL of the public bucket, or of its CDN", {
        default: flags.s3PublicUrl ?? prevMedia?.publicUrl,
        check: (v) => checkUrl(v, "public files URL"),
      }),
    };
  } else {
    media = { kind };
  }

  p.say();
  p.say("Email. One SMTP account sends sign-in codes and receipts, and the schools'");
  p.say("marketing email.");
  const provider = await p.choose<EmailProvider>(
    "Email provider",
    (Object.keys(EMAIL_PROVIDERS) as EmailProvider[]).map((value) => ({
      value,
      label: EMAIL_PROVIDERS[value],
    })),
    (flags.emailProvider as EmailProvider | undefined) ??
      meta?.email.provider ??
      "smtp",
  );
  const smtp = {
    provider,
    host: await p.text("SMTP host", {
      default: flags.smtpHost ?? meta?.email.host,
      check: (v) => checkLine(v, "SMTP host"),
    }),
    port: await p.text("SMTP port (STARTTLS)", {
      default: flags.smtpPort ?? String(meta?.email.port ?? 587),
      check: checkPort,
    }),
    user: await p.text("SMTP username", {
      default: flags.smtpUser ?? meta?.email.user,
      check: (v) => checkLine(v, "SMTP username", { optional: true }),
    }),
    pass: await p.secret("SMTP password", {
      keep: process.env[SECRET_ENV.smtpPassword] || previous.env.get("EMAIL_PASS"),
      optional: true,
    }),
    fromName: await p.text("From name", {
      default: flags.emailFromName ?? meta?.email.fromName ?? "CourseLit",
      check: (v) => checkLine(v, "From name"),
    }),
    fromAddress: await p.text("From address", {
      default: flags.emailFromAddress ?? meta?.email.fromAddress,
      check: (v) => checkEmail(v, "From address"),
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

function report(result: CheckResult, out: (line: string) => void) {
  for (const warning of result.warnings) out(`! ${warning}`);
  for (const error of result.errors) out(`✗ ${error}`);
  return result.errors.length === 0;
}

export async function install(
  flags: InstallFlags,
  out = (line: string) => console.log(line),
) {
  const baseDir = path.resolve(flags.dir ?? defaultBaseDir());
  const prompter = flags.ci ? null : new Prompter();
  try {
    if (!flags.ci) {
      out(
        "CourseLit installer. Press Ctrl+C to stop at any time; nothing is written until the end.",
      );
      out("");
    }
    const name = prompter
      ? await prompter.text("Installation name", {
          default: flags.name ?? DEFAULT_NAME,
          check: checkName,
        })
      : checkName(flags.name ?? DEFAULT_NAME);
    const dir = path.join(baseDir, name);
    const previous = await loadPrevious(dir);
    if (previous.metadata) {
      out(
        `Updating the installation in ${dir}. Secrets and variables you added are kept.`,
      );
    }

    if (!flags.skipChecks) {
      const docker = await checkDocker();
      // A running installation holds ports 80 and 443 itself.
      const ports = previous.metadata
        ? { errors: [], warnings: [] }
        : await checkPorts();
      if (!report(docker, out) || !report(ports, out)) {
        throw new ConfigError("Fix the problems above, then run the installer again.");
      }
    }

    const config = prompter
      ? await askConfig(prompter, name, flags, previous)
      : configFromFlags(name, flags, process.env, previous);

    if (!flags.skipChecks) {
      report(
        checkSize(await readResources(baseDir), config.media.kind !== "existing"),
        out,
      );
    }

    await writeFiles(dir, renderFiles(config, previous));
    printNextSteps(config, dir, out);
    return { dir, config };
  } finally {
    prompter?.close();
  }
}

function printNextSteps(
  config: InstallConfig,
  dir: string,
  out: (line: string) => void,
) {
  const host = hostnames(config);
  out("");
  out(`Wrote docker-compose.yml, .env, Caddyfile and courselit.json to ${dir}.`);
  out("");
  if (sslipIp(config.domain)) {
    out(
      `${config.domain} and the names under it already point at ${sslipIp(config.domain)}, so there's no DNS to set up.`,
    );
  } else {
    out("Point two DNS A records at this server:");
    out(`  ${config.domain}`);
    out(`  *.${config.domain}`);
  }
  out("");
  out("Start CourseLit:");
  out(`  cd ${dir} && docker compose up -d --wait`);
  out("");
  out(
    `Then sign in at https://${host.admin} with ${config.adminEmail} and create your school.`,
  );
}
