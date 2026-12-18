/** What `courselit install` asks for, and the checks on each answer. */

export type MediaChoice =
  /** An existing MediaLit server: hosted MediaLit or one the user runs. */
  | { kind: "existing"; server: string; apiKey: string }
  /** The bundled MediaLit with RustFS on the server's disk. */
  | { kind: "rustfs" }
  /** The bundled MediaLit with a hosted S3 provider, such as AWS S3 or R2. */
  | {
      kind: "s3";
      endpoint: string;
      region: string;
      accessKey: string;
      secretKey: string;
      privateBucket: string;
      publicBucket: string;
      /** Where browsers download public files: the public bucket's URL or a CDN. */
      publicUrl: string;
    };

export type MediaKind = MediaChoice["kind"];

export const MEDIA_KINDS: readonly MediaKind[] = ["existing", "rustfs", "s3"];

/** Only tells SendLit which sending-rate defaults and bounce-report format to use. */
export const EMAIL_PROVIDERS = {
  ses: "Amazon SES",
  postmark: "Postmark",
  resend: "Resend",
  sendgrid: "SendGrid",
  mailgun: "Mailgun",
  smtp: "Another SMTP server",
} as const;

export type EmailProvider = keyof typeof EMAIL_PROVIDERS;

/** What each provider's SMTP settings look like, to prefill and explain the questions. */
export const SMTP_PRESETS: Record<
  EmailProvider,
  {
    host?: string;
    hostHint?: string;
    user?: string;
    userHint?: string;
    passHint?: string;
  }
> = {
  ses: {
    host: "email-smtp.us-east-1.amazonaws.com",
    hostHint: "use your SES region",
    userHint: "from the SMTP settings in the SES console, not your AWS keys",
    passHint: "from the SMTP settings in the SES console",
  },
  postmark: {
    host: "smtp.postmarkapp.com",
    userHint: "your server API token",
    passHint: "your server API token again",
  },
  resend: { host: "smtp.resend.com", user: "resend", passHint: "a Resend API key" },
  sendgrid: {
    host: "smtp.sendgrid.net",
    user: "apikey",
    passHint: "a SendGrid API key",
  },
  mailgun: {
    host: "smtp.mailgun.org",
    hostHint: "smtp.eu.mailgun.org for EU domains",
    userHint: "such as postmaster@mg.example.com",
    passHint: "that SMTP user's password",
  },
  smtp: { hostHint: "such as smtp.example.com" },
};

export interface SmtpSettings {
  provider: EmailProvider;
  host: string;
  port: number;
  user: string;
  pass: string;
  fromName: string;
  fromAddress: string;
}

export interface InstallConfig {
  /** Names the installation: files go in `<base>/<name>/`. */
  name: string;
  /** The platform domain, for example `example.com`. */
  domain: string;
  /** Becomes `SUPER_ADMIN_EMAIL`, the only account that can create the school. */
  adminEmail: string;
  media: MediaChoice;
  smtp: SmtpSettings;
  /** The server's public IPv4 address, shown to schools as the A record for apex domains. */
  serverIp?: string;
}

/** The default for media option 1. */
export const HOSTED_MEDIALIT_SERVER = "https://api.medialit.cloud";

export class ConfigError extends Error {
  /** Set once the message has been shown to the user. */
  shown = false;
}

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const EMAIL = /^[^\s@<>"'`$\\]+@[^\s@<>"'`$\\]+\.[^\s@<>"'`$\\]+$/;
const IPV4 =
  /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const HOST = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*$/;

export function checkName(value: string): string {
  const name = value.trim();
  if (!NAME.test(name)) {
    throw new ConfigError(
      "The installation name may use lowercase letters, digits and hyphens, and must start with a letter or digit (at most 40 characters).",
    );
  }
  return name;
}

/**
 * A free hostname for a server without a domain: `<ip>.sslip.io` and every
 * name under it resolve to that IP, so the usual hostnames work.
 */
export function sslipDomain(ip: string): string {
  return `${checkIp(ip).replaceAll(".", "-")}.sslip.io`;
}

/** The IP an sslip.io domain resolves to, or undefined for other domains. */
export function sslipIp(domain: string): string | undefined {
  const match = /^(\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3})\.sslip\.io$/.exec(domain);
  const ip = match?.[1]?.replaceAll("-", ".");
  return ip && IPV4.test(ip) ? ip : undefined;
}

/** An IPv4 address becomes its sslip.io domain. */
export function checkDomain(value: string): string {
  if (IPV4.test(value.trim())) return sslipDomain(value);
  const domain = value.trim().toLowerCase().replace(/\.$/, "");
  const labels = domain.split(".");
  if (
    domain.length > 200 ||
    labels.length < 2 ||
    !labels.every((label) => LABEL.test(label)) ||
    /^\d+$/.test(labels.at(-1)!)
  ) {
    throw new ConfigError(
      `"${value.trim()}" is not a domain name. Give the bare domain, for example example.com, without https:// or a path.`,
    );
  }
  return domain;
}

export function checkEmail(
  value: string,
  what = "email address",
  example = "you@example.com",
): string {
  const email = value.trim();
  if (email.length > 254 || !EMAIL.test(email)) {
    throw new ConfigError(
      `The ${what} must be a single email address, such as ${example}.`,
    );
  }
  return email;
}

export function checkUrl(
  value: string,
  what: string,
  opts: { allowHttp?: boolean } = {},
) {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new ConfigError(`The ${what} must be a full URL, for example https://…`);
  }
  const allowed = opts.allowHttp ? ["https:", "http:"] : ["https:"];
  if (!allowed.includes(url.protocol)) {
    throw new ConfigError(
      `The ${what} must start with ${opts.allowHttp ? "http:// or " : ""}https://.`,
    );
  }
  if (url.search || url.hash || url.username) {
    throw new ConfigError(`The ${what} can't have a query, fragment or credentials.`);
  }
  return url.toString().replace(/\/$/, "");
}

export function checkPort(value: string | number): number {
  const port = typeof value === "number" ? value : Number(value.trim());
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError("The port must be a number, such as 587.");
  }
  // CourseLit and SendLit connect with STARTTLS, which port 465 doesn't offer.
  if (port === 465) {
    throw new ConfigError(
      "Port 465 needs implicit TLS, which CourseLit doesn't use. Use your provider's STARTTLS port instead, usually 587 or 2525.",
    );
  }
  return port;
}

export function checkIp(value: string): string {
  const ip = value.trim();
  if (!IPV4.test(ip)) {
    throw new ConfigError("Enter an IPv4 address, such as 203.0.113.5.");
  }
  return ip;
}

export function checkBucket(value: string): string {
  const bucket = value.trim();
  if (!BUCKET.test(bucket)) {
    throw new ConfigError(
      "A bucket name has 3 to 63 lowercase letters, digits, dots or hyphens, such as my-school-files.",
    );
  }
  return bucket;
}

/** Text that ends up in a single `.env` line. */
export function checkLine(
  value: string,
  what: string,
  opts: { optional?: boolean } = {},
) {
  const text = value.trim();
  if (!text && !opts.optional) throw new ConfigError(`The ${what} is required.`);
  if (/[\r\n\0]/.test(text)) throw new ConfigError(`The ${what} must be on one line.`);
  return text;
}

/** A host name only: no scheme, port or path. */
export function checkHost(value: string, what = "SMTP host"): string {
  const host = value.trim().toLowerCase().replace(/\.$/, "");
  if (!HOST.test(host)) {
    throw new ConfigError(
      `Enter only the ${what}'s name, such as smtp.example.com, without smtp:// or a port.`,
    );
  }
  return host;
}

export function checkProvider(value: string): EmailProvider {
  const provider = value.trim().toLowerCase();
  if (!(provider in EMAIL_PROVIDERS)) {
    throw new ConfigError(
      `Unknown email provider "${value}". Use one of: ${Object.keys(EMAIL_PROVIDERS).join(", ")}.`,
    );
  }
  return provider as EmailProvider;
}

export function checkMediaKind(value: string): MediaKind {
  const kind = value.trim().toLowerCase();
  if (!(MEDIA_KINDS as readonly string[]).includes(kind)) {
    throw new ConfigError(
      `Unknown media option "${value}". Use one of: ${MEDIA_KINDS.join(", ")}.`,
    );
  }
  return kind as MediaKind;
}

/** Checks a whole configuration, as the wizard and `--ci` both build it. */
export function checkConfig(config: InstallConfig): InstallConfig {
  const domain = checkDomain(config.domain);
  // Schools' apex domains point at the same IP, so it is the A record to show.
  const serverIp = config.serverIp || sslipIp(domain);
  const media = checkMedia(config.media);
  const smtp: SmtpSettings = {
    provider: checkProvider(config.smtp.provider),
    host: checkHost(config.smtp.host),
    port: checkPort(config.smtp.port),
    user: checkLine(config.smtp.user, "SMTP username", { optional: true }),
    pass: checkLine(config.smtp.pass, "SMTP password", { optional: true }),
    fromName: checkLine(config.smtp.fromName, "From name"),
    fromAddress: checkEmail(
      config.smtp.fromAddress,
      "From address",
      "no-reply@example.com",
    ),
  };
  if (/[<>"]/.test(smtp.fromName)) {
    throw new ConfigError("The From name can't contain <, > or \".");
  }
  return {
    name: checkName(config.name),
    domain,
    adminEmail: checkEmail(config.adminEmail, "admin email"),
    media,
    smtp,
    ...(serverIp ? { serverIp: checkIp(serverIp) } : {}),
  };
}

function checkMedia(media: MediaChoice): MediaChoice {
  switch (media.kind) {
    case "existing":
      return {
        kind: "existing",
        server: checkUrl(media.server, "MediaLit server URL", { allowHttp: true }),
        apiKey: checkLine(media.apiKey, "MediaLit API key"),
      };
    case "rustfs":
      return { kind: "rustfs" };
    case "s3":
      return {
        kind: "s3",
        endpoint: checkUrl(media.endpoint, "S3 endpoint"),
        region: checkLine(media.region, "S3 region"),
        accessKey: checkLine(media.accessKey, "S3 access key"),
        secretKey: checkLine(media.secretKey, "S3 secret key"),
        privateBucket: checkBucket(media.privateBucket),
        publicBucket: checkBucket(media.publicBucket),
        publicUrl: checkUrl(media.publicUrl, "public files URL"),
      };
  }
}

/** The hostnames the installation answers on, all under the platform domain. */
export function hostnames(config: Pick<InstallConfig, "domain" | "media">) {
  const d = config.domain;
  return {
    root: d,
    admin: `admin.${d}`,
    api: `api.${d}`,
    mail: `mail.${d}`,
    sites: `sites.${d}`,
    media: config.media.kind === "existing" ? null : `media.${d}`,
    files: config.media.kind === "rustfs" ? `files.${d}` : null,
  };
}
