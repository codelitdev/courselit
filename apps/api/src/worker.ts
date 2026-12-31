import { startBillingWorkers } from "@codelitdev/platform/billing";
import { startBackgroundTask, stopWithin } from "./background-task.js";
import { liftExpiredCommunityBans } from "./community-moderation.js";
import { processScheduledCommunityPosts } from "./community-post-drafts.js";
import { DATA_RETENTION_INTERVAL_MS, runDataRetention } from "./data-retention.js";
import { processDripEmails } from "./drip-emails.js";
import { processEventReminders } from "./event-reminders.js";
import { startIntegrationWorker } from "./integration-provisioning.js";
import {
  DIGEST_PASS_INTERVAL_MS,
  processNotificationDigests,
} from "./notification-digest.js";
import { startNotificationBus } from "./notification-stream.js";
import {
  createCourseLitObservability,
  setTelemetrySink,
  telemetrySinkFrom,
} from "./telemetry.js";
import { startSsoJobs } from "./sso-jobs.js";
import {
  PLATFORM_MARKETING_INTERVAL_MS,
  syncPlatformMarketing,
  warnReusedMarketingKey,
} from "./platform-marketing.js";
import { processTrialEnds, processTrialReminders } from "./trial-jobs.js";
import { createPostgresRuntime } from "./runtime.js";

/** How long a stopping worker waits for the jobs in hand: less than the 30
 * seconds Kubernetes gives it, with time left to close the database. */
const SHUTDOWN_WAIT_MS = 20_000;

const databaseUrl = process.env.DATABASE_URL;
const authSecret = process.env.AUTH_SECRET;
const apiKeyPepper = process.env.API_KEY_PEPPER;
if (!databaseUrl || !authSecret || !apiKeyPepper) {
  throw new Error(
    "DATABASE_URL_AUTH_SECRET_AND_API_KEY_PEPPER_REQUIRED",
  );
}
const observability = createCourseLitObservability("courselit-worker");
const productEvents = createCourseLitObservability("courselit-worker", process.env, {
  purpose: "events",
});
// Billing projections, lifecycle sweeps and background jobs report events and errors.
setTelemetrySink(telemetrySinkFrom(observability, productEvents));
const runtime = await createPostgresRuntime({
  databaseUrl,
  authSecret,
  apiKeyPepper,
  publicApiUrl: process.env.PUBLIC_API_URL ?? "http://127.0.0.1:4000",
  observability,
});
// Notifications the worker creates reach browsers connected to the API.
const stopNotificationBus = await startNotificationBus({
  db: runtime.db,
  pool: runtime.client,
  databaseUrl,
  listen: false,
  logger: observability.logger,
});
try {
  // Catalog verification, webhook inbox, reconciliation, deadlines and retention.
  // The first batch runs one interval after start, never at boot.
  const billingWorkers =
    runtime.billingMode === "cloud"
      ? startBillingWorkers({
          billing: runtime.billing.billing,
          workerId: `courselit-billing-${process.env.HOSTNAME ?? "worker"}-${process.pid}`,
          onError: (task, error) => {
            observability.logger.error(
              { billing_task: task, error: error instanceof Error ? error.message : String(error) },
              "billing maintenance task failed",
            );
            observability.captureException({
              error,
              source: "worker.billing",
              context: { task },
            });
          },
        })
      : null;
  const stopIntegrationWorker = startIntegrationWorker(
    runtime.db,
    runtime.clock,
    observability.logger,
  );
  // Plan-feature syncs queued by the billing hook, the daily plan sync, the
  // weekly SSO domain re-check, cleanup of expired SSO requests and cookie
  // consent log retention.
  const stopSsoJobs = startSsoJobs({
    db: runtime.db,
    billing: runtime.billing.billing,
    billingMode: runtime.billingMode,
    mediaLit: runtime.mediaLit,
    storefrontCache: runtime.storefrontCache,
    clock: runtime.clock,
    logger: observability.logger,
    onError: (task, error) =>
      observability.captureException({ error, source: "worker.sso", context: { task } }),
  });
  const logger = observability.logger;
  const every = (
    intervalMs: number,
    source: string,
    run: () => Promise<unknown>,
    firstRunMs?: number,
  ) =>
    startBackgroundTask({
      intervalMs,
      firstRunMs,
      run,
      onError: (error) => observability.captureException({ error, source }),
    });
  const { db, clock } = runtime;
  warnReusedMarketingKey(logger);
  const stopTasks = [
    every(60_000, "worker.drip_emails", () => processDripEmails(db, clock, { logger })),
    // Daily digests of community notification emails, for learners who chose
    // them. Each learner is locked while their digest is sent, so several
    // workers can run the pass at once.
    every(DIGEST_PASS_INTERVAL_MS, "worker.notification_digests", () =>
      processNotificationDigests(db, clock, { logger }),
    ),
    // Reminder emails before live events; claims make concurrent workers safe.
    every(60_000, "worker.event_reminders", () =>
      processEventReminders(db, clock, { logger }),
    ),
    // Ends community suspensions and mutes whose time is up. Requests end them
    // on the spot too; this keeps member lists and spaces right in between.
    every(60_000, "worker.community_moderation", () =>
      liftExpiredCommunityBans(db, {}, clock),
    ),
    // Publishes scheduled community posts that are due and queues their
    // notifications. Each post is locked (FOR UPDATE SKIP LOCKED) while it is
    // published, so several workers never publish one twice.
    every(60_000, "worker.scheduled_community_posts", () =>
      processScheduledCommunityPosts(db, clock, { logger }),
    ),
    // Ages out read and old notifications, finished jobs, expired counters and
    // sign-in leftovers (data-retention.ts has the defaults). Batches lock with
    // SKIP LOCKED, so several workers can run it. First pass five minutes in.
    every(
      DATA_RETENTION_INTERVAL_MS,
      "worker.data_retention",
      () => runDataRetention(db, clock, { logger }),
      5 * 60_000,
    ),
    // Ends access for cancelled free trials once their end has passed.
    every(60_000, "worker.trial_ends", () => processTrialEnds(db, clock, { logger })),
    // Keeps the billing status of people who get CourseLit's news up to date.
    every(PLATFORM_MARKETING_INTERVAL_MS, "worker.platform_marketing", () =>
      syncPlatformMarketing({
        db,
        clock,
        billingMode: runtime.billingMode,
        config: runtime.sendLit,
        logger,
      }),
    ),
    // Reminds learners 3 days before their free trial ends.
    every(60_000, "worker.trial_reminders", () =>
      processTrialReminders(db, clock, { logger }),
    ),
  ];
  await new Promise<void>((resolve) => {
    const stop = () => {
      // The database closes next, and a job still running then can't record
      // that it is done.
      void stopWithin(
        [
          ...stopTasks.map((stopTask) => stopTask()),
          stopIntegrationWorker(),
          stopSsoJobs(),
          billingWorkers?.stop() ?? Promise.resolve(),
        ],
        SHUTDOWN_WAIT_MS,
      ).then((finished) => {
        if (!finished) logger.warn("worker stopped with jobs still running");
        resolve();
      });
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  });
} catch (error) {
  observability.captureException({ error, source: "worker.maintenance" });
  throw error;
} finally {
  await stopNotificationBus();
  await Promise.all([observability.shutdown(1_000), productEvents.shutdown(1_000)]);
  await runtime.close();
}
