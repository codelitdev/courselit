/**
 * CourseLit's server-side adapter for SendLit's supported REST API, built on
 * the official `sendlit` SDK. CourseLit never imports SendLit workspace
 * contracts or internal database types; the SDK is the only boundary.
 */

import {
  type AddSequenceEmailInput,
  type ConsentEvent,
  type ConsentInput,
  type Contact,
  type CreateContactInput,
  type ContactDelivery,
  type ContactEvent,
  type CreatedTeamKey,
  type CreateSegmentInput,
  type CreateSequenceInput,
  type CreateSignupFormInput,
  type CreateTeamKeyInput,
  type CreateTemplateInput,
  type EmailTemplate,
  type GeneralSettings,
  type ImportContactsInput,
  type ImportContactsResult,
  type ListContactsQuery,
  type ListSequencesQuery,
  type PostalAddress,
  type ProvisionedTeamUsage,
  type ProvisionTeamInput,
  type ProvisionTeamResponse,
  type PublishSequenceChangesInput,
  type RemoveTagResult,
  type RenameTagInput,
  type RenameTagResult,
  type Segment,
  type SendEmailInput,
  type SendEmailResponse,
  SendLit,
  SendLitError,
  type SendSequenceEmailTestInput,
  type Sequence,
  type SequenceEmailTestResult,
  type SequenceStats,
  type SignupForm,
  type SignupFormSubmission,
  type SubmitSignupFormInput,
  type SystemTemplate,
  type Tag,
  type TagReferences,
  type TrackEventInput,
  type TrackEventResponse,
  type UpdateContactInput,
  type UpdateSegmentInput,
  type UpdateSequenceEmailInput,
  type UpdateSequenceInput,
  type UpdateSignupFormInput,
  type UpdateTemplateInput,
} from "sendlit";

export type SendLitConfig = {
  server: string | null;
  provisioningApiKey: string | null;
};

export class SendLitApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly retryable = true,
    /** The service's own error text, safe to show to creators. */
    public readonly detail?: string,
    /** SendLit's machine-readable error code, e.g. `plan_limit_exceeded`. */
    public readonly code?: string,
  ) {
    super(message);
    this.name = "SendLitApiError";
  }
}

/**
 * Whether SendLit refused a send because the team's (or the organization's)
 * sending quota is used up. SendLit answers 429 with
 * `organization_team_quota_exhausted` or `organization_quota_exhausted`.
 */
export function isSendLitQuotaExhausted(error: unknown): boolean {
  return (
    error instanceof SendLitApiError &&
    error.status === 429 &&
    /quota_exhausted/.test(`${error.code ?? ""} ${error.detail ?? ""}`)
  );
}

export function sendLitConfig(
  env: Record<string, string | undefined> = process.env,
): SendLitConfig {
  return {
    server: env.SENDLIT_SERVER?.trim().replace(/\/$/, "") || null,
    provisioningApiKey: env.SENDLIT_ORGANIZATION_API_KEY?.trim() || null,
  };
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type SendLitProvisionTeamInput = ProvisionTeamInput;
export type SendLitCustomFields = NonNullable<CreateContactInput["customFields"]>;
export type SendLitUpdateContactInput = UpdateContactInput;
export type SendLitListSequencesQuery = ListSequencesQuery;
export type SendLitCreateSequenceInput = CreateSequenceInput;
export type SendLitUpdateSequenceInput = UpdateSequenceInput;
export type SendLitUpdateSequenceEmailInput = UpdateSequenceEmailInput;
export type SendLitProvisionTeamResult = ProvisionTeamResponse;
export type SendLitContact = Contact;
export type SendLitContactDelivery = ContactDelivery;
export type SendLitContactEvent = ContactEvent;
/** How a person opted in or out, sent with a subscription change. */
export type SendLitConsentInput = ConsentInput;
/** One entry of a contact's consent history in the mailing service. */
export type SendLitConsentEvent = ConsentEvent;
export type SendLitSegmentFilter = CreateSegmentInput["filter"];
export type SendLitFilterCondition = SendLitSegmentFilter["filters"][number];
export type SendLitSegment = Segment;
export type SendLitTemplateContent = CreateTemplateInput["content"];
export type SendLitTemplate = EmailTemplate;
export type SendLitSystemTemplate = SystemTemplate;
export type SendLitSequence = Sequence;
export type SendLitSequenceEmail = Sequence["emails"][number];
export type SendLitGeneralSettings = GeneralSettings;
/** The mailing address in parts; SendLit formats the footer text. */
export type SendLitGeneralSettingsInput = { postalAddress: SendLitPostalAddress };
export type SendLitPostalAddress = PostalAddress;
export type SendLitSequenceStats = SequenceStats;
export type SendLitEmailTestResult = SequenceEmailTestResult;
export type SendLitTrackEventInput = TrackEventInput;
export type SendLitTrackEventResult = TrackEventResponse;
/** A team's marketing email this month, as SendLit counts it. */
export type SendLitMonthUsage = ProvisionedTeamUsage["month"];
export type SendLitTagSummary = Tag;
export type SendLitSignupForm = SignupForm;
export type SendLitSignupFormSubmission = SignupFormSubmission;
export type SendLitSignupConfirmationOptions = NonNullable<
  SubmitSignupFormInput["confirmation"]
>;
export type SendLitTagReferences = TagReferences;
export type SendLitRenameTagResult = RenameTagResult;
export type SendLitDeleteTagResult = RemoveTagResult;

/**
 * `addEmail` and `updateEmail` answer with the whole sequence; pick the
 * email out of it. Without an explicit id, the newest email is the one just
 * added.
 */
function emailFromSequence(
  sequence: Sequence,
  expectedEmailId?: string,
): SendLitSequenceEmail {
  const emailId =
    expectedEmailId || sequence.emailsOrder[sequence.emailsOrder.length - 1];
  const email = sequence.emails.find((item) => item.emailId === emailId);
  if (email) return email;
  throw new Error("SendLit did not include the email in its sequence response.");
}

// ---------------------------------------------------------------------------
// Transport: the official `sendlit` SDK
// ---------------------------------------------------------------------------

/** Each attempt is aborted after this long. */
const REQUEST_TIMEOUT_MS = 15_000;

type SendLitAuth = { teamApiKey?: string; provisioningApiKey?: string };
type SendLitClientOptions = { config?: SendLitConfig; fetcher?: FetchLike };

const MALFORMED_ID = /expected a SendLit ID$/;

/**
 * The one place the SDK's `SendLitError` becomes a `SendLitApiError`.
 * `detail` is the response's own `error` text (or its `message`), and `code`
 * is SendLit's machine-readable error code.
 */
function toSendLitApiError(error: unknown): unknown {
  if (!(error instanceof SendLitError)) return error;
  if (error.status === 0) {
    // No response: a timeout, an unreachable server, or a rejected argument.
    if (error.code === "timeout")
      return new SendLitApiError("SendLit request timed out");
    if (error.code === "connection_error")
      return new SendLitApiError("SendLit is unreachable");
    // The SDK refuses, without a request, an ID with characters SendLit never
    // uses. Nothing can have that ID.
    if (error.code === "invalid_argument" && MALFORMED_ID.test(error.message))
      return new SendLitApiError(error.message, 404, false, "Not found", error.code);
    return new SendLitApiError(error.message, undefined, false, undefined, error.code);
  }
  const body =
    error.body && typeof error.body === "object"
      ? (error.body as { error?: unknown; message?: unknown })
      : {};
  const detailText = typeof body.error === "string" ? body.error : body.message;
  const detail =
    typeof detailText === "string" && detailText.trim()
      ? detailText.trim().slice(0, 300)
      : undefined;
  return new SendLitApiError(
    `SendLit API error ${error.status}: ${error.message}`.slice(0, 340),
    error.status,
    error.status >= 500 || error.status === 429,
    detail,
    error.code,
  );
}

/**
 * Runs `call` against a fresh SDK client. The SDK's automatic retries are off
 * because CourseLit's outbox already retries, the timeout matches the old
 * client, and the injected `fetcher` is the SDK's `fetch`.
 */
async function withSendLit<T>(
  config: SendLitConfig,
  auth: SendLitAuth,
  fetcher: FetchLike | undefined,
  call: (sendlit: SendLit) => Promise<T>,
): Promise<T> {
  if (!config.server) {
    throw new SendLitApiError("SENDLIT_SERVER is not configured", undefined, false);
  }
  try {
    const sendlit = new SendLit({
      endpoint: config.server,
      apiKey: auth.teamApiKey ?? auth.provisioningApiKey,
      // Never pick this up from the process environment.
      teamId: "",
      maxRetries: 0,
      timeout: REQUEST_TIMEOUT_MS,
      fetch: fetcher as typeof fetch | undefined,
    });
    return await call(sendlit);
  } catch (error) {
    throw toSendLitApiError(error);
  }
}

function team<T>(
  teamApiKey: string,
  options: SendLitClientOptions,
  call: (sendlit: SendLit) => Promise<T>,
): Promise<T> {
  return withSendLit(
    options.config ?? sendLitConfig(),
    { teamApiKey },
    options.fetcher,
    call,
  );
}

function provisioning<T>(
  options: SendLitClientOptions,
  call: (sendlit: SendLit) => Promise<T>,
): Promise<T> {
  const config = options.config ?? sendLitConfig();
  if (!config.provisioningApiKey) {
    throw new SendLitApiError(
      "SENDLIT_ORGANIZATION_API_KEY is not configured",
      undefined,
      false,
    );
  }
  return withSendLit(
    config,
    { provisioningApiKey: config.provisioningApiKey },
    options.fetcher,
    call,
  );
}

// ---------------------------------------------------------------------------
// Provisioning operations (Organization API key scoped)
// ---------------------------------------------------------------------------

export async function provisionSendLitTeam(
  input: SendLitProvisionTeamInput,
  options: SendLitClientOptions = {},
): Promise<SendLitProvisionTeamResult> {
  return provisioning(options, (s) => s.provisioning.provisionTeam(input));
}

/**
 * Sets a provisioned team's sending quota (`PATCH /provisioning/teams/:id`),
 * and the address replies to its email go to when `replyTo` is given.
 * Unlike provisioning, this accepts 0, which stops all sending from the team.
 */
export async function updateSendLitTeamQuota(
  teamId: string,
  quota: { monthlyLimit: number | null; dailyLimit?: number | null },
  options: SendLitClientOptions & { replyTo?: string } = {},
): Promise<void> {
  const { replyTo, ...clientOptions } = options;
  await provisioning(clientOptions, (s) =>
    s.provisioning.updateTeam(teamId, {
      quota,
      ...(replyTo ? { sender: { replyTo } } : {}),
    }),
  );
}

export async function getSendLitTeamUsage(
  teamId: string,
  options: SendLitClientOptions = {},
): Promise<SendLitMonthUsage> {
  const usage = await provisioning(options, (s) => s.provisioning.getTeamUsage(teamId));
  return usage.month;
}

export async function rotateSendLitTeamKey(
  teamId: string,
  input: CreateTeamKeyInput,
  options: SendLitClientOptions = {},
): Promise<CreatedTeamKey> {
  return provisioning(options, (s) => s.provisioning.createTeamKey(teamId, input));
}

// ---------------------------------------------------------------------------
// General Settings operations (Team API key scoped)
// ---------------------------------------------------------------------------

export async function getSendLitGeneralSettings(
  teamApiKey: string,
  options: SendLitClientOptions = {},
): Promise<SendLitGeneralSettings> {
  return team(teamApiKey, options, (s) => s.settings.general.get());
}

export async function updateSendLitGeneralSettings(
  teamApiKey: string,
  input: SendLitGeneralSettingsInput,
  options: SendLitClientOptions = {},
): Promise<SendLitGeneralSettings> {
  return team(teamApiKey, options, (s) => s.settings.general.update(input));
}

// ---------------------------------------------------------------------------
// Contacts operations (Team API key scoped)
// ---------------------------------------------------------------------------

export async function listSendLitContacts(
  teamApiKey: string,
  query: ListContactsQuery = {},
  options: SendLitClientOptions = {},
): Promise<{ items: SendLitContact[]; total: number }> {
  return team(teamApiKey, options, (s) => s.contacts.list(query));
}

export async function createSendLitContact(
  teamApiKey: string,
  input: CreateContactInput,
  options: SendLitClientOptions = {},
): Promise<SendLitContact> {
  return team(teamApiKey, options, (s) => s.contacts.create(input));
}

/** Creates or updates up to 1000 contacts, matched by email. */
export async function importSendLitContacts(
  teamApiKey: string,
  input: ImportContactsInput,
  options: SendLitClientOptions = {},
): Promise<ImportContactsResult> {
  return team(teamApiKey, options, (s) => s.contacts.import(input));
}

export async function getSendLitContact(
  teamApiKey: string,
  contactId: string,
  options: SendLitClientOptions = {},
): Promise<SendLitContact> {
  return team(teamApiKey, options, (s) => s.contacts.get(contactId));
}

export async function updateSendLitContact(
  teamApiKey: string,
  contactId: string,
  input: UpdateContactInput,
  options: SendLitClientOptions = {},
): Promise<SendLitContact> {
  return team(teamApiKey, options, (s) => s.contacts.update(contactId, input));
}

/** Broadcast and sequence emails sent to one contact, newest first. */
export async function listSendLitContactDeliveries(
  teamApiKey: string,
  contactId: string,
  options: SendLitClientOptions = {},
): Promise<SendLitContactDelivery[]> {
  return team(teamApiKey, options, (s) => s.contacts.deliveries(contactId));
}

/** Custom events received for one contact, newest first (one page). */
export async function listSendLitContactEvents(
  teamApiKey: string,
  contactId: string,
  query: { page?: number; limit?: number } = {},
  options: SendLitClientOptions = {},
): Promise<{ items: SendLitContactEvent[]; total?: number }> {
  return team(teamApiKey, options, (s) => s.contacts.events(contactId, query));
}

/** A contact's consent history (opt-ins, opt-outs, suppressions), newest first. */
export async function listSendLitContactConsent(
  teamApiKey: string,
  contactId: string,
  options: SendLitClientOptions = {},
): Promise<SendLitConsentEvent[]> {
  return team(teamApiKey, options, (s) => s.contacts.consent(contactId));
}

export async function deleteSendLitContact(
  teamApiKey: string,
  contactId: string,
  options: SendLitClientOptions = {},
): Promise<void> {
  return team(teamApiKey, options, (s) => s.contacts.remove(contactId));
}

export async function addSendLitContactTag(
  teamApiKey: string,
  contactId: string,
  tag: string,
  options: SendLitClientOptions = {},
): Promise<SendLitContact> {
  return team(teamApiKey, options, (s) => s.contacts.addTag(contactId, tag));
}

export async function removeSendLitContactTag(
  teamApiKey: string,
  contactId: string,
  tag: string,
  options: SendLitClientOptions = {},
): Promise<SendLitContact> {
  return team(teamApiKey, options, (s) => s.contacts.removeTag(contactId, tag));
}

// ---------------------------------------------------------------------------
// Segments operations (Team API key scoped)
// ---------------------------------------------------------------------------

/** SendLit lists segments as a bare array; callers read `{ items }`. */
export async function listSendLitSegments(
  teamApiKey: string,
  options: SendLitClientOptions = {},
): Promise<{ items: SendLitSegment[] }> {
  const items = await team(teamApiKey, options, (s) => s.segments.list());
  return { items };
}

export async function createSendLitSegment(
  teamApiKey: string,
  input: CreateSegmentInput,
  options: SendLitClientOptions = {},
): Promise<SendLitSegment> {
  return team(teamApiKey, options, (s) => s.segments.create(input));
}

export async function getSendLitSegment(
  teamApiKey: string,
  segmentId: string,
  options: SendLitClientOptions = {},
): Promise<SendLitSegment> {
  return team(teamApiKey, options, (s) => s.segments.get(segmentId));
}

export async function updateSendLitSegment(
  teamApiKey: string,
  segmentId: string,
  input: UpdateSegmentInput,
  options: SendLitClientOptions = {},
): Promise<SendLitSegment> {
  return team(teamApiKey, options, (s) => s.segments.update(segmentId, input));
}

export async function deleteSendLitSegment(
  teamApiKey: string,
  segmentId: string,
  options: SendLitClientOptions = {},
): Promise<void> {
  return team(teamApiKey, options, (s) => s.segments.remove(segmentId));
}

// ---------------------------------------------------------------------------
// Tag operations (Team API key scoped). Tags live on SendLit contacts.
// ---------------------------------------------------------------------------

export async function listSendLitTags(
  teamApiKey: string,
  options: SendLitClientOptions = {},
): Promise<{ items: SendLitTagSummary[] }> {
  return team(teamApiKey, options, (s) => s.tags.list());
}

export async function getSendLitTagReferences(
  teamApiKey: string,
  tag: string,
  options: SendLitClientOptions = {},
): Promise<SendLitTagReferences> {
  return team(teamApiKey, options, (s) => s.tags.references(tag));
}

export async function renameSendLitTag(
  teamApiKey: string,
  tag: string,
  input: RenameTagInput,
  options: SendLitClientOptions = {},
): Promise<SendLitRenameTagResult> {
  return team(teamApiKey, options, (s) => s.tags.rename(tag, input));
}

export async function deleteSendLitTag(
  teamApiKey: string,
  tag: string,
  options: SendLitClientOptions = {},
): Promise<SendLitDeleteTagResult> {
  return team(teamApiKey, options, (s) => s.tags.remove(tag));
}

// ---------------------------------------------------------------------------
// Templates operations (Team API key scoped)
// ---------------------------------------------------------------------------

/** SendLit lists templates as a bare array; callers read `{ items, total }`. */
export async function listSendLitTemplates(
  teamApiKey: string,
  query: { purpose?: "marketing" | "transactional" } = {},
  options: SendLitClientOptions = {},
): Promise<{ items: SendLitTemplate[]; total: number }> {
  const items = await team(teamApiKey, options, (s) => s.templates.list(query));
  return { items, total: items.length };
}

export async function createSendLitTemplate(
  teamApiKey: string,
  input: CreateTemplateInput,
  options: SendLitClientOptions = {},
): Promise<SendLitTemplate> {
  return team(teamApiKey, options, (s) => s.templates.create(input));
}

export async function getSendLitTemplate(
  teamApiKey: string,
  templateId: string,
  options: SendLitClientOptions = {},
): Promise<SendLitTemplate> {
  return team(teamApiKey, options, (s) => s.templates.get(templateId));
}

export async function updateSendLitTemplate(
  teamApiKey: string,
  templateId: string,
  input: UpdateTemplateInput,
  options: SendLitClientOptions = {},
): Promise<SendLitTemplate> {
  return team(teamApiKey, options, (s) => s.templates.update(templateId, input));
}

export async function duplicateSendLitTemplate(
  teamApiKey: string,
  templateId: string,
  options: SendLitClientOptions = {},
): Promise<SendLitTemplate> {
  return team(teamApiKey, options, (s) => s.templates.duplicate(templateId));
}

export async function deleteSendLitTemplate(
  teamApiKey: string,
  templateId: string,
  options: SendLitClientOptions = {},
): Promise<void> {
  return team(teamApiKey, options, (s) => s.templates.remove(templateId));
}

export async function listSendLitSystemTemplates(
  teamApiKey: string,
  options: SendLitClientOptions = {},
): Promise<{ items: SendLitSystemTemplate[] }> {
  return team(teamApiKey, options, (s) => s.templates.listSystem());
}

// ---------------------------------------------------------------------------
// Sequences and Broadcasts operations (Team API key scoped)
// ---------------------------------------------------------------------------

export async function listSendLitSequences(
  teamApiKey: string,
  query: ListSequencesQuery,
  options: SendLitClientOptions = {},
): Promise<{ items: SendLitSequence[]; total: number }> {
  return team(teamApiKey, options, (s) => s.sequences.list(query));
}

/**
 * SendLit's create call takes no title, so a given title is set with a
 * follow-up update; if that fails the sequence is still returned with it.
 */
export async function createSendLitSequence(
  teamApiKey: string,
  input: CreateSequenceInput & { title?: string },
  options: SendLitClientOptions = {},
): Promise<SendLitSequence> {
  const { title, ...body } = input;
  let created = await team(teamApiKey, options, (s) => s.sequences.create(body));
  const wanted = title?.trim();
  if (wanted && created.title !== wanted) {
    try {
      const patched = await updateSendLitSequence(
        teamApiKey,
        created.sequenceId,
        { title: wanted },
        options,
      );
      created = { ...created, ...patched, title: wanted };
    } catch {
      created = { ...created, title: wanted };
    }
  }
  return created;
}

export async function getSendLitSequence(
  teamApiKey: string,
  sequenceId: string,
  options: SendLitClientOptions = {},
): Promise<SendLitSequence> {
  return team(teamApiKey, options, (s) => s.sequences.get(sequenceId));
}

export async function updateSendLitSequence(
  teamApiKey: string,
  sequenceId: string,
  input: UpdateSequenceInput,
  options: SendLitClientOptions = {},
): Promise<SendLitSequence> {
  return team(teamApiKey, options, (s) => s.sequences.update(sequenceId, input));
}

export async function deleteSendLitSequence(
  teamApiKey: string,
  sequenceId: string,
  options: SendLitClientOptions = {},
): Promise<void> {
  return team(teamApiKey, options, (s) => s.sequences.remove(sequenceId));
}

export async function addSendLitSequenceEmail(
  teamApiKey: string,
  sequenceId: string,
  input: AddSequenceEmailInput &
    Pick<UpdateSequenceEmailInput, "subject" | "content" | "delayInMillis"> & {
      delayHours?: number;
    },
  options: SendLitClientOptions = {},
): Promise<SendLitSequenceEmail> {
  const sequence = await team(teamApiKey, options, (s) =>
    s.sequences.addEmail(sequenceId, { templateId: input.templateId }),
  );
  const created = emailFromSequence(sequence);
  const delayInMillis =
    input.delayInMillis !== undefined
      ? input.delayInMillis
      : input.delayHours !== undefined
        ? input.delayHours * 3600 * 1000
        : undefined;
  const update: UpdateSequenceEmailInput = {};
  if (input.subject !== created.subject) update.subject = input.subject;
  if (input.content !== undefined) update.content = input.content;
  if (delayInMillis !== undefined && delayInMillis !== created.delayInMillis) {
    update.delayInMillis = delayInMillis;
  }

  if (Object.keys(update).length === 0) return created;
  return updateSendLitSequenceEmail(
    teamApiKey,
    sequenceId,
    created.emailId,
    update,
    options,
  );
}

export async function updateSendLitSequenceEmail(
  teamApiKey: string,
  sequenceId: string,
  emailId: string,
  input: UpdateSequenceEmailInput,
  options: SendLitClientOptions = {},
): Promise<SendLitSequenceEmail> {
  const sequence = await team(teamApiKey, options, (s) =>
    s.sequences.updateEmail(sequenceId, emailId, input),
  );
  return emailFromSequence(sequence, emailId);
}

/** While a sequence is active, `updateSendLitSequenceEmail` only saves subject
 * and content as a draft; this makes the drafts what contacts get. Without
 * `emailIds`, every draft of the sequence is published. */
export async function publishSendLitSequenceChanges(
  teamApiKey: string,
  sequenceId: string,
  input: PublishSequenceChangesInput = {},
  options: SendLitClientOptions = {},
): Promise<SendLitSequence> {
  return team(teamApiKey, options, (s) => s.sequences.publishChanges(sequenceId, input));
}

export async function deleteSendLitSequenceEmail(
  teamApiKey: string,
  sequenceId: string,
  emailId: string,
  options: SendLitClientOptions = {},
): Promise<void> {
  await team(teamApiKey, options, (s) => s.sequences.removeEmail(sequenceId, emailId));
}

export async function startSendLitSequence(
  teamApiKey: string,
  sequenceId: string,
  options: SendLitClientOptions = {},
): Promise<SendLitSequence> {
  return team(teamApiKey, options, (s) => s.sequences.start(sequenceId));
}

export async function pauseSendLitSequence(
  teamApiKey: string,
  sequenceId: string,
  options: SendLitClientOptions = {},
): Promise<SendLitSequence> {
  return team(teamApiKey, options, (s) => s.sequences.pause(sequenceId));
}

export async function getSendLitSequenceStats(
  teamApiKey: string,
  sequenceId: string,
  options: SendLitClientOptions = {},
): Promise<SendLitSequenceStats> {
  return team(teamApiKey, options, (s) => s.sequences.stats(sequenceId));
}

/** The mailing service reports a sequence's recipients as contact ids only. */
export async function listSendLitSequenceSubscribers(
  teamApiKey: string,
  sequenceId: string,
  query: { page?: number; limit?: number } = {},
  options: SendLitClientOptions = {},
): Promise<string[]> {
  return team(teamApiKey, options, (s) => s.sequences.subscribers(sequenceId, query));
}

export async function sendSendLitSequenceEmailTest(
  teamApiKey: string,
  sequenceId: string,
  emailId: string,
  input: SendSequenceEmailTestInput,
  options: SendLitClientOptions = {},
): Promise<SendLitEmailTestResult> {
  return team(teamApiKey, options, (s) =>
    s.sequences.sendEmailTest(sequenceId, emailId, input),
  );
}

// ---------------------------------------------------------------------------
// Custom events (Team API key scoped)
// ---------------------------------------------------------------------------

export async function trackSendLitEvent(
  teamApiKey: string,
  input: SendLitTrackEventInput,
  options: SendLitClientOptions = {},
): Promise<SendLitTrackEventResult> {
  return team(teamApiKey, options, (s) => s.events.track(input));
}

// ---------------------------------------------------------------------------
// Transactional Emails (Team API key scoped)
// ---------------------------------------------------------------------------

export async function sendSendLitTransactionalEmail(
  teamApiKey: string,
  input: SendEmailInput,
  options: SendLitClientOptions = {},
): Promise<SendEmailResponse> {
  return team(teamApiKey, options, (s) => s.emails.send(input));
}

// ---------------------------------------------------------------------------
// Signup forms (Team API key scoped)
// ---------------------------------------------------------------------------

export async function createSendLitSignupForm(
  teamApiKey: string,
  input: CreateSignupFormInput,
  options: SendLitClientOptions = {},
): Promise<SendLitSignupForm> {
  return team(teamApiKey, options, (s) => s.forms.create(input));
}

export async function updateSendLitSignupForm(
  teamApiKey: string,
  formId: string,
  input: UpdateSignupFormInput,
  options: SendLitClientOptions = {},
): Promise<SendLitSignupForm> {
  return team(teamApiKey, options, (s) => s.forms.update(formId, input));
}

/** Signs someone up through the form; a double opt-in form emails them a
 * confirmation link and subscribes them once they click it. */
export async function submitSendLitSignupForm(
  teamApiKey: string,
  formId: string,
  input: SubmitSignupFormInput,
  options: SendLitClientOptions = {},
): Promise<SendLitSignupFormSubmission> {
  return team(teamApiKey, options, (s) => s.forms.submit(formId, input));
}

/** Confirms a double opt-in signup from the token in its emailed link.
 * `clicker` is the IP address and browser of the person who pressed the
 * button, kept in their consent history. */
export async function confirmSendLitSignup(
  teamApiKey: string,
  formId: string,
  token: string,
  clicker: { clientIp?: string; userAgent?: string } = {},
  options: SendLitClientOptions = {},
): Promise<{ status: "confirmed" }> {
  return team(teamApiKey, options, (s) => s.forms.confirm(formId, token, clicker));
}

// ---------------------------------------------------------------------------
// Deleting a deleted school's team (school-cleanup.ts)
// ---------------------------------------------------------------------------

export type SendLitTeamPurge = { status: "in_progress" | "completed" };

/**
 * Calls `/provisioning/teams/:id/purge`. The `sendlit` package has no method
 * for it up to 0.11; use `provisioning.purgeTeam` and `getTeamPurge` once a
 * release does.
 */
async function teamPurge(
  teamId: string,
  init: { method: "GET" } | { method: "POST"; body: string },
  options: SendLitClientOptions,
): Promise<SendLitTeamPurge> {
  const { server, provisioningApiKey } = options.config ?? sendLitConfig();
  if (!server || !provisioningApiKey) {
    throw new SendLitApiError("SendLit is not configured", undefined, false);
  }
  let response: Response;
  let body: unknown;
  try {
    response = await (options.fetcher ?? fetch)(
      `${server}/provisioning/teams/${encodeURIComponent(teamId)}/purge`,
      {
        ...init,
        headers: {
          accept: "application/json",
          authorization: `Bearer ${provisioningApiKey}`,
          ...(init.method === "POST" ? { "content-type": "application/json" } : {}),
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    const text = await response.text();
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  } catch {
    throw new SendLitApiError("SendLit is unreachable");
  }
  if (!response.ok) {
    throw toSendLitApiError(SendLitError.fromResponse(response.status, body, response.headers));
  }
  const status = (body as { status?: unknown } | null)?.status;
  if (status !== "in_progress" && status !== "completed") {
    throw new SendLitApiError("SendLit's answer about deleting a team made no sense", undefined, false);
  }
  return { status };
}

/**
 * Deletes a team and all of its data for good, in the background; ask again to
 * see whether it is done. `externalId` must be the one it was provisioned with.
 */
export function purgeSendLitTeam(
  teamId: string,
  externalId: string,
  options: SendLitClientOptions = {},
): Promise<SendLitTeamPurge> {
  return teamPurge(teamId, { method: "POST", body: JSON.stringify({ externalId }) }, options);
}

/** The deletion asked for a team; 404 `team_purge_not_found` when none was. */
export function getSendLitTeamPurge(
  teamId: string,
  options: SendLitClientOptions = {},
): Promise<SendLitTeamPurge> {
  return teamPurge(teamId, { method: "GET" }, options);
}
