import { type Clock, uuidv7 } from "@codelitdev/platform";
import { createLearnerTranslator } from "@courselit/learner-i18n";
import { and, count, eq, gte, inArray, ne } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { schoolSiteUrl } from "./membership-events.js";
import {
  type NotificationEmailPriority,
  notificationCapLimit,
} from "./notification-email-policy.js";
import { learnerUnsubscribe } from "./notification-unsubscribe.js";
import {
  emailExpiry,
  emailShowsCourseLitBadge,
  isUnsubscribeScope,
  type NotificationEmailContent,
  PLATFORM_MAIL_DAILY_CAPS,
  platformMailTier,
  renderSchoolEmail,
  type SendSchoolEmailPayload,
  withCourseLitBadge,
} from "./school-emails.js";
import {
  HELD_MAIL_SCOPE,
  type HeldMailOutcome,
  recordHeldPlatformMail,
} from "./platform-mail-held.js";
import { schoolSendsMail } from "./school-state.js";
import { senderName } from "./sendlit-sender.js";
import type { MailStream } from "./system-mail.js";
import type { AppDb } from "./types.js";

/**
 * Set-based twins of `queueSchoolEmail` and `queueNotificationEmail`
 * (school-emails.ts), for fan-outs that email hundreds of people at once:
 * the school, its daily cap and its recipients are read once, and the rate
 * events and outbox rows go in as batches of `EMAIL_BATCH_SIZE`. Each email
 * comes out exactly as the one-at-a-time function would queue it
 * (notification-fanout.test.ts compares them), so keep them in step.
 */

/** Rows written per insert. */
export const EMAIL_BATCH_SIZE = 500;

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function absoluteUrl(origin: string, href: string): string {
  if (/^https?:\/\//i.test(href)) return href;
  return `${origin}${href.startsWith("/") ? "" : "/"}${href}`;
}

export async function insertInBatches<T>(
  rows: readonly T[],
  insert: (batch: T[]) => Promise<unknown>,
  size = EMAIL_BATCH_SIZE,
): Promise<void> {
  for (let i = 0; i < rows.length; i += size) {
    await insert(rows.slice(i, i + size));
  }
}

/**
 * `queueSchoolEmail` for many emails from one school. Returns each email's
 * outcome, in order. The daily cap applies as if they were queued one by
 * one in this order: past it, notification mail is skipped, transactional
 * mail waits for the next UTC day (or is dropped when it would only arrive
 * after its `expiresAt`), and every held email is counted for the owners'
 * notice (platform-mail-held.ts), whose notice is refreshed once per outcome.
 * `priorities` gives each notification email's priority, in order, as
 * `queueSchoolEmail` takes it (`direct` when not given).
 */
export async function queueSchoolEmails(
  db: AppDb,
  schoolId: string,
  payloads: readonly SendSchoolEmailPayload[],
  clock: Clock,
  stream: MailStream = "transactional",
  priorities: readonly NotificationEmailPriority[] = [],
): Promise<Array<"queued" | "deferred" | "skipped">> {
  if (payloads.length === 0) return [];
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
  if (!school || !schoolSendsMail(school.status, stream)) {
    return payloads.map(() => "skipped");
  }

  let used = 0;
  let cap = 0;
  const capped =
    (stream === "transactional" || stream === "notifications") &&
    platformMailTier(school.lastPlan);
  if (capped) {
    cap = PLATFORM_MAIL_DAILY_CAPS[stream][capped];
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
    used = Number(row?.count ?? 0);
  }

  const schoolName = school.name.replace(/[\r\n]+/g, " ").trim();
  const fromName = stream !== "staff" ? senderName(school.name) : null;
  const badge = stream !== "staff" && emailShowsCourseLitBadge(school);
  const outcomes: Array<"queued" | "deferred" | "skipped"> = [];
  const heldCounts: Record<HeldMailOutcome, number> = {
    skipped: 0,
    throttled: 0,
    deferred: 0,
    expired: 0,
  };
  const nextDay = new Date(startOfUtcDay(now).getTime() + 24 * 60 * 60 * 1000);
  const jobs: Array<typeof schema.integrationOutboxJobs.$inferInsert> = [];
  for (const [index, payload] of payloads.entries()) {
    const expiresAt = emailExpiry(payload);
    // Already too late to be useful: not a cap's doing, so nothing to report.
    if (expiresAt && expiresAt <= now) {
      outcomes.push("skipped");
      continue;
    }
    let nextAttemptAt = now;
    if (
      capped &&
      stream === "notifications" &&
      used >= notificationCapLimit(cap, priorities[index] ?? "direct")
    ) {
      heldCounts[used >= cap ? "skipped" : "throttled"] += 1;
      outcomes.push("skipped");
      continue;
    }
    if (capped && used >= cap) {
      nextAttemptAt = nextDay;
      if (expiresAt && expiresAt <= nextAttemptAt) {
        heldCounts.expired += 1;
        outcomes.push("skipped");
        continue;
      }
      heldCounts.deferred += 1;
    }
    if (capped) {
      if (used + 1 === Math.ceil(cap * 0.8)) {
        console.warn(
          JSON.stringify({ msg: "platform mail cap at 80%", schoolId, stream, cap }),
        );
      }
      used += 1;
    }
    const payloadSubject = payload.subject.replace(/[\r\n]+/g, " ").trim();
    const subject = payloadSubject.includes(schoolName)
      ? payloadSubject
      : `${payloadSubject} | ${schoolName}`;
    const body = badge
      ? withCourseLitBadge(
          { html: payload.html, text: payload.text },
          school.subdomain,
          school.locale,
        )
      : { html: payload.html, text: payload.text };
    jobs.push({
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
        ...(fromName ? { fromName } : {}),
      },
      status: "pending",
      attempts: 0,
      revision: 1,
      nextAttemptAt,
      createdAt: now,
      updatedAt: now,
    });
    outcomes.push(nextAttemptAt > now ? "deferred" : "queued");
  }

  if (capped) {
    await insertInBatches(
      jobs.map(() => ({
        id: uuidv7(clock),
        schoolId,
        userId: "system",
        scope: "platform_mail",
        action: stream,
        subjectId: schoolId,
        fingerprint: null,
        createdAt: now,
      })),
      (batch) => db.insert(schema.rateLimitEvents).values(batch),
    );
  }
  await insertInBatches(jobs, (batch) => db.insert(schema.integrationOutboxJobs).values(batch));
  // Count every held email, then refresh the owners' notice once per outcome
  // (`recordHeldPlatformMail` counts the last one itself).
  for (const outcome of ["skipped", "throttled", "deferred", "expired"] as const) {
    const held = heldCounts[outcome];
    if (held === 0) continue;
    await insertInBatches(
      Array.from({ length: held - 1 }, () => ({
        id: uuidv7(clock),
        schoolId,
        userId: "system",
        scope: HELD_MAIL_SCOPE,
        action: `${stream}:${outcome}`,
        subjectId: schoolId,
        fingerprint: null,
        createdAt: now,
      })),
      (batch) => db.insert(schema.rateLimitEvents).values(batch),
    );
    await recordHeldPlatformMail(db, { schoolId, stream, outcome }, clock);
  }
  return outcomes;
}

export type LearnerNotificationEmail = {
  schoolAccountId: string;
  notificationId: string;
  /** The notification's type, which the email's unsubscribe link turns off. */
  type: string;
  title: string;
  body: string;
  href: string | null;
  /** Richer content for the email than the in-app title and body. */
  email?: NotificationEmailContent;
  priority: NotificationEmailPriority;
};

/**
 * `queueNotificationEmail` for many learners of one school: emails each
 * notification to its recipient, skipping accounts that are gone or being
 * deleted. Callers check each recipient's email preference first.
 */
export async function queueLearnerNotificationEmails(
  db: AppDb,
  schoolId: string,
  items: readonly LearnerNotificationEmail[],
  clock: Clock,
): Promise<void> {
  if (items.length === 0) return;
  const accountIds = [...new Set(items.map((item) => item.schoolAccountId))];
  const recipients = new Map<string, string>();
  for (let i = 0; i < accountIds.length; i += EMAIL_BATCH_SIZE) {
    const rows = await db
      .select({ id: schema.schoolAccounts.id, email: schema.schoolAccounts.email })
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, schoolId),
          inArray(schema.schoolAccounts.id, accountIds.slice(i, i + EMAIL_BATCH_SIZE)),
          ne(schema.schoolAccounts.status, "deletion_pending"),
        ),
      );
    for (const row of rows) recipients.set(row.id, row.email);
  }
  if (recipients.size === 0) return;
  const [school] = await db
    .select({ name: schema.schools.name, locale: schema.schools.locale })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  if (!school) return;
  const origin = await schoolSiteUrl(db, schoolId);
  if (!origin) return;
  const { locale, t } = createLearnerTranslator(school.locale);
  const settingsUrl = `${origin}/dashboard/account/notifications`;
  const payloads: SendSchoolEmailPayload[] = [];
  const priorities: NotificationEmailPriority[] = [];
  for (const item of items) {
    const to = recipients.get(item.schoolAccountId);
    if (!to) continue;
    // Rendered per recipient: each carries its own unsubscribe link.
    const unsubscribe = isUnsubscribeScope(item.type)
      ? learnerUnsubscribe(origin, {
          schoolId,
          schoolAccountId: item.schoolAccountId,
          scope: item.type,
        })
      : null;
    const email = renderSchoolEmail({
      schoolName: school.name,
      lang: locale,
      paragraphs: item.email?.paragraphs ?? [item.body],
      quote: item.email?.quote,
      steps: item.email?.steps?.map((step) => ({
        text: step.text,
        link: { label: step.link.label, url: absoluteUrl(origin, step.link.href) },
      })),
      button: item.href
        ? {
            label: item.email?.buttonLabel ?? t("emails.notification.button"),
            url: absoluteUrl(origin, item.href),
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
    payloads.push({
      to,
      subject: item.email?.subject ?? item.title,
      ...email,
      idempotencyKey: `notification:${item.notificationId}`,
      ...(unsubscribe ? { headers: unsubscribe.headers } : {}),
    });
    priorities.push(item.priority);
  }
  await queueSchoolEmails(db, schoolId, payloads, clock, "notifications", priorities);
}
