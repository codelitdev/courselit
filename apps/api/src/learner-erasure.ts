import { type Clock, uuidv7 } from "@codelitdev/platform";
import { and, eq, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { revokeCommunityPoints } from "./community-gamification.js";
import type { MediaLitClient } from "./media.js";
import { escapeHtml } from "./system-mail.js";
import type { AppDb } from "./types.js";

/**
 * Real GDPR erasure of one learner's school account (the `erase_sendlit_contact`
 * job calls this once SendLit has forgotten the contact).
 *
 * Everything runs in one transaction, so a failure part-way leaves the account
 * exactly as it was and the job can simply run again. A second run, after the
 * account is gone, finds nothing and does nothing.
 *
 * What is kept on purpose, and why:
 * - payments, invoices and subscriptions, for tax law, detached from the person
 *   (no account link, no provider checkout link, no personal fields);
 * - other people's posts and comments, which only ever mention the learner by
 *   their own words;
 * - activity rows as anonymous counts (the overview and revenue figures);
 * - audit events, which hold only an opaque id that maps to nothing afterwards;
 * - cookie banner decisions, as anonymous entries (the consent id, categories,
 *   anonymized address and browser), so the school can still show what
 *   visitors agreed to; only the link to the learner goes.
 */

/** What replaces a post that other people have replied to. */
export const ERASED_POST_TITLE = "Deleted post";
export const ERASED_POST_BODY = "This post was deleted";
/** What replaces a comment that other people have replied to. */
export const ERASED_COMMENT_BODY = "This comment was deleted";
/** Marks anonymised activities; they keep their type and time for the counts. */
export const ERASED_ACTOR = "erased";
const ERASED_WEBHOOK_PAYLOAD = JSON.stringify({ redacted: "learner_erased" });
const ERASED_NAME_REPLACEMENT = "A learner";
/** The activity metadata the overview and revenue figures read. */
const ANONYMOUS_ACTIVITY_METADATA_KEYS = ["amountMinor", "currency"];

/** The job that deletes a file at MediaLit; its payload holds only the file id. */
export const DELETE_MEDIA_ASSET_JOB = "delete_media_asset";

export type LearnerErasureResult = {
  /** False when the account was already gone, so a repeat run did nothing. */
  erased: boolean;
  userDeleted: boolean;
  mediaFilesQueued: number;
};

/**
 * Runs one `delete_media_asset` job: deletes the file at MediaLit. A file that
 * is already gone counts as deleted, so a retry after a half-finished run is
 * harmless. Any other failure throws and the job is retried with backoff.
 */
export async function runDeleteMediaAssetJob(
  mediaLit: MediaLitClient | undefined,
  schoolId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const mediaLitId = payload.mediaLitId;
  if (typeof mediaLitId !== "string" || !mediaLitId) {
    throw new Error("invalid_delete_media_asset_payload");
  }
  if (!mediaLit) throw new Error("media_service_unavailable");
  try {
    await mediaLit.deleteAsset({ schoolId, mediaLitId });
  } catch (error) {
    if (error instanceof Error && error.message === "medialit_request_failed_404") return;
    throw error;
  }
}

function positionOf(needle: string, haystack: SQL | ReturnType<typeof sql>): SQL {
  return sql`position(lower(${needle}) in lower(${haystack})) > 0`;
}

/**
 * Comments of the learner that must stay as a neutral placeholder because
 * someone else's comment still hangs beneath them. Every other comment of the
 * learner is deleted. A learner comment is kept when any surviving comment is
 * its child, which keeps whole branches from being cut in two.
 */
export function commentsToKeep(
  comments: ReadonlyArray<{ id: string; parentCommentId: string | null }>,
  ownIds: ReadonlySet<string>,
): Set<string> {
  const childrenOf = new Map<string, string[]>();
  for (const comment of comments) {
    if (!comment.parentCommentId) continue;
    const children = childrenOf.get(comment.parentCommentId) ?? [];
    children.push(comment.id);
    childrenOf.set(comment.parentCommentId, children);
  }
  const keep = new Set<string>();
  const decided = new Map<string, boolean>();
  const survives = (id: string, path: Set<string>): boolean => {
    if (!ownIds.has(id)) return true;
    const known = decided.get(id);
    if (known !== undefined) return known;
    if (path.has(id)) return false;
    path.add(id);
    const result = (childrenOf.get(id) ?? []).some((child) => survives(child, path));
    path.delete(id);
    decided.set(id, result);
    return result;
  };
  for (const id of ownIds) if (survives(id, new Set())) keep.add(id);
  return keep;
}

async function eraseCommunityContent(
  tx: AppDb,
  input: { schoolId: string; accountId: string },
  now: Date,
): Promise<void> {
  const { schoolId, accountId } = input;
  const ownComments = await tx
    .select({
      id: schema.communityComments.id,
      postId: schema.communityComments.postId,
    })
    .from(schema.communityComments)
    .where(
      and(
        eq(schema.communityComments.schoolId, schoolId),
        eq(schema.communityComments.schoolAccountId, accountId),
      ),
    );
  const ownPosts = await tx
    .select({ id: schema.communityPosts.id })
    .from(schema.communityPosts)
    .where(
      and(
        eq(schema.communityPosts.schoolId, schoolId),
        eq(schema.communityPosts.schoolAccountId, accountId),
      ),
    );

  const deletedEntityIds: string[] = [];
  const clearedEntityIds: string[] = [];
  /** Posts whose polls lose every vote. */
  const clearedPollIds: string[] = [];

  // Comments first: whether a post keeps its thread depends on who is left.
  if (ownComments.length > 0) {
    const postIds = [...new Set(ownComments.map((comment) => comment.postId))];
    const threads = await tx
      .select({
        id: schema.communityComments.id,
        parentCommentId: schema.communityComments.parentCommentId,
      })
      .from(schema.communityComments)
      .where(inArray(schema.communityComments.postId, postIds));
    const own = new Set(ownComments.map((comment) => comment.id));
    const keep = commentsToKeep(threads, own);
    const removeIds = [...own].filter((id) => !keep.has(id));
    const keepIds = [...keep];
    if (keepIds.length > 0) {
      await tx
        .update(schema.communityComments)
        .set({
          content: ERASED_COMMENT_BODY,
          editedAt: null,
          deletedAt: now,
          updatedAt: now,
        })
        .where(inArray(schema.communityComments.id, keepIds));
      clearedEntityIds.push(...keepIds);
    }
    if (removeIds.length > 0) {
      await tx
        .delete(schema.communityComments)
        .where(inArray(schema.communityComments.id, removeIds));
      deletedEntityIds.push(...removeIds);
    }
  }

  for (const post of ownPosts) {
    const [others] = await tx
      .select({ id: schema.communityComments.id })
      .from(schema.communityComments)
      .where(
        and(
          eq(schema.communityComments.postId, post.id),
          or(
            sql`${schema.communityComments.schoolAccountId} IS NULL`,
            ne(schema.communityComments.schoolAccountId, accountId),
          ),
        ),
      )
      .limit(1);
    if (others) {
      await tx
        .update(schema.communityPosts)
        .set({
          title: ERASED_POST_TITLE,
          content: ERASED_POST_BODY,
          gifUrls: [],
          videoUrls: [],
          // The poll's question and options are the learner's words too.
          poll: null,
          editedAt: null,
          updatedAt: now,
        })
        .where(eq(schema.communityPosts.id, post.id));
      await tx
        .delete(schema.communityPollVotes)
        .where(eq(schema.communityPollVotes.postId, post.id));
      clearedEntityIds.push(post.id);
      clearedPollIds.push(post.id);
    } else {
      // Nobody else took part: the post goes, with anything still beneath it.
      const remaining = await tx
        .select({ id: schema.communityComments.id })
        .from(schema.communityComments)
        .where(eq(schema.communityComments.postId, post.id));
      deletedEntityIds.push(post.id, ...remaining.map((comment) => comment.id));
      await tx.delete(schema.communityPosts).where(eq(schema.communityPosts.id, post.id));
    }
  }

  const touched = [...deletedEntityIds, ...clearedEntityIds];
  if (touched.length > 0) {
    await tx
      .delete(schema.mediaReferences)
      .where(
        and(
          eq(schema.mediaReferences.schoolId, schoolId),
          eq(schema.mediaReferences.resourceType, "community_content"),
          inArray(schema.mediaReferences.resourceInternalId, touched),
        ),
      );
  }
  // Points other members earned from what goes now: the learner's reactions to
  // their content, and votes in the learner's cleared polls (#993). The
  // learner's own ledger goes with their account.
  const ownReactions = await tx
    .select({ id: schema.communityReactions.id })
    .from(schema.communityReactions)
    .where(
      and(
        eq(schema.communityReactions.schoolId, schoolId),
        eq(schema.communityReactions.schoolAccountId, accountId),
      ),
    );
  await revokeCommunityPoints(
    tx,
    {
      schoolId,
      sourceIds: [...ownReactions.map((row) => row.id), ...clearedPollIds, ...deletedEntityIds],
    },
    { now: () => now },
  );
  if (deletedEntityIds.length > 0) {
    // Other people's reactions and reports about content that no longer exists.
    await tx
      .delete(schema.communityReactions)
      .where(inArray(schema.communityReactions.entityId, deletedEntityIds));
    await tx
      .delete(schema.communityReports)
      .where(inArray(schema.communityReports.contentId, deletedEntityIds));
  }
}

/**
 * Deletes the learner's direct conversations, with the messages of both
 * sides: a 1:1 conversation can't be kept without the learner, and their
 * words are in it. Reports about those messages go too. Blocks the learner
 * made or was subject to go with the account.
 */
async function eraseDirectMessages(
  tx: AppDb,
  input: { schoolId: string; accountId: string },
): Promise<void> {
  const conversations = await tx
    .select({ id: schema.communityConversations.id })
    .from(schema.communityConversations)
    .where(
      and(
        eq(schema.communityConversations.schoolId, input.schoolId),
        or(
          eq(schema.communityConversations.firstAccountId, input.accountId),
          eq(schema.communityConversations.secondAccountId, input.accountId),
        ),
      ),
    );
  if (conversations.length === 0) return;
  const conversationIds = conversations.map((row) => row.id);
  const messages = await tx
    .select({ id: schema.communityDirectMessages.id })
    .from(schema.communityDirectMessages)
    .where(inArray(schema.communityDirectMessages.conversationId, conversationIds));
  if (messages.length > 0) {
    await tx.delete(schema.communityReports).where(
      and(
        eq(schema.communityReports.contentType, "message"),
        inArray(
          schema.communityReports.contentId,
          messages.map((row) => row.id),
        ),
      ),
    );
  }
  await tx
    .delete(schema.communityConversations)
    .where(inArray(schema.communityConversations.id, conversationIds));
}

/**
 * Deletes the learner's own uploads and avatar from the media catalog and
 * queues the files for deletion at MediaLit, where a remote failure is
 * retried. Media a school admin uploaded has no learner account on it and is
 * never touched.
 */
async function eraseLearnerMedia(
  tx: AppDb,
  input: { schoolId: string; accountId: string },
  clock: Clock,
): Promise<number> {
  const files = await tx
    .select({ id: schema.media.id, mediaLitId: schema.media.mediaLitId })
    .from(schema.media)
    .where(
      and(
        eq(schema.media.schoolId, input.schoolId),
        eq(schema.media.createdBySchoolAccountId, input.accountId),
      ),
    );
  const now = clock.now();
  for (const file of files) {
    await tx.insert(schema.integrationOutboxJobs).values({
      id: uuidv7(clock),
      schoolId: input.schoolId,
      provider: "platform",
      type: DELETE_MEDIA_ASSET_JOB,
      payload: { mediaLitId: file.mediaLitId },
      status: "pending",
      attempts: 0,
      revision: 1,
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
    });
  }
  if (files.length > 0) {
    await tx.delete(schema.media).where(
      inArray(
        schema.media.id,
        files.map((file) => file.id),
      ),
    );
  }
  await tx
    .delete(schema.mediaUploadReservations)
    .where(eq(schema.mediaUploadReservations.schoolAccountId, input.accountId));
  return files.length;
}

/**
 * Detaches the learner's purchases from them. The rows stay (tax law) and so
 * does what the school owner sees in revenue and invoices; only the link to
 * the person, and anything that identifies them, goes.
 */
async function detachPurchases(
  tx: AppDb,
  input: { schoolId: string; accountId: string; email: string; matchEmail: boolean },
  now: Date,
): Promise<void> {
  const productCheckouts = await tx
    .select({
      id: schema.storefrontCheckoutAttempts.id,
      publicId: schema.storefrontCheckoutAttempts.publicId,
      providerCheckoutId: schema.storefrontCheckoutAttempts.providerCheckoutId,
    })
    .from(schema.storefrontCheckoutAttempts)
    .where(eq(schema.storefrontCheckoutAttempts.schoolAccountId, input.accountId));
  const communityCheckouts = await tx
    .select({
      id: schema.communityCheckoutAttempts.id,
      publicId: schema.communityCheckoutAttempts.publicId,
      providerCheckoutId: schema.communityCheckoutAttempts.providerCheckoutId,
    })
    .from(schema.communityCheckoutAttempts)
    .where(eq(schema.communityCheckoutAttempts.schoolAccountId, input.accountId));

  // Everything a provider webhook for this learner can name.
  const webhookKeys = new Set<string>();
  const addKey = (value: string | null | undefined) => {
    if (value) webhookKeys.add(value);
  };
  for (const checkout of [...productCheckouts, ...communityCheckouts]) {
    addKey(checkout.id);
    addKey(checkout.publicId);
    addKey(checkout.providerCheckoutId);
  }
  const productIds = productCheckouts.map((checkout) => checkout.id);
  const communityIds = communityCheckouts.map((checkout) => checkout.id);
  if (productIds.length > 0) {
    for (const row of await tx
      .select({
        paymentId: schema.storefrontPayments.providerPaymentId,
        publicId: schema.storefrontPayments.publicId,
      })
      .from(schema.storefrontPayments)
      .where(inArray(schema.storefrontPayments.checkoutId, productIds))) {
      addKey(row.paymentId);
      addKey(row.publicId);
    }
    for (const row of await tx
      .select({ id: schema.storefrontSubscriptions.providerSubscriptionId })
      .from(schema.storefrontSubscriptions)
      .where(inArray(schema.storefrontSubscriptions.checkoutId, productIds))) {
      addKey(row.id);
    }
    for (const row of await tx
      .select({ id: schema.storefrontInvoices.providerInvoiceId })
      .from(schema.storefrontInvoices)
      .where(inArray(schema.storefrontInvoices.checkoutId, productIds))) {
      addKey(row.id);
    }
    await tx
      .update(schema.storefrontInvoices)
      .set({ pdfUrl: null, hostedInvoiceUrl: null, updatedAt: now })
      .where(inArray(schema.storefrontInvoices.checkoutId, productIds));
    await tx
      .update(schema.storefrontCheckoutAttempts)
      .set({ schoolAccountId: null, providerCheckoutUrl: null, updatedAt: now })
      .where(inArray(schema.storefrontCheckoutAttempts.id, productIds));
  }
  if (communityIds.length > 0) {
    for (const row of await tx
      .select({
        paymentId: schema.communityPayments.providerPaymentId,
        publicId: schema.communityPayments.publicId,
      })
      .from(schema.communityPayments)
      .where(inArray(schema.communityPayments.checkoutId, communityIds))) {
      addKey(row.paymentId);
      addKey(row.publicId);
    }
    for (const row of await tx
      .select({ id: schema.communitySubscriptions.providerSubscriptionId })
      .from(schema.communitySubscriptions)
      .where(inArray(schema.communitySubscriptions.checkoutId, communityIds))) {
      addKey(row.id);
    }
    for (const row of await tx
      .select({ id: schema.communityInvoices.providerInvoiceId })
      .from(schema.communityInvoices)
      .where(inArray(schema.communityInvoices.checkoutId, communityIds))) {
      addKey(row.id);
    }
    await tx
      .update(schema.communityCheckoutAttempts)
      .set({ schoolAccountId: null, providerCheckoutUrl: null, updatedAt: now })
      .where(inArray(schema.communityCheckoutAttempts.id, communityIds));
  }

  // Raw provider webhooks carry the buyer's name and email. The event id, type
  // and status stay, so a redelivery is still recognised and dropped.
  const matches: SQL[] = [...webhookKeys].map(
    (key) => sql`position(${key} in ${schema.storefrontWebhookEvents.payload}) > 0`,
  );
  if (input.matchEmail) {
    matches.push(positionOf(input.email, sql`${schema.storefrontWebhookEvents.payload}`));
  }
  if (matches.length > 0) {
    await tx
      .update(schema.storefrontWebhookEvents)
      .set({ payload: ERASED_WEBHOOK_PAYLOAD })
      .where(or(...matches));
  }
}

/** Anonymises the learner's activities, keeping the counts the overview reads. */
async function anonymiseActivities(
  tx: AppDb,
  input: { schoolId: string; accountId: string; publicId: string; email: string },
): Promise<void> {
  const ids = [input.accountId, input.publicId];
  const keys = sql.join(
    ANONYMOUS_ACTIVITY_METADATA_KEYS.map((key) => sql`${key}`),
    sql`, `,
  );
  await tx.execute(sql`
    UPDATE activities
    SET actor_id = CASE WHEN actor_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
                        THEN ${ERASED_ACTOR} ELSE actor_id END,
        entity_id = CASE WHEN entity_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
                         THEN NULL ELSE entity_id END,
        metadata = COALESCE(
          (SELECT jsonb_object_agg(e.key, e.value)
             FROM jsonb_each(activities.metadata) AS e
            WHERE e.key IN (${keys})),
          '{}'::jsonb),
        dedupe_key = 'erased:' || id::text
    WHERE school_id = ${input.schoolId}
      AND (
        actor_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
        OR entity_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
        OR position(lower(${input.email}) in lower(metadata::text)) > 0
      )
  `);
}

/**
 * A Postgres pattern for a name standing on its own: not inside a longer word,
 * an address or a path.
 */
function wholeNamePattern(name: string): string {
  const literal = name.replace(/[\\^$.|?*+()[\]{}-]/g, "\\$&");
  return `(?<![[:alnum:]_/@.=&?#-])${literal}(?![[:alnum:]_/@=-]|[.][[:alnum:]])`;
}

/**
 * Removes the learner's name and email from the text of staff notifications
 * (a sale alert says who bought) and from queued or sent mail and sync jobs:
 * jobs about the learner go, and staff mail that merely names them is reworded.
 */
async function scrubSchoolRecords(
  tx: AppDb,
  input: {
    schoolId: string;
    accountId: string;
    email: string;
    displayName: string;
    currentJobId: string | null;
  },
  now: Date,
): Promise<void> {
  const { email } = input;
  // Digest items waiting for a daily email copy the notification's words.
  for (const table of [sql`learner_notification_digest_items`, sql`notifications`]) {
    await tx.execute(sql`
      UPDATE ${table}
      SET title = replace(title, ${email}, ${ERASED_NAME_REPLACEMENT}),
          body = replace(body, ${email}, ${ERASED_NAME_REPLACEMENT})
      WHERE school_id = ${input.schoolId}
        AND (position(${email} in title) > 0 OR position(${email} in body) > 0)
    `);
  }
  // The name is whatever the learner typed, so only whole occurrences of it in
  // text people read are replaced, never part of a word, a link or a job's own
  // fields.
  const name = input.displayName.trim();
  const named = name.length >= 3 ? wholeNamePattern(name) : null;
  if (named) {
    for (const table of [sql`learner_notification_digest_items`, sql`notifications`]) {
      await tx.execute(sql`
        UPDATE ${table}
        SET title = regexp_replace(title, ${named}, ${ERASED_NAME_REPLACEMENT}, 'g'),
            body = regexp_replace(body, ${named}, ${ERASED_NAME_REPLACEMENT}, 'g')
        WHERE school_id = ${input.schoolId}
          AND (title ~ ${named} OR body ~ ${named})
      `);
    }
  }

  // Jobs that name the account, or whose mail or event carries its address.
  // None may linger, queued or finished, once the account is gone.
  const mentionsLearner = or(
    sql`${schema.integrationOutboxJobs.payload}->>'schoolAccountId' = ${input.accountId}`,
    positionOf(input.email, sql`${schema.integrationOutboxJobs.payload}::text`),
  )!;
  await tx
    .delete(schema.integrationOutboxJobs)
    .where(
      and(
        eq(schema.integrationOutboxJobs.schoolId, input.schoolId),
        mentionsLearner,
        input.currentJobId
          ? ne(schema.integrationOutboxJobs.id, input.currentJobId)
          : undefined,
      ),
    );

  // Mail queued for staff about the learner ("X bought Y") names them too.
  if (named) {
    // In the HTML the name is escaped, and only text outside tags is mail copy.
    const namedInHtml = `${wholeNamePattern(escapeHtml(name))}(?![^<]*>)`;
    await tx.execute(sql`
      UPDATE integration_outbox_jobs
      SET payload = payload || jsonb_strip_nulls(jsonb_build_object(
        'subject', regexp_replace(payload->>'subject', ${named}, ${ERASED_NAME_REPLACEMENT}, 'g'),
        'text', regexp_replace(payload->>'text', ${named}, ${ERASED_NAME_REPLACEMENT}, 'g'),
        'html', regexp_replace(payload->>'html', ${namedInHtml}, ${ERASED_NAME_REPLACEMENT}, 'g')
      ))
      WHERE school_id = ${input.schoolId}
        AND type = 'send_system_email'
        AND (
          payload->>'subject' ~ ${named}
          OR payload->>'text' ~ ${named}
          OR payload->>'html' ~ ${namedInHtml}
        )
        ${input.currentJobId ? sql`AND id <> ${input.currentJobId}` : sql``}
    `);
  }

  await tx
    .delete(schema.schoolLoginCodes)
    .where(
      and(
        eq(schema.schoolLoginCodes.schoolId, input.schoolId),
        sql`lower(${schema.schoolLoginCodes.email}) = lower(${input.email})`,
      ),
    );
  await tx
    .delete(schema.invitations)
    .where(
      and(
        eq(schema.invitations.schoolId, input.schoolId),
        sql`lower(${schema.invitations.normalizedEmail}) = lower(${input.email})`,
      ),
    );
  // Open invitations this person sent end with their account.
  await tx
    .update(schema.invitations)
    .set({ status: "revoked", revokedAt: now, updatedAt: now })
    .where(
      and(
        eq(schema.invitations.schoolId, input.schoolId),
        eq(schema.invitations.invitedBySchoolAccountId, input.accountId),
        eq(schema.invitations.status, "pending"),
      ),
    );
  // Throttling records hold the learner's email (sign-in codes, keyed by the
  // requesting IP address) or their account id (uploads). They only matter
  // for a short window, so they go rather than being rewritten.
  await tx
    .delete(schema.rateLimitEvents)
    .where(
      and(
        eq(schema.rateLimitEvents.schoolId, input.schoolId),
        or(
          sql`lower(${schema.rateLimitEvents.subjectId}) = lower(${input.email})`,
          eq(schema.rateLimitEvents.subjectId, input.accountId),
          eq(schema.rateLimitEvents.userId, input.accountId),
        ),
      ),
    );
  // Cookie banner decisions stay as anonymous entries, detached from the person.
  await tx
    .update(schema.cookieConsentLog)
    .set({ schoolAccountId: null })
    .where(
      and(
        eq(schema.cookieConsentLog.schoolId, input.schoolId),
        eq(schema.cookieConsentLog.schoolAccountId, input.accountId),
      ),
    );
  // A discount code's use still counts toward its limit, without the person.
  await tx
    .update(schema.couponRedemptions)
    .set({ schoolAccountId: null })
    .where(
      and(
        eq(schema.couponRedemptions.schoolId, input.schoolId),
        eq(schema.couponRedemptions.schoolAccountId, input.accountId),
      ),
    );
  // Sign-in security events keep their action and time; the learner's email
  // and any other detail in them go.
  await tx.execute(sql`
    UPDATE school_sso_events
    SET metadata = '{}'::jsonb
    WHERE school_id = ${input.schoolId}
      AND (
        actor_school_account_id = ${input.accountId}
        OR position(lower(${input.email}) in lower(metadata::text)) > 0
      )
  `);
}

/**
 * Deletes the platform login (email, name, photo, linked accounts, sessions)
 * once nothing uses it. It is never deleted while the person has another
 * school account, or is, or was just, staff or owner of any school, or has
 * content a school still depends on.
 */
export async function deleteAuthUserIfUnused(
  tx: AppDb,
  input: { userId: string; email: string; wasStaff: boolean },
): Promise<boolean> {
  if (input.wasStaff) return false;
  const [stillHasAccount] = await tx
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.userId, input.userId))
    .limit(1);
  if (stillHasAccount) return false;
  const [trial] = await tx
    .select({ id: schema.schoolTrials.id })
    .from(schema.schoolTrials)
    .where(eq(schema.schoolTrials.userId, input.userId))
    .limit(1);
  if (trial) return false;
  try {
    // A savepoint: content a school created under this login (products, plans)
    // restricts the delete, and that must leave the login alone, not abort the
    // whole erasure.
    await tx.transaction(async (savepoint) => {
      const inner = savepoint as unknown as AppDb;
      await inner
        .delete(schema.verification)
        .where(
          or(
            sql`lower(${schema.verification.identifier}) = lower(${input.email})`,
            // The counters of staff-code-limits.ts end in the address.
            sql`(${schema.verification.identifier} LIKE 'staff-code-%'
              AND right(${schema.verification.identifier}, length(${input.email}) + 1) = ':' || lower(${input.email}))`,
          ),
        );
      await inner.delete(schema.user).where(eq(schema.user.id, input.userId));
    });
    return true;
  } catch (error) {
    if (isForeignKeyViolation(error)) return false;
    throw error;
  }
}

function isForeignKeyViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; current && depth < 5; depth += 1) {
    const candidate = current as { code?: unknown; cause?: unknown; message?: unknown };
    if (candidate.code === "23503") return true;
    if (
      typeof candidate.message === "string" &&
      candidate.message.includes("violates foreign key constraint")
    ) {
      return true;
    }
    current = candidate.cause;
  }
  return false;
}

/**
 * Erases one learner's school account and every trace of them that is not kept
 * on purpose (see the top of this file). Safe to run again after a failure.
 */
export async function eraseLearnerAccount(
  tx: AppDb,
  input: { schoolId: string; schoolAccountId: string; currentJobId?: string | null },
  clock: Clock,
): Promise<LearnerErasureResult> {
  const [account] = await tx
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.id, input.schoolAccountId),
        eq(schema.schoolAccounts.schoolId, input.schoolId),
      ),
    )
    .limit(1);
  if (!account) return { erased: false, userDeleted: false, mediaFilesQueued: 0 };

  const now = clock.now();
  const [staffRole] = await tx
    .select({ id: schema.memberships.id })
    .from(schema.memberships)
    .where(eq(schema.memberships.schoolAccountId, account.id))
    .limit(1);
  const wasStaff = Boolean(staffRole);

  await eraseCommunityContent(tx, { schoolId: input.schoolId, accountId: account.id }, now);
  await eraseDirectMessages(tx, { schoolId: input.schoolId, accountId: account.id });
  const mediaFilesQueued = await eraseLearnerMedia(
    tx,
    { schoolId: input.schoolId, accountId: account.id },
    clock,
  );

  // Whether this is the person's last school account decides how far the
  // search for their email in raw provider payloads goes.
  const [otherAccount] = await tx
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.userId, account.userId),
        ne(schema.schoolAccounts.id, account.id),
      ),
    )
    .limit(1);
  await detachPurchases(
    tx,
    {
      schoolId: input.schoolId,
      accountId: account.id,
      email: account.email,
      matchEmail: !otherAccount,
    },
    now,
  );
  await anonymiseActivities(tx, {
    schoolId: input.schoolId,
    accountId: account.id,
    publicId: account.publicId,
    email: account.email,
  });
  await scrubSchoolRecords(
    tx,
    {
      schoolId: input.schoolId,
      accountId: account.id,
      email: account.email,
      displayName: account.displayName,
      currentJobId: input.currentJobId ?? null,
    },
    now,
  );

  await tx.delete(schema.schoolAccounts).where(eq(schema.schoolAccounts.id, account.id));
  const userDeleted = await deleteAuthUserIfUnused(tx, {
    userId: account.userId,
    email: account.email,
    wasStaff,
  });
  return { erased: true, userDeleted, mediaFilesQueued };
}

