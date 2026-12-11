import type { Clock } from "@codelitdev/platform";
import { and, asc, eq } from "drizzle-orm";
import { fanOutCommentNotifications } from "./communities.js";
import * as schema from "./db/schema/index.js";
import { sendEventCancelledEmails } from "./events.js";
import {
  NOTIFICATION_FANOUT_JOB,
  type NotificationFanoutPayload,
} from "./notification-fanout.js";
import { createLearnerNotifications } from "./notifications.js";
import { fanOutSpacePost } from "./spaces.js";
import type { AppDb } from "./types.js";

/**
 * Runs one `notification_fanout` job (see notification-fanout.ts). All of its
 * writes, and the mark that it has run, go in one transaction that first
 * locks the job's row: a retry after a crash, or a second worker, finds the
 * mark and does nothing, so no one is notified twice. Open streams and
 * devices hear about the new notifications once it commits.
 */
export async function runNotificationFanoutJob(
  db: AppDb,
  schoolId: string,
  payload: Record<string, unknown>,
  clock: Clock,
): Promise<"fanned_out" | "already_done"> {
  const job = payload as NotificationFanoutPayload;
  const deliveries: Array<() => void> = [];
  const deliverLater = (deliver: () => void) => {
    deliveries.push(deliver);
  };
  const outcome = await db.transaction(async (transaction) => {
    const tx = transaction as unknown as AppDb;
    if (job.jobId) {
      const [row] = await tx
        .select({ payload: schema.integrationOutboxJobs.payload })
        .from(schema.integrationOutboxJobs)
        .where(eq(schema.integrationOutboxJobs.id, job.jobId))
        .for("update");
      if ((row?.payload as Partial<NotificationFanoutPayload> | undefined)?.fannedOutAt) {
        return "already_done" as const;
      }
    }
    switch (job.kind) {
      case "space_post":
        await fanOutSpacePost(tx, schoolId, job.postId, job.author, clock, deliverLater);
        break;
      case "post_comment":
        await fanOutCommentNotifications(tx, schoolId, job.commentId, clock, deliverLater);
        break;
      case "event_cancelled":
        await sendEventCancelledEmails(tx, schoolId, job.eventId, clock);
        break;
      case "learner_notifications": {
        const created = await createLearnerNotifications(tx, schoolId, job.items, clock);
        deliverLater(created.deliver);
        break;
      }
      default:
        throw new Error(
          `Unknown notification fan-out: ${(job as { kind?: string }).kind ?? "none"}`,
        );
    }
    if (job.jobId) {
      await tx
        .update(schema.integrationOutboxJobs)
        .set({
          payload: { ...job, fannedOutAt: clock.now().toISOString() },
          updatedAt: clock.now(),
        })
        .where(eq(schema.integrationOutboxJobs.id, job.jobId));
    }
    return "fanned_out" as const;
  });
  if (outcome === "fanned_out") for (const deliver of deliveries) deliver();
  return outcome;
}

/**
 * Runs every pending fan-out job now and marks it done, oldest first. The worker
 * runs them through its platform job queue instead; this is for tests and
 * scripts that need the notifications a request queued.
 */
export async function runQueuedNotificationFanouts(db: AppDb, clock: Clock): Promise<number> {
  let ran = 0;
  for (;;) {
    const jobs = await db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(
        and(
          eq(schema.integrationOutboxJobs.provider, "platform"),
          eq(schema.integrationOutboxJobs.type, NOTIFICATION_FANOUT_JOB),
          eq(schema.integrationOutboxJobs.status, "pending"),
        ),
      )
      .orderBy(asc(schema.integrationOutboxJobs.createdAt), asc(schema.integrationOutboxJobs.id));
    if (jobs.length === 0) return ran;
    for (const job of jobs) {
      await runNotificationFanoutJob(db, job.schoolId, job.payload, clock);
      await db
        .update(schema.integrationOutboxJobs)
        .set({ status: "done", updatedAt: clock.now() })
        .where(eq(schema.integrationOutboxJobs.id, job.id));
      ran += 1;
    }
  }
}
