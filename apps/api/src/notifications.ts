import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import { and, count, desc, eq, inArray, isNull, lt, or } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { getLearnerPushConfig, pushLearnerNotification } from "./learner-push.js";
import {
  DIGEST_NOTIFICATION_TYPES,
  holdNotificationForDigest,
  holdsForDigest,
  learnerEmailDelivery,
} from "./notification-digest.js";
import {
  effectiveEmailEnabled,
  LEARNER_NOTIFICATION_TYPES,
  type NotificationEmailPriority,
  notificationEmailPriority,
} from "./notification-email-policy.js";
import { publishNotification } from "./notification-stream.js";
import {
  EMAIL_BATCH_SIZE,
  insertInBatches,
  type LearnerNotificationEmail,
  queueLearnerNotificationEmails,
} from "./school-email-batch.js";
import { type NotificationEmailContent, queueNotificationEmail } from "./school-emails.js";
import type { AppDb } from "./types.js";

export { LEARNER_NOTIFICATION_TYPES };
export type LearnerNotificationType = (typeof LEARNER_NOTIFICATION_TYPES)[number];

/** What staff are notified about. */
export const STAFF_NOTIFICATION_TYPES = [
  "community_post_created",
  "community_comment",
  "community_reply",
  "community_mention",
  "community_direct_message",
  "community_content_reported",
  "community_membership_requested",
  "community_joined",
  "new_sale",
  "new_enrolment",
  "community_member_left",
  "checkout_refused",
  "plan_change_cancel_failed",
  "account_deletion_requested",
] as const;
export type StaffNotificationType = (typeof STAFF_NOTIFICATION_TYPES)[number];

export type StaffNotificationPreferenceDto = {
  type: StaffNotificationType;
  appEnabled: boolean;
  emailEnabled: boolean;
};

export type NotificationDto = {
  id: string;
  type: string;
  title: string;
  body: string;
  href: string | null;
  readAt: string | null;
  createdAt: string;
};

export type LearnerNotificationDto = NotificationDto;

type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

export type LearnerNotificationTarget = {
  schoolId: string;
  schoolAccountId?: string;
  learnerId?: string;
};

function targetAccountId(target: LearnerNotificationTarget): string {
  const id = target.schoolAccountId ?? target.learnerId;
  if (!id) throw new Error("Target schoolAccountId is required");
  return id;
}

export type AdminNotificationTarget = {
  schoolId: string;
  schoolAccountId?: string;
  adminUserId?: string;
};

type NotificationTarget = LearnerNotificationTarget | AdminNotificationTarget;

export type LearnerNotificationPreferenceDto = {
  type: LearnerNotificationType;
  appEnabled: boolean;
  emailEnabled: boolean;
};

function encodeCursor(date: Date, id: string) {
  return Buffer.from(`${date.toISOString()}|${id}`).toString("base64url");
}

function decodeCursor(value: string | undefined) {
  if (!value) return null;
  const decoded = Buffer.from(value, "base64url").toString("utf8");
  const separator = decoded.lastIndexOf("|");
  if (separator < 1) return null;
  const date = new Date(decoded.slice(0, separator));
  const id = decoded.slice(separator + 1);
  return !Number.isNaN(date.getTime()) && id ? { date, id } : null;
}

function toDto(row: typeof schema.notifications.$inferSelect): NotificationDto {
  return {
    id: row.publicId,
    type: row.type,
    title: row.title,
    body: row.body,
    href: row.href,
    readAt: row.readAt ? serializeDate(row.readAt) : null,
    createdAt: serializeDate(row.createdAt),
  };
}

async function resolveAdminAccountId(
  db: AppDb,
  target: AdminNotificationTarget,
): Promise<string> {
  if (target.schoolAccountId) return target.schoolAccountId;
  if (target.adminUserId) {
    const [membership] = await db
      .select({ schoolAccountId: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .innerJoin(
        schema.memberships,
        eq(schema.memberships.schoolAccountId, schema.schoolAccounts.id),
      )
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, target.schoolId),
          eq(schema.schoolAccounts.userId, target.adminUserId),
        ),
      )
      .limit(1);
    if (membership?.schoolAccountId) {
      return membership.schoolAccountId;
    }
  }
  throw new Error("Target schoolAccountId could not be resolved");
}

export async function createAdminNotification(
  db: AppDb,
  target: AdminNotificationTarget,
  input: {
    type: string;
    title: string;
    body: string;
    href?: string | null;
    /** Richer content for the email than the in-app title and body. */
    email?: NotificationEmailContent;
    /** Show it in the app only, whatever the recipient's email preference. */
    skipEmail?: boolean;
  },
  clock: Clock,
) {
  const accountId = await resolveAdminAccountId(db, target);
  const [preference] = await db
    .select({
      appEnabled: schema.staffNotificationPreferences.appEnabled,
      emailEnabled: schema.staffNotificationPreferences.emailEnabled,
    })
    .from(schema.staffNotificationPreferences)
    .innerJoin(
      schema.memberships,
      eq(schema.memberships.id, schema.staffNotificationPreferences.membershipId),
    )
    .where(
      and(
        eq(schema.staffNotificationPreferences.schoolId, target.schoolId),
        eq(schema.memberships.schoolAccountId, accountId),
        eq(schema.staffNotificationPreferences.type, input.type),
      ),
    )
    .limit(1);

  const now = clock.now();
  const row = {
    id: uuidv7(clock),
    publicId: createPublicId("ntf", clock),
    schoolId: target.schoolId,
    schoolAccountId: accountId,
    type: input.type,
    title: input.title,
    body: input.body,
    href: input.href ?? null,
    readAt: null,
    createdAt: now,
  };
  if (
    !input.skipEmail &&
    effectiveEmailEnabled("staff", input.type, preference?.emailEnabled)
  ) {
    await queueNotificationEmail(
      db,
      {
        schoolId: target.schoolId,
        schoolAccountId: accountId,
        audience: "admin",
        notificationId: row.publicId,
        type: row.type,
        title: row.title,
        body: row.body,
        href: row.href,
        email: input.email,
      },
      clock,
    );
  }
  if (preference && !preference.appEnabled) return null;

  await db.insert(schema.notifications).values(row);
  const notification = toDto(row);
  publishNotification({
    audience: "admin",
    schoolId: target.schoolId,
    recipientId: accountId,
    notification,
  });
  return notification;
}

export async function createSchoolAdminNotifications(
  db: AppDb,
  schoolId: string,
  input: {
    type: string;
    title: string;
    body: string;
    href?: string | null;
    excludeSchoolAccountId?: string;
  },
  clock: Clock,
) {
  const admins = await db
    .select({ schoolAccountId: schema.memberships.schoolAccountId })
    .from(schema.memberships)
    .where(eq(schema.memberships.schoolId, schoolId));
  await Promise.all(
    admins
      .filter(
        (admin) =>
          Boolean(admin.schoolAccountId) &&
          admin.schoolAccountId !== input.excludeSchoolAccountId,
      )
      .map((admin) =>
        createAdminNotification(
          db,
          { schoolId, schoolAccountId: admin.schoolAccountId! },
          input,
          clock,
        ),
      ),
  );
}

export async function createLearnerNotification(
  db: AppDb,
  target: LearnerNotificationTarget,
  input: {
    type: string;
    title: string;
    body: string;
    href?: string | null;
    /** Richer content for the email than the in-app title and body. */
    email?: NotificationEmailContent;
    /** A quote of what was written, listed with the notification in a digest. */
    detail?: string | null;
    /** How the email competes for the school's daily cap; by type when unset. */
    emailPriority?: NotificationEmailPriority;
  },
  clock: Clock,
) {
  const preference = await db
    .select({
      appEnabled: schema.learnerNotificationPreferences.appEnabled,
      emailEnabled: schema.learnerNotificationPreferences.emailEnabled,
    })
    .from(schema.learnerNotificationPreferences)
    .where(
      and(
        eq(schema.learnerNotificationPreferences.schoolId, target.schoolId),
        eq(
          schema.learnerNotificationPreferences.schoolAccountId,
          targetAccountId(target),
        ),
        eq(schema.learnerNotificationPreferences.type, input.type),
      ),
    )
    .limit(1);
  const now = clock.now();
  const row = {
    id: uuidv7(clock),
    publicId: createPublicId("ntf", clock),
    schoolId: target.schoolId,
    schoolAccountId: targetAccountId(target),
    type: input.type,
    title: input.title,
    body: input.body,
    href: input.href ?? null,
    readAt: null,
    createdAt: now,
  };
  const emailTarget = { schoolId: target.schoolId, schoolAccountId: row.schoolAccountId };
  const emailEnabled = effectiveEmailEnabled(
    "learner",
    input.type,
    preference[0]?.emailEnabled,
  );
  // Learners on the daily digest get community activity in one email a day.
  const heldForDigest =
    emailEnabled &&
    DIGEST_NOTIFICATION_TYPES.has(input.type) &&
    holdsForDigest(input.type, await learnerEmailDelivery(db, emailTarget));
  if (heldForDigest) {
    await holdNotificationForDigest(
      db,
      emailTarget,
      {
        notificationId: row.publicId,
        type: row.type,
        title: row.title,
        body: row.body,
        href: row.href,
        detail: input.detail ?? null,
      },
      clock,
    );
  } else if (emailEnabled) {
    await queueNotificationEmail(
      db,
      {
        schoolId: target.schoolId,
        schoolAccountId: row.schoolAccountId,
        audience: "learner",
        notificationId: row.publicId,
        type: row.type,
        title: row.title,
        body: row.body,
        href: row.href,
        email: input.email,
        priority: input.emailPriority ?? notificationEmailPriority(input.type),
      },
      clock,
    );
  }
  if (preference[0] && !preference[0].appEnabled) return null;

  await db.insert(schema.notifications).values(row);
  const notification = toDto(row);
  publishNotification({
    audience: "learner",
    schoolId: target.schoolId,
    recipientId: targetAccountId(target),
    notification,
  });
  // Push follows the in-app channel. Not awaited: a community post can notify
  // every member, and the push services must not hold up the request.
  void pushLearnerNotification(
    db,
    { schoolId: target.schoolId, schoolAccountId: row.schoolAccountId },
    {
      id: notification.id,
      type: notification.type,
      title: notification.title,
      body: notification.body,
      href: notification.href,
    },
  );
  return notification;
}

export type LearnerNotificationInput = {
  schoolAccountId: string;
  type: string;
  title: string;
  body: string;
  href?: string | null;
  /** Richer content for the email than the in-app title and body. */
  email?: NotificationEmailContent;
  /** A quote of what was written, listed with the notification in a digest. */
  detail?: string | null;
  /** How the email competes for the school's daily cap; by type when unset. */
  emailPriority?: NotificationEmailPriority;
  /** Show it in the app (and the daily digest) only, without an email of its own. */
  skipEmail?: boolean;
};

export type CreatedLearnerNotifications = {
  /** The in-app notifications written, one per recipient whose app channel is on. */
  notifications: Array<{ schoolAccountId: string; notification: NotificationDto }>;
  /** Publishes them to open notification streams and sends push. Call once
   * the writes are committed. */
  deliver(): void;
};

/**
 * `createLearnerNotification` for many learners of one school, in a fixed
 * number of queries: preferences, digest settings and recipients are read
 * for everyone at once, and notifications, digest items and emails are
 * written in batches. Each learner gets exactly what the one-at-a-time
 * function would give them (notification-fanout.test.ts compares them). The
 * caller delivers the result (stream and push) after committing.
 */
export async function createLearnerNotifications(
  db: AppDb,
  schoolId: string,
  inputs: readonly LearnerNotificationInput[],
  clock: Clock,
): Promise<CreatedLearnerNotifications> {
  const created: CreatedLearnerNotifications["notifications"] = [];
  if (inputs.length === 0) return { notifications: created, deliver() {} };
  const accountIds = [...new Set(inputs.map((input) => input.schoolAccountId))];
  const types = [...new Set(inputs.map((input) => input.type))];
  const batches: string[][] = [];
  for (let i = 0; i < accountIds.length; i += EMAIL_BATCH_SIZE) {
    batches.push(accountIds.slice(i, i + EMAIL_BATCH_SIZE));
  }
  const preferences = new Map<string, { appEnabled: boolean; emailEnabled: boolean }>();
  const daily = new Set<string>();
  const needsDelivery = types.some((type) => DIGEST_NOTIFICATION_TYPES.has(type));
  for (const batch of batches) {
    const [preferenceRows, settingRows] = await Promise.all([
      db
        .select({
          schoolAccountId: schema.learnerNotificationPreferences.schoolAccountId,
          type: schema.learnerNotificationPreferences.type,
          appEnabled: schema.learnerNotificationPreferences.appEnabled,
          emailEnabled: schema.learnerNotificationPreferences.emailEnabled,
        })
        .from(schema.learnerNotificationPreferences)
        .where(
          and(
            eq(schema.learnerNotificationPreferences.schoolId, schoolId),
            inArray(schema.learnerNotificationPreferences.schoolAccountId, batch),
            inArray(schema.learnerNotificationPreferences.type, types),
          ),
        ),
      needsDelivery
        ? db
            .select({
              schoolAccountId: schema.learnerNotificationSettings.schoolAccountId,
              emailDelivery: schema.learnerNotificationSettings.emailDelivery,
            })
            .from(schema.learnerNotificationSettings)
            .where(
              and(
                eq(schema.learnerNotificationSettings.schoolId, schoolId),
                inArray(schema.learnerNotificationSettings.schoolAccountId, batch),
              ),
            )
        : Promise.resolve([]),
    ]);
    for (const row of preferenceRows) {
      // One row per account and type; the first wins, as with `.limit(1)`.
      const key = `${row.schoolAccountId}:${row.type}`;
      if (!preferences.has(key)) preferences.set(key, row);
    }
    for (const row of settingRows) {
      if (row.emailDelivery === "daily") daily.add(row.schoolAccountId);
    }
  }

  const now = clock.now();
  const rows: Array<typeof schema.notifications.$inferInsert & { publicId: string }> = [];
  const digestItems: Array<typeof schema.learnerNotificationDigestItems.$inferInsert> = [];
  const emails: LearnerNotificationEmail[] = [];
  for (const input of inputs) {
    const preference = preferences.get(`${input.schoolAccountId}:${input.type}`);
    const row = {
      id: uuidv7(clock),
      publicId: createPublicId("ntf", clock),
      schoolId,
      schoolAccountId: input.schoolAccountId,
      type: input.type,
      title: input.title,
      body: input.body,
      href: input.href ?? null,
      readAt: null,
      createdAt: now,
    };
    const emailEnabled = effectiveEmailEnabled("learner", input.type, preference?.emailEnabled);
    // Learners on the daily digest get community activity in one email a day.
    const heldForDigest =
      emailEnabled &&
      DIGEST_NOTIFICATION_TYPES.has(input.type) &&
      holdsForDigest(input.type, daily.has(input.schoolAccountId) ? "daily" : "instant");
    if (heldForDigest) {
      digestItems.push({
        id: uuidv7(clock),
        schoolId,
        schoolAccountId: input.schoolAccountId,
        notificationId: row.publicId,
        type: row.type,
        title: row.title,
        body: row.body,
        href: row.href,
        detail: input.detail ?? null,
        createdAt: now,
        digestId: null,
        digestedAt: null,
        included: null,
      });
    } else if (emailEnabled && !input.skipEmail) {
      emails.push({
        schoolAccountId: input.schoolAccountId,
        notificationId: row.publicId,
        type: row.type,
        title: row.title,
        body: row.body,
        href: row.href,
        email: input.email,
        priority: input.emailPriority ?? notificationEmailPriority(input.type),
      });
    }
    if (preference && !preference.appEnabled) continue;
    rows.push(row);
    created.push({ schoolAccountId: input.schoolAccountId, notification: toDto(row) });
  }
  await insertInBatches(digestItems, (batch) =>
    db.insert(schema.learnerNotificationDigestItems).values(batch),
  );
  await queueLearnerNotificationEmails(db, schoolId, emails, clock);
  await insertInBatches(rows, (batch) => db.insert(schema.notifications).values(batch));

  return {
    notifications: created,
    deliver() {
      for (const { schoolAccountId, notification } of created) {
        publishNotification({
          audience: "learner",
          schoolId,
          recipientId: schoolAccountId,
          notification,
        });
      }
      if (created.length > 0 && getLearnerPushConfig().enabled) {
        // Push follows the in-app channel; only learners with a device are
        // looked up one by one. Not awaited, as in `createLearnerNotification`.
        void pushToSubscribed(db, schoolId, created);
      }
    },
  };
}

async function pushToSubscribed(
  db: AppDb,
  schoolId: string,
  created: CreatedLearnerNotifications["notifications"],
): Promise<void> {
  try {
    const accountIds = [...new Set(created.map((item) => item.schoolAccountId))];
    const subscribed = new Set<string>();
    for (let i = 0; i < accountIds.length; i += EMAIL_BATCH_SIZE) {
      const rows = await db
        .selectDistinct({ schoolAccountId: schema.learnerPushSubscriptions.schoolAccountId })
        .from(schema.learnerPushSubscriptions)
        .where(
          and(
            eq(schema.learnerPushSubscriptions.schoolId, schoolId),
            inArray(
              schema.learnerPushSubscriptions.schoolAccountId,
              accountIds.slice(i, i + EMAIL_BATCH_SIZE),
            ),
          ),
        );
      for (const row of rows) subscribed.add(row.schoolAccountId);
    }
    for (const { schoolAccountId, notification } of created) {
      if (!subscribed.has(schoolAccountId)) continue;
      void pushLearnerNotification(
        db,
        { schoolId, schoolAccountId },
        {
          id: notification.id,
          type: notification.type,
          title: notification.title,
          body: notification.body,
          href: notification.href,
        },
      );
    }
  } catch {
    // Push is best effort; `pushLearnerNotification` reports its own errors.
  }
}

export async function listLearnerNotificationPreferences(
  db: AppDb,
  target: LearnerNotificationTarget,
): Promise<{ items: LearnerNotificationPreferenceDto[] }> {
  const rows = await db
    .select({
      type: schema.learnerNotificationPreferences.type,
      appEnabled: schema.learnerNotificationPreferences.appEnabled,
      emailEnabled: schema.learnerNotificationPreferences.emailEnabled,
    })
    .from(schema.learnerNotificationPreferences)
    .where(
      and(
        eq(schema.learnerNotificationPreferences.schoolId, target.schoolId),
        eq(
          schema.learnerNotificationPreferences.schoolAccountId,
          targetAccountId(target),
        ),
      ),
    );
  const preferences = new Map(
    rows.map((row) => [
      row.type,
      { appEnabled: row.appEnabled, emailEnabled: row.emailEnabled },
    ]),
  );
  return {
    items: LEARNER_NOTIFICATION_TYPES.map((type) => ({
      type,
      appEnabled: preferences.get(type)?.appEnabled ?? true,
      emailEnabled: effectiveEmailEnabled("learner", type, preferences.get(type)?.emailEnabled),
    })),
  };
}

export async function updateLearnerNotificationPreference(
  db: AppDb,
  target: LearnerNotificationTarget,
  type: string,
  appEnabled: boolean,
  emailEnabled: boolean,
  clock: Clock,
): Promise<Result<LearnerNotificationPreferenceDto>> {
  if (!(LEARNER_NOTIFICATION_TYPES as readonly string[]).includes(type)) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  const now = clock.now();
  await db
    .insert(schema.learnerNotificationPreferences)
    .values({
      id: uuidv7(clock),
      schoolId: target.schoolId,
      schoolAccountId: targetAccountId(target),
      type,
      appEnabled,
      emailEnabled,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        schema.learnerNotificationPreferences.schoolId,
        schema.learnerNotificationPreferences.schoolAccountId,
        schema.learnerNotificationPreferences.type,
      ],
      set: { appEnabled, emailEnabled, updatedAt: now },
    });
  return {
    ok: true,
    value: {
      type: type as LearnerNotificationType,
      appEnabled,
      emailEnabled,
    },
  };
}

async function staffMembershipId(
  db: AppDb,
  target: AdminNotificationTarget,
): Promise<string | null> {
  const accountId = await resolveAdminAccountId(db, target).catch(() => null);
  if (!accountId) return null;
  const [membership] = await db
    .select({ id: schema.memberships.id })
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.schoolId, target.schoolId),
        eq(schema.memberships.schoolAccountId, accountId),
      ),
    )
    .limit(1);
  return membership?.id ?? null;
}

export async function listStaffNotificationPreferences(
  db: AppDb,
  target: AdminNotificationTarget,
): Promise<Result<{ items: StaffNotificationPreferenceDto[] }>> {
  const membershipId = await staffMembershipId(db, target);
  if (!membershipId) return { ok: false, error: createPlatformError("forbidden") };
  const rows = await db
    .select({
      type: schema.staffNotificationPreferences.type,
      appEnabled: schema.staffNotificationPreferences.appEnabled,
      emailEnabled: schema.staffNotificationPreferences.emailEnabled,
    })
    .from(schema.staffNotificationPreferences)
    .where(
      and(
        eq(schema.staffNotificationPreferences.schoolId, target.schoolId),
        eq(schema.staffNotificationPreferences.membershipId, membershipId),
      ),
    );
  const preferences = new Map(rows.map((row) => [row.type, row]));
  return {
    ok: true,
    value: {
      items: STAFF_NOTIFICATION_TYPES.map((type) => ({
        type,
        appEnabled: preferences.get(type)?.appEnabled ?? true,
        emailEnabled: effectiveEmailEnabled("staff", type, preferences.get(type)?.emailEnabled),
      })),
    },
  };
}

export async function updateStaffNotificationPreference(
  db: AppDb,
  target: AdminNotificationTarget,
  type: string,
  appEnabled: boolean,
  emailEnabled: boolean,
  clock: Clock,
): Promise<Result<StaffNotificationPreferenceDto>> {
  if (!(STAFF_NOTIFICATION_TYPES as readonly string[]).includes(type)) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  const membershipId = await staffMembershipId(db, target);
  if (!membershipId) return { ok: false, error: createPlatformError("forbidden") };
  const now = clock.now();
  await db
    .insert(schema.staffNotificationPreferences)
    .values({
      id: uuidv7(clock),
      schoolId: target.schoolId,
      membershipId,
      type,
      appEnabled,
      emailEnabled,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        schema.staffNotificationPreferences.schoolId,
        schema.staffNotificationPreferences.membershipId,
        schema.staffNotificationPreferences.type,
      ],
      set: { appEnabled, emailEnabled, updatedAt: now },
    });
  return {
    ok: true,
    value: { type: type as StaffNotificationType, appEnabled, emailEnabled },
  };
}

export async function listLearnerNotifications(
  db: AppDb,
  target: LearnerNotificationTarget,
  options: { cursor?: string; limit: number },
): Promise<
  Result<{ items: NotificationDto[]; nextCursor: string | null; total: number }>
> {
  const cursor = decodeCursor(options.cursor);
  if (options.cursor && !cursor) {
    return {
      ok: false,
      error: createPlatformError("validation_failed"),
    };
  }
  const baseConditions = [
    eq(schema.notifications.schoolId, target.schoolId),
    eq(schema.notifications.schoolAccountId, targetAccountId(target)),
  ];
  const conditions = [...baseConditions];
  if (cursor) {
    conditions.push(
      or(
        lt(schema.notifications.createdAt, cursor.date),
        and(
          eq(schema.notifications.createdAt, cursor.date),
          lt(schema.notifications.id, cursor.id),
        ),
      )!,
    );
  }
  const rows = await db
    .select()
    .from(schema.notifications)
    .where(and(...conditions))
    .orderBy(desc(schema.notifications.createdAt), desc(schema.notifications.id))
    .limit(options.limit + 1);
  const totalRows = await db
    .select({ total: count() })
    .from(schema.notifications)
    .where(and(...baseConditions));
  const page = rows.slice(0, options.limit);
  return {
    ok: true,
    value: {
      items: page.map(toDto),
      nextCursor:
        rows.length > options.limit && page.at(-1)
          ? encodeCursor(page.at(-1)!.createdAt, page.at(-1)!.id)
          : null,
      total: Number(totalRows[0]?.total ?? 0),
    },
  };
}

export async function listAdminNotifications(
  db: AppDb,
  target: AdminNotificationTarget,
  options: { cursor?: string; limit: number },
): Promise<Result<{ items: NotificationDto[]; nextCursor: string | null }>> {
  const cursor = decodeCursor(options.cursor);
  if (options.cursor && !cursor) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  const accountId = await resolveAdminAccountId(db, target);
  const conditions = [
    eq(schema.notifications.schoolId, target.schoolId),
    eq(schema.notifications.schoolAccountId, accountId),
  ];
  if (cursor) {
    conditions.push(
      or(
        lt(schema.notifications.createdAt, cursor.date),
        and(
          eq(schema.notifications.createdAt, cursor.date),
          lt(schema.notifications.id, cursor.id),
        ),
      )!,
    );
  }
  const rows = await db
    .select()
    .from(schema.notifications)
    .where(and(...conditions))
    .orderBy(desc(schema.notifications.createdAt), desc(schema.notifications.id))
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  return {
    ok: true,
    value: {
      items: page.map(toDto),
      nextCursor:
        rows.length > options.limit && page.at(-1)
          ? encodeCursor(page.at(-1)!.createdAt, page.at(-1)!.id)
          : null,
    },
  };
}

export async function markLearnerNotificationRead(
  db: AppDb,
  target: LearnerNotificationTarget,
  notificationPublicId: string,
  clock: Clock,
): Promise<Result<NotificationDto>> {
  const rows = await db
    .select()
    .from(schema.notifications)
    .where(
      and(
        eq(schema.notifications.schoolId, target.schoolId),
        eq(schema.notifications.schoolAccountId, targetAccountId(target)),
        eq(schema.notifications.publicId, notificationPublicId),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return { ok: false, error: createPlatformError("not_found") };
  const readAt = row.readAt ?? clock.now();
  await db
    .update(schema.notifications)
    .set({ readAt })
    .where(eq(schema.notifications.id, row.id));
  return { ok: true, value: toDto({ ...row, readAt }) };
}

export async function markAllLearnerNotificationsRead(
  db: AppDb,
  target: LearnerNotificationTarget,
  clock: Clock,
) {
  await db
    .update(schema.notifications)
    .set({ readAt: clock.now() })
    .where(
      and(
        eq(schema.notifications.schoolId, target.schoolId),
        eq(schema.notifications.schoolAccountId, targetAccountId(target)),
        isNull(schema.notifications.readAt),
      ),
    );
  return { ok: true as const, value: { updated: true } };
}

export async function markAdminNotificationRead(
  db: AppDb,
  target: AdminNotificationTarget,
  notificationPublicId: string,
  clock: Clock,
): Promise<Result<NotificationDto>> {
  const rows = await db
    .select()
    .from(schema.notifications)
    .where(
      and(
        eq(schema.notifications.schoolId, target.schoolId),
        eq(
          schema.notifications.schoolAccountId,
          await resolveAdminAccountId(db, target),
        ),
        eq(schema.notifications.publicId, notificationPublicId),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return { ok: false, error: createPlatformError("not_found") };
  const readAt = row.readAt ?? clock.now();
  await db
    .update(schema.notifications)
    .set({ readAt })
    .where(eq(schema.notifications.id, row.id));
  return { ok: true, value: toDto({ ...row, readAt }) };
}

export async function markAllAdminNotificationsRead(
  db: AppDb,
  target: AdminNotificationTarget,
  clock: Clock,
) {
  await db
    .update(schema.notifications)
    .set({ readAt: clock.now() })
    .where(
      and(
        eq(schema.notifications.schoolId, target.schoolId),
        eq(
          schema.notifications.schoolAccountId,
          await resolveAdminAccountId(db, target),
        ),
        isNull(schema.notifications.readAt),
      ),
    );
  return { ok: true as const, value: { updated: true } };
}
