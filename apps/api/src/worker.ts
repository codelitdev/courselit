import { startBillingWorkers } from "@codelitdev/platform/billing";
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
import { processTrialEnds, processTrialReminders } from "./trial-jobs.js";
import { createPostgresRuntime } from "./runtime.js";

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
  let dripRunning = false;
  const dripTimer = setInterval(async () => {
    if (dripRunning) return;
    dripRunning = true;
    try {
      await processDripEmails(runtime.db, runtime.clock, {
        logger: observability.logger,
      });
    } catch (error) {
      observability.captureException({ error, source: "worker.drip_emails" });
    } finally {
      dripRunning = false;
    }
  }, 60_000);
  // Daily digests of community notification emails, for learners who chose
  // them. Each learner is locked while their digest is sent, so several
  // workers can run the pass at once.
  let digestRunning = false;
  const digestTimer = setInterval(async () => {
    if (digestRunning) return;
    digestRunning = true;
    try {
      await processNotificationDigests(runtime.db, runtime.clock, {
        logger: observability.logger,
      });
    } catch (error) {
      observability.captureException({ error, source: "worker.notification_digests" });
    } finally {
      digestRunning = false;
    }
  }, DIGEST_PASS_INTERVAL_MS);
  // Reminder emails before live events; claims make concurrent workers safe.
  let remindersRunning = false;
  const reminderTimer = setInterval(async () => {
    if (remindersRunning) return;
    remindersRunning = true;
    try {
      await processEventReminders(runtime.db, runtime.clock, {
        logger: observability.logger,
      });
    } catch (error) {
      observability.captureException({ error, source: "worker.event_reminders" });
    } finally {
      remindersRunning = false;
    }
  }, 60_000);
  // Ends community suspensions and mutes whose time is up. Requests end them
  // on the spot too; this keeps member lists and spaces right in between.
  let moderationRunning = false;
  const moderationTimer = setInterval(async () => {
    if (moderationRunning) return;
    moderationRunning = true;
    try {
      await liftExpiredCommunityBans(runtime.db, {}, runtime.clock);
    } catch (error) {
      observability.captureException({ error, source: "worker.community_moderation" });
    } finally {
      moderationRunning = false;
    }
  }, 60_000);
  // Publishes scheduled community posts that are due, then sends their
  // notifications. Each post is locked (FOR UPDATE SKIP LOCKED) while it is
  // published, so several workers never publish one twice.
  let scheduledPostsRunning = false;
  const scheduledPostsTimer = setInterval(async () => {
    if (scheduledPostsRunning) return;
    scheduledPostsRunning = true;
    try {
      await processScheduledCommunityPosts(runtime.db, runtime.clock, {
        logger: observability.logger,
      });
    } catch (error) {
      observability.captureException({ error, source: "worker.scheduled_community_posts" });
    } finally {
      scheduledPostsRunning = false;
    }
  }, 60_000);
  // Ages out read and old notifications, finished jobs, expired counters and
  // sign-in leftovers (data-retention.ts has the defaults). Batches lock with
  // SKIP LOCKED, so several workers can run it. First pass five minutes in.
  let retentionRunning = false;
  const retention = async () => {
    if (retentionRunning) return;
    retentionRunning = true;
    try {
      await runDataRetention(runtime.db, runtime.clock, { logger: observability.logger });
    } catch (error) {
      observability.captureException({ error, source: "worker.data_retention" });
    } finally {
      retentionRunning = false;
    }
  };
  const firstRetention = setTimeout(retention, 5 * 60_000);
  const retentionTimer = setInterval(retention, DATA_RETENTION_INTERVAL_MS);
  // Ends access for cancelled free trials once their end has passed.
  let trialEndRunning = false;
  const trialEndTimer = setInterval(async () => {
    if (trialEndRunning) return;
    trialEndRunning = true;
    try {
      await processTrialEnds(runtime.db, runtime.clock, {
        logger: observability.logger,
      });
    } catch (error) {
      observability.captureException({ error, source: "worker.trial_ends" });
    } finally {
      trialEndRunning = false;
    }
  }, 60_000);
  // Reminds learners 3 days before their free trial ends.
  let trialReminderRunning = false;
  const trialReminderTimer = setInterval(async () => {
    if (trialReminderRunning) return;
    trialReminderRunning = true;
    try {
      await processTrialReminders(runtime.db, runtime.clock, {
        logger: observability.logger,
      });
    } catch (error) {
      observability.captureException({ error, source: "worker.trial_reminders" });
    } finally {
      trialReminderRunning = false;
    }
  }, 60_000);
  await new Promise<void>((resolve) => {
    const stop = () => {
      clearTimeout(firstRetention);
      clearInterval(retentionTimer);
      clearInterval(scheduledPostsTimer);
      clearInterval(moderationTimer);
      clearInterval(dripTimer);
      clearInterval(digestTimer);
      clearInterval(reminderTimer);
      clearInterval(trialEndTimer);
      clearInterval(trialReminderTimer);
      stopIntegrationWorker();
      stopSsoJobs();
      void (billingWorkers?.stop() ?? Promise.resolve()).finally(resolve);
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
