/**
 * Creates a moved v0 school's email data in its SendLit team: the
 * `import_sendlit_email_data` job that `email-data.ts` queues.
 *
 * It runs once the team is ready and, when people have tags, once their
 * contacts have synced. Each thing it creates is recorded in
 * `migration_mappings` before the next, so a retry carries on where it
 * stopped and never makes duplicates. What SendLit refuses is recorded in
 * `migration_rejections` under the import's run and the job goes on.
 */
import { uuidv7, type Clock } from "@codelitdev/platform";
import { and, count, eq, inArray } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import {
  SendLitApiError,
  addSendLitContactTag,
  addSendLitSequenceEmail,
  createSendLitSegment,
  createSendLitSequence,
  createSendLitTemplate,
  updateSendLitSequence,
  updateSendLitSequenceEmail,
  type SendLitConfig,
} from "../sendlit-client.js";
import type { AppDb } from "../types.js";
import type { EmailImportPayload, PlannedSequence } from "./email-data.js";

export type EmailImportOperations = {
  createTemplate: typeof createSendLitTemplate;
  createSegment: typeof createSendLitSegment;
  createSequence: typeof createSendLitSequence;
  updateSequence: typeof updateSendLitSequence;
  addSequenceEmail: typeof addSendLitSequenceEmail;
  updateSequenceEmail: typeof updateSendLitSequenceEmail;
  addContactTag: typeof addSendLitContactTag;
};

export const defaultEmailImportOperations: EmailImportOperations = {
  createTemplate: createSendLitTemplate,
  createSegment: createSendLitSegment,
  createSequence: createSendLitSequence,
  updateSequence: updateSendLitSequence,
  addSequenceEmail: addSendLitSequenceEmail,
  updateSequenceEmail: updateSendLitSequenceEmail,
  addContactTag: addSendLitContactTag,
};

/** SendLit's answers that refuse one item rather than the whole job. */
const ITEM_REFUSALS = new Set([400, 404, 409, 422]);

const TARGETS = {
  templates: "sendlit_templates",
  segments: "sendlit_segments",
  sequences: "sendlit_sequences",
  emails: "sendlit_sequence_emails",
  tags: "sendlit_contact_tags",
  refused: "sendlit_refused",
} as const;

/** v0's tags, keyed by the 1.0 school account that has them. */
const TAGS_COLLECTION = "users.tags";
const EMAILS_COLLECTION = "sequences.emails";

export class EmailImportWaitingError extends SendLitApiError {
  constructor(message: string) {
    super(message, undefined, true);
  }
}

export async function importSendLitEmailDataJob(
  db: AppDb,
  job: { id: string; schoolId: string; payload: unknown },
  input: {
    clock: Clock;
    teamApiKey: string;
    config: SendLitConfig;
    operations?: Partial<EmailImportOperations>;
  },
): Promise<void> {
  const payload = job.payload as Partial<EmailImportPayload>;
  const plan = payload.plan;
  const runId = payload.runId;
  if (!plan || !runId) throw new SendLitApiError("Invalid email import payload", undefined, false);
  const sourceSystem = payload.sourceSystem ?? "courselit-mongo";
  const ops = { ...defaultEmailImportOperations, ...input.operations };
  const options = { config: input.config };
  const key = input.teamApiKey;
  const { clock } = input;

  if (plan.tags.length > 0) {
    const [syncing] = await db
      .select({ id: schema.integrationOutboxJobs.id })
      .from(schema.integrationOutboxJobs)
      .where(
        and(
          eq(schema.integrationOutboxJobs.schoolId, job.schoolId),
          eq(schema.integrationOutboxJobs.type, "sync_sendlit_contact"),
          inArray(schema.integrationOutboxJobs.status, ["pending", "processing"]),
        ),
      )
      .limit(1);
    if (syncing) throw new EmailImportWaitingError("Waiting for the school's contacts to sync");
  }

  const mapped = async (collection: string, sourceId: string, targetTable: string) => {
    const [row] = await db
      .select({ targetId: schema.migrationMappings.targetId })
      .from(schema.migrationMappings)
      .where(
        and(
          eq(schema.migrationMappings.sourceSystem, sourceSystem),
          eq(schema.migrationMappings.sourceCollection, collection),
          eq(schema.migrationMappings.sourceId, sourceId),
          eq(schema.migrationMappings.targetTable, targetTable),
        ),
      )
      .limit(1);
    return row?.targetId ?? null;
  };
  const remember = async (
    collection: string,
    sourceId: string,
    targetTable: string,
    targetId: string,
  ) => {
    await db
      .insert(schema.migrationMappings)
      .values({
        id: uuidv7(clock),
        sourceSystem,
        sourceCollection: collection,
        sourceId,
        targetTable,
        targetId,
        schoolId: job.schoolId,
        runId,
        createdAt: clock.now(),
      })
      .onConflictDoNothing();
  };
  /** Runs one item. SendLit refusing it is recorded, once; anything else
   * (an outage, a quota, a revoked key) fails the job, which retries. */
  const attempt = async (collection: string, sourceId: string, run: () => Promise<void>) => {
    if (await mapped(collection, sourceId, TARGETS.refused)) return;
    try {
      await run();
    } catch (error) {
      const refused =
        error instanceof SendLitApiError &&
        error.status !== undefined &&
        ITEM_REFUSALS.has(error.status) &&
        error.code !== "plan_limit_exceeded";
      if (!refused) throw error;
      const rejectionId = uuidv7(clock);
      await db.insert(schema.migrationRejections).values({
        id: rejectionId,
        runId,
        sourceSystem,
        sourceCollection: collection,
        sourceId,
        code: "sendlit_refused",
        details: { status: error.status ?? null, error: error.detail ?? error.message },
        createdAt: clock.now(),
      });
      await remember(collection, sourceId, TARGETS.refused, rejectionId);
    }
  };

  for (const template of plan.templates) {
    await attempt("emailtemplates", template.sourceId, async () => {
      if (await mapped("emailtemplates", template.sourceId, TARGETS.templates)) return;
      const created = await ops.createTemplate(
        key,
        { title: template.title, purpose: "marketing", content: template.content } as Parameters<
          typeof createSendLitTemplate
        >[1],
        options,
      );
      await remember("emailtemplates", template.sourceId, TARGETS.templates, created.templateId);
    });
  }

  for (const segment of plan.segments) {
    await attempt("usersegments", segment.sourceId, async () => {
      if (await mapped("usersegments", segment.sourceId, TARGETS.segments)) return;
      const created = await ops.createSegment(
        key,
        { name: segment.name, filter: segment.filter },
        options,
      );
      await remember("usersegments", segment.sourceId, TARGETS.segments, created.segmentId);
    });
  }

  for (const sequence of plan.sequences) {
    await attempt("sequences", sequence.sourceId, () =>
      createSequence(sequence, { key, options, ops, mapped, remember }),
    );
  }

  for (const { schoolAccountId, tags } of plan.tags) {
    if (await mapped(TAGS_COLLECTION, schoolAccountId, TARGETS.tags)) continue;
    const [account] = await db
      .select({ contactId: schema.schoolAccounts.sendlitContactId })
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.id, schoolAccountId),
          eq(schema.schoolAccounts.schoolId, job.schoolId),
        ),
      )
      .limit(1);
    if (!account?.contactId) {
      await attempt(TAGS_COLLECTION, schoolAccountId, async () => {
        throw new SendLitApiError("The person has no contact", 404, false, "contact_missing");
      });
      continue;
    }
    for (const tag of tags) {
      await attempt(TAGS_COLLECTION, `${schoolAccountId}:${tag}`, async () => {
        await ops.addContactTag(key, account.contactId!, tag, options);
      });
    }
    await remember(TAGS_COLLECTION, schoolAccountId, TARGETS.tags, account.contactId);
  }

  // Over every attempt of the job, not only this one.
  const made = await db
    .select({ targetTable: schema.migrationMappings.targetTable, total: count() })
    .from(schema.migrationMappings)
    .where(eq(schema.migrationMappings.runId, runId))
    .groupBy(schema.migrationMappings.targetTable);
  const total = (table: string) => made.find((row) => row.targetTable === table)?.total ?? 0;
  const [run] = await db
    .select({ counts: schema.migrationRuns.counts })
    .from(schema.migrationRuns)
    .where(eq(schema.migrationRuns.id, runId))
    .limit(1);
  await db
    .update(schema.migrationRuns)
    .set({
      status: "succeeded",
      counts: {
        ...(run?.counts ?? {}),
        sendlitTemplates: total(TARGETS.templates),
        sendlitSegments: total(TARGETS.segments),
        sendlitSequences: total(TARGETS.sequences),
        sendlitEmails: total(TARGETS.emails),
        sendlitTaggedContacts: total(TARGETS.tags),
        sendlitRefused: total(TARGETS.refused),
      },
      completedAt: clock.now(),
    })
    .where(eq(schema.migrationRuns.id, runId));
}

/** One broadcast or sequence, with its emails, as a draft. */
async function createSequence(
  sequence: PlannedSequence,
  context: {
    key: string;
    options: { config: SendLitConfig };
    ops: EmailImportOperations;
    mapped: (collection: string, sourceId: string, targetTable: string) => Promise<string | null>;
    remember: (collection: string, sourceId: string, targetTable: string, targetId: string) => Promise<void>;
  },
): Promise<void> {
  const { key, options, ops, mapped, remember } = context;
  let sequenceId = await mapped("sequences", sequence.sourceId, TARGETS.sequences);
  if (!sequenceId) {
    const created = await ops.createSequence(
      key,
      { type: sequence.type, templateId: "system:blank", title: sequence.title },
      options,
    );
    sequenceId = created.sequenceId;
    await remember("sequences", sequence.sourceId, TARGETS.sequences, sequenceId);
    // SendLit makes the first email with the sequence.
    const first = created.emails?.[0]?.emailId ?? created.emailsOrder?.[0];
    if (first) {
      await remember(EMAILS_COLLECTION, sequence.emails[0]!.sourceId, TARGETS.emails, first);
    }
  }

  const emailIds: string[] = [];
  for (const email of sequence.emails) {
    let emailId = await mapped(EMAILS_COLLECTION, email.sourceId, TARGETS.emails);
    if (!emailId) {
      const added = await ops.addSequenceEmail(
        key,
        sequenceId,
        { templateId: "system:blank", subject: email.subject || sequence.title },
        options,
      );
      emailId = added.emailId;
      await remember(EMAILS_COLLECTION, email.sourceId, TARGETS.emails, emailId);
    }
    const broadcast = sequence.type === "broadcast";
    await ops.updateSequenceEmail(
      key,
      sequenceId,
      emailId,
      {
        content: email.content,
        // A broadcast's subject is its title, and it sends its one email
        // when it goes out.
        ...(broadcast
          ? {}
          : {
              ...(email.subject ? { subject: email.subject } : {}),
              delayInMillis: email.delayInMillis,
              published: email.published,
            }),
        ...(email.action ?? {}),
      } as Parameters<typeof updateSendLitSequenceEmail>[3],
      options,
    );
    emailIds.push(emailId);
  }

  await ops.updateSequence(
    key,
    sequenceId,
    {
      title: sequence.title,
      ...(sequence.trigger ?? {}),
      filter: sequence.filter,
      excludeFilter: sequence.excludeFilter,
      emailsOrder: emailIds,
    } as Parameters<typeof updateSendLitSequence>[2],
    options,
  );
}
