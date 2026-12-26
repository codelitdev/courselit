import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import { and, asc, eq, gt, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { ActivityType, recordActivity } from "./activities.js";
import { lessonUnlockAt, sectionUnlockAt } from "./catalog.js";
import { issueCertificateIfComplete } from "./certificates.js";
import { uploadedAvatar, userPicture } from "./account-images.js";
import * as schema from "./db/schema/index.js";
import { isUniqueViolation } from "./db/unique-violation.js";
import { normalizeEmail } from "./invitations.js";
import {
  activeProductMembership,
  findLearnerMembership,
  upsertLearnerMembership,
} from "./learner-memberships.js";
import { notifyFreeEnrolment } from "./purchase-notifications.js";
import { queueAccessGrantedEmail, queueLeadMagnetEmail } from "./school-emails.js";
import { type LearnerProfileFields, readLearnerProfile } from "./learner-profile.js";
import { type SendLitConfig, sendLitConfig } from "./sendlit-client.js";
import { type MarketingConsent, MarketingConsentSource } from "./marketing-consent.js";
import {
  isAssetOfMedia,
  type MediaLitAsset,
  type MediaLitClient,
  type MediaLitDerivatives,
} from "./media.js";
import {
  includedInActiveCommunityPlan,
  type ProductDto,
  productFeaturedImageFor,
} from "./products.js";
import { productSubscriptionsForMemberships } from "./product-subscriptions.js";
import { loadSchoolByPublicId } from "./schools.js";
import {
  isProfileLinkUrl,
  type MediaRef,
  PROFILE_HEADLINE_MAX,
  PROFILE_LINKS_MAX,
  PROFILE_LOCATION_MAX,
  type ProductSubscription,
  type ProfileLink,
} from "@courselit/api-contract";
import { safeProfileLinks } from "./community-directory.js";
import {
  hasLessonQuiz,
  lastLiveSessionStart,
  lessonMediaUses,
  readLessonQuiz,
} from "@courselit/lesson-content";
import {
  queueSendLitContactSync,
  setContactMarketingSubscription,
  subscribeNewsletter,
} from "./contacts.js";
import { CONTACT_PUBLIC_ID_PREFIX } from "./public-id-prefixes.js";
import {
  deleteShadowUserIfOrphaned,
  isShadowUser,
  isShadowUserEmail,
} from "./shadow-users.js";
import { sessionMethodAllowed } from "./sign-in-policy.js";
import type { AppDb } from "./types.js";
import { reportError } from "./telemetry.js";

/** How a learner proved who they are to a school. */
export type LearnerAuthenticationMethod = "email" | "google" | "sso";

export const LEARNER_SESSION_COOKIE = "courselit.learner.session";
// When cookies are secure the learner session is a `__Host-` cookie (Secure,
// Path=/, no Domain), so a sibling subdomain cannot plant one for the parent.
export const SECURE_LEARNER_SESSION_COOKIE = `__Host-${LEARNER_SESSION_COOKIE}`;

/** Secure when the public API URL is https (same rule as the Google routes). */
export function isSecureCookieUrl(publicApiUrl: string): boolean {
  return new URL(publicApiUrl).protocol === "https:";
}

export function learnerSessionCookieName(secure: boolean): string {
  return secure ? SECURE_LEARNER_SESSION_COOKIE : LEARNER_SESSION_COOKIE;
}
export const LOGIN_NONCE_COOKIE = "courselit.login.nonce";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type LearnerDto = {
  id: string;
  schoolId: string;
  email: string;
  name: string;
  avatarMediaId: string | null;
  image: string | null;
  bio: string;
  headline: string;
  location: string;
  links: ProfileLink[];
  emailUpdatesEnabled: boolean;
  deletionRequestedAt: string | null;
};

export type LearnerMembershipDto = {
  id: string;
  schoolId: string;
  entityType: "product" | "community";
  entityId: string;
  paymentPlanId: string | null;
  status: "active" | "payment_failed" | "expired" | "pending" | "rejected" | "paused" | "banned";
  role: "comment" | "post" | "moderate" | null;
  subscriptionId: string | null;
  subscriptionMethod: string | null;
  joiningReason: string;
  rejectionReason: string | null;
  isIncludedInPlan: boolean;
};

export type ProgressDto = {
  lessonId: string;
  membershipId: string;
  startedAt: string;
  completedAt: string;
  courseCompleted: boolean;
  certificateId: string | null;
};

export type LessonProgressDto = {
  lessonId: string;
  membershipId: string;
  startedAt: string;
  completedAt: string | null;
};

export type LearnerLessonMediaDto = {
  id: string;
  lessonType: (typeof schema.lessons.$inferSelect)["type"];
  url: string;
  thumbnailUrl: string | null;
  fileName: string;
  mimeType: string;
  byteSize: number;
  /** HLS, the web MP4 and captions, for video and audio, as MediaLit reports
   * them now. Their URLs expire like `url` for private files. */
  derivatives?: MediaLitDerivatives;
};

export type LearnerProductDto = ProductDto & {
  totalLessons: number;
  completedLessonsCount: number;
  certificateId: string | null;
  downloaded: boolean;
  subscription: ProductSubscription | null;
};

export type LearnerSession = {
  schoolAccount: typeof schema.schoolAccounts.$inferSelect;
  learner: typeof schema.schoolAccounts.$inferSelect & { name: string };
  school: typeof schema.schools.$inferSelect;
  sessionId: string;
  /**
   * The platform user behind the school account. For an `sso` learner it can
   * be a real platform user, so it must only ever be used inside school-scoped
   * queries; never on `user`, `session`, `account`, `selected_schools` or
   * `memberships` (a test scans the source for this).
   */
  userId: string;
  authenticationMethod: LearnerAuthenticationMethod;
};

export function digestToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function latestUnlockAt(...dates: (Date | null)[]): Date | null {
  return dates.reduce<Date | null>((latest, date) => {
    if (!date) return latest;
    return !latest || date > latest ? date : latest;
  }, null);
}

async function sectionAccessForLesson(
  db: AppDb,
  lesson: typeof schema.lessons.$inferSelect,
  accessStartedAt: Date,
): Promise<{ required: boolean; availableAt: Date | null }> {
  if (!lesson.sectionId) return { required: false, availableAt: null };
  const sections = await db
    .select()
    .from(schema.productSections)
    .where(eq(schema.productSections.productId, lesson.productId))
    .orderBy(asc(schema.productSections.position));
  const section = sections.find((candidate) => candidate.id === lesson.sectionId);
  if (!section?.dripEnabled) return { required: false, availableAt: null };
  return {
    required: true,
    availableAt: sectionUnlockAt(sections, section.id, accessStartedAt),
  };
}

async function activeProductMembershipForLesson(
  db: AppDb,
  input: { schoolId: string; schoolAccountId: string; productPublicId: string },
) {
  const rows = await db
    .select({ membership: schema.learnerMemberships })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, input.schoolId),
        eq(schema.learnerMemberships.schoolAccountId, input.schoolAccountId),
        eq(schema.learnerMemberships.entityType, "product"),
        eq(schema.learnerMemberships.entityId, input.productPublicId),
        eq(schema.learnerMemberships.status, "active"),
      ),
    )
    .limit(1);
  return rows[0]?.membership ?? null;
}

type LessonMediaViewer =
  | { kind: "public" }
  | { kind: "preview" }
  | { kind: "learner"; schoolAccountId?: string; learnerId?: string };

export async function getLearnerLessonMedia(
  db: AppDb,
  client: MediaLitClient,
  input: {
    schoolId: string;
    productPublicId: string;
    lessonPublicId: string;
    /**
     * One media item the lesson uses (its own media or one in its content).
     * Without it, the lesson's own media. Either way the lesson's access rules
     * apply, and media the lesson doesn't reference is not found (L5).
     */
    mediaPublicId?: string;
    viewer: LessonMediaViewer;
  },
  now: Date,
): Promise<
  { ok: true; value: LearnerLessonMediaDto } | { ok: false; error: PlatformError }
> {
  const rows = await db
    .select({ lesson: schema.lessons, product: schema.products })
    .from(schema.lessons)
    .innerJoin(schema.products, eq(schema.products.id, schema.lessons.productId))
    .where(
      and(
        eq(schema.lessons.schoolId, input.schoolId),
        eq(schema.lessons.publicId, input.lessonPublicId),
        eq(schema.products.schoolId, input.schoolId),
        eq(schema.products.publicId, input.productPublicId),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return { ok: false, error: createPlatformError("not_found") };

  const preview = input.viewer.kind === "preview";
  if (
    !preview &&
    (row.product.status !== "published" || row.lesson.status !== "published")
  ) {
    return { ok: false, error: createPlatformError("not_found") };
  }

  let enrolled = false;
  let membershipStartedAt: Date | null = null;
  if (input.viewer.kind === "learner") {
    const accountId = input.viewer.schoolAccountId ?? input.viewer.learnerId!;
    const membership = await activeProductMembershipForLesson(db, {
      schoolId: input.schoolId,
      schoolAccountId: accountId,
      productPublicId: row.product.publicId,
    });
    enrolled = Boolean(membership);
    membershipStartedAt = membership?.createdAt ?? null;
  }

  const sections = row.lesson.sectionId
    ? await db
        .select()
        .from(schema.productSections)
        .where(eq(schema.productSections.productId, row.product.id))
        .orderBy(asc(schema.productSections.position))
    : [];
  const section = sections.find((candidate) => candidate.id === row.lesson.sectionId);
  const sectionDripAt =
    section && membershipStartedAt
      ? sectionUnlockAt(sections, section.id, membershipStartedAt)
      : null;
  const availableAt = latestUnlockAt(
    preview || !membershipStartedAt
      ? row.lesson.dripAt
      : lessonUnlockAt(row.lesson, membershipStartedAt),
    sectionDripAt,
  );
  const sectionAvailable =
    preview ||
    !section?.dripEnabled ||
    (enrolled && Boolean(sectionDripAt) && sectionDripAt! <= now);
  const lessonAvailable =
    preview ||
    !row.lesson.requiresEnrollment ||
    (enrolled && (!availableAt || availableAt <= now));
  if (!sectionAvailable || !lessonAvailable) {
    return {
      ok: false,
      error: createPlatformError("forbidden", {
        safeDetails: {
          reason: availableAt && availableAt > now ? "lesson_locked" : "not_enrolled",
          availableAt: availableAt ? serializeDate(availableAt) : null,
        },
      }),
    };
  }

  const mediaRows = await db
    .select({ media: schema.media })
    .from(schema.mediaReferences)
    .innerJoin(schema.media, eq(schema.media.id, schema.mediaReferences.mediaId))
    .where(
      and(
        eq(schema.mediaReferences.schoolId, input.schoolId),
        input.mediaPublicId === undefined
          ? eq(schema.mediaReferences.resourceType, "lesson_media")
          : and(
              inArray(schema.mediaReferences.resourceType, [
                "lesson_media",
                "lesson_content",
              ]),
              eq(schema.media.publicId, input.mediaPublicId),
            ),
        eq(schema.mediaReferences.resourceInternalId, row.lesson.id),
        eq(schema.media.schoolId, input.schoolId),
        eq(schema.media.status, "active"),
      ),
    )
    .limit(1);
  const media = mediaRows[0]?.media;
  if (!media) return { ok: false, error: createPlatformError("not_found") };
  // A page's media references cover its draft too; learners and the public
  // only reach media in the published content. Previews read the draft.
  if (
    !preview &&
    input.mediaPublicId !== undefined &&
    row.lesson.type === "page" &&
    !lessonMediaUses(row.lesson.content).some((use) => use.mediaId === media.publicId)
  ) {
    return { ok: false, error: createPlatformError("not_found") };
  }

  // Private files need fresh signed URLs. Videos and audio are read live too,
  // because their HLS, MP4 and captions appear after the upload; a public one
  // that can't be read live still plays from its stored URL.
  const live = media.accessPolicy === "private" || media.kind === "video" || media.kind === "audio";
  let liveAsset: MediaLitAsset | null = null;
  if (live) {
    try {
      liveAsset = await client.getAsset({
        schoolId: input.schoolId,
        mediaLitId: media.mediaLitId,
      });
    } catch {
      if (media.accessPolicy === "private") {
        return { ok: false, error: createPlatformError("internal_error") };
      }
    }
  }
  if (liveAsset && !isAssetOfMedia(liveAsset, media, input.schoolId)) {
    return { ok: false, error: createPlatformError("internal_error") };
  }
  const asset = liveAsset ?? {
    canonicalUrl: media.canonicalUrl,
    thumbnailUrl: media.thumbnailUrl,
    fileName: media.fileName,
    mimeType: media.mimeType,
    byteSize: media.byteSize,
  };
  const derivatives = liveAsset?.derivatives;
  return {
    ok: true,
    value: {
      id: media.publicId,
      lessonType: row.lesson.type,
      url: asset.canonicalUrl,
      thumbnailUrl: asset.thumbnailUrl,
      fileName: asset.fileName,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      ...(derivatives ? { derivatives } : {}),
    },
  };
}

export async function listLearnerProducts(
  db: AppDb,
  input: {
    schoolId: string;
    publicSchoolId: string;
    schoolAccountId?: string;
    learnerId?: string;
    /** Decides whether a free trial is still running. */
    now?: Date;
  },
): Promise<LearnerProductDto[]> {
  const accountId = input.schoolAccountId ?? input.learnerId!;
  const rows = await db
    .select({ product: schema.products, membership: schema.learnerMemberships })
    .from(schema.learnerMemberships)
    .innerJoin(
      schema.products,
      eq(schema.products.publicId, schema.learnerMemberships.entityId),
    )
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, input.schoolId),
        eq(schema.learnerMemberships.schoolAccountId, accountId),
        eq(schema.learnerMemberships.entityType, "product"),
        eq(schema.learnerMemberships.status, "active"),
        eq(schema.products.schoolId, input.schoolId),
        eq(schema.products.status, "published"),
      ),
    )
    .orderBy(asc(schema.products.title));
  const distinctRows = [...new Map(rows.map((row) => [row.product.id, row])).values()];
  const membershipsByProduct = new Map<string, (typeof rows)[number]["membership"][]>();
  for (const row of rows) {
    const memberships = membershipsByProduct.get(row.product.id) ?? [];
    memberships.push(row.membership);
    membershipsByProduct.set(row.product.id, memberships);
  }
  const subscriptionsByMembership = await productSubscriptionsForMemberships(
    db,
    rows.map((row) => row.membership),
    input.now ?? new Date(),
  );

  return Promise.all(
    distinctRows.map(async ({ product }) => {
      const memberships = membershipsByProduct.get(product.id) ?? [];
      const membershipIds = memberships.map((membership) => membership.id);
      const [
        publishedLessons,
        completedLessons,
        certificateRows,
        featuredImage,
        downloadRows,
      ] = await Promise.all([
        db
          .select({ id: schema.lessons.id })
          .from(schema.lessons)
          .where(
            and(
              eq(schema.lessons.schoolId, input.schoolId),
              eq(schema.lessons.productId, product.id),
              eq(schema.lessons.status, "published"),
            ),
          ),
        db
          .select({ lessonId: schema.lessonProgress.lessonId })
          .from(schema.lessonProgress)
          .innerJoin(
            schema.lessons,
            eq(schema.lessons.id, schema.lessonProgress.lessonId),
          )
          .where(
            and(
              eq(schema.lessonProgress.schoolId, input.schoolId),
              inArray(schema.lessonProgress.membershipId, membershipIds),
              eq(schema.lessons.productId, product.id),
              eq(schema.lessons.status, "published"),
              isNotNull(schema.lessonProgress.completedAt),
            ),
          ),
        db
          .select({ publicId: schema.certificates.publicId })
          .from(schema.certificates)
          .where(
            and(
              eq(schema.certificates.schoolId, input.schoolId),
              eq(schema.certificates.schoolAccountId, accountId),
              eq(schema.certificates.productId, product.id),
              isNull(schema.certificates.revokedAt),
            ),
          )
          .limit(1),
        productFeaturedImageFor(db, product),
        db
          .select({ id: schema.downloadLinks.id })
          .from(schema.downloadLinks)
          .where(
            and(
              eq(schema.downloadLinks.schoolId, input.schoolId),
              inArray(schema.downloadLinks.membershipId, membershipIds),
              eq(schema.downloadLinks.consumed, true),
            ),
          )
          .limit(1),
      ]);
      const discussionSpaceRows = product.discussionSpaceId
        ? await db
            .select({ publicId: schema.spaces.publicId })
            .from(schema.spaces)
            .where(eq(schema.spaces.id, product.discussionSpaceId))
            .limit(1)
        : [];
      return {
        id: product.publicId,
        schoolId: input.publicSchoolId,
        kind: product.kind,
        status: product.status,
        slug: product.slug,
        title: product.title,
        description: product.description,
        featuredImage,
        privacy: product.privacy,
        leadMagnet: product.leadMagnet,
        certificate: product.certificate,
        discussions: product.discussions,
        discussionSpaceId: discussionSpaceRows[0]?.publicId ?? null,
        publishedAt: product.publishedAt ? serializeDate(product.publishedAt) : null,
        createdAt: serializeDate(product.createdAt),
        updatedAt: serializeDate(product.updatedAt),
        totalLessons: publishedLessons.length,
        completedLessonsCount: completedLessons.length,
        certificateId: certificateRows[0]?.publicId ?? null,
        downloaded: downloadRows.length > 0,
        subscription:
          memberships
            .map((membership) => subscriptionsByMembership.get(membership.id))
            .find((subscription) => subscription !== undefined) ?? null,
      };
    }),
  );
}

/**
 * Reads one cookie by exact name. When the header holds the same name more
 * than once, the first occurrence wins (browsers send the most specific path
 * and oldest cookie first), and an empty first value reads as absent; later
 * duplicates are never consulted, so the result does not depend on how many
 * are present.
 */
function readCookie(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | null {
  const raw = headers.cookie ?? headers.Cookie;
  const header = Array.isArray(raw) ? raw.join("; ") : raw;
  if (!header) return null;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) continue;
    if (trimmed.slice(0, eqIndex) === name) {
      const value = trimmed.slice(eqIndex + 1).trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export function readLearnerSessionCookie(
  headers: Record<string, string | string[] | undefined>,
  secure = false,
): string | null {
  return readCookie(headers, learnerSessionCookieName(secure));
}

/**
 * The nonce a school website puts in a cookie when a learner starts signing
 * in elsewhere (Google); a sign-in ticket is redeemable only alongside it.
 */
export function readLoginNonceCookie(
  headers: Record<string, string | string[] | undefined>,
): string | null {
  return readCookie(headers, LOGIN_NONCE_COOKIE);
}

export function learnerSessionCookieHeader(token: string, secure = false): string {
  return `${learnerSessionCookieName(secure)}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure ? "; Secure" : ""}`;
}

export function clearLearnerSessionCookieHeader(secure = false): string {
  return `${learnerSessionCookieName(secure)}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

export function toLearnerDto(
  account: typeof schema.schoolAccounts.$inferSelect,
  publicSchoolId: string,
  profile?: LearnerProfileFields,
): LearnerDto {
  const rawAvatar = account.avatar as unknown;
  const avatarObj =
    rawAvatar && typeof rawAvatar === "object" ? (rawAvatar as MediaRef) : null;
  const avatarString =
    typeof rawAvatar === "string" && rawAvatar.trim() ? rawAvatar.trim() : null;
  return {
    id: account.publicId,
    schoolId: publicSchoolId,
    email: account.email,
    name: account.displayName,
    avatarMediaId: profile?.avatarMediaId ?? avatarObj?.mediaId ?? null,
    image: profile?.image ?? avatarObj?.url ?? avatarString ?? null,
    bio: account.bio || profile?.bio || "",
    headline: account.headline ?? "",
    location: account.location ?? "",
    links: safeProfileLinks(account.profileLinks),
    emailUpdatesEnabled: profile?.emailUpdatesEnabled ?? false,
    deletionRequestedAt: account.deletionRequestedAt
      ? serializeDate(account.deletionRequestedAt)
      : null,
  };
}

export async function authenticateLearner(
  db: AppDb,
  headers: Record<string, string | string[] | undefined>,
  clock: Clock,
  secureCookies = false,
): Promise<
  | { kind: "absent" }
  | { kind: "authenticated"; value: LearnerSession }
  | { kind: "rejected"; error: PlatformError }
> {
  const token = readLearnerSessionCookie(headers, secureCookies);
  if (!token) return { kind: "absent" };
  const digest = digestToken(token);
  const now = clock.now();
  try {
    const rows = await db
      .select({
        session: schema.schoolSessions,
        account: schema.schoolAccounts,
        school: schema.schools,
        ssoStatus: schema.schoolSsoConnections.status,
      })
      .from(schema.schoolSessions)
      .innerJoin(
        schema.schoolAccounts,
        eq(schema.schoolAccounts.id, schema.schoolSessions.schoolAccountId),
      )
      .innerJoin(schema.schools, eq(schema.schools.id, schema.schoolSessions.schoolId))
      .leftJoin(
        schema.schoolSsoConnections,
        eq(schema.schoolSsoConnections.id, schema.schoolSessions.ssoConnectionId),
      )
      .where(eq(schema.schoolSessions.tokenDigest, digest))
      .limit(1);
    const row = rows[0];
    if (!row || row.session.expiresAt.getTime() <= now.getTime()) {
      return { kind: "rejected", error: createPlatformError("unauthenticated") };
    }
    if (row.account.status !== "active") {
      return { kind: "rejected", error: createPlatformError("unauthenticated") };
    }
    if (row.session.authenticationMethod === "sso") {
      // An sso session lives only while its connection is active; this is
      // read in the same query, so disabling a connection (or losing the plan,
      // which suspends it) takes effect at once.
      if (!row.session.ssoConnectionId || row.ssoStatus !== "active") {
        return { kind: "rejected", error: createPlatformError("unauthenticated") };
      }
      // Team members sign in to the website with email or Google. An account
      // that joined the team after signing in with sso loses the session.
      const [team] = await db
        .select({ id: schema.memberships.id })
        .from(schema.memberships)
        .where(eq(schema.memberships.schoolAccountId, row.account.id))
        .limit(1);
      if (team) {
        return { kind: "rejected", error: createPlatformError("unauthenticated") };
      }
    } else {
      const policy = await sessionMethodAllowed(db, {
        school: row.school,
        email: row.account.email,
        method: row.session.authenticationMethod,
      });
      if (!policy.allowed) {
        return { kind: "rejected", error: createPlatformError("unauthenticated") };
      }
    }
    return {
      kind: "authenticated",
      value: {
        schoolAccount: row.account,
        learner: Object.assign({}, row.account, { name: row.account.displayName }),
        school: row.school,
        sessionId: row.session.id,
        userId: row.session.userId,
        authenticationMethod: row.session.authenticationMethod,
      },
    };
  } catch {
    return { kind: "absent" };
  }
}

export function assertLearnerSchool(
  session: LearnerSession,
  requestedPublicSchoolId: string | null,
): { ok: true } | { ok: false; error: PlatformError } {
  if (!requestedPublicSchoolId) return { ok: true };
  if (requestedPublicSchoolId !== session.school.publicId) {
    return { ok: false, error: createPlatformError("tenant_forbidden") };
  }
  return { ok: true };
}

export async function ensureSchoolAccount(
  db: AppDb,
  input: {
    schoolId: string;
    userId: string;
    email: string;
    displayName?: string | null;
    avatar?: MediaRef | null;
    image?: string | null;
    clock: Clock;
  },
): Promise<typeof schema.schoolAccounts.$inferSelect> {
  const email = normalizeEmail(input.email);
  const existing = await db
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, input.schoolId),
        eq(schema.schoolAccounts.userId, input.userId),
      ),
    )
    .limit(1);
  if (existing[0]) {
    return existing[0];
  }
  const byEmail = await db
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, input.schoolId),
        eq(schema.schoolAccounts.email, email),
      ),
    )
    .limit(1);
  const now = input.clock.now();
  const picture = input.avatar === undefined ? await userPicture(db, input) : null;
  if (byEmail[0]) {
    const avatar =
      input.avatar !== undefined ? input.avatar : (picture ?? byEmail[0].avatar);
    const previousUserId = byEmail[0].userId;
    return db.transaction(async (transaction) => {
      const tx = transaction as unknown as AppDb;
      const updated = await tx
        .update(schema.schoolAccounts)
        .set({
          userId: input.userId,
          displayName: input.displayName?.trim() || byEmail[0]!.displayName,
          avatar,
          updatedAt: now,
        })
        .where(eq(schema.schoolAccounts.id, byEmail[0]!.id))
        .returning();
      if (previousUserId !== input.userId) {
        // The account moves to the person who proved the address. Keep any
        // session it holds pointing at the account's current user, then drop
        // the shadow user the account no longer needs. The SSO identity row
        // stays linked to the account.
        await tx
          .update(schema.schoolSessions)
          .set({ userId: input.userId })
          .where(eq(schema.schoolSessions.schoolAccountId, byEmail[0]!.id));
        await tx
          .update(schema.schoolAuthTickets)
          .set({ userId: input.userId })
          .where(eq(schema.schoolAuthTickets.schoolAccountId, byEmail[0]!.id));
        await deleteShadowUserIfOrphaned(tx, previousUserId);
      }
      return updated[0]!;
    });
  }
  const publicId = createPublicId(CONTACT_PUBLIC_ID_PREFIX, input.clock);
  const name = input.displayName?.trim() || learnerNameFromEmail(email);
  const avatar = input.avatar !== undefined ? input.avatar : picture;
  const inserted = await db
    .insert(schema.schoolAccounts)
    .values({
      id: uuidv7(input.clock),
      publicId,
      schoolId: input.schoolId,
      userId: input.userId,
      email,
      displayName: name,
      avatar,
      status: "active",
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return inserted[0];
}

export async function issueSchoolSession(
  db: AppDb,
  input: {
    school: typeof schema.schools.$inferSelect;
    schoolAccount: typeof schema.schoolAccounts.$inferSelect;
    userId: string;
    authenticationMethod: LearnerAuthenticationMethod;
    /** For `sso`: the connection the session belongs to. */
    ssoConnectionId?: string | null;
    /** An earlier end than the default, e.g. the IdP's session end. Never later. */
    expiresAt?: Date | null;
    clock: Clock;
  },
): Promise<
  | { ok: true; value: { token: string; dto: LearnerDto; session: LearnerSession } }
  | { ok: false; error: PlatformError }
> {
  // The only place a school session is created, so the sign-in policy
  // (methods turned on, SSO enforcement) holds on every path.
  if (input.authenticationMethod === "sso" && !input.ssoConnectionId) {
    return { ok: false, error: createPlatformError("forbidden") };
  }
  if (input.authenticationMethod !== "sso" && input.ssoConnectionId) {
    return { ok: false, error: createPlatformError("forbidden") };
  }
  const policy = await sessionMethodAllowed(db, {
    school: input.school,
    email: input.schoolAccount.email,
    method: input.authenticationMethod,
    ssoConnectionId: input.ssoConnectionId,
  });
  if (!policy.allowed) {
    return {
      ok: false,
      error: createPlatformError("forbidden", {
        safeDetails: { reason: policy.reason },
      }),
    };
  }
  const token = randomBytes(32).toString("base64url");
  const sessionId = uuidv7(input.clock);
  const now = input.clock.now();
  const defaultExpiry = now.getTime() + SESSION_TTL_MS;
  const expiresAt = new Date(
    input.expiresAt
      ? Math.min(defaultExpiry, input.expiresAt.getTime())
      : defaultExpiry,
  );
  if (expiresAt.getTime() <= now.getTime()) {
    return { ok: false, error: createPlatformError("unauthenticated") };
  }
  await db.insert(schema.schoolSessions).values({
    id: sessionId,
    schoolId: input.school.id,
    schoolAccountId: input.schoolAccount.id,
    userId: input.userId,
    tokenDigest: digestToken(token),
    authenticationMethod: input.authenticationMethod,
    ssoConnectionId: input.ssoConnectionId ?? null,
    authenticatedAt: now,
    expiresAt,
    createdAt: now,
  });
  const session: LearnerSession = {
    schoolAccount: input.schoolAccount,
    learner: Object.assign({}, input.schoolAccount, {
      name: input.schoolAccount.displayName,
    }),
    school: input.school,
    sessionId,
    userId: input.userId,
    authenticationMethod: input.authenticationMethod,
  };
  return {
    ok: true,
    value: {
      token,
      dto: toLearnerDto(input.schoolAccount, input.school.publicId),
      session,
    },
  };
}

function learnerNameFromEmail(email: string): string {
  const localPart = email.split("@", 1)[0]?.trim();
  return (localPart || "Learner").slice(0, 200);
}

/**
 * Whether a learner still has the placeholder name made from their email
 * address, which no one chose. Sign-in asks them for a real one.
 */
export function learnerNameIsPlaceholder(name: string, email: string): boolean {
  const trimmed = name.trim();
  return !trimmed || trimmed === learnerNameFromEmail(normalizeEmail(email));
}

export async function enqueueLearnerContactSync(
  db: AppDb,
  schoolId: string,
  learner: { email: string; name?: string | null; id?: string },
  clock: Clock,
  options: { ensureSubscribed?: boolean; reason?: string } = {},
): Promise<void> {
  try {
    let schoolAccountId = learner.id;
    if (!schoolAccountId) {
      const [acc] = await db
        .select({ id: schema.schoolAccounts.id })
        .from(schema.schoolAccounts)
        .where(
          and(
            eq(schema.schoolAccounts.schoolId, schoolId),
            eq(schema.schoolAccounts.email, learner.email),
          ),
        )
        .limit(1);
      schoolAccountId = acc?.id;
    }
    if (!schoolAccountId) return;

    await queueSendLitContactSync(db, {
      schoolId,
      schoolAccountId,
      ensureSubscribed: options.ensureSubscribed,
      reason: options.reason,
      clock,
    });
  } catch (err) {
    console.error("[enqueueLearnerContactSync failed]", err);
    reportError(err, "learners.contact_sync");
  }
}

/**
 * Admit a person whose email has been proven into one school: find or create
 * their school account, mark them registered and queue the contact sync. The
 * caller decides how the proof happened and what session to hand out.
 */
export async function admitLearner(
  db: AppDb,
  input: {
    userId: string;
    email: string;
    name?: string | null;
    image?: string | null;
    school: typeof schema.schools.$inferSelect;
    authenticationMethod: "email" | "google";
  },
  clock: Clock,
): Promise<
  | { ok: true; value: typeof schema.schoolAccounts.$inferSelect }
  | { ok: false; error: PlatformError }
> {
  const { school } = input;
  const policy = await sessionMethodAllowed(db, {
    school,
    email: normalizeEmail(input.email),
    method: input.authenticationMethod,
  });
  if (!policy.allowed) {
    return {
      ok: false,
      error: createPlatformError("forbidden", {
        safeDetails: { reason: policy.reason },
      }),
    };
  }

  const schoolAccount = await ensureSchoolAccount(db, {
    schoolId: school.id,
    userId: input.userId,
    email: input.email,
    displayName: input.name,
    image: input.image,
    clock,
  });

  if (schoolAccount.status !== "active") {
    // The email is proven here, so this tells only the account's owner.
    return {
      ok: false,
      error:
        schoolAccount.status === "deactivated"
          ? createPlatformError("unauthenticated", {
              safeDetails: { reason: "account_deactivated" },
            })
          : createPlatformError("unauthenticated"),
    };
  }

  try {
    await recordActivity(
      db,
      {
        schoolId: school.id,
        actorId: schoolAccount.publicId,
        type: ActivityType.USER_CREATED,
        entityId: schoolAccount.publicId,
        metadata: { email: schoolAccount.email },
      },
      clock,
    );
  } catch (err) {
    console.error("[recordActivity failed on login]", err);
    reportError(err, "activity.record");
  }

  const now = clock.now();
  const updates: Partial<typeof schema.schoolAccounts.$inferInsert> = {
    lastActiveAt: now,
    updatedAt: now,
  };
  if (!schoolAccount.learnerRegisteredAt) {
    updates.learnerRegisteredAt = now;
  }
  await db
    .update(schema.schoolAccounts)
    .set(updates)
    .where(eq(schema.schoolAccounts.id, schoolAccount.id));

  await enqueueLearnerContactSync(
    db,
    school.id,
    {
      email: schoolAccount.email,
      name: schoolAccount.displayName,
      id: schoolAccount.id,
    },
    clock,
    { reason: "learner_login" },
  );

  return { ok: true, value: schoolAccount };
}

/**
 * Admit a person whose email has been proven and give them a session in that
 * one school.
 */
export async function signInLearnerWithIdentity(
  db: AppDb,
  input: {
    userId: string;
    email: string;
    name?: string | null;
    image?: string | null;
    schoolPublicId: string;
    authenticationMethod?: "email" | "google";
  },
  clock: Clock,
): Promise<
  | {
      ok: true;
      value: LearnerDto;
      token: string;
      session: LearnerSession;
    }
  | { ok: false; error: PlatformError }
> {
  const school = await loadSchoolByPublicId(db, input.schoolPublicId);
  if (!school) {
    return { ok: false, error: createPlatformError("unauthenticated") };
  }
  const authenticationMethod = input.authenticationMethod ?? "email";
  const admitted = await admitLearner(
    db,
    { ...input, school, authenticationMethod },
    clock,
  );
  if (!admitted.ok) return admitted;
  const issued = await issueSchoolSession(db, {
    school,
    schoolAccount: admitted.value,
    userId: input.userId,
    authenticationMethod,
    clock,
  });
  if (!issued.ok) return issued;
  return {
    ok: true,
    value: issued.value.dto,
    token: issued.value.token,
    session: issued.value.session,
  };
}

/**
 * The CourseLit user for an email address someone has just proven they own,
 * created when it doesn't exist yet.
 */
export async function findOrCreateVerifiedUser(
  db: AppDb,
  email: string,
  clock: Clock,
  name?: string,
): Promise<typeof schema.user.$inferSelect> {
  const normalized = normalizeEmail(email);
  // Shadow users own SSO-created school accounts and must never be handed to
  // a sign-in, verified, or taken over. Their address can't be anyone's real
  // address; refuse it anyway.
  if (isShadowUserEmail(normalized)) throw new Error("shadow_user_email");
  const existing = (
    await db
      .select()
      .from(schema.user)
      .where(eq(schema.user.email, normalized))
      .limit(1)
  )[0];
  if (existing && (await isShadowUser(db, existing.id))) {
    throw new Error("shadow_user_email");
  }
  if (existing?.emailVerified) return existing;
  if (existing) {
    // Whoever created this user never proved they own the address; the
    // person who just did now takes it over. Drop any password and session
    // the earlier claimant left, so they can't ride the verified owner's
    // school accounts.
    return db.transaction(async (tx) => {
      await tx
        .delete(schema.account)
        .where(
          and(
            eq(schema.account.userId, existing.id),
            eq(schema.account.providerId, "credential"),
          ),
        );
      await tx.delete(schema.session).where(eq(schema.session.userId, existing.id));
      const [verified] = await tx
        .update(schema.user)
        .set({ emailVerified: true, updatedAt: clock.now() })
        .where(eq(schema.user.id, existing.id))
        .returning();
      return verified!;
    });
  }
  const now = clock.now();
  const created = await db
    .insert(schema.user)
    .values({
      id: uuidv7(clock),
      name: name?.trim() || learnerNameFromEmail(normalized),
      email: normalized,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: schema.user.email })
    .returning();
  if (created[0]) return created[0];
  return (
    await db
      .select()
      .from(schema.user)
      .where(eq(schema.user.email, normalized))
      .limit(1)
  )[0]!;
}

export async function signOutLearner(
  db: AppDb,
  session: LearnerSession,
): Promise<void> {
  await db
    .delete(schema.schoolSessions)
    .where(eq(schema.schoolSessions.id, session.sessionId));
}

async function loadPublishedProductInSchool(
  db: AppDb,
  schoolId: string,
  productPublicId: string,
) {
  const rows = await db
    .select()
    .from(schema.products)
    .where(
      and(
        eq(schema.products.publicId, productPublicId),
        eq(schema.products.schoolId, schoolId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

function learnerMembershipToDto(
  row: typeof schema.learnerMemberships.$inferSelect,
  publicSchoolId: string,
): LearnerMembershipDto {
  return {
    id: row.publicId,
    schoolId: publicSchoolId,
    entityType: row.entityType,
    entityId: row.entityId,
    paymentPlanId: row.paymentPlanId,
    status: row.status,
    role: row.role,
    subscriptionId: row.subscriptionId,
    subscriptionMethod: row.subscriptionMethod,
    joiningReason: row.joiningReason,
    rejectionReason: row.rejectionReason,
    isIncludedInPlan: row.isIncludedInPlan,
  };
}

export async function ensureLearnerProductMembership(
  db: AppDb,
  input: {
    schoolId: string;
    publicSchoolId: string;
    schoolAccountId?: string;
    learnerId?: string;
    actorId: string;
    product: typeof schema.products.$inferSelect;
    paymentPlanId?: string | null;
    status?:
      | "active"
      | "payment_failed"
      | "expired"
      | "pending"
      | "rejected"
      | "paused";
    role?: "comment" | "post" | "moderate" | null;
    joiningReason?: string;
    rejectionReason?: string | null;
    sessionId?: string | null;
    subscriptionId?: string | null;
    subscriptionMethod?: string | null;
    isIncludedInPlan?: boolean;
    parentMembershipId?: string | null;
    requestId: string;
  },
  clock: Clock,
): Promise<LearnerMembershipDto> {
  const accountId = input.schoolAccountId ?? input.learnerId!;
  const now = clock.now();
  const membership = await upsertLearnerMembership(
    db,
    {
      schoolId: input.schoolId,
      schoolAccountId: accountId,
      entityType: "product",
      entityId: input.product.publicId,
      paymentPlanId: input.paymentPlanId,
      status: input.status ?? "active",
      role: input.role,
      joiningReason: input.joiningReason,
      rejectionReason: input.rejectionReason,
      sessionId: input.sessionId,
      subscriptionId: input.subscriptionId,
      subscriptionMethod: input.subscriptionMethod,
      isIncludedInPlan: input.isIncludedInPlan,
      parentMembershipId: input.parentMembershipId,
    },
    clock,
  );
  await db.insert(schema.auditEvents).values({
    id: uuidv7(clock),
    schoolId: input.schoolId,
    actorId: input.actorId,
    action: "membership.created",
    resourceType: "learner_membership",
    resourceId: membership.publicId,
    requestId: input.requestId,
    createdAt: now,
  });
  await recordActivity(
    db,
    {
      schoolId: input.schoolId,
      actorId: accountId,
      type: ActivityType.ENROLLED,
      entityId: input.product.publicId,
      metadata: { membershipId: membership.publicId },
    },
    clock,
  );
  return learnerMembershipToDto(membership, input.publicSchoolId);
}

/**
 * The plan under which a learner can enrol themselves without a checkout: the
 * product's free plan, or null for a product that isn't sold. `undefined` when
 * access is bought: every active plan costs money, or the product has none of
 * its own and only paid community plans include it.
 */
async function selfEnrolmentPlanId(
  db: AppDb,
  schoolId: string,
  productPublicId: string,
): Promise<string | null | undefined> {
  const plans = await db
    .select({
      publicId: schema.storefrontPlans.publicId,
      kind: schema.storefrontPlans.kind,
    })
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, schoolId),
        eq(schema.storefrontPlans.entityType, "product"),
        eq(schema.storefrontPlans.entityId, productPublicId),
        eq(schema.storefrontPlans.status, "active"),
      ),
    );
  if (plans.length === 0) {
    const sold =
      (await includedInActiveCommunityPlan(db, schoolId, productPublicId)) &&
      !(await includedInActiveCommunityPlan(db, schoolId, productPublicId, {
        freeOnly: true,
      }));
    return sold ? undefined : null;
  }
  return plans.find((plan) => plan.kind === "free")?.publicId;
}

type EnrolmentInput = {
  schoolId: string;
  publicSchoolId: string;
  schoolAccountId?: string;
  learnerId?: string;
  actorId: string;
  productPublicId: string;
  requestId: string;
};

type EnrolmentResult = Promise<
  { ok: true; value: LearnerMembershipDto } | { ok: false; error: PlatformError }
>;

/**
 * A learner enrolling themselves in a product that costs nothing. One that is
 * sold goes through checkout, and a learner staff turned away stays out, as
 * they do at checkout. Someone who already has access keeps it as it is.
 */
export async function ensureLearnerProductMembershipForPublicSignup(
  db: AppDb,
  input: EnrolmentInput,
  clock: Clock,
): EnrolmentResult {
  return enrolWithoutCheckout(db, input, { grantedByStaff: false }, clock);
}

/**
 * Whether the provider may still charge for the subscription behind a
 * membership: it runs, or a failed renewal is being retried.
 */
async function hasLiveSubscription(
  db: AppDb,
  schoolId: string,
  membership: typeof schema.learnerMemberships.$inferSelect | null,
): Promise<boolean> {
  if (!membership?.subscriptionId) return false;
  const rows = await db
    .select({ id: schema.storefrontSubscriptions.id })
    .from(schema.storefrontSubscriptions)
    .innerJoin(
      schema.storefrontCheckoutAttempts,
      eq(schema.storefrontCheckoutAttempts.id, schema.storefrontSubscriptions.checkoutId),
    )
    .where(
      and(
        eq(
          schema.storefrontSubscriptions.providerSubscriptionId,
          membership.subscriptionId,
        ),
        eq(schema.storefrontCheckoutAttempts.schoolId, schoolId),
        inArray(schema.storefrontSubscriptions.status, ["active", "past_due"]),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Access to a product without a checkout. `grantedByStaff` is for the school's
 * own team only: it also opens a product that is only sold, under no plan, so
 * the access never reads as a sale or a subscription.
 */
async function enrolWithoutCheckout(
  db: AppDb,
  input: EnrolmentInput,
  options: { grantedByStaff: boolean },
  clock: Clock,
): EnrolmentResult {
  const product = await loadPublishedProductInSchool(
    db,
    input.schoolId,
    input.productPublicId,
  );
  if (product?.status !== "published") {
    return { ok: false, error: createPlatformError("not_found") };
  }
  const existing = await findLearnerMembership(db, {
    schoolId: input.schoolId,
    schoolAccountId: input.schoolAccountId ?? input.learnerId!,
    entityType: "product",
    entityId: product.publicId,
  });
  if (existing?.status === "rejected") {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "membership_rejected" },
      }),
    };
  }
  // A grant gives access back to a learner whose renewal failed, but leaves
  // the subscription theirs: unlinked, nobody could see or cancel it here
  // while the provider keeps trying to charge for it.
  const keepsBilling =
    existing?.status === "active" ||
    (options.grantedByStaff &&
      (await hasLiveSubscription(db, input.schoolId, existing)));
  let paymentPlanId: string | null | undefined;
  if (!keepsBilling) {
    paymentPlanId = await selfEnrolmentPlanId(db, input.schoolId, product.publicId);
    if (paymentPlanId === undefined) {
      if (!options.grantedByStaff) {
        return {
          ok: false,
          error: createPlatformError("conflict", {
            safeDetails: { reason: "checkout_required" },
          }),
        };
      }
      paymentPlanId = null;
    }
  }
  return db.transaction(async (tx) => {
    const value = await ensureLearnerProductMembership(
      tx as unknown as AppDb,
      {
        ...input,
        product,
        paymentPlanId,
        // Free access belongs to no checkout: one left unpaid, or a
        // subscription that ended, no longer has a say in it.
        ...(keepsBilling
          ? {}
          : { sessionId: null, subscriptionId: null, subscriptionMethod: null }),
      },
      clock,
    );
    return {
      ok: true as const,
      value,
    };
  });
}

/**
 * A learner's own request to enrol. Sent twice at once, one request creates
 * the membership and the other returns it.
 */
export async function enrolLearnerThemselves(
  ...args: Parameters<typeof ensureLearnerProductMembershipForPublicSignup>
): ReturnType<typeof ensureLearnerProductMembershipForPublicSignup> {
  try {
    return await ensureLearnerProductMembershipForPublicSignup(...args);
  } catch (error) {
    if (!isUniqueViolation(error, "learner_memberships_direct_entity_uidx")) throw error;
    return ensureLearnerProductMembershipForPublicSignup(...args);
  }
}

/**
 * Gives a visitor a free lead-magnet product in exchange for their email:
 * they become a subscribed contact, get access, and are emailed a link to
 * it. Only products marked as lead magnets whose sole plan is free qualify.
 */
export async function signUpForLeadMagnet(
  db: AppDb,
  input: {
    schoolId: string;
    publicSchoolId: string;
    productPublicId: string;
    email: string;
    requestId: string;
    /** What the visitor agreed to by claiming it. */
    consent?: MarketingConsent;
  },
  clock: Clock,
): Promise<
  { ok: true; value: { email: string } } | { ok: false; error: PlatformError }
> {
  const product = await loadPublishedProductInSchool(
    db,
    input.schoolId,
    input.productPublicId,
  );
  if (product?.status !== "published" || !product.leadMagnet) {
    return { ok: false, error: createPlatformError("not_found") };
  }
  const plans = await db
    .select({ kind: schema.storefrontPlans.kind })
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, input.schoolId),
        eq(schema.storefrontPlans.entityType, "product"),
        eq(schema.storefrontPlans.entityId, product.publicId),
        eq(schema.storefrontPlans.status, "active"),
      ),
    );
  if (plans.length !== 1 || plans[0]!.kind !== "free") {
    return { ok: false, error: createPlatformError("not_found") };
  }

  const subscribed = await subscribeNewsletter(db, {
    schoolId: input.schoolId,
    email: input.email,
    consent: input.consent ?? {
      source: MarketingConsentSource.LEAD_MAGNET,
      actor: "contact",
    },
    clock,
  });
  if (!subscribed.ok) return subscribed;
  const [account] = await db
    .select({ id: schema.schoolAccounts.id, publicId: schema.schoolAccounts.publicId })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, input.schoolId),
        eq(schema.schoolAccounts.email, subscribed.value.email),
      ),
    )
    .limit(1);
  if (!account) return { ok: false, error: createPlatformError("internal_error") };

  const existing = await findLearnerMembership(db, {
    schoolId: input.schoolId,
    schoolAccountId: account.id,
    entityType: "product",
    entityId: product.publicId,
  });
  let granted: Awaited<
    ReturnType<typeof ensureLearnerProductMembershipForPublicSignup>
  >;
  try {
    granted = await ensureLearnerProductMembershipForPublicSignup(
      db,
      {
        schoolId: input.schoolId,
        publicSchoolId: input.publicSchoolId,
        schoolAccountId: account.id,
        actorId: account.publicId,
        productPublicId: product.publicId,
        requestId: input.requestId,
      },
      clock,
    );
  } catch (error) {
    // The form was submitted twice at once: the other request gave the
    // access and sends the email.
    if (isUniqueViolation(error, "learner_memberships_direct_entity_uidx")) {
      return { ok: true, value: { email: subscribed.value.email } };
    }
    throw error;
  }
  if (!granted.ok) return granted;
  // Only a new enrolment alerts the team; signing up again doesn't.
  if (!existing) {
    await notifyFreeEnrolment(
      db,
      { schoolId: input.schoolId, membershipPublicId: granted.value.id },
      clock,
    );
  }
  await queueLeadMagnetEmail(
    db,
    {
      schoolId: input.schoolId,
      schoolAccountId: account.id,
      productPublicId: product.publicId,
    },
    clock,
  );
  return { ok: true, value: { email: subscribed.value.email } };
}

/** Finds or creates the person behind an email and their account in the school. */
export async function ensureLearnerAccountByEmail(
  db: AppDb,
  input: { schoolId: string; email: string; name: string },
  clock: Clock,
) {
  const email = normalizeEmail(input.email);
  const now = clock.now();
  let user = (
    await db.select().from(schema.user).where(eq(schema.user.email, email)).limit(1)
  )[0];
  if (!user) {
    const created = await db
      .insert(schema.user)
      .values({
        id: uuidv7(clock),
        name: input.name.trim() || learnerNameFromEmail(email),
        email,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    user = created[0];
  }
  return ensureSchoolAccount(db, {
    schoolId: input.schoolId,
    userId: user!.id,
    email,
    displayName: input.name,
    clock,
  });
}

export async function grantLearnerMembership(
  db: AppDb,
  input: {
    schoolId: string;
    publicSchoolId: string;
    actorId: string;
    productPublicId: string;
    email: string;
    name: string;
    requestId: string;
  },
  clock: Clock,
): Promise<
  { ok: true; value: LearnerMembershipDto } | { ok: false; error: PlatformError }
> {
  const schoolAccount = await ensureLearnerAccountByEmail(
    db,
    { schoolId: input.schoolId, email: input.email, name: input.name },
    clock,
  );
  const hadAccess = Boolean(
    await activeProductMembership(db, {
      schoolId: input.schoolId,
      schoolAccountId: schoolAccount.id,
      productPublicId: input.productPublicId,
    }),
  );

  const result = await enrolWithoutCheckout(
    db,
    {
      schoolId: input.schoolId,
      publicSchoolId: input.publicSchoolId,
      schoolAccountId: schoolAccount.id,
      actorId: input.actorId,
      productPublicId: input.productPublicId,
      requestId: input.requestId,
    },
    { grantedByStaff: true },
    clock,
  );
  if (result.ok && !hadAccess) {
    await queueAccessGrantedEmail(
      db,
      {
        schoolId: input.schoolId,
        schoolAccountId: schoolAccount.id,
        productPublicId: input.productPublicId,
      },
      clock,
    );
  }
  return result;
}

/**
 * A page with a quiz completes only after a passed attempt at the quiz it holds
 * now: a replaced quiz (new ID) starts with no attempts. A completion that is
 * already recorded stays, whatever happens to the quiz afterwards.
 */
async function quizBlocksCompletion(
  db: AppDb,
  input: {
    schoolId: string;
    membershipId: string;
    lesson: typeof schema.lessons.$inferSelect;
  },
): Promise<boolean> {
  const completed = await db
    .select({ id: schema.lessonProgress.id })
    .from(schema.lessonProgress)
    .where(
      and(
        eq(schema.lessonProgress.schoolId, input.schoolId),
        eq(schema.lessonProgress.membershipId, input.membershipId),
        eq(schema.lessonProgress.lessonId, input.lesson.id),
        isNotNull(schema.lessonProgress.completedAt),
      ),
    )
    .limit(1);
  if (completed[0]) return false;
  const quiz = readLessonQuiz(input.lesson.content);
  if (!quiz) return true;
  const passed = await db
    .select({ id: schema.lessonEvaluations.id })
    .from(schema.lessonEvaluations)
    .where(
      and(
        eq(schema.lessonEvaluations.schoolId, input.schoolId),
        eq(schema.lessonEvaluations.membershipId, input.membershipId),
        eq(schema.lessonEvaluations.lessonId, input.lesson.id),
        eq(schema.lessonEvaluations.quizId, quiz.id),
        eq(schema.lessonEvaluations.pass, true),
      ),
    )
    .limit(1);
  return !passed[0];
}

export async function completeLesson(
  db: AppDb,
  input: {
    schoolId: string;
    schoolAccountId?: string;
    learnerId?: string;
    actorId: string;
    lessonPublicId: string;
    requestId: string;
  },
  clock: Clock,
): Promise<{ ok: true; value: ProgressDto } | { ok: false; error: PlatformError }> {
  const accountId = input.schoolAccountId ?? input.learnerId!;
  const lessons = await db
    .select({
      lesson: schema.lessons,
      product: schema.products,
    })
    .from(schema.lessons)
    .innerJoin(schema.products, eq(schema.products.id, schema.lessons.productId))
    .where(
      and(
        eq(schema.lessons.publicId, input.lessonPublicId),
        eq(schema.lessons.schoolId, input.schoolId),
      ),
    )
    .limit(1);
  const row = lessons[0];
  if (row?.lesson.status !== "published" || row.product.status !== "published") {
    return { ok: false, error: createPlatformError("not_found") };
  }
  const now = clock.now();
  const membership = await activeProductMembershipForLesson(db, {
    schoolId: input.schoolId,
    schoolAccountId: accountId,
    productPublicId: row.product.publicId,
  });
  if (!membership) {
    return { ok: false, error: createPlatformError("forbidden") };
  }
  const membershipStartedAt = membership.createdAt;
  const sectionAccess = await sectionAccessForLesson(
    db,
    row.lesson,
    membershipStartedAt,
  );
  const availableAt = latestUnlockAt(
    lessonUnlockAt(row.lesson, membershipStartedAt),
    sectionAccess.availableAt,
  );
  if (
    (sectionAccess.required &&
      (!sectionAccess.availableAt || sectionAccess.availableAt > now)) ||
    (availableAt && availableAt > now)
  ) {
    return {
      ok: false,
      error: createPlatformError("forbidden", {
        safeDetails: {
          reason: "lesson_locked",
          availableAt: availableAt ? serializeDate(availableAt) : null,
        },
      }),
    };
  }
  // A page's quiz must have a passed attempt at its current ID (section
  // 5.4); passing never completes the page by itself.
  if (row.lesson.type === "page" && hasLessonQuiz(row.lesson.content)) {
    const blocked = await quizBlocksCompletion(db, {
      schoolId: input.schoolId,
      membershipId: membership.id,
      lesson: row.lesson,
    });
    if (blocked) {
      return {
        ok: false,
        error: createPlatformError("validation_failed", {
          safeDetails: { reason: "need_to_pass" },
        }),
      };
    }
  }
  // A page with live sessions can't be completed before its last one starts.
  if (row.lesson.type === "page") {
    const sessionStart = lastLiveSessionStart(row.lesson.content);
    if (sessionStart && sessionStart > now) {
      return {
        ok: false,
        error: createPlatformError("validation_failed", {
          safeDetails: {
            reason: "live_session_not_started",
            startsAt: serializeDate(sessionStart),
          },
        }),
      };
    }
  }
  if (row.lesson.type === "scorm") {
    const runtimeRows = await db
      .select({ state: schema.scormRuntimeStates.state })
      .from(schema.scormRuntimeStates)
      .where(
        and(
          eq(schema.scormRuntimeStates.schoolId, input.schoolId),
          eq(schema.scormRuntimeStates.membershipId, membership.id),
          eq(schema.scormRuntimeStates.lessonId, row.lesson.id),
        ),
      )
      .limit(1);
    const runtime = runtimeRows[0]?.state;
    const cmi =
      runtime && typeof runtime.cmi === "object" && runtime.cmi !== null
        ? (runtime.cmi as Record<string, unknown>)
        : null;
    const core =
      cmi?.core && typeof cmi.core === "object" && cmi.core !== null
        ? (cmi.core as Record<string, unknown>)
        : null;
    const status12 = core?.lesson_status;
    const completion2004 = cmi?.completion_status;
    const success2004 = cmi?.success_status;
    const hasCompletionStatus =
      status12 === "completed" ||
      status12 === "passed" ||
      completion2004 === "completed" ||
      success2004 === "passed";
    const hasInteractionData = Boolean(
      cmi?.suspend_data || core?.session_time || core?.exit,
    );
    if (!hasCompletionStatus && !hasInteractionData) {
      return {
        ok: false,
        error: createPlatformError("validation_failed", {
          safeDetails: { reason: "scorm_content_incomplete" },
        }),
      };
    }
  }
  return db.transaction(async (tx) => {
    // A learner's completions are saved one after another, so a repeated
    // request finds the first one's row.
    await tx
      .select({ id: schema.learnerMemberships.id })
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.id, membership.id))
      .for("no key update");
    const existing = await tx
      .select()
      .from(schema.lessonProgress)
      .where(
        and(
          eq(schema.lessonProgress.membershipId, membership.id),
          eq(schema.lessonProgress.lessonId, row.lesson.id),
        ),
      )
      .limit(1);
    if (existing[0]) {
      if (!existing[0].completedAt) {
        await tx
          .update(schema.lessonProgress)
          .set({ completedAt: now })
          .where(eq(schema.lessonProgress.id, existing[0].id));
        await tx.insert(schema.auditEvents).values({
          id: uuidv7(clock),
          schoolId: input.schoolId,
          actorId: input.actorId,
          action: "lesson.completed",
          resourceType: "lesson",
          resourceId: row.lesson.publicId,
          requestId: input.requestId,
          createdAt: now,
        });
        await recordActivity(
          tx as unknown as AppDb,
          {
            schoolId: input.schoolId,
            actorId: accountId,
            type: ActivityType.LESSON_COMPLETED,
            entityId: row.lesson.publicId,
            metadata: { productId: row.product.publicId },
          },
          clock,
        );
      }
      const completion = await issueCertificateIfComplete(
        tx as unknown as AppDb,
        {
          schoolId: input.schoolId,
          productId: row.product.id,
          schoolAccountId: accountId,
          membershipId: membership.id,
          actorId: input.actorId,
          requestId: input.requestId,
        },
        clock,
      );
      if (completion.courseCompleted) {
        await recordActivity(
          tx as unknown as AppDb,
          {
            schoolId: input.schoolId,
            actorId: accountId,
            type: ActivityType.COURSE_COMPLETED,
            entityId: row.product.publicId,
          },
          clock,
        );
      }
      const completedAt = existing[0].completedAt ?? now;
      return {
        ok: true as const,
        value: {
          lessonId: row.lesson.publicId,
          membershipId: membership.publicId,
          startedAt: serializeDate(existing[0].startedAt),
          completedAt: serializeDate(completedAt),
          ...completion,
        },
      };
    }
    await tx.insert(schema.lessonProgress).values({
      id: uuidv7(clock),
      schoolId: input.schoolId,
      membershipId: membership.id,
      lessonId: row.lesson.id,
      startedAt: now,
      completedAt: now,
      createdAt: now,
    });
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: input.schoolId,
      actorId: input.actorId,
      action: "lesson.completed",
      resourceType: "lesson",
      resourceId: row.lesson.publicId,
      requestId: input.requestId,
      createdAt: now,
    });
    await recordActivity(
      tx as unknown as AppDb,
      {
        schoolId: input.schoolId,
        actorId: accountId,
        type: ActivityType.LESSON_COMPLETED,
        entityId: row.lesson.publicId,
        metadata: { productId: row.product.publicId },
      },
      clock,
    );
    const completion = await issueCertificateIfComplete(
      tx as unknown as AppDb,
      {
        schoolId: input.schoolId,
        productId: row.product.id,
        schoolAccountId: accountId,
        membershipId: membership.id,
        actorId: input.actorId,
        requestId: input.requestId,
      },
      clock,
    );
    if (completion.courseCompleted) {
      await recordActivity(
        tx as unknown as AppDb,
        {
          schoolId: input.schoolId,
          actorId: accountId,
          type: ActivityType.COURSE_COMPLETED,
          entityId: row.product.publicId,
        },
        clock,
      );
    }
    return {
      ok: true as const,
      value: {
        lessonId: row.lesson.publicId,
        membershipId: membership.publicId,
        startedAt: serializeDate(now),
        completedAt: serializeDate(now),
        ...completion,
      },
    };
  });
}

export async function listLearnerProgress(
  db: AppDb,
  input: {
    schoolId: string;
    schoolAccountId?: string;
    learnerId?: string;
    productPublicId: string;
  },
): Promise<
  { ok: true; value: LessonProgressDto[] } | { ok: false; error: PlatformError }
> {
  const accountId = input.schoolAccountId ?? input.learnerId!;
  const products = await db
    .select({ id: schema.products.id })
    .from(schema.products)
    .where(
      and(
        eq(schema.products.publicId, input.productPublicId),
        eq(schema.products.schoolId, input.schoolId),
      ),
    )
    .limit(1);
  const product = products[0];
  if (!product) return { ok: false, error: createPlatformError("not_found") };
  const membership = await activeProductMembershipForLesson(db, {
    schoolId: input.schoolId,
    schoolAccountId: accountId,
    productPublicId: input.productPublicId,
  });
  if (!membership) return { ok: true, value: [] };
  const rows = await db
    .select({
      progress: schema.lessonProgress,
      lessonPublicId: schema.lessons.publicId,
    })
    .from(schema.lessonProgress)
    .innerJoin(schema.lessons, eq(schema.lessons.id, schema.lessonProgress.lessonId))
    .where(
      and(
        eq(schema.lessonProgress.schoolId, input.schoolId),
        eq(schema.lessonProgress.membershipId, membership.id),
      ),
    )
    .orderBy(asc(schema.lessonProgress.startedAt));
  return {
    ok: true,
    value: rows.map(({ progress, lessonPublicId }) => ({
      lessonId: lessonPublicId,
      membershipId: membership.publicId,
      startedAt: serializeDate(progress.startedAt),
      completedAt: progress.completedAt ? serializeDate(progress.completedAt) : null,
    })),
  };
}

export function learnerMe(
  session: LearnerSession,
  profile?: LearnerProfileFields,
): LearnerDto {
  return toLearnerDto(session.schoolAccount, session.school.publicId, profile);
}

export async function updateLearnerProfile(
  db: AppDb,
  session: LearnerSession,
  input: {
    name?: string;
    /** A photo this learner uploaded; null removes theirs. */
    avatarMediaId?: string | null;
    bio?: string;
    headline?: string;
    location?: string;
    links?: ProfileLink[];
    emailUpdatesEnabled?: boolean;
    /** How the learner changed `emailUpdatesEnabled`, for the consent history. */
    emailUpdatesConsent?: MarketingConsent;
  },
  clock: Clock,
  requestId: string,
  sendLit?: SendLitConfig,
): Promise<{ ok: true; value: LearnerDto } | { ok: false; error: PlatformError }> {
  const name = input.name?.trim();
  if (name !== undefined && (!name || name.length > 200)) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  if ((input.bio ?? "").length > 2_000) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  if (
    (input.headline ?? "").trim().length > PROFILE_HEADLINE_MAX ||
    (input.location ?? "").trim().length > PROFILE_LOCATION_MAX ||
    (input.links !== undefined &&
      (input.links.length > PROFILE_LINKS_MAX ||
        input.links.some(
          (link) => !link.label.trim() || !isProfileLinkUrl(link.url.trim()),
        )))
  ) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  const currentAvatarId = session.schoolAccount.avatar?.mediaId;
  let avatar: { mediaId: string; url: string } | null | undefined;
  if (input.avatarMediaId === null) avatar = null;
  else if (
    input.avatarMediaId !== undefined &&
    input.avatarMediaId !== currentAvatarId
  ) {
    avatar = await uploadedAvatar(db, {
      schoolId: session.school.id,
      schoolAccountId: session.schoolAccount.id,
      mediaId: input.avatarMediaId,
    });
    if (!avatar) return { ok: false, error: createPlatformError("not_found") };
  }

  // Apply the marketing choice first through the same path admins use, so the
  // mailing service stays in sync and a failure leaves the profile untouched.
  let emailUpdatesEnabled: boolean | undefined;
  if (input.emailUpdatesEnabled !== undefined) {
    const marketing = await setContactMarketingSubscription(db, {
      schoolId: session.school.id,
      account: session.schoolAccount,
      subscribed: input.emailUpdatesEnabled,
      consent: input.emailUpdatesConsent ?? {
        source: MarketingConsentSource.LEARNER_PROFILE,
        actor: "contact",
      },
      reason: "learner.profile_updated",
      clock,
      config: sendLit,
    });
    if (!marketing.ok) return marketing;
    emailUpdatesEnabled = marketing.value.subscribed;
  }

  const now = clock.now();
  const result = await db.transaction(async (tx) => {
    const updates: Partial<typeof schema.schoolAccounts.$inferInsert> = {
      updatedAt: now,
    };
    if (name !== undefined && name !== session.schoolAccount.displayName)
      updates.displayName = name;
    if (input.bio !== undefined) updates.bio = input.bio.trim();
    if (input.headline !== undefined) updates.headline = input.headline.trim();
    if (input.location !== undefined) updates.location = input.location.trim();
    if (input.links !== undefined) {
      updates.profileLinks = input.links.map((link) => ({
        label: link.label.trim(),
        url: link.url.trim(),
      }));
    }
    if (avatar !== undefined) updates.avatar = avatar;

    const updated = await tx
      .update(schema.schoolAccounts)
      .set(updates)
      .where(
        and(
          eq(schema.schoolAccounts.id, session.schoolAccount.id),
          eq(schema.schoolAccounts.schoolId, session.school.id),
        ),
      )
      .returning();
    const account = updated[0];
    if (!account) {
      return { ok: false as const, error: createPlatformError("unauthenticated") };
    }

    await queueSendLitContactSync(tx as unknown as AppDb, {
      schoolId: session.school.id,
      schoolAccountId: account.id,
      reason: "learner.profile_updated",
      clock,
    });

    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: session.school.id,
      actorId: account.publicId,
      action: "learner.profile_updated",
      resourceType: "learner",
      resourceId: account.publicId,
      requestId,
      createdAt: now,
    });

    return { ok: true as const, value: account };
  });
  if (!result.ok) return result;
  const account = result.value;

  if (emailUpdatesEnabled === undefined) {
    // Unchanged here; report the learner's current subscription.
    try {
      emailUpdatesEnabled = (
        await readLearnerProfile(db, sendLit ?? sendLitConfig(), {
          schoolId: session.school.id,
          email: account.email,
        })
      ).emailUpdatesEnabled;
    } catch {
      // Unknown means not known to have opted in.
      emailUpdatesEnabled = false;
    }
  }

  return {
    ok: true,
    value: toLearnerDto(account, session.school.publicId, {
      bio: account.bio,
      avatarMediaId: account.avatar?.mediaId ?? null,
      image: account.avatar?.url ?? null,
      emailUpdatesEnabled,
    }),
  };
}
