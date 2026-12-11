import { type Clock, uuidv7 } from "@codelitdev/platform";
import * as schema from "./db/schema/index.js";
import type { LearnerNotificationInput } from "./notifications.js";
import type { SignInMethod } from "./sign-in-policy.js";
import type { AppDb } from "./types.js";

/**
 * Notification fan-outs run on the worker's platform job queue
 * (`integration_outbox_jobs`, provider `platform`), not in the request: a
 * post, comment or cancelled event saves its own change, queues one job and
 * returns. The job (notification-fanout-jobs.ts) works out everyone to tell
 * with set-based queries and writes their notifications, digest items and
 * emails in batches, in one transaction that also marks the job as fanned
 * out, so a retried job never notifies anyone twice.
 */
export const NOTIFICATION_FANOUT_JOB = "notification_fanout";

export type NotificationFanout =
  /** A new space post: staff, the space's followers and anyone @mentioned. */
  | {
      kind: "space_post";
      postId: string;
      author: {
        schoolAccountId: string;
        kind: "learner" | "admin";
        authenticationMethod: SignInMethod;
      };
    }
  /** A new comment or reply: staff, the post's subscribers and anyone @mentioned. */
  | { kind: "post_comment"; commentId: string }
  /** A cancelled event: an email to everyone who was going. */
  | { kind: "event_cancelled"; eventId: string }
  /** Ready-made notifications for a list of learners, e.g. a bulk approval. */
  | { kind: "learner_notifications"; items: LearnerNotificationInput[] };

export type NotificationFanoutPayload = NotificationFanout & {
  /** The job's own id, which the run locks and marks as fanned out. */
  jobId: string;
  /** Set in the same transaction that wrote the notifications. */
  fannedOutAt?: string;
};

/**
 * Queues a fan-out. Pass the request's transaction as `db` when there is
 * one, so the job is saved (or rolled back) with the change it is about.
 */
export async function queueNotificationFanout(
  db: AppDb,
  schoolId: string,
  fanout: NotificationFanout,
  clock: Clock,
): Promise<void> {
  const now = clock.now();
  const id = uuidv7(clock);
  await db.insert(schema.integrationOutboxJobs).values({
    id,
    schoolId,
    provider: "platform",
    type: NOTIFICATION_FANOUT_JOB,
    payload: { ...fanout, jobId: id } satisfies NotificationFanoutPayload,
    status: "pending",
    attempts: 0,
    revision: 1,
    nextAttemptAt: now,
    createdAt: now,
    updatedAt: now,
  });
}
