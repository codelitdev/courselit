import type { Clock } from "@codelitdev/platform";
import {
  COURSELIT_PERMISSIONS,
  computeEffectiveCourseLitPermissions,
} from "@courselit/api-contract";
import { and, asc, eq, inArray, lt, lte, sql } from "drizzle-orm";
import type { Logger } from "pino";
import * as schema from "./db/schema/index.js";
import {
  COURSELIT_IS_COMMUNITY_MEMBER_FIELD,
  COURSELIT_LAST_ACTIVE_FIELD,
  COURSELIT_PERMISSIONS_FIELD,
  COURSELIT_PRODUCT_IDS_FIELD,
  COURSELIT_SIGNED_UP_FIELD,
} from "./contact-filters.js";
import {
  addSendLitContactTag,
  createSendLitContact,
  deleteSendLitContact,
  getSendLitContact,
  listSendLitContacts,
  provisionSendLitTeam,
  rotateSendLitTeamKey,
  updateSendLitTeamQuota,
  SendLitApiError,
  type SendLitCustomFields,
  type SendLitUpdateContactInput,
  type SendLitConfig,
  type SendLitContact,
  sendLitConfig,
  sendSendLitTransactionalEmail,
  trackSendLitEvent,
  updateSendLitContact,
} from "./sendlit-client.js";
import type { MarketingConsent } from "./marketing-consent.js";
import type { TrackSendLitEventPayload } from "./membership-events.js";
import { emailExpiry, type SendSchoolEmailPayload } from "./school-emails.js";
import { sendSystemMail } from "./system-mail.js";
import { eraseLearnerAccount } from "./learner-erasure.js";
import { enqueuePlanFeatureSync } from "./plan-features.js";
import { schoolSendsMail } from "./school-state.js";
import { loadSchoolSender } from "./sendlit-sender.js";
import { withSendLitSetupLock } from "./sendlit-setup-lock.js";
import type { AppDb } from "./types.js";
import {
  decryptIntegrationSecret,
  encryptIntegrationSecret,
} from "./utils/integration-secrets.js";
import { reportError } from "./telemetry.js";
import {
  importSendLitEmailDataJob,
  type EmailImportOperations,
} from "./migrations/email-data-job.js";

const MAX_ERROR_LENGTH = 2000;

/**
 * The permissions a contact holds as a team member, for the permission filter.
 * Owners hold every permission, other members what their grants imply, and a
 * contact who is not on the team holds none.
 */
export function effectiveTeamPermissions(
  membership: { isOwner: boolean; permissions: readonly string[] } | undefined,
): string[] {
  if (!membership) return [];
  if (membership.isOwner) return [...COURSELIT_PERMISSIONS];
  return [...computeEffectiveCourseLitPermissions(membership.permissions)];
}

export type SendLitOperations = {
  provisionTeam: typeof provisionSendLitTeam;
  rotateKey: typeof rotateSendLitTeamKey;
  updateTeamQuota?: typeof updateSendLitTeamQuota;
  createContact?: typeof createSendLitContact;
  getContact?: typeof getSendLitContact;
  updateContact?: typeof updateSendLitContact;
  deleteContact?: typeof deleteSendLitContact;
  listContacts?: typeof listSendLitContacts;
  addContactTag?: typeof addSendLitContactTag;
  trackEvent?: typeof trackSendLitEvent;
  sendEmail?: typeof sendSendLitTransactionalEmail;
  /** A moved v0 school's email data (migrations/email-data-job.ts). */
  emailImport?: Partial<EmailImportOperations>;
};

const defaultSendLitOperations: SendLitOperations = {
  provisionTeam: provisionSendLitTeam,
  rotateKey: rotateSendLitTeamKey,
  updateTeamQuota: updateSendLitTeamQuota,
  createContact: createSendLitContact,
  getContact: getSendLitContact,
  updateContact: updateSendLitContact,
  deleteContact: deleteSendLitContact,
  listContacts: listSendLitContacts,
  addContactTag: addSendLitContactTag,
};

type IntegrationJob = typeof schema.integrationOutboxJobs.$inferSelect;
type IntegrationRow = typeof schema.schoolIntegrations.$inferSelect;

class IntegrationActionRequiredError extends Error {}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, " ").trim().slice(0, MAX_ERROR_LENGTH);
}

function isActionRequired(error: unknown): boolean {
  return (
    error instanceof IntegrationActionRequiredError ||
    (error instanceof SendLitApiError && !error.retryable)
  );
}

async function getIntegration(
  db: AppDb,
  schoolId: string,
  provider: schema.IntegrationProvider,
): Promise<IntegrationRow | null> {
  const [row] = await db
    .select()
    .from(schema.schoolIntegrations)
    .where(
      and(
        eq(schema.schoolIntegrations.schoolId, schoolId),
        eq(schema.schoolIntegrations.provider, provider),
      ),
    )
    .limit(1);
  return row ?? null;
}

async function updateIntegration(
  db: AppDb,
  schoolId: string,
  provider: schema.IntegrationProvider,
  values: Partial<typeof schema.schoolIntegrations.$inferInsert>,
) {
  await db
    .update(schema.schoolIntegrations)
    .set(values)
    .where(
      and(
        eq(schema.schoolIntegrations.schoolId, schoolId),
        eq(schema.schoolIntegrations.provider, provider),
      ),
    );
}

async function provisionOneSendLitSchool(
  db: AppDb,
  job: IntegrationJob,
  clock: Clock,
  operations: SendLitOperations,
  config: SendLitConfig,
): Promise<void> {
  const payload = job.payload as {
    externalId?: string;
    name?: string;
  };
  if (typeof payload.externalId !== "string" || typeof payload.name !== "string") {
    throw new IntegrationActionRequiredError("Invalid SendLit provisioning payload");
  }

  if (!config.server || !config.provisioningApiKey) {
    await updateIntegration(db, job.schoolId, "sendlit", {
      status: "action_required",
      server: config.server ?? "",
      lastError: "SENDLIT_CONFIGURATION_MISSING",
      updatedAt: clock.now(),
    });
    throw new IntegrationActionRequiredError("SendLit configuration is missing");
  }

  await withSendLitSetupLock(db, job.schoolId, (tx) =>
    setUpSendLitSchool(
      tx,
      job.schoolId,
      { externalId: payload.externalId!, name: payload.name! },
      clock,
      operations,
      config,
    ),
  );
}

async function setUpSendLitSchool(
  db: AppDb,
  schoolId: string,
  payload: { externalId: string; name: string },
  clock: Clock,
  operations: SendLitOperations,
  config: SendLitConfig,
): Promise<void> {
  const current = await getIntegration(db, schoolId, "sendlit");
  // A page that needed the team first has already set it up.
  if (
    current?.status === "ready" &&
    current.remoteTeamId &&
    current.encryptedTeamKey
  ) {
    return;
  }

  const attemptAt = clock.now();
  await updateIntegration(db, schoolId, "sendlit", {
    status: "provisioning",
    server: config.server!,
    lastAttemptAt: attemptAt,
    lastError: null,
    updatedAt: attemptAt,
  });

  const integration = await getIntegration(db, schoolId, "sendlit");
  if (!integration) {
    throw new IntegrationActionRequiredError("SendLit integration mapping is missing");
  }

  let teamId = integration.remoteTeamId;
  let teamApiKey = integration.encryptedTeamKey
    ? decryptIntegrationSecret(integration.encryptedTeamKey)
    : null;

  if (!teamId || !teamApiKey) {
    const provisioned = await operations.provisionTeam(
      {
        externalId: payload.externalId,
        name: payload.name,
        // Learners see the school, not the shared sending account, as the
        // sender, and replies reach the school's owner.
        sender: await loadSchoolSender(db, {
          schoolId: schoolId,
          name: payload.name,
        }),
        // SendLit only accepts a positive quota here; it is set to 0 below
        // before the team is used, so a new team never starts unlimited (S20).
        quota: { monthlyLimit: 1 },
      },
      { config },
    );
    teamId = provisioned.teamId;
    teamApiKey = provisioned.apiKey ?? teamApiKey;

    if (!teamApiKey && teamId) {
      const rotated = await operations.rotateKey(
        teamId,
        { name: "courselit-integration" },
        { config },
      );
      teamApiKey = rotated.key;
    }

    if (!teamId || !teamApiKey) {
      throw new IntegrationActionRequiredError(
        "SendLit did not return a team API key; key recovery is required",
      );
    }

    // Save the team before anything else can fail. SendLit returns the key
    // only when it creates the team, so a later failure (the quota below)
    // must not lose it: a retry resumes with this team instead of creating
    // it again, which SendLit refuses once the request has changed.
    await updateIntegration(db, schoolId, "sendlit", {
      remoteTeamId: teamId,
      encryptedTeamKey: encryptIntegrationSecret(teamApiKey),
      updatedAt: clock.now(),
    });
  }

  // Fail closed: no marketing sends until the plan sync sets the school's
  // real allowance. The sync is queued with the ready mark, below. Until this
  // PATCH succeeds the integration is not ready, and the job retries.
  if (!operations.updateTeamQuota) {
    throw new Error("SendLit updateTeamQuota operation is required to provision");
  }
  await operations.updateTeamQuota(teamId, { monthlyLimit: 0 }, { config });

  await db.transaction(async (tx) => {
    await updateIntegration(tx as unknown as AppDb, schoolId, "sendlit", {
      remoteTeamId: teamId,
      encryptedTeamKey: encryptIntegrationSecret(teamApiKey!),
      status: "ready",
      lastSuccessfulSyncAt: clock.now(),
      lastError: null,
      updatedAt: clock.now(),
    });
    await enqueuePlanFeatureSync(tx as unknown as AppDb, schoolId, clock);
  });
}

async function syncSendLitContactJob(
  db: AppDb,
  job: IntegrationJob,
  clock: Clock,
  operations: SendLitOperations,
  config: SendLitConfig,
): Promise<void> {
  const payload = job.payload as {
    schoolAccountId?: string;
    email?: string;
    ensureSubscribed?: boolean;
    subscribed?: boolean;
    tags?: string[];
    consent?: MarketingConsent;
    reason?: string;
  };
  // The subscription this job must leave the contact with, if it asks for one.
  const wanted =
    typeof payload.subscribed === "boolean"
      ? payload.subscribed
      : payload.ensureSubscribed === true
        ? true
        : undefined;

  let schoolAccountId = payload.schoolAccountId;
  if (!schoolAccountId && payload.email) {
    const [acc] = await db
      .select({ id: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, job.schoolId),
          eq(schema.schoolAccounts.email, payload.email),
        ),
      )
      .limit(1);
    schoolAccountId = acc?.id;
  }

  if (!schoolAccountId) {
    throw new IntegrationActionRequiredError(
      "Invalid contact sync payload: missing schoolAccountId",
    );
  }

  const lockKey = "contact_sync:" + schoolAccountId;
  const lockRes = await db.execute(
    sql`SELECT pg_try_advisory_lock(hashtext(${lockKey})) as locked`,
  );
  const locked = (lockRes as any)[0]?.locked ?? (lockRes as any).rows?.[0]?.locked;
  if (locked === false) {
    throw new SendLitApiError(
      "Contact sync currently locked by another worker",
      undefined,
      true,
    );
  }

  try {
    const [schoolAccount] = await db
      .select()
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.id, schoolAccountId),
          eq(schema.schoolAccounts.schoolId, job.schoolId),
        ),
      )
      .limit(1);

    if (!schoolAccount || schoolAccount.status === "deletion_pending") {
      return;
    }

    const integration = await getIntegration(db, job.schoolId, "sendlit");
    if (
      !integration ||
      !integration.encryptedTeamKey ||
      integration.status !== "ready"
    ) {
      throw new SendLitApiError(
        "SendLit is not provisioned or ready yet",
        undefined,
        true,
      );
    }

    const teamApiKey = decryptIntegrationSecret(integration.encryptedTeamKey);
    const doCreateContact = operations.createContact ?? createSendLitContact;
    const doGetContact = operations.getContact ?? getSendLitContact;
    const doUpdateContact = operations.updateContact ?? updateSendLitContact;
    const doListContacts = operations.listContacts ?? listSendLitContacts;

    let sendlitContactId = schoolAccount.sendlitContactId;
    let currentContact: SendLitContact | null = null;
    // A contact this job creates already has the wanted subscription.
    let createdHere = false;

    if (sendlitContactId) {
      try {
        currentContact = await doGetContact(teamApiKey, sendlitContactId, { config });
      } catch (err) {
        if (err instanceof SendLitApiError && err.status === 404) {
          sendlitContactId = null;
        } else {
          throw err;
        }
      }
    }

    if (!sendlitContactId) {
      const searchRes = await doListContacts(
        teamApiKey,
        { q: schoolAccount.email, rowsPerPage: 50 },
        { config },
      );
      const existing = searchRes.items.find(
        (c) => c.email.toLowerCase() === schoolAccount.email.toLowerCase(),
      );
      if (existing) {
        sendlitContactId = existing.contactId;
        currentContact = existing;
      } else {
        // Nobody is subscribed without opting in: a learner who signs in, or
        // a team member, becomes an unsubscribed contact with no consent
        // record until they opt in.
        const created = await doCreateContact(
          teamApiKey,
          {
            email: schoolAccount.email,
            name: schoolAccount.displayName || undefined,
            subscribed: wanted === true,
            ...(wanted === true && payload.consent ? { consent: payload.consent } : {}),
          },
          { config },
        );
        sendlitContactId = created.contactId;
        currentContact = created;
        // SendLit finds an existing contact rather than duplicating it; only
        // a contact already in the wanted state needs no update.
        createdHere = wanted === undefined || created.subscribed === wanted;
      }

      await db
        .update(schema.schoolAccounts)
        .set({
          sendlitContactId,
          contactActivatedAt: schoolAccount.contactActivatedAt ?? clock.now(),
          updatedAt: clock.now(),
        })
        .where(eq(schema.schoolAccounts.id, schoolAccount.id));
    }

    // Compute CourseLit custom fields
    const activeMemberships = await db
      .select({
        productId: schema.learnerMemberships.entityId,
      })
      .from(schema.learnerMemberships)
      .where(
        and(
          eq(schema.learnerMemberships.schoolId, job.schoolId),
          eq(schema.learnerMemberships.schoolAccountId, schoolAccount.id),
          eq(schema.learnerMemberships.entityType, "product"),
          eq(schema.learnerMemberships.status, "active"),
        ),
      );
    const productIds = activeMemberships.map((m) => m.productId);

    const activeCommunity = await db
      .select({ id: schema.learnerMemberships.id })
      .from(schema.learnerMemberships)
      .where(
        and(
          eq(schema.learnerMemberships.schoolId, job.schoolId),
          eq(schema.learnerMemberships.schoolAccountId, schoolAccount.id),
          eq(schema.learnerMemberships.entityType, "community"),
          eq(schema.learnerMemberships.isIncludedInPlan, false),
          eq(schema.learnerMemberships.status, "active"),
        ),
      )
      .limit(1);
    const isCommunityMember = activeCommunity.length > 0;

    const [teamMembership] = await db
      .select({
        isOwner: schema.memberships.isOwner,
        permissions: schema.memberships.permissions,
      })
      .from(schema.memberships)
      .where(
        and(
          eq(schema.memberships.schoolId, job.schoolId),
          eq(schema.memberships.schoolAccountId, schoolAccount.id),
        ),
      )
      .limit(1);

    const lastActive = schoolAccount.lastActiveAt
      ? schoolAccount.lastActiveAt.toISOString()
      : undefined;
    const signedUp = (
      schoolAccount.learnerRegisteredAt ?? schoolAccount.createdAt
    ).toISOString();

    const mergedCustomFields: SendLitCustomFields = {
      ...(currentContact?.customFields ?? {}),
      [COURSELIT_PRODUCT_IDS_FIELD]: productIds,
      // A real boolean: the mailing service compares this filter as one (#1292).
      [COURSELIT_IS_COMMUNITY_MEMBER_FIELD]: isCommunityMember,
      [COURSELIT_PERMISSIONS_FIELD]: effectiveTeamPermissions(teamMembership),
      ...(lastActive ? { [COURSELIT_LAST_ACTIVE_FIELD]: lastActive } : {}),
      [COURSELIT_SIGNED_UP_FIELD]: signedUp,
    };

    const updateBody: SendLitUpdateContactInput = {
      name: schoolAccount.displayName,
      customFields: mergedCustomFields,
    };

    if (wanted !== undefined && !createdHere) {
      updateBody.subscribed = wanted;
      if (payload.consent) updateBody.consent = payload.consent;
    }
    // Tags chosen before the contact was linked. Sent as an update, not with
    // the creation, so they start tag-triggered sequences.
    if (payload.tags) updateBody.tags = payload.tags;

    await doUpdateContact(teamApiKey, sendlitContactId, updateBody, { config });

    if (!schoolAccount.contactActivatedAt) {
      await db
        .update(schema.schoolAccounts)
        .set({
          contactActivatedAt: clock.now(),
          updatedAt: clock.now(),
        })
        .where(eq(schema.schoolAccounts.id, schoolAccount.id));
    }
  } finally {
    await db.execute(sql`SELECT pg_advisory_unlock(hashtext(${lockKey}))`);
  }
}

async function sendSchoolEmailJob(
  db: AppDb,
  job: IntegrationJob,
  operations: SendLitOperations,
  config: SendLitConfig,
): Promise<void> {
  const payload = job.payload as Partial<SendSchoolEmailPayload>;
  if (!payload.to || !payload.subject || !payload.html) {
    throw new IntegrationActionRequiredError("Invalid email payload");
  }
  const integration = await getIntegration(db, job.schoolId, "sendlit");
  if (!integration || !integration.encryptedTeamKey || integration.status !== "ready") {
    throw new SendLitApiError(
      "SendLit is not provisioned or ready yet",
      undefined,
      true,
    );
  }
  const teamApiKey = decryptIntegrationSecret(integration.encryptedTeamKey);
  const send = operations.sendEmail ?? sendSendLitTransactionalEmail;
  await send(
    teamApiKey,
    {
      to: payload.to,
      subject: payload.subject,
      html: payload.html,
      text: payload.text,
      idempotencyKey: payload.idempotencyKey ?? job.id,
    },
    { config: { ...config, server: integration.server || config.server } },
  );
}

/** How long an event waits for its learner to become a contact. Past this,
 * a sequence email would arrive too late to make sense. */
const EVENT_CONTACT_WAIT_MS = 7 * 24 * 60 * 60 * 1000;

/** Reports a CourseLit activity event for a learner who is already a contact.
 * Events never create contacts: that would subscribe learners who never opted
 * in. A learner whose contact hasn't synced yet is retried until it has, for
 * up to a week. */
async function trackSendLitEventJob(
  db: AppDb,
  job: IntegrationJob,
  operations: SendLitOperations,
  config: SendLitConfig,
  now: Date,
): Promise<void> {
  const payload = job.payload as Partial<TrackSendLitEventPayload>;
  if (!payload.schoolAccountId || !payload.eventName) {
    throw new IntegrationActionRequiredError("Invalid event payload");
  }

  const [schoolAccount] = await db
    .select({
      status: schema.schoolAccounts.status,
      sendlitContactId: schema.schoolAccounts.sendlitContactId,
    })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.id, payload.schoolAccountId),
        eq(schema.schoolAccounts.schoolId, job.schoolId),
      ),
    )
    .limit(1);
  if (!schoolAccount || schoolAccount.status === "deletion_pending") return;
  if (!schoolAccount.sendlitContactId) {
    if (now.getTime() - job.createdAt.getTime() > EVENT_CONTACT_WAIT_MS) return;
    throw new SendLitApiError("Contact has not synced yet", undefined, true);
  }
  // A queued contact sync can carry what the event depends on, such as the
  // marketing opt-in ticked at the checkout that granted the access. SendLit
  // enrolls only subscribed contacts, so the event waits for that sync;
  // otherwise it can overtake it and the learner misses the sequence.
  if (
    now.getTime() - job.createdAt.getTime() <= EVENT_CONTACT_WAIT_MS &&
    (await hasQueuedContactSync(db, job.schoolId, payload.schoolAccountId))
  ) {
    throw new SendLitApiError("Contact sync is still queued", undefined, true);
  }

  const integration = await getIntegration(db, job.schoolId, "sendlit");
  if (!integration || !integration.encryptedTeamKey || integration.status !== "ready") {
    throw new SendLitApiError(
      "SendLit is not provisioned or ready yet",
      undefined,
      true,
    );
  }
  const teamApiKey = decryptIntegrationSecret(integration.encryptedTeamKey);
  const doTrackEvent = operations.trackEvent ?? trackSendLitEvent;
  try {
    await doTrackEvent(
      teamApiKey,
      {
        contactId: schoolAccount.sendlitContactId,
        eventName: payload.eventName,
        properties: payload.properties ?? {},
        occurredAt: payload.occurredAt,
        idempotencyKey: job.id,
      },
      { config },
    );
  } catch (error) {
    if (error instanceof SendLitApiError && error.status === 404) {
      // The contact was removed in SendLit; the next contact sync recreates it.
      throw new SendLitApiError(error.message, 404, true);
    }
    throw error;
  }
}

/** Whether a contact sync for this learner is waiting or running. */
async function hasQueuedContactSync(
  db: AppDb,
  schoolId: string,
  schoolAccountId: string,
): Promise<boolean> {
  const [queued] = await db
    .select({ id: schema.integrationOutboxJobs.id })
    .from(schema.integrationOutboxJobs)
    .where(
      and(
        eq(schema.integrationOutboxJobs.schoolId, schoolId),
        eq(schema.integrationOutboxJobs.provider, "sendlit"),
        eq(schema.integrationOutboxJobs.type, "sync_sendlit_contact"),
        inArray(schema.integrationOutboxJobs.status, ["pending", "processing"]),
        sql`(${schema.integrationOutboxJobs.payload}->>'schoolAccountId') = ${schoolAccountId}`,
      ),
    )
    .limit(1);
  return queued !== undefined;
}

async function eraseSendLitContactJob(
  db: AppDb,
  job: IntegrationJob,
  clock: Clock,
  operations: SendLitOperations,
  config: SendLitConfig,
): Promise<void> {
  const payload = job.payload as {
    schoolAccountId?: string;
    sendlitContactId?: string;
  };

  if (!payload.schoolAccountId) {
    throw new IntegrationActionRequiredError(
      "Invalid contact erase payload: missing schoolAccountId",
    );
  }

  const lockKey = "contact_sync:" + payload.schoolAccountId;
  const lockRes = await db.execute(
    sql`SELECT pg_try_advisory_lock(hashtext(${lockKey})) as locked`,
  );
  const locked = (lockRes as any)[0]?.locked ?? (lockRes as any).rows?.[0]?.locked;
  if (locked === false) {
    throw new SendLitApiError(
      "Contact erase currently locked by another worker",
      undefined,
      true,
    );
  }

  try {
    const integration = await getIntegration(db, job.schoolId, "sendlit");
    let contactId = payload.sendlitContactId;
    if (!contactId) {
      const [acc] = await db
        .select({ sendlitContactId: schema.schoolAccounts.sendlitContactId })
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.id, payload.schoolAccountId))
        .limit(1);
      contactId = acc?.sendlitContactId ?? undefined;
    }

    if (integration?.encryptedTeamKey && integration.status === "ready" && contactId) {
      const teamApiKey = decryptIntegrationSecret(integration.encryptedTeamKey);
      const doDeleteContact = operations.deleteContact ?? deleteSendLitContact;
      try {
        await doDeleteContact(teamApiKey, contactId, { config });
      } catch (err) {
        if (!(err instanceof SendLitApiError && err.status === 404)) {
          throw err;
        }
      }
    }

    // One transaction: a failure leaves the account untouched, so the job's
    // retry starts clean, and a run after the account is gone changes nothing.
    await db.transaction(async (transaction) => {
      await eraseLearnerAccount(
        transaction as unknown as AppDb,
        {
          schoolId: job.schoolId,
          schoolAccountId: payload.schoolAccountId!,
          currentJobId: job.id,
        },
        clock,
      );
    });
  } finally {
    await db.execute(sql`SELECT pg_advisory_unlock(hashtext(${lockKey}))`);
  }
}

function backoffMs(attempts: number): number {
  return Math.min(1000 * 2 ** attempts, 60 * 60 * 1000);
}

async function claimNextJob(
  db: AppDb,
  now: Date,
  allowedProviders: schema.OutboxProvider[] = ["sendlit"],
): Promise<IntegrationJob | null> {
  const [candidate] = await db
    .select()
    .from(schema.integrationOutboxJobs)
    .where(
      and(
        inArray(schema.integrationOutboxJobs.provider, allowedProviders),
        eq(schema.integrationOutboxJobs.status, "pending"),
        lte(schema.integrationOutboxJobs.nextAttemptAt, now),
      ),
    )
    .orderBy(asc(schema.integrationOutboxJobs.nextAttemptAt))
    .limit(1);
  if (!candidate) return null;

  const [claimed] = await db
    .update(schema.integrationOutboxJobs)
    .set({ status: "processing", updatedAt: now })
    .where(
      and(
        eq(schema.integrationOutboxJobs.id, candidate.id),
        eq(schema.integrationOutboxJobs.status, "pending"),
      ),
    )
    .returning();
  return claimed ?? null;
}

export async function requeueStaleJobs(db: AppDb, now: Date): Promise<number> {
  const staleBefore = new Date(now.getTime() - 15 * 60 * 1000);
  const rows = await db
    .update(schema.integrationOutboxJobs)
    .set({
      status: "pending",
      nextAttemptAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(schema.integrationOutboxJobs.provider, "sendlit"),
        eq(schema.integrationOutboxJobs.status, "processing"),
        lt(schema.integrationOutboxJobs.updatedAt, staleBefore),
      ),
    )
    .returning({ id: schema.integrationOutboxJobs.id });
  return rows.length;
}

async function finishJob(db: AppDb, job: IntegrationJob, clock: Clock): Promise<void> {
  await db
    .update(schema.integrationOutboxJobs)
    .set({
      status: "done",
      updatedAt: clock.now(),
      lastError: null,
      // A finished erasure keeps no trace of who it was about.
      ...(job.type === "erase_sendlit_contact" ? { payload: { erased: true } } : {}),
    })
    .where(
      and(
        eq(schema.integrationOutboxJobs.id, job.id),
        eq(schema.integrationOutboxJobs.revision, job.revision),
      ),
    );
}

async function failJob(
  db: AppDb,
  job: IntegrationJob,
  clock: Clock,
  error: unknown,
  actionRequired: boolean,
): Promise<void> {
  const now = clock.now();
  let message = safeError(error);
  if (
    error instanceof SendLitApiError &&
    (error.status === 402 ||
      error.status === 403 ||
      error.code === "plan_limit_exceeded")
  ) {
    message = "sendlit_quota_exceeded";
    actionRequired = true;
  }
  if (
    job.type === "provision_sendlit" &&
    (job.provider === "sendlit" || job.provider === "medialit")
  ) {
    await updateIntegration(db, job.schoolId, job.provider, {
      status: actionRequired ? "action_required" : "pending",
      lastError: message,
      updatedAt: now,
    });
  }
  await db
    .update(schema.integrationOutboxJobs)
    .set({
      status: actionRequired ? "failed" : "pending",
      attempts: job.attempts + 1,
      lastError: message,
      nextAttemptAt: new Date(now.getTime() + backoffMs(job.attempts)),
      updatedAt: now,
    })
    .where(eq(schema.integrationOutboxJobs.id, job.id));
}

/** Process one ready CourseLit integration job. Exported for focused worker
 * tests and for operator tooling; normal production use is the poll loop. */
export async function processNextIntegrationJob(
  db: AppDb,
  clock: Clock,
  logger: Logger,
  sendLitOperations: SendLitOperations = defaultSendLitOperations,
  sendLitCfg: SendLitConfig = sendLitConfig(),
): Promise<boolean> {
  if (!sendLitCfg.server) return false;

  const job = await claimNextJob(db, clock.now(), ["sendlit"]);
  if (!job) return false;

  if (job.provider === "sendlit") {
    try {
      if (job.type === "provision_sendlit") {
        await provisionOneSendLitSchool(db, job, clock, sendLitOperations, sendLitCfg);
      } else if (job.type === "sync_sendlit_contact") {
        await syncSendLitContactJob(db, job, clock, sendLitOperations, sendLitCfg);
      } else if (job.type === "erase_sendlit_contact") {
        await eraseSendLitContactJob(db, job, clock, sendLitOperations, sendLitCfg);
      } else if (job.type === "track_sendlit_event") {
        await trackSendLitEventJob(db, job, sendLitOperations, sendLitCfg, clock.now());
      } else if (job.type === "send_school_email") {
        await sendSchoolEmailJob(db, job, sendLitOperations, sendLitCfg);
      } else if (job.type === "import_sendlit_email_data") {
        const integration = await getIntegration(db, job.schoolId, "sendlit");
        if (!integration?.encryptedTeamKey || integration.status !== "ready") {
          throw new SendLitApiError("SendLit is not provisioned or ready yet", undefined, true);
        }
        await importSendLitEmailDataJob(db, job, {
          clock,
          teamApiKey: decryptIntegrationSecret(integration.encryptedTeamKey),
          config: sendLitCfg,
          operations: sendLitOperations.emailImport,
        });
      } else {
        throw new IntegrationActionRequiredError(
          `Unknown SendLit job type: ${job.type}`,
        );
      }
      await finishJob(db, job, clock);
    } catch (error) {
      const actionRequired = isActionRequired(error);
      await failJob(db, job, clock, error, actionRequired);
      if (actionRequired) {
        reportError(error, "worker.integration_job", {
          job_id: job.id,
          kind: job.type,
        });
      }
      logger.warn(
        {
          jobId: job.id,
          schoolId: job.schoolId,
          attempts: job.attempts + 1,
          actionRequired,
          error: safeError(error),
        },
        "SendLit integration job failed",
      );
    }
    return true;
  }

  return false;
}

/** How many times a platform job (plan sync) is retried before it is parked. */
const MAX_PLATFORM_JOB_ATTEMPTS = 8;

/**
 * Runs one ready platform job, such as `sync_plan_features`, which the
 * billing hook queues. Returns whether a job was processed. A failing job is
 * retried with backoff and never touches the billing write that queued it.
 */
export async function processNextPlatformJob(
  db: AppDb,
  clock: Clock,
  logger: Logger,
  run: (job: {
    type: string;
    schoolId: string;
    payload: Record<string, unknown>;
  }) => Promise<void>,
): Promise<boolean> {
  const now = clock.now();
  await db
    .update(schema.integrationOutboxJobs)
    .set({ status: "pending", nextAttemptAt: now, updatedAt: now })
    .where(
      and(
        eq(schema.integrationOutboxJobs.provider, "platform"),
        eq(schema.integrationOutboxJobs.status, "processing"),
        lt(
          schema.integrationOutboxJobs.updatedAt,
          new Date(now.getTime() - 15 * 60 * 1000),
        ),
      ),
    );
  const job = await claimNextJob(db, now, ["platform"]);
  if (!job) return false;
  try {
    await run({ type: job.type, schoolId: job.schoolId, payload: job.payload });
    await finishJob(db, job, clock);
  } catch (error) {
    const actionRequired = job.attempts + 1 >= MAX_PLATFORM_JOB_ATTEMPTS;
    await failJob(db, job, clock, error, actionRequired);
    if (actionRequired) {
      reportError(error, "worker.platform_job", { job_id: job.id, kind: job.type });
    }
    logger.warn(
      {
        jobId: job.id,
        schoolId: job.schoolId,
        type: job.type,
        attempts: job.attempts + 1,
        error: safeError(error),
      },
      "Platform job failed",
    );
  }
  return true;
}

/** How many times the platform sender retries one email before giving up. */
const MAX_SYSTEM_EMAIL_ATTEMPTS = 8;

/** Parallel sends per worker when `SYSTEM_EMAIL_CONCURRENCY` isn't set. */
export const DEFAULT_SYSTEM_EMAIL_CONCURRENCY = 8;

/** Parallel sends per worker: `SYSTEM_EMAIL_CONCURRENCY`, 1 to 50. */
export function systemEmailConcurrency(
  env: Record<string, string | undefined> = process.env,
): number {
  const value = Number(env.SYSTEM_EMAIL_CONCURRENCY);
  if (!Number.isFinite(value) || value < 1) return DEFAULT_SYSTEM_EMAIL_CONCURRENCY;
  return Math.min(50, Math.floor(value));
}

/**
 * Which queued email goes first: sign-in codes, then staff and transactional
 * mail (receipts, access, event reminders), then notifications and digests.
 * Within a priority, the oldest due first.
 */
const systemEmailPriority = sql<number>`CASE ${schema.integrationOutboxJobs.payload}->>'stream' WHEN 'sign_in' THEN 0 WHEN 'notifications' THEN 2 ELSE 1 END`;

/** Puts system emails a crashed worker left `processing` back in the queue. */
async function requeueStaleSystemEmails(db: AppDb, now: Date): Promise<void> {
  await db
    .update(schema.integrationOutboxJobs)
    .set({ status: "pending", nextAttemptAt: now, updatedAt: now })
    .where(
      and(
        eq(schema.integrationOutboxJobs.provider, "system"),
        eq(schema.integrationOutboxJobs.status, "processing"),
        lt(
          schema.integrationOutboxJobs.updatedAt,
          new Date(now.getTime() - 15 * 60 * 1000),
        ),
      ),
    );
}

/**
 * Claims up to `limit` due system emails, highest priority first, in one
 * statement. Rows another worker is claiming are skipped (`FOR UPDATE SKIP
 * LOCKED`), and only rows still pending are taken, so two workers never
 * claim, and so never send, the same email.
 */
export async function claimSystemEmailJobs(
  db: AppDb,
  now: Date,
  limit: number,
): Promise<IntegrationJob[]> {
  if (limit < 1) return [];
  const jobs = schema.integrationOutboxJobs;
  const due = db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.provider, "system"),
        eq(jobs.status, "pending"),
        lte(jobs.nextAttemptAt, now),
      ),
    )
    .orderBy(systemEmailPriority, asc(jobs.nextAttemptAt), asc(jobs.id))
    .limit(limit)
    .for("update", { skipLocked: true });
  const claimed = await db
    .update(jobs)
    .set({ status: "processing", updatedAt: now })
    .where(and(inArray(jobs.id, due), eq(jobs.status, "pending")))
    .returning();
  return claimed.sort(
    (a, b) =>
      streamPriority(a) - streamPriority(b) ||
      a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime(),
  );
}

function streamPriority(job: IntegrationJob): number {
  const stream = (job.payload as { stream?: string }).stream;
  return stream === "sign_in" ? 0 : stream === "notifications" ? 2 : 1;
}

/** Sends one claimed system email, recording success or the retry. Never
 * throws. */
async function deliverSystemEmailJob(
  db: AppDb,
  job: IntegrationJob,
  clock: Clock,
  logger: Logger,
  send: typeof sendSystemMail,
): Promise<void> {
  const payload = job.payload as Partial<SendSchoolEmailPayload>;
  try {
    if (job.type !== "send_system_email" || !payload.to || !payload.subject) {
      throw new IntegrationActionRequiredError("Invalid email payload");
    }
    // Retried past the point it was useful (an event that has started):
    // dropped, not sent late.
    const expiresAt = emailExpiry(payload);
    if (expiresAt && expiresAt <= clock.now()) {
      await db
        .update(schema.integrationOutboxJobs)
        .set({ status: "done", lastError: "expired", updatedAt: clock.now() })
        .where(eq(schema.integrationOutboxJobs.id, job.id));
      logger.info(
        { jobId: job.id, schoolId: job.schoolId, stream: payload.stream ?? "transactional" },
        "platform email expired before it could be sent",
      );
      return;
    }
    // The school went offline after this was queued.
    const [school] = await db
      .select({ status: schema.schools.status })
      .from(schema.schools)
      .where(eq(schema.schools.id, job.schoolId))
      .limit(1);
    if (school && !schoolSendsMail(school.status, payload.stream ?? "transactional", payload.aboutCharge)) {
      await db
        .update(schema.integrationOutboxJobs)
        .set({ status: "done", lastError: "school_offline", updatedAt: clock.now() })
        .where(eq(schema.integrationOutboxJobs.id, job.id));
      return;
    }
    await send({
      to: payload.to,
      subject: payload.subject,
      text: payload.text ?? "",
      ...(payload.html ? { html: payload.html } : {}),
      stream: payload.stream ?? "transactional",
      ...(payload.fromName ? { fromName: payload.fromName } : {}),
      idempotencyKey: payload.idempotencyKey ?? job.id,
      ...(payload.headers ? { headers: payload.headers } : {}),
    });
    await finishJob(db, job, clock);
    // Every platform send is traceable to its school, so a complaint about
    // one school's mail can be found and acted on (S14).
    logger.info(
      {
        jobId: job.id,
        schoolId: job.schoolId,
        stream: payload.stream ?? "transactional",
      },
      "platform email sent",
    );
  } catch (error) {
    const actionRequired =
      error instanceof IntegrationActionRequiredError ||
      job.attempts + 1 >= MAX_SYSTEM_EMAIL_ATTEMPTS;
    try {
      await failJob(db, job, clock, error, actionRequired);
    } catch (failError) {
      // Left `processing`; the stale sweep puts it back in the queue.
      logger.error(
        { jobId: job.id, error: safeError(failError) },
        "Could not record a failed system email",
      );
    }
    if (actionRequired) {
      reportError(error, "worker.system_email", { job_id: job.id });
    }
    logger.warn(
      {
        jobId: job.id,
        schoolId: job.schoolId,
        attempts: job.attempts + 1,
        actionRequired,
        error: safeError(error),
      },
      "System email job failed",
    );
  }
}

/** Sends one queued school email through the platform's own sender, the
 * highest priority due first. Schools without a mailing team still get
 * their transactional email (receipts, access grants, notifications)
 * delivered this way. Returns whether a job was processed. */
export async function processNextSystemEmailJob(
  db: AppDb,
  clock: Clock,
  logger: Logger,
  send: typeof sendSystemMail = sendSystemMail,
): Promise<boolean> {
  await requeueStaleSystemEmails(db, clock.now());
  const [job] = await claimSystemEmailJobs(db, clock.now(), 1);
  if (!job) return false;
  await deliverSystemEmailJob(db, job, clock, logger, send);
  return true;
}

/**
 * Sends every due system email with up to `concurrency` sends in flight:
 * that many lanes, each claiming the highest priority due email, sending it
 * and claiming the next, until the queue is empty. A sign-in code queued in
 * the middle of a large notification burst waits for one send to finish,
 * not for the burst. Several workers can drain at once. Returns how many
 * emails were processed.
 */
export async function drainSystemEmailQueue(
  db: AppDb,
  clock: Clock,
  logger: Logger,
  options: {
    concurrency?: number;
    send?: typeof sendSystemMail;
    shouldStop?: () => boolean;
  } = {},
): Promise<number> {
  const concurrency = Math.max(1, options.concurrency ?? systemEmailConcurrency());
  const send = options.send ?? sendSystemMail;
  await requeueStaleSystemEmails(db, clock.now());
  let processed = 0;
  const lane = async () => {
    while (!options.shouldStop?.()) {
      const [job] = await claimSystemEmailJobs(db, clock.now(), 1);
      if (!job) return;
      processed += 1;
      await deliverSystemEmailJob(db, job, clock, logger, send);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, lane));
  return processed;
}

/** Starts the same small in-process retry loop used by the sister products.
 * The platform sender's queue has its own loop, polled more often, so a
 * sign-in code never waits behind SendLit integration jobs. */
export function startIntegrationWorker(
  db: AppDb,
  clock: Clock,
  logger: Logger,
  options: {
    intervalMs?: number;
    /** How often the platform sender's queue is polled. */
    emailIntervalMs?: number;
    sendLitOperations?: SendLitOperations;
  } = {},
): () => void {
  const intervalMs = options.intervalMs ?? 5000;
  const emailIntervalMs = options.emailIntervalMs ?? 1000;
  let stopped = false;

  async function tick() {
    if (stopped) return;
    try {
      let processed = await processNextIntegrationJob(
        db,
        clock,
        logger,
        options.sendLitOperations,
        sendLitConfig(),
      );
      while (processed && !stopped) {
        processed = await processNextIntegrationJob(
          db,
          clock,
          logger,
          options.sendLitOperations,
          sendLitConfig(),
        );
      }
    } catch (error) {
      logger.error({ error: safeError(error) }, "Integration worker poll error");
      reportError(error, "worker.integrations");
    } finally {
      if (!stopped) {
        timer = setTimeout(tick, intervalMs);
      }
    }
  }

  async function emailTick() {
    if (stopped) return;
    try {
      await drainSystemEmailQueue(db, clock, logger, { shouldStop: () => stopped });
    } catch (error) {
      logger.error({ error: safeError(error) }, "System email worker poll error");
      reportError(error, "worker.system_email");
    } finally {
      if (!stopped) {
        emailTimer = setTimeout(emailTick, emailIntervalMs);
      }
    }
  }

  let timer = setTimeout(tick, 0);
  let emailTimer = setTimeout(emailTick, 0);
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(emailTimer);
  };
}
