import type { BillingEngine } from "@codelitdev/billing/workflows";
import type { Clock } from "@codelitdev/platform";
import { and, asc, eq, gt, inArray, isNull, lte, ne, notExists, or, type SQL, sql } from "drizzle-orm";
import {
  billingCheckoutAttempts,
  billingPlanChangeAttempts,
  billingPlanStates,
  billingReconciliationJobs,
  billingSubscriptions,
  billingWebhookEvents,
} from "./db/schema/billing.generated.js";
import * as schema from "./db/schema/index.js";
import { holdSubdomain } from "./held-subdomains.js";
import { DELETE_MEDIA_ASSET_JOB, deleteAuthUserIfUnused } from "./learner-erasure.js";
import type { MediaPurgeClient } from "./media-lit-client.js";
import { getPurchasePaymentProvider, type PaymentProvider } from "./payments.js";
import {
  type EmailTeam,
  emailPurgeBlock,
  type MediaPurgeResult,
  purgeSchoolMedia,
  realSleep,
  requestEmailPurge,
  waitForEmailPurge,
} from "./school-cleanup-remote.js";
import { evaluateSchoolLifecycle } from "./school-lifecycle.js";
import { recordCheckoutTrial } from "./school-trials.js";
import type { FetchLike, SendLitConfig } from "./sendlit-client.js";
import { audit, findSchool } from "./staff.js";
import type { AppDb } from "./types.js";

/**
 * Deletes schools for good (`bun run schools:cleanup`, scripts/cleanup-schools.ts):
 * those whose read-only grace period is over, and those already marked
 * `deleted`. Only a person runs it. Nothing in the API or the worker may call
 * it, and it never looks at a school in any other state.
 *
 * One school at a time:
 * 1. check that nobody pays, or is about to pay, for the school;
 * 2. mark it `deleted`, which takes it offline, and check again;
 * 3. cancel its learners' subscriptions, so nobody pays a school that is gone;
 * 4. delete its mailing team and its files;
 * 5. delete its rows in one transaction, after one more check.
 *
 * A failure in 3 or 4 leaves the school `deleted` with its rows, which hold
 * the ids of what is left. Running the script again picks it up from there.
 *
 * Kept on purpose:
 * - `school_trials`, so a deleted school doesn't give its owner a second free
 *   trial, and `platform_audit_events`, the record of who deleted what;
 * - `held_subdomains`: its subdomain, kept from other accounts for 90 days;
 * - the logins of the school's team, which are CourseLit accounts, with
 *   their customer record at the billing provider and their answer about
 *   CourseLit's own news (`platform_marketing_contacts`);
 * - logins of learners who are in another school or use CourseLit themselves;
 * - files another school's library also lists.
 * Payments and invoices go: the billing provider is the merchant of record for
 * CourseLit plans, and learners paid through the school's own gateway account.
 */

export type CleanupDeps = {
  db: AppDb;
  clock: Clock;
  billing: Pick<BillingEngine, "commercialState" | "getBillableEntityBillingBlockers">;
  sendLit: SendLitConfig;
  /** Needed to delete, not for a dry run. */
  mediaLit?: MediaPurgeClient;
  sendLitFetch?: FetchLike;
  paymentProvider?: PaymentProvider;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
};

export type CleanupOptions = {
  actor: string;
  reason: string;
  /** What to do with files moved from a v0 school, which it may still use. */
  movedFiles?: "keep" | "delete";
  /** The operator cancelled learner subscriptions that can't be cancelled here. */
  subscriptionsHandled?: boolean;
  mediaRequestsPerMinute?: number;
};

type School = typeof schema.schools.$inferSelect;

export type SchoolReport = {
  id: string;
  publicId: string;
  subdomain: string;
  name: string;
  status: School["status"];
  graceEndsAt: Date | null;
  /** Why it can't be deleted now; null when it can. */
  blocked: string | null;
  /** What the operator must do first, when nothing else blocks it. */
  needs: string | null;
  learners: number;
  files: number;
  bytes: number;
  movedFiles: number;
  liveSubscriptions: number;
  hasEmailTeam: boolean;
};

export type CleanupResult = {
  subdomain: string;
  outcome: "deleted" | "skipped" | "failed";
  /** Why it was skipped or failed; what was left, once deleted. */
  notes: string[];
};

export const DEFAULT_MEDIA_REQUESTS_PER_MINUTE = 60;
/** A background job untouched for longer belongs to a worker that died. */
const STALE_JOB_MS = 15 * 60 * 1000;
const CHUNK = 1_000;
const AUDIT_COMMAND = "cleanup-school";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

/** Why the school's own state rules it out. */
function stateBlock(school: School, now: Date): string | null {
  if (school.status === "deleted") return null;
  if (school.status !== "read_only") return `it is ${school.status}`;
  if (!school.graceEndsAt) return "it is read-only without a deletion date";
  if (school.graceEndsAt > now) {
    return `its owner has until ${school.graceEndsAt.toISOString()} to pay`;
  }
  return null;
}

/** Billing rows that mean the school is, or may soon be, paid for. */
async function billingRowsBlock(db: AppDb, schoolId: string, now: Date): Promise<string | null> {
  const [subscription] = await db
    .select({ status: billingSubscriptions.status })
    .from(billingSubscriptions)
    .where(
      and(
        eq(billingSubscriptions.billableEntityId, schoolId),
        or(
          sql`${billingSubscriptions.status} NOT IN ('cancelled', 'expired')`,
          gt(billingSubscriptions.paidThroughAt, now),
        ),
      ),
    )
    .limit(1);
  if (subscription) return `it has a ${subscription.status} CourseLit subscription`;
  const [checkout] = await db
    .select({ id: billingCheckoutAttempts.id })
    .from(billingCheckoutAttempts)
    .where(
      and(
        eq(billingCheckoutAttempts.billableEntityId, schoolId),
        inArray(billingCheckoutAttempts.status, ["creating", "open"]),
      ),
    )
    .limit(1);
  if (checkout) return "its owner has a checkout open";
  // A payment the provider reported but billing hasn't applied.
  const [event] = await db
    .select({ status: billingWebhookEvents.status })
    .from(billingWebhookEvents)
    .where(
      and(
        sql`${billingWebhookEvents.status} NOT IN ('processed', 'ignored')`,
        or(
          inArray(
            billingWebhookEvents.checkoutAttemptId,
            db
              .select({ id: billingCheckoutAttempts.attemptId })
              .from(billingCheckoutAttempts)
              .where(eq(billingCheckoutAttempts.billableEntityId, schoolId)),
          ),
          inArray(
            billingWebhookEvents.subscriptionId,
            db
              .select({ id: billingSubscriptions.providerSubscriptionId })
              .from(billingSubscriptions)
              .where(eq(billingSubscriptions.billableEntityId, schoolId)),
          ),
        ),
      ),
    )
    .limit(1);
  if (event) return `it has a ${event.status} billing event that wasn't applied`;
  const [trial] = await db
    .select({ id: schema.schoolTrials.id })
    .from(schema.schoolTrials)
    .where(
      and(
        eq(schema.schoolTrials.schoolId, schoolId),
        isNull(schema.schoolTrials.endedAt),
        gt(schema.schoolTrials.endsAt, now),
      ),
    )
    .limit(1);
  return trial ? "it is on a free trial" : null;
}

/** Why billing rules the school out. Billing that can't be read rules it out too. */
async function billingBlock(deps: CleanupDeps, schoolId: string): Promise<string | null> {
  try {
    const now = deps.clock.now();
    const rows = await billingRowsBlock(deps.db, schoolId, now);
    if (rows) return rows;
    const blockers = await deps.billing.getBillableEntityBillingBlockers(
      { kind: "school", id: schoolId },
      now,
    );
    if (blockers.length > 0) return `billing says ${blockers.join(", ")}`;
    const state = await deps.billing.commercialState(schoolId);
    if (state.activePaidPlan) return `it is on the ${state.activePaidPlan} plan`;
    if (state.pendingCheckout) return "its owner has a checkout open";
    if (state.pendingPlanChange) return "its plan is being changed";
    return null;
  } catch (error) {
    return `its billing couldn't be read (${messageOf(error)})`;
  }
}

const LIVE = ["active", "past_due"] as const;

async function liveLearnerSubscriptions(db: AppDb, schoolId: string) {
  const read = async (
    kind: "product" | "community",
    subscriptions: typeof schema.storefrontSubscriptions,
    attempts: typeof schema.storefrontCheckoutAttempts,
  ) =>
    (
      await db
        .select({
          id: subscriptions.id,
          providerId: subscriptions.providerSubscriptionId,
          provider: attempts.provider,
        })
        .from(subscriptions)
        .innerJoin(attempts, eq(attempts.id, subscriptions.checkoutId))
        .where(and(eq(attempts.schoolId, schoolId), inArray(subscriptions.status, [...LIVE])))
    ).map((row) => ({ ...row, kind }));
  return [
    ...(await read(
      "product",
      schema.storefrontSubscriptions,
      schema.storefrontCheckoutAttempts,
    )),
    // The community tables have the columns read here in common.
    ...(await read(
      "community",
      schema.communitySubscriptions as unknown as typeof schema.storefrontSubscriptions,
      schema.communityCheckoutAttempts as unknown as typeof schema.storefrontCheckoutAttempts,
    )),
  ];
}

type LiveSubscription = Awaited<ReturnType<typeof liveLearnerSubscriptions>>[number];

async function count(db: AppDb, from: SQL): Promise<number> {
  const result = (await db.execute(sql`SELECT count(*)::int AS n ${from}`)) as unknown as {
    rows: { n: number }[];
  };
  return Number(result.rows[0]?.n ?? 0);
}

async function emailTeamOf(db: AppDb, schoolId: string) {
  const [row] = await db
    .select()
    .from(schema.schoolIntegrations)
    .where(
      and(
        eq(schema.schoolIntegrations.schoolId, schoolId),
        eq(schema.schoolIntegrations.provider, "sendlit"),
      ),
    )
    .limit(1);
  return row ?? null;
}

function mailingTeam(row: Awaited<ReturnType<typeof emailTeamOf>>): EmailTeam | null {
  return row?.remoteTeamId
    ? { remoteTeamId: row.remoteTeamId, externalId: row.externalId }
    : null;
}

async function report(deps: CleanupDeps, school: School): Promise<SchoolReport> {
  const { db } = deps;
  const [files] = await db
    .select({
      files: sql<number>`count(*)::int`,
      bytes: sql<string>`coalesce(sum(${schema.media.byteSize}), 0)::text`,
      moved: sql<number>`count(${schema.media.mediaLitGroup})::int`,
    })
    .from(schema.media)
    .where(eq(schema.media.schoolId, school.id));
  return {
    id: school.id,
    publicId: school.publicId,
    subdomain: school.subdomain,
    name: school.name,
    status: school.status,
    graceEndsAt: school.graceEndsAt,
    blocked: stateBlock(school, deps.clock.now()) ?? (await billingBlock(deps, school.id)),
    needs: await setupBlock(deps, school, {}),
    learners: await count(db, sql`FROM school_accounts WHERE school_id = ${school.id}`),
    files: Number(files?.files ?? 0),
    bytes: Number(files?.bytes ?? 0),
    movedFiles: Number(files?.moved ?? 0),
    liveSubscriptions: (await liveLearnerSubscriptions(db, school.id)).length,
    hasEmailTeam: Boolean((await emailTeamOf(db, school.id))?.remoteTeamId),
  };
}

/**
 * What a cleanup would do, without changing anything: the named schools, or
 * every school whose state allows it when none are named. `unknown` lists
 * names no school has.
 */
export async function planSchoolCleanup(
  deps: CleanupDeps,
  names: readonly string[] | null,
): Promise<{ schools: SchoolReport[]; unknown: string[] }> {
  const found = new Map<string, School>();
  const unknown: string[] = [];
  if (names) {
    for (const name of names) {
      const school = await findSchool(deps.db, name);
      if (school) found.set(school.id, school);
      else unknown.push(name);
    }
  } else {
    const rows = await deps.db
      .select()
      .from(schema.schools)
      .where(inArray(schema.schools.status, ["read_only", "deleted"]))
      .orderBy(asc(schema.schools.graceEndsAt), asc(schema.schools.createdAt));
    for (const row of rows) {
      if (!stateBlock(row, deps.clock.now())) found.set(row.id, row);
    }
  }
  const schools: SchoolReport[] = [];
  for (const school of found.values()) schools.push(await report(deps, school));
  return { schools, unknown };
}

/** Stops a school's cleanup before anything of it was deleted. */
class Refused extends Error {}

/** Deletes one school and everything it created. Safe to run again. */
export async function cleanUpSchool(
  deps: CleanupDeps,
  schoolId: string,
  options: CleanupOptions,
): Promise<CleanupResult> {
  const { db, clock } = deps;
  const [school] = await db.select().from(schema.schools).where(eq(schema.schools.id, schoolId));
  if (!school) return { subdomain: schoolId, outcome: "skipped", notes: ["it is already gone"] };
  const result = (outcome: CleanupResult["outcome"], notes: string[]): CleanupResult => ({
    subdomain: school.subdomain,
    outcome,
    notes,
  });
  const record = (step: string) =>
    audit(db, clock, {
      actor: options.actor,
      command: AUDIT_COMMAND,
      schoolId,
      subdomain: school.subdomain,
      reason: `${step} (${options.reason})`,
    });

  const blocked =
    stateBlock(school, clock.now()) ??
    (await billingBlock(deps, schoolId)) ??
    (deps.mediaLit ? null : "the media service isn't configured") ??
    (await setupBlock(deps, school, options));
  if (blocked) return result("skipped", [blocked]);

  const mailing = {
    config: deps.sendLit,
    fetcher: deps.sendLitFetch,
    sleep: deps.sleep ?? realSleep,
    log: deps.log ?? (() => undefined),
  };
  const known = mailingTeam(await emailTeamOf(db, schoolId));
  if (known) {
    try {
      const unable = await emailPurgeBlock(known, mailing);
      if (unable) return result("skipped", [unable]);
    } catch (error) {
      return result("failed", [`${messageOf(error)}; nothing was changed`]);
    }
  }

  const wasReadOnly = school.status === "read_only";
  if (wasReadOnly) {
    // Only from the state just checked, so a payment that has reactivated the
    // school meanwhile wins.
    const claimed = await db
      .update(schema.schools)
      .set({ status: "deleted", updatedAt: clock.now() })
      .where(
        and(
          eq(schema.schools.id, schoolId),
          eq(schema.schools.status, "read_only"),
          lte(schema.schools.graceEndsAt, clock.now()),
        ),
      )
      .returning({ id: schema.schools.id });
    if (claimed.length === 0) return result("skipped", ["it changed while it was being checked"]);
  }

  const notes: string[] = [];
  try {
    await record("started");
    const paid = await billingBlock(deps, schoolId);
    if (paid) throw new Refused(paid);
    const cancelled = await cancelLearnerSubscriptions(deps, schoolId, options, notes);
    await stopJobs(db, clock, schoolId);
    // Read again: a job that was still running may have just created it.
    const integration = await emailTeamOf(db, schoolId);
    const team = mailingTeam(integration);
    // Asked first, so it works while the files are deleted.
    const emailGone = team ? await requestEmailPurge(team, mailing) : true;
    const media = await purgeFiles(deps, schoolId, options);
    if (team && !emailGone) await waitForEmailPurge(team, mailing);
    if (media.shared) notes.push(`${media.shared} files kept: another school uses them`);
    if (media.movedKept) notes.push(`${media.movedKept} files moved from v0 kept`);
    if (integration?.lastAttemptAt && !team) {
      notes.push(
        `SendLit may hold an empty team for ${integration.externalId}: setting it up never finished`,
      );
    }
    await deleteSchoolRows(deps, school, options, {
      cancelled,
      media,
      teamId: team?.remoteTeamId ?? null,
    });
    return result("deleted", notes);
  } catch (error) {
    const refused = error instanceof Refused;
    let message = messageOf(error);
    if (refused && wasReadOnly) {
      await db
        .update(schema.schools)
        .set({ status: "read_only", updatedAt: clock.now() })
        .where(and(eq(schema.schools.id, schoolId), eq(schema.schools.status, "deleted")));
      // Its owner may have paid while it was marked deleted, which the
      // lifecycle job skips.
      try {
        await evaluateSchoolLifecycle(
          { db, billing: deps.billing, mode: "cloud", clock },
          schoolId,
        );
      } catch (caught) {
        message += `; its plan couldn't be checked afterwards (${messageOf(caught)})`;
      }
    } else if (!refused) {
      message += "; the school is offline and may be partly deleted, so run this again";
    }
    try {
      await record(`${refused ? "refused" : "failed"}: ${message}`);
    } catch {
      // The database may be what failed; the operator still gets the message.
    }
    return result(refused ? "skipped" : "failed", [message, ...notes]);
  }
}

/** What the operator has to sort out before the school can be touched. */
async function setupBlock(
  deps: CleanupDeps,
  school: School,
  options: Pick<CleanupOptions, "movedFiles" | "subscriptionsHandled">,
): Promise<string | null> {
  const team = await emailTeamOf(deps.db, school.id);
  if (team?.remoteTeamId && (!deps.sendLit.server || !deps.sendLit.provisioningApiKey)) {
    return "it has a mailing team, but the mailing service isn't configured";
  }
  if (!options.movedFiles) {
    const moved = await count(
      deps.db,
      sql`FROM media WHERE school_id = ${school.id} AND media_lit_group IS NOT NULL`,
    );
    if (moved > 0) {
      return `${moved} of its files were moved from v0, where they may still be in use: pass --moved-files keep or --moved-files delete`;
    }
  }
  if (!options.subscriptionsHandled) {
    for (const { provider } of await liveLearnerSubscriptions(deps.db, school.id)) {
      if (!(await getPurchasePaymentProvider(deps.db, school.id, provider, deps.paymentProvider))) {
        return `learners still pay it through ${provider}, whose credentials are gone: cancel those subscriptions there, then pass --subscriptions-handled`;
      }
    }
  }
  return null;
}

async function markCancelled(db: AppDb, subscription: LiveSubscription, now: Date) {
  const table =
    subscription.kind === "product"
      ? schema.storefrontSubscriptions
      : schema.communitySubscriptions;
  await db
    .update(table)
    .set({ status: "cancelled", updatedAt: now })
    .where(eq(table.id, subscription.id));
}

/** Cancels every subscription learners still pay the school for, right away. */
async function cancelLearnerSubscriptions(
  deps: CleanupDeps,
  schoolId: string,
  options: CleanupOptions,
  notes: string[],
): Promise<number> {
  let cancelled = 0;
  for (const subscription of await liveLearnerSubscriptions(deps.db, schoolId)) {
    try {
      const provider = await getPurchasePaymentProvider(
        deps.db,
        schoolId,
        subscription.provider,
        deps.paymentProvider,
      );
      if (!provider?.cancelSubscription) {
        throw new Error(`${subscription.provider} can't be reached from here`);
      }
      await provider.cancelSubscription(subscription.providerId);
      cancelled += 1;
    } catch (error) {
      const message = `learner subscription ${subscription.providerId} couldn't be cancelled (${messageOf(error)})`;
      if (!options.subscriptionsHandled) {
        // With none cancelled nothing has changed yet, so the school can go back.
        throw cancelled === 0
          ? new Refused(message)
          : new Error(`${message}; ${cancelled} others were`);
      }
      notes.push(`${message}; taken as cancelled by hand`);
    }
    await markCancelled(deps.db, subscription, deps.clock.now());
  }
  return cancelled;
}

/**
 * Drops the school's queued background jobs, which could otherwise create its
 * mailing team or a contact again. Queued file deletions stay: they are the
 * only record of those files, and this run deletes them.
 */
async function stopJobs(db: AppDb, clock: Clock, schoolId: string): Promise<void> {
  const jobs = schema.integrationOutboxJobs;
  await db
    .delete(jobs)
    .where(
      and(
        eq(jobs.schoolId, schoolId),
        eq(jobs.status, "pending"),
        ne(jobs.type, DELETE_MEDIA_ASSET_JOB),
      ),
    );
  const [running] = await db
    .select({ type: jobs.type })
    .from(jobs)
    .where(
      and(
        eq(jobs.schoolId, schoolId),
        eq(jobs.status, "processing"),
        gt(jobs.updatedAt, new Date(clock.now().getTime() - STALE_JOB_MS)),
      ),
    )
    .limit(1);
  if (running) throw new Error(`its background job ${running.type} is still running`);
}

async function purgeFiles(
  deps: CleanupDeps,
  schoolId: string,
  options: CleanupOptions,
): Promise<MediaPurgeResult> {
  const { db } = deps;
  const files = await db
    .select({ mediaLitId: schema.media.mediaLitId, mediaLitGroup: schema.media.mediaLitGroup })
    .from(schema.media)
    .where(eq(schema.media.schoolId, schoolId));
  const jobs = await db
    .select({ payload: schema.integrationOutboxJobs.payload })
    .from(schema.integrationOutboxJobs)
    .where(
      and(
        eq(schema.integrationOutboxJobs.schoolId, schoolId),
        eq(schema.integrationOutboxJobs.type, DELETE_MEDIA_ASSET_JOB),
        ne(schema.integrationOutboxJobs.status, "done"),
      ),
    );
  return purgeSchoolMedia(deps.mediaLit!, {
    schoolId,
    files,
    queuedIds: jobs
      .map((job) => job.payload.mediaLitId)
      .filter((id): id is string => typeof id === "string" && id.length > 0),
    deleteMovedFiles: options.movedFiles === "delete",
    async usedElsewhere(ids) {
      const used = new Set<string>();
      for (const part of chunks(ids)) {
        const rows = await db
          .select({ id: schema.media.mediaLitId })
          .from(schema.media)
          .where(and(inArray(schema.media.mediaLitId, part), ne(schema.media.schoolId, schoolId)));
        for (const row of rows) used.add(row.id);
      }
      return used;
    },
    requestsPerMinute: options.mediaRequestsPerMinute ?? DEFAULT_MEDIA_REQUESTS_PER_MINUTE,
    sleep: deps.sleep ?? realSleep,
    log: deps.log ?? (() => undefined),
  });
}

/** Deletes the school's rows, all or none. */
async function deleteSchoolRows(
  deps: CleanupDeps,
  school: School,
  options: CleanupOptions,
  done: {
    cancelled: number;
    media: MediaPurgeResult;
    teamId: string | null;
  },
): Promise<void> {
  const { clock } = deps;
  const schoolId = school.id;
  await deps.db.transaction(async (transaction) => {
    const tx = transaction as unknown as AppDb;
    // A new subscription or checkout references this row, so it waits here.
    const [locked] = await tx
      .select({ status: schema.schools.status })
      .from(schema.schools)
      .where(eq(schema.schools.id, schoolId))
      .for("update");
    if (!locked) return;
    if (locked.status !== "deleted") throw new Error(`it became ${locked.status}`);
    const paid = await billingRowsBlock(tx, schoolId, clock.now());
    if (paid) throw new Error(`${paid}, started during the cleanup: refund it`);

    const subscriptions = await tx
      .select({
        provider: billingSubscriptions.provider,
        providerId: billingSubscriptions.providerSubscriptionId,
        trialEndsAt: billingSubscriptions.trialEndsAt,
      })
      .from(billingSubscriptions)
      .where(eq(billingSubscriptions.billableEntityId, schoolId));
    const trial = subscriptions.find((row) => row.trialEndsAt);
    // Normally recorded when the trial began; its rows are about to go.
    if (trial) await recordCheckoutTrial(tx, { schoolId, endsAt: trial.trialEndsAt }, clock);

    const [owner] = await tx
      .select({ userId: schema.schoolAccounts.userId })
      .from(schema.memberships)
      .innerJoin(
        schema.schoolAccounts,
        eq(schema.schoolAccounts.id, schema.memberships.schoolAccountId),
      )
      .where(and(eq(schema.memberships.schoolId, schoolId), eq(schema.memberships.isOwner, true)))
      .limit(1);
    await holdSubdomain(
      tx,
      { subdomain: school.subdomain, ownerUserId: owner?.userId ?? null },
      clock.now(),
    );
    const people = await loginsOnlyHere(tx, schoolId);
    await deletePayments(tx, schoolId);
    await deleteBilling(tx, schoolId);
    await deleteImportLog(tx, schoolId);
    // Team members can use a library file as the picture of their CourseLit login.
    await tx.execute(sql`
      UPDATE "user" SET image = NULL
      WHERE image IN (SELECT canonical_url FROM media WHERE school_id = ${schoolId})
        AND NOT EXISTS (
          SELECT 1 FROM media
          WHERE canonical_url = "user".image AND school_id <> ${schoolId}
        )`);
    await tx.delete(schema.schools).where(eq(schema.schools.id, schoolId));
    let logins = 0;
    for (const { id, email } of people) {
      if (await deleteAuthUserIfUnused(tx, { userId: id, email, wasStaff: false })) logins += 1;
    }

    await audit(tx, clock, {
      actor: options.actor,
      command: AUDIT_COMMAND,
      schoolId,
      subdomain: school.subdomain,
      reason: [
        `deleted (${options.reason})`,
        `files ${done.media.deleted}`,
        `learner logins ${logins}`,
        `learner subscriptions cancelled ${done.cancelled}`,
        ...(done.teamId ? [`SendLit team ${done.teamId}`] : []),
        ...(subscriptions.length
          ? [`CourseLit subscriptions ${subscriptions.map((s) => `${s.provider}:${s.providerId}`).join(" ")}`]
          : []),
      ].join("; "),
    });
  });
}

/**
 * Logins that exist only for this school: its single sign-on users, and
 * learners who are in no other school and have no CourseLit admin session.
 * Its team keeps theirs.
 */
async function loginsOnlyHere(tx: AppDb, schoolId: string) {
  const result = (await tx.execute(sql`
    SELECT u.id, u.email FROM "user" u
    WHERE (
      EXISTS (SELECT 1 FROM school_accounts a WHERE a.user_id = u.id AND a.school_id = ${schoolId})
      OR EXISTS (SELECT 1 FROM sso_shadow_users s WHERE s.user_id = u.id AND s.school_id = ${schoolId})
    )
      AND NOT EXISTS (
        SELECT 1 FROM school_accounts a WHERE a.user_id = u.id AND a.school_id <> ${schoolId}
      )
      AND NOT EXISTS (
        SELECT 1 FROM school_accounts a JOIN memberships m ON m.school_account_id = a.id
        WHERE a.user_id = u.id
      )
      AND NOT EXISTS (SELECT 1 FROM session s WHERE s.user_id = u.id)
      AND NOT EXISTS (SELECT 1 FROM school_trials t WHERE t.user_id = u.id)
  `)) as unknown as { rows: { id: string; email: string }[] };
  return result.rows;
}

/**
 * What an import from v0 recorded about the school. The list of what it left
 * out can hold learners' email addresses, and only the run links it to the
 * school.
 */
async function deleteImportLog(tx: AppDb, schoolId: string): Promise<void> {
  const mappings = schema.migrationMappings;
  const runs = await tx
    .selectDistinct({ id: mappings.runId })
    .from(mappings)
    .where(eq(mappings.schoolId, schoolId));
  await tx.delete(mappings).where(eq(mappings.schoolId, schoolId));
  if (runs.length === 0) return;
  // A run another school's rows point at stays. Its rejections go with a run.
  await tx.delete(schema.migrationRuns).where(
    and(
      inArray(
        schema.migrationRuns.id,
        runs.map((run) => run.id),
      ),
      notExists(
        tx
          .select({ one: sql`1` })
          .from(mappings)
          .where(eq(mappings.runId, schema.migrationRuns.id)),
      ),
    ),
  );
}

/** Learner payments, and what stops their plans from being deleted. */
async function deletePayments(tx: AppDb, schoolId: string): Promise<void> {
  const s = schema;
  for (const [attempts, tables] of [
    [
      s.storefrontCheckoutAttempts,
      [s.storefrontInvoices, s.storefrontPayments, s.storefrontSubscriptions],
    ],
    [
      s.communityCheckoutAttempts,
      [s.communityInvoices, s.communityPayments, s.communitySubscriptions],
    ],
  ] as const) {
    const checkouts = tx
      .select({ id: attempts.id })
      .from(attempts)
      .where(eq(attempts.schoolId, schoolId));
    for (const table of tables) await tx.delete(table).where(inArray(table.checkoutId, checkouts));
  }
  for (const table of [
    s.checkoutItems,
    s.storefrontCheckoutSessions,
    s.storefrontCheckoutAttempts,
    s.communityCheckoutAttempts,
    s.eventPlans,
    s.spaceUnlockPlans,
  ]) {
    await tx.delete(table).where(eq(table.schoolId, schoolId));
  }
}

/** The school's CourseLit plan history. Its payer's customer record stays. */
async function deleteBilling(tx: AppDb, schoolId: string): Promise<void> {
  const of = (
    table:
      | typeof billingSubscriptions
      | typeof billingCheckoutAttempts
      | typeof billingPlanChangeAttempts,
  ) => eq(table.billableEntityId, schoolId);
  const subscriptions = tx
    .select({ id: billingSubscriptions.id })
    .from(billingSubscriptions)
    .where(of(billingSubscriptions));
  const attempts = tx
    .select({ id: billingCheckoutAttempts.id })
    .from(billingCheckoutAttempts)
    .where(of(billingCheckoutAttempts));
  const changes = tx
    .select({ id: billingPlanChangeAttempts.id })
    .from(billingPlanChangeAttempts)
    .where(of(billingPlanChangeAttempts));
  await tx
    .delete(billingReconciliationJobs)
    .where(
      or(
        inArray(billingReconciliationJobs.subscriptionId, subscriptions),
        inArray(billingReconciliationJobs.checkoutAttemptId, attempts),
        inArray(billingReconciliationJobs.planChangeAttemptId, changes),
      ),
    );
  await tx.delete(billingWebhookEvents).where(
    or(
      inArray(
        billingWebhookEvents.subscriptionId,
        tx
          .select({ id: billingSubscriptions.providerSubscriptionId })
          .from(billingSubscriptions)
          .where(of(billingSubscriptions)),
      ),
      inArray(
        billingWebhookEvents.checkoutAttemptId,
        tx
          .select({ id: billingCheckoutAttempts.attemptId })
          .from(billingCheckoutAttempts)
          .where(of(billingCheckoutAttempts)),
      ),
    ),
  );
  await tx.delete(billingPlanStates).where(eq(billingPlanStates.billableEntityId, schoolId));
  await tx.delete(billingPlanChangeAttempts).where(of(billingPlanChangeAttempts));
  await tx.delete(billingSubscriptions).where(of(billingSubscriptions));
  await tx.delete(billingCheckoutAttempts).where(of(billingCheckoutAttempts));
}
