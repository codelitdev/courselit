import { setTimeout as sleep } from "node:timers/promises";
import type { BillingEngine } from "@codelitdev/billing/workflows";
import type { Clock } from "@codelitdev/platform";
import { and, eq, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import type { Logger } from "pino";
import { startBackgroundTask } from "./background-task.js";
import { pruneCookieConsentRecords } from "./cookie-consent.js";
import * as schema from "./db/schema/index.js";
import { processNextPlatformJob } from "./integration-provisioning.js";
import {
  runPlanIncludedProductsJob,
  SYNC_PLAN_INCLUDED_PRODUCTS_JOB,
} from "./plan-included-products.js";
import { cleanupSsoRequests } from "./learner-sso-sign-in.js";
import { NOTIFICATION_FANOUT_JOB } from "./notification-fanout.js";
import { runNotificationFanoutJob } from "./notification-fanout-jobs.js";
import { DELETE_MEDIA_ASSET_JOB, runDeleteMediaAssetJob } from "./learner-erasure.js";
import { schoolsWithSendLitTeams, syncMarketingQuota } from "./marketing-quota.js";
import { recheckCustomDomains } from "./school-hosts.js";
import { evaluateSchoolLifecycle, schoolsForLifecycleSweep } from "./school-lifecycle.js";
import { schoolsWithSsoConnections, syncPlanFeatures } from "./plan-features.js";
import { SSO_DOMAIN_LABEL, ssoDnsResolver } from "./sso-admin.js";
import { notifySsoOwner, recordSsoEvent } from "./sso-events.js";
import { createDomainVerification, type DnsResolver } from "@codelitdev/platform";
import type { AppDb } from "./types.js";
import type { MediaLitClient } from "./media.js";
import { pruneReservations, sweepUnusedLearnerUploads } from "./storage.js";
import type { StorefrontCache } from "./storefront-cache.js";
import { sweepUsageWarnings } from "./usage.js";

type Billing = Pick<BillingEngine, "hasFeature" | "commercialState">;

/** Failed weekly checks in a row before a domain stops counting as verified. */
export const DOMAIN_FAILURES_BEFORE_UNVERIFIED = 3;
const DOMAIN_RECHECK_INTERVAL_MS = 6.5 * 24 * 60 * 60 * 1000;

/**
 * Has the storefront drop its cached copy of a school whose plan changed: the
 * plan decides whether its code and the CourseLit badge are public.
 */
async function clearStorefront(
  db: AppDb,
  storefrontCache: StorefrontCache | undefined,
  schoolId: string,
): Promise<void> {
  if (!storefrontCache) return;
  const [school] = await db
    .select({ publicId: schema.schools.publicId })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  if (school) storefrontCache.invalidateSchool(school.publicId);
}

/**
 * Drain the platform jobs the billing hook and SendLit provisioning queued
 * (`sync_plan_features`): SSO connections, then the SendLit marketing quota.
 * Also runs `sync_plan_included_products`, the fan-out that keeps community
 * plan members' included products in step with publishes and plan edits,
 * and `notification_fanout`, which notifies everyone a new post, comment or
 * cancelled event concerns.
 */
export async function processPlatformJobs(
  db: AppDb,
  billing: Billing,
  clock: Clock,
  logger: Logger,
  mode: "cloud" | "oss" = "cloud",
  mediaLit?: MediaLitClient,
  storefrontCache?: StorefrontCache,
  shouldStop: () => boolean = () => false,
): Promise<number> {
  let processed = 0;
  while (
    !shouldStop() &&
    (await processNextPlatformJob(db, clock, logger, async (job) => {
      if (job.type === DELETE_MEDIA_ASSET_JOB) {
        await runDeleteMediaAssetJob(mediaLit, job.schoolId, job.payload);
        return;
      }
      if (job.type === NOTIFICATION_FANOUT_JOB) {
        await runNotificationFanoutJob(db, job.schoolId, job.payload, clock);
        return;
      }
      if (job.type === SYNC_PLAN_INCLUDED_PRODUCTS_JOB) {
        await runPlanIncludedProductsJob(db, job.schoolId, job.payload, clock);
        return;
      }
      if (job.type !== "sync_plan_features" && job.type !== "evaluate_school_lifecycle") {
        throw new Error(`Unknown platform job type: ${job.type}`);
      }
      // The lifecycle first, so the state and the cached plan are current
      // before SSO and the SendLit quota follow them.
      const lifecycle = await evaluateSchoolLifecycle({ db, billing, mode, clock }, job.schoolId);
      if (lifecycle === "unknown") throw new Error("billing_unavailable");
      // Before the syncs below, so one that fails doesn't keep old pages up.
      await clearStorefront(db, storefrontCache, job.schoolId);
      await syncPlanFeatures(db, billing, job.schoolId, clock);
      await syncMarketingQuota({ db, billing, mode, clock }, job.schoolId);
    }))
  ) {
    processed += 1;
  }
  return processed;
}

/**
 * The hourly lifecycle sweep: catches lapses no event announces (a cancelled
 * plan's paid-through date passing), sends the 7-day and 1-day deletion
 * warnings, and keeps each school's cached plan fresh for SSO enforcement.
 */
export async function sweepSchoolLifecycles(
  db: AppDb,
  billing: Billing,
  clock: Clock,
  mode: "cloud" | "oss",
  logger?: Logger,
  storefrontCache?: StorefrontCache,
): Promise<number> {
  let changed = 0;
  for (const schoolId of await schoolsForLifecycleSweep(db)) {
    try {
      const action = await evaluateSchoolLifecycle({ db, billing, mode, clock }, schoolId);
      if (action === "unchanged" || action === "skipped") continue;
      changed += 1;
      if (action !== "unknown") await clearStorefront(db, storefrontCache, schoolId);
    } catch (error) {
      logger?.warn(
        { schoolId, error: error instanceof Error ? error.message : String(error) },
        "school lifecycle sweep failed",
      );
    }
  }
  return changed;
}

/**
 * SendLit takes 30 provisioning calls a minute from this server, and new
 * schools need some of them. Without a pause, only the first 30 schools were
 * ever synced.
 */
const QUOTA_SYNC_PAUSE_MS = 3_000;

/**
 * The daily backstop for SendLit quotas (S3): sets every ready team's quota
 * from its school's plan, in case a sync job was lost or failed.
 */
export async function syncAllMarketingQuotas(
  db: AppDb,
  billing: Billing,
  clock: Clock,
  mode: "cloud" | "oss",
  logger?: Logger,
  pause: () => Promise<unknown> = () => sleep(QUOTA_SYNC_PAUSE_MS),
  shouldStop: () => boolean = () => false,
): Promise<number> {
  let synced = 0;
  const schoolIds = await schoolsWithSendLitTeams(db);
  for (const [index, schoolId] of schoolIds.entries()) {
    if (index > 0) await pause();
    if (shouldStop()) break;
    try {
      if ((await syncMarketingQuota({ db, billing, mode, clock }, schoolId)) === "updated") {
        synced += 1;
      }
    } catch (error) {
      logger?.warn(
        { schoolId, error: error instanceof Error ? error.message : String(error) },
        "marketing quota sync failed",
      );
    }
  }
  return synced;
}

/** The daily backstop: re-sync every school that has an active or suspended connection. */
export async function syncAllSsoPlanFeatures(
  db: AppDb,
  billing: Billing,
  clock: Clock,
  logger?: Logger,
): Promise<number> {
  let synced = 0;
  for (const schoolId of await schoolsWithSsoConnections(db)) {
    try {
      await syncPlanFeatures(db, billing, schoolId, clock);
      synced += 1;
    } catch (error) {
      logger?.warn(
        { schoolId, error: error instanceof Error ? error.message : String(error) },
        "SSO plan sync failed",
      );
    }
  }
  return synced;
}

/**
 * The weekly domain re-check. A verified domain whose TXT record is missing
 * is only cleared after three checks in a row, so one DNS error doesn't take
 * sign-in away. Each domain is checked at most about once a week, so running
 * this more often (or from several workers) never inflates the count.
 */
export async function recheckSsoDomains(
  db: AppDb,
  clock: Clock,
  options: { resolver?: DnsResolver; logger?: Logger } = {},
): Promise<{ checked: number; unverified: number }> {
  const now = clock.now();
  const dueBefore = new Date(now.getTime() - DOMAIN_RECHECK_INTERVAL_MS);
  const due = await db
    .select({ domain: schema.schoolSsoDomains, connection: schema.schoolSsoConnections })
    .from(schema.schoolSsoDomains)
    .innerJoin(
      schema.schoolSsoConnections,
      eq(schema.schoolSsoConnections.id, schema.schoolSsoDomains.connectionId),
    )
    .where(
      and(
        isNotNull(schema.schoolSsoDomains.verifiedAt),
        inArray(schema.schoolSsoConnections.status, ["active", "suspended", "draft"]),
        or(
          isNull(schema.schoolSsoDomains.lastCheckedAt),
          lt(schema.schoolSsoDomains.lastCheckedAt, dueBefore),
        ),
      ),
    );
  const verification = createDomainVerification({
    label: SSO_DOMAIN_LABEL,
    resolver: options.resolver ?? ssoDnsResolver(),
  });
  const result = { checked: 0, unverified: 0 };
  for (const { domain, connection } of due) {
    const proven = await verification.verifyOwnership(domain.domain, domain.verificationToken);
    result.checked += 1;
    if (proven) {
      await db
        .update(schema.schoolSsoDomains)
        .set({ consecutiveCheckFailures: 0, lastCheckedAt: now })
        .where(eq(schema.schoolSsoDomains.id, domain.id));
      continue;
    }
    const failures = domain.consecutiveCheckFailures + 1;
    const lapsed = failures >= DOMAIN_FAILURES_BEFORE_UNVERIFIED;
    await db
      .update(schema.schoolSsoDomains)
      .set({
        consecutiveCheckFailures: failures,
        lastCheckedAt: now,
        ...(lapsed ? { verifiedAt: null } : {}),
      })
      .where(eq(schema.schoolSsoDomains.id, domain.id));
    if (!lapsed) continue;
    result.unverified += 1;
    const eventId = await recordSsoEvent(
      db,
      {
        schoolId: connection.schoolId,
        connectionId: connection.id,
        action: "domain.lapsed",
        reason: "txt_record_missing",
        metadata: { domain: domain.domain },
      },
      clock,
    );
    await notifySsoOwner(
      db,
      {
        schoolId: connection.schoolId,
        subject: "An SSO domain is no longer verified",
        lines: [
          `We couldn't find the DNS record that proves you own ${domain.domain} on ${failures} checks in a row, so it is no longer verified.`,
          "Until it's verified again, new learners from this domain can't sign in with single sign-on and enforcement for it stops. Add the record back and verify the domain again.",
        ],
        idempotencyKey: `sso-event:${eventId}`,
      },
      clock,
    );
  }
  return result;
}

/**
 * Starts the SSO background work on the worker: platform jobs every few
 * seconds, and an hourly sweep that runs cleanup, the weekly domain re-check
 * and the same for custom domains (both self-limiting by `last_checked_at`), cookie consent log retention and the
 * daily plan sync. Stopping it waits for the job or sweep step in hand.
 */
export function startSsoJobs(options: {
  db: AppDb;
  billing: Billing & Pick<BillingEngine, "getLimit">;
  clock: Clock;
  logger: Logger;
  billingMode?: "cloud" | "oss";
  /** For storage cleanup; skipped when absent. */
  mediaLit?: MediaLitClient;
  storefrontCache?: StorefrontCache;
  onError?: (task: string, error: unknown) => void;
}): () => Promise<void> {
  const { db, billing, clock, logger } = options;
  const mode = options.billingMode ?? "cloud";
  const fail = (task: string, error: unknown) => {
    logger.error(
      { sso_task: task, error: error instanceof Error ? error.message : String(error) },
      "SSO background task failed",
    );
    options.onError?.(task, error);
  };
  let stopped = false;
  const shouldStop = () => stopped;
  let lastPlanSync = 0;
  const stopJobs = startBackgroundTask({
    intervalMs: 5_000,
    run: () =>
      processPlatformJobs(
        db,
        billing,
        clock,
        logger,
        mode,
        options.mediaLit,
        options.storefrontCache,
        shouldStop,
      ),
    onError: (error) => fail("platform_jobs", error),
  });
  const steps: Array<[task: string, run: () => Promise<unknown>]> = [
    ["cleanup", () => cleanupSsoRequests(db, clock)],
    ["domain_recheck", () => recheckSsoDomains(db, clock, { logger })],
    ["custom_domain_recheck", () => recheckCustomDomains(db, clock)],
    [
      "lifecycle_sweep",
      () => sweepSchoolLifecycles(db, billing, clock, mode, logger, options.storefrontCache),
    ],
    [
      "storage_sweep",
      async () => {
        await pruneReservations(db, clock.now());
        if (options.mediaLit) await sweepUnusedLearnerUploads(db, options.mediaLit, clock);
      },
    ],
    ["cookie_consent_retention", () => pruneCookieConsentRecords(db, clock)],
    ["usage_warnings", () => sweepUsageWarnings({ db, billing, mode, clock })],
    [
      "plan_sync",
      async () => {
        if (clock.now().getTime() - lastPlanSync < 24 * 60 * 60 * 1000) return;
        await syncAllSsoPlanFeatures(db, billing, clock, logger);
        await syncAllMarketingQuotas(db, billing, clock, mode, logger, undefined, shouldStop);
        lastPlanSync = clock.now().getTime();
      },
    ],
  ];
  // The first sweep runs a minute after start, never at boot.
  const stopSweep = startBackgroundTask({
    intervalMs: 60 * 60 * 1000,
    firstRunMs: 60_000,
    run: async () => {
      for (const [task, run] of steps) {
        if (stopped) return;
        try {
          await run();
        } catch (error) {
          fail(task, error);
        }
      }
    },
    onError: (error) => fail("sweep", error),
  });
  return async () => {
    stopped = true;
    await Promise.all([stopJobs(), stopSweep()]);
  };
}
