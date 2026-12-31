import type { Clock } from "@codelitdev/platform";
import { dueEventReminder, EVENT_REMINDERS } from "@courselit/api-contract";
import { and, asc, eq, gt, inArray, isNull, lte, ne, or } from "drizzle-orm";
import type { Logger } from "pino";
import * as schema from "./db/schema/index.js";
import { canAttendEvent, loadEventAccessFacts } from "./event-access.js";
import { renderEventReminderEmail } from "./events.js";
import { schoolSiteUrl } from "./membership-events.js";
import { queueSchoolEmails } from "./school-email-batch.js";
import type { AppDb } from "./types.js";

/** Reminders claimed and queued per transaction. */
const REMINDER_BATCH_SIZE = 500;

const LONGEST_REMINDER_MS = Math.max(...EVENT_REMINDERS.map((r) => r.beforeMs));

/**
 * Emails reminders to attendees of published events starting within a day:
 * one a day before and one an hour before (see `dueEventReminder`). Only
 * people who still may attend get one. Each reminder is claimed with a
 * conditional update in the same transaction that queues the email, so two
 * workers never send one twice, and a failed queue releases the claim.
 * Moving an event's start time clears the claims (events.ts).
 */
export async function processEventReminders(
  db: AppDb,
  clock: Clock,
  options: { logger?: Pick<Logger, "warn" | "info">; limit?: number } = {},
): Promise<number> {
  const now = clock.now();
  const limit = options.limit ?? 500;
  const events = await db
    .select()
    .from(schema.events)
    .where(
      and(
        eq(schema.events.status, "published"),
        gt(schema.events.startsAt, now),
        lte(schema.events.startsAt, new Date(now.getTime() + LONGEST_REMINDER_MS)),
      ),
    )
    .orderBy(asc(schema.events.startsAt));
  let sent = 0;
  const schools = new Map<
    string,
    { name: string; locale: string; origin: string } | null
  >();
  for (const event of events) {
    if (sent >= limit) break;
    const attendees = await db
      .select({ rsvp: schema.eventRsvps, account: schema.schoolAccounts })
      .from(schema.eventRsvps)
      .innerJoin(
        schema.schoolAccounts,
        eq(schema.schoolAccounts.id, schema.eventRsvps.schoolAccountId),
      )
      .where(
        and(
          eq(schema.eventRsvps.eventId, event.id),
          eq(schema.eventRsvps.response, "going"),
          ne(schema.schoolAccounts.status, "deletion_pending"),
          or(
            isNull(schema.eventRsvps.reminder24hSentAt),
            isNull(schema.eventRsvps.reminder1hSentAt),
          ),
        ),
      );
    const due = attendees.flatMap(({ rsvp, account }) => {
      const kind = dueEventReminder({
        now,
        startsAt: event.startsAt,
        goingSince: rsvp.goingSince,
        sent: { "24h": rsvp.reminder24hSentAt, "1h": rsvp.reminder1hSentAt },
      });
      return kind ? [{ rsvp, account, kind }] : [];
    });
    if (due.length === 0) continue;

    if (!schools.has(event.schoolId)) {
      const [school] = await db
        .select({ name: schema.schools.name, locale: schema.schools.locale })
        .from(schema.schools)
        .where(eq(schema.schools.id, event.schoolId))
        .limit(1);
      const origin = await schoolSiteUrl(db, event.schoolId);
      schools.set(event.schoolId, school && origin ? { ...school, origin } : null);
    }
    const school = schools.get(event.schoolId);
    if (!school) continue;

    // Access can change after an RSVP: a membership ends, the audience moves, or
    // the product or community goes offline.
    const [product, plans] = await Promise.all([
      event.productId
        ? db
            .select({ publicId: schema.products.publicId })
            .from(schema.products)
            .where(eq(schema.products.id, event.productId))
            .limit(1)
        : Promise.resolve([]),
      db
        .select({ publicId: schema.storefrontPlans.publicId })
        .from(schema.eventPlans)
        .innerJoin(
          schema.storefrontPlans,
          eq(schema.storefrontPlans.id, schema.eventPlans.paymentPlanId),
        )
        .where(eq(schema.eventPlans.eventId, event.id)),
    ]);
    const rule = {
      audience: event.audience,
      productPublicId: product[0]?.publicId ?? null,
      planPublicIds: plans.map((plan) => plan.publicId),
    };
    const facts = await loadEventAccessFacts(
      db,
      event.schoolId,
      due.map(({ rsvp }) => rsvp.schoolAccountId),
    );
    const email = renderEventReminderEmail(school, event);

    // Those who still may attend, up to this pass's limit, claimed and queued
    // in batches: one conditional update claims a batch, and its emails are
    // queued in the same transaction.
    const allowed = due
      .filter(({ rsvp }) => {
        const access = facts.get(rsvp.schoolAccountId);
        return Boolean(access && canAttendEvent(rule, access));
      })
      .slice(0, Math.max(0, limit - sent));
    for (const kind of ["24h", "1h"] as const) {
      const ofKind = allowed.filter((item) => item.kind === kind);
      const column =
        kind === "24h"
          ? schema.eventRsvps.reminder24hSentAt
          : schema.eventRsvps.reminder1hSentAt;
      for (let i = 0; i < ofKind.length; i += REMINDER_BATCH_SIZE) {
        const batch = ofKind.slice(i, i + REMINDER_BATCH_SIZE);
        try {
          sent += await db.transaction(async (tx) => {
            const claimed = new Set(
              (
                await tx
                  .update(schema.eventRsvps)
                  .set(
                    kind === "24h" ? { reminder24hSentAt: now } : { reminder1hSentAt: now },
                  )
                  .where(
                    and(
                      inArray(
                        schema.eventRsvps.id,
                        batch.map(({ rsvp }) => rsvp.id),
                      ),
                      eq(schema.eventRsvps.response, "going"),
                      isNull(column),
                    ),
                  )
                  .returning({ id: schema.eventRsvps.id })
              ).map((row) => row.id),
            );
            const accounts = batch
              .filter(({ rsvp }) => claimed.has(rsvp.id))
              .map(({ account }) => account);
            await queueSchoolEmails(
              tx as unknown as AppDb,
              event.schoolId,
              accounts.map((account) => ({
                to: account.email,
                subject: email.subject,
                html: email.html,
                text: email.text,
                idempotencyKey: `event-reminder:${event.publicId}:${kind}:${account.publicId}:${event.startsAt.getTime()}`,
              })),
              clock,
            );
            return accounts.length;
          });
        } catch (error) {
          options.logger?.warn(
            {
              schoolId: event.schoolId,
              eventId: event.publicId,
              error: error instanceof Error ? error.message : String(error),
            },
            "event reminder failed",
          );
        }
      }
    }
  }
  return sent;
}
