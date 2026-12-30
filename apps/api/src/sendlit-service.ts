import { isDeepStrictEqual } from "node:util";
import {
  type Clock,
  type PlatformError,
  createPlatformError,
  uuidv7,
} from "@codelitdev/platform";
import type { ContactFilterSet } from "@courselit/api-contract";
import { fromSendLitAudience, toSendLitFilter } from "./contact-filters.js";
import { releaseEmailMedia, trackEmailMedia } from "./email-media.js";
import { loadSchoolSender } from "./sendlit-sender.js";
import { withSendLitSetupLock } from "./sendlit-setup-lock.js";

export type Result<T, E = PlatformError> =
  | { ok: true; value: T }
  | { ok: false; error: E };
import { and, eq, inArray, ne } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  SendLitApiError,
  addSendLitContactTag,
  addSendLitSequenceEmail,
  createSendLitContact,
  createSendLitSegment,
  createSendLitSequence,
  createSendLitTemplate,
  deleteSendLitContact,
  deleteSendLitSegment,
  deleteSendLitSequence,
  deleteSendLitSequenceEmail,
  deleteSendLitTemplate,
  duplicateSendLitTemplate,
  getSendLitContact,
  getSendLitGeneralSettings,
  getSendLitSegment,
  getSendLitSequence,
  getSendLitSequenceStats,
  listSendLitSequenceSubscribers,
  getSendLitTemplate,
  listSendLitContacts,
  listSendLitSegments,
  listSendLitSequences,
  listSendLitSystemTemplates,
  listSendLitTemplates,
  pauseSendLitSequence,
  provisionSendLitTeam,
  publishSendLitSequenceChanges,
  removeSendLitContactTag,
  rotateSendLitTeamKey,
  sendLitConfig,
  sendSendLitSequenceEmailTest,
  startSendLitSequence,
  updateSendLitGeneralSettings,
  updateSendLitSegment,
  updateSendLitSequence,
  updateSendLitSequenceEmail,
  updateSendLitTeamQuota,
  updateSendLitTemplate,
  type SendLitConfig,
  type SendLitContact,
  type SendLitEmailTestResult,
  type SendLitGeneralSettings,
  type SendLitGeneralSettingsInput,
  type SendLitCreateSequenceInput,
  type SendLitCustomFields,
  type SendLitUpdateSequenceEmailInput,
  type SendLitUpdateSequenceInput,
  type SendLitSegment,
  type SendLitSegmentFilter,
  type SendLitSequence,
  type SendLitSequenceEmail,
  type SendLitSequenceStats,
  type SendLitSystemTemplate,
  type SendLitTemplate,
  type SendLitTemplateContent,
} from "./sendlit-client.js";
import {
  EMAIL_READINESS_MESSAGES,
  emailReadinessProblem,
  unfinishedBlockMessage,
  type EmailReadinessProblem,
} from "@courselit/api-contract/email-readiness";
import { fromSendLitTrigger, toSendLitTrigger } from "./mail-triggers.js";
import { enqueuePlanFeatureSync } from "./plan-features.js";
import type { AppDb } from "./types.js";
import {
  decryptIntegrationSecret,
  encryptIntegrationSecret,
} from "./utils/integration-secrets.js";

export type SendLitTeamAuth = {
  teamId: string;
  teamApiKey: string;
  server?: string | null;
};

const CODE_BY_STATUS: Record<number, Parameters<typeof createPlatformError>[0]> = {
  400: "validation_failed",
  401: "forbidden",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  422: "validation_failed",
  429: "rate_limited",
};

/** Raised when email is about to go out before the school has set a postal
 * address, which email providers require in every message. */
class MailingAddressRequiredError extends Error {
  constructor() {
    super("mailing_address_required");
  }
}

/** Raised when an email that is about to go out has no subject or still
 * carries the template's placeholder body. */
class EmailNotReadyError extends Error {
  constructor(
    readonly problem: EmailReadinessProblem,
    readonly emailId: string | null,
    readonly position: number | null,
  ) {
    super(`email_not_ready:${problem}`);
  }
}

/** Raised when a change to a sequence can't be saved as it was sent. */
class SequenceChangeError extends Error {}

/** Raised when an edit was saved but contacts still get the previous version. */
class ChangesNotPublishedError extends Error {
  constructor(readonly publishError: unknown) {
    super("changes_not_published");
  }
}

/** Refuses content the mail service won't store, naming the block. */
function assertBlocksFinished(content: unknown): void {
  const message = unfinishedBlockMessage(content);
  if (message) throw new SequenceChangeError(message);
}

/** Whether `order` lists every one of `ids` exactly once and nothing else. */
export function isCompleteOrder(order: readonly string[], ids: readonly string[]): boolean {
  const listed = new Set(order);
  return (
    order.length === ids.length &&
    listed.size === ids.length &&
    ids.every((id) => listed.has(id))
  );
}

const MAX_EMAIL_DELAY_HOURS = 10 * 365 * 24;

/** An email's wait in hours as the milliseconds the mailing service keeps. */
export function emailDelayInMillis(delayHours: number): number {
  if (delayHours > MAX_EMAIL_DELAY_HOURS) {
    throw new SequenceChangeError(
      `delayHours can be at most ${MAX_EMAIL_DELAY_HOURS} (10 years).`,
    );
  }
  return Math.round(delayHours * 3_600_000);
}

const MAILING_ADDRESS_REQUIRED =
  "Add your mailing address in Marketing → Settings before sending email.";

/** An email with its latest edits. SendLit keeps edits that contacts don't get
 * yet in `draft`; `hasUnpublishedChanges` still tells them apart. */
function withLatestEdits(email: SendLitSequenceEmail): SendLitSequenceEmail {
  const { draft, ...live } = email;
  return draft ? { ...live, subject: draft.subject, content: draft.content } : live;
}

/** A SendLit broadcast or sequence in CourseLit's vocabulary. */
function fromSendLitSequence(sequence: SendLitSequence): SendLitSequence {
  return fromSendLitAudience(
    fromSendLitTrigger(
      sequence.emails
        ? { ...sequence, emails: sequence.emails.map(withLatestEdits) }
        : sequence,
    ),
  );
}

/** Makes saved edits what contacts get. */
async function publishEdits(
  teamApiKey: string,
  sequenceId: string,
  emailIds: string[],
  config: SendLitConfig,
): Promise<SendLitSequence> {
  try {
    return await publishSendLitSequenceChanges(
      teamApiKey,
      sequenceId,
      { emailIds },
      { config },
    );
  } catch (error) {
    throw new ChangesNotPublishedError(error);
  }
}

// Creators see the service's own explanation for request errors, and a
// neutral message otherwise; the raw error stays in `cause` for logs.
function mapSendLitError(error: unknown): PlatformError {
  if (error instanceof MailingAddressRequiredError) {
    return createPlatformError("conflict", {
      safeDetails: { reason: MAILING_ADDRESS_REQUIRED },
      cause: error,
    });
  }
  if (error instanceof SequenceChangeError) {
    return createPlatformError("validation_failed", {
      safeDetails: { reason: error.message },
      cause: error,
    });
  }
  if (error instanceof ChangesNotPublishedError) {
    const cause = mapSendLitError(error.publishError);
    const detail =
      cause.code === "validation_failed" ? ` ${String(cause.safeDetails?.reason ?? "")}` : "";
    return createPlatformError(cause.code, {
      safeDetails: {
        reason: `Your changes are saved, but contacts still get the previous version. Try again to update it.${detail}`,
      },
      cause: error.publishError,
    });
  }
  if (error instanceof EmailNotReadyError) {
    const reason = EMAIL_READINESS_MESSAGES[error.problem];
    return createPlatformError("validation_failed", {
      safeDetails: {
        reason: error.position === null ? reason : `Email ${error.position}: ${reason}`,
        problem: error.problem,
        ...(error.emailId ? { emailId: error.emailId } : {}),
      },
      cause: error,
    });
  }
  if (
    error instanceof SendLitApiError &&
    error.status &&
    CODE_BY_STATUS[error.status]
  ) {
    return createPlatformError(CODE_BY_STATUS[error.status]!, {
      safeDetails: {
        reason: error.detail ?? "The mailing service rejected the request.",
      },
      cause: error,
    });
  }
  return createPlatformError("internal_error", {
    safeDetails: { reason: "The mailing service is unavailable. Try again shortly." },
    cause: error,
  });
}

/**
 * Ensures a SendLit team is provisioned and returns the decrypted team API key.
 * If provisioning hasn't run yet or a key needs rotation, provisions synchronously
 * and persists the encrypted key.
 */
export async function ensureSendLitTeam(
  db: AppDb,
  school: { schoolId: string; publicId: string; name: string },
  clock: Clock,
  config: SendLitConfig = sendLitConfig(),
): Promise<SendLitTeamAuth> {
  return withSendLitSetupLock(db, school.schoolId, (tx) =>
    setUpSendLitTeam(tx, school, clock, config),
  );
}

async function setUpSendLitTeam(
  db: AppDb,
  school: { schoolId: string; publicId: string; name: string },
  clock: Clock,
  config: SendLitConfig,
): Promise<SendLitTeamAuth> {
  const [existing] = await db
    .select()
    .from(schema.schoolIntegrations)
    .where(
      and(
        eq(schema.schoolIntegrations.schoolId, school.schoolId),
        eq(schema.schoolIntegrations.provider, "sendlit"),
      ),
    )
    .limit(1);

  let teamApiKey: string | null = null;
  if (existing?.encryptedTeamKey && existing.remoteTeamId) {
    try {
      teamApiKey = decryptIntegrationSecret(existing.encryptedTeamKey);
    } catch {
      // Key decryption failed; proceed to rotate
    }
  }
  const wasReady = existing?.status === "ready";
  if (wasReady && teamApiKey && existing.remoteTeamId) {
    return { teamId: existing.remoteTeamId, teamApiKey, server: existing.server };
  }

  if (!config.server || !config.provisioningApiKey) {
    throw new SendLitApiError("SendLit is not configured", 503, false);
  }

  const attemptAt = clock.now();
  let remoteTeamId = existing?.remoteTeamId ?? null;

  if (!remoteTeamId) {
    const provisioned = await provisionSendLitTeam(
      {
        externalId: school.publicId,
        name: school.name,
        sender: await loadSchoolSender(db, school),
        // Set to 0 below, before the team is used; only a positive quota is
        // accepted here (see `provisionOneSendLitSchool`).
        quota: { monthlyLimit: 1 },
      },
      { config },
    );
    remoteTeamId = provisioned.teamId;
    teamApiKey = provisioned.apiKey;
  }

  if (!teamApiKey && remoteTeamId) {
    const rotated = await rotateSendLitTeamKey(
      remoteTeamId,
      { name: "courselit-integration" },
      { config },
    );
    teamApiKey = rotated.key;
  }

  if (!teamApiKey || !remoteTeamId) {
    throw new SendLitApiError(
      "SendLit did not return a valid team API key; recovery required",
      502,
      false,
    );
  }

  // Save the team before setting it up, so a failure below keeps its key and
  // the next attempt resumes with it.
  const encryptedKey = encryptIntegrationSecret(teamApiKey);
  const status = wasReady ? "ready" : "provisioning";
  if (existing) {
    await db
      .update(schema.schoolIntegrations)
      .set({
        server: config.server,
        remoteTeamId,
        encryptedTeamKey: encryptedKey,
        status,
        lastAttemptAt: attemptAt,
        ...(wasReady ? { lastSuccessfulSyncAt: attemptAt } : {}),
        lastError: null,
        updatedAt: attemptAt,
      })
      .where(
        and(
          eq(schema.schoolIntegrations.schoolId, school.schoolId),
          eq(schema.schoolIntegrations.provider, "sendlit"),
        ),
      );
  } else {
    await db.insert(schema.schoolIntegrations).values({
      id: uuidv7(clock),
      schoolId: school.schoolId,
      provider: "sendlit",
      server: config.server,
      externalId: school.publicId,
      remoteTeamId,
      encryptedTeamKey: encryptedKey,
      status,
      lastAttemptAt: attemptAt,
      lastError: null,
      createdAt: attemptAt,
      updatedAt: attemptAt,
    });
  }

  // No marketing sends until the plan sync, queued with the ready mark, sets
  // the school's real allowance. A team already in use keeps the one it has.
  if (!wasReady) {
    await updateSendLitTeamQuota(remoteTeamId, { monthlyLimit: 0 }, { config });
  }
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as AppDb;
    if (!wasReady) {
      await tx
        .update(schema.schoolIntegrations)
        .set({
          status: "ready",
          lastSuccessfulSyncAt: clock.now(),
          updatedAt: clock.now(),
        })
        .where(
          and(
            eq(schema.schoolIntegrations.schoolId, school.schoolId),
            eq(schema.schoolIntegrations.provider, "sendlit"),
          ),
        );
      await enqueuePlanFeatureSync(tx, school.schoolId, clock);
    }
    // Mark outbox job as done if pending
    await tx
      .update(schema.integrationOutboxJobs)
      .set({ status: "done", updatedAt: clock.now(), lastError: null })
      .where(
        and(
          eq(schema.integrationOutboxJobs.schoolId, school.schoolId),
          eq(schema.integrationOutboxJobs.provider, "sendlit"),
          eq(schema.integrationOutboxJobs.type, "provision_sendlit"),
        ),
      );
  });

  return { teamId: remoteTeamId, teamApiKey, server: config.server };
}

/**
 * Resolves authenticated credentials for a school's SendLit integration.
 */
export async function getSendLitAuthForSchool(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  config: SendLitConfig = sendLitConfig(),
): Promise<Result<SendLitTeamAuth, PlatformError>> {
  const [integration] = await db
    .select()
    .from(schema.schoolIntegrations)
    .where(
      and(
        eq(schema.schoolIntegrations.schoolId, schoolId),
        eq(schema.schoolIntegrations.provider, "sendlit"),
      ),
    )
    .limit(1);

  if (
    integration?.status === "ready" &&
    integration.encryptedTeamKey &&
    integration.remoteTeamId
  ) {
    try {
      const teamApiKey = decryptIntegrationSecret(integration.encryptedTeamKey);
      return {
        ok: true,
        value: {
          teamId: integration.remoteTeamId,
          teamApiKey,
          server: integration.server,
        },
      };
    } catch {
      // Decryption failed; fall back to provisioning
    }
  }

  const [school] = await db
    .select()
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);

  if (!school) {
    return {
      ok: false,
      error: createPlatformError("not_found", {
        safeDetails: { reason: "School not found" },
      }),
    };
  }

  if (!config.server || !config.provisioningApiKey) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "Mailing service integration is not configured" },
      }),
    };
  }

  try {
    const auth = await ensureSendLitTeam(
      db,
      { schoolId: school.id, publicId: school.publicId, name: school.name },
      clock,
      config,
    );
    return { ok: true, value: auth };
  } catch (error) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: {
          reason: "The mailing service is unavailable. Try again shortly.",
        },
        cause: error,
      }),
    };
  }
}

async function withSendLitAuth<T>(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  fn: (auth: SendLitTeamAuth, config: SendLitConfig) => Promise<T>,
  configOverride?: SendLitConfig,
): Promise<Result<T, PlatformError>> {
  const cfg = configOverride ?? sendLitConfig();
  const authResult = await getSendLitAuthForSchool(db, schoolId, clock, cfg);
  if (!authResult.ok) return authResult;
  const effectiveConfig: SendLitConfig = {
    server: configOverride?.server || authResult.value.server || cfg.server,
    provisioningApiKey: configOverride?.provisioningApiKey || cfg.provisioningApiKey,
  };
  try {
    const val = await fn(authResult.value, effectiveConfig);
    return { ok: true, value: val };
  } catch (error) {
    return { ok: false, error: mapSendLitError(error) };
  }
}

// ---------------------------------------------------------------------------
// Mailing settings
// ---------------------------------------------------------------------------

export async function getMailingSettings(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  config?: SendLitConfig,
): Promise<Result<SendLitGeneralSettings, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) => getSendLitGeneralSettings(auth.teamApiKey, { config: cfg }),
    config,
  );
}

export async function updateMailingSettings(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  input: SendLitGeneralSettingsInput,
  config?: SendLitConfig,
): Promise<Result<SendLitGeneralSettings, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) =>
      updateSendLitGeneralSettings(auth.teamApiKey, input, { config: cfg }),
    config,
  );
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

export async function addTagToContact(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  contactId: string,
  tag: string,
  config?: SendLitConfig,
): Promise<Result<SendLitContact, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) =>
      addSendLitContactTag(auth.teamApiKey, contactId, tag, { config: cfg }),
    config,
  );
}

export async function removeTagFromContact(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  contactId: string,
  tag: string,
  config?: SendLitConfig,
): Promise<Result<SendLitContact, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) =>
      removeSendLitContactTag(auth.teamApiKey, contactId, tag, { config: cfg }),
    config,
  );
}

// ---------------------------------------------------------------------------
// Subscribers / Contacts
// ---------------------------------------------------------------------------

export async function listSubscribers(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  query: {
    offset?: number;
    limit?: number;
    search?: string;
    status?: string;
    filter?: string;
    cursor?: string;
  } = {},
  config?: SendLitConfig,
): Promise<Result<{ items: SendLitContact[]; total: number }, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) =>
      listSendLitContacts(
        auth.teamApiKey,
        {
          offset: query.offset,
          rowsPerPage: query.limit,
          q: query.search,
          filter: query.filter ?? query.status,
        },
        { config: cfg },
      ),
    config,
  );
}

export async function createSubscriber(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  input: {
    email: string;
    name?: string;
    tags?: string[];
    customFields?: SendLitCustomFields;
  },
  config?: SendLitConfig,
): Promise<Result<SendLitContact, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) => createSendLitContact(auth.teamApiKey, input, { config: cfg }),
    config,
  );
}

export async function getSubscriber(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  contactId: string,
  config?: SendLitConfig,
): Promise<Result<SendLitContact, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) => getSendLitContact(auth.teamApiKey, contactId, { config: cfg }),
    config,
  );
}

export async function deleteSubscriber(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  contactId: string,
  config?: SendLitConfig,
): Promise<Result<void, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) => deleteSendLitContact(auth.teamApiKey, contactId, { config: cfg }),
    config,
  );
}

// ---------------------------------------------------------------------------
// Segments
// ---------------------------------------------------------------------------

export async function listSegments(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  query: { search?: string; cursor?: string; limit?: number } = {},
  config?: SendLitConfig,
): Promise<Result<{ items: SendLitSegment[] }, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) => listSendLitSegments(auth.teamApiKey, { config: cfg }),
    config,
  );
}

export async function createSegment(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  input: { name: string; filter: SendLitSegmentFilter },
  config?: SendLitConfig,
): Promise<Result<SendLitSegment, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) => createSendLitSegment(auth.teamApiKey, input, { config: cfg }),
    config,
  );
}

export async function getSegment(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  segmentId: string,
  config?: SendLitConfig,
): Promise<Result<SendLitSegment, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) => getSendLitSegment(auth.teamApiKey, segmentId, { config: cfg }),
    config,
  );
}

export async function updateSegment(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  segmentId: string,
  input: { name?: string; filter?: SendLitSegmentFilter },
  config?: SendLitConfig,
): Promise<Result<SendLitSegment, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) =>
      updateSendLitSegment(auth.teamApiKey, segmentId, input, { config: cfg }),
    config,
  );
}

export async function deleteSegment(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  segmentId: string,
  config?: SendLitConfig,
): Promise<Result<void, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) => deleteSendLitSegment(auth.teamApiKey, segmentId, { config: cfg }),
    config,
  );
}

// ---------------------------------------------------------------------------
// Sequences & Broadcasts
// ---------------------------------------------------------------------------

/** SendLit pages broadcasts and sequences at most 50 at a time. */
const SENDLIT_SEQUENCE_PAGE_MAX = 50;

/**
 * Lists one page of broadcasts or sequences, with `total` counting every
 * match, not just this page. SendLit pages and counts on its own; it can't
 * filter by status or title, so with either filter every page is read and
 * the matches are paged here.
 */
export async function listSequences(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  query: {
    type: "broadcast" | "sequence";
    status?: string;
    search?: string;
    page?: number;
    limit?: number;
  },
  config?: SendLitConfig,
): Promise<
  Result<
    { items: SendLitSequence[]; total: number; page: number; limit: number },
    PlatformError
  >
> {
  const page = Math.max(1, Math.floor(query.page ?? 1));
  const limit = Math.min(
    SENDLIT_SEQUENCE_PAGE_MAX,
    Math.max(1, Math.floor(query.limit ?? 10)),
  );
  const search = query.search?.trim().toLowerCase();
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    async (auth, cfg) => {
      if (!query.status && !search) {
        const res = await listSendLitSequences(
          auth.teamApiKey,
          { type: query.type, offset: page, itemsPerPage: limit },
          { config: cfg },
        );
        return {
          items: res.items.map(fromSendLitSequence),
          total: res.total,
          page,
          limit,
        };
      }
      const matches: SendLitSequence[] = [];
      for (let offset = 1; ; offset += 1) {
        const res = await listSendLitSequences(
          auth.teamApiKey,
          { type: query.type, offset, itemsPerPage: SENDLIT_SEQUENCE_PAGE_MAX },
          { config: cfg },
        );
        for (const item of res.items) {
          if (query.status && item.status !== query.status) continue;
          if (search && !item.title?.toLowerCase().includes(search)) continue;
          matches.push(item);
        }
        if (
          res.items.length < SENDLIT_SEQUENCE_PAGE_MAX ||
          offset * SENDLIT_SEQUENCE_PAGE_MAX >= res.total
        ) {
          break;
        }
      }
      return {
        items: matches.slice((page - 1) * limit, page * limit).map(fromSendLitSequence),
        total: matches.length,
        page,
        limit,
      };
    },
    config,
  );
}

export async function createSequence(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  input: {
    type: "broadcast" | "sequence";
    title?: string;
    templateId?: string;
    deliverySource?: unknown;
  },
  config?: SendLitConfig,
): Promise<Result<SendLitSequence, PlatformError>> {
  const defaultTitle =
    input.type === "sequence" ? "Untitled Sequence" : "Untitled broadcast";
  const normalizedInput = {
    ...input,
    title: input.title?.trim() || defaultTitle,
    templateId: input.templateId || "system:blank",
  };
  const result = await withSendLitAuth(
    db,
    schoolId,
    clock,
    async (auth, cfg) => {
      let created = await createSendLitSequence(auth.teamApiKey, normalizedInput as SendLitCreateSequenceInput, {
        config: cfg,
      });
      if (normalizedInput.title && created.title !== normalizedInput.title) {
        try {
          const updated = await updateSendLitSequence(
            auth.teamApiKey,
            created.sequenceId,
            { title: normalizedInput.title },
            { config: cfg },
          );
          created = { ...created, ...updated, title: normalizedInput.title };
        } catch {
          created.title = normalizedInput.title;
        }
      }
      // If SendLit does not create an initial email, create one so the editor and broadcast have an email
      if (!created.emails || created.emails.length === 0) {
        try {
          const email = await addSendLitSequenceEmail(
            auth.teamApiKey,
            created.sequenceId,
            {
              subject: normalizedInput.title || defaultTitle,
              templateId: normalizedInput.templateId,
              delayHours: 0,
            },
            { config: cfg },
          );
          created.emails = [email];
        } catch {
          // Non-fatal if SendLit handles emails separately
        }
      }
      return fromSendLitSequence(created);
    },
    config,
  );
  if (result.ok) {
    const { sequenceId, emails } = result.value;
    for (const email of emails ?? []) {
      await trackEmailMedia(
        db,
        schoolId,
        { id: email.emailId, sequenceId, content: email.content },
        clock,
      );
    }
  }
  return result;
}

export async function getSequence(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  sequenceId: string,
  config?: SendLitConfig,
): Promise<Result<SendLitSequence, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    async (auth, cfg) =>
      fromSendLitSequence(
        await getSendLitSequence(auth.teamApiKey, sequenceId, { config: cfg }),
      ),
    config,
  );
}

export async function updateSequence(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  sequenceId: string,
  input: {
    title?: string;
    triggerType?: string | null;
    triggerData?: string | null;
    triggerFilter?: unknown;
    filter?: ContactFilterSet;
    excludeFilter?: ContactFilterSet | null;
    emailsOrder?: string[];
    viewInBrowser?: boolean;
  },
  config?: SendLitConfig,
): Promise<Result<SendLitSequence, PlatformError>> {
  let audience: { filter?: SendLitSegmentFilter; excludeFilter?: SendLitSegmentFilter | null };
  try {
    audience = {
      ...(input.filter ? { filter: toSendLitFilter(input.filter) } : {}),
      ...(input.excludeFilter !== undefined
        ? { excludeFilter: input.excludeFilter && toSendLitFilter(input.excludeFilter) }
        : {}),
    };
  } catch (error) {
    // The contract checks everything but dates, which are plain strings.
    return {
      ok: false,
      error: createPlatformError("validation_failed", {
        safeDetails: {
          reason: "Dates in audience filters must be ISO 8601, e.g. 2026-01-31.",
        },
        cause: error,
      }),
    };
  }
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    async (auth, cfg) => {
      if (input.emailsOrder) {
        // A sequence with a wrong order runs without sending anything.
        const sequence = await getSendLitSequence(auth.teamApiKey, sequenceId, {
          config: cfg,
        });
        const emailIds = (sequence.emails ?? []).map((email) => email.emailId);
        if (!isCompleteOrder(input.emailsOrder, emailIds)) {
          throw new SequenceChangeError(
            "emailsOrder must list every email of the sequence exactly once. Reload it to see its current emails.",
          );
        }
      }
      const updated = await updateSendLitSequence(
        auth.teamApiKey,
        sequenceId,
        toSendLitTrigger({ ...input, ...audience }) as SendLitUpdateSequenceInput,
        {
          config: cfg,
        },
      );
      // A broadcast's title is its subject, which is an edit to its email.
      const drafted = updated.emails?.filter((email) => email.draft) ?? [];
      if (
        input.title === undefined ||
        updated.type !== "broadcast" ||
        updated.status !== "active" ||
        drafted.length === 0
      ) {
        return fromSendLitSequence(updated);
      }
      assertSequenceEmailsReady({ type: "broadcast", emails: drafted.map(withLatestEdits) });
      return fromSendLitSequence(
        await publishEdits(
          auth.teamApiKey,
          sequenceId,
          drafted.map((email) => email.emailId),
          cfg,
        ),
      );
    },
    config,
  );
}

export async function deleteSequence(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  sequenceId: string,
  config?: SendLitConfig,
): Promise<Result<void, PlatformError>> {
  const result = await withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) => deleteSendLitSequence(auth.teamApiKey, sequenceId, { config: cfg }),
    config,
  );
  if (result.ok) await releaseEmailMedia(db, schoolId, sequenceId);
  return result;
}

export async function addSequenceEmail(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  sequenceId: string,
  input: { subject: string; templateId: string; delayHours?: number },
  config?: SendLitConfig,
): Promise<Result<SendLitSequenceEmail, PlatformError>> {
  const result = await withSendLitAuth(
    db,
    schoolId,
    clock,
    async (auth, cfg) => {
      const { delayHours, ...email } = input;
      return withLatestEdits(
        await addSendLitSequenceEmail(
          auth.teamApiKey,
          sequenceId,
          {
            ...email,
            ...(delayHours !== undefined
              ? { delayInMillis: emailDelayInMillis(delayHours) }
              : {}),
          },
          { config: cfg },
        ),
      );
    },
    config,
  );
  if (result.ok) {
    const { emailId: id, content } = result.value;
    await trackEmailMedia(db, schoolId, { id, sequenceId, content }, clock);
  }
  return result;
}

/**
 * Refuses to change a sequence that is being sent. API keys can't start a
 * sequence, so they can't change what a running one sends either; drafts and
 * paused sequences stay editable.
 */
export async function runningSequenceRefusal(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  sequenceId: string,
  config?: SendLitConfig,
): Promise<PlatformError | null> {
  const sequence = await getSequence(db, schoolId, clock, sequenceId, config);
  if (!sequence.ok) return sequence.error;
  return sequence.value.status === "active"
    ? createPlatformError("conflict", {
        safeDetails: {
          reason: "This sequence is running. Pause it before changing it with an API key.",
        },
      })
    : null;
}

export async function updateSequenceEmail(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  sequenceId: string,
  emailId: string,
  input: {
    subject?: string;
    templateId?: string;
    delayHours?: number;
    delayInMillis?: number;
    content?: unknown;
    published?: boolean;
  },
  config?: SendLitConfig,
): Promise<Result<SendLitSequenceEmail, PlatformError>> {
  const result = await withSendLitAuth(
    db,
    schoolId,
    clock,
    async (auth, cfg) => {
      assertBlocksFinished(input.content);
      const { delayHours, ...change } = input;
      const update = { ...change };
      // `delayInMillis` wins when both are sent, as it does for a new email.
      const setsDelay = delayHours !== undefined && input.delayInMillis === undefined;
      if (setsDelay) update.delayInMillis = emailDelayInMillis(delayHours);
      // Saving or publishing an email makes its edits live in a running sequence.
      const goesLive =
        input.subject !== undefined || input.content !== undefined || input.published === true;
      const sequence =
        setsDelay || goesLive
          ? await getSendLitSequence(auth.teamApiKey, sequenceId, { config: cfg })
          : null;
      if (setsDelay && sequence?.type === "broadcast") {
        // A broadcast keeps the time it goes out in the same field.
        throw new SequenceChangeError(
          "delayHours is for the emails of a sequence. A broadcast has a send time instead.",
        );
      }
      const existing = sequence?.emails?.find((item) => item.emailId === emailId);
      const running = goesLive && sequence?.status === "active";
      // A published email of a running sequence is sent as saved, so it has to
      // be ready. Unpublished ones may stay rough, and one whose text isn't
      // changing isn't rechecked, so its delay can always be changed.
      if (running && existing && (input.published ?? existing.published)) {
        const current = withLatestEdits(existing);
        const next = {
          subject: input.subject ?? current.subject,
          content: input.content ?? current.content,
        };
        const live = { subject: existing.subject, content: existing.content };
        if (!existing.published || !isDeepStrictEqual(next, live)) {
          const problem = emailReadinessProblem(next);
          if (problem) throw new EmailNotReadyError(problem, emailId, null);
        }
      }
      const save = (fields: typeof update) =>
        updateSendLitSequenceEmail(
          auth.teamApiKey,
          sequenceId,
          emailId,
          fields as SendLitUpdateSequenceEmailInput,
          { config: cfg },
        );
      if (!running) return withLatestEdits(await save(update));
      // Turned on last: were its new text not published, contacts would get
      // the text it had before.
      const { published: _published, ...rest } = update;
      const turnsOn = input.published === true && existing?.published === false;
      let saved =
        turnsOn && Object.keys(rest).length === 0
          ? existing
          : await save(turnsOn ? rest : update);
      if (saved.draft) {
        const sequenceNow = await publishEdits(auth.teamApiKey, sequenceId, [emailId], cfg);
        saved = sequenceNow.emails.find((item) => item.emailId === emailId) ?? saved;
      }
      return withLatestEdits(turnsOn ? await save({ published: true }) : saved);
    },
    config,
  );
  if (result.ok) {
    const { emailId: id, content } = result.value;
    await trackEmailMedia(db, schoolId, { id, sequenceId, content }, clock);
  }
  return result;
}

export async function deleteSequenceEmail(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  sequenceId: string,
  emailId: string,
  config?: SendLitConfig,
): Promise<Result<void, PlatformError>> {
  const result = await withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) =>
      deleteSendLitSequenceEmail(auth.teamApiKey, sequenceId, emailId, { config: cfg }),
    config,
  );
  if (result.ok) await releaseEmailMedia(db, schoolId, emailId);
  return result;
}

export async function sendSequenceEmailTest(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  sequenceId: string,
  emailId: string,
  input: { to: string[] },
  config?: SendLitConfig,
): Promise<Result<SendLitEmailTestResult, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) =>
      sendSendLitSequenceEmailTest(auth.teamApiKey, sequenceId, emailId, input, {
        config: cfg,
      }),
    config,
  );
}

/**
 * Refuses to start a sequence whose emails would go out unedited. A broadcast
 * is its one email, so that email must be ready; in a sequence only published
 * emails are sent, so drafts may still be placeholders.
 */
export function assertSequenceEmailsReady(sequence: {
  type: string;
  emails?: { emailId?: string; subject: string; content: unknown; published: boolean }[];
}): void {
  const emails = sequence.emails ?? [];
  if (sequence.type === "broadcast" && emails.length === 0) {
    throw new EmailNotReadyError("body_empty", null, null);
  }
  emails.forEach((email, index) => {
    if (sequence.type === "sequence" && !email.published) return;
    const problem = emailReadinessProblem(email);
    if (problem) {
      throw new EmailNotReadyError(
        problem,
        email.emailId || null,
        sequence.type === "sequence" ? index + 1 : null,
      );
    }
  });
}

export async function startSequence(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  sequenceId: string,
  config?: SendLitConfig,
): Promise<Result<SendLitSequence, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    async (auth, cfg) => {
      const settings = await getSendLitGeneralSettings(auth.teamApiKey, {
        config: cfg,
      });
      if (!settings.postalAddress) throw new MailingAddressRequiredError();
      const sequence = await getSendLitSequence(auth.teamApiKey, sequenceId, { config: cfg });
      assertSequenceEmailsReady({
        type: sequence.type,
        emails: sequence.emails?.map(withLatestEdits),
      });
      // Starting sends the published version, so edits still kept as a draft
      // from when it last ran have to be published first.
      const drafted = sequence.emails?.filter((email) => email.draft) ?? [];
      if (drafted.length > 0) {
        await publishEdits(
          auth.teamApiKey,
          sequenceId,
          drafted.map((email) => email.emailId),
          cfg,
        );
      }
      return fromSendLitSequence(
        await startSendLitSequence(auth.teamApiKey, sequenceId, { config: cfg }),
      );
    },
    config,
  );
}

export async function pauseSequence(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  sequenceId: string,
  config?: SendLitConfig,
): Promise<Result<SendLitSequence, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    async (auth, cfg) =>
      fromSendLitSequence(
        await pauseSendLitSequence(auth.teamApiKey, sequenceId, { config: cfg }),
      ),
    config,
  );
}

export async function getSequenceStats(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  sequenceId: string,
  config?: SendLitConfig,
): Promise<Result<SendLitSequenceStats, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) =>
      getSendLitSequenceStats(auth.teamApiKey, sequenceId, { config: cfg }),
    config,
  );
}

export type SequenceSubscriber = {
  /** The mailing service's id. */
  contactId: string;
  /** The id CourseLit's contact pages and API use; null when it has no such
   * contact. */
  accountId: string | null;
  email: string | null;
  name: string | null;
  subscribed: boolean | null;
};

/** The contacts who have received a sequence, a page at a time. The mailing
 * service lists them as ids, so each is resolved to a contact; one that can no
 * longer be read (deleted since) stays in its place with no email or name. */
export async function listSequenceSubscribers(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  sequenceId: string,
  query: { page?: number; limit?: number } = {},
  config?: SendLitConfig,
): Promise<
  Result<
    { items: SequenceSubscriber[]; total: number; page: number; limit: number },
    PlatformError
  >
> {
  const page = Math.max(1, Math.floor(query.page ?? 1));
  const limit = Math.min(100, Math.max(1, Math.floor(query.limit ?? 25)));
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    async (auth, cfg) => {
      const [ids, stats] = await Promise.all([
        listSendLitSequenceSubscribers(
          auth.teamApiKey,
          sequenceId,
          { page, limit },
          { config: cfg },
        ),
        getSendLitSequenceStats(auth.teamApiKey, sequenceId, { config: cfg }),
      ]);
      const accounts = ids.length
        ? await db
            .select({
              publicId: schema.schoolAccounts.publicId,
              contactId: schema.schoolAccounts.sendlitContactId,
            })
            .from(schema.schoolAccounts)
            .where(
              and(
                eq(schema.schoolAccounts.schoolId, schoolId),
                inArray(schema.schoolAccounts.sendlitContactId, ids),
                // Their contact page no longer opens.
                ne(schema.schoolAccounts.status, "deletion_pending"),
              ),
            )
        : [];
      const accountIds = new Map(accounts.map((row) => [row.contactId, row.publicId]));
      const items = await Promise.all(
        ids.map(async (contactId): Promise<SequenceSubscriber> => {
          const accountId = accountIds.get(contactId) ?? null;
          try {
            const contact = await getSendLitContact(auth.teamApiKey, contactId, {
              config: cfg,
            });
            return {
              contactId,
              accountId,
              email: contact.email ?? null,
              name: contact.name ?? null,
              subscribed:
                typeof contact.subscribed === "boolean" ? contact.subscribed : null,
            };
          } catch (error) {
            // Only a contact deleted since is shown as such; any other
            // failure fails the page rather than mislabelling the row.
            if (error instanceof SendLitApiError && error.status === 404) {
              return { contactId, accountId, email: null, name: null, subscribed: null };
            }
            throw error;
          }
        }),
      );
      return {
        items,
        total: Math.max(stats.subscribersCount ?? 0, 0),
        page,
        limit,
      };
    },
    config,
  );
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export async function listSystemTemplates(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  config?: SendLitConfig,
): Promise<Result<{ items: SendLitSystemTemplate[] }, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) => listSendLitSystemTemplates(auth.teamApiKey, { config: cfg }),
    config,
  );
}

export async function listTemplates(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  query: { search?: string; limit?: number } = {},
  config?: SendLitConfig,
): Promise<Result<{ items: SendLitTemplate[] }, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    // SendLit lists every template at once, so they are searched here.
    async (auth, cfg) => {
      const { items } = await listSendLitTemplates(auth.teamApiKey, {}, { config: cfg });
      return { items: matchingTemplates(items, query) };
    },
    config,
  );
}

/** Templates whose title contains `search`, in any letter case, up to `limit`. */
export function matchingTemplates<T extends { title: string }>(
  items: readonly T[],
  query: { search?: string; limit?: number },
): T[] {
  const search = query.search?.trim().toLowerCase();
  const found = search
    ? items.filter((item) => item.title.toLowerCase().includes(search))
    : [...items];
  return query.limit === undefined ? found : found.slice(0, query.limit);
}

/** SendLit's built-in blank template, used when a template is created
 * without content. */
const BLANK_SYSTEM_TEMPLATE_ID = "system:blank";

async function blankTemplateContent(
  teamApiKey: string,
  options: { config: SendLitConfig },
): Promise<SendLitTemplateContent> {
  const { items } = await listSendLitSystemTemplates(teamApiKey, options);
  const blank = items.find((item) => item.templateId === BLANK_SYSTEM_TEMPLATE_ID);
  if (!blank) {
    throw new SendLitApiError(
      `SendLit has no ${BLANK_SYSTEM_TEMPLATE_ID} template to start from`,
      undefined,
      false,
    );
  }
  return blank.content as SendLitTemplateContent;
}

export async function createTemplate(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  input: {
    name?: string;
    title?: string;
    content?: SendLitTemplateContent;
    thumbnail?: string;
    purpose?: "marketing" | "transactional";
  },
  config?: SendLitConfig,
): Promise<Result<SendLitTemplate, PlatformError>> {
  const result = await withSendLitAuth(
    db,
    schoolId,
    clock,
    async (auth, cfg) => {
      assertBlocksFinished(input.content);
      return createSendLitTemplate(
        auth.teamApiKey,
        {
          title: input.title ?? input.name ?? "Untitled Template",
          // Without content, start from SendLit's own blank starter, which
          // is a complete, valid email (style, meta and footer).
          content:
            input.content ??
            (await blankTemplateContent(auth.teamApiKey, { config: cfg })),
          purpose: input.purpose,
        },
        { config: cfg },
      );
    },
    config,
  );
  if (result.ok) {
    const { templateId: id, content } = result.value;
    await trackEmailMedia(db, schoolId, { id, content }, clock);
  }
  return result;
}

export async function getTemplate(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  templateId: string,
  config?: SendLitConfig,
): Promise<Result<SendLitTemplate, PlatformError>> {
  return withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) => getSendLitTemplate(auth.teamApiKey, templateId, { config: cfg }),
    config,
  );
}

export async function updateTemplate(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  templateId: string,
  input: {
    name?: string;
    title?: string;
    content?: SendLitTemplateContent;
    thumbnail?: string;
    purpose?: "marketing" | "transactional";
  },
  config?: SendLitConfig,
): Promise<Result<SendLitTemplate, PlatformError>> {
  const result = await withSendLitAuth(
    db,
    schoolId,
    clock,
    async (auth, cfg) => {
      assertBlocksFinished(input.content);
      return updateSendLitTemplate(
        auth.teamApiKey,
        templateId,
        {
          title: input.title ?? input.name,
          content: input.content as SendLitTemplateContent | undefined,
        },
        { config: cfg },
      );
    },
    config,
  );
  if (result.ok) {
    const { templateId: id, content } = result.value;
    await trackEmailMedia(db, schoolId, { id, content }, clock);
  }
  return result;
}

export async function duplicateTemplate(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  templateId: string,
  config?: SendLitConfig,
): Promise<Result<SendLitTemplate, PlatformError>> {
  const result = await withSendLitAuth(
    db,
    schoolId,
    clock,
    (auth, cfg) =>
      duplicateSendLitTemplate(auth.teamApiKey, templateId, { config: cfg }),
    config,
  );
  if (result.ok) {
    const { templateId: id, content } = result.value;
    await trackEmailMedia(db, schoolId, { id, content }, clock);
  }
  return result;
}

export async function deleteTemplate(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  templateId: string,
  config?: SendLitConfig,
): Promise<Result<void, PlatformError>> {
  const result = await withSendLitAuth(
    db,
    schoolId,
    clock,
    async (auth, cfg) => {
      // SendLit deletes a template that doesn't exist without an error. It
      // answers 422 for one whose content is no longer valid, which can still
      // be deleted.
      try {
        await getSendLitTemplate(auth.teamApiKey, templateId, { config: cfg });
      } catch (error) {
        if (!(error instanceof SendLitApiError && error.status === 422)) throw error;
      }
      await deleteSendLitTemplate(auth.teamApiKey, templateId, { config: cfg });
    },
    config,
  );
  if (result.ok) await releaseEmailMedia(db, schoolId, templateId);
  return result;
}

