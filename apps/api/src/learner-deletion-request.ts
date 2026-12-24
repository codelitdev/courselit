import {
  type Clock,
  createPlatformError,
  type PlatformError,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import { and, eq, isNotNull } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { createAdminNotification } from "./notifications.js";
import { parsePermissions } from "./permissions.js";
import { assertRateLimit } from "./rate-limit.js";
import { isSchoolOwnerAccount } from "./storefront-plan.js";
import type { AppDb } from "./types.js";

/** Staff notification type for a learner asking to have their account deleted. */
export const ACCOUNT_DELETION_REQUESTED_NOTIFICATION_TYPE =
  "account_deletion_requested";

/**
 * A repeated request inside this window changes nothing; after it, the school
 * is told again, so a request the team missed can be sent once more.
 */
export const DELETION_REQUEST_REMINDER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Withdrawing a request lets the learner ask again at once, a few times a day.
 * Withdrawing itself is never refused.
 */
export const DELETION_REQUEST_RATE_LIMIT = { windowMs: 24 * 60 * 60 * 1000, limit: 3 };

type Account = typeof schema.schoolAccounts.$inferSelect;

/** The owner and every team member who can delete contacts. */
async function deletionRequestRecipients(db: AppDb, schoolId: string) {
  const members = await db
    .select({
      schoolAccountId: schema.memberships.schoolAccountId,
      isOwner: schema.memberships.isOwner,
      permissions: schema.memberships.permissions,
    })
    .from(schema.memberships)
    .where(eq(schema.memberships.schoolId, schoolId));
  return members
    .filter(
      (member) =>
        member.isOwner || parsePermissions(member.permissions).has("contacts:delete"),
    )
    .map((member) => member.schoolAccountId);
}

/** Tells the owner and everyone who can delete contacts about one learner's request. */
async function notifyDeletionRequestRecipients(
  db: AppDb,
  schoolId: string,
  account: Account,
  clock: Clock,
  message: { title: string; body: (who: string) => string },
) {
  const name = account.displayName.trim();
  const who = name && name !== account.email ? `${name} (${account.email})` : account.email;
  for (const schoolAccountId of await deletionRequestRecipients(db, schoolId)) {
    // A team member asking to leave is not told about their own request.
    if (schoolAccountId === account.id) continue;
    await createAdminNotification(
      db,
      { schoolId, schoolAccountId },
      {
        type: ACCOUNT_DELETION_REQUESTED_NOTIFICATION_TYPE,
        title: message.title,
        body: message.body(who),
        href: `/contacts/${encodeURIComponent(account.publicId)}`,
      },
      clock,
    );
  }
}

/**
 * A signed-in learner asks the school to delete their account. Nothing is
 * deleted here: the request is recorded on the account, written to the audit
 * log, and the owner and everyone who can delete contacts are notified in the
 * app and by email (their notification settings permitting), with a link to
 * the contact, where they export the data if asked and remove the contact.
 *
 * The school's owner cannot be deleted, so their request is refused.
 */
export async function requestLearnerAccountDeletion(
  db: AppDb,
  session: { schoolId: string; account: Account; requestId: string },
  clock: Clock,
): Promise<
  | { ok: true; value: { deletionRequestedAt: string } }
  | { ok: false; error: PlatformError }
> {
  const { schoolId, account } = session;
  if (await isSchoolOwnerAccount(db, schoolId, account.id)) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "school_owner" },
      }),
    };
  }
  const now = clock.now();
  return db.transaction(async (tx) => {
    // Locked, so of two requests at once the second sees the first.
    const [current] = await tx
      .select({ deletionRequestedAt: schema.schoolAccounts.deletionRequestedAt })
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.id, account.id),
          eq(schema.schoolAccounts.schoolId, schoolId),
        ),
      )
      .for("update");
    if (!current) {
      return { ok: false as const, error: createPlatformError("unauthenticated") };
    }
    const previous = current.deletionRequestedAt;
    if (previous && now.getTime() - previous.getTime() < DELETION_REQUEST_REMINDER_MS) {
      return { ok: true as const, value: { deletionRequestedAt: serializeDate(previous) } };
    }
    const limited = await assertRateLimit(
      tx as unknown as AppDb,
      {
        schoolId,
        userId: account.id,
        scope: "account_deletion",
        action: "request",
        subjectId: account.id,
        ...DELETION_REQUEST_RATE_LIMIT,
      },
      clock,
    );
    if (!limited.ok) return limited;
    await tx
      .update(schema.schoolAccounts)
      .set({ deletionRequestedAt: now })
      .where(eq(schema.schoolAccounts.id, account.id));
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId,
      actorId: account.publicId,
      action: "contact.deletion_requested",
      resourceType: "contact",
      resourceId: account.publicId,
      requestId: session.requestId,
      createdAt: now,
    });

    await notifyDeletionRequestRecipients(tx, schoolId, account, clock, {
      title: previous ? "Account deletion requested again" : "Account deletion requested",
      body: (who) =>
        `${who} asked you to delete their account and personal data. Export their data first if they asked for a copy, then remove the contact.`,
    });
    return { ok: true as const, value: { deletionRequestedAt: serializeDate(now) } };
  });
}

/**
 * The learner withdraws their deletion request. The request is cleared, the
 * withdrawal goes in the audit log, and everyone who was told about the
 * request is told it is withdrawn, so nobody removes the contact by mistake.
 * Without a pending request nothing changes.
 */
export async function cancelLearnerAccountDeletionRequest(
  db: AppDb,
  session: { schoolId: string; account: Account; requestId: string },
  clock: Clock,
): Promise<
  { ok: true; value: { deletionRequestedAt: null } } | { ok: false; error: PlatformError }
> {
  const { schoolId, account } = session;
  if (!account.deletionRequestedAt) {
    return { ok: true, value: { deletionRequestedAt: null } };
  }
  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(schema.schoolAccounts)
      .set({ deletionRequestedAt: null })
      .where(
        and(
          eq(schema.schoolAccounts.id, account.id),
          eq(schema.schoolAccounts.schoolId, schoolId),
          isNotNull(schema.schoolAccounts.deletionRequestedAt),
        ),
      )
      .returning({ id: schema.schoolAccounts.id });
    // Already withdrawn by a request that won the race.
    if (!updated) return { ok: true as const, value: { deletionRequestedAt: null } };
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId,
      actorId: account.publicId,
      action: "contact.deletion_request_withdrawn",
      resourceType: "contact",
      resourceId: account.publicId,
      requestId: session.requestId,
      createdAt: clock.now(),
    });
    await notifyDeletionRequestRecipients(tx, schoolId, account, clock, {
      title: "Account deletion request withdrawn",
      body: (who) =>
        `${who} withdrew their request to delete their account. Keep the contact.`,
    });
    return { ok: true as const, value: { deletionRequestedAt: null } };
  });
}
