import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import type {
  Contact,
  ContactConsentRecord,
  ContactFilterSet,
  ContactSegment,
  CreateContactBody,
  ImportContactsBody,
  ImportContactsResult,
  MediaRef,
  UpdateContactBody,
  UpdateContactMarketingBody,
} from "@courselit/api-contract";
import { contactFilterSetSchema } from "@courselit/api-contract";
import {
  computeEffectiveCourseLitPermissions,
  filterDelegableCourseLitPermissions,
} from "@courselit/api-contract/team-permissions";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { schoolAvatar } from "./account-images.js";
import { ActivityType, recordActivity } from "./activities.js";
import {
  activeCommunitySubscriptions,
  cancelCommunitySubscriptionsAtProvider,
  markCommunitySubscriptionsCancelled,
} from "./community-billing.js";
import {
  COURSELIT_IS_COMMUNITY_MEMBER_FIELD,
  COURSELIT_PERMISSIONS_FIELD,
  COURSELIT_PRODUCT_IDS_FIELD,
  COURSELIT_SIGNED_UP_FIELD,
  fromSendLitFilter,
  toSendLitFilter,
} from "./contact-filters.js";
import * as schema from "./db/schema/index.js";
import { normalizeEmail } from "./invitations.js";
import {
  adminConsent,
  type MarketingConsent,
  MarketingConsentSource,
} from "./marketing-consent.js";
import {
  newsletterConfirmationForm,
  sendNewsletterConfirmation,
} from "./newsletter-signup.js";
import { getConfiguredPaymentProvider, type PaymentProvider } from "./payments.js";
import type { CourseLitPermission } from "./permissions.js";
import { CONTACT_PUBLIC_ID_PREFIX } from "./public-id-prefixes.js";
import {
  createSendLitContact,
  createSendLitSegment,
  deleteSendLitSegment,
  deleteSendLitTag,
  getSendLitContact,
  getSendLitSegment,
  getSendLitTagReferences,
  importSendLitContacts,
  listSendLitContactConsent,
  listSendLitContacts,
  listSendLitSegments,
  listSendLitTags,
  renameSendLitTag,
  SendLitApiError,
  type SendLitConfig,
  type SendLitConsentEvent,
  type SendLitContact,
  type SendLitCustomFields,
  type SendLitDeleteTagResult,
  type SendLitRenameTagResult,
  type SendLitTagReferences,
  type SendLitTagSummary,
  sendLitConfig,
  updateSendLitContact,
  updateSendLitSegment,
} from "./sendlit-client.js";
import type { AppDb } from "./types.js";
import { decryptIntegrationSecret } from "./utils/integration-secrets.js";

export type AdminContactContext = {
  schoolId?: string | null;
  tenantId?: string | null;
  publicSchoolId: string;
  principalId: string;
  requestId: string;
  permissions: ReadonlySet<CourseLitPermission>;
  /** Whether the caller owns the school. */
  isOwner?: boolean;
};

function getSchoolId(ctx: AdminContactContext): string | null {
  return ctx.schoolId ?? ctx.tenantId ?? null;
}

/**
 * Team members are contacts too. Taking away or giving back a team member's
 * account follows the Team page's rules: it needs `members:manage` and no
 * permission the caller lacks, and never applies to the owner. Null when the
 * contact isn't on the team, or the caller may go ahead.
 */
async function teamMemberRefusal(
  db: AppDb,
  ctx: AdminContactContext,
  input: { schoolId: string; schoolAccountId: string; ownerReason: string },
): Promise<PlatformError | null> {
  const [membership] = await db
    .select({
      isOwner: schema.memberships.isOwner,
      permissions: schema.memberships.permissions,
    })
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.schoolId, input.schoolId),
        eq(schema.memberships.schoolAccountId, input.schoolAccountId),
      ),
    )
    .limit(1);
  if (!membership) return null;
  if (membership.isOwner) {
    return createPlatformError("forbidden", {
      safeDetails: { reason: input.ownerReason },
    });
  }
  const refused = createPlatformError("forbidden", {
    safeDetails: { reason: "contact_is_team_member" },
  });
  if (!ctx.permissions.has("members:manage")) return refused;
  const delegable = new Set(
    filterDelegableCourseLitPermissions([...ctx.permissions], ctx.isOwner),
  );
  return computeEffectiveCourseLitPermissions(membership.permissions).some(
    (permission) => !delegable.has(permission),
  )
    ? refused
    : null;
}

export type SyncSendLitContactPayload = {
  schoolAccountId: string;
  ensureSubscribed?: boolean;
  /** Explicit marketing subscription the contact must end up with. */
  subscribed?: boolean;
  /** The full tag list the contact must end up with. */
  tags?: string[];
  /** How the subscription choice above was made; the mailing service keeps
   * it in the contact's consent history. */
  consent?: MarketingConsent;
  reason?: string;
};

/** The subscription a contact sync asks for, or undefined when it asks for none. */
export function contactSyncChoice(payload: Record<string, unknown>): boolean | undefined {
  if (typeof payload.subscribed === "boolean") return payload.subscribed;
  return payload.ensureSubscribed === true ? true : undefined;
}

export function mergeContactSyncPayload(
  existing: Record<string, unknown>,
  input: {
    schoolAccountId: string;
    ensureSubscribed?: boolean;
    subscribed?: boolean;
    tags?: string[];
    consent?: MarketingConsent;
    reason?: string;
  },
): Record<string, unknown> {
  const next: Record<string, unknown> = {
    ...existing,
    schoolAccountId: input.schoolAccountId,
    reason: input.reason ?? existing.reason,
  };
  // The consent travels with the choice it describes: the latest choice's.
  if (input.consent) next.consent = input.consent;
  else if (typeof input.subscribed === "boolean") delete next.consent;
  // A tag list replaces the whole list, so the latest one wins. A sync
  // without one keeps the list already waiting.
  if (input.tags) next.tags = input.tags;
  if (typeof input.subscribed === "boolean") {
    // The latest explicit choice wins over earlier queued intents.
    next.subscribed = input.subscribed;
    next.ensureSubscribed = input.subscribed;
  } else {
    next.ensureSubscribed = Boolean(
      existing.ensureSubscribed || input.ensureSubscribed,
    );
    if (input.ensureSubscribed && existing.subscribed === false) {
      next.subscribed = true;
    }
  }
  return next;
}

export type EraseSendLitContactPayload = {
  schoolAccountId: string;
  sendlitContactId?: string;
};

/**
 * Coalescing outbox enqueue helper for SendLit contact sync.
 * If a pending job for the same contact already exists, increments revision
 * and merges the requested subscription intent (an explicit `subscribed`
 * wins over `ensureSubscribed`).
 */
export async function queueSendLitContactSync(
  db: AppDb,
  input: {
    schoolId: string;
    schoolAccountId: string;
    ensureSubscribed?: boolean;
    subscribed?: boolean;
    tags?: string[];
    consent?: MarketingConsent;
    reason?: string;
    clock: Clock;
  },
): Promise<void> {
  const now = input.clock.now();
  const jobs = schema.integrationOutboxJobs;
  // The waiting sync can be claimed by a worker, or changed by another request,
  // between reading and updating it. Then this starts over: a change written to
  // a sync that is already running would never be sent.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const [existing] = await db
      .select({ id: jobs.id, revision: jobs.revision, payload: jobs.payload })
      .from(jobs)
      .where(
        and(
          eq(jobs.schoolId, input.schoolId),
          eq(jobs.provider, "sendlit"),
          eq(jobs.type, "sync_sendlit_contact"),
          eq(jobs.status, "pending"),
          sql`(${jobs.payload}->>'schoolAccountId') = ${input.schoolAccountId}`,
        ),
      )
      .limit(1);
    const saved = existing
      ? await db
          .update(jobs)
          .set({
            revision: existing.revision + 1,
            payload: mergeContactSyncPayload(existing.payload ?? {}, input),
            nextAttemptAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(jobs.id, existing.id),
              eq(jobs.status, "pending"),
              eq(jobs.revision, existing.revision),
            ),
          )
          .returning({ id: jobs.id })
      : await db
          .insert(jobs)
          .values({
            id: uuidv7(input.clock),
            schoolId: input.schoolId,
            provider: "sendlit",
            type: "sync_sendlit_contact",
            payload: {
              schoolAccountId: input.schoolAccountId,
              ensureSubscribed: input.ensureSubscribed,
              ...(typeof input.subscribed === "boolean"
                ? { subscribed: input.subscribed }
                : {}),
              ...(input.tags ? { tags: input.tags } : {}),
              ...(input.consent ? { consent: input.consent } : {}),
              reason: input.reason,
            },
            status: "pending",
            attempts: 0,
            revision: 1,
            nextAttemptAt: now,
            createdAt: now,
            updatedAt: now,
          })
          // A failed insert would abort the transaction this runs in, so the
          // conflict with another request's sync is skipped, not thrown.
          .onConflictDoNothing()
          .returning({ id: jobs.id });
    if (saved.length > 0) return;
  }
  throw new Error("contact_sync_not_queued");
}

/**
 * Takes tags or a subscription choice out of a contact's unfinished sync.
 * Called once newer ones reached the mailing service directly, so a retried
 * sync can't undo them, least of all by subscribing someone who opted out.
 */
async function dropReplacedContactChanges(
  db: AppDb,
  schoolId: string,
  schoolAccountId: string,
  replaced: { tags: boolean; subscription: boolean },
): Promise<void> {
  const keys = [
    ...(replaced.tags ? ["tags"] : []),
    ...(replaced.subscription ? ["subscribed", "ensureSubscribed", "consent"] : []),
  ];
  if (keys.length === 0) return;
  let payload = sql`${schema.integrationOutboxJobs.payload}`;
  for (const key of keys) payload = sql`${payload} - ${key}::text`;
  await db
    .update(schema.integrationOutboxJobs)
    .set({ payload })
    .where(
      and(
        eq(schema.integrationOutboxJobs.schoolId, schoolId),
        eq(schema.integrationOutboxJobs.provider, "sendlit"),
        eq(schema.integrationOutboxJobs.type, "sync_sendlit_contact"),
        // A running one too: it goes back in the queue if it fails.
        inArray(schema.integrationOutboxJobs.status, ["pending", "processing"]),
        sql`(${schema.integrationOutboxJobs.payload}->>'schoolAccountId') = ${schoolAccountId}`,
      ),
    );
}

/**
 * Enqueue outbox job to erase contact from SendLit and purge CourseLit record.
 */
export async function queueSendLitContactErase(
  db: AppDb,
  input: {
    schoolId: string;
    schoolAccountId: string;
    sendlitContactId?: string | null;
    clock: Clock;
  },
): Promise<void> {
  const now = input.clock.now();
  // Cancel any pending sync jobs for this account
  await db
    .update(schema.integrationOutboxJobs)
    .set({
      status: "failed",
      lastError: "contact_erased",
      updatedAt: now,
    })
    .where(
      and(
        eq(schema.integrationOutboxJobs.schoolId, input.schoolId),
        eq(schema.integrationOutboxJobs.provider, "sendlit"),
        eq(schema.integrationOutboxJobs.type, "sync_sendlit_contact"),
        eq(schema.integrationOutboxJobs.status, "pending"),
        sql`(${schema.integrationOutboxJobs.payload}->>'schoolAccountId') = ${input.schoolAccountId}`,
      ),
    );

  await db.insert(schema.integrationOutboxJobs).values({
    id: uuidv7(input.clock),
    schoolId: input.schoolId,
    provider: "sendlit",
    type: "erase_sendlit_contact",
    payload: {
      schoolAccountId: input.schoolAccountId,
      sendlitContactId: input.sendlitContactId ?? undefined,
    },
    status: "pending",
    attempts: 0,
    revision: 1,
    nextAttemptAt: now,
    createdAt: now,
    updatedAt: now,
  });
}

/**
 * Helper to fetch SendLit team API key for a school.
 */
export async function getSendLitTeamApiKey(
  db: AppDb,
  schoolId: string,
): Promise<string | null> {
  const [integration] = await db
    .select()
    .from(schema.schoolIntegrations)
    .where(
      and(
        eq(schema.schoolIntegrations.schoolId, schoolId),
        eq(schema.schoolIntegrations.provider, "sendlit"),
        eq(schema.schoolIntegrations.status, "ready"),
      ),
    )
    .limit(1);
  if (!integration?.encryptedTeamKey) return null;
  try {
    return decryptIntegrationSecret(integration.encryptedTeamKey);
  } catch {
    return null;
  }
}

function toContactDto(
  account: typeof schema.schoolAccounts.$inferSelect,
  publicSchoolId: string,
  marketing: { subscribed: boolean; tags: string[] } = { subscribed: false, tags: [] },
): Contact {
  return {
    id: account.publicId,
    schoolId: publicSchoolId,
    email: account.email,
    name: account.displayName,
    bio: account.bio,
    avatar: account.avatar ?? null,
    status: account.status as "active" | "deactivated" | "deletion_pending",
    registrationStatus: account.learnerRegisteredAt ? "registered" : "newsletter_only",
    createdAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString(),
    lastActiveAt: account.lastActiveAt ? account.lastActiveAt.toISOString() : null,
    deletionRequestedAt: account.deletionRequestedAt
      ? account.deletionRequestedAt.toISOString()
      : null,
    marketing,
  };
}

/**
 * A signed-in learner ticked the optional marketing box at checkout. Signing
 * in already proved they own the address, so, like the email updates switch
 * on their profile, no double opt-in confirmation is sent: the contact is
 * subscribed with the consent they gave (source, wording, IP, browser). The
 * change is queued so the mailing service never slows down or blocks a
 * purchase. An unticked box is not a choice and changes nothing, so it never
 * unsubscribes someone who opted in before.
 */
export async function recordCheckoutMarketingConsent(
  db: AppDb,
  input: {
    schoolId: string;
    schoolAccountId: string;
    marketingConsent?: boolean;
    consent: MarketingConsent;
    clock: Clock;
  },
): Promise<{ queued: boolean }> {
  if (input.marketingConsent !== true) return { queued: false };
  await queueSendLitContactSync(db, {
    schoolId: input.schoolId,
    schoolAccountId: input.schoolAccountId,
    subscribed: true,
    consent: input.consent,
    reason: "checkout.marketing_consent",
    clock: input.clock,
  });
  await recordSubscribedActivity(
    db,
    input.schoolId,
    input.schoolAccountId,
    input.clock,
  );
  return { queued: true };
}

/**
 * Whether a subscription is new for the overview's Subscribers count: the
 * contact's latest subscribe or unsubscribe activity, if any, isn't a
 * subscribe. A repeat buyer who ticks the box again isn't counted twice.
 */
export function isNewSubscription(lastSubscriptionActivity: string | null): boolean {
  return lastSubscriptionActivity !== ActivityType.NEWSLETTER_SUBSCRIBED;
}

/**
 * Records that a contact subscribed, as a newsletter signup does, so a buyer
 * who opts in at checkout counts towards Subscribers on the overview (#1113).
 */
async function recordSubscribedActivity(
  db: AppDb,
  schoolId: string,
  schoolAccountId: string,
  clock: Clock,
): Promise<void> {
  const [account] = await db
    .select({
      publicId: schema.schoolAccounts.publicId,
      email: schema.schoolAccounts.email,
    })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.id, schoolAccountId),
        eq(schema.schoolAccounts.schoolId, schoolId),
      ),
    )
    .limit(1);
  if (!account) return;
  const [last] = await db
    .select({ type: schema.activities.type })
    .from(schema.activities)
    .where(
      and(
        eq(schema.activities.schoolId, schoolId),
        eq(schema.activities.entityId, account.publicId),
        inArray(schema.activities.type, [
          ActivityType.NEWSLETTER_SUBSCRIBED,
          ActivityType.NEWSLETTER_UNSUBSCRIBED,
        ]),
      ),
    )
    .orderBy(desc(schema.activities.createdAt))
    .limit(1);
  if (!isNewSubscription(last?.type ?? null)) return;
  await recordActivity(
    db,
    {
      schoolId,
      actorId: account.publicId,
      type: ActivityType.NEWSLETTER_SUBSCRIBED,
      entityId: account.publicId,
      metadata: { email: account.email },
    },
    clock,
  );
}

/**
 * Public newsletter signup. Finds or creates canonical user identity and
 * school account (with learnerRegisteredAt = null) and activates the contact.
 * Without double opt-in it enqueues sync with ensureSubscribed = true and
 * records the subscription. With double opt-in the school's SendLit signup
 * form emails a confirmation link and subscribes the contact once it is
 * clicked; nothing is synced until then, since syncing would subscribe them.
 */
export async function subscribeNewsletter(
  db: AppDb,
  input: {
    schoolId: string;
    email: string;
    name?: string;
    /** What the person saw and where; defaults to a bare newsletter signup. */
    consent?: MarketingConsent;
    clock: Clock;
    sendlitConfig?: SendLitConfig;
  },
): Promise<
  | {
      ok: true;
      value: { id: string; email: string; status: "subscribed" | "confirmation_sent" };
    }
  | { ok: false; error: PlatformError }
> {
  const email = normalizeEmail(input.email);
  const now = input.clock.now();

  let confirmationForm: Awaited<ReturnType<typeof newsletterConfirmationForm>>;
  try {
    confirmationForm = await newsletterConfirmationForm(db, input.schoolId);
  } catch (error) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: {
          reason:
            "Newsletter signups are unavailable right now. Please try again later.",
        },
        cause: error,
      }),
    };
  }
  if (confirmationForm) {
    const [pending] = await db
      .select({ status: schema.schoolAccounts.status })
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, input.schoolId),
          eq(schema.schoolAccounts.email, email),
        ),
      )
      .limit(1);
    if (pending?.status === "deletion_pending") {
      return { ok: false, error: createPlatformError("validation_failed") };
    }
    const sent = await sendNewsletterConfirmation(
      confirmationForm,
      {
        email,
        name: input.name?.trim() || undefined,
        consent: input.consent ?? {
          source: MarketingConsentSource.NEWSLETTER_SIGNUP,
          actor: "contact",
        },
      },
      input.sendlitConfig,
    );
    if (!sent.ok) return sent;
  }

  // Find or create global user
  let user = (
    await db.select().from(schema.user).where(eq(schema.user.email, email)).limit(1)
  )[0];
  if (!user) {
    const created = await db
      .insert(schema.user)
      .values({
        id: uuidv7(input.clock),
        name: input.name?.trim() || email.split("@", 1)[0] || "Subscriber",
        email,
        emailVerified: false,
        createdAt: now,
        updatedAt: now,
      })
      // A double-submitted form signs the same person up twice at once: the
      // later request carries on with the row the first one made.
      .onConflictDoNothing()
      .returning();
    user =
      created[0] ??
      (
        await db.select().from(schema.user).where(eq(schema.user.email, email)).limit(1)
      )[0];
    if (!user) return { ok: false, error: createPlatformError("internal_error") };
  }

  // Find existing school account
  const findAccount = async () =>
    (
      await db
        .select()
        .from(schema.schoolAccounts)
        .where(
          and(
            eq(schema.schoolAccounts.schoolId, input.schoolId),
            eq(schema.schoolAccounts.email, email),
          ),
        )
        .limit(1)
    )[0];
  let account = await findAccount();

  let newlyCreated = false;
  if (account) {
    if (account.status === "deletion_pending") {
      return { ok: false, error: createPlatformError("validation_failed") };
    }
    // Set contactActivatedAt if null
    if (!account.contactActivatedAt) {
      const updated = await db
        .update(schema.schoolAccounts)
        .set({
          contactActivatedAt: now,
          updatedAt: now,
        })
        .where(eq(schema.schoolAccounts.id, account.id))
        .returning();
      account = updated[0];
    }
  } else {
    const publicId = createPublicId(CONTACT_PUBLIC_ID_PREFIX, input.clock);
    const created = await db
      .insert(schema.schoolAccounts)
      .values({
        id: uuidv7(input.clock),
        publicId,
        schoolId: input.schoolId,
        userId: user.id,
        email,
        displayName: input.name?.trim() || email.split("@", 1)[0] || "Subscriber",
        bio: "",
        avatar: null,
        status: "active",
        learnerRegisteredAt: null,
        contactActivatedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();
    newlyCreated = created.length > 0;
    account = created[0] ?? (await findAccount());
    if (!account) return { ok: false, error: createPlatformError("internal_error") };
  }

  if (!confirmationForm) {
    // Enqueue idempotent contact sync with ensureSubscribed: true
    await queueSendLitContactSync(db, {
      schoolId: input.schoolId,
      schoolAccountId: account.id,
      ensureSubscribed: true,
      consent: input.consent ?? {
        source: MarketingConsentSource.NEWSLETTER_SIGNUP,
        actor: "contact",
      },
      reason: "newsletter_signup",
      clock: input.clock,
    });
  }

  if (newlyCreated) {
    await recordActivity(
      db,
      {
        schoolId: input.schoolId,
        actorId: account.publicId,
        type: ActivityType.USER_CREATED,
        entityId: account.publicId,
        metadata: { email: account.email },
      },
      input.clock,
    );
  }

  if (confirmationForm) {
    return {
      ok: true,
      value: {
        id: account.publicId,
        email: account.email,
        status: "confirmation_sent",
      },
    };
  }

  await recordActivity(
    db,
    {
      schoolId: input.schoolId,
      actorId: account.publicId,
      type: ActivityType.NEWSLETTER_SUBSCRIBED,
      entityId: account.publicId,
      metadata: { email: account.email },
    },
    input.clock,
  );

  return {
    ok: true,
    value: { id: account.publicId, email: account.email, status: "subscribed" },
  };
}

/** The longest contact tag, and the most tags on a contact: an import's limits. */
const MAX_CONTACT_TAG_LENGTH = 100;
const MAX_CONTACT_TAGS = 100;

/** Tags a contact may be given: none empty, too long or too many. */
export function contactTagsAreValid(tags: readonly string[] | undefined): boolean {
  if (!tags) return true;
  return (
    tags.length <= MAX_CONTACT_TAGS &&
    tags.every((tag) => tag.trim() !== "" && tag.length <= MAX_CONTACT_TAG_LENGTH)
  );
}

/** Whether a page of contacts can be read: the rows before it can be counted. */
export function contactPageIsValid(query: { page: number; rowsPerPage: number }): boolean {
  return (
    query.page >= 1 &&
    query.rowsPerPage >= 1 &&
    query.rowsPerPage <= 100 &&
    Number.isInteger(query.page) &&
    Number.isInteger(query.rowsPerPage) &&
    Number.isSafeInteger(query.page * query.rowsPerPage)
  );
}

/**
 * A contact list filter from the query string in the mailing service's
 * format. Null when it can't be read, `undefined` when it filters nothing.
 */
function readContactFilterQuery(filter: string | undefined): string | null | undefined {
  if (!filter) return undefined;
  try {
    const parsed = contactFilterSetSchema.parse(JSON.parse(filter));
    if (parsed.filters.length === 0) return undefined;
    return JSON.stringify(toSendLitFilter(parsed));
  } catch {
    return null;
  }
}

/**
 * List contacts for a school. During a mailing service outage CourseLit's own
 * database answers, but only for a list without a segment or filter: those
 * can't be applied here, and leaving them out would return everyone.
 */
export async function listContacts(
  db: AppDb,
  ctx: AdminContactContext,
  query: {
    q?: string;
    segmentId?: string;
    filter?: string;
    page: number;
    rowsPerPage: number;
  },
  clock: Clock,
  options: { config?: SendLitConfig } = {},
): Promise<
  | { ok: true; value: { items: Contact[]; total: number } }
  | { ok: false; error: PlatformError }
> {
  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: true, value: { items: [], total: 0 } };
  }

  const wireFilterString = readContactFilterQuery(query.filter);
  if (wireFilterString === null) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  const narrowed = Boolean(query.segmentId || wireFilterString);

  const teamApiKey = await getSendLitTeamApiKey(db, schoolId);
  const cfg = options.config ?? sendLitConfig();

  // If SendLit is ready, query SendLit for filtered/segmented contacts
  if (teamApiKey && cfg.server) {
    try {
      const sendlitResult = await listSendLitContacts(
        teamApiKey,
        {
          q: query.q,
          segmentId: query.segmentId,
          filter: wireFilterString,
          // SendLit's `offset` is the 1-based page number, not a row offset.
          offset: query.page,
          rowsPerPage: query.rowsPerPage,
        },
        { config: cfg },
      );

      if (sendlitResult.items.length === 0) {
        return { ok: true, value: { items: [], total: sendlitResult.total } };
      }

      const sendlitContactIds = sendlitResult.items.map((i) => i.contactId);
      const accounts = await db
        .select()
        .from(schema.schoolAccounts)
        .where(
          and(
            eq(schema.schoolAccounts.schoolId, schoolId),
            inArray(schema.schoolAccounts.sendlitContactId, sendlitContactIds),
          ),
        );

      const accountBySendLitId = new Map(accounts.map((a) => [a.sendlitContactId, a]));
      await linkUnmappedSendLitContacts(
        db,
        schoolId,
        sendlitResult.items.filter((item) => !accountBySendLitId.has(item.contactId)),
        accountBySendLitId,
        clock,
      );

      const items: Contact[] = [];
      for (const item of sendlitResult.items) {
        const account = accountBySendLitId.get(item.contactId);
        if (account) {
          if (account.status !== "deletion_pending") {
            items.push(
              toContactDto(account, ctx.publicSchoolId, {
                subscribed: item.subscribed,
                tags: item.tags ?? [],
              }),
            );
          }
        } else {
          // Gracefully omit unmapped record, could queue diagnostic reconciliation
        }
      }

      return { ok: true, value: { items, total: sendlitResult.total } };
    } catch (err) {
      if (narrowed) {
        const status = err instanceof SendLitApiError ? err.status : undefined;
        return {
          ok: false,
          error: createPlatformError(
            status === 404 && query.segmentId
              ? "not_found"
              : status === 400
                ? "validation_failed"
                : "internal_error",
          ),
        };
      }
      // If SendLit call fails, fall back to local query
    }
  } else if (narrowed) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "email_not_ready" },
      }),
    };
  }

  // Local query fallback when SendLit is offline/not configured
  const offset = (query.page - 1) * query.rowsPerPage;
  const conditions = [
    eq(schema.schoolAccounts.schoolId, schoolId),
    sql`${schema.schoolAccounts.status} != 'deletion_pending'`,
  ];
  if (query.q) {
    const term = `%${query.q}%`;
    conditions.push(
      sql`(${schema.schoolAccounts.email} ILIKE ${term} OR ${schema.schoolAccounts.displayName} ILIKE ${term})`,
    );
  }

  const [totalRes] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(schema.schoolAccounts)
    .where(and(...conditions));
  const total = totalRes?.count ?? 0;

  const accounts = await db
    .select()
    .from(schema.schoolAccounts)
    .where(and(...conditions))
    .orderBy(desc(schema.schoolAccounts.createdAt))
    .limit(query.rowsPerPage)
    .offset(offset);

  const items = accounts.map((acc) => toContactDto(acc, ctx.publicSchoolId));
  return { ok: true, value: { items, total } };
}

/**
 * Links mailing-service contacts that CourseLit hasn't mapped yet to the
 * school account with the same email. A double opt-in newsletter signup gets
 * its account straight away, but the mailing service only creates the
 * contact once the confirmation link is clicked.
 */
async function linkUnmappedSendLitContacts(
  db: AppDb,
  schoolId: string,
  unmapped: { contactId: string; email: string }[],
  accountBySendLitId: Map<string | null, typeof schema.schoolAccounts.$inferSelect>,
  clock: Clock,
): Promise<void> {
  if (unmapped.length === 0) return;
  const byEmail = new Map(unmapped.map((item) => [normalizeEmail(item.email), item]));
  const candidates = await db
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, schoolId),
        isNull(schema.schoolAccounts.sendlitContactId),
        inArray(schema.schoolAccounts.email, [...byEmail.keys()]),
      ),
    );
  for (const account of candidates) {
    const item = byEmail.get(account.email);
    if (!item) continue;
    const [linked] = await db
      .update(schema.schoolAccounts)
      .set({ sendlitContactId: item.contactId, updatedAt: clock.now() })
      .where(
        and(
          eq(schema.schoolAccounts.id, account.id),
          isNull(schema.schoolAccounts.sendlitContactId),
        ),
      )
      .returning();
    if (linked) accountBySendLitId.set(item.contactId, linked);
  }
}

/**
 * Get single contact by publicId (prefixed cnt_...) or UUID.
 */
export async function getContact(
  db: AppDb,
  ctx: AdminContactContext,
  contactId: string,
  options: { config?: SendLitConfig } = {},
): Promise<{ ok: true; value: Contact } | { ok: false; error: PlatformError }> {
  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }

  const [account] = await db
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, schoolId),
        sql`(${schema.schoolAccounts.publicId} = ${contactId} OR ${schema.schoolAccounts.id}::text = ${contactId})`,
        sql`${schema.schoolAccounts.status} != 'deletion_pending'`,
      ),
    )
    .limit(1);

  if (!account) {
    return { ok: false, error: createPlatformError("not_found") };
  }

  const marketing = await contactMarketing(db, account, options.config);
  return { ok: true, value: toContactDto(account, ctx.publicSchoolId, marketing) };
}

/** A contact's subscription and tags, which the mailing service keeps. */
async function contactMarketing(
  db: AppDb,
  account: Pick<
    typeof schema.schoolAccounts.$inferSelect,
    "schoolId" | "sendlitContactId"
  >,
  config: SendLitConfig = sendLitConfig(),
): Promise<Contact["marketing"]> {
  if (account.sendlitContactId && config.server) {
    const teamApiKey = await getSendLitTeamApiKey(db, account.schoolId);
    if (teamApiKey) {
      try {
        const { subscribed, tags } = await getSendLitContact(
          teamApiKey,
          account.sendlitContactId,
          { config },
        );
        return { subscribed, tags: tags ?? [] };
      } catch {
        // Fall back to empty marketing
      }
    }
  }
  return { subscribed: false, tags: [] };
}

/** One mailing-service consent event as admins and exports see it. The
 * mailing service's own ids for API keys and its users stay out. */
export function toContactConsentRecord(
  event: SendLitConsentEvent,
  adminNames: ReadonlyMap<string, string> = new Map(),
): ContactConsentRecord {
  const adminId = event.actorType === "contact" ? null : event.externalActorId;
  return {
    id: event.consentEventId,
    action: event.action,
    channel: event.channel,
    source: event.source,
    wording: event.wording,
    actor:
      event.actorType === "contact"
        ? "contact"
        : event.actorType === "system"
          ? "system"
          : "app",
    adminId,
    adminName: adminId ? (adminNames.get(adminId) ?? null) : null,
    ipAddress: event.ipAddress,
    userAgent: event.userAgent,
    doubleOptIn: event.doubleOptIn,
    recordedAt: event.recordedAt,
    consentedAt: event.consentedAt,
  };
}

/** The school's current names for the admins who made consent changes. */
export async function consentAdminNames(
  db: AppDb,
  schoolId: string,
  events: SendLitConsentEvent[],
): Promise<Map<string, string>> {
  const ids = [
    ...new Set(
      events
        .filter((event) => event.actorType !== "contact" && event.externalActorId)
        .map((event) => event.externalActorId!),
    ),
  ];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      userId: schema.schoolAccounts.userId,
      name: schema.schoolAccounts.displayName,
    })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, schoolId),
        inArray(schema.schoolAccounts.userId, ids),
      ),
    );
  return new Map(rows.map((row) => [row.userId, row.name]));
}

/**
 * A contact's marketing email consent history, newest first: every opt-in,
 * opt-out and suppression the mailing service recorded, with where it came
 * from and the wording shown. Empty for a contact that never reached the
 * mailing service.
 */
export async function listContactConsent(
  db: AppDb,
  ctx: AdminContactContext,
  contactId: string,
  options: { config?: SendLitConfig } = {},
): Promise<
  | { ok: true; value: { items: ContactConsentRecord[] } }
  | { ok: false; error: PlatformError }
> {
  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }
  const [account] = await db
    .select({ sendlitContactId: schema.schoolAccounts.sendlitContactId })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, schoolId),
        sql`(${schema.schoolAccounts.publicId} = ${contactId} OR ${schema.schoolAccounts.id}::text = ${contactId})`,
        sql`${schema.schoolAccounts.status} != 'deletion_pending'`,
      ),
    )
    .limit(1);
  if (!account) {
    return { ok: false, error: createPlatformError("not_found") };
  }
  if (!account.sendlitContactId) return { ok: true, value: { items: [] } };

  const teamApiKey = await getSendLitTeamApiKey(db, schoolId);
  const cfg = options.config ?? sendLitConfig();
  if (!teamApiKey || !cfg.server) return { ok: true, value: { items: [] } };
  try {
    const events = await listSendLitContactConsent(
      teamApiKey,
      account.sendlitContactId,
      { config: cfg },
    );
    const adminNames = await consentAdminNames(db, schoolId, events);
    return {
      ok: true,
      value: {
        items: events.map((event) => toContactConsentRecord(event, adminNames)),
      },
    };
  } catch (err) {
    if (err instanceof SendLitApiError && err.status === 404) {
      return { ok: true, value: { items: [] } };
    }
    return { ok: false, error: createPlatformError("internal_error") };
  }
}

/**
 * Admin contact creation. Mirrors the legacy `POST /api/user` upsert: a new
 * email creates the canonical user identity (when missing) and a
 * newsletter-only school account, queues the mailing sync and returns 201.
 * An email the school already knows returns that contact unchanged with 200.
 */
export async function createContact(
  db: AppDb,
  ctx: AdminContactContext,
  body: CreateContactBody,
  clock: Clock,
  options: { config?: SendLitConfig } = {},
): Promise<
  | { ok: true; value: { contact: Contact; created: boolean } }
  | { ok: false; error: PlatformError }
> {
  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }

  const email = normalizeEmail(body.email);
  const findAccount = async () =>
    (
      await db
        .select()
        .from(schema.schoolAccounts)
        .where(
          and(
            eq(schema.schoolAccounts.schoolId, schoolId),
            eq(schema.schoolAccounts.email, email),
          ),
        )
        .limit(1)
    )[0];
  const alreadyKnown = async (existing: typeof schema.schoolAccounts.$inferSelect) =>
    existing.status === "deletion_pending"
      ? {
          ok: false as const,
          error: createPlatformError("conflict", {
            safeDetails: { reason: "contact_deletion_pending" },
          }),
        }
      : {
          ok: true as const,
          value: {
            contact: toContactDto(
              existing,
              ctx.publicSchoolId,
              await contactMarketing(db, existing, options.config),
            ),
            created: false,
          },
        };
  const existing = await findAccount();
  if (existing) return alreadyKnown(existing);

  const now = clock.now();
  const name = body.name?.trim() || email.split("@", 1)[0] || "Subscriber";
  const findUser = async () =>
    (
      await db.select().from(schema.user).where(eq(schema.user.email, email)).limit(1)
    )[0];
  let user = await findUser();
  if (!user) {
    const [created] = await db
      .insert(schema.user)
      .values({
        id: uuidv7(clock),
        name,
        email,
        emailVerified: false,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();
    user = created ?? (await findUser());
  }

  const [account] = await db
    .insert(schema.schoolAccounts)
    .values({
      id: uuidv7(clock),
      publicId: createPublicId(CONTACT_PUBLIC_ID_PREFIX, clock),
      schoolId,
      userId: user!.id,
      email,
      displayName: name,
      bio: "",
      avatar: null,
      status: "active",
      learnerRegisteredAt: null,
      contactActivatedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning();
  if (!account) {
    // The same contact was added twice at once: return the other request's.
    const added = await findAccount();
    return added
      ? alreadyKnown(added)
      : { ok: false, error: createPlatformError("internal_error") };
  }

  await queueSendLitContactSync(db, {
    schoolId,
    schoolAccountId: account.id,
    ensureSubscribed: body.subscribedToUpdates,
    ...(body.subscribedToUpdates
      ? { consent: adminConsent(MarketingConsentSource.ADMIN_CREATED, ctx.principalId) }
      : {}),
    reason: "admin_created",
    clock,
  });

  await recordActivity(
    db,
    {
      schoolId,
      actorId: ctx.principalId,
      type: ActivityType.USER_CREATED,
      entityId: account.publicId,
      metadata: { email: account.email, source: "admin" },
    },
    clock,
  );

  await db.insert(schema.auditEvents).values({
    id: uuidv7(clock),
    schoolId,
    actorId: ctx.principalId,
    action: "contact.created",
    resourceType: "contact",
    resourceId: account.publicId,
    requestId: ctx.requestId,
    createdAt: now,
  });

  return {
    ok: true,
    value: {
      contact: toContactDto(account, ctx.publicSchoolId, {
        subscribed: body.subscribedToUpdates,
        tags: [],
      }),
      created: true,
    },
  };
}

/** CourseLit writes the `courselit.*` custom fields itself. */
function withoutReservedFields(
  customFields: ImportContactsBody["contacts"][number]["customFields"],
): SendLitCustomFields | undefined {
  if (!customFields) return undefined;
  const kept = Object.fromEntries(
    Object.entries(customFields).filter(([key]) => !key.startsWith("courselit.")),
  );
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/**
 * When an imported person signed up on the platform they come from: the
 * signup date, else the opt-in date. The mailing service reads the same
 * columns the same way. A missing, unreadable or future date counts as the
 * day of the import.
 */
export function importedSignupDate(
  row: { createdAt?: string; optedInAt?: string },
  now: Date,
): Date {
  for (const value of [row.createdAt, row.optedInAt]) {
    if (!value?.trim()) continue;
    const date = new Date(value.trim());
    if (date.getTime() <= now.getTime()) return date;
  }
  return now;
}

/**
 * Imports up to 1000 contacts, e.g. one batch of a CSV file. The mailing
 * service imports them first, so it decides subscription status, tags,
 * consent and skipped rows; then CourseLit creates the missing school
 * accounts and links each to its mailing contact. Contacts new to CourseLit
 * get CourseLit's own custom fields in the same call, so no sync is needed.
 */
export async function importContacts(
  db: AppDb,
  ctx: AdminContactContext,
  body: ImportContactsBody,
  clock: Clock,
  options: { config?: SendLitConfig } = {},
): Promise<
  { ok: true; value: ImportContactsResult } | { ok: false; error: PlatformError }
> {
  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }
  const teamApiKey = await getSendLitTeamApiKey(db, schoolId);
  const cfg = options.config ?? sendLitConfig();
  if (!teamApiKey || !cfg.server) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "email_not_ready" },
      }),
    };
  }

  const emails = [...new Set(body.contacts.map((row) => normalizeEmail(row.email)))];
  const accounts = await db
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, schoolId),
        inArray(schema.schoolAccounts.email, emails),
      ),
    );
  const accountByEmail = new Map(accounts.map((account) => [account.email, account]));

  const now = clock.now();
  const skipped: ImportContactsResult["skipped"] = [];
  const rows: ImportContactsBody["contacts"] = [];
  for (const row of body.contacts) {
    const email = normalizeEmail(row.email);
    const account = accountByEmail.get(email);
    if (account?.status === "deletion_pending") {
      skipped.push({
        ...(row.row !== undefined && { row: row.row }),
        email,
        reason: "deletion_pending",
      });
      continue;
    }
    const customFields = withoutReservedFields(row.customFields);
    rows.push({
      ...row,
      customFields: account
        ? customFields
        : {
            ...customFields,
            [COURSELIT_PRODUCT_IDS_FIELD]: [],
            [COURSELIT_IS_COMMUNITY_MEMBER_FIELD]: false,
            [COURSELIT_PERMISSIONS_FIELD]: [],
            [COURSELIT_SIGNED_UP_FIELD]: importedSignupDate(row, now).toISOString(),
          },
    });
  }
  if (rows.length === 0) {
    return {
      ok: true,
      value: { created: 0, updated: 0, unchanged: 0, suppressed: 0, skipped },
    };
  }

  let imported: Awaited<ReturnType<typeof importSendLitContacts>>;
  try {
    imported = await importSendLitContacts(
      teamApiKey,
      {
        contacts: rows,
        tags: body.tags,
        pending: body.pending,
        source: body.source,
        consentConfirmed: body.consentConfirmed,
        consent: { source: MarketingConsentSource.ADMIN_IMPORT },
      },
      { config: cfg },
    );
  } catch (err) {
    if (err instanceof SendLitApiError && err.status === 400) {
      return {
        ok: false,
        error: createPlatformError(
          "validation_failed",
          err.detail === "consent_confirmation_required"
            ? { safeDetails: { reason: "consent_confirmation_required" } }
            : undefined,
        ),
      };
    }
    return { ok: false, error: createPlatformError("internal_error") };
  }

  // The mailing service keeps the first row for an email and skips later
  // duplicates, so the first row's name and signup date win here too.
  const rowByEmail = new Map<string, ImportContactsBody["contacts"][number]>();
  for (const row of rows) {
    const email = normalizeEmail(row.email);
    if (!rowByEmail.has(email)) rowByEmail.set(email, row);
  }
  const newContacts = imported.contacts.filter(
    (contact) => !accountByEmail.has(contact.email),
  );
  const created = await db.transaction(async (tx) => {
    for (const contact of imported.contacts) {
      const account = accountByEmail.get(contact.email);
      if (account && account.sendlitContactId !== contact.contactId) {
        await tx
          .update(schema.schoolAccounts)
          .set({
            sendlitContactId: contact.contactId,
            contactActivatedAt: account.contactActivatedAt ?? now,
            updatedAt: now,
          })
          .where(eq(schema.schoolAccounts.id, account.id));
      }
    }
    if (newContacts.length === 0) return [];

    const newEmails = newContacts.map((contact) => contact.email);
    const nameFor = (email: string) =>
      rowByEmail.get(email)?.name?.trim() || email.split("@", 1)[0] || "Subscriber";
    await tx
      .insert(schema.user)
      .values(
        newEmails.map((email) => ({
          id: uuidv7(clock),
          name: nameFor(email),
          email,
          emailVerified: false,
          createdAt: now,
          updatedAt: now,
        })),
      )
      .onConflictDoNothing({ target: schema.user.email });
    const users = await tx
      .select({ id: schema.user.id, email: schema.user.email })
      .from(schema.user)
      .where(inArray(schema.user.email, newEmails));
    const userIdByEmail = new Map(users.map((user) => [user.email, user.id]));

    return tx
      .insert(schema.schoolAccounts)
      .values(
        newContacts.map((contact) => ({
          id: uuidv7(clock),
          publicId: createPublicId(CONTACT_PUBLIC_ID_PREFIX, clock),
          schoolId,
          userId: userIdByEmail.get(contact.email)!,
          email: contact.email,
          displayName: nameFor(contact.email),
          bio: "",
          avatar: null,
          status: "active" as const,
          learnerRegisteredAt: null,
          contactActivatedAt: now,
          sendlitContactId: contact.contactId,
          // Shown as the date they joined, and what "Signed up" filters on.
          createdAt: importedSignupDate(rowByEmail.get(contact.email) ?? {}, now),
          updatedAt: now,
        })),
      )
      .onConflictDoNothing()
      .returning({
        publicId: schema.schoolAccounts.publicId,
        email: schema.schoolAccounts.email,
      });
  });

  for (const account of created) {
    await recordActivity(
      db,
      {
        schoolId,
        actorId: ctx.principalId,
        type: ActivityType.USER_CREATED,
        entityId: account.publicId,
        metadata: { email: account.email, source: "import" },
      },
      clock,
    );
  }
  await db.insert(schema.auditEvents).values({
    id: uuidv7(clock),
    schoolId,
    actorId: ctx.principalId,
    action: "contacts.imported",
    resourceType: "contact",
    resourceId: imported.importId,
    requestId: ctx.requestId,
    createdAt: now,
  });

  return {
    ok: true,
    value: {
      created: imported.created,
      updated: imported.updated,
      unchanged: imported.unchanged,
      suppressed: imported.suppressed,
      skipped: [...skipped, ...imported.skipped],
    },
  };
}

/** Whether an update changes what the learner's profile shows. */
export function changesProfile(
  account: Pick<typeof schema.schoolAccounts.$inferSelect, "displayName" | "bio" | "avatar">,
  updates: Partial<typeof schema.schoolAccounts.$inferInsert>,
): boolean {
  return (
    (updates.displayName !== undefined && updates.displayName !== account.displayName) ||
    (updates.bio !== undefined && updates.bio !== account.bio) ||
    (updates.avatar !== undefined && updates.avatar?.mediaId !== account.avatar?.mediaId)
  );
}

/**
 * Update contact core profile (name, bio, avatar, status).
 */
export async function updateContact(
  db: AppDb,
  ctx: AdminContactContext,
  contactId: string,
  body: UpdateContactBody,
  clock: Clock,
  options: { config?: SendLitConfig } = {},
): Promise<{ ok: true; value: Contact } | { ok: false; error: PlatformError }> {
  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }

  const [account] = await db
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, schoolId),
        sql`(${schema.schoolAccounts.publicId} = ${contactId} OR ${schema.schoolAccounts.id}::text = ${contactId})`,
      ),
    )
    .limit(1);

  if (!account) {
    return { ok: false, error: createPlatformError("not_found") };
  }

  if (body.status !== undefined && body.status !== account.status) {
    const refusal = await teamMemberRefusal(db, ctx, {
      schoolId,
      schoolAccountId: account.id,
      ownerReason: "cannot_deactivate_school_owner",
    });
    if (refusal) return { ok: false, error: refusal };
    if (account.userId === ctx.principalId) {
      return {
        ok: false,
        error: createPlatformError("forbidden", {
          safeDetails: { reason: "cannot_deactivate_own_account" },
        }),
      };
    }
  }

  let avatar: typeof account.avatar | undefined;
  if (body.avatar === null) avatar = null;
  else if (body.avatar && body.avatar.mediaId !== account.avatar?.mediaId) {
    avatar = await schoolAvatar(db, { schoolId, mediaId: body.avatar.mediaId });
    if (!avatar) {
      return {
        ok: false,
        error: createPlatformError("validation_failed", {
          safeDetails: { reason: "avatar_media_not_found" },
        }),
      };
    }
  }

  const now = clock.now();
  const updates: Partial<typeof schema.schoolAccounts.$inferInsert> = {
    updatedAt: now,
  };
  if (body.name !== undefined) updates.displayName = body.name.trim();
  if (body.bio !== undefined) updates.bio = body.bio.trim();
  if (avatar !== undefined) updates.avatar = avatar;
  if (body.status !== undefined) updates.status = body.status;

  const [updated] = await db
    .update(schema.schoolAccounts)
    .set(updates)
    .where(eq(schema.schoolAccounts.id, account.id))
    .returning();

  if (changesProfile(account, updates)) {
    await db.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId,
      actorId: ctx.principalId,
      action: "learner.profile_updated",
      resourceType: "learner",
      resourceId: account.publicId,
      requestId: ctx.requestId,
      createdAt: now,
    });
  }

  if (body.status !== undefined && body.status !== account.status) {
    if (body.status === "deactivated") {
      await db
        .delete(schema.schoolSessions)
        .where(eq(schema.schoolSessions.schoolAccountId, account.id));
    }
    await db.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId,
      actorId: ctx.principalId,
      action: body.status === "active" ? "learner.restored" : "learner.deactivated",
      resourceType: "learner",
      resourceId: account.publicId,
      requestId: ctx.requestId,
      createdAt: now,
    });
  }

  // If displayName changed, re-sync to SendLit
  if (body.name !== undefined && body.name.trim() !== account.displayName) {
    await queueSendLitContactSync(db, {
      schoolId,
      schoolAccountId: account.id,
      reason: "profile_updated",
      clock,
    });
  }

  const marketing = await contactMarketing(db, updated, options.config);
  return { ok: true, value: toContactDto(updated, ctx.publicSchoolId, marketing) };
}

/**
 * Update contact marketing state (subscribed, tags) in SendLit.
 */
export async function updateContactMarketing(
  db: AppDb,
  ctx: AdminContactContext,
  contactId: string,
  body: UpdateContactMarketingBody,
  clock: Clock,
  options: { config?: SendLitConfig } = {},
): Promise<
  | { ok: true; value: { subscribed: boolean; tags: string[] } }
  | { ok: false; error: PlatformError }
> {
  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }

  const [account] = await db
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, schoolId),
        sql`(${schema.schoolAccounts.publicId} = ${contactId} OR ${schema.schoolAccounts.id}::text = ${contactId})`,
      ),
    )
    .limit(1);

  if (!account) {
    return { ok: false, error: createPlatformError("not_found") };
  }

  return setContactMarketingSubscription(db, {
    schoolId,
    account,
    subscribed: body.subscribed,
    tags: body.tags,
    ...(typeof body.subscribed === "boolean"
      ? { consent: adminConsent(MarketingConsentSource.ADMIN_EDIT, ctx.principalId) }
      : {}),
    reason: "admin_marketing_updated",
    clock,
    config: options.config,
  });
}

/**
 * Applies a contact's marketing subscription (and optionally tags) to the
 * school's mailing service. Updates the remote contact directly when it is
 * already linked; otherwise queues a contact sync carrying the explicit
 * subscription and tags so the mailing service converges on them.
 */
export async function setContactMarketingSubscription(
  db: AppDb,
  input: {
    schoolId: string;
    account: Pick<typeof schema.schoolAccounts.$inferSelect, "id" | "sendlitContactId">;
    subscribed?: boolean;
    tags?: string[];
    /** How the `subscribed` choice was made, for the consent history. */
    consent?: MarketingConsent;
    reason?: string;
    clock: Clock;
    config?: SendLitConfig;
  },
): Promise<
  | { ok: true; value: { subscribed: boolean; tags: string[] } }
  | { ok: false; error: PlatformError }
> {
  const teamApiKey = await getSendLitTeamApiKey(db, input.schoolId);
  const cfg = input.config ?? sendLitConfig();

  if (teamApiKey && cfg.server && input.account.sendlitContactId) {
    try {
      const updated = await updateSendLitContact(
        teamApiKey,
        input.account.sendlitContactId,
        {
          subscribed: input.subscribed,
          tags: input.tags,
          ...(typeof input.subscribed === "boolean" && input.consent
            ? { consent: input.consent }
            : {}),
        },
        { config: cfg },
      );
      await dropReplacedContactChanges(db, input.schoolId, input.account.id, {
        tags: input.tags !== undefined,
        subscription: typeof input.subscribed === "boolean",
      });
      return {
        ok: true,
        value: {
          subscribed: updated.subscribed,
          tags: updated.tags ?? [],
        },
      };
    } catch (err) {
      if (!(err instanceof SendLitApiError && err.status === 404)) {
        return { ok: false, error: createPlatformError("internal_error") };
      }
      // The linked contact is gone; fall through and let the sync recreate it.
    }
  }

  // Not linked yet (or mailing service unavailable): queue a contact sync.
  await queueSendLitContactSync(db, {
    schoolId: input.schoolId,
    schoolAccountId: input.account.id,
    subscribed: input.subscribed,
    tags: input.tags,
    consent: input.consent,
    reason: input.reason,
    clock: input.clock,
  });

  return {
    ok: true,
    value: {
      subscribed: input.subscribed ?? false,
      tags: input.tags ?? [],
    },
  };
}

/**
 * Coordinated 2-stage deletion:
 * 1. Synchronously marks status = 'deletion_pending'
 * 2. Enqueues erase_sendlit_contact outbox job to delete from SendLit then purge CourseLit
 */
export async function deleteContact(
  db: AppDb,
  ctx: AdminContactContext,
  contactId: string,
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<
  { ok: true; value: { success: true } } | { ok: false; error: PlatformError }
> {
  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }

  const [account] = await db
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, schoolId),
        sql`(${schema.schoolAccounts.publicId} = ${contactId} OR ${schema.schoolAccounts.id}::text = ${contactId})`,
      ),
    )
    .limit(1);

  if (!account) {
    return { ok: false, error: createPlatformError("not_found") };
  }

  // The owner has to hand over the school first; other team members can only
  // be deleted by someone who may remove them from the team.
  const refusal = await teamMemberRefusal(db, ctx, {
    schoolId,
    schoolAccountId: account.id,
    ownerReason: "cannot_delete_school_owner",
  });
  if (refusal) return { ok: false, error: refusal };

  // Stop community billing at the payment provider before anything changes,
  // so a failed cancellation leaves the contact untouched.
  const communitySubscriptions = await activeCommunitySubscriptions(db, {
    schoolId,
    schoolAccountId: account.id,
  });
  const cancelled = await cancelCommunitySubscriptionsAtProvider(
    db,
    schoolId,
    communitySubscriptions,
    paymentProviderOverride,
  );
  if (!cancelled.ok) return cancelled;
  // Stop product subscriptions with the provider before changing anything,
  // so a failed cancel never leaves a deleted contact still being billed.
  const liveProductSubscriptions = await db
    .select({
      providerSubscriptionId: schema.storefrontSubscriptions.providerSubscriptionId,
      provider: schema.storefrontCheckoutAttempts.provider,
    })
    .from(schema.storefrontSubscriptions)
    .innerJoin(
      schema.storefrontCheckoutAttempts,
      eq(
        schema.storefrontCheckoutAttempts.id,
        schema.storefrontSubscriptions.checkoutId,
      ),
    )
    .where(
      and(
        eq(schema.storefrontCheckoutAttempts.schoolId, schoolId),
        eq(schema.storefrontCheckoutAttempts.schoolAccountId, account.id),
        inArray(schema.storefrontSubscriptions.status, ["active", "past_due"]),
      ),
    );
  for (const subscription of liveProductSubscriptions) {
    const provider =
      subscription.provider === "free"
        ? null
        : await getConfiguredPaymentProvider(
            db,
            schoolId,
            subscription.provider,
            paymentProviderOverride,
          );
    try {
      if (!provider?.cancelSubscription) throw new Error("provider_unavailable");
      await provider.cancelSubscription(subscription.providerSubscriptionId);
    } catch {
      return {
        ok: false,
        error: createPlatformError("conflict", {
          safeDetails: { reason: "provider_unavailable" },
        }),
      };
    }
  }

  const now = clock.now();

  // Atomically update status to deletion_pending
  await db
    .update(schema.schoolAccounts)
    .set({
      status: "deletion_pending",
      updatedAt: now,
    })
    .where(eq(schema.schoolAccounts.id, account.id));
  await db.insert(schema.auditEvents).values({
    id: uuidv7(clock),
    schoolId,
    actorId: ctx.principalId,
    action: "contact.deleted",
    resourceType: "contact",
    resourceId: account.publicId,
    requestId: ctx.requestId,
    createdAt: now,
  });

  // Revoke all active sessions linked to this school account
  await db
    .delete(schema.schoolSessions)
    .where(eq(schema.schoolSessions.schoolAccountId, account.id));

  // Cancel any active storefront subscriptions
  const storefrontCheckouts = await db
    .select({ id: schema.storefrontCheckoutAttempts.id })
    .from(schema.storefrontCheckoutAttempts)
    .where(
      and(
        eq(schema.storefrontCheckoutAttempts.schoolId, schoolId),
        eq(schema.storefrontCheckoutAttempts.schoolAccountId, account.id),
      ),
    );
  if (storefrontCheckouts.length > 0) {
    const checkoutIds = storefrontCheckouts.map((c) => c.id);
    await db
      .update(schema.storefrontSubscriptions)
      .set({
        status: "cancelled",
        cancelAt: now,
        cancelAtPeriodEnd: false,
        updatedAt: now,
      })
      .where(
        and(
          inArray(schema.storefrontSubscriptions.checkoutId, checkoutIds),
          inArray(schema.storefrontSubscriptions.status, ["active", "past_due"]),
        ),
      );
  }

  // Record the community subscriptions cancelled at the provider above
  await markCommunitySubscriptionsCancelled(db, communitySubscriptions, now);

  await queueSendLitContactErase(db, {
    schoolId,
    schoolAccountId: account.id,
    sendlitContactId: account.sendlitContactId,
    clock,
  });

  return { ok: true, value: { success: true } };
}

/**
 * Counts and previews the contacts matching `filter`, leaving out those that
 * match `options.excludeFilter`, as a broadcast or sequence does.
 */
export async function filterPreviewContacts(
  db: AppDb,
  ctx: AdminContactContext,
  filter: ContactFilterSet,
  clock: Clock,
  options: { config?: SendLitConfig; excludeFilter?: ContactFilterSet | null } = {},
): Promise<
  | {
      ok: true;
      value: { filter: ContactFilterSet; totalCount: number; contacts: Contact[] };
    }
  | { ok: false; error: PlatformError }
> {
  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }

  let wireFilter: ReturnType<typeof toSendLitFilter>;
  let wireExcludeFilter: ReturnType<typeof toSendLitFilter> | undefined;
  try {
    wireFilter = toSendLitFilter(filter);
    // An exclusion without conditions excludes nobody.
    if (options.excludeFilter?.filters.length) {
      wireExcludeFilter = toSendLitFilter(options.excludeFilter);
    }
  } catch {
    // The contract checks everything but dates, which are plain strings.
    return {
      ok: false,
      error: createPlatformError("validation_failed", {
        safeDetails: { reason: "Dates in filters must be ISO 8601, e.g. 2026-01-31." },
      }),
    };
  }

  const teamApiKey = await getSendLitTeamApiKey(db, schoolId);
  const cfg = options.config ?? sendLitConfig();

  if (!teamApiKey || !cfg.server) {
    return {
      ok: true,
      value: { filter, totalCount: 0, contacts: [] },
    };
  }

  try {
    const sendlitResult = await listSendLitContacts(
      teamApiKey,
      {
        filter: JSON.stringify(wireFilter),
        ...(wireExcludeFilter
          ? { excludeFilter: JSON.stringify(wireExcludeFilter) }
          : {}),
        rowsPerPage: 20,
      },
      { config: cfg },
    );

    if (sendlitResult.items.length === 0) {
      return {
        ok: true,
        value: { filter, totalCount: sendlitResult.total, contacts: [] },
      };
    }

    const sendlitContactIds = sendlitResult.items.map((i) => i.contactId);
    const accounts = await db
      .select()
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, schoolId),
          inArray(schema.schoolAccounts.sendlitContactId, sendlitContactIds),
          sql`${schema.schoolAccounts.status} != 'deletion_pending'`,
        ),
      );

    const accountBySendLitId = new Map(accounts.map((a) => [a.sendlitContactId, a]));
    const contacts: Contact[] = [];
    for (const item of sendlitResult.items) {
      const account = accountBySendLitId.get(item.contactId);
      if (account) {
        contacts.push(
          toContactDto(account, ctx.publicSchoolId, {
            subscribed: item.subscribed,
            tags: item.tags ?? [],
          }),
        );
      }
    }

    return {
      ok: true,
      value: { filter, totalCount: sendlitResult.total, contacts },
    };
  } catch (err) {
    return { ok: false, error: createPlatformError("internal_error") };
  }
}

/**
 * List contact segments from SendLit.
 */
export async function listContactSegments(
  db: AppDb,
  ctx: AdminContactContext,
  options: { config?: SendLitConfig } = {},
): Promise<
  | { ok: true; value: { items: ContactSegment[]; unsupportedCount: number } }
  | { ok: false; error: PlatformError }
> {
  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }

  const teamApiKey = await getSendLitTeamApiKey(db, schoolId);
  const cfg = options.config ?? sendLitConfig();

  if (!teamApiKey || !cfg.server) {
    return { ok: true, value: { items: [], unsupportedCount: 0 } };
  }

  try {
    const rawSegments = await listSendLitSegments(teamApiKey, { config: cfg });
    const items: ContactSegment[] = [];
    let unsupportedCount = 0;

    for (const seg of rawSegments.items) {
      const translated = fromSendLitFilter(seg.filter);
      if (translated.ok) {
        items.push({
          id: seg.segmentId,
          name: seg.name,
          filter: translated.value,
          createdAt: seg.createdAt,
          updatedAt: seg.updatedAt,
        });
      } else {
        unsupportedCount++;
      }
    }

    return { ok: true, value: { items, unsupportedCount } };
  } catch (err) {
    return { ok: false, error: createPlatformError("internal_error") };
  }
}

/** Why the mailing service didn't save a segment. */
function segmentSaveError(err: unknown): PlatformError {
  if (err instanceof SendLitApiError) {
    if (err.status === 404) return createPlatformError("not_found");
    if (err.status === 409) {
      return createPlatformError("conflict", {
        safeDetails: { reason: "segment_name_taken" },
      });
    }
  }
  return createPlatformError("internal_error");
}

/**
 * Create a saved contact segment in SendLit.
 */
export async function createContactSegment(
  db: AppDb,
  ctx: AdminContactContext,
  body: { name: string; filter: ContactFilterSet },
  options: { config?: SendLitConfig } = {},
): Promise<{ ok: true; value: ContactSegment } | { ok: false; error: PlatformError }> {
  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }

  const teamApiKey = await getSendLitTeamApiKey(db, schoolId);
  const cfg = options.config ?? sendLitConfig();
  if (!teamApiKey || !cfg.server) {
    return { ok: false, error: createPlatformError("internal_error") };
  }

  let wireFilter: ReturnType<typeof toSendLitFilter>;
  try {
    wireFilter = toSendLitFilter(body.filter);
  } catch {
    return { ok: false, error: createPlatformError("validation_failed") };
  }

  try {
    const created = await createSendLitSegment(
      teamApiKey,
      {
        name: body.name,
        filter: wireFilter,
      },
      { config: cfg },
    );

    return {
      ok: true,
      value: {
        id: created.segmentId,
        name: created.name,
        filter: body.filter,
        createdAt: created.createdAt,
        updatedAt: created.updatedAt,
      },
    };
  } catch (err) {
    return { ok: false, error: segmentSaveError(err) };
  }
}

/**
 * Get a saved contact segment by segmentId.
 */
export async function getContactSegment(
  db: AppDb,
  ctx: AdminContactContext,
  segmentId: string,
  options: { config?: SendLitConfig } = {},
): Promise<{ ok: true; value: ContactSegment } | { ok: false; error: PlatformError }> {
  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }

  const teamApiKey = await getSendLitTeamApiKey(db, schoolId);
  const cfg = options.config ?? sendLitConfig();
  if (!teamApiKey || !cfg.server) {
    return { ok: false, error: createPlatformError("internal_error") };
  }

  try {
    const seg = await getSendLitSegment(teamApiKey, segmentId, { config: cfg });
    const translated = fromSendLitFilter(seg.filter);
    if (!translated.ok) {
      return { ok: false, error: createPlatformError("validation_failed") };
    }

    return {
      ok: true,
      value: {
        id: seg.segmentId,
        name: seg.name,
        filter: translated.value,
        createdAt: seg.createdAt,
        updatedAt: seg.updatedAt,
      },
    };
  } catch (err) {
    if (err instanceof SendLitApiError && err.status === 404) {
      return { ok: false, error: createPlatformError("not_found") };
    }
    return { ok: false, error: createPlatformError("internal_error") };
  }
}

/**
 * Update a saved contact segment.
 */
export async function updateContactSegment(
  db: AppDb,
  ctx: AdminContactContext,
  segmentId: string,
  body: { name?: string; filter?: ContactFilterSet },
  options: { config?: SendLitConfig } = {},
): Promise<{ ok: true; value: ContactSegment } | { ok: false; error: PlatformError }> {
  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }

  const teamApiKey = await getSendLitTeamApiKey(db, schoolId);
  const cfg = options.config ?? sendLitConfig();
  if (!teamApiKey || !cfg.server) {
    return { ok: false, error: createPlatformError("internal_error") };
  }

  const updateInput: { name?: string; filter?: ReturnType<typeof toSendLitFilter> } =
    {};
  if (body.name !== undefined) updateInput.name = body.name;
  if (body.filter !== undefined) {
    try {
      updateInput.filter = toSendLitFilter(body.filter);
    } catch {
      return { ok: false, error: createPlatformError("validation_failed") };
    }
  }

  try {
    const updated = await updateSendLitSegment(teamApiKey, segmentId, updateInput, {
      config: cfg,
    });
    const translated = fromSendLitFilter(updated.filter);
    if (!translated.ok) {
      return { ok: false, error: createPlatformError("validation_failed") };
    }

    return {
      ok: true,
      value: {
        id: updated.segmentId,
        name: updated.name,
        filter: translated.value,
        createdAt: updated.createdAt,
        updatedAt: updated.updatedAt,
      },
    };
  } catch (err) {
    return { ok: false, error: segmentSaveError(err) };
  }
}

/**
 * Delete a saved contact segment.
 */
export async function deleteContactSegment(
  db: AppDb,
  ctx: AdminContactContext,
  segmentId: string,
  options: { config?: SendLitConfig } = {},
): Promise<
  { ok: true; value: { success: true } } | { ok: false; error: PlatformError }
> {
  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }

  const teamApiKey = await getSendLitTeamApiKey(db, schoolId);
  const cfg = options.config ?? sendLitConfig();
  if (!teamApiKey || !cfg.server) {
    return { ok: false, error: createPlatformError("internal_error") };
  }

  try {
    // SendLit deletes a segment that doesn't exist without an error.
    await getSendLitSegment(teamApiKey, segmentId, { config: cfg });
    await deleteSendLitSegment(teamApiKey, segmentId, { config: cfg });
    return { ok: true, value: { success: true } };
  } catch (err) {
    if (err instanceof SendLitApiError && err.status === 404) {
      return { ok: false, error: createPlatformError("not_found") };
    }
    return { ok: false, error: createPlatformError("internal_error") };
  }
}

/**
 * Get contacts belonging to a saved segment.
 */
export async function getContactSegmentMembers(
  db: AppDb,
  ctx: AdminContactContext,
  segmentId: string,
  query: { page: number; rowsPerPage: number },
  options: { config?: SendLitConfig } = {},
): Promise<
  | {
      ok: true;
      value: { segment: ContactSegment; totalCount: number; contacts: Contact[] };
    }
  | { ok: false; error: PlatformError }
> {
  const segRes = await getContactSegment(db, ctx, segmentId, options);
  if (!segRes.ok) return segRes;

  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }

  const teamApiKey = await getSendLitTeamApiKey(db, schoolId);
  const cfg = options.config ?? sendLitConfig();
  if (!teamApiKey || !cfg.server) {
    return {
      ok: true,
      value: { segment: segRes.value, totalCount: 0, contacts: [] },
    };
  }

  try {
    const sendlitResult = await listSendLitContacts(
      teamApiKey,
      {
        segmentId,
        // SendLit's `offset` is the 1-based page number, not a row offset.
        offset: query.page,
        rowsPerPage: query.rowsPerPage,
      },
      { config: cfg },
    );

    if (sendlitResult.items.length === 0) {
      return {
        ok: true,
        value: {
          segment: segRes.value,
          totalCount: sendlitResult.total,
          contacts: [],
        },
      };
    }

    const sendlitContactIds = sendlitResult.items.map((i) => i.contactId);
    const accounts = await db
      .select()
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, schoolId),
          inArray(schema.schoolAccounts.sendlitContactId, sendlitContactIds),
          sql`${schema.schoolAccounts.status} != 'deletion_pending'`,
        ),
      );

    const accountBySendLitId = new Map(accounts.map((a) => [a.sendlitContactId, a]));
    const contacts: Contact[] = [];
    for (const item of sendlitResult.items) {
      const account = accountBySendLitId.get(item.contactId);
      if (account) {
        contacts.push(
          toContactDto(account, ctx.publicSchoolId, {
            subscribed: item.subscribed,
            tags: item.tags ?? [],
          }),
        );
      }
    }

    return {
      ok: true,
      value: {
        segment: segRes.value,
        totalCount: sendlitResult.total,
        contacts,
      },
    };
  } catch (err) {
    return { ok: false, error: createPlatformError("internal_error") };
  }
}

type TagResult<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

/**
 * Resolves the school's SendLit credentials for a tag call. `null` means the
 * school has no SendLit integration configured.
 */
async function resolveTagSendLit(
  db: AppDb,
  ctx: AdminContactContext,
  options: { config?: SendLitConfig },
): Promise<
  | { ok: true; teamApiKey: string | null; cfg: SendLitConfig }
  | { ok: false; error: PlatformError }
> {
  const schoolId = getSchoolId(ctx);
  if (!schoolId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }
  const teamApiKey = await getSendLitTeamApiKey(db, schoolId);
  const cfg = options.config ?? sendLitConfig();
  return { ok: true, teamApiKey: cfg.server ? teamApiKey : null, cfg };
}

function mapTagError(err: unknown): PlatformError {
  if (err instanceof SendLitApiError) {
    if (err.status === 404) return createPlatformError("not_found");
    if (err.status === 400) {
      return createPlatformError(
        "validation_failed",
        err.detail === "tag_unchanged"
          ? { safeDetails: { reason: "tag_unchanged" } }
          : undefined,
      );
    }
  }
  return createPlatformError("internal_error");
}

/** Lists the tags carried by the school's contacts (proxied to SendLit). */
export async function listContactTags(
  db: AppDb,
  ctx: AdminContactContext,
  options: { config?: SendLitConfig } = {},
): Promise<TagResult<{ items: SendLitTagSummary[] }>> {
  const resolved = await resolveTagSendLit(db, ctx, options);
  if (!resolved.ok) return resolved;
  if (!resolved.teamApiKey) return { ok: true, value: { items: [] } };
  try {
    const result = await listSendLitTags(resolved.teamApiKey, {
      config: resolved.cfg,
    });
    return { ok: true, value: { items: result.items } };
  } catch (err) {
    return { ok: false, error: mapTagError(err) };
  }
}

/** Where a tag is used (segments, sequences, signup forms). */
export async function getContactTagReferences(
  db: AppDb,
  ctx: AdminContactContext,
  tag: string,
  options: { config?: SendLitConfig } = {},
): Promise<TagResult<SendLitTagReferences>> {
  const resolved = await resolveTagSendLit(db, ctx, options);
  if (!resolved.ok) return resolved;
  if (!resolved.teamApiKey) {
    return { ok: false, error: createPlatformError("internal_error") };
  }
  try {
    return {
      ok: true,
      value: await getSendLitTagReferences(resolved.teamApiKey, tag, {
        config: resolved.cfg,
      }),
    };
  } catch (err) {
    return { ok: false, error: mapTagError(err) };
  }
}

/** Renames a tag everywhere SendLit knows it. */
export async function renameContactTag(
  db: AppDb,
  ctx: AdminContactContext,
  tag: string,
  body: { name: string },
  options: { config?: SendLitConfig } = {},
): Promise<TagResult<SendLitRenameTagResult>> {
  const resolved = await resolveTagSendLit(db, ctx, options);
  if (!resolved.ok) return resolved;
  if (!resolved.teamApiKey) {
    return { ok: false, error: createPlatformError("internal_error") };
  }
  try {
    return {
      ok: true,
      value: await renameSendLitTag(resolved.teamApiKey, tag, body, {
        config: resolved.cfg,
      }),
    };
  } catch (err) {
    return { ok: false, error: mapTagError(err) };
  }
}

/** Removes a tag from every contact. */
export async function deleteContactTag(
  db: AppDb,
  ctx: AdminContactContext,
  tag: string,
  options: { config?: SendLitConfig } = {},
): Promise<TagResult<SendLitDeleteTagResult>> {
  const resolved = await resolveTagSendLit(db, ctx, options);
  if (!resolved.ok) return resolved;
  if (!resolved.teamApiKey) {
    return { ok: false, error: createPlatformError("internal_error") };
  }
  try {
    return {
      ok: true,
      value: await deleteSendLitTag(resolved.teamApiKey, tag, {
        config: resolved.cfg,
      }),
    };
  } catch (err) {
    return { ok: false, error: mapTagError(err) };
  }
}
