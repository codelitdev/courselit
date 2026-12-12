import { createTransport } from "nodemailer";
import {
  sendLitConfig,
  sendSendLitTransactionalEmail,
  type FetchLike,
} from "./sendlit-client.js";

/**
 * The platform's sending streams (docs/wip/plan-limits.md, section 6). Each
 * can have its own SendLit team, so sign-in codes never share a rate limit or
 * a suppression list with receipts and notifications (S21).
 */
export type MailStream = "staff" | "sign_in" | "transactional" | "notifications";

export const MAIL_STREAM_KEY_ENV: Record<MailStream, string> = {
  staff: "SENDLIT_PLATFORM_STAFF_TEAM_API_KEY",
  sign_in: "SENDLIT_PLATFORM_SIGN_IN_TEAM_API_KEY",
  transactional: "SENDLIT_PLATFORM_TRANSACTIONAL_TEAM_API_KEY",
  notifications: "SENDLIT_PLATFORM_NOTIFICATIONS_TEAM_API_KEY",
};

/** The stream's own team key, else the single platform team key. */
export function platformTeamApiKey(
  env: Record<string, string | undefined>,
  stream: MailStream,
): string | undefined {
  return (
    env[MAIL_STREAM_KEY_ENV[stream]]?.trim() || env.SENDLIT_PLATFORM_TEAM_API_KEY?.trim() || undefined
  );
}

export type SystemMailMessage = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  /** The From name instead of the sender's own, at the sender's address. */
  fromName?: string;
  /** Which platform team sends it; staff mail when unset. */
  stream?: MailStream;
  /** Lets SendLit drop a retried duplicate. */
  idempotencyKey?: string;
  /** Extra headers, e.g. `List-Unsubscribe` and `List-Unsubscribe-Post`. */
  headers?: Record<string, string>;
};

export type SystemMailDelivery = "sendlit" | "smtp" | "console";

type Environment = Record<string, string | undefined>;

type SmtpTransport = {
  sendMail(message: Record<string, unknown>): Promise<unknown>;
};

type SmtpTransportFactory = (options: {
  host: string;
  port: number;
  auth?: { user: string; pass: string };
}) => SmtpTransport;

export class SystemMailDeliveryError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "SystemMailDeliveryError";
    if (cause !== undefined) this.cause = cause;
  }
}

export function escapeHtml(value: string): string {
  return value.replace(
    /[&<>'"]/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        "'": "&#39;",
        '"': "&quot;",
      })[character] ?? character,
  );
}

function textAsHtml(text: string): string {
  return `<p>${escapeHtml(text).replace(/\r?\n/g, "<br />")}</p>`;
}

function smtpConfig(env: Environment) {
  const host = env.EMAIL_HOST?.trim();
  if (!host) return null;
  const user = env.EMAIL_USER?.trim();
  const portValue = Number(env.EMAIL_PORT ?? "587");
  return {
    host,
    port: Number.isFinite(portValue) && portValue > 0 ? portValue : 587,
    auth: user ? { user, pass: env.EMAIL_PASS ?? "" } : undefined,
    from: env.EMAIL_FROM?.trim() || undefined,
  };
}

/**
 * Delivers CourseLit-owned system mail using the deployment-level provider.
 * SendLit intentionally wins over SMTP when its platform team key is set;
 * school-level SendLit teams are reserved for school-owned marketing mail.
 * With neither provider configured, non-production environments dump the
 * message to the API console for local development. Production fails closed
 * rather than logging sensitive message contents such as authentication codes.
 */
export async function sendSystemMail(
  message: SystemMailMessage,
  options: {
    env?: Environment;
    fetcher?: FetchLike;
    transportFactory?: SmtpTransportFactory;
  } = {},
): Promise<SystemMailDelivery> {
  const env = options.env ?? process.env;
  const teamApiKey = platformTeamApiKey(env, message.stream ?? "staff");

  if (teamApiKey) {
    await sendSendLitTransactionalEmail(
      teamApiKey,
      {
        to: message.to,
        subject: message.subject,
        html: message.html ?? textAsHtml(message.text),
        ...(message.fromName ? { fromName: message.fromName } : {}),
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        ...(message.idempotencyKey ? { idempotencyKey: message.idempotencyKey } : {}),
        ...(hasHeaders(message.headers) ? { headers: message.headers } : {}),
      },
      { config: sendLitConfig(env), fetcher: options.fetcher },
    );
    return "sendlit";
  }

  const smtp = smtpConfig(env);
  if (smtp) {
    try {
      const transporter = options.transportFactory
        ? options.transportFactory({
            host: smtp.host,
            port: smtp.port,
            ...(smtp.auth ? { auth: smtp.auth } : {}),
          })
        : createTransport({
            host: smtp.host,
            port: smtp.port,
            ...(smtp.auth ? { auth: smtp.auth } : {}),
          });
      await transporter.sendMail({
        ...(smtp.from ? { from: smtpFrom(smtp.from, message.fromName) } : {}),
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html ?? textAsHtml(message.text),
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        ...(hasHeaders(message.headers) ? { headers: message.headers } : {}),
      });
      return "smtp";
    } catch (error) {
      throw new SystemMailDeliveryError("SMTP system mail delivery failed", error);
    }
  }

  if (env.NODE_ENV === "production") {
    throw new SystemMailDeliveryError(
      "System email delivery is not configured",
    );
  }

  console.info("[CourseLit] System email", message); // eslint-disable-line no-console
  return "console";
}

function hasHeaders(headers: Record<string, string> | undefined): headers is Record<string, string> {
  return Boolean(headers && Object.keys(headers).length > 0);
}

/** `EMAIL_FROM` with its name replaced by `fromName`, keeping the address. */
export function smtpFrom(
  from: string,
  fromName: string | undefined,
): string | { name: string; address: string } {
  if (!fromName) return from;
  const address = /<([^<>]+)>\s*$/.exec(from)?.[1] ?? from.trim();
  return { name: fromName, address };
}

/**
 * When a team invitation expires, as people read dates ("December 19, 2026
 * at 6:11 PM GMT+5:30"), in the school's time zone, or UTC when the school
 * has none (or an unknown one).
 */
export function formatInvitationExpiry(
  expiresAt: Date,
  timeZone?: string | null,
): string {
  const options: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  };
  if (timeZone) {
    try {
      return new Intl.DateTimeFormat("en-US", { ...options, timeZone }).format(
        expiresAt,
      );
    } catch {
      // An unknown zone falls back to UTC.
    }
  }
  return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(
    expiresAt,
  );
}

export function sendTeamInvitationEmail(input: {
  email: string;
  acceptUrl: string;
  schoolName: string;
  inviterName: string | null;
  expiresAt: Date;
  /** The school's IANA time zone, for the expiry date. */
  timeZone?: string | null;
}): Promise<SystemMailDelivery> {
  const acceptUrl = escapeHtml(input.acceptUrl);
  const email = escapeHtml(input.email);
  const schoolName = escapeHtml(input.schoolName);
  const inviterName = escapeHtml(input.inviterName || "Someone");
  const expiresAt = formatInvitationExpiry(input.expiresAt, input.timeZone);
  const subjectSchoolName = input.schoolName.replace(/[\r\n]+/g, " ").trim();
  return sendSystemMail({
    to: input.email,
    subject: `Join ${subjectSchoolName} on CourseLit`,
    text: `${input.inviterName || "Someone"} invited you to join ${input.schoolName} on CourseLit.\n\nYou've been invited to collaborate on this school.\n\nThis invitation expires on ${expiresAt}.\n\nSign in with ${input.email}, then accept the invitation: ${input.acceptUrl}`,
    html: `<p>${inviterName} invited you to join ${schoolName} on CourseLit.</p><p>You've been invited to collaborate on this school.</p><p>This invitation expires on ${expiresAt}.</p><p>Sign in with ${email}, then <a href="${acceptUrl}">accept the invitation</a>.</p>`,
  });
}
