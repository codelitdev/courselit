/**
 * The community welcome flow for new members:
 * - the owner's welcome message, emailed once when a member joins and shown
 *   once in the app on their first visit;
 * - a getting-started checklist on Home (complete your profile, introduce
 *   yourself, leave a first comment) that the member can dismiss, and that
 *   doubles as the prompt to fill in their profile.
 *
 * The member's progress lives on their community membership
 * (`learner_memberships`): `welcomeEmailSentAt`, `welcomeSeenAt` and
 * `onboardingDismissedAt`. A member a creator invited gets the welcome message
 * in the invite email rather than in an email of its own.
 */
import {
  type Clock,
  createPlatformError,
  type PlatformError,
  type PlatformRequestContext,
  uuidv7,
} from "@codelitdev/platform";
import {
  communityProfileComplete,
  communityWelcomeParagraphs,
} from "@courselit/api-contract";
import { createLearnerTranslator } from "@courselit/learner-i18n";
import { and, eq, isNull, or } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { LearnerMembershipRow } from "./learner-memberships.js";
import { schoolSiteUrl } from "./membership-events.js";
import type { CourseLitPermission } from "./permissions.js";
import { withoutLinks } from "./plain-text-links.js";
import {
  platformMailTier,
  queueSchoolEmail,
  renderSchoolEmail,
} from "./school-emails.js";
import type { AppDb } from "./types.js";

type AdminContext = PlatformRequestContext<string, string, CourseLitPermission>;
type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };
type CommunityRow = typeof schema.communities.$inferSelect;

export type CommunityWelcomeSettingsDto = {
  communityId: string;
  message: string;
  checklistEnabled: boolean;
};

export type LearnerCommunityWelcomeDto = {
  communityId: string;
  communityName: string;
  message: string;
  messageSeen: boolean;
  checklistEnabled: boolean;
  checklistDismissed: boolean;
  steps: {
    completeProfile: boolean;
    introduceYourself: boolean;
    firstComment: boolean;
  };
};

export type CommunityWelcomeViewer = {
  schoolId: string;
  /** The viewer's school account (internal id). */
  learnerId: string;
};

function forbidden(): Result<never> {
  return { ok: false, error: createPlatformError("forbidden") };
}

function notFound(): Result<never> {
  return { ok: false, error: createPlatformError("not_found") };
}

async function loadCommunity(db: AppDb, schoolId: string, idOrSlug: string) {
  const [row] = await db
    .select()
    .from(schema.communities)
    .where(
      and(
        eq(schema.communities.schoolId, schoolId),
        or(
          eq(schema.communities.publicId, idOrSlug),
          eq(schema.communities.slug, idOrSlug),
        ),
        isNull(schema.communities.deletedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

// ---------------------------------------------------------------------------
// Welcome email
// ---------------------------------------------------------------------------

/**
 * The welcome message as it's emailed. A school on a trial, or without a
 * plan, gets no links in it; members still see them in the app.
 */
export function emailedWelcomeMessage(message: string, lastPlan: unknown): string {
  return platformMailTier(lastPlan) === "trial" ? withoutLinks(message) : message;
}

/** The welcome email's subject, paragraphs and button, from the owner's message. */
export function communityWelcomeEmail(input: {
  communityName: string;
  message: string;
  origin: string;
  locale: string;
}): {
  subject: string;
  paragraphs: string[];
  button: { label: string; url: string };
  lang: string;
} | null {
  const paragraphs = communityWelcomeParagraphs(input.message);
  if (paragraphs.length === 0) return null;
  const { locale, t } = createLearnerTranslator(input.locale);
  return {
    subject: t("emails.communityWelcome.subject", { community: input.communityName }),
    paragraphs,
    button: {
      label: t("emails.communityWelcome.button"),
      url: `${input.origin}/dashboard`,
    },
    lang: locale,
  };
}

/**
 * Emails a member the community's welcome message, from the school, the
 * first time their membership becomes active. Called by
 * `queueMembershipEvents`, so system writes marked `silent` (plan
 * reconciliation and the like) never send it. A membership is welcomed once:
 * leaving and rejoining, or a renewal after a failed payment, sends nothing.
 */
export async function queueCommunityWelcomeEmail(
  db: AppDb,
  membership: Pick<
    LearnerMembershipRow,
    "schoolId" | "schoolAccountId" | "entityId" | "isIncludedInPlan"
  >,
  clock: Clock,
): Promise<void> {
  if (membership.isIncludedInPlan) return;
  const [community] = await db
    .select({
      name: schema.communities.name,
      enabled: schema.communities.enabled,
      welcomeMessage: schema.communities.welcomeMessage,
    })
    .from(schema.communities)
    .where(
      and(
        eq(schema.communities.schoolId, membership.schoolId),
        eq(schema.communities.publicId, membership.entityId),
        isNull(schema.communities.deletedAt),
      ),
    )
    .limit(1);
  if (
    !community?.enabled ||
    communityWelcomeParagraphs(community.welcomeMessage).length === 0
  )
    return;
  const [recipient] = await db
    .select({
      email: schema.schoolAccounts.email,
      status: schema.schoolAccounts.status,
      schoolName: schema.schools.name,
      locale: schema.schools.locale,
      lastPlan: schema.schools.lastPlan,
    })
    .from(schema.schoolAccounts)
    .innerJoin(schema.schools, eq(schema.schools.id, schema.schoolAccounts.schoolId))
    .where(
      and(
        eq(schema.schoolAccounts.id, membership.schoolAccountId),
        eq(schema.schoolAccounts.schoolId, membership.schoolId),
      ),
    )
    .limit(1);
  if (recipient?.status !== "active") return;
  const message = emailedWelcomeMessage(community.welcomeMessage, recipient.lastPlan);
  if (communityWelcomeParagraphs(message).length === 0) return;
  const origin = await schoolSiteUrl(db, membership.schoolId);
  if (!origin) return;
  // Claim the membership's one welcome before queueing, so two writes
  // activating it at once can't both send.
  const claimed = await claimCommunityWelcome(db, membership, clock);
  if (!claimed) return;
  const email = communityWelcomeEmail({
    communityName: community.name,
    message,
    origin,
    locale: recipient.locale,
  });
  if (!email) return;
  const rendered = renderSchoolEmail({
    schoolName: recipient.schoolName,
    lang: email.lang,
    paragraphs: email.paragraphs,
    button: email.button,
  });
  await queueSchoolEmail(
    db,
    membership.schoolId,
    {
      to: recipient.email,
      subject: email.subject,
      ...rendered,
      idempotencyKey: `community-welcome:${claimed}`,
    },
    clock,
  );
}

/**
 * Marks the member's community membership as welcomed, once. Returns the
 * membership's public id, or null when it was already welcomed.
 */
async function claimCommunityWelcome(
  db: AppDb,
  membership: Pick<LearnerMembershipRow, "schoolId" | "schoolAccountId" | "entityId">,
  clock: Clock,
): Promise<string | null> {
  const claimed = await db
    .update(schema.learnerMemberships)
    .set({ welcomeEmailSentAt: clock.now() })
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, membership.schoolId),
        eq(schema.learnerMemberships.schoolAccountId, membership.schoolAccountId),
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.entityId, membership.entityId),
        eq(schema.learnerMemberships.isIncludedInPlan, false),
        isNull(schema.learnerMemberships.welcomeEmailSentAt),
      ),
    )
    .returning({ publicId: schema.learnerMemberships.publicId });
  return claimed[0]?.publicId ?? null;
}

/**
 * The welcome message's paragraphs for an invited member, who gets it in the
 * invite email instead of a separate welcome email (the invite activates the
 * membership, so both would arrive at once). Claims the membership's one
 * welcome; returns nothing when the community is offline, its message is
 * empty, or the member was already welcomed (say, before leaving).
 */
export async function claimInvitedMemberWelcome(
  db: AppDb,
  membership: Pick<LearnerMembershipRow, "schoolId" | "schoolAccountId" | "entityId">,
  community: { enabled: boolean; welcomeMessage: string },
  clock: Clock,
): Promise<string[]> {
  if (!community.enabled) return [];
  if (communityWelcomeParagraphs(community.welcomeMessage).length === 0) return [];
  const [school] = await db
    .select({ lastPlan: schema.schools.lastPlan })
    .from(schema.schools)
    .where(eq(schema.schools.id, membership.schoolId))
    .limit(1);
  const paragraphs = communityWelcomeParagraphs(
    emailedWelcomeMessage(community.welcomeMessage, school?.lastPlan),
  );
  if (paragraphs.length === 0) return [];
  return (await claimCommunityWelcome(db, membership, clock)) ? paragraphs : [];
}

// ---------------------------------------------------------------------------
// Admin: settings
// ---------------------------------------------------------------------------

function settingsDto(community: CommunityRow): CommunityWelcomeSettingsDto {
  return {
    communityId: community.publicId,
    message: community.welcomeMessage,
    checklistEnabled: community.onboardingChecklist,
  };
}

export async function getCommunityWelcomeSettings(
  db: AppDb,
  context: AdminContext,
  communityId: string,
): Promise<Result<CommunityWelcomeSettingsDto>> {
  if (!context.tenantId || !context.permissions.has("communities:read"))
    return forbidden();
  const community = await loadCommunity(db, context.tenantId, communityId);
  if (!community) return notFound();
  return { ok: true, value: settingsDto(community) };
}

export async function updateCommunityWelcomeSettings(
  db: AppDb,
  context: AdminContext,
  communityId: string,
  input: { message?: string; checklistEnabled?: boolean },
  clock: Clock,
): Promise<Result<CommunityWelcomeSettingsDto>> {
  if (!context.tenantId || !context.permissions.has("communities:write"))
    return forbidden();
  const schoolId = context.tenantId;
  const community = await loadCommunity(db, schoolId, communityId);
  if (!community) return notFound();
  const now = clock.now();
  const updates: Partial<typeof schema.communities.$inferInsert> = { updatedAt: now };
  if (input.message !== undefined) updates.welcomeMessage = input.message.trim();
  if (input.checklistEnabled !== undefined) {
    updates.onboardingChecklist = input.checklistEnabled;
  }
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(schema.communities)
      .set(updates)
      .where(
        and(
          eq(schema.communities.id, community.id),
          eq(schema.communities.schoolId, schoolId),
        ),
      )
      .returning();
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId,
      actorId: context.principalId,
      action: "community.welcome_updated",
      resourceType: "community",
      resourceId: community.publicId,
      requestId: context.requestId,
      createdAt: now,
    });
    return row!;
  });
  return { ok: true, value: settingsDto(updated) };
}

// ---------------------------------------------------------------------------
// Learner: welcome message and checklist
// ---------------------------------------------------------------------------

/** The viewer's active, direct membership of the community, with its welcome state. */
async function ownMembership(
  db: AppDb,
  viewer: CommunityWelcomeViewer,
  communityId: string,
): Promise<
  Result<{
    community: CommunityRow;
    membership: typeof schema.learnerMemberships.$inferSelect;
  }>
> {
  const community = await loadCommunity(db, viewer.schoolId, communityId);
  if (!community?.enabled) return notFound();
  const [membership] = await db
    .select()
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, viewer.schoolId),
        eq(schema.learnerMemberships.schoolAccountId, viewer.learnerId),
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.entityId, community.publicId),
        eq(schema.learnerMemberships.isIncludedInPlan, false),
        eq(schema.learnerMemberships.status, "active"),
      ),
    )
    .limit(1);
  if (!membership) return forbidden();
  return { ok: true, value: { community, membership } };
}

async function onboardingSteps(
  db: AppDb,
  viewer: CommunityWelcomeViewer,
  community: CommunityRow,
): Promise<LearnerCommunityWelcomeDto["steps"]> {
  const [[account], [post], [comment]] = await Promise.all([
    db
      .select({ avatar: schema.schoolAccounts.avatar, bio: schema.schoolAccounts.bio })
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.id, viewer.learnerId),
          eq(schema.schoolAccounts.schoolId, viewer.schoolId),
        ),
      )
      .limit(1),
    db
      .select({ id: schema.communityPosts.id })
      .from(schema.communityPosts)
      .where(
        and(
          eq(schema.communityPosts.schoolId, viewer.schoolId),
          eq(schema.communityPosts.communityId, community.id),
          eq(schema.communityPosts.schoolAccountId, viewer.learnerId),
          isNull(schema.communityPosts.deletedAt),
        ),
      )
      .limit(1),
    db
      .select({ id: schema.communityComments.id })
      .from(schema.communityComments)
      .where(
        and(
          eq(schema.communityComments.schoolId, viewer.schoolId),
          eq(schema.communityComments.communityId, community.id),
          eq(schema.communityComments.schoolAccountId, viewer.learnerId),
          isNull(schema.communityComments.deletedAt),
        ),
      )
      .limit(1),
  ]);
  return {
    completeProfile: communityProfileComplete({
      hasAvatar: Boolean(account?.avatar),
      bio: account?.bio ?? "",
    }),
    introduceYourself: Boolean(post),
    firstComment: Boolean(comment),
  };
}

function learnerWelcomeDto(
  community: CommunityRow,
  membership: { welcomeSeenAt: Date | null; onboardingDismissedAt: Date | null },
  steps: LearnerCommunityWelcomeDto["steps"],
): LearnerCommunityWelcomeDto {
  return {
    communityId: community.publicId,
    communityName: community.name,
    message: community.welcomeMessage,
    messageSeen: membership.welcomeSeenAt !== null,
    checklistEnabled: community.onboardingChecklist,
    checklistDismissed: membership.onboardingDismissedAt !== null,
    steps,
  };
}

export async function getLearnerCommunityWelcome(
  db: AppDb,
  viewer: CommunityWelcomeViewer,
  communityId: string,
): Promise<Result<LearnerCommunityWelcomeDto>> {
  const access = await ownMembership(db, viewer, communityId);
  if (!access.ok) return access;
  const { community, membership } = access.value;
  const steps = await onboardingSteps(db, viewer, community);
  return { ok: true, value: learnerWelcomeDto(community, membership, steps) };
}

export async function updateLearnerCommunityWelcome(
  db: AppDb,
  viewer: CommunityWelcomeViewer,
  communityId: string,
  input: { messageSeen?: true; checklistDismissed?: true },
  clock: Clock,
): Promise<Result<LearnerCommunityWelcomeDto>> {
  const access = await ownMembership(db, viewer, communityId);
  if (!access.ok) return access;
  const { community, membership } = access.value;
  const now = clock.now();
  const next = {
    welcomeSeenAt: input.messageSeen
      ? (membership.welcomeSeenAt ?? now)
      : membership.welcomeSeenAt,
    onboardingDismissedAt: input.checklistDismissed
      ? (membership.onboardingDismissedAt ?? now)
      : membership.onboardingDismissedAt,
  };
  if (
    next.welcomeSeenAt !== membership.welcomeSeenAt ||
    next.onboardingDismissedAt !== membership.onboardingDismissedAt
  ) {
    await db
      .update(schema.learnerMemberships)
      .set(next)
      .where(eq(schema.learnerMemberships.id, membership.id));
  }
  const steps = await onboardingSteps(db, viewer, community);
  return { ok: true, value: learnerWelcomeDto(community, next, steps) };
}
