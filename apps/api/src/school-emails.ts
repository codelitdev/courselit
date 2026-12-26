import { type Clock, uuidv7 } from "@codelitdev/platform";
import { canonicalTimeZone } from "@courselit/api-contract";
import { createLearnerTranslator, type LearnerTranslator } from "@courselit/learner-i18n";
import { and, count, eq, gte } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { schoolSiteUrl } from "./membership-events.js";
import {
  LEARNER_NOTIFICATION_TYPES,
  type NotificationEmailPriority,
  notificationCapLimit,
} from "./notification-email-policy.js";
import { learnerUnsubscribe, type UnsubscribeScope } from "./notification-unsubscribe.js";
import { recordHeldPlatformMail } from "./platform-mail-held.js";
import { senderName } from "./sendlit-sender.js";
import {
  lastKnownPlan,
  planIncludesFeature,
  REMOVE_BRANDING_FEATURE,
} from "./school-plan.js";
import { schoolSendsMail } from "./school-state.js";
import { courseLitBadgeUrl } from "./storefront-plan.js";
import { escapeHtml, type MailStream } from "./system-mail.js";
import type { AppDb } from "./types.js";

/** An email a school sends to one person: notifications, access grants and
 * lead-magnet deliveries. Delivered by the worker through the school's
 * mailing team, so a slow or unavailable mailing service never fails the
 * request that caused the email. */
/**
 * The time zone for dates in a school's emails: the school's own, or UTC when
 * it hasn't set one (or its zone is unknown).
 */
export function emailTimeZone(schoolTimeZone: string | null): string {
  return (schoolTimeZone && canonicalTimeZone(schoolTimeZone)) || "UTC";
}

export type SendSchoolEmailPayload = {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
  /** Which platform team sends it; set by `queueSchoolEmail`. */
  stream?: MailStream;
  /** The From name: the school's, on learner mail; set by `queueSchoolEmail`. */
  fromName?: string;
  /**
   * When the email stops being useful, e.g. an event's start for its
   * reminder or cancellation. Mail that could only go out after it (held by
   * the daily cap, or retried too long) is dropped instead of sent late.
   * Stored as an ISO string.
   */
  expiresAt?: Date | string;
  /** Tells a learner about money taken, or about to be: it goes out even
   * while the school is suspended (`schoolSendsMail`). */
  aboutCharge?: boolean;
  /** Extra headers, e.g. `List-Unsubscribe` on learner notification mail. */
  headers?: Record<string, string>;
};

/**
 * When a queued email stops being useful: its own `expiresAt`, else, for an
 * event reminder, the event's start, which its idempotency key carries
 * (`event-reminder:<event>:<kind>:<account>:<startsAt ms>`).
 */
export function emailExpiry(payload: {
  expiresAt?: Date | string | null;
  idempotencyKey?: string | null;
}): Date | null {
  if (payload.expiresAt) {
    const date = new Date(payload.expiresAt);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const reminder = /^event-reminder:.*:(\d{10,})$/.exec(payload.idempotencyKey ?? "");
  return reminder ? new Date(Number(reminder[1])) : null;
}

/**
 * Daily caps per school on platform mail (docs/wip/plan-limits.md, S14 and
 * S22). Notifications have their own budget, so a busy community can never
 * use up the allowance that receipts and access emails need.
 */
export const PLATFORM_MAIL_DAILY_CAPS: Record<
  "transactional" | "notifications",
  Record<"trial" | "pro" | "business", number>
> = {
  transactional: { trial: 200, pro: 2_000, business: 10_000 },
  notifications: { trial: 500, pro: 5_000, business: 25_000 },
};

/**
 * The cap tier from the school's last confirmed plan (`schools.last_plan`), so
 * queueing an email never waits on billing. Anything not known to be paid
 * gets the smallest cap. `null` is uncapped (self-hosted).
 */
export function platformMailTier(lastPlan: unknown): "trial" | "pro" | "business" | null {
  if (process.env.BILLING_MODE === "oss") return null;
  const plan = lastPlan as { kind?: string; plan?: string } | null;
  if (plan?.kind === "oss") return null;
  if (plan?.kind === "paid" && (plan.plan === "pro" || plan.plan === "business")) {
    return plan.plan;
  }
  return "trial";
}

/**
 * Whether learner mail from a school carries the "Powered by CourseLit"
 * badge: always, unless the school hid it and its plan includes
 * `remove_branding`. Read from the cached `last_plan`, as mail is queued
 * outside any request that could ask billing.
 */
export function emailShowsCourseLitBadge(school: {
  hideCourseLitBranding: boolean;
  lastPlan: unknown;
}): boolean {
  if (!school.hideCourseLitBranding) return true;
  if (process.env.BILLING_MODE === "oss") return false;
  const plan = lastKnownPlan({ kind: "unknown" }, school.lastPlan);
  return !planIncludesFeature(plan, REMOVE_BRANDING_FEATURE);
}

/** Adds the badge at the end of a rendered email. */
export function withCourseLitBadge(
  email: { html: string; text: string },
  subdomain: string,
  locale = "en",
): { html: string; text: string } {
  const { t } = createLearnerTranslator(locale);
  const url = escapeHtml(courseLitBadgeUrl(subdomain));
  // The message is ours; only the link wraps its "CourseLit".
  const poweredBy = t.markup("emails.poweredBy", {
    link: (chunks) =>
      `<a href="${url}" rel="nofollow" style="color:#6b7280;font-weight:bold">${chunks}</a>`,
  });
  const badge = `<p style="margin:24px 0 0;font-size:12px;color:#6b7280;text-align:center">${poweredBy}</p>`;
  const html = email.html.includes("</div></body>")
    ? email.html.replace(
        /<\/div><\/body>(?![\s\S]*<\/div><\/body>)/,
        `${badge}</div></body>`,
      )
    : `${email.html}${badge}`;
  return {
    html,
    text: `${email.text}\n\n${t("emails.poweredByText", { url: courseLitBadgeUrl(subdomain) })}`,
  };
}

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

async function platformMailUsedToday(
  db: AppDb,
  schoolId: string,
  stream: "transactional" | "notifications",
  now: Date,
): Promise<number> {
  const [row] = await db
    .select({ count: count() })
    .from(schema.rateLimitEvents)
    .where(
      and(
        eq(schema.rateLimitEvents.schoolId, schoolId),
        eq(schema.rateLimitEvents.scope, "platform_mail"),
        eq(schema.rateLimitEvents.action, stream),
        gte(schema.rateLimitEvents.createdAt, startOfUtcDay(now)),
      ),
    );
  return Number(row?.count ?? 0);
}

/**
 * How many more notification emails of `priority` the school may send today;
 * null when it is uncapped. Zero means mail of that priority is held back.
 */
export async function notificationCapRemaining(
  db: AppDb,
  schoolId: string,
  priority: NotificationEmailPriority,
  now: Date,
): Promise<number | null> {
  const [school] = await db
    .select({ lastPlan: schema.schools.lastPlan })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  if (!school) return 0;
  const tier = platformMailTier(school.lastPlan);
  if (!tier) return null;
  const limit = notificationCapLimit(PLATFORM_MAIL_DAILY_CAPS.notifications[tier], priority);
  return Math.max(0, limit - (await platformMailUsedToday(db, schoolId, "notifications", now)));
}

type EmailBody = {
  schoolName: string;
  /** The email's language, for `<html lang>`. */
  lang?: string;
  paragraphs: string[];
  /** A short quote of what someone wrote, set off under the paragraphs. */
  quote?: string;
  /** A one-time code, shown large under the paragraphs. */
  code?: string;
  /** A short list of things to do next, each with a link, under the
   * paragraphs. */
  steps?: { text: string; link: { label: string; url: string } }[];
  button?: { label: string; url: string };
  /** Small print under the button, e.g. where to change email settings, and
   * a link to unsubscribe from this kind of email. */
  footer?: {
    text: string;
    link?: { label: string; url: string };
    unsubscribe?: { label: string; url: string };
  };
};

export function renderSchoolEmail(body: EmailBody): { html: string; text: string } {
  const paragraphs = body.paragraphs
    .map(
      (paragraph) =>
        `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#111827">${escapeHtml(paragraph)}</p>`,
    )
    .join("");
  const quote = body.quote
    ? `<blockquote style="margin:0 0 16px;padding:8px 12px;border-left:3px solid #d1d5db;font-size:15px;line-height:1.6;color:#374151">${escapeHtml(body.quote)}</blockquote>`
    : "";
  const steps = body.steps?.length
    ? `<ul style="margin:0 0 16px;padding-left:20px">${body.steps
        .map(
          (step) =>
            `<li style="margin:0 0 8px;font-size:16px;line-height:1.6;color:#111827">${escapeHtml(step.text)} <a href="${escapeHtml(step.link.url)}" style="color:#111827">${escapeHtml(step.link.label)}</a></li>`,
        )
        .join("")}</ul>`
    : "";
  const code = body.code
    ? `<div style="margin:8px 0 24px"><span style="display:inline-block;padding:12px 20px;background:#f3f4f6;border-radius:8px;font-size:32px;font-weight:700;letter-spacing:6px;color:#111827">${escapeHtml(body.code)}</span></div>`
    : "";
  const button = body.button
    ? `<p style="margin:24px 0 32px"><a href="${escapeHtml(body.button.url)}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;font-weight:600;padding:10px 18px;border-radius:6px">${escapeHtml(body.button.label)}</a></p>`
    : "";
  const footer = body.footer
    ? `<p style="margin:32px 0 0;font-size:12px;line-height:1.5;color:#6b7280">${escapeHtml(body.footer.text)}${
        body.footer.link
          ? ` <a href="${escapeHtml(body.footer.link.url)}" style="color:#6b7280">${escapeHtml(body.footer.link.label)}</a>`
          : ""
      }${
        body.footer.unsubscribe
          ? ` · <a href="${escapeHtml(body.footer.unsubscribe.url)}" style="color:#6b7280">${escapeHtml(body.footer.unsubscribe.label)}</a>`
          : ""
      }</p>`
    : "";
  const html = `<!doctype html><html lang="${escapeHtml(body.lang ?? "en")}"><body style="margin:0;padding:24px;background:#ffffff;font-family:Arial,sans-serif"><div style="max-width:560px;margin:0 auto">${paragraphs}${quote}${steps}${code}${button}<p style="margin:0;font-size:14px;color:#374151">${escapeHtml(body.schoolName)}</p>${footer}</div></body></html>`;

  const text = [
    ...body.paragraphs,
    ...(body.quote ? [`> ${body.quote}`] : []),
    ...(body.steps ?? []).map(
      (step) => `- ${step.text} ${step.link.label}: ${step.link.url}`,
    ),
    ...(body.code ? [body.code] : []),
    ...(body.button ? [`${body.button.label}: ${body.button.url}`] : []),
    body.schoolName,
    ...(body.footer
      ? [
          body.footer.link
            ? `${body.footer.text} ${body.footer.link.label}: ${body.footer.link.url}`
            : body.footer.text,
          ...(body.footer.unsubscribe
            ? [`${body.footer.unsubscribe.label}: ${body.footer.unsubscribe.url}`]
            : []),
        ]
      : []),
  ].join("\n\n");
  return { html, text };
}

/** Who delivers a school's email: its own mailing team, or the platform's
 * default sender when the school has no working mailing team. */
export type SchoolEmailSender = "school" | "platform";

export async function schoolEmailSender(
  db: AppDb,
  schoolId: string,
): Promise<{ sender: SchoolEmailSender; integrationStatus: string | null }> {
  const [integration] = await db
    .select({ status: schema.schoolIntegrations.status })
    .from(schema.schoolIntegrations)
    .where(
      and(
        eq(schema.schoolIntegrations.schoolId, schoolId),
        eq(schema.schoolIntegrations.provider, "sendlit"),
      ),
    )
    .limit(1);
  // A team still being provisioned will be ready shortly; its jobs wait.
  // One that needs attention may never be, so its email goes out through the
  // platform instead of piling up.
  const usable =
    integration &&
    (integration.status === "ready" ||
      integration.status === "pending" ||
      integration.status === "provisioning");
  return {
    sender: usable ? "school" : "platform",
    integrationStatus: integration?.status ?? null,
  };
}

/**
 * Queues one email to a learner or the school's owner. It always goes through
 * the platform's own SendLit teams, never the school's: no school quota can
 * block sign-in codes or receipts, and the school's team carries marketing
 * only (docs/wip/plan-limits.md, section 6).
 *
 * Learner mail goes out under the school's name, at the platform's address.
 * The subject names the school too, so the mail is recognisable wherever the
 * From name isn't shown. Transactional mail over the
 * school's daily cap waits for the next UTC day, unless it would only arrive
 * after its `expiresAt` (see `emailExpiry`), when it is dropped;
 * notifications over theirs are skipped and stay in-app. Every email held
 * back is counted and shown to the school's owners (platform-mail-held.ts).
 * Sign-in codes and staff mail are never capped. While the school is offline
 * (`schoolSendsMail`), they are all that is queued.
 *
 * Notification mail shares its cap by `priority` (notification-email-policy.ts):
 * broadcast mail stops once the day's notification mail reaches its share,
 * leaving the rest for mail about the recipient and for digests.
 */
export async function queueSchoolEmail(
  db: AppDb,
  schoolId: string,
  payload: SendSchoolEmailPayload,
  clock: Clock,
  stream: MailStream = "transactional",
  priority: NotificationEmailPriority = "direct",
): Promise<"queued" | "deferred" | "skipped"> {
  const now = clock.now();
  const [school] = await db
    .select({
      name: schema.schools.name,
      locale: schema.schools.locale,
      subdomain: schema.schools.subdomain,
      status: schema.schools.status,
      lastPlan: schema.schools.lastPlan,
      hideCourseLitBranding: schema.schools.hideCourseLitBranding,
    })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  if (!school || !schoolSendsMail(school.status, stream, payload.aboutCharge)) return "skipped";

  const expiresAt = emailExpiry(payload);
  // Already too late to be useful: not a cap's doing, so nothing to report.
  if (expiresAt && expiresAt <= now) return "skipped";

  let nextAttemptAt = now;
  if (stream === "transactional" || stream === "notifications") {
    const tier = platformMailTier(school.lastPlan);
    if (tier) {
      const cap = PLATFORM_MAIL_DAILY_CAPS[stream][tier];
      const dayStart = startOfUtcDay(now);
      const used = await platformMailUsedToday(db, schoolId, stream, now);
      if (stream === "notifications" && used >= notificationCapLimit(cap, priority)) {
        await recordHeldPlatformMail(
          db,
          { schoolId, stream, outcome: used >= cap ? "skipped" : "throttled" },
          clock,
        );
        return "skipped";
      }
      if (used >= cap) {
        nextAttemptAt = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
        if (expiresAt && expiresAt <= nextAttemptAt) {
          await recordHeldPlatformMail(db, { schoolId, stream, outcome: "expired" }, clock);
          return "skipped";
        }
        await recordHeldPlatformMail(db, { schoolId, stream, outcome: "deferred" }, clock);
      }
      if (used + 1 === Math.ceil(cap * 0.8)) {
        console.warn(
          JSON.stringify({ msg: "platform mail cap at 80%", schoolId, stream, cap }),
        );
      }
      await db.insert(schema.rateLimitEvents).values({
        id: uuidv7(clock),
        schoolId,
        userId: "system",
        scope: "platform_mail",
        action: stream,
        subjectId: schoolId,
        fingerprint: null,
        createdAt: now,
      });
    }
  }

  const schoolName = school.name.replace(/[\r\n]+/g, " ").trim();
  // Subjects carry product and community titles: never let one break the header.
  const payloadSubject = payload.subject.replace(/[\r\n]+/g, " ").trim();
  const subject = payloadSubject.includes(schoolName)
    ? payloadSubject
    : `${payloadSubject} | ${schoolName}`;
  // Staff mail (team invites, owner notices) is CourseLit's own and is
  // branded on every plan; learner mail carries the badge (section 4).
  const body =
    stream !== "staff" && emailShowsCourseLitBadge(school)
      ? withCourseLitBadge(
          { html: payload.html, text: payload.text },
          school.subdomain,
          school.locale,
        )
      : { html: payload.html, text: payload.text };
  await db.insert(schema.integrationOutboxJobs).values({
    id: uuidv7(clock),
    schoolId,
    provider: "system",
    type: "send_system_email",
    payload: {
      ...payload,
      ...body,
      subject,
      stream,
      ...(expiresAt ? { expiresAt: expiresAt.toISOString() } : {}),
      // Staff mail is CourseLit's own, so it keeps CourseLit's name.
      ...(stream !== "staff" && senderName(school.name)
        ? { fromName: senderName(school.name)! }
        : {}),
    },
    status: "pending",
    attempts: 0,
    revision: 1,
    nextAttemptAt,
    createdAt: now,
    updatedAt: now,
  });
  return nextAttemptAt > now ? "deferred" : "queued";
}

/** The admin app's origin, where staff notification links point. */
export function adminSiteUrl(): string {
  return (process.env.WEB_ORIGIN ?? "http://localhost:3000").replace(/\/+$/, "");
}

function absoluteUrl(origin: string, href: string): string {
  if (/^https?:\/\//i.test(href)) return href;
  return `${origin}${href.startsWith("/") ? "" : "/"}${href}`;
}

/** The school's name and a translator in its learner language. */
async function loadSchool(
  db: AppDb,
  schoolId: string,
): Promise<{ name: string; i18n: LearnerTranslator } | null> {
  const [school] = await db
    .select({ name: schema.schools.name, locale: schema.schools.locale })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  return school ? { name: school.name, i18n: createLearnerTranslator(school.locale) } : null;
}

/**
 * The account an email is for, or null when it isn't active: a deactivated
 * account can't sign in, and one being deleted is on its way out. Receipts and
 * other mail about money don't go through here.
 */
async function loadRecipient(db: AppDb, schoolId: string, schoolAccountId: string) {
  const [account] = await db
    .select({
      email: schema.schoolAccounts.email,
      status: schema.schoolAccounts.status,
    })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.id, schoolAccountId),
        eq(schema.schoolAccounts.schoolId, schoolId),
      ),
    )
    .limit(1);
  if (account?.status !== "active") return null;
  return account;
}

/** A notification email's own content, for notifications that say more by
 * email than fits in the app. */
export type NotificationEmailContent = {
  /** The email's subject instead of the notification's title. */
  subject?: string;
  paragraphs: string[];
  /** A short quote of what was written, e.g. a post's opening words. */
  quote?: string;
  steps: { text: string; link: { label: string; href: string } }[];
  /** The button's label instead of "View notification". */
  buttonLabel?: string;
};

/** Emails a notification to its recipient. Callers check the recipient's
 * email preference first. */
export async function queueNotificationEmail(
  db: AppDb,
  input: {
    schoolId: string;
    schoolAccountId: string;
    audience: "learner" | "admin";
    notificationId: string;
    /** The notification's type, which a learner's unsubscribe link turns off. */
    type: string;
    title: string;
    body: string;
    href: string | null;
    /** Replaces the body in the email with richer content: paragraphs and a
     * list of next steps whose links are admin or site paths. */
    email?: NotificationEmailContent;
    /** How this email competes for the school's daily notification cap. */
    priority?: NotificationEmailPriority;
  },
  clock: Clock,
): Promise<void> {
  const recipient = await loadRecipient(db, input.schoolId, input.schoolAccountId);
  const school = await loadSchool(db, input.schoolId);
  if (!recipient || !school) return;
  const origin =
    input.audience === "admin"
      ? adminSiteUrl()
      : await schoolSiteUrl(db, input.schoolId);
  if (!origin) return;
  // Staff use the English admin app; learners get the school's language.
  const { locale, t } = input.audience === "admin" ? createLearnerTranslator("en") : school.i18n;

  const settingsUrl =
    input.audience === "admin"
      ? `${origin}/settings/notifications`
      : `${origin}/dashboard/account/notifications`;
  // Staff are signed-in team members and manage their email in the admin app.
  const unsubscribe =
    input.audience === "learner" && isUnsubscribeScope(input.type)
      ? learnerUnsubscribe(origin, {
          schoolId: input.schoolId,
          schoolAccountId: input.schoolAccountId,
          scope: input.type,
        })
      : null;
  const rendered = renderSchoolEmail({
    schoolName: school.name,
    lang: locale,
    paragraphs: input.email?.paragraphs ?? [input.body],
    quote: input.email?.quote,
    steps: input.email?.steps?.map((step) => ({
      text: step.text,
      link: { label: step.link.label, url: absoluteUrl(origin, step.link.href) },
    })),
    button: input.href
      ? {
          label: input.email?.buttonLabel ?? t("emails.notification.button"),
          url: absoluteUrl(origin, input.href),
        }
      : undefined,
    footer: {
      text: t("emails.notification.footer"),
      link: { label: t("emails.notification.manage"), url: settingsUrl },
      ...(unsubscribe
        ? { unsubscribe: { label: t("emails.notification.unsubscribe"), url: unsubscribe.url } }
        : {}),
    },
  });
  await queueSchoolEmail(
    db,
    input.schoolId,
    {
      to: recipient.email,
      subject: input.email?.subject ?? input.title,
      ...rendered,
      idempotencyKey: `notification:${input.notificationId}`,
      ...(unsubscribe ? { headers: unsubscribe.headers } : {}),
    },
    clock,
    input.audience === "admin" ? "staff" : "notifications",
    input.priority ?? "direct",
  );
}

const UNSUBSCRIBABLE_TYPES: ReadonlySet<string> = new Set(LEARNER_NOTIFICATION_TYPES);

/** Whether a learner notification type has its own unsubscribe link. */
export function isUnsubscribeScope(type: string): type is UnsubscribeScope {
  return UNSUBSCRIBABLE_TYPES.has(type);
}

/** One digest or notification line: the activity, then a short quote of
 * what was written, when there is one. */
export function notificationLine(text: string, detail: string | null | undefined): string {
  return detail ? `${text} — ${detail}` : text;
}

/** How many notifications a digest email lists; the rest are counted. */
export const DIGEST_EMAIL_MAX_ITEMS = 20;

/**
 * Emails a learner's daily digest: one line per community notification,
 * oldest first, each with a link. Callers pick the items; the idempotency key
 * is the digest's id, so a retried digest is sent once.
 */
export async function queueNotificationDigestEmail(
  db: AppDb,
  input: {
    schoolId: string;
    schoolAccountId: string;
    digestId: string;
    items: { title: string; body: string; href: string | null; detail?: string | null }[];
  },
  clock: Clock,
): Promise<"queued" | "deferred" | "skipped" | "undeliverable"> {
  // `undeliverable`: no email can ever go (no items, recipient or site);
  // `skipped`: the school's daily notification cap held it back.
  if (input.items.length === 0) return "undeliverable";
  const recipient = await loadRecipient(db, input.schoolId, input.schoolAccountId);
  const school = await loadSchool(db, input.schoolId);
  if (!recipient || !school) return "undeliverable";
  const origin = await schoolSiteUrl(db, input.schoolId);
  if (!origin) return "undeliverable";
  const { locale, t } = school.i18n;
  const listed = input.items.slice(0, DIGEST_EMAIL_MAX_ITEMS);
  const hidden = input.items.length - listed.length;
  const notificationsUrl = `${origin}/dashboard/notifications`;
  // The digest sums up all community email, so its link turns all of it off.
  const unsubscribe = learnerUnsubscribe(origin, {
    schoolId: input.schoolId,
    schoolAccountId: input.schoolAccountId,
    scope: "all",
  });
  const rendered = renderSchoolEmail({
    schoolName: school.name,
    lang: locale,
    paragraphs: [
      t("emails.notificationDigest.intro", { count: input.items.length }),
    ],
    steps: [
      ...listed.map((item) => ({
        text: notificationLine(`${item.title}: ${item.body}`, item.detail),
        link: {
          label: t("emails.notificationDigest.open"),
          url: item.href ? absoluteUrl(origin, item.href) : notificationsUrl,
        },
      })),
      ...(hidden > 0
        ? [
            {
              text: t("emails.notificationDigest.more", { count: hidden }),
              link: {
                label: t("emails.notificationDigest.button"),
                url: notificationsUrl,
              },
            },
          ]
        : []),
    ],
    button: { label: t("emails.notificationDigest.button"), url: notificationsUrl },
    footer: {
      text: t("emails.notification.footer"),
      link: {
        label: t("emails.notification.manage"),
        url: `${origin}/dashboard/account/notifications`,
      },
      ...(unsubscribe
        ? {
            unsubscribe: {
              label: t("emails.notificationDigest.unsubscribe"),
              url: unsubscribe.url,
            },
          }
        : {}),
    },
  });
  return queueSchoolEmail(
    db,
    input.schoolId,
    {
      to: recipient.email,
      subject: t("emails.notificationDigest.subject"),
      ...rendered,
      idempotencyKey: `notification-digest:${input.digestId}`,
      ...(unsubscribe ? { headers: unsubscribe.headers } : {}),
    },
    clock,
    "notifications",
    "digest",
  );
}

async function loadProduct(db: AppDb, schoolId: string, productPublicId: string) {
  const [product] = await db
    .select({
      publicId: schema.products.publicId,
      title: schema.products.title,
      kind: schema.products.kind,
    })
    .from(schema.products)
    .where(
      and(
        eq(schema.products.schoolId, schoolId),
        eq(schema.products.publicId, productPublicId),
      ),
    )
    .limit(1);
  return product ?? null;
}

/** Tells a learner a creator gave them access to a product. */
export async function queueAccessGrantedEmail(
  db: AppDb,
  input: { schoolId: string; schoolAccountId: string; productPublicId: string },
  clock: Clock,
): Promise<void> {
  const recipient = await loadRecipient(db, input.schoolId, input.schoolAccountId);
  const product = await loadProduct(db, input.schoolId, input.productPublicId);
  const school = await loadSchool(db, input.schoolId);
  const origin = await schoolSiteUrl(db, input.schoolId);
  if (!recipient || !product || !school || !origin) return;
  const { locale, t } = school.i18n;

  const rendered = renderSchoolEmail({
    schoolName: school.name,
    lang: locale,
    paragraphs: [t("emails.accessGranted.body", { product: product.title })],
    button: {
      label: t("emails.accessGranted.button"),
      url: `${origin}/dashboard/courses/${encodeURIComponent(product.publicId)}`,
    },
  });
  await queueSchoolEmail(
    db,
    input.schoolId,
    {
      to: recipient.email,
      subject: t("emails.accessGranted.subject", { product: product.title }),
      ...rendered,
      idempotencyKey: `access:${input.schoolAccountId}:${product.publicId}:${clock.now().getTime()}`,
    },
    clock,
  );
}

/** Delivers a free lead-magnet product to the person who signed up for it. */
export async function queueLeadMagnetEmail(
  db: AppDb,
  input: { schoolId: string; schoolAccountId: string; productPublicId: string },
  clock: Clock,
): Promise<void> {
  const recipient = await loadRecipient(db, input.schoolId, input.schoolAccountId);
  const product = await loadProduct(db, input.schoolId, input.productPublicId);
  const school = await loadSchool(db, input.schoolId);
  const origin = await schoolSiteUrl(db, input.schoolId);
  if (!recipient || !product || !school || !origin) return;
  const { locale, t } = school.i18n;

  const rendered = renderSchoolEmail({
    schoolName: school.name,
    lang: locale,
    paragraphs: [
      t("emails.leadMagnet.body", { product: product.title }),
      t("emails.leadMagnet.signInHint"),
    ],
    button: {
      label:
        product.kind === "download"
          ? t("emails.leadMagnet.download")
          : t("emails.leadMagnet.start"),
      url: `${origin}/dashboard/courses/${encodeURIComponent(product.publicId)}`,
    },
  });
  await queueSchoolEmail(
    db,
    input.schoolId,
    {
      to: recipient.email,
      subject: t("emails.leadMagnet.subject", { product: product.title }),
      ...rendered,
      idempotencyKey: `lead:${input.schoolAccountId}:${product.publicId}:${clock.now().getTime()}`,
    },
    clock,
  );
}

/**
 * Tells a learner a creator invited them into the school's community. The
 * community's welcome message, if any, comes with it: `welcomeParagraphs`
 * claims it (see `claimInvitedMemberWelcome`) once the email is sure to go.
 */
export async function queueCommunityInviteEmail(
  db: AppDb,
  input: {
    schoolId: string;
    schoolAccountId: string;
    communityName: string;
    membershipPublicId: string;
    welcomeParagraphs?: () => Promise<string[]>;
  },
  clock: Clock,
): Promise<void> {
  const recipient = await loadRecipient(db, input.schoolId, input.schoolAccountId);
  const school = await loadSchool(db, input.schoolId);
  const origin = await schoolSiteUrl(db, input.schoolId);
  if (!recipient || !school || !origin) return;
  const { locale, t } = school.i18n;
  const welcome = (await input.welcomeParagraphs?.()) ?? [];

  const rendered = renderSchoolEmail({
    schoolName: school.name,
    lang: locale,
    paragraphs: [
      t("emails.communityInvite.body", { community: input.communityName }),
      ...welcome,
      t("emails.communityInvite.signInHint"),
    ],
    button: { label: t("emails.communityInvite.button"), url: `${origin}/dashboard` },
  });
  await queueSchoolEmail(
    db,
    input.schoolId,
    {
      to: recipient.email,
      subject: t("emails.communityInvite.subject", { community: input.communityName }),
      ...rendered,
      idempotencyKey: `community-invite:${input.membershipPublicId}:${clock.now().getTime()}`,
    },
    clock,
  );
}
