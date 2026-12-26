import { schoolLearnerTranslator } from "./learner-translator.js";
import { isUniqueViolation } from "./db/unique-violation.js";
import { bumpPostActivity } from "./community-feed.js";
import {
  pointsForNewComment,
  pointsForNewPost,
  pointsForPollVote,
  pointsForReaction,
  pointsForRemovedContent,
} from "./community-gamification.js";
import type { LearnerTranslator } from "@courselit/learner-i18n";
import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  type PlatformRequestContext,
  serializeDate,
  toPublicHttpError,
  uuidv7,
} from "@codelitdev/platform";
import {
  type BulkUpdateCommunityMembersBody,
  type BulkUpdateCommunityMembersResult,
  COMMUNITY_MEMBERS_BULK_LIMIT,
  type CommunityMemberStatusCounts,
  type CommunityMembersExport,
  type CommunityPollInput,
  isAllowedGifUrl,
  type MediaRef,
  youtubeEmbedUrl,
} from "@courselit/api-contract";
import {
  communitySearchSnippet,
  communitySearchTerms,
  communitySearchText,
} from "@courselit/api-contract/community-search";
import { currencyExponent, minorToMajor } from "@courselit/api-contract/money";
import {
  type CommunitySearchHit,
  type CommunitySearchSort,
  decodeSearchCursor,
  encodeSearchCursor,
  searchCommunityPosts,
} from "./community-search.js";
import { csvCell } from "./csv.js";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNull,
  lt,
  max,
  or,
  sql,
  type SQL,
  sum,
} from "drizzle-orm";
import { ActivityType, recordActivity } from "./activities.js";
import {
  activateCommunityPlan,
  revokeCommunityMembershipAccess,
  grantIncludedProducts,
} from "./community-commerce.js";
import {
  type ActiveCommunitySubscription,
  activeCommunitySubscriptions,
  cancelCommunitySubscriptionsAtProvider,
  communitySubscriptionPlanKinds,
  scheduleCommunitySubscriptionsCancellation,
  communityMembershipTrials,
  type LearnerCommunityBilling,
  learnerCommunityBillingMap,
  markCommunitySubscriptionsCancelled,
  paidCommunityRequestIds,
  settledCommunityRequestIds,
  refundableCommunityPayments,
  refundAndStopCommunityMembershipBilling,
  refundCommunityPaymentsAtProvider,
  trialingCommunityMembershipWhere,
} from "./community-billing.js";
import {
  type AdminCommunityMemberProfileDto,
  adminCommunityMemberProfiles,
} from "./community-directory.js";
import { removeCommunityContent } from "./community-content-removal.js";
import {
  communityBanFor,
  communityRestrictionForAccount,
} from "./community-moderation.js";
import { notifyCommunityMemberLeft } from "./community-leave-notifications.js";
import { notifyCommunityContentReported } from "./community-report-notifications.js";
import { attachMentions, notifyCommunityMentions } from "./community-mentions.js";
import {
  type CommunityPollDto,
  communityPollHasVotes,
  communityPollTallies,
  communityPollView,
  communityPollVoteProblem,
  editedCommunityPoll,
  saveCommunityPollVote,
} from "./community-polls.js";
import type { MentionedMember } from "@courselit/api-contract/community-mentions";
import { ensureLearnerAccountByEmail } from "./learners.js";
import { queueCommunityInviteEmail } from "./school-emails.js";
import { claimInvitedMemberWelcome } from "./community-welcome.js";
import { queueMembershipEvents, schoolSiteUrl } from "./membership-events.js";
import {
  type AutoFollowMember,
  autoFollowCommunitySpaces,
  autoFollowForMembershipChange,
} from "./space-auto-follow.js";
import * as schema from "./db/schema/index.js";
import { commentWasEdited, postWasEdited } from "./community-edits.js";
import { commentThreadPage } from "./community-comment-threads.js";
import {
  findLearnerMembership,
  type LearnerMembershipStatus,
  upsertLearnerMembership,
} from "./learner-memberships.js";
import {
  type MediaKind,
  communityContentAccepted,
  communityMediaToAttach,
  mediaIdsForRichTextContent,
  mediaRefFromCatalog,
  normalizeMediaRef,
  reconcileMediaReferencesInTransaction,
} from "./media.js";
import { withStoredMediaLinks } from "./media-links.js";
import {
  createLearnerNotification,
  createLearnerNotifications,
  createSchoolAdminNotifications,
  type LearnerNotificationInput,
} from "./notifications.js";
import {
  commentNotificationContent,
  notificationExcerpt,
} from "./notification-content.js";
import { queueNotificationFanout } from "./notification-fanout.js";
import {
  paymentProviderRequiredToGoLive,
  schoolAcceptsPayments,
} from "./payment-readiness.js";
import type { PaymentProvider } from "./payments.js";
import type { CourseLitPermission } from "./permissions.js";
import { resourceSlugTaken } from "./resource-slugs.js";
import {
  accessibleSpaceIds,
  accessibleSpaceIdsForAccounts,
  moderatesSpace,
  postableSpaceIds,
  spaceOwnership,
} from "./space-access.js";
import { amountMinorForPlan } from "./storefront.js";
import type { SignInMethod } from "./sign-in-policy.js";
import type { AppDb } from "./types.js";
import { ensureSalesPage } from "./website.js";

type AdminContext = PlatformRequestContext<string, string, CourseLitPermission>;

const DELETED_COMMUNITY_CONTENT = "Deleted";

export type CommunityLearnerViewer = {
  kind: "learner";
  schoolId: string;
  schoolPublicId: string;
  learnerId: string;
  learnerPublicId: string;
  /** How the learner signed in; an `sso` session never has team powers. */
  authenticationMethod: SignInMethod;
};

export type CommunityViewer =
  | { kind: "admin"; context: AdminContext }
  | CommunityLearnerViewer;

function learnerMembershipRole(
  status: LearnerMembershipStatus,
  communityRole: "member" | "moderator" | "owner",
): "comment" | "post" | "moderate" {
  if (status !== "active") return "comment";
  return communityRole === "moderator" || communityRole === "owner"
    ? "moderate"
    : "post";
}

export type CommunityDto = {
  id: string;
  schoolId: string;
  name: string;
  slug: string;
  description: string;
  banner: string;
  autoAcceptMembers: boolean;
  joiningReasonText: string;
  enabled: boolean;
  featuredImage: MediaRef | null;
  membersCount: number;
  postsCount: number;
  deletedAt: string | null;
  membership: CommunityMembershipDto | null;
  createdAt: string;
  updatedAt: string;
};

export type LearnerCommunityMembershipDto = CommunityDto & {
  billing: LearnerCommunityBilling | null;
  /** False for a member of the school's team, who stays in the community. */
  canLeave: boolean;
};

export type PublicCommunityListItemDto = CommunityDto & {
  currency: string;
  priceMinor: number | null;
};

export type CommunityActorDto = {
  id: string;
  kind: "learner" | "admin";
  name: string;
  email: string | null;
  imageUrl: string | null;
  /** The person's community profile id (their school account's public id). */
  profileId?: string;
};

export type CommunityMembershipDto = {
  id: string;
  communityId: string;
  learnerId: string | null;
  adminUserId: string | null;
  member: CommunityActorDto | null;
  status: "active" | "payment_failed" | "expired" | "pending" | "rejected" | "paused" | "banned";
  role: "member" | "moderator" | "owner";
  joiningReason: string;
  rejectionReason: string | null;
  paymentPlanId: string | null;
  /** A `banned` membership's end: null for a ban, set for a suspension. */
  bannedUntil: string | null;
  /** Muted: can read but not post, comment or react, until `mutedUntil` (null: until unmuted). */
  muted: boolean;
  mutedUntil: string | null;
  /** Set only in the admin member list. */
  subscriptionId?: string | null;
  subscriptionMethod?: string | null;
  /**
   * A join request that has already paid (admin member list, and the
   * learner's own pending request).
   */
  paymentReceived?: boolean;
  /**
   * Admin member list only: a request on a paid plan whose checkout was never
   * paid. It can't be approved until the payment arrives.
   */
  awaitingPayment?: boolean;
  /** Admin member list only: last sign-in, post or comment, whichever is later. */
  lastSeenAt?: string | null;
  /** Admin member list only: the member's posts in this community. */
  postsCount?: number;
  /** Admin member list only: paid for this community, net of refunds, per currency. */
  totalPaid?: Array<{ currency: string; amountMinor: number }>;
  /** Admin member list only: the member's community profile. */
  profile?: AdminCommunityMemberProfileDto;
  createdAt: string;
  updatedAt: string;
};

export type CommunityPostDto = {
  id: string;
  communityId: string;
  authorId: string | null;
  authorKind: "learner" | "admin" | null;
  author: CommunityActorDto | null;
  title: string;
  content: string;
  /** The space the post is in. */
  spaceId: string | null;
  media: CommunityMediaDto[];
  gifUrls: string[];
  videoUrls: string[];
  /** The post's poll as the viewer sees it (see `attachPolls`). */
  poll: CommunityPollDto | null;
  /** Members @mentioned in the content, as the viewer sees them. */
  mentions: MentionedMember[];
  reactions: CommunityReactionDto[];
  commentsCount: number;
  subscribed: boolean;
  pinned: boolean;
  commentsLocked: boolean;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Why a post is in search results (see `communitySearchMatchSchema`). */
export type CommunitySearchMatchDto = {
  kind: "post" | "comment";
  commentId: string | null;
  commentAuthor: CommunityActorDto | null;
  snippet: string;
  createdAt: string;
};

export type LearnerFeedPostDto = CommunityPostDto & {
  community: {
    id: string;
    name: string;
    slug: string;
  };
};

export type LearnerSpaceFeedPostDto = LearnerFeedPostDto & {
  space: {
    id: string;
    name: string;
    slug: string;
    description: string;
    logo: string;
    featuredImage: MediaRef | null;
  };
  /** Set on a single post: whether the viewer may remove others' posts and comments in its space. */
  canModerate?: boolean;
  /** Whether the viewer saved it to read later. */
  saved: boolean;
};

export type CommunityCommentDto = {
  id: string;
  communityId: string;
  postId: string;
  parentCommentId: string | null;
  authorId: string | null;
  authorKind: "learner" | "admin" | null;
  author: CommunityActorDto | null;
  content: string;
  /** Members @mentioned in the content, as the viewer sees them. */
  mentions: MentionedMember[];
  media: CommunityMediaDto[];
  reactions: CommunityReactionDto[];
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CommunityMediaDto = {
  id: string;
  type: "image" | "video" | "pdf";
  title: string;
  url: string;
  thumbnailUrl: string | null;
  fileName: string;
  mimeType: string;
  byteSize: number;
};

export type CommunityReactionDto = {
  emoji: string;
  count: number;
  active: boolean;
};

export type CommunityReportDto = {
  id: string;
  communityId: string;
  contentType: "post" | "comment" | "reply" | "message";
  contentId: string;
  contentParentId: string | null;
  reporterId: string | null;
  reporterKind: "learner" | "admin" | null;
  authorId: string | null;
  authorKind: "learner" | "admin" | null;
  content: CommunityReportContentDto | null;
  reason: string;
  status: "pending" | "accepted" | "rejected";
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CommunityReportContentDto = {
  id: string;
  content: string;
  media: CommunityMediaDto[];
  gifUrls: string[];
  videoUrls: string[];
  authorId: string | null;
  authorKind: "learner" | "admin" | null;
  author: CommunityActorDto | null;
  /** Set for a post: whether its comments are turned off. */
  commentsLocked?: boolean;
};

type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

const EMOJIS = ["👍", "❤️", "😄", "🎉", "😢", "😮"] as const;
type CommunityEmoji = (typeof EMOJIS)[number];

type Identity = {
  kind?: "learner" | "admin";
  id: string; // schoolAccountId
  publicId?: string;
  schoolAccountId?: string;
};

/** The person is banned from (or suspended in) the community. */
function memberBanned(): Result<never> {
  return {
    ok: false,
    error: createPlatformError("conflict", {
      safeDetails: { reason: "member_banned" },
    }),
  };
}

/** A muted member tried to post, comment, react or edit. */
function muted(): Result<never> {
  return {
    ok: false,
    error: createPlatformError("forbidden", {
      safeDetails: { reason: "community_member_muted" },
    }),
  };
}

/**
 * A post whose comments a moderator turned off takes no new comments or replies
 * from members; its moderators may still write.
 */
function commentsLocked(): Result<never> {
  return {
    ok: false,
    error: createPlatformError("forbidden", {
      safeDetails: { reason: "community_post_comments_locked" },
    }),
  };
}

/**
 * Whether a learner is muted where they are writing. A mute is the
 * community's: course discussion spaces are not affected.
 */
async function mutedIn(
  db: AppDb,
  schoolId: string,
  viewer: CommunityViewer,
  spaceId: string | null | undefined,
  now: Date,
): Promise<boolean> {
  if (viewer.kind !== "learner") return false;
  const restriction = await communityRestrictionForAccount(
    db,
    schoolId,
    viewer.learnerId,
    now,
  );
  if (!restriction.muted) return false;
  if (!spaceId) return true;
  return !(await spaceOwnership(db, schoolId)).productSpaces.has(spaceId);
}

function forbidden(): Result<never> {
  return { ok: false, error: createPlatformError("forbidden") };
}

function notFound(): Result<never> {
  return { ok: false, error: createPlatformError("not_found") };
}

function adminCan(context: AdminContext, permission: CourseLitPermission): boolean {
  return Boolean(context.tenantId && context.permissions.has(permission));
}

function communityContext(context: AdminContext): { schoolId: string } | null {
  return context.tenantId ? { schoolId: context.tenantId } : null;
}

function invalidContent(): Result<never> {
  return {
    ok: false,
    error: createPlatformError("validation_failed", {
      safeDetails: { reason: "invalid_content" },
    }),
  };
}

export function communityContentHasText(value: string): boolean {
  if (!value.trim()) return false;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object") return true;

    let hasText = false;
    const visit = (node: unknown) => {
      if (!node || typeof node !== "object" || hasText) return;
      const record = node as { text?: unknown; content?: unknown };
      if (typeof record.text === "string" && record.text.trim()) {
        hasText = true;
        return;
      }
      if (Array.isArray(record.content)) {
        for (const child of record.content) visit(child);
      }
    };
    visit(parsed);
    return hasText;
  } catch {
    return true;
  }
}

function slugify(name: string, publicId: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 120)
    .replace(/-$/g, "");
  return slug || `community-${publicId.slice(-8).toLowerCase()}`;
}

function encodeCursor(date: Date, id: string): string {
  return Buffer.from(JSON.stringify({ date: date.toISOString(), id }), "utf8").toString(
    "base64url",
  );
}

function decodeCursor(value: string | undefined): { date: Date; id: string } | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as {
      date?: unknown;
      id?: unknown;
    };
    if (typeof parsed.date !== "string" || typeof parsed.id !== "string") return null;
    const date = new Date(parsed.date);
    return Number.isNaN(date.getTime()) ? null : { date, id: parsed.id };
  } catch {
    return null;
  }
}

type CommunityPostCursor = {
  pinned: boolean;
  date: Date;
  id: string;
};

function encodeCommunityPostCursor(row: {
  pinned: boolean;
  createdAt: Date;
  id: string;
}): string {
  return Buffer.from(
    JSON.stringify({
      pinned: row.pinned,
      date: row.createdAt.toISOString(),
      id: row.id,
    }),
    "utf8",
  ).toString("base64url");
}

function decodeCommunityPostCursor(
  value: string | undefined,
): CommunityPostCursor | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as {
      pinned?: unknown;
      date?: unknown;
      id?: unknown;
    };
    if (
      typeof parsed.pinned !== "boolean" ||
      typeof parsed.date !== "string" ||
      typeof parsed.id !== "string"
    )
      return null;
    const date = new Date(parsed.date);
    return Number.isNaN(date.getTime())
      ? null
      : { pinned: parsed.pinned, date, id: parsed.id };
  } catch {
    return null;
  }
}

type LearnerFeedCursor = {
  updatedAt: Date;
  createdAt: Date;
  id: string;
};

function encodeLearnerFeedCursor(row: {
  updatedAt: Date;
  createdAt: Date;
  id: string;
}): string {
  return Buffer.from(
    JSON.stringify({
      updatedAt: row.updatedAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      id: row.id,
    }),
    "utf8",
  ).toString("base64url");
}

function decodeLearnerFeedCursor(value: string | undefined): LearnerFeedCursor | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as {
      updatedAt?: unknown;
      createdAt?: unknown;
      id?: unknown;
    };
    if (
      typeof parsed.updatedAt !== "string" ||
      typeof parsed.createdAt !== "string" ||
      typeof parsed.id !== "string"
    )
      return null;
    const updatedAt = new Date(parsed.updatedAt);
    const createdAt = new Date(parsed.createdAt);
    return Number.isNaN(updatedAt.getTime()) || Number.isNaN(createdAt.getTime())
      ? null
      : { updatedAt, createdAt, id: parsed.id };
  } catch {
    return null;
  }
}

function encodeCommunityNameCursor(name: string, id: string): string {
  return Buffer.from(JSON.stringify({ name, id }), "utf8").toString("base64url");
}

function decodeCommunityNameCursor(
  value: string | undefined,
): { name: string; id: string } | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as {
      name?: unknown;
      id?: unknown;
    };
    return typeof parsed.name === "string" && typeof parsed.id === "string"
      ? { name: parsed.name, id: parsed.id }
      : null;
  } catch {
    return null;
  }
}

function identityColumns(identity: Identity) {
  return { schoolAccountId: identity.schoolAccountId ?? identity.id };
}

function communityToDto(
  row: typeof schema.communities.$inferSelect,
  schoolPublicId: string,
  membership: CommunityMembershipDto | null,
  featuredImage: MediaRef | null = null,
  membersCount = 0,
  postsCount = 0,
): CommunityDto {
  return {
    id: row.publicId,
    schoolId: schoolPublicId,
    name: row.name,
    slug: row.slug,
    description: row.description,
    banner: row.banner,
    autoAcceptMembers: row.autoAcceptMembers,
    joiningReasonText: row.joiningReasonText,
    enabled: row.enabled,
    featuredImage,
    membersCount,
    postsCount,
    deletedAt: row.deletedAt ? serializeDate(row.deletedAt) : null,
    membership,
    createdAt: serializeDate(row.createdAt),
    updatedAt: serializeDate(row.updatedAt),
  };
}

function normalizeCurrency(value: string | null | undefined): string {
  const currency = value?.trim().toUpperCase();
  return currency && /^[A-Z]{3}$/.test(currency) ? currency : "USD";
}

export function membershipToDto(
  row: typeof schema.learnerMemberships.$inferSelect,
  learnerPublicId?: string | null,
  communityPublicId?: string,
  member: CommunityActorDto | null = null,
  isOwner = false,
): CommunityMembershipDto {
  return {
    id: row.publicId,
    communityId: communityPublicId ?? row.entityId,
    learnerId: learnerPublicId ?? member?.id ?? row.schoolAccountId,
    adminUserId: member?.kind === "admin" ? member.id : null,
    member,
    status: row.status,
    role: isOwner ? "owner" : row.role === "moderate" ? "moderator" : "member",
    joiningReason: row.joiningReason,
    rejectionReason: row.rejectionReason,
    paymentPlanId: row.paymentPlanId,
    bannedUntil:
      row.status === "banned" && row.bannedUntil ? serializeDate(row.bannedUntil) : null,
    muted: Boolean(row.mutedAt),
    mutedUntil: row.mutedAt && row.mutedUntil ? serializeDate(row.mutedUntil) : null,
    createdAt: serializeDate(row.createdAt),
    updatedAt: serializeDate(row.updatedAt),
  };
}

function communityMediaType(
  kind: MediaKind,
  mimeType: string,
): CommunityMediaDto["type"] {
  if (kind === "image") return "image";
  if (kind === "video") return "video";
  if (kind === "document" && mimeType === "application/pdf") return "pdf";
  throw new Error("unsupported_community_media_kind");
}

function communityMediaToDto(row: typeof schema.media.$inferSelect): CommunityMediaDto {
  return {
    id: row.publicId,
    type: communityMediaType(row.kind, row.mimeType),
    title: row.caption || row.fileName,
    url: row.canonicalUrl,
    thumbnailUrl: row.thumbnailUrl,
    fileName: row.fileName,
    mimeType: row.mimeType,
    byteSize: row.byteSize,
  };
}

function communityFeaturedImageToRef(row: typeof schema.media.$inferSelect): MediaRef {
  return mediaRefFromCatalog(row);
}

async function communityFeaturedImageMap(
  db: AppDb,
  schoolId: string,
  resourceInternalIds: readonly string[],
): Promise<Map<string, MediaRef>> {
  if (resourceInternalIds.length === 0) return new Map();
  const rows = await db
    .select({ reference: schema.mediaReferences, media: schema.media })
    .from(schema.mediaReferences)
    .innerJoin(schema.media, eq(schema.media.id, schema.mediaReferences.mediaId))
    .where(
      and(
        eq(schema.mediaReferences.schoolId, schoolId),
        eq(schema.mediaReferences.resourceType, "community_artwork"),
        inArray(schema.mediaReferences.resourceInternalId, [...resourceInternalIds]),
        eq(schema.media.status, "active"),
        eq(schema.media.kind, "image"),
      ),
    )
    .orderBy(asc(schema.mediaReferences.createdAt), asc(schema.mediaReferences.id));
  const media = new Map<string, MediaRef>();
  for (const row of rows) {
    if (!media.has(row.reference.resourceInternalId)) {
      media.set(
        row.reference.resourceInternalId,
        communityFeaturedImageToRef(row.media),
      );
    }
  }
  const externalRows = await db
    .select({
      id: schema.communities.id,
      featuredImage: schema.communities.featuredImage,
    })
    .from(schema.communities)
    .where(
      and(
        eq(schema.communities.schoolId, schoolId),
        inArray(schema.communities.id, [...resourceInternalIds]),
      ),
    );
  for (const row of externalRows) {
    if (media.has(row.id)) continue;
    const featuredImage = normalizeMediaRef(row.featuredImage);
    if (featuredImage && !featuredImage.mediaId) {
      media.set(row.id, featuredImage);
    }
  }
  return media;
}

async function communityFeaturedImageFor(
  db: AppDb,
  schoolId: string,
  communityInternalId: string,
): Promise<MediaRef | null> {
  return (
    (await communityFeaturedImageMap(db, schoolId, [communityInternalId])).get(
      communityInternalId,
    ) ?? null
  );
}

async function communityMediaMap(
  db: AppDb,
  schoolId: string,
  resourceInternalIds: readonly string[],
): Promise<Map<string, CommunityMediaDto[]>> {
  if (resourceInternalIds.length === 0) return new Map();
  const rows = await db
    .select({ reference: schema.mediaReferences, media: schema.media })
    .from(schema.mediaReferences)
    .innerJoin(schema.media, eq(schema.media.id, schema.mediaReferences.mediaId))
    .where(
      and(
        eq(schema.mediaReferences.schoolId, schoolId),
        eq(schema.mediaReferences.resourceType, "community_content"),
        inArray(schema.mediaReferences.resourceInternalId, [...resourceInternalIds]),
        eq(schema.media.status, "active"),
        inArray(schema.media.kind, ["image", "video", "document"]),
      ),
    )
    .orderBy(asc(schema.mediaReferences.createdAt), asc(schema.mediaReferences.id));
  const media = new Map<string, CommunityMediaDto[]>();
  for (const row of rows) {
    const items = media.get(row.reference.resourceInternalId) ?? [];
    items.push(communityMediaToDto(row.media));
    media.set(row.reference.resourceInternalId, items);
  }
  return media;
}

async function reconcileCommunityMedia(
  db: AppDb,
  schoolId: string,
  mediaIds: readonly string[],
  resourceInternalId: string,
  resourcePublicId: string,
  clock: Clock,
  parentResourceInternalId: string | null = null,
  parentResourcePublicId: string | null = null,
) {
  return reconcileMediaReferencesInTransaction(
    db,
    schoolId,
    mediaIds,
    "community_content",
    resourceInternalId,
    resourcePublicId,
    clock,
    {
      allowedKinds: ["image", "video", "document"],
      allowedMimeTypes: ["application/pdf"],
      allowedMimePrefixes: ["image/", "video/"],
      parentResourceInternalId,
      parentResourcePublicId,
    },
  );
}

/** Reads stored GIF links, dropping anything that is not an allowed GIF URL. */
export function communityGifUrls(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (item): item is string => typeof item === "string" && isAllowedGifUrl(item),
      ),
    ),
  ].slice(0, 10);
}

/**
 * Reads YouTube video links as their embed links, dropping anything that is
 * not a YouTube video link.
 */
export function communityVideoUrls(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.flatMap((item) => {
        const embed = typeof item === "string" ? youtubeEmbedUrl(item) : null;
        return embed ? [embed] : [];
      }),
    ),
  ].slice(0, 10);
}

/** Internal space id → public id, for the posts' `spaceId`. */
async function spacePublicIdMap(
  db: AppDb,
  rows: ReadonlyArray<{ spaceId: string | null }>,
): Promise<Map<string, string>> {
  const ids = [...new Set(rows.flatMap((row) => (row.spaceId ? [row.spaceId] : [])))];
  if (ids.length === 0) return new Map();
  const spaces = await db
    .select({ id: schema.spaces.id, publicId: schema.spaces.publicId })
    .from(schema.spaces)
    .where(inArray(schema.spaces.id, ids));
  return new Map(spaces.map((space) => [space.id, space.publicId]));
}

function postToDto(
  row: typeof schema.communityPosts.$inferSelect,
  learnerPublicId?: string | null,
  communityPublicId?: string,
  media: CommunityMediaDto[] = [],
  reactions: CommunityReactionDto[] = [],
  commentsCount = 0,
  subscribed = false,
  author: CommunityActorDto | null = null,
  spacePublicIds: ReadonlyMap<string, string> = new Map(),
): CommunityPostDto {
  return {
    id: row.publicId,
    communityId: communityPublicId ?? row.communityId,
    authorId: author?.id ?? learnerPublicId ?? row.schoolAccountId,
    authorKind: author?.kind ?? (row.schoolAccountId ? "learner" : null),
    author,
    title: row.title,
    content: row.content,
    spaceId: row.spaceId ? (spacePublicIds.get(row.spaceId) ?? null) : null,
    media,
    gifUrls: communityGifUrls(row.gifUrls),
    videoUrls: communityVideoUrls(row.videoUrls),
    poll: null,
    mentions: [],
    reactions,
    commentsCount,
    subscribed,
    pinned: row.pinned,
    commentsLocked: row.commentsLocked,
    editedAt: row.editedAt ? serializeDate(row.editedAt) : null,
    deletedAt: row.deletedAt ? serializeDate(row.deletedAt) : null,
    createdAt: serializeDate(row.createdAt),
    updatedAt: serializeDate(row.updatedAt),
  };
}

function commentToDto(
  row: typeof schema.communityComments.$inferSelect,
  learnerPublicId?: string | null,
  communityPublicId?: string,
  postPublicId?: string,
  parentPublicId?: string | null,
  media: CommunityMediaDto[] = [],
  reactions: CommunityReactionDto[] = [],
  author: CommunityActorDto | null = null,
): CommunityCommentDto {
  return {
    id: row.publicId,
    communityId: communityPublicId ?? row.communityId,
    postId: postPublicId ?? row.postId,
    parentCommentId:
      parentPublicId !== undefined ? parentPublicId : row.parentCommentId,
    authorId: author?.id ?? learnerPublicId ?? row.schoolAccountId,
    authorKind: author?.kind ?? (row.schoolAccountId ? "learner" : null),
    author,
    content: row.deletedAt ? DELETED_COMMUNITY_CONTENT : row.content,
    mentions: [],
    media,
    reactions,
    editedAt: row.editedAt ? serializeDate(row.editedAt) : null,
    deletedAt: row.deletedAt ? serializeDate(row.deletedAt) : null,
    createdAt: serializeDate(row.createdAt),
    updatedAt: serializeDate(row.updatedAt),
  };
}

function reportToDto(
  row: typeof schema.communityReports.$inferSelect,
  learnerPublicId?: string | null,
  communityPublicId?: string,
  contentPublicId?: string,
  contentParentPublicId?: string | null,
  content: CommunityReportContentDto | null = null,
): CommunityReportDto {
  return {
    id: row.publicId,
    communityId: communityPublicId ?? row.communityId,
    contentType: row.contentType,
    contentId: contentPublicId ?? row.contentId,
    contentParentId:
      contentParentPublicId !== undefined ? contentParentPublicId : row.contentParentId,
    reporterId: learnerPublicId ?? row.schoolAccountId,
    reporterKind: "learner",
    authorId: content?.authorId ?? null,
    authorKind: content?.authorKind ?? null,
    content,
    reason: row.reason,
    status: row.status,
    rejectionReason: row.rejectionReason,
    createdAt: serializeDate(row.createdAt),
    updatedAt: serializeDate(row.updatedAt),
  };
}

type CommunityReportRow = Pick<
  typeof schema.communityReports.$inferSelect,
  "contentType" | "contentId"
>;

async function reportContentMap(
  db: AppDb,
  schoolId: string,
  reports: readonly CommunityReportRow[],
  options: { includeEmail: boolean },
): Promise<Map<string, CommunityReportContentDto>> {
  const postIds = [
    ...new Set(
      reports
        .filter((report) => report.contentType === "post")
        .map((report) => report.contentId),
    ),
  ];
  const commentIds = [
    ...new Set(
      reports
        .filter((report) => report.contentType === "comment" || report.contentType === "reply")
        .map((report) => report.contentId),
    ),
  ];
  // A reported direct message: staff see that one message, never the conversation.
  const messageIds = [
    ...new Set(
      reports
        .filter((report) => report.contentType === "message")
        .map((report) => report.contentId),
    ),
  ];
  const messages =
    messageIds.length > 0
      ? await db
          .select()
          .from(schema.communityDirectMessages)
          .where(
            and(
              eq(schema.communityDirectMessages.schoolId, schoolId),
              inArray(schema.communityDirectMessages.id, messageIds),
            ),
          )
      : [];
  const [posts, comments] = await Promise.all([
    postIds.length > 0
      ? db
          .select()
          .from(schema.communityPosts)
          .where(
            and(
              eq(schema.communityPosts.schoolId, schoolId),
              inArray(schema.communityPosts.id, postIds),
            ),
          )
      : Promise.resolve([]),
    commentIds.length > 0
      ? db
          .select()
          .from(schema.communityComments)
          .where(
            and(
              eq(schema.communityComments.schoolId, schoolId),
              inArray(schema.communityComments.id, commentIds),
            ),
          )
      : Promise.resolve([]),
  ]);
  const media = await communityMediaMap(db, schoolId, [
    ...posts.map((post) => post.id),
    ...comments.map((comment) => comment.id),
  ]);
  const actors = await communityActorMap(db, [
    ...posts.map((post) => post.schoolAccountId),
    ...comments.map((comment) => comment.schoolAccountId),
    ...messages.map((message) => message.senderAccountId),
  ], { includeEmail: options.includeEmail });
  const [postAuthors, commentAuthors, messageAuthors] = await Promise.all([
    learnerPublicIds(
      db,
      posts.map((post) => post.schoolAccountId),
    ),
    learnerPublicIds(
      db,
      comments.map((comment) => comment.schoolAccountId),
    ),
    learnerPublicIds(
      db,
      messages.map((message) => message.senderAccountId),
    ),
  ]);
  const messagesById = new Map(messages.map((message) => [message.id, message]));
  const postsById = new Map(posts.map((post) => [post.id, post]));
  const commentsById = new Map(comments.map((comment) => [comment.id, comment]));
  const result = new Map<string, CommunityReportContentDto>();
  for (const report of reports) {
    if (report.contentType === "message") {
      const message = messagesById.get(report.contentId);
      if (!message || message.deletedAt) continue;
      const author = actors.get(message.senderAccountId) ?? null;
      result.set(`message:${report.contentId}`, {
        id: message.publicId,
        content: message.content,
        media: [],
        gifUrls: [],
        videoUrls: [],
        authorId: messageAuthors.get(message.senderAccountId) ?? null,
        authorKind: author?.kind ?? "learner",
        author,
      });
      continue;
    }
    const row =
      report.contentType === "post"
        ? postsById.get(report.contentId)
        : commentsById.get(report.contentId);
    if (!row || row.deletedAt) continue;
    const authorIds = report.contentType === "post" ? postAuthors : commentAuthors;
    const author = row.schoolAccountId
      ? (actors.get(row.schoolAccountId) ?? null)
      : null;
    result.set(`${report.contentType}:${report.contentId}`, {
      id: row.publicId,
      content: row.content,
      media: media.get(row.id) ?? [],
      gifUrls: "gifUrls" in row ? communityGifUrls(row.gifUrls) : [],
      videoUrls: "videoUrls" in row ? communityVideoUrls(row.videoUrls) : [],
      authorId: row.schoolAccountId
        ? (authorIds.get(row.schoolAccountId) ?? null)
        : null,
      authorKind: author?.kind ?? "learner",
      author,
      ...("commentsLocked" in row ? { commentsLocked: row.commentsLocked } : {}),
    });
  }
  return result;
}

export async function loadCommunity(db: AppDb, schoolId: string, publicId: string) {
  const rows = await db
    .select()
    .from(schema.communities)
    .where(
      and(
        eq(schema.communities.schoolId, schoolId),
        or(
          eq(schema.communities.publicId, publicId),
          eq(schema.communities.slug, publicId),
        ),
        isNull(schema.communities.deletedAt),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function activeCommunityMemberCount(
  db: AppDb,
  schoolId: string,
  communityId: string,
): Promise<number> {
  const rows = await db
    .select({ count: count(schema.learnerMemberships.id) })
    .from(schema.learnerMemberships)
    .innerJoin(
      schema.communities,
      and(
        eq(schema.communities.publicId, schema.learnerMemberships.entityId),
        eq(schema.communities.id, communityId),
      ),
    )
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, schoolId),
        eq(schema.learnerMemberships.entityType, "community"),
        // Memberships name the community by its public id (matched by the
        // join above), never by its internal id.
        eq(schema.learnerMemberships.status, "active"),
        eq(schema.learnerMemberships.isIncludedInPlan, false),
      ),
    );
  return Number(rows[0]?.count ?? 0);
}

async function activeCommunityMemberCountMap(
  db: AppDb,
  schoolId: string,
  communityIds: readonly string[],
): Promise<Map<string, number>> {
  if (communityIds.length === 0) return new Map();
  const rows = await db
    .select({
      communityId: schema.communities.id,
      count: count(schema.learnerMemberships.id),
    })
    .from(schema.learnerMemberships)
    .innerJoin(
      schema.communities,
      and(
        eq(schema.communities.publicId, schema.learnerMemberships.entityId),
        eq(schema.communities.schoolId, schema.learnerMemberships.schoolId),
      ),
    )
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, schoolId),
        eq(schema.learnerMemberships.entityType, "community"),
        inArray(schema.communities.id, communityIds),
        eq(schema.learnerMemberships.status, "active"),
        eq(schema.learnerMemberships.isIncludedInPlan, false),
      ),
    )
    .groupBy(schema.communities.id);
  return new Map(rows.map((row) => [row.communityId, Number(row.count)]));
}

async function communityPostCount(
  db: AppDb,
  schoolId: string,
  communityId: string,
): Promise<number> {
  const rows = await db
    .select({ count: count(schema.communityPosts.id) })
    .from(schema.communityPosts)
    .where(
      and(
        eq(schema.communityPosts.schoolId, schoolId),
        eq(schema.communityPosts.communityId, communityId),
        isNull(schema.communityPosts.deletedAt),
      ),
    );
  return Number(rows[0]?.count ?? 0);
}

async function communityPostCountMap(
  db: AppDb,
  schoolId: string,
  communityIds: readonly string[],
): Promise<Map<string, number>> {
  if (communityIds.length === 0) return new Map();
  const rows = await db
    .select({
      communityId: schema.communityPosts.communityId,
      count: count(schema.communityPosts.id),
    })
    .from(schema.communityPosts)
    .where(
      and(
        eq(schema.communityPosts.schoolId, schoolId),
        inArray(schema.communityPosts.communityId, communityIds),
        isNull(schema.communityPosts.deletedAt),
      ),
    )
    .groupBy(schema.communityPosts.communityId);
  return new Map(rows.map((row) => [row.communityId, Number(row.count)]));
}

async function isLastActiveModerator(
  db: AppDb,
  schoolId: string,
  communityPublicId: string,
  membership: typeof schema.learnerMemberships.$inferSelect,
  next: { status: string; role: string },
) {
  if (
    membership.status !== "active" ||
    membership.role !== "moderate" ||
    (next.status === "active" && (next.role === "moderator" || next.role === "owner"))
  ) {
    return false;
  }
  const moderators = await db
    .select({ count: count(schema.learnerMemberships.id) })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, schoolId),
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.entityId, communityPublicId),
        eq(schema.learnerMemberships.status, "active"),
        eq(schema.learnerMemberships.role, "moderate"),
        eq(schema.learnerMemberships.isIncludedInPlan, false),
      ),
    );
  return Number(moderators[0]?.count ?? 0) <= 1;
}

async function publicCommunityId(
  db: AppDb,
  communityId: string,
): Promise<string | null> {
  const rows = await db
    .select({ publicId: schema.communities.publicId })
    .from(schema.communities)
    .where(eq(schema.communities.id, communityId))
    .limit(1);
  return rows[0]?.publicId ?? null;
}

async function publicContentId(
  db: AppDb,
  contentType: "post" | "comment" | "reply" | "message",
  contentId: string,
): Promise<string | null> {
  if (contentType === "message") {
    const rows = await db
      .select({ publicId: schema.communityDirectMessages.publicId })
      .from(schema.communityDirectMessages)
      .where(eq(schema.communityDirectMessages.id, contentId))
      .limit(1);
    return rows[0]?.publicId ?? null;
  }
  if (contentType === "post") {
    const rows = await db
      .select({ publicId: schema.communityPosts.publicId })
      .from(schema.communityPosts)
      .where(eq(schema.communityPosts.id, contentId))
      .limit(1);
    return rows[0]?.publicId ?? null;
  }
  const rows = await db
    .select({ publicId: schema.communityComments.publicId })
    .from(schema.communityComments)
    .where(eq(schema.communityComments.id, contentId))
    .limit(1);
  return rows[0]?.publicId ?? null;
}

async function loadMembership(
  db: AppDb,
  schoolId: string,
  communityId: string,
  identity: Identity,
) {
  let targetSchoolAccountId = identity.schoolAccountId ?? identity.id;
  if (identity.kind === "admin") {
    const mem = await db
      .select({ schoolAccountId: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .innerJoin(
        schema.memberships,
        eq(schema.memberships.schoolAccountId, schema.schoolAccounts.id),
      )
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, schoolId),
          eq(schema.schoolAccounts.userId, identity.id),
        ),
      )
      .limit(1);
    targetSchoolAccountId = mem[0]?.schoolAccountId ?? identity.id;
  }
  const community = await db
    .select({ publicId: schema.communities.publicId })
    .from(schema.communities)
    .where(
      and(eq(schema.communities.schoolId, schoolId), eq(schema.communities.id, communityId)),
    )
    .limit(1);
  if (!community[0]) return null;
  return findLearnerMembership(db, {
    schoolId,
    schoolAccountId: targetSchoolAccountId,
    entityType: "community",
    entityId: community[0].publicId,
  });
}

async function canReadCommunity(
  db: AppDb,
  schoolId: string,
  communityId: string,
  viewer: CommunityViewer,
  spaceId?: string | null,
) {
  if (viewer.kind === "admin") {
    return adminCan(viewer.context, "communities:read");
  }
  // Being a member isn't enough: the member's plan has to open the space.
  if (spaceId) {
    return (
      await accessibleSpaceIds(db, schoolId, viewer.learnerId, viewer.authenticationMethod)
    ).has(spaceId);
  }
  const membership = await loadMembership(db, schoolId, communityId, {
    kind: "learner",
    id: viewer.learnerId,
    publicId: viewer.learnerPublicId,
  });
  if (membership?.status === "active") return true;

  const accessible = await accessibleSpaceIds(db, schoolId, viewer.learnerId, viewer.authenticationMethod);
  if (accessible.size === 0) return false;
  const posts = await db
    .select({ spaceId: schema.communityPosts.spaceId })
    .from(schema.communityPosts)
    .where(
      and(
        eq(schema.communityPosts.schoolId, schoolId),
        eq(schema.communityPosts.communityId, communityId),
      ),
    );
  return posts.some((post) => post.spaceId !== null && accessible.has(post.spaceId));
}

async function canWriteCommunity(
  db: AppDb,
  schoolId: string,
  communityId: string,
  viewer: CommunityViewer,
  spaceId?: string | null,
) {
  if (viewer.kind === "admin") {
    return adminCan(viewer.context, "communities:write");
  }
  // Being a member isn't enough: the member's plan has to open the space.
  if (spaceId) {
    return (
      await accessibleSpaceIds(db, schoolId, viewer.learnerId, viewer.authenticationMethod)
    ).has(spaceId);
  }
  const membership = await loadMembership(db, schoolId, communityId, {
    kind: "learner",
    id: viewer.learnerId,
    publicId: viewer.learnerPublicId,
  });
  if (membership?.status === "active") return true;

  const accessible = await accessibleSpaceIds(db, schoolId, viewer.learnerId, viewer.authenticationMethod);
  if (accessible.size === 0) return false;
  const posts = await db
    .select({ spaceId: schema.communityPosts.spaceId })
    .from(schema.communityPosts)
    .where(
      and(
        eq(schema.communityPosts.schoolId, schoolId),
        eq(schema.communityPosts.communityId, communityId),
      ),
    );
  return posts.some((post) => post.spaceId !== null && accessible.has(post.spaceId));
}

async function canModerateCommunity(
  db: AppDb,
  schoolId: string,
  communityId: string,
  viewer: CommunityViewer,
  spaceId?: string | null,
) {
  if (viewer.kind === "admin") {
    return adminCan(viewer.context, "communities:moderate");
  }
  if (spaceId) return moderatesSpace(db, schoolId, viewer.learnerId, spaceId, viewer.authenticationMethod);
  const membership = await loadMembership(db, schoolId, communityId, {
    kind: "learner",
    id: viewer.learnerId,
    publicId: viewer.learnerPublicId,
  });
  return (
    membership?.status === "active" &&
    membership.role === "moderate"
  );
}

async function learnerPublicIds(db: AppDb, ids: (string | null)[]) {
  const internalIds = ids.filter((id): id is string => Boolean(id));
  if (internalIds.length === 0) return new Map<string, string>();
  const rows = await db
    .select({ id: schema.schoolAccounts.id, publicId: schema.schoolAccounts.publicId })
    .from(schema.schoolAccounts)
    .where(inArray(schema.schoolAccounts.id, internalIds));
  return new Map(rows.map((row) => [row.id, row.publicId]));
}

/**
 * Email is private: only the school's team sees it. Learner-facing responses
 * (feed, posts, comments, a member's own report) get the public profile only.
 */
export function communityActorEmailVisible(viewer: CommunityViewer): boolean {
  return viewer.kind === "admin";
}

/**
 * The school account a search's author filter names, by its profile id (an
 * author's `profileId`). Null when no account in the school has it.
 */
export async function communitySearchAuthor(
  db: AppDb,
  schoolId: string,
  profileId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, schoolId),
        eq(schema.schoolAccounts.publicId, profileId),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

/**
 * The match of each search hit, by internal post id: the post itself or the
 * matching comment, with a snippet around the first searched word.
 */
export async function communitySearchMatches(
  db: AppDb,
  viewer: CommunityViewer,
  hits: readonly CommunitySearchHit[],
  posts: ReadonlyMap<string, typeof schema.communityPosts.$inferSelect>,
  text: string,
): Promise<Map<string, CommunitySearchMatchDto>> {
  const commentIds = hits.flatMap((hit) => (hit.commentId ? [hit.commentId] : []));
  const comments = commentIds.length
    ? await db
        .select()
        .from(schema.communityComments)
        .where(inArray(schema.communityComments.id, commentIds))
    : [];
  const commentById = new Map(comments.map((row) => [row.id, row]));
  const actors = await communityActorMap(
    db,
    comments.map((row) => row.schoolAccountId),
    { includeEmail: communityActorEmailVisible(viewer) },
  );
  const terms = communitySearchTerms(text);
  const matches = new Map<string, CommunitySearchMatchDto>();
  for (const hit of hits) {
    const comment = hit.commentId ? commentById.get(hit.commentId) : undefined;
    if (comment) {
      matches.set(hit.postId, {
        kind: "comment",
        commentId: comment.publicId,
        commentAuthor: comment.schoolAccountId
          ? (actors.get(comment.schoolAccountId) ?? null)
          : null,
        snippet: communitySearchSnippet(communitySearchText(comment.content), terms),
        createdAt: serializeDate(comment.createdAt),
      });
      continue;
    }
    const post = posts.get(hit.postId);
    if (!post) continue;
    matches.set(hit.postId, {
      kind: "post",
      commentId: null,
      commentAuthor: null,
      snippet: communitySearchSnippet(communitySearchText(post.content), terms),
      createdAt: serializeDate(post.createdAt),
    });
  }
  return matches;
}

export async function communityActorMap(
  db: AppDb,
  accountIds: readonly (string | null)[],
  options: { includeEmail: boolean },
): Promise<Map<string, CommunityActorDto>> {
  const internalIds = [...new Set(accountIds.filter((id): id is string => Boolean(id)))];
  if (internalIds.length === 0) return new Map();
  const accounts = await db
    .select({
      id: schema.schoolAccounts.id,
      publicId: schema.schoolAccounts.publicId,
      schoolId: schema.schoolAccounts.schoolId,
      name: schema.schoolAccounts.displayName,
      email: schema.schoolAccounts.email,
      avatar: schema.schoolAccounts.avatar,
    })
    .from(schema.schoolAccounts)
    .where(inArray(schema.schoolAccounts.id, internalIds));
  if (accounts.length === 0) return new Map();
  const adminMemberships = await db
    .select({
      schoolAccountId: schema.memberships.schoolAccountId,
      userId: schema.schoolAccounts.userId,
    })
    .from(schema.memberships)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.memberships.schoolAccountId),
    )
    .where(inArray(schema.memberships.schoolAccountId, internalIds));
  const adminAccountMap = new Map(
    adminMemberships.map((m) => [m.schoolAccountId, m.userId]),
  );
  const actors = new Map<string, CommunityActorDto>();
  for (const row of accounts) {
    const adminUserId = adminAccountMap.get(row.id);
    const isAdmin = Boolean(adminUserId);
    const actor: CommunityActorDto = {
      id: isAdmin ? adminUserId! : row.publicId,
      kind: isAdmin ? "admin" : "learner",
      name: row.name,
      email: options.includeEmail ? row.email : null,
      imageUrl: row.avatar?.url ?? null,
      profileId: row.publicId,
    };
    actors.set(row.id, actor);
    actors.set(row.publicId, actor);
    if (adminUserId) {
      actors.set(adminUserId, actor);
    }
    actors.set(`account:${row.id}`, actor);
    actors.set(`learner:${row.id}`, actor);
    actors.set(`admin:${row.id}`, actor);
  }
  return actors;
}

async function communityReactionMap(
  db: AppDb,
  schoolId: string,
  communityId: string,
  entityType: "post" | "comment" | "reply",
  entityIds: readonly string[],
  viewer: CommunityViewer,
): Promise<Map<string, CommunityReactionDto[]>> {
  if (entityIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(schema.communityReactions)
    .where(
      and(
        eq(schema.communityReactions.schoolId, schoolId),
        eq(schema.communityReactions.communityId, communityId),
        eq(schema.communityReactions.entityType, entityType),
        inArray(schema.communityReactions.entityId, [...entityIds]),
      ),
    );
  const viewerLearnerId = viewer.kind === "learner" ? viewer.learnerId : null;
  const grouped = new Map<string, Map<string, CommunityReactionDto>>();
  for (const row of rows) {
    const byEmoji = grouped.get(row.entityId) ?? new Map();
    const reaction = byEmoji.get(row.emoji) ?? {
      emoji: row.emoji,
      count: 0,
      active: false,
    };
    reaction.count += 1;
    if (viewerLearnerId && row.schoolAccountId === viewerLearnerId)
      reaction.active = true;
    byEmoji.set(row.emoji, reaction);
    grouped.set(row.entityId, byEmoji);
  }
  return new Map(
    [...grouped].map(([entityId, byEmoji]) => [
      entityId,
      [...byEmoji.values()].sort(
        (left, right) =>
          EMOJIS.indexOf(left.emoji as CommunityEmoji) -
          EMOJIS.indexOf(right.emoji as CommunityEmoji),
      ),
    ]),
  );
}

async function communityCommentCountMap(
  db: AppDb,
  schoolId: string,
  postIds: readonly string[],
) {
  if (postIds.length === 0) return new Map<string, number>();
  const rows = await db
    .select({
      postId: schema.communityComments.postId,
      count: count(schema.communityComments.id),
    })
    .from(schema.communityComments)
    .where(
      and(
        eq(schema.communityComments.schoolId, schoolId),
        inArray(schema.communityComments.postId, [...postIds]),
        isNull(schema.communityComments.deletedAt),
      ),
    )
    .groupBy(schema.communityComments.postId);
  return new Map(rows.map((row) => [row.postId, Number(row.count)]));
}

async function communityPostSubscriptionSet(
  db: AppDb,
  schoolId: string,
  postIds: readonly string[],
  viewer: CommunityViewer,
): Promise<Set<string>> {
  if (postIds.length === 0 || viewer.kind !== "learner") return new Set();
  const rows = await db
    .select({ postId: schema.communityPostSubscribers.postId })
    .from(schema.communityPostSubscribers)
    .where(
      and(
        eq(schema.communityPostSubscribers.schoolId, schoolId),
        eq(schema.communityPostSubscribers.schoolAccountId, viewer.learnerId),
        inArray(schema.communityPostSubscribers.postId, [...postIds]),
      ),
    );
  return new Set(rows.map((row) => row.postId));
}

/**
 * Fills in the posts' polls as the viewer sees them: totals once they voted
 * or the poll closed, and always for the post's author, the space's
 * moderators and the school's team. `rows` are the posts' rows.
 */
async function attachPolls<T extends { id: string; poll: CommunityPollDto | null }>(
  db: AppDb,
  schoolId: string,
  viewer: CommunityViewer,
  items: T[],
  rows: ReadonlyArray<typeof schema.communityPosts.$inferSelect>,
  now: Date,
): Promise<T[]> {
  const withPoll = rows.filter((row) => row.poll);
  if (withPoll.length === 0) return items;
  const tallies = await communityPollTallies(
    db,
    schoolId,
    withPoll.map((row) => row.id),
    viewer.kind === "learner" ? viewer.learnerId : null,
  );
  const moderation = new Map<string, Promise<boolean>>();
  const moderates = (row: typeof schema.communityPosts.$inferSelect) => {
    if (viewer.kind === "admin") return Promise.resolve(true);
    const key = `${row.communityId}:${row.spaceId ?? ""}`;
    let known = moderation.get(key);
    if (!known) {
      known = canModerateCommunity(db, schoolId, row.communityId, viewer, row.spaceId);
      moderation.set(key, known);
    }
    return known;
  };
  const byPublicId = new Map(withPoll.map((row) => [row.publicId, row]));
  for (const item of items) {
    const row = byPublicId.get(item.id);
    if (!row?.poll) continue;
    item.poll = communityPollView(
      row.poll,
      tallies.get(row.id),
      {
        isLearner: viewer.kind === "learner",
        isAuthor: viewer.kind === "learner" && row.schoolAccountId === viewer.learnerId,
        isModerator: await moderates(row),
      },
      now,
    );
  }
  return items;
}

/** Which of these posts the learner saved to read later. */
export async function savedPostSet(
  db: AppDb,
  schoolId: string,
  schoolAccountId: string,
  postIds: readonly string[],
): Promise<Set<string>> {
  if (postIds.length === 0) return new Set();
  const rows = await db
    .select({ postId: schema.communitySavedPosts.postId })
    .from(schema.communitySavedPosts)
    .where(
      and(
        eq(schema.communitySavedPosts.schoolId, schoolId),
        eq(schema.communitySavedPosts.schoolAccountId, schoolAccountId),
        inArray(schema.communitySavedPosts.postId, [...postIds]),
      ),
    );
  return new Set(rows.map((row) => row.postId));
}

export async function listCommunities(
  db: AppDb,
  context: AdminContext,
  publicSchoolId: string,
  options: { cursor?: string; limit: number },
): Promise<Result<{ items: CommunityDto[]; nextCursor: string | null }>> {
  const school = communityContext(context);
  if (!school || !adminCan(context, "communities:read")) return forbidden();
  const cursor = decodeCommunityNameCursor(options.cursor);
  if (options.cursor && !cursor) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  const conditions = [
    eq(schema.communities.schoolId, school.schoolId),
    isNull(schema.communities.deletedAt),
  ];
  if (cursor) {
    conditions.push(
      or(
        gt(schema.communities.name, cursor.name),
        and(
          eq(schema.communities.name, cursor.name),
          gt(schema.communities.id, cursor.id),
        ),
      )!,
    );
  }
  const rows = await db
    .select()
    .from(schema.communities)
    .where(and(...conditions))
    .orderBy(asc(schema.communities.name), asc(schema.communities.id))
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  const featuredImage = await communityFeaturedImageMap(
    db,
    school.schoolId,
    page.map((row) => row.id),
  );
  const membersCount = await activeCommunityMemberCountMap(
    db,
    school.schoolId,
    page.map((row) => row.id),
  );
  const postsCount = await communityPostCountMap(
    db,
    school.schoolId,
    page.map((row) => row.id),
  );
  return {
    ok: true,
    value: {
      items: page.map((row) =>
        communityToDto(
          row,
          publicSchoolId,
          null,
          featuredImage.get(row.id) ?? null,
          membersCount.get(row.id) ?? 0,
          postsCount.get(row.id) ?? 0,
        ),
      ),
      nextCursor:
        rows.length > options.limit && page.at(-1)
          ? encodeCommunityNameCursor(page.at(-1)!.name, page.at(-1)!.id)
          : null,
    },
  };
}

/**
 * The communities a learner is an active member of, with any billing still
 * running for each. Offline communities are included so a learner can always
 * leave, and stop paying for, a community they belong to.
 */
export async function listLearnerCommunities(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  /** `now` decides whether a free trial is still running. */
  options: { cursor?: string; limit: number; now?: Date },
): Promise<
  Result<{ items: LearnerCommunityMembershipDto[]; nextCursor: string | null }>
> {
  const cursor = decodeCommunityNameCursor(options.cursor);
  if (options.cursor && !cursor) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  const conditions = [
    eq(schema.learnerMemberships.schoolId, viewer.schoolId),
    eq(schema.learnerMemberships.schoolAccountId, viewer.learnerId),
    eq(schema.learnerMemberships.entityType, "community"),
    eq(schema.learnerMemberships.isIncludedInPlan, false),
    eq(schema.learnerMemberships.status, "active"),
    eq(schema.communities.enabled, true),
    isNull(schema.communities.deletedAt),
  ];
  if (cursor) {
    conditions.push(
      or(
        gt(schema.communities.name, cursor.name),
        and(
          eq(schema.communities.name, cursor.name),
          gt(schema.communities.id, cursor.id),
        ),
      )!,
    );
  }
  const rows = await db
    .select({ community: schema.communities, membership: schema.learnerMemberships })
    .from(schema.learnerMemberships)
    .innerJoin(
      schema.communities,
      and(
        eq(schema.communities.publicId, schema.learnerMemberships.entityId),
        eq(schema.communities.schoolId, schema.learnerMemberships.schoolId),
      ),
    )
    .where(and(...conditions))
    .orderBy(asc(schema.communities.name), asc(schema.communities.id))
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  const featuredImage = await communityFeaturedImageMap(
    db,
    viewer.schoolId,
    page.map((row) => row.community.id),
  );
  const membersCount = await activeCommunityMemberCountMap(
    db,
    viewer.schoolId,
    page.map((row) => row.community.id),
  );
  const postsCount = await communityPostCountMap(
    db,
    viewer.schoolId,
    page.map((row) => row.community.id),
  );
  const billing = await learnerCommunityBillingMap(db, {
    schoolId: viewer.schoolId,
    schoolAccountId: viewer.learnerId,
    communityIds: page.map((row) => row.community.id),
    now: options.now ?? new Date(),
  });
  // Leaving is refused for team members (see `leaveCommunity`).
  const [team] = await db
    .select({ id: schema.memberships.id })
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.schoolId, viewer.schoolId),
        eq(schema.memberships.schoolAccountId, viewer.learnerId),
      ),
    )
    .limit(1);
  const onTeam = Boolean(team);
  return {
    ok: true,
    value: {
      items: page.map((row) => ({
        ...communityToDto(
          row.community,
          viewer.schoolPublicId,
          membershipToDto(
            row.membership,
            viewer.learnerPublicId,
            row.community.publicId,
          ),
          featuredImage.get(row.community.id) ?? null,
          membersCount.get(row.community.id) ?? 0,
          postsCount.get(row.community.id) ?? 0,
        ),
        billing: billing.get(row.community.id) ?? null,
        canLeave: !onTeam,
      })),
      nextCursor:
        rows.length > options.limit && page.at(-1)
          ? encodeCommunityNameCursor(
              page.at(-1)!.community.name,
              page.at(-1)!.community.id,
            )
          : null,
    },
  };
}

export async function listLearnerFeed(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  options: { cursor?: string; limit: number },
): Promise<Result<{ items: LearnerFeedPostDto[]; nextCursor: string | null }>> {
  const cursor = decodeLearnerFeedCursor(options.cursor);
  if (options.cursor && !cursor) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  const conditions = [
    eq(schema.communityPosts.schoolId, viewer.schoolId),
    isNull(schema.communityPosts.deletedAt),
    eq(schema.communities.schoolId, viewer.schoolId),
    isNull(schema.communities.deletedAt),
    eq(schema.communities.enabled, true),
    eq(schema.learnerMemberships.schoolId, viewer.schoolId),
    eq(schema.learnerMemberships.schoolAccountId, viewer.learnerId),
    eq(schema.learnerMemberships.entityType, "community"),
    eq(schema.learnerMemberships.isIncludedInPlan, false),
    eq(schema.learnerMemberships.status, "active"),
  ];
  if (cursor) {
    conditions.push(
      or(
        lt(schema.communityPosts.updatedAt, cursor.updatedAt),
        and(
          eq(schema.communityPosts.updatedAt, cursor.updatedAt),
          or(
            lt(schema.communityPosts.createdAt, cursor.createdAt),
            and(
              eq(schema.communityPosts.createdAt, cursor.createdAt),
              lt(schema.communityPosts.id, cursor.id),
            ),
          ),
        ),
      )!,
    );
  }
  const rows = await db
    .select({
      post: schema.communityPosts,
      community: {
        id: schema.communities.id,
        publicId: schema.communities.publicId,
        name: schema.communities.name,
        slug: schema.communities.slug,
      },
    })
    .from(schema.communityPosts)
    .innerJoin(
      schema.communities,
      eq(schema.communities.id, schema.communityPosts.communityId),
    )
    .innerJoin(
      schema.learnerMemberships,
      and(
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.entityId, schema.communities.publicId),
        eq(schema.learnerMemberships.schoolId, schema.communities.schoolId),
        eq(schema.learnerMemberships.schoolAccountId, viewer.learnerId),
        eq(schema.learnerMemberships.isIncludedInPlan, false),
      ),
    )
    .where(and(...conditions))
    .orderBy(
      desc(schema.communityPosts.updatedAt),
      desc(schema.communityPosts.createdAt),
      desc(schema.communityPosts.id),
    )
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  const postRows = page.map((row) => row.post);
  const learnerIds = await resolveLearnerMapForPosts(db, postRows);
  const actors = await communityActorMap(
    db,
    postRows.map((row) => row.schoolAccountId),
    { includeEmail: false },
  );
  const media = await communityMediaMap(
    db,
    viewer.schoolId,
    postRows.map((row) => row.id),
  );
  const commentsCount = await communityCommentCountMap(
    db,
    viewer.schoolId,
    postRows.map((row) => row.id),
  );
  const subscriptions = await communityPostSubscriptionSet(
    db,
    viewer.schoolId,
    postRows.map((row) => row.id),
    viewer,
  );
  const reactionMaps = await Promise.all(
    [...new Set(page.map((row) => row.community.id))].map(async (communityId) => {
      const postIds = page
        .filter((row) => row.community.id === communityId)
        .map((row) => row.post.id);
      return [
        communityId,
        await communityReactionMap(
          db,
          viewer.schoolId,
          communityId,
          "post",
          postIds,
          viewer,
        ),
      ] as const;
    }),
  );
  const reactions = new Map(reactionMaps);
  const spaceIds = await spacePublicIdMap(
    db,
    page.map((row) => row.post),
  );

  const items = page.map((row) => {
    const author = row.post.schoolAccountId
      ? (actors.get(row.post.schoolAccountId) ?? null)
      : null;
    const post = postToDto(
      row.post,
      row.post.schoolAccountId ? learnerIds.get(row.post.schoolAccountId) : null,
      row.community.publicId,
      media.get(row.post.id) ?? [],
      reactions.get(row.community.id)?.get(row.post.id) ?? [],
      commentsCount.get(row.post.id) ?? 0,
      subscriptions.has(row.post.id),
      author,
      spaceIds,
    );
    return {
      ...post,
      community: {
        id: row.community.publicId,
        name: row.community.name,
        slug: row.community.slug,
      },
    };
  });
  await attachMentions(db, viewer.schoolId, viewer, items);
  await attachPolls(db, viewer.schoolId, viewer, items, postRows, new Date());

  return {
    ok: true,
    value: {
      items,
      nextCursor:
        rows.length > options.limit && page.at(-1)
          ? encodeLearnerFeedCursor(page.at(-1)!.post)
          : null,
    },
  };
}

/**
 * Public community catalog. Membership and participation remain learner-only;
 * this operation only exposes non-deleted communities for the public
 * school site.
 */
export async function listPublicCommunities(
  db: AppDb,
  school: { schoolId: string; publicId: string; currency: string },
  options: { cursor?: string; limit: number },
): Promise<Result<{ items: PublicCommunityListItemDto[]; nextCursor: string | null }>> {
  const cursor = decodeCommunityNameCursor(options.cursor);
  if (options.cursor && !cursor) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  const conditions = [
    eq(schema.communities.schoolId, school.schoolId),
    isNull(schema.communities.deletedAt),
    eq(schema.communities.enabled, true),
  ];
  if (cursor) {
    conditions.push(
      or(
        gt(schema.communities.name, cursor.name),
        and(
          eq(schema.communities.name, cursor.name),
          gt(schema.communities.id, cursor.id),
        ),
      )!,
    );
  }
  const rows = await db
    .select()
    .from(schema.communities)
    .where(and(...conditions))
    .orderBy(asc(schema.communities.name), asc(schema.communities.id))
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  const communityIds = page.map((row) => row.id);
  const [featuredImage, membersCount, postsCount] = await Promise.all([
    communityFeaturedImageMap(db, school.schoolId, communityIds),
    activeCommunityMemberCountMap(db, school.schoolId, communityIds),
    communityPostCountMap(db, school.schoolId, communityIds),
  ]);
  const planRows =
    page.length === 0
      ? []
      : await db
          .select()
          .from(schema.storefrontPlans)
          .where(
            and(
              eq(schema.storefrontPlans.schoolId, school.schoolId),
              eq(schema.storefrontPlans.entityType, "community"),
              inArray(
                schema.storefrontPlans.entityId,
                page.map((community) => community.publicId),
              ),
              eq(schema.storefrontPlans.status, "active"),
            ),
          )
          .orderBy(
            desc(schema.storefrontPlans.isDefault),
            asc(schema.storefrontPlans.createdAt),
          );
  const currency = normalizeCurrency(school.currency);
  // The price shown is what checkout charges for the plan shown first.
  const priceByCommunity = new Map<string, number>();
  for (const plan of planRows) {
    if (!priceByCommunity.has(plan.entityId)) {
      priceByCommunity.set(plan.entityId, amountMinorForPlan(plan, currency));
    }
  }

  return {
    ok: true,
    value: {
      items: page.map((row) => ({
        ...communityToDto(
          row,
          school.publicId,
          null,
          featuredImage.get(row.id) ?? null,
          membersCount.get(row.id) ?? 0,
          postsCount.get(row.id) ?? 0,
        ),
        currency,
        priceMinor: priceByCommunity.get(row.publicId) ?? null,
      })),
      nextCursor:
        rows.length > options.limit && page.at(-1)
          ? encodeCommunityNameCursor(page.at(-1)!.name, page.at(-1)!.id)
          : null,
    },
  };
}

/**
 * Reads one community for the public school site. Membership and
 * participation remain learner-only; the public response is deliberately
 * discovery metadata with no viewer membership state.
 */
export async function getPublicCommunity(
  db: AppDb,
  school: { schoolId: string; publicId: string },
  communityPublicId: string,
): Promise<Result<CommunityDto>> {
  const community = await loadCommunity(db, school.schoolId, communityPublicId);
  if (!community || community.deletedAt || !community.enabled) return notFound();

  const [featuredImage, membersCount, postsCount] = await Promise.all([
    communityFeaturedImageFor(db, school.schoolId, community.id),
    activeCommunityMemberCount(db, school.schoolId, community.id),
    communityPostCount(db, school.schoolId, community.id),
  ]);

  return {
    ok: true,
    value: communityToDto(
      community,
      school.publicId,
      null,
      featuredImage,
      membersCount,
      postsCount,
    ),
  };
}

export async function createCommunity(
  db: AppDb,
  context: AdminContext,
  publicSchoolId: string,
  input: {
    name: string;
        gamificationEnabled: false,
        gamificationPoints: {},
        reactionPointsDailyCap: 20,
    slug?: string;
    description: string;
    banner: string;
    autoAcceptMembers: boolean;
    joiningReasonText: string;
  },
  clock: Clock,
): Promise<Result<CommunityDto>> {
  const school = communityContext(context);
  if (!school || !adminCan(context, "communities:write")) return forbidden();
  const name = input.name.trim();
  if (!name || name.length > 200) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  const publicId = createPublicId("com", clock);
  const slug = input.slug?.trim() || slugify(name, publicId);
  const now = clock.now();
  try {
    return await db.transaction(async (tx) => {
      if (
        await resourceSlugTaken(tx as AppDb, {
          schoolId: school.schoolId,
          slug,
          resourceType: "community",
        })
      ) {
        return {
          ok: false as const,
          error: createPlatformError("conflict", {
            safeDetails: { reason: "slug_taken" },
          }),
        };
      }
      const row = {
        id: uuidv7(clock),
        publicId,
        schoolId: school.schoolId,
        name,
        slug,
        description: input.description,
        banner: input.banner,
        featuredImage: null,
        autoAcceptMembers: input.autoAcceptMembers,
        joiningReasonText: input.joiningReasonText,
        enabled: false,
        directoryEnabled: false,
        directoryPlanFilter: false,
        profileFields: [],
        welcomeMessage: "",
        onboardingChecklist: true,
        directMessagesEnabled: false,
        directMessagesPolicy: "everyone" as const,
        gamificationEnabled: false,
        gamificationPoints: {},
        reactionPointsDailyCap: 20,
        deletedAt: null,
        createdBy: context.principalId,
        createdAt: now,
        updatedAt: now,
      };
      await tx.insert(schema.communities).values(row);
      await ensureSalesPage(
        tx as AppDb,
        {
          schoolId: row.schoolId,
          resourceType: "community",
          resourceId: row.id,
          resourcePublicId: row.publicId,
          name: row.name,
          description: row.description,
          slug: row.slug,
        },
        clock,
      );
      const contentMediaIds = [
        ...(await mediaIdsForRichTextContent(
          tx as AppDb,
          school.schoolId,
          input.description,
        )),
        ...(await mediaIdsForRichTextContent(
          tx as AppDb,
          school.schoolId,
          input.banner,
        )),
      ];
      const contentReferences = await reconcileMediaReferencesInTransaction(
        tx as AppDb,
        school.schoolId,
        [...new Set(contentMediaIds)],
        "community_content",
        row.id,
        row.publicId,
        clock,
      );
      if (!contentReferences.ok) return contentReferences;
      const [staff] = await tx
        .select({ schoolAccountId: schema.schoolAccounts.id })
        .from(schema.schoolAccounts)
        .innerJoin(
          schema.memberships,
          eq(schema.memberships.schoolAccountId, schema.schoolAccounts.id),
        )
        .where(
          and(
            eq(schema.schoolAccounts.schoolId, school.schoolId),
            eq(schema.schoolAccounts.userId, context.principalId),
          ),
        )
        .limit(1);
      const ownerSchoolAccountId = staff?.schoolAccountId;
      if (!ownerSchoolAccountId) {
        return { ok: false as const, error: createPlatformError("forbidden") };
      }
      const membership = await upsertLearnerMembership(
        tx as AppDb,
        {
          schoolId: school.schoolId,
          schoolAccountId: ownerSchoolAccountId,
          entityType: "community",
          entityId: row.publicId,
          status: "active",
          role: "moderate",
        },
        clock,
      );
      await tx.insert(schema.auditEvents).values({
        id: uuidv7(clock),
        schoolId: school.schoolId,
        actorId: context.principalId,
        action: "community.created",
        resourceType: "community",
        resourceId: publicId,
        requestId: context.requestId,
        createdAt: now,
      });
      return {
        ok: true as const,
        value: communityToDto(
          row,
          publicSchoolId,
          membershipToDto(membership, null, publicId, null, true),
          null,
          1,
        ),
      };
    });
  } catch (error) {
    if (String(error).includes("communities_school_slug_uidx")) {
      return {
        ok: false,
        error: createPlatformError("conflict", {
          safeDetails: { reason: "slug_taken" },
        }),
      };
    }
    throw error;
  }
}

export async function getCommunity(
  db: AppDb,
  school: { schoolId: string; publicId: string },
  publicId: string,
  viewer: CommunityViewer,
): Promise<Result<CommunityDto>> {
  const row = await loadCommunity(db, school.schoolId, publicId);
  if (!row) return notFound();
  if (viewer.kind === "learner" && !row.enabled) return notFound();
  if (viewer.kind === "admin" && !adminCan(viewer.context, "communities:read")) {
    return forbidden();
  }
  const identity: Identity =
    viewer.kind === "learner"
      ? { kind: "learner", id: viewer.learnerId, publicId: viewer.learnerPublicId }
      : {
          kind: "admin",
          id: viewer.context.principalId,
          publicId: viewer.context.principalId,
        };
  const membership = await loadMembership(db, school.schoolId, row.id, identity);
  // A learner withdrawing a paid request is told it will be refunded.
  const paymentReceived =
    membership?.status === "pending"
      ? (await paidCommunityRequestIds(db, school.schoolId, [membership.id])).has(
          membership.id,
        )
      : undefined;
  const awaitingPayment =
    membership?.status === "pending"
      ? (await communityRequestsAwaitingPayment(db, school.schoolId, [membership])).has(
          membership.id,
        )
      : undefined;
  const membersCount = await activeCommunityMemberCount(db, school.schoolId, row.id);
  const postsCount = await communityPostCount(db, school.schoolId, row.id);
  return {
    ok: true,
    value: communityToDto(
      row,
      school.publicId,
      membership
        ? {
            ...membershipToDto(
              membership,
              viewer.kind === "learner" ? viewer.learnerPublicId : null,
              publicId,
            ),
            ...(paymentReceived === undefined ? {} : { paymentReceived }),
            ...(awaitingPayment === undefined ? {} : { awaitingPayment }),
          }
        : null,
      await communityFeaturedImageFor(db, school.schoolId, row.id),
      membersCount,
      postsCount,
    ),
  };
}

export async function updateCommunity(
  db: AppDb,
  context: AdminContext,
  publicSchoolId: string,
  publicId: string,
  input: {
    name?: string;
    slug?: string;
    description?: string;
    banner?: string;
    autoAcceptMembers?: boolean;
    joiningReasonText?: string;
    enabled?: boolean;
    featuredImage?: MediaRef | null;
  },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<CommunityDto>> {
  const school = communityContext(context);
  if (!school || !adminCan(context, "communities:write")) return forbidden();
  const existing = await loadCommunity(db, school.schoolId, publicId);
  if (!existing) return notFound();
  if (input.name !== undefined && !input.name.trim()) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  // Like main, learners need a default plan to join through before the
  // community can go live.
  if (input.enabled === true && !existing.enabled) {
    const defaultPlan = await db
      .select({ id: schema.storefrontPlans.id })
      .from(schema.storefrontPlans)
      .where(
        and(
          eq(schema.storefrontPlans.schoolId, school.schoolId),
          eq(schema.storefrontPlans.entityType, "community"),
          eq(schema.storefrontPlans.entityId, existing.publicId),
          eq(schema.storefrontPlans.status, "active"),
          eq(schema.storefrontPlans.isDefault, true),
        ),
      )
      .limit(1);
    if (!defaultPlan[0]) {
      return {
        ok: false,
        error: createPlatformError("validation_failed", {
          safeDetails: { reason: "community_requires_default_payment_plan" },
        }),
      };
    }
    // Without a payment provider only a free plan lets anyone join.
    if (
      !(await schoolAcceptsPayments(db, school.schoolId, paymentProviderOverride))
    ) {
      const freePlan = await db
        .select({ id: schema.storefrontPlans.id })
        .from(schema.storefrontPlans)
        .where(
          and(
            eq(schema.storefrontPlans.schoolId, school.schoolId),
            eq(schema.storefrontPlans.entityType, "community"),
            eq(schema.storefrontPlans.entityId, existing.publicId),
            eq(schema.storefrontPlans.status, "active"),
            eq(schema.storefrontPlans.kind, "free"),
          ),
        )
        .limit(1);
      if (!freePlan[0]) return { ok: false, error: paymentProviderRequiredToGoLive() };
    }
  }
  const now = clock.now();
  try {
    return await db.transaction(async (tx) => {
      let next = {
        name: input.name?.trim() ?? existing.name,
        slug: input.slug?.trim() ?? existing.slug,
        description: input.description ?? existing.description,
        banner: input.banner ?? existing.banner,
        featuredImage: existing.featuredImage,
        autoAcceptMembers: input.autoAcceptMembers ?? existing.autoAcceptMembers,
        joiningReasonText: input.joiningReasonText ?? existing.joiningReasonText,
        enabled: input.enabled ?? existing.enabled,
        updatedAt: now,
      };
      if (
        next.slug !== existing.slug &&
        (await resourceSlugTaken(tx as AppDb, {
          schoolId: school.schoolId,
          slug: next.slug,
          resourceType: "community",
          resourceId: existing.id,
        }))
      ) {
        return {
          ok: false as const,
          error: createPlatformError("conflict", {
            safeDetails: { reason: "slug_taken" },
          }),
        };
      }
      if (input.description !== undefined || input.banner !== undefined) {
        const contentMediaIds = [
          ...(await mediaIdsForRichTextContent(
            tx as AppDb,
            school.schoolId,
            next.description,
          )),
          ...(await mediaIdsForRichTextContent(
            tx as AppDb,
            school.schoolId,
            next.banner,
          )),
        ];
        const contentReferences = await reconcileMediaReferencesInTransaction(
          tx as AppDb,
          school.schoolId,
          [...new Set(contentMediaIds)],
          "community_content",
          existing.id,
          existing.publicId,
          clock,
        );
        if (!contentReferences.ok) return contentReferences;
      }
      let featuredImage: MediaRef | null | undefined;
      if (input.featuredImage !== undefined) {
        await tx
          .delete(schema.mediaReferences)
          .where(
            and(
              eq(schema.mediaReferences.schoolId, school.schoolId),
              eq(schema.mediaReferences.resourceType, "community_artwork"),
              eq(schema.mediaReferences.resourceInternalId, existing.id),
            ),
          );
        let selectedMedia: typeof schema.media.$inferSelect | null = null;
        if (input.featuredImage?.mediaId) {
          const rows = await tx
            .select()
            .from(schema.media)
            .where(
              and(
                eq(schema.media.publicId, input.featuredImage.mediaId),
                eq(schema.media.schoolId, school.schoolId),
                eq(schema.media.status, "active"),
                eq(schema.media.kind, "image"),
              ),
            )
            .limit(1);
          selectedMedia = rows[0] ?? null;
          if (!selectedMedia) return notFound();
        }
        if (selectedMedia) {
          await tx.insert(schema.mediaReferences).values({
            id: uuidv7(clock),
            schoolId: school.schoolId,
            mediaId: selectedMedia.id,
            resourceType: "community_artwork",
            resourceInternalId: existing.id,
            resourcePublicId: existing.publicId,
            parentResourceInternalId: null,
            parentResourcePublicId: null,
            createdAt: now,
            updatedAt: now,
          });
          featuredImage = mediaRefFromCatalog(selectedMedia);
        } else {
          featuredImage = normalizeMediaRef(input.featuredImage);
        }
        next = { ...next, featuredImage };
      } else {
        featuredImage = await communityFeaturedImageFor(
          tx as AppDb,
          school.schoolId,
          existing.id,
        );
      }
      await tx
        .update(schema.communities)
        .set(next)
        .where(eq(schema.communities.id, existing.id));
      if (input.name !== undefined || input.slug !== undefined) {
        const updated = { ...existing, ...next };
        await ensureSalesPage(
          tx as AppDb,
          {
            schoolId: school.schoolId,
            resourceType: "community",
            resourceId: existing.id,
            resourcePublicId: existing.publicId,
            name: updated.name,
            description: updated.description,
            slug: updated.slug,
          },
          clock,
        );
      }
      await tx.insert(schema.auditEvents).values({
        id: uuidv7(clock),
        schoolId: school.schoolId,
        actorId: context.principalId,
        action: "community.updated",
        resourceType: "community",
        resourceId: publicId,
        requestId: context.requestId,
        createdAt: now,
      });
      const membersCount = await activeCommunityMemberCount(
        tx as unknown as AppDb,
        school.schoolId,
        existing.id,
      );
      const postsCount = await communityPostCount(
        tx as unknown as AppDb,
        school.schoolId,
        existing.id,
      );
      return {
        ok: true as const,
        value: communityToDto(
          { ...existing, ...next },
          publicSchoolId,
          null,
          featuredImage ?? null,
          membersCount,
          postsCount,
        ),
      };
    });
  } catch (error) {
    if (String(error).includes("communities_school_slug_uidx")) {
      return {
        ok: false,
        error: createPlatformError("conflict", {
          safeDetails: { reason: "slug_taken" },
        }),
      };
    }
    throw error;
  }
}

export async function deleteCommunity(
  db: AppDb,
  context: AdminContext,
  publicId: string,
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<{ id: string }>> {
  const school = communityContext(context);
  if (!school || !adminCan(context, "communities:write")) return forbidden();
  const existing = await loadCommunity(db, school.schoolId, publicId);
  if (!existing) return notFound();
  // A deleted community gives no access, so nobody may keep paying for it.
  const subscriptions = await activeCommunitySubscriptions(db, {
    schoolId: school.schoolId,
    communityId: existing.id,
  });
  const cancelled = await cancelCommunitySubscriptionsAtProvider(
    db,
    school.schoolId,
    subscriptions,
    paymentProviderOverride,
  );
  if (!cancelled.ok) return cancelled;
  const now = clock.now();
  await db.transaction(async (tx) => {
    await tx
      .update(schema.communities)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(schema.communities.id, existing.id));
    await markCommunitySubscriptionsCancelled(
      tx as unknown as AppDb,
      subscriptions,
      now,
    );
    for (const subscription of subscriptions) {
      await tx.insert(schema.auditEvents).values({
        id: uuidv7(clock),
        schoolId: school.schoolId,
        actorId: context.principalId,
        action: "community.subscription_cancelled",
        resourceType: "community_subscription",
        resourceId: subscription.publicId,
        requestId: context.requestId,
        createdAt: now,
      });
    }
    await tx
      .delete(schema.mediaReferences)
      .where(
        and(
          eq(schema.mediaReferences.schoolId, school.schoolId),
          eq(schema.mediaReferences.resourceType, "community_artwork"),
          eq(schema.mediaReferences.resourceInternalId, existing.id),
        ),
      );
    await tx
      .delete(schema.mediaReferences)
      .where(
        and(
          eq(schema.mediaReferences.schoolId, school.schoolId),
          eq(schema.mediaReferences.resourceType, "community_content"),
          eq(schema.mediaReferences.resourceInternalId, existing.id),
        ),
      );
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: school.schoolId,
      actorId: context.principalId,
      action: "community.deleted",
      resourceType: "community",
      resourceId: publicId,
      requestId: context.requestId,
      createdAt: now,
    });
  });
  return { ok: true, value: { id: publicId } };
}

export async function leaveCommunity(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  communityPublicId: string,
  clock: Clock,
  requestId: string,
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<{ left: boolean; accessEndsAt: string | null }>> {
  const community = await loadCommunity(db, viewer.schoolId, communityPublicId);
  if (!community) return notFound();

  const membership = await loadMembership(db, viewer.schoolId, community.id, {
    kind: "learner",
    id: viewer.learnerId,
    publicId: viewer.learnerPublicId,
  });
  if (membership?.status === "pending") {
    return withdrawCommunityRequest(
      db,
      viewer,
      community,
      membership,
      clock,
      requestId,
      paymentProviderOverride,
    );
  }
  if (membership?.status !== "active") {
    return { ok: true, value: { left: true, accessEndsAt: null } };
  }
  const [staffMembership] = await db
    .select({ id: schema.memberships.id })
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.schoolId, viewer.schoolId),
        eq(schema.memberships.schoolAccountId, membership.schoolAccountId),
      ),
    )
    .limit(1);
  if (staffMembership) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "cannot_leave_linked_admin_membership" },
      }),
    };
  }

  if (membership.role === "moderate") {
    const moderators = await db
      .select({ id: schema.learnerMemberships.id })
      .from(schema.learnerMemberships)
      .where(
        and(
          eq(schema.learnerMemberships.schoolId, viewer.schoolId),
          eq(schema.learnerMemberships.entityType, "community"),
          eq(schema.learnerMemberships.entityId, community.publicId),
          eq(schema.learnerMemberships.status, "active"),
          eq(schema.learnerMemberships.role, "moderate"),
          eq(schema.learnerMemberships.isIncludedInPlan, false),
        ),
      );
    if (moderators.length === 1) {
      return {
        ok: false,
        error: createPlatformError("conflict", {
          safeDetails: { reason: "cannot_leave_last_moderator" },
        }),
      };
    }
  }

  const subscriptions = await activeCommunitySubscriptions(db, {
    schoolId: viewer.schoolId,
    communityId: community.id,
    schoolAccountId: viewer.learnerId,
  });
  const planKinds = await communitySubscriptionPlanKinds(db, subscriptions);
  const planName = await membershipPlanName(db, viewer.schoolId, membership);
  const leaveBase = {
    schoolId: viewer.schoolId,
    schoolAccountId: viewer.learnerId,
    membershipPublicId: membership.publicId,
    communityName: community.name,
    planName,
  };

  // A subscription is paid up to the end of its period: leaving stops the
  // renewal and the member keeps access until then. The provider's
  // end-of-subscription webhook ends the membership.
  if (
    subscriptions.length > 0 &&
    subscriptions.every((subscription) => planKinds.get(subscription.id) === "subscription")
  ) {
    const alreadyScheduled = subscriptions.every((subscription) => subscription.cancelAt);
    if (alreadyScheduled) {
      return {
        ok: true,
        value: { left: false, accessEndsAt: latestCancelAt(subscriptions) },
      };
    }
    const scheduled = await scheduleCommunitySubscriptionsCancellation(
      db,
      viewer.schoolId,
      subscriptions.filter((subscription) => !subscription.cancelAt),
      clock,
      paymentProviderOverride,
    );
    if (!scheduled.ok) return scheduled;
    const accessEndsAt = [scheduled.value.accessEndsAt, ...subscriptions.map((row) => row.cancelAt)]
      .filter((date): date is Date => date instanceof Date)
      .reduce<Date | null>((latest, date) => (!latest || date > latest ? date : latest), null);
    const now = clock.now();
    await db.transaction(async (tx) => {
      await tx.insert(schema.auditEvents).values({
        id: uuidv7(clock),
        schoolId: viewer.schoolId,
        actorId: viewer.learnerPublicId,
        action: "community.membership_cancel_scheduled",
        resourceType: "community",
        resourceId: community.publicId,
        requestId,
        createdAt: now,
      });
      await recordActivity(
        tx as unknown as AppDb,
        {
          schoolId: viewer.schoolId,
          actorId: viewer.learnerId,
          type: ActivityType.COMMUNITY_LEFT,
          entityId: community.publicId,
          metadata: {
            membershipId: membership.publicId,
            accessEndsAt: accessEndsAt ? serializeDate(accessEndsAt) : null,
          },
        },
        clock,
      );
    });
    await notifyCommunityMemberLeft(
      db,
      { ...leaveBase, ending: "scheduled", accessEndsAt },
      clock,
    );
    return {
      ok: true,
      value: {
        left: false,
        accessEndsAt: accessEndsAt ? serializeDate(accessEndsAt) : null,
      },
    };
  }

  // Free, one-time and installment memberships end now. Installments still
  // to be charged are cancelled first, so a member is never removed while
  // still being charged. Nothing is refunded.
  const paid =
    subscriptions.length > 0 || (await membershipHasPaid(db, viewer.schoolId, membership.id));
  const cancelled = await cancelCommunitySubscriptionsAtProvider(
    db,
    viewer.schoolId,
    subscriptions,
    paymentProviderOverride,
  );
  if (!cancelled.ok) return cancelled;

  const now = clock.now();
  await db.transaction(async (tx) => {
    await revokeCommunityMembershipAccess(
      tx as unknown as AppDb,
      {
        schoolId: viewer.schoolId,
        learnerId: viewer.learnerId,
        membershipId: membership.id,
      },
      clock,
      { cancelSubscription: false },
    );
    await markCommunitySubscriptionsCancelled(
      tx as unknown as AppDb,
      subscriptions,
      now,
    );
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: viewer.schoolId,
      actorId: viewer.learnerPublicId,
      action: "community.membership_left",
      resourceType: "community",
      resourceId: community.publicId,
      requestId,
      createdAt: now,
    });
    await recordActivity(
      tx as unknown as AppDb,
      {
        schoolId: viewer.schoolId,
        actorId: viewer.learnerId,
        type: ActivityType.COMMUNITY_LEFT,
        entityId: community.publicId,
        metadata: { membershipId: membership.publicId },
      },
      clock,
    );
  });

  if (paid) {
    await notifyCommunityMemberLeft(
      db,
      {
        ...leaveBase,
        ending: subscriptions.length > 0 ? "installments" : "ended",
        accessEndsAt: null,
      },
      clock,
    );
  }
  return { ok: true, value: { left: true, accessEndsAt: null } };
}

/**
 * A learner takes back their request to join a community that approves its
 * members. A request that already paid gets its payment refunded and its
 * subscription cancelled first (through the school's own provider); if the
 * provider refuses, the request stays as it was. The request then ends, and
 * the learner can ask again later.
 */
async function withdrawCommunityRequest(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  community: { id: string; publicId: string },
  membership: { id: string; publicId: string },
  clock: Clock,
  requestId: string,
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<{ left: boolean; accessEndsAt: string | null }>> {
  const billing = await refundAndStopCommunityMembershipBilling(
    db,
    {
      schoolId: viewer.schoolId,
      membershipId: membership.id,
      actorId: viewer.learnerPublicId,
      requestId,
    },
    clock,
    paymentProviderOverride,
  );
  if (!billing.ok) return billing;
  const now = clock.now();
  await db.transaction(async (tx) => {
    await revokeCommunityMembershipAccess(
      tx as unknown as AppDb,
      {
        schoolId: viewer.schoolId,
        learnerId: viewer.learnerId,
        membershipId: membership.id,
      },
      clock,
      { cancelSubscription: false },
    );
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: viewer.schoolId,
      actorId: viewer.learnerPublicId,
      action: "community.membership_request_withdrawn",
      resourceType: "community",
      resourceId: community.publicId,
      requestId,
      createdAt: now,
    });
  });
  return { ok: true, value: { left: true, accessEndsAt: null } };
}

function latestCancelAt(subscriptions: ActiveCommunitySubscription[]): string | null {
  const latest = subscriptions
    .map((subscription) => subscription.cancelAt)
    .filter((date): date is Date => date instanceof Date)
    .reduce<Date | null>((max, date) => (!max || date > max ? date : max), null);
  return latest ? serializeDate(latest) : null;
}

/** The name of the plan a community membership is on, if it is still around. */
async function membershipPlanName(
  db: AppDb,
  schoolId: string,
  membership: { paymentPlanId: string | null },
): Promise<string | null> {
  if (!membership.paymentPlanId) return null;
  const [plan] = await db
    .select({ name: schema.storefrontPlans.name })
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, schoolId),
        eq(schema.storefrontPlans.publicId, membership.paymentPlanId),
      ),
    )
    .limit(1);
  return plan?.name ?? null;
}

/** Whether the membership was paid for (free joins record a zero payment). */
async function membershipHasPaid(
  db: AppDb,
  schoolId: string,
  membershipId: string,
): Promise<boolean> {
  const [payment] = await db
    .select({ id: schema.communityPayments.id })
    .from(schema.communityPayments)
    .innerJoin(
      schema.communityCheckoutAttempts,
      eq(schema.communityCheckoutAttempts.id, schema.communityPayments.checkoutId),
    )
    .where(
      and(
        eq(schema.communityCheckoutAttempts.schoolId, schoolId),
        eq(schema.communityPayments.membershipId, membershipId),
        eq(schema.communityPayments.status, "succeeded"),
        gt(schema.communityPayments.amountMinor, 0),
      ),
    )
    .limit(1);
  return Boolean(payment);
}

/**
 * Join requests, among `requests`, on a paid plan whose payment never
 * arrived (an abandoned or unfinished checkout). Approving one would let the
 * learner in for free, so they wait until the payment comes in, when they
 * become ordinary paid requests.
 */
export async function communityRequestsAwaitingPayment(
  db: AppDb,
  schoolId: string,
  requests: Array<{ id: string; paymentPlanId: string | null }>,
): Promise<Set<string>> {
  const planIds = [
    ...new Set(
      requests.flatMap((request) => (request.paymentPlanId ? [request.paymentPlanId] : [])),
    ),
  ];
  if (planIds.length === 0) return new Set();
  const plans = await db
    .select({ publicId: schema.storefrontPlans.publicId, kind: schema.storefrontPlans.kind })
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, schoolId),
        eq(schema.storefrontPlans.entityType, "community"),
        inArray(schema.storefrontPlans.publicId, planIds),
      ),
    );
  const paidPlans = new Set(
    plans.filter((plan) => plan.kind !== "free").map((plan) => plan.publicId),
  );
  const onPaidPlan = requests.filter(
    (request) => request.paymentPlanId && paidPlans.has(request.paymentPlanId),
  );
  const settled = await settledCommunityRequestIds(
    db,
    schoolId,
    onPaidPlan.map((request) => request.id),
  );
  return new Set(
    onPaidPlan.filter((request) => !settled.has(request.id)).map((request) => request.id),
  );
}

type CommunityMemberFilters = {
  status?: "active" | "payment_failed" | "expired" | "pending" | "rejected" | "paused" | "banned";
  search?: string;
  /** Only active members on a free trial (the list's "On trial" tab). */
  trialing?: boolean;
};

/**
 * The admin member list's filters, as conditions on learner memberships.
 * `trial` is needed only for the `trialing` filter: it decides whether a free
 * trial is still running.
 */
function communityMemberConditions(
  schoolId: string,
  communityPublicId: string,
  filters: CommunityMemberFilters,
  trial?: { db: AppDb; now: Date },
): SQL[] {
  const conditions: SQL[] = [
    eq(schema.learnerMemberships.schoolId, schoolId),
    eq(schema.learnerMemberships.entityType, "community"),
    eq(schema.learnerMemberships.entityId, communityPublicId),
    eq(schema.learnerMemberships.isIncludedInPlan, false),
  ];
  if (filters.status) {
    conditions.push(eq(schema.learnerMemberships.status, filters.status));
  }
  const search = filters.search?.trim();
  if (search) {
    const term = `%${search.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
    conditions.push(
      or(
        ilike(schema.schoolAccounts.displayName, term),
        ilike(schema.schoolAccounts.email, term),
      )!,
    );
  }
  if (filters.trialing && trial) {
    conditions.push(trialingCommunityMembershipWhere(trial.db, trial.now)!);
  }
  return conditions;
}

type CommunityMemberStats = {
  lastSeenAt: Date | null;
  postsCount: number;
  totalPaid: Array<{ currency: string; amountMinor: number }>;
};

function laterDate(a: Date | null | undefined, b: Date | null | undefined): Date | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a > b ? a : b;
}

/**
 * Per member of one community: when they were last seen (their last sign-in
 * to the school, or their latest post or comment here, whichever is later),
 * how many posts they have here, and what they have paid for the community,
 * net of refunds. Everything is read from existing records; nothing extra is
 * written when members browse.
 */
export async function communityMemberStats(
  db: AppDb,
  schoolId: string,
  communityId: string,
  schoolAccountIds: readonly string[],
): Promise<Map<string, CommunityMemberStats>> {
  const ids = [...new Set(schoolAccountIds)];
  const stats = new Map<string, CommunityMemberStats>();
  if (ids.length === 0) return stats;
  for (const id of ids) stats.set(id, { lastSeenAt: null, postsCount: 0, totalPaid: [] });
  const [accounts, posts, comments, payments] = await Promise.all([
    db
      .select({
        id: schema.schoolAccounts.id,
        lastActiveAt: schema.schoolAccounts.lastActiveAt,
      })
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, schoolId),
          inArray(schema.schoolAccounts.id, ids),
        ),
      ),
    db
      .select({
        schoolAccountId: schema.communityPosts.schoolAccountId,
        posts: count(),
        latest: max(schema.communityPosts.createdAt),
      })
      .from(schema.communityPosts)
      .where(
        and(
          eq(schema.communityPosts.schoolId, schoolId),
          eq(schema.communityPosts.communityId, communityId),
          inArray(schema.communityPosts.schoolAccountId, ids),
          isNull(schema.communityPosts.deletedAt),
        ),
      )
      .groupBy(schema.communityPosts.schoolAccountId),
    db
      .select({
        schoolAccountId: schema.communityComments.schoolAccountId,
        latest: max(schema.communityComments.createdAt),
      })
      .from(schema.communityComments)
      .where(
        and(
          eq(schema.communityComments.schoolId, schoolId),
          eq(schema.communityComments.communityId, communityId),
          inArray(schema.communityComments.schoolAccountId, ids),
        ),
      )
      .groupBy(schema.communityComments.schoolAccountId),
    db
      .select({
        schoolAccountId: schema.communityCheckoutAttempts.schoolAccountId,
        currency: schema.communityPayments.currency,
        paid: sum(
          sql`${schema.communityPayments.amountMinor} - ${schema.communityPayments.refundedAmountMinor}`,
        ),
      })
      .from(schema.communityPayments)
      .innerJoin(
        schema.communityCheckoutAttempts,
        eq(schema.communityCheckoutAttempts.id, schema.communityPayments.checkoutId),
      )
      .where(
        and(
          eq(schema.communityCheckoutAttempts.schoolId, schoolId),
          eq(schema.communityCheckoutAttempts.communityId, communityId),
          inArray(schema.communityCheckoutAttempts.schoolAccountId, ids),
          inArray(schema.communityPayments.status, ["succeeded", "refunded"]),
        ),
      )
      .groupBy(
        schema.communityCheckoutAttempts.schoolAccountId,
        schema.communityPayments.currency,
      ),
  ]);
  for (const account of accounts) {
    stats.get(account.id)!.lastSeenAt = account.lastActiveAt;
  }
  for (const row of posts) {
    const entry = row.schoolAccountId ? stats.get(row.schoolAccountId) : undefined;
    if (!entry) continue;
    entry.postsCount = Number(row.posts);
    entry.lastSeenAt = laterDate(entry.lastSeenAt, toDate(row.latest));
  }
  for (const row of comments) {
    const entry = row.schoolAccountId ? stats.get(row.schoolAccountId) : undefined;
    if (!entry) continue;
    entry.lastSeenAt = laterDate(entry.lastSeenAt, toDate(row.latest));
  }
  for (const row of payments) {
    const entry = row.schoolAccountId ? stats.get(row.schoolAccountId) : undefined;
    const amountMinor = Number(row.paid ?? 0);
    if (!entry || amountMinor <= 0) continue;
    entry.totalPaid.push({ currency: row.currency, amountMinor });
  }
  for (const entry of stats.values()) {
    entry.totalPaid.sort((a, b) => a.currency.localeCompare(b.currency));
  }
  return stats;
}

/** `max()` of a timestamp comes back as a Date or, on some drivers, a string. */
function toDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

type CommunityMemberRow = {
  membership: typeof schema.learnerMemberships.$inferSelect;
  learnerPublicId: string | null;
};

/** Admin member-list entries, with billing, activity and payment details. */
async function adminCommunityMemberDtos(
  db: AppDb,
  schoolId: string,
  community: { id: string; publicId: string },
  rows: CommunityMemberRow[],
  /** Decides whether a free trial is still running. */
  now: Date = new Date(),
): Promise<CommunityMembershipDto[]> {
  if (rows.length === 0) return [];
  const accountIds = rows.map((row) => row.membership.schoolAccountId);
  const actors = await communityActorMap(db, accountIds, { includeEmail: true });
  const ownerRows = await db
    .select({ schoolAccountId: schema.memberships.schoolAccountId })
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.schoolId, schoolId),
        eq(schema.memberships.isOwner, true),
        inArray(schema.memberships.schoolAccountId, accountIds),
      ),
    );
  const ownerIds = new Set(ownerRows.map((row) => row.schoolAccountId));
  const pending = rows
    .filter((row) => row.membership.status === "pending")
    .map((row) => row.membership);
  const paidRequestIds = await paidCommunityRequestIds(
    db,
    schoolId,
    pending.map((membership) => membership.id),
  );
  const awaitingPaymentIds = await communityRequestsAwaitingPayment(
    db,
    schoolId,
    pending,
  );
  const [stats, profiles, trials] = await Promise.all([
    communityMemberStats(db, schoolId, community.id, accountIds),
    adminCommunityMemberProfiles(db, schoolId, community.id, accountIds),
    communityMembershipTrials(
      db,
      rows.map((row) => row.membership),
      now,
    ),
  ]);
  // Admins see each member's subscription, as on main; learner-facing
  // membership responses leave it out.
  return rows.map((row) => {
    const memberStats = stats.get(row.membership.schoolAccountId);
    return {
      ...membershipToDto(
        row.membership,
        row.learnerPublicId,
        community.publicId,
        row.membership.schoolAccountId
          ? (actors.get(row.membership.schoolAccountId) ?? null)
          : null,
        ownerIds.has(row.membership.schoolAccountId),
      ),
      subscriptionId: row.membership.subscriptionId,
      subscriptionMethod: row.membership.subscriptionMethod,
      paymentReceived: paidRequestIds.has(row.membership.id),
      awaitingPayment: awaitingPaymentIds.has(row.membership.id),
      lastSeenAt: memberStats?.lastSeenAt?.toISOString() ?? null,
      postsCount: memberStats?.postsCount ?? 0,
      totalPaid: memberStats?.totalPaid ?? [],
      profile: profiles.get(row.membership.schoolAccountId),
      ...trials.get(row.membership.id),
    };
  });
}

/** One page of a community's members, oldest first, with the list's filters. */
async function communityMemberPage(
  db: AppDb,
  schoolId: string,
  communityPublicId: string,
  filters: CommunityMemberFilters,
  cursor: { date: Date; id: string } | null,
  limit: number,
  now: Date = new Date(),
) {
  const conditions = communityMemberConditions(schoolId, communityPublicId, filters, {
    db,
    now,
  });
  if (cursor) {
    conditions.push(
      or(
        gt(schema.learnerMemberships.createdAt, cursor.date),
        and(
          eq(schema.learnerMemberships.createdAt, cursor.date),
          gt(schema.learnerMemberships.id, cursor.id),
        ),
      )!,
    );
  }
  const rows = await db
    .select({
      membership: schema.learnerMemberships,
      learnerPublicId: schema.schoolAccounts.publicId,
    })
    .from(schema.learnerMemberships)
    .leftJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.learnerMemberships.schoolAccountId),
    )
    .where(and(...conditions))
    .orderBy(asc(schema.learnerMemberships.createdAt), asc(schema.learnerMemberships.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    page,
    next:
      rows.length > limit && last
        ? { date: last.membership.createdAt, id: last.membership.id }
        : null,
  };
}

export async function listMemberships(
  db: AppDb,
  context: AdminContext,
  communityPublicId: string,
  options: CommunityMemberFilters & {
    cursor?: string;
    limit: number;
  },
  /** Decides whether a free trial is still running. */
  now: Date = new Date(),
): Promise<
  Result<{
    items: CommunityMembershipDto[];
    nextCursor: string | null;
    statusCounts?: CommunityMemberStatusCounts;
  }>
> {
  const school = communityContext(context);
  if (!school || !adminCan(context, "communities:read")) return forbidden();
  const community = await loadCommunity(db, school.schoolId, communityPublicId);
  if (!community) return notFound();
  const cursor = decodeCursor(options.cursor);
  if (options.cursor && !cursor) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  const [{ page, next }, statusCounts] = await Promise.all([
    communityMemberPage(
      db,
      school.schoolId,
      community.publicId,
      options,
      cursor,
      options.limit,
      now,
    ),
    // The first page says how many match, so the list can offer to act on all.
    cursor
      ? Promise.resolve(undefined)
      : communityMemberStatusCounts(db, school.schoolId, community.publicId, options.search),
  ]);
  return {
    ok: true,
    value: {
      items: await adminCommunityMemberDtos(db, school.schoolId, community, page, now),
      nextCursor: next ? encodeCursor(next.date, next.id) : null,
      ...(statusCounts ? { statusCounts } : {}),
    },
  };
}

/** How many of the community's members have each status, for one search. */
async function communityMemberStatusCounts(
  db: AppDb,
  schoolId: string,
  communityPublicId: string,
  search: string | undefined,
): Promise<CommunityMemberStatusCounts> {
  const rows = await db
    .select({
      status: schema.learnerMemberships.status,
      count: count(schema.learnerMemberships.id),
    })
    .from(schema.learnerMemberships)
    .leftJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.learnerMemberships.schoolAccountId),
    )
    .where(and(...communityMemberConditions(schoolId, communityPublicId, { search })))
    .groupBy(schema.learnerMemberships.status);
  const counts: CommunityMemberStatusCounts = {
    active: 0,
    payment_failed: 0,
    expired: 0,
    pending: 0,
    rejected: 0,
    paused: 0,
    banned: 0,
  };
  for (const row of rows) {
    if (row.status in counts) {
      counts[row.status as keyof CommunityMemberStatusCounts] = Number(row.count);
    }
  }
  return counts;
}

/** The most members one export holds. */
export const COMMUNITY_MEMBERS_EXPORT_LIMIT = 10_000;
const COMMUNITY_MEMBERS_EXPORT_PAGE = 500;

const MEMBER_STATUS_LABELS: Record<CommunityMembershipDto["status"], string> = {
  active: "Active",
  pending: "Waiting",
  rejected: "Rejected",
  payment_failed: "Payment failed",
  expired: "Expired",
  paused: "Paused",
  banned: "Banned",
};

/** "USD 10.50; EUR 5.00": what a member paid, for a spreadsheet. */
export function formatMemberTotalPaid(
  totalPaid: ReadonlyArray<{ currency: string; amountMinor: number }>,
): string {
  return totalPaid
    .map(
      (entry) =>
        `${entry.currency.toUpperCase()} ${minorToMajor(entry.amountMinor, entry.currency).toFixed(currencyExponent(entry.currency))}`,
    )
    .join("; ");
}

export const COMMUNITY_MEMBERS_CSV_COLUMNS = [
  "Name",
  "Email",
  "Status",
  "Role",
  "Plan",
  "Joined",
  "Last seen",
  "Posts",
  "Total paid",
] as const;

/** The member list's rows as they appear in the CSV export. */
export function communityMembersCsv(
  members: ReadonlyArray<CommunityMembershipDto>,
  planNames: ReadonlyMap<string, string>,
): string {
  // The header row is written even when nobody matches.
  const lines = [COMMUNITY_MEMBERS_CSV_COLUMNS.map(csvCell).join(",")];
  for (const member of members) {
    lines.push(
      [
        member.member?.name ?? "",
        member.member?.email ?? "",
        MEMBER_STATUS_LABELS[member.status] ?? member.status,
        member.role,
        member.paymentPlanId ? (planNames.get(member.paymentPlanId) ?? "Archived plan") : "",
        member.createdAt,
        member.lastSeenAt ?? "",
        member.postsCount ?? 0,
        formatMemberTotalPaid(member.totalPaid ?? []),
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

/**
 * The community's member list, with the list's status and search filters, as
 * one CSV file of up to {@link COMMUNITY_MEMBERS_EXPORT_LIMIT} members.
 */
export async function exportCommunityMembers(
  db: AppDb,
  context: AdminContext,
  communityPublicId: string,
  filters: CommunityMemberFilters,
  clock: Clock,
): Promise<Result<CommunityMembersExport>> {
  const school = communityContext(context);
  if (!school || !adminCan(context, "communities:read")) return forbidden();
  const community = await loadCommunity(db, school.schoolId, communityPublicId);
  if (!community) return notFound();
  const members: CommunityMembershipDto[] = [];
  let cursor: { date: Date; id: string } | null = null;
  let truncated = false;
  for (;;) {
    const remaining = COMMUNITY_MEMBERS_EXPORT_LIMIT - members.length;
    const { page, next } = await communityMemberPage(
      db,
      school.schoolId,
      community.publicId,
      filters,
      cursor,
      Math.min(COMMUNITY_MEMBERS_EXPORT_PAGE, remaining),
    );
    members.push(...(await adminCommunityMemberDtos(db, school.schoolId, community, page)));
    if (!next) break;
    if (members.length >= COMMUNITY_MEMBERS_EXPORT_LIMIT) {
      truncated = true;
      break;
    }
    cursor = next;
  }
  const plans = await db
    .select({ publicId: schema.storefrontPlans.publicId, name: schema.storefrontPlans.name })
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, school.schoolId),
        eq(schema.storefrontPlans.entityType, "community"),
        eq(schema.storefrontPlans.entityId, community.publicId),
      ),
    );
  const planNames = new Map(plans.map((plan) => [plan.publicId, plan.name]));
  const date = clock.now().toISOString().slice(0, 10);
  const slug = community.slug || community.publicId;
  return {
    ok: true,
    value: {
      fileName: `${slug}-members-${date}.csv`,
      contentType: "text/csv",
      csv: communityMembersCsv(members, planNames),
      rowCount: members.length,
      truncated,
    },
  };
}

const BULK_ACTION_FROM_STATUS = {
  approve: "pending",
  reject: "pending",
  remove: "active",
} as const;

/**
 * Approves, rejects or removes several members of one community. Each member
 * goes through {@link updateMembership}, exactly as a single change would, so
 * refunds, cancelled billing, emails and notifications are the same. One
 * member failing doesn't stop the others; each gets its own result.
 */
export async function bulkUpdateCommunityMembers(
  db: AppDb,
  context: AdminContext,
  communityPublicId: string,
  input: BulkUpdateCommunityMembersBody,
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
): Promise<Result<BulkUpdateCommunityMembersResult>> {
  const school = communityContext(context);
  if (!school || !adminCan(context, "communities:moderate")) return forbidden();
  const community = await loadCommunity(db, school.schoolId, communityPublicId);
  if (!community) return notFound();
  const rejectionReason = input.rejectionReason?.trim() || null;
  if (input.action !== "approve" && !rejectionReason) {
    return {
      ok: false,
      error: createPlatformError("validation_failed", {
        safeDetails: { reason: "membership_rejection_reason_required" },
      }),
    };
  }
  if (Boolean(input.match) === Boolean(input.membershipIds)) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  const fromStatus = BULK_ACTION_FROM_STATUS[input.action];
  let nextCursor: string | null | undefined;
  let membershipIds: string[];
  if (input.match) {
    const cursor = decodeCursor(input.cursor);
    if (input.cursor && !cursor) {
      return { ok: false, error: createPlatformError("validation_failed") };
    }
    const matched = await bulkMatchedMembershipIds(
      db,
      school.schoolId,
      community.publicId,
      input.action,
      input.match,
      cursor,
    );
    membershipIds = matched.membershipIds;
    nextCursor = matched.nextCursor;
  } else {
    membershipIds = [...new Set(input.membershipIds)];
  }
  if (membershipIds.length === 0) {
    return {
      ok: true,
      value: {
        results: [],
        succeeded: 0,
        failed: 0,
        ...(nextCursor !== undefined ? { nextCursor } : {}),
      },
    };
  }
  const existing = await db
    .select({
      publicId: schema.learnerMemberships.publicId,
      status: schema.learnerMemberships.status,
    })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, school.schoolId),
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.entityId, community.publicId),
        eq(schema.learnerMemberships.isIncludedInPlan, false),
        inArray(schema.learnerMemberships.publicId, membershipIds),
      ),
    );
  const statuses = new Map(existing.map((row) => [row.publicId, row.status]));
  const results: BulkUpdateCommunityMembersResult["results"] = [];
  // Approval and rejection notices go out together from one fan-out job.
  const notices: LearnerNotificationInput[] = [];
  // Approved members' auto-follows go in together, in one statement.
  const autoFollows: AutoFollowMember[] = [];
  for (const membershipId of membershipIds) {
    const status = statuses.get(membershipId);
    if (!status) {
      results.push({
        membershipId,
        ok: false,
        error: toPublicHttpError(createPlatformError("not_found")).body,
      });
      continue;
    }
    if (status !== fromStatus) {
      results.push({
        membershipId,
        ok: false,
        error: toPublicHttpError(
          createPlatformError("conflict", {
            safeDetails: {
              reason:
                fromStatus === "pending" ? "membership_not_pending" : "membership_not_active",
            },
          }),
        ).body,
      });
      continue;
    }
    const updated = await updateMembership(
      db,
      context,
      membershipId,
      input.action === "approve"
        ? { status: "active", rejectionReason: null }
        : { status: "rejected", rejectionReason },
      clock,
      paymentProviderOverride,
      {
        deferLearnerNotice: (notice) => notices.push(notice),
        deferAutoFollow: (member) => autoFollows.push(member),
      },
    );
    results.push(
      updated.ok
        ? { membershipId, ok: true, membership: updated.value }
        : { membershipId, ok: false, error: toPublicHttpError(updated.error).body },
    );
  }
  await autoFollowCommunitySpaces(
    db,
    { schoolId: school.schoolId, communityPublicId: community.publicId, members: autoFollows },
    clock,
  );
  if (notices.length > 0) {
    await queueNotificationFanout(
      db,
      school.schoolId,
      { kind: "learner_notifications", items: notices },
      clock,
    );
  }
  const succeeded = results.filter((result) => result.ok).length;
  return {
    ok: true,
    value: {
      results,
      succeeded,
      failed: results.length - succeeded,
      ...(nextCursor !== undefined ? { nextCursor } : {}),
    },
  };
}

/**
 * The next members (up to {@link COMMUNITY_MEMBERS_BULK_LIMIT}, oldest first)
 * that match the list's filters and that the action applies to. Like the
 * list's own checkboxes, it leaves out the school's owners and, for approve,
 * requests whose payment never arrived.
 */
async function bulkMatchedMembershipIds(
  db: AppDb,
  schoolId: string,
  communityPublicId: string,
  action: keyof typeof BULK_ACTION_FROM_STATUS,
  match: { status?: CommunityMemberFilters["status"]; search?: string },
  cursor: { date: Date; id: string } | null,
): Promise<{ membershipIds: string[]; nextCursor: string | null }> {
  const fromStatus = BULK_ACTION_FROM_STATUS[action];
  if (match.status && match.status !== fromStatus) {
    return { membershipIds: [], nextCursor: null };
  }
  const { page, next } = await communityMemberPage(
    db,
    schoolId,
    communityPublicId,
    { status: fromStatus, search: match.search },
    cursor,
    COMMUNITY_MEMBERS_BULK_LIMIT,
  );
  const accountIds = page.map((row) => row.membership.schoolAccountId);
  const owners =
    accountIds.length > 0
      ? await db
          .select({ schoolAccountId: schema.memberships.schoolAccountId })
          .from(schema.memberships)
          .where(
            and(
              eq(schema.memberships.schoolId, schoolId),
              eq(schema.memberships.isOwner, true),
              inArray(schema.memberships.schoolAccountId, accountIds),
            ),
          )
      : [];
  const ownerIds = new Set(owners.map((row) => row.schoolAccountId));
  const candidates = page
    .map((row) => row.membership)
    .filter((membership) => !ownerIds.has(membership.schoolAccountId));
  const awaitingPayment =
    action === "approve"
      ? await communityRequestsAwaitingPayment(db, schoolId, candidates)
      : new Set<string>();
  return {
    membershipIds: candidates
      .filter((membership) => !awaitingPayment.has(membership.id))
      .map((membership) => membership.publicId),
    nextCursor: next ? encodeCursor(next.date, next.id) : null,
  };
}

/**
 * Invites someone by email onto one of the community's plans. The invite is
 * the approval, so the membership is active right away, on that plan, with the
 * plan's included products. No payment is taken.
 */
export async function inviteCommunityMember(
  db: AppDb,
  context: AdminContext,
  publicSchoolId: string,
  communityPublicId: string,
  input: { email: string; name: string; planId: string },
  clock: Clock,
): Promise<Result<CommunityMembershipDto>> {
  const school = communityContext(context);
  if (!school || !adminCan(context, "communities:write")) return forbidden();
  const community = await loadCommunity(db, school.schoolId, communityPublicId);
  if (!community) return notFound();
  if (!community.enabled) {
    return {
      ok: false,
      error: createPlatformError("validation_failed", {
        safeDetails: { reason: "community_offline" },
      }),
    };
  }
  const plan = (
    await db
      .select()
      .from(schema.storefrontPlans)
      .where(
        and(
          eq(schema.storefrontPlans.schoolId, school.schoolId),
          eq(schema.storefrontPlans.entityType, "community"),
          eq(schema.storefrontPlans.entityId, community.publicId),
          eq(schema.storefrontPlans.publicId, input.planId),
          eq(schema.storefrontPlans.status, "active"),
        ),
      )
      .limit(1)
  )[0];
  if (!plan) return notFound();

  const bannedEmail = await communityBanFor(
    db,
    {
      schoolId: school.schoolId,
      communityId: community.id,
      communityPublicId: community.publicId,
      email: input.email,
    },
    clock.now(),
  );
  if (bannedEmail) return memberBanned();
  const account = await ensureLearnerAccountByEmail(
    db,
    { schoolId: school.schoolId, email: input.email, name: input.name },
    clock,
  );
  if (
    await communityBanFor(
      db,
      {
        schoolId: school.schoolId,
        communityId: community.id,
        communityPublicId: community.publicId,
        schoolAccountId: account.id,
      },
      clock.now(),
    )
  ) {
    return memberBanned();
  }
  const existing = await findLearnerMembership(db, {
    schoolId: school.schoolId,
    schoolAccountId: account.id,
    entityType: "community",
    entityId: community.publicId,
  });
  const membership = await db.transaction((tx) =>
    activateCommunityPlan(
      tx as unknown as AppDb,
      {
        schoolId: school.schoolId,
        publicSchoolId,
        learnerId: account.id,
        schoolAccountId: account.id,
        learnerPublicId: account.publicId,
        learnerEmail: account.email,
        learnerName: input.name,
        requestId: context.requestId,
      },
      community,
      plan,
      clock,
      "",
      { invited: true },
    ),
  );
  if (existing?.status !== "active") {
    await queueCommunityInviteEmail(
      db,
      {
        schoolId: school.schoolId,
        schoolAccountId: account.id,
        communityName: community.name,
        membershipPublicId: membership.publicId,
        // The invite activates the membership: the welcome message comes in
        // this email rather than a second one sent the same second.
        welcomeParagraphs: () =>
          claimInvitedMemberWelcome(
            db,
            {
              schoolId: school.schoolId,
              schoolAccountId: account.id,
              entityId: community.publicId,
            },
            community,
            clock,
          ),
      },
      clock,
    );
  }
  const actors = await communityActorMap(db, [account.id], {
    includeEmail: true,
  });
  return {
    ok: true,
    value: membershipToDto(
      membership,
      account.publicId,
      community.publicId,
      actors.get(account.id) ?? null,
    ),
  };
}

/** The learner notification for a declined community join request. */
export function communityRejectionNotice(
  t: LearnerTranslator["t"],
  input: { communityName?: string | null; reason?: string | null; refunded: boolean },
) {
  const communityName = input.communityName?.trim();
  const trimmedReason = input.reason?.trim();
  // The reason sits between two sentences, so it ends like one.
  const reason =
    trimmedReason && !/[.!?…。]$/u.test(trimmedReason) ? `${trimmedReason}.` : trimmedReason;
  const body = [
    communityName
      ? t("emails.learnerNotifications.membershipRejectedBody", { community: communityName })
      : t("emails.learnerNotifications.membershipRejectedBodyNoName"),
    reason ? t("emails.learnerNotifications.membershipRejectedReason", { reason }) : null,
    input.refunded ? t("emails.learnerNotifications.membershipRejectedRefunded") : null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(" ");
  return {
    type: "community_membership_rejected" as const,
    title: t("emails.learnerNotifications.membershipRejectedTitle"),
    body,
    href: input.refunded ? "/dashboard/account/purchases" : "/dashboard",
  };
}

export async function updateMembership(
  db: AppDb,
  context: AdminContext,
  membershipPublicId: string,
  input: {
    status?: "active" | "pending" | "rejected";
    role?: "member" | "moderator" | "owner";
    rejectionReason?: string | null;
  },
  clock: Clock,
  paymentProviderOverride?: PaymentProvider,
  options: {
    /** Takes the learner's approval or rejection notice instead of sending
     * it, so a bulk change can send them all from one fan-out job. */
    deferLearnerNotice?: (notice: LearnerNotificationInput) => void;
    /** Takes the member's auto-follow instead of applying it, so a bulk
     * approval follows spaces for everyone in one statement. */
    deferAutoFollow?: (member: AutoFollowMember) => void;
  } = {},
): Promise<Result<CommunityMembershipDto>> {
  const school = communityContext(context);
  if (!school || !adminCan(context, "communities:moderate")) return forbidden();
  const rows = await db
    .select({
      membership: schema.learnerMemberships,
      communityId: schema.communities.id,
      communityPublicId: schema.communities.publicId,
      communityName: schema.communities.name,
      learnerPublicId: schema.schoolAccounts.publicId,
    })
    .from(schema.learnerMemberships)
    .innerJoin(
      schema.communities,
      and(
        eq(schema.communities.publicId, schema.learnerMemberships.entityId),
        eq(schema.communities.schoolId, schema.learnerMemberships.schoolId),
      ),
    )
    .leftJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.learnerMemberships.schoolAccountId),
    )
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, school.schoolId),
        eq(schema.learnerMemberships.publicId, membershipPublicId),
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.isIncludedInPlan, false),
      ),
    )
    .limit(1);
  const existing = rows[0]?.membership;
  if (!existing) return notFound();
  // A banned or suspended member is let back in only by lifting the ban
  // (`unbanCommunityMember`), which records who did it and why.
  if (existing.status === "banned" && input.status !== undefined) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "member_banned" },
      }),
    };
  }
  const [staffMembership] = await db
    .select({ userId: schema.schoolAccounts.userId, isOwner: schema.memberships.isOwner })
    .from(schema.memberships)
    .innerJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.memberships.schoolAccountId),
    )
    .where(
      and(
        eq(schema.memberships.schoolId, school.schoolId),
        eq(schema.memberships.schoolAccountId, existing.schoolAccountId),
      ),
    )
    .limit(1);
  if (staffMembership?.userId === context.principalId) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "cannot_change_own_membership" },
      }),
    };
  }
  const now = clock.now();
  const existingPublicRole =
    staffMembership?.isOwner === true
      ? "owner"
      : existing.role === "moderate"
        ? "moderator"
        : "member";
  if (
    input.role !== undefined &&
    input.role !== existingPublicRole &&
    (input.status ?? existing.status) !== "active"
  ) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "cannot_change_role_inactive_member" },
      }),
    };
  }
  const nextStatus = input.status ?? existing.status;
  const nextPublicRole = input.role ?? existingPublicRole;
  const requestedRejectionReason =
    input.rejectionReason === undefined
      ? existing.rejectionReason
      : input.rejectionReason?.trim() || null;
  if (nextStatus === "rejected" && !requestedRejectionReason) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "membership_rejection_reason_required" },
      }),
    };
  }
  const next = {
    status: nextStatus,
    role: learnerMembershipRole(nextStatus, nextPublicRole),
    rejectionReason: nextStatus === "rejected" ? requestedRejectionReason : null,
    updatedAt: now,
  };
  if (
    await isLastActiveModerator(
      db,
      school.schoolId,
      rows[0]!.communityPublicId,
      existing,
      { ...next, role: nextPublicRole },
    )
  ) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "cannot_remove_last_moderator" },
      }),
    };
  }
  // A request on a paid plan is approved only once its payment has arrived;
  // approving an unpaid checkout would let the learner in for free.
  if (
    existing.status === "pending" &&
    next.status === "active" &&
    (await communityRequestsAwaitingPayment(db, school.schoolId, [existing])).has(existing.id)
  ) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "payment_not_received" },
      }),
    };
  }
  // Rejecting a paid join request (a community that approves its members
  // holds paid joins until staff decide) gives the money back first. If the
  // provider refuses, the request stays waiting.
  const rejectsRequest = existing.status === "pending" && next.status === "rejected";
  let refundedRequest = false;
  if (rejectsRequest) {
    const refundable = await refundableCommunityPayments(db, {
      schoolId: school.schoolId,
      membershipIds: [existing.id],
    });
    const refunded = await refundCommunityPaymentsAtProvider(
      db,
      {
        schoolId: school.schoolId,
        actorId: context.principalId,
        requestId: context.requestId,
      },
      refundable,
      clock,
      paymentProviderOverride,
    );
    if (!refunded.ok) return refunded;
    refundedRequest = refundable.length > 0;
  }
  // Removing, rejecting or un-approving a member ends their access, so any
  // community billing they still have must stop too. The provider is called
  // first: if it fails, nothing is changed and the member stays as they were.
  const endsAccess = input.status !== undefined && next.status !== "active";
  const subscriptions =
    endsAccess && existing.schoolAccountId
      ? await activeCommunitySubscriptions(db, {
          schoolId: school.schoolId,
          communityId: rows[0]!.communityId,
          schoolAccountId: existing.schoolAccountId,
        })
      : [];
  const cancelled = await cancelCommunitySubscriptionsAtProvider(
    db,
    school.schoolId,
    subscriptions,
    paymentProviderOverride,
  );
  if (!cancelled.ok) return cancelled;
  const actors = await communityActorMap(db, [existing.schoolAccountId], {
    includeEmail: true,
  });
  await db.transaction(async (tx) => {
    const txDb = tx as unknown as AppDb;
    await tx
      .update(schema.learnerMemberships)
      .set(next)
      .where(eq(schema.learnerMemberships.id, existing.id));
    const autoFollow = autoFollowForMembershipChange(existing, { ...existing, ...next });
    if (autoFollow && options.deferAutoFollow) options.deferAutoFollow(autoFollow);
    else if (autoFollow) {
      await autoFollowCommunitySpaces(
        txDb,
        {
          schoolId: school.schoolId,
          communityPublicId: existing.entityId,
          members: [autoFollow],
        },
        clock,
      );
    }
    await queueMembershipEvents(txDb, {
      membership: existing,
      previousStatus: existing.status,
      nextStatus: next.status,
      clock,
    });
    if (endsAccess && existing.status === "active") {
      // Products included in the member's community plan go with it.
      const included = await tx
        .select()
        .from(schema.learnerMemberships)
        .where(
          and(
            eq(schema.learnerMemberships.parentMembershipId, existing.id),
            eq(schema.learnerMemberships.status, "active"),
          ),
        );
      if (included.length > 0) {
        await tx
          .update(schema.learnerMemberships)
          .set({ status: "expired", updatedAt: now })
          .where(
            inArray(
              schema.learnerMemberships.id,
              included.map((row) => row.id),
            ),
          );
        for (const row of included) {
          await queueMembershipEvents(txDb, {
            membership: row,
            previousStatus: row.status,
            nextStatus: "expired",
            clock,
          });
        }
      }
    }
    if (
      next.status === "active" &&
      existing.status !== "active" &&
      existing.paymentPlanId &&
      existing.schoolAccountId
    ) {
      // Approving a request is what lets the member in, so the products
      // bundled into their plan are granted now.
      const [plan] = await tx
        .select()
        .from(schema.storefrontPlans)
        .where(
          and(
            eq(schema.storefrontPlans.schoolId, school.schoolId),
            eq(schema.storefrontPlans.publicId, existing.paymentPlanId),
          ),
        )
        .limit(1);
      if (plan) {
        await grantIncludedProducts(
          txDb,
          { schoolId: school.schoolId, schoolAccountId: existing.schoolAccountId },
          plan,
          { id: existing.id, sessionId: existing.sessionId },
          clock,
        );
      }
    }
    await markCommunitySubscriptionsCancelled(txDb, subscriptions, now);
    for (const subscription of subscriptions) {
      await tx.insert(schema.auditEvents).values({
        id: uuidv7(clock),
        schoolId: school.schoolId,
        actorId: context.principalId,
        action: "community.subscription_cancelled",
        resourceType: "community_subscription",
        resourceId: subscription.publicId,
        requestId: context.requestId,
        createdAt: now,
      });
    }
  });
  if (
    next.status === "active" &&
    existing.status !== "active" &&
    existing.schoolAccountId
  ) {
    await recordActivity(
      db,
      {
        schoolId: school.schoolId,
        actorId: existing.schoolAccountId,
        type: ActivityType.COMMUNITY_MEMBERSHIP_GRANTED,
        entityId: rows[0]?.communityPublicId ?? existing.entityId,
        metadata: { membershipId: existing.publicId, grantedBy: context.principalId },
      },
      clock,
    );
    await recordActivity(
      db,
      {
        schoolId: school.schoolId,
        actorId: existing.schoolAccountId,
        type: ActivityType.COMMUNITY_JOINED,
        entityId: rows[0]?.communityPublicId ?? existing.entityId,
        metadata: { membershipId: existing.publicId },
      },
      clock,
    );
  }
  await db.insert(schema.auditEvents).values({
    id: uuidv7(clock),
    schoolId: school.schoolId,
    actorId: context.principalId,
    action: "community.membership_updated",
    resourceType: "community_membership",
    resourceId: membershipPublicId,
    requestId: context.requestId,
    createdAt: now,
  });
  if (
    next.status === "active" &&
    existing.status !== "active" &&
    existing.schoolAccountId &&
    rows[0]?.communityPublicId
  ) {
    const { t } = await schoolLearnerTranslator(db, school.schoolId);
    const notice = {
      type: "community_membership_granted",
      title: t("emails.learnerNotifications.membershipApprovedTitle"),
      body: t("emails.learnerNotifications.membershipApprovedBody"),
      href: "/dashboard",
    };
    if (options.deferLearnerNotice) {
      options.deferLearnerNotice({ schoolAccountId: existing.schoolAccountId, ...notice });
    } else {
      await createLearnerNotification(
        db,
        { schoolId: school.schoolId, schoolAccountId: existing.schoolAccountId },
        notice,
        clock,
      );
    }
  }
  if (rejectsRequest && existing.schoolAccountId) {
    // Tell the learner their request was turned down, and that any payment
    // they made for it has been given back.
    const { t } = await schoolLearnerTranslator(db, school.schoolId);
    const notice = communityRejectionNotice(t, {
      communityName: rows[0]?.communityName,
      reason: next.rejectionReason,
      refunded: refundedRequest,
    });
    if (options.deferLearnerNotice) {
      options.deferLearnerNotice({ schoolAccountId: existing.schoolAccountId, ...notice });
    } else {
      await createLearnerNotification(
        db,
        { schoolId: school.schoolId, schoolAccountId: existing.schoolAccountId },
        notice,
        clock,
      );
    }
  }
  const updated = { ...existing, ...next };
  const trials = await communityMembershipTrials(db, [updated], clock.now());
  return {
    ok: true,
    value: {
      ...membershipToDto(
        updated,
        rows[0]?.learnerPublicId,
        rows[0]?.communityPublicId,
        existing.schoolAccountId ? (actors.get(existing.schoolAccountId) ?? null) : null,
        staffMembership?.isOwner === true,
      ),
      ...trials.get(updated.id),
    },
  };
}

async function loadPost(db: AppDb, schoolId: string, publicId: string) {
  const rows = await db
    .select()
    .from(schema.communityPosts)
    .where(
      and(
        eq(schema.communityPosts.schoolId, schoolId),
        eq(schema.communityPosts.publicId, publicId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function learnerPostHref(
  db: AppDb,
  schoolId: string,
  postPublicId: string,
  fragment?: string,
) {
  const rows = await db
    .select({ spacePublicId: schema.spaces.publicId })
    .from(schema.communityPosts)
    .innerJoin(schema.spaces, eq(schema.spaces.id, schema.communityPosts.spaceId))
    .where(
      and(
        eq(schema.communityPosts.schoolId, schoolId),
        eq(schema.communityPosts.publicId, postPublicId),
      ),
    )
    .limit(1);
  const spacePublicId = rows[0]?.spacePublicId;
  if (!spacePublicId) return "/dashboard";
  return `/dashboard/s/${encodeURIComponent(spacePublicId)}/${encodeURIComponent(postPublicId)}${fragment ?? ""}`;
}

/**
 * The `post_comment` fan-out: tells staff, the post's author, the author of
 * the comment replied to and everyone subscribed to the post (all but the
 * commenter) about a new comment or reply, then anyone @mentioned in it.
 * Nothing is sent for a comment or post deleted since. Learner notifications
 * reach streams and devices through `deliverLater`, once committed.
 */
export async function fanOutCommentNotifications(
  db: AppDb,
  schoolId: string,
  commentId: string,
  clock: Clock,
  deliverLater: (deliver: () => void) => void,
): Promise<void> {
  const [comment] = await db
    .select()
    .from(schema.communityComments)
    .where(
      and(
        eq(schema.communityComments.schoolId, schoolId),
        eq(schema.communityComments.id, commentId),
      ),
    )
    .limit(1);
  if (!comment || comment.deletedAt || !comment.schoolAccountId) return;
  const [post] = await db
    .select()
    .from(schema.communityPosts)
    .where(eq(schema.communityPosts.id, comment.postId))
    .limit(1);
  if (!post || post.deletedAt) return;
  const actorId = comment.schoolAccountId;
  const isReply = Boolean(comment.parentCommentId);
  const [parent] = comment.parentCommentId
    ? await db
        .select({ schoolAccountId: schema.communityComments.schoolAccountId })
        .from(schema.communityComments)
        .where(eq(schema.communityComments.id, comment.parentCommentId))
        .limit(1)
    : [];
  const fragment = `#${encodeURIComponent(comment.publicId)}`;
  const [actor] = await db
    .select({ name: schema.schoolAccounts.displayName })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.id, actorId))
    .limit(1);
  const actorName = actor?.name.trim() || null;
  await createSchoolAdminNotifications(
    db,
    schoolId,
    {
      excludeSchoolAccountId: actorId,
      type: isReply ? "community_reply" : "community_comment",
      title: isReply ? "New space reply" : "New space comment",
      body: isReply
        ? `${actorName ?? "A learner"} replied to “${post.title}”.`
        : `${actorName ?? "A learner"} commented on “${post.title}”.`,
      href: await staffPostHref(db, schoolId, post.publicId, fragment),
    },
    clock,
  );
  const recipients = new Set<string>();
  // The post's author and the author of the comment replied to hear about
  // activity on their own words (`community_comment`, `community_reply`);
  // other subscribers only follow the thread and get
  // `community_thread_activity`, a broadcast type whose email is off by
  // default (notification-email-policy.ts).
  const involved = new Set<string>();
  if (post.schoolAccountId) involved.add(post.schoolAccountId);
  if (parent?.schoolAccountId) involved.add(parent.schoolAccountId);
  for (const id of involved) recipients.add(id);
  const subscribers = await db
    .select({ schoolAccountId: schema.communityPostSubscribers.schoolAccountId })
    .from(schema.communityPostSubscribers)
    .where(eq(schema.communityPostSubscribers.postId, post.id));
  for (const subscriber of subscribers) {
    if (subscriber.schoolAccountId) recipients.add(subscriber.schoolAccountId);
  }
  recipients.delete(actorId);
  // Following a thread outlives access; only tell people who can still read it.
  if (post.spaceId && recipients.size > 0) {
    const access = await accessibleSpaceIdsForAccounts(
      db,
      schoolId,
      [...recipients],
      "email",
    );
    for (const id of recipients) {
      if (!access.get(id)?.has(post.spaceId)) recipients.delete(id);
    }
  }
  if (recipients.size > 0) {
    const learnerPostUrl = await learnerPostHref(db, schoolId, post.publicId, fragment);
    const content = commentNotificationContent(
      await schoolLearnerTranslator(db, schoolId),
      {
        isReply,
        author: actorName,
        post: post.title,
        excerpt: notificationExcerpt(comment.content),
      },
    );
    const created = await createLearnerNotifications(
      db,
      schoolId,
      [...recipients].map((schoolAccountId) => ({
        schoolAccountId,
        type: involved.has(schoolAccountId)
          ? isReply
            ? ("community_reply" as const)
            : ("community_comment" as const)
          : ("community_thread_activity" as const),
        ...content,
        href: learnerPostUrl,
      })),
      clock,
    );
    deliverLater(created.deliver);
  }
  await notifyCommunityMentions(
    db,
    {
      schoolId,
      authorAccountId: actorId,
      post: {
        id: post.id,
        publicId: post.publicId,
        title: post.title,
        spaceId: post.spaceId,
      },
      comment: { id: comment.id, publicId: comment.publicId },
      content: comment.content,
    },
    clock,
    { deliverLater },
  );
}

/** The admin app has no post view, so staff go to the post on the school
 * site. */
async function staffPostHref(
  db: AppDb,
  schoolId: string,
  postPublicId: string,
  fragment?: string,
) {
  const siteUrl = await schoolSiteUrl(db, schoolId);
  if (!siteUrl) return null;
  return `${siteUrl}${await learnerPostHref(db, schoolId, postPublicId, fragment)}`;
}

async function postSpaceId(db: AppDb, postId: string): Promise<string | null> {
  const [row] = await db
    .select({ spaceId: schema.communityPosts.spaceId })
    .from(schema.communityPosts)
    .where(eq(schema.communityPosts.id, postId))
    .limit(1);
  return row?.spaceId ?? null;
}

async function loadComment(db: AppDb, schoolId: string, publicId: string) {
  const rows = await db
    .select()
    .from(schema.communityComments)
    .where(
      and(
        eq(schema.communityComments.schoolId, schoolId),
        eq(schema.communityComments.publicId, publicId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function resolveLearnerMapForPosts(
  db: AppDb,
  rows: (typeof schema.communityPosts.$inferSelect)[],
) {
  return learnerPublicIds(
    db,
    rows.map((row) => row.schoolAccountId),
  );
}

export async function mapLearnerSpaceFeedPosts(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  rows: Array<{
    post: typeof schema.communityPosts.$inferSelect;
    space: typeof schema.spaces.$inferSelect;
  }>,
  now: Date = new Date(),
): Promise<LearnerSpaceFeedPostDto[]> {
  if (rows.length === 0) return [];

  const postRows = rows.map((row) => row.post);
  const communityIds = [...new Set(postRows.map((row) => row.communityId))];
  const communities = await db
    .select({
      id: schema.communities.id,
      publicId: schema.communities.publicId,
      name: schema.communities.name,
      slug: schema.communities.slug,
    })
    .from(schema.communities)
    .where(inArray(schema.communities.id, communityIds));
  const communityById = new Map(
    communities.map((community) => [community.id, community]),
  );
  const learnerIds = await resolveLearnerMapForPosts(db, postRows);
  const actors = await communityActorMap(
    db,
    postRows.map((row) => row.schoolAccountId),
    { includeEmail: false },
  );
  const media = await communityMediaMap(
    db,
    viewer.schoolId,
    postRows.map((row) => row.id),
  );
  const commentsCount = await communityCommentCountMap(
    db,
    viewer.schoolId,
    postRows.map((row) => row.id),
  );
  const subscriptions = await communityPostSubscriptionSet(
    db,
    viewer.schoolId,
    postRows.map((row) => row.id),
    viewer,
  );
  const saved = await savedPostSet(
    db,
    viewer.schoolId,
    viewer.learnerId,
    postRows.map((row) => row.id),
  );
  const reactionMaps = await Promise.all(
    communityIds.map(async (communityId) => {
      const postIds = postRows
        .filter((row) => row.communityId === communityId)
        .map((row) => row.id);
      return [
        communityId,
        await communityReactionMap(
          db,
          viewer.schoolId,
          communityId,
          "post",
          postIds,
          viewer,
        ),
      ] as const;
    }),
  );
  const reactions = new Map(reactionMaps);

  const items = rows.flatMap((row) => {
    const community = communityById.get(row.post.communityId);
    if (!community) return [];
    const author = row.post.schoolAccountId
      ? (actors.get(row.post.schoolAccountId) ?? null)
      : null;
    const post = postToDto(
      row.post,
      row.post.schoolAccountId ? learnerIds.get(row.post.schoolAccountId) : null,
      community.publicId,
      media.get(row.post.id) ?? [],
      reactions.get(row.post.communityId)?.get(row.post.id) ?? [],
      commentsCount.get(row.post.id) ?? 0,
      subscriptions.has(row.post.id),
      author,
      new Map([[row.space.id, row.space.publicId]]),
    );
    return [
      {
        ...post,
        community: {
          id: community.publicId,
          name: community.name,
          slug: community.slug,
        },
        space: {
          id: row.space.publicId,
          name: row.space.name,
          slug: row.space.slug,
          description: row.space.description,
          logo: row.space.logo,
          featuredImage: normalizeMediaRef(row.space.featuredImage),
        },
        saved: saved.has(row.post.id),
      },
    ];
  });
  await attachPolls(db, viewer.schoolId, viewer, items, postRows, now);
  return attachMentions(db, viewer.schoolId, viewer, items);
}

async function resolveLearnerMapForComments(
  db: AppDb,
  rows: (typeof schema.communityComments.$inferSelect)[],
) {
  return learnerPublicIds(
    db,
    rows.map((row) => row.schoolAccountId),
  );
}

export async function listPosts(
  db: AppDb,
  viewer: CommunityViewer,
  school: { schoolId: string; publicId: string },
  communityPublicId: string,
  options: {
    cursor?: string;
    limit: number;
    spaceId?: string;
    search?: string;
    authorId?: string;
    sort?: CommunitySearchSort;
  },
  now: Date = new Date(),
): Promise<
  Result<{
    items: Array<CommunityPostDto & { match?: CommunitySearchMatchDto }>;
    nextCursor: string | null;
  }>
> {
  const community = await loadCommunity(db, school.schoolId, communityPublicId);
  if (!community) return notFound();
  if (!(await canReadCommunity(db, school.schoolId, community.id, viewer)))
    return forbidden();
  const search = options.search?.trim() ?? "";
  // Pinned posts lead the community's feed and each space's ("Start here"),
  // but not one member's posts on their profile.
  const showPinnedFirst = !options.authorId;
  const cursor = search ? null : decodeCommunityPostCursor(options.cursor);
  const searchOffset = search ? decodeSearchCursor(options.cursor) : 0;
  if ((options.cursor && !search && !cursor) || searchOffset === null) {
    return { ok: false, error: createPlatformError("validation_failed") };
  }
  let spaceId: string | undefined;
  if (options.spaceId) {
    const [space] = await db
      .select({ id: schema.spaces.id })
      .from(schema.spaces)
      .where(
        and(
          eq(schema.spaces.schoolId, school.schoolId),
          eq(schema.spaces.publicId, options.spaceId),
        ),
      )
      .limit(1);
    if (!space) return notFound();
    spaceId = space.id;
  }
  let authorAccountId: string | undefined;
  if (options.authorId) {
    const id = await communitySearchAuthor(db, school.schoolId, options.authorId);
    if (!id) return { ok: true, value: { items: [], nextCursor: null } };
    authorAccountId = id;
  }

  if (search) {
    const hits = await searchCommunityPosts(db, {
      schoolId: school.schoolId,
      text: search,
      communityId: community.id,
      spaceIds: spaceId ? [spaceId] : undefined,
      authorAccountId,
      sort: options.sort ?? "relevance",
      offset: searchOffset,
      limit: options.limit,
    });
    const pageHits = hits.slice(0, options.limit);
    const rows = pageHits.length
      ? await db
          .select()
          .from(schema.communityPosts)
          .where(
            inArray(
              schema.communityPosts.id,
              pageHits.map((hit) => hit.postId),
            ),
          )
      : [];
    const postById = new Map(rows.map((row) => [row.id, row]));
    const page = pageHits.flatMap((hit) => {
      const row = postById.get(hit.postId);
      return row ? [row] : [];
    });
    const matches = await communitySearchMatches(db, viewer, pageHits, postById, search);
    const items = await communityPostDtos(
      db,
      viewer,
      school.schoolId,
      community,
      page,
      now,
    );
    return {
      ok: true,
      value: {
        items: items.map((item, index) => ({
          ...item,
          match: matches.get(page[index]!.id),
        })),
        nextCursor:
          hits.length > options.limit
            ? encodeSearchCursor(searchOffset + options.limit)
            : null,
      },
    };
  }

  const conditions = [
    eq(schema.communityPosts.schoolId, school.schoolId),
    eq(schema.communityPosts.communityId, community.id),
    isNull(schema.communityPosts.deletedAt),
  ];
  if (spaceId) conditions.push(eq(schema.communityPosts.spaceId, spaceId));
  if (authorAccountId)
    conditions.push(eq(schema.communityPosts.schoolAccountId, authorAccountId));
  if (cursor) {
    const withinDateOrder = or(
      lt(schema.communityPosts.createdAt, cursor.date),
      and(
        eq(schema.communityPosts.createdAt, cursor.date),
        lt(schema.communityPosts.id, cursor.id),
      ),
    )!;
    conditions.push(
      showPinnedFirst
        ? cursor.pinned
          ? or(
              eq(schema.communityPosts.pinned, false),
              and(eq(schema.communityPosts.pinned, true), withinDateOrder),
            )!
          : and(eq(schema.communityPosts.pinned, false), withinDateOrder)!
        : withinDateOrder,
    );
  }
  const orderBy = showPinnedFirst
    ? [
        desc(schema.communityPosts.pinned),
        desc(schema.communityPosts.createdAt),
        desc(schema.communityPosts.id),
      ]
    : [desc(schema.communityPosts.createdAt), desc(schema.communityPosts.id)];
  const rows = await db
    .select()
    .from(schema.communityPosts)
    .where(and(...conditions))
    .orderBy(...orderBy)
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  return {
    ok: true,
    value: {
      items: await communityPostDtos(db, viewer, school.schoolId, community, page, now),
      nextCursor:
        rows.length > options.limit && page.at(-1)
          ? encodeCommunityPostCursor(page.at(-1)!)
          : null,
    },
  };
}

/** Posts of one community as the viewer sees them, in the given order. */
async function communityPostDtos(
  db: AppDb,
  viewer: CommunityViewer,
  schoolId: string,
  community: { id: string; publicId: string },
  page: (typeof schema.communityPosts.$inferSelect)[],
  now: Date = new Date(),
): Promise<CommunityPostDto[]> {
  const ids = await resolveLearnerMapForPosts(db, page);
  const actors = await communityActorMap(
    db,
    page.map((row) => row.schoolAccountId),
    { includeEmail: communityActorEmailVisible(viewer) },
  );
  const media = await communityMediaMap(
    db,
    schoolId,
    page.map((row) => row.id),
  );
  const reactions = await communityReactionMap(
    db,
    schoolId,
    community.id,
    "post",
    page.map((row) => row.id),
    viewer,
  );
  const commentsCount = await communityCommentCountMap(
    db,
    schoolId,
    page.map((row) => row.id),
  );
  const subscriptions = await communityPostSubscriptionSet(
    db,
    schoolId,
    page.map((row) => row.id),
    viewer,
  );
  const spaceIds = await spacePublicIdMap(db, page);
  const items = await attachMentions(
    db,
    schoolId,
    viewer,
    page.map((row) =>
      postToDto(
        row,
        row.schoolAccountId ? ids.get(row.schoolAccountId) : null,
        community.publicId,
        media.get(row.id) ?? [],
        reactions.get(row.id) ?? [],
        commentsCount.get(row.id) ?? 0,
        subscriptions.has(row.id),
        row.schoolAccountId ? (actors.get(row.schoolAccountId) ?? null) : null,
        spaceIds,
      ),
    ),
  );
  return attachPolls(db, schoolId, viewer, items, page, now);
}

export async function getPost(
  db: AppDb,
  viewer: CommunityViewer,
  school: { schoolId: string; publicId: string },
  postPublicId: string,
  now: Date = new Date(),
): Promise<Result<CommunityPostDto>> {
  const row = await loadPost(db, school.schoolId, postPublicId);
  if (!row || row.deletedAt) return notFound();
  if (
    !(await canReadCommunity(db, school.schoolId, row.communityId, viewer, row.spaceId))
  ) {
    return forbidden();
  }
  return { ok: true, value: await postDto(db, viewer, school, row, now) };
}

/**
 * The post a caller has just written, without checking that they may read
 * the community: a course manager posts in the course's discussion space
 * without `communities:read`.
 */
export async function getWrittenPost(
  db: AppDb,
  viewer: CommunityViewer,
  school: { schoolId: string; publicId: string },
  postPublicId: string,
  now: Date = new Date(),
): Promise<Result<CommunityPostDto>> {
  const row = await loadPost(db, school.schoolId, postPublicId);
  if (!row || row.deletedAt) return notFound();
  return { ok: true, value: await postDto(db, viewer, school, row, now) };
}

async function postDto(
  db: AppDb,
  viewer: CommunityViewer,
  school: { schoolId: string; publicId: string },
  row: typeof schema.communityPosts.$inferSelect,
  now: Date,
): Promise<CommunityPostDto> {
  const [learnerIds, media, reactions, commentsCount, subscriptions, actors] =
    await Promise.all([
      learnerPublicIds(db, row.schoolAccountId ? [row.schoolAccountId] : []),
      communityMediaMap(db, school.schoolId, [row.id]),
      communityReactionMap(
        db,
        school.schoolId,
        row.communityId,
        "post",
        [row.id],
        viewer,
      ),
      communityCommentCountMap(db, school.schoolId, [row.id]),
      communityPostSubscriptionSet(db, school.schoolId, [row.id], viewer),
      communityActorMap(db, [row.schoolAccountId], {
        includeEmail: communityActorEmailVisible(viewer),
      }),
    ]);

  const [post] = await attachMentions(db, school.schoolId, viewer, [
    postToDto(
      row,
      row.schoolAccountId ? (learnerIds.get(row.schoolAccountId) ?? null) : null,
      (await publicCommunityId(db, row.communityId)) ?? undefined,
      media.get(row.id) ?? [],
      reactions.get(row.id) ?? [],
      commentsCount.get(row.id) ?? 0,
      subscriptions.has(row.id),
      row.schoolAccountId ? (actors.get(row.schoolAccountId) ?? null) : null,
      await spacePublicIdMap(db, [row]),
    ),
  ]);
  await attachPolls(db, school.schoolId, viewer, [post!], [row], now);
  return post!;
}

async function authorCanChange(
  viewer: CommunityViewer,
  schoolAccountId: string | null,
  _unusedAdminUserId?: string | null,
) {
  if (viewer.kind === "admin") return adminCan(viewer.context, "communities:write");
  return Boolean(schoolAccountId && viewer.learnerId === schoolAccountId);
}

export async function updatePost(
  db: AppDb,
  viewer: CommunityViewer,
  school: { schoolId: string; publicId: string },
  publicId: string,
  input: {
    title?: string;
    content?: string;
    pinned?: boolean;
    commentsLocked?: boolean;
    mediaIds?: readonly string[];
    gifUrls?: readonly string[];
    videoUrls?: readonly string[];
    /** Replaces the poll; null removes it (see `editedCommunityPoll`). */
    poll?: CommunityPollInput | null;
    /** Ends the poll's voting now; the author or a moderator. */
    closePoll?: boolean;
    /** A space's public id: a learner moving their own post there. */
    spaceId?: string;
  },
  clock: Clock,
): Promise<Result<CommunityPostDto>> {
  const existing = await loadPost(db, school.schoolId, publicId);
  if (!existing || existing.deletedAt) return notFound();
  if (
    !(await canWriteCommunity(
      db,
      school.schoolId,
      existing.communityId,
      viewer,
      existing.spaceId,
    ))
  )
    return forbidden();
  if (await mutedIn(db, school.schoolId, viewer, existing.spaceId, clock.now()))
    return muted();
  // Only the author edits a post; only moderators pin it (as on main) or turn
  // its comments off.
  const changesContent =
    input.title !== undefined ||
    input.content !== undefined ||
    input.mediaIds !== undefined ||
    input.gifUrls !== undefined ||
    input.videoUrls !== undefined ||
    input.poll !== undefined;
  const changesPin = input.pinned !== undefined && input.pinned !== existing.pinned;
  const changesLock =
    input.commentsLocked !== undefined &&
    input.commentsLocked !== existing.commentsLocked;
  const moderates = changesPin || changesLock;
  // The author or a moderator may end a poll early.
  const closesPoll = input.closePoll === true;
  const move =
    input.spaceId === undefined
      ? null
      : await postMoveTarget(db, school.schoolId, viewer, input.spaceId);
  if (move && !move.ok) return move;
  const targetSpaceId = move?.ok ? move.value : existing.spaceId;
  const changesSpace = targetSpaceId !== existing.spaceId;
  const isAuthor = await authorCanChange(viewer, existing.schoolAccountId);
  if ((changesContent || changesSpace || (!moderates && !closesPoll)) && !isAuthor)
    return forbidden();
  if (
    (moderates || (closesPoll && !isAuthor)) &&
    !(await canModerateCommunity(
      db,
      school.schoolId,
      existing.communityId,
      viewer,
      existing.spaceId,
    ))
  )
    return forbidden();
  const pollEdit =
    input.poll !== undefined || closesPoll
      ? editedCommunityPoll(
          existing.poll,
          { input: input.poll, close: closesPoll },
          input.poll !== undefined && existing.poll
            ? await communityPollHasVotes(db, existing.id)
            : false,
          clock,
        )
      : null;
  if (pollEdit && !pollEdit.ok) return pollEdit;
  const pollChanged = input.poll !== undefined && pollEdit?.ok === true && pollEdit.value.changed;
  const now = clock.now();
  if (input.content !== undefined) {
    const content = await withStoredMediaLinks(
      db,
      {
        schoolId: school.schoolId,
        learnerAccountId: viewer.kind === "learner" ? viewer.learnerId : null,
        resourceInternalId: existing.id,
      },
      input.content,
    );
    input = { ...input, content };
  }
  const next = {
    title: input.title?.trim() ?? existing.title,
    content: input.content ?? existing.content,
    pinned: input.pinned ?? existing.pinned,
    commentsLocked: input.commentsLocked ?? existing.commentsLocked,
    gifUrls:
      input.gifUrls === undefined
        ? communityGifUrls(existing.gifUrls)
        : communityGifUrls(input.gifUrls),
    videoUrls:
      input.videoUrls === undefined
        ? communityVideoUrls(existing.videoUrls)
        : communityVideoUrls(input.videoUrls),
    poll: pollEdit?.ok ? pollEdit.value.poll : existing.poll,
    spaceId: targetSpaceId,
    // Pinning or turning comments off isn't an edit, so the post keeps its date. Moving it isn't an
    // edit of what it says either, so it gets no "Edited" note for that alone.
    updatedAt: changesContent || changesSpace ? now : existing.updatedAt,
  };
  const community = await db
    .select()
    .from(schema.communities)
    .where(
      and(
        eq(schema.communities.id, existing.communityId),
        eq(schema.communities.schoolId, school.schoolId),
        isNull(schema.communities.deletedAt),
      ),
    )
    .limit(1);
  if (!community[0]) return notFound();
  if (!next.title || !communityContentHasText(next.content))
    return { ok: false, error: createPlatformError("validation_failed") };
  if (
    input.content !== undefined &&
    !(await communityContentAccepted(
      db,
      school.schoolId,
      input.content,
      existing.content,
    ))
  )
    return invalidContent();
  const mediaBefore =
    input.mediaIds === undefined
      ? []
      : (
          (await communityMediaMap(db, school.schoolId, [existing.id])).get(existing.id) ??
          []
        ).map((media) => media.id);
  const edited = postWasEdited(
    {
      title: existing.title,
      content: existing.content,
      gifUrls: communityGifUrls(existing.gifUrls),
      videoUrls: communityVideoUrls(existing.videoUrls),
    },
    next,
    { before: mediaBefore, after: input.mediaIds },
  );
  const saved = { ...next, editedAt: edited || pollChanged ? now : existing.editedAt };
  const richTextMediaIds =
    input.content !== undefined
      ? await mediaIdsForRichTextContent(db, school.schoolId, input.content)
      : [];
  if (input.mediaIds !== undefined || richTextMediaIds.length > 0) {
    const currentMediaIds =
      input.mediaIds === undefined
        ? (
            (await communityMediaMap(db, school.schoolId, [existing.id])).get(
              existing.id,
            ) ?? []
          ).map((media) => media.id)
        : input.mediaIds;
    const attach = await communityMediaToAttach(db, {
      schoolId: school.schoolId,
      learnerAccountId: viewer.kind === "learner" ? viewer.learnerId : null,
      resourceInternalId: existing.id,
      chosen: currentMediaIds,
      inText: richTextMediaIds,
    });
    if (!attach.ok) return attach;
    const references = await reconcileCommunityMedia(
      db,
      school.schoolId,
      attach.value,
      existing.id,
      existing.publicId,
      clock,
    );
    if (!references.ok) return references;
  }
  await db
    .update(schema.communityPosts)
    .set(saved)
    .where(eq(schema.communityPosts.id, existing.id));
  if (input.content !== undefined) {
    // Only people newly mentioned by the edit are told.
    await notifyCommunityMentions(
      db,
      {
        schoolId: school.schoolId,
        authorAccountId: existing.schoolAccountId,
        post: {
          id: existing.id,
          publicId: existing.publicId,
          title: saved.title,
          spaceId: existing.spaceId,
        },
        content: saved.content,
      },
      clock,
    );
  }
  const reactions = await communityReactionMap(
    db,
    school.schoolId,
    existing.communityId,
    "post",
    [existing.id],
    viewer,
  );
  const commentsCount = await communityCommentCountMap(db, school.schoolId, [
    existing.id,
  ]);
  const subscriptions = await communityPostSubscriptionSet(
    db,
    school.schoolId,
    [existing.id],
    viewer,
  );
  const actors = await communityActorMap(db, [existing.schoolAccountId], {
    includeEmail: communityActorEmailVisible(viewer),
  });
  const [post] = await attachMentions(db, school.schoolId, viewer, [
    postToDto(
      { ...existing, ...saved },
      existing.schoolAccountId
        ? (await learnerPublicIds(db, [existing.schoolAccountId])).get(
            existing.schoolAccountId,
          )
        : null,
      (await publicCommunityId(db, existing.communityId)) ?? undefined,
      (await communityMediaMap(db, school.schoolId, [existing.id])).get(existing.id) ??
        [],
      reactions.get(existing.id) ?? [],
      commentsCount.get(existing.id) ?? 0,
      subscriptions.has(existing.id),
      existing.schoolAccountId ? (actors.get(existing.schoolAccountId) ?? null) : null,
      await spacePublicIdMap(db, [{ spaceId: saved.spaceId }]),
    ),
  ]);
  await attachPolls(db, school.schoolId, viewer, [post!], [{ ...existing, ...saved }], now);
  return { ok: true, value: post! };
}

/**
 * A member votes in a post's poll, changes their vote, or takes it back (no
 * options), while the poll is open. Anyone who may react to the post may vote.
 */
export async function voteInCommunityPoll(
  db: AppDb,
  viewer: CommunityViewer,
  school: { schoolId: string; publicId: string },
  postPublicId: string,
  optionIds: readonly string[],
  clock: Clock,
): Promise<Result<{ poll: CommunityPollDto }>> {
  if (viewer.kind === "admin") return forbidden();
  const post = await loadPost(db, school.schoolId, postPublicId);
  if (!post || post.deletedAt || !post.poll) return notFound();
  if (
    !(await canReadCommunity(db, school.schoolId, post.communityId, viewer, post.spaceId))
  )
    return notFound();
  if (
    !(await canWriteCommunity(db, school.schoolId, post.communityId, viewer, post.spaceId))
  )
    return forbidden();
  if (await mutedIn(db, school.schoolId, viewer, post.spaceId, clock.now())) return muted();
  const problem = communityPollVoteProblem(post.poll, optionIds, clock.now());
  if (problem === "poll_closed")
    return {
      ok: false,
      error: createPlatformError("conflict", { safeDetails: { reason: problem } }),
    };
  if (problem)
    return {
      ok: false,
      error: createPlatformError("validation_failed", { safeDetails: { reason: problem } }),
    };
  await saveCommunityPollVote(
    db,
    {
      schoolId: school.schoolId,
      postId: post.id,
      schoolAccountId: viewer.learnerId,
      optionIds,
    },
    clock,
  );
  await pointsForPollVote(
    db,
    {
      schoolId: school.schoolId,
      postId: post.id,
      voterId: viewer.learnerId,
      authorId: post.schoolAccountId,
      voted: optionIds.length > 0,
    },
    clock,
  );
  const [item] = await attachPolls(
    db,
    school.schoolId,
    viewer,
    [{ id: post.publicId, poll: null as CommunityPollDto | null }],
    [post],
    clock.now(),
  );
  return { ok: true, value: { poll: item!.poll! } };
}

/**
 * The space a learner may move their own post to: one they can open (404
 * otherwise, as when posting) and may start a post in, so an admin-only space
 * stays closed to members (403).
 */
async function postMoveTarget(
  db: AppDb,
  schoolId: string,
  viewer: CommunityViewer,
  spacePublicId: string,
): Promise<Result<string>> {
  // The team moves posts from the admin app's moderation tools, not this way.
  if (viewer.kind !== "learner") return forbidden();
  const [space] = await db
    .select({ id: schema.spaces.id })
    .from(schema.spaces)
    .where(
      and(eq(schema.spaces.schoolId, schoolId), eq(schema.spaces.publicId, spacePublicId)),
    )
    .limit(1);
  if (!space) return notFound();
  const accessible = await accessibleSpaceIds(
    db,
    schoolId,
    viewer.learnerId,
    viewer.authenticationMethod,
  );
  if (!accessible.has(space.id)) return notFound();
  const postable = await postableSpaceIds(
    db,
    schoolId,
    viewer.learnerId,
    viewer.authenticationMethod,
  );
  if (!postable.has(space.id)) return forbidden();
  return { ok: true, value: space.id };
}

export async function deletePost(
  db: AppDb,
  viewer: CommunityViewer,
  schoolId: string,
  publicId: string,
  clock: Clock,
): Promise<Result<{ id: string }>> {
  const existing = await loadPost(db, schoolId, publicId);
  if (!existing || existing.deletedAt) return notFound();
  if (!(await canWriteCommunity(db, schoolId, existing.communityId, viewer)))
    return forbidden();
  const canDelete =
    (await authorCanChange(viewer, existing.schoolAccountId)) ||
    (await canModerateCommunity(
      db,
      schoolId,
      existing.communityId,
      viewer,
      existing.spaceId,
    ));
  if (!canDelete) return forbidden();
  await removeCommunityContent(db, schoolId, { postIds: [existing.id] }, clock.now());
  return { ok: true, value: { id: publicId } };
}

/**
 * A deleted comment stays visible, as a "Deleted" placeholder, only while a live reply
 * sits somewhere beneath it; with none left it disappears from the thread.
 */
/**
 * The post's comments that show: live ones, and deleted ones that still have
 * a live reply under them (shown as "deleted" so the thread reads right).
 */
async function visibleCommentRows(db: AppDb, schoolId: string, postId: string) {
  const rows = await db
    .select({
      id: schema.communityComments.id,
      parentCommentId: schema.communityComments.parentCommentId,
      deletedAt: schema.communityComments.deletedAt,
      createdAt: schema.communityComments.createdAt,
    })
    .from(schema.communityComments)
    .where(
      and(
        eq(schema.communityComments.schoolId, schoolId),
        eq(schema.communityComments.postId, postId),
      ),
    );
  const parentOf = new Map(rows.map((row) => [row.id, row.parentCommentId]));
  const visible = new Set<string>();
  for (const row of rows) {
    if (row.deletedAt) continue;
    let id: string | null | undefined = row.id;
    while (id && !visible.has(id)) {
      visible.add(id);
      id = parentOf.get(id);
    }
  }
  return rows.filter((row) => visible.has(row.id));
}

/**
 * A page of a post's comments in thread order: `limit` top-level comments,
 * each followed by all of its replies, so replies stay with their comment.
 * `commentId` gives the page starting at that comment's thread.
 */
export async function listComments(
  db: AppDb,
  viewer: CommunityViewer,
  school: { schoolId: string; publicId: string },
  postPublicId: string,
  options: { cursor?: string; before?: string; commentId?: string; limit: number },
): Promise<
  Result<{
    items: CommunityCommentDto[];
    nextCursor: string | null;
    previousCursor: string | null;
  }>
> {
  const post = await loadPost(db, school.schoolId, postPublicId);
  if (!post || post.deletedAt) return notFound();
  if (
    !(await canReadCommunity(
      db,
      school.schoolId,
      post.communityId,
      viewer,
      post.spaceId,
    ))
  )
    return forbidden();
  const cursor = decodeCursor(options.cursor);
  const before = decodeCursor(options.before);
  if ((options.cursor && !cursor) || (options.before && !before))
    return { ok: false, error: createPlatformError("validation_failed") };
  const visibleRows = await visibleCommentRows(db, school.schoolId, post.id);
  let anchorId: string | null = null;
  if (options.commentId) {
    const [anchor] = await db
      .select({ id: schema.communityComments.id })
      .from(schema.communityComments)
      .where(
        and(
          eq(schema.communityComments.schoolId, school.schoolId),
          eq(schema.communityComments.postId, post.id),
          eq(schema.communityComments.publicId, options.commentId),
        ),
      )
      .limit(1);
    anchorId = anchor?.id ?? null;
  }
  const threadPage = commentThreadPage(visibleRows, {
    limit: options.limit,
    after: cursor,
    before,
    anchorId,
  });
  const fullRows =
    threadPage.ids.length > 0
      ? await db
          .select()
          .from(schema.communityComments)
          .where(
            and(
              eq(schema.communityComments.schoolId, school.schoolId),
              inArray(schema.communityComments.id, threadPage.ids),
            ),
          )
      : [];
  const byId = new Map(fullRows.map((row) => [row.id, row]));
  const page = threadPage.ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
  const ids = await resolveLearnerMapForComments(db, page);
  const actors = await communityActorMap(
    db,
    page.map((row) => row.schoolAccountId),
    { includeEmail: communityActorEmailVisible(viewer) },
  );
  const media = await communityMediaMap(
    db,
    school.schoolId,
    page.map((row) => row.id),
  );
  const commentReactions = await communityReactionMap(
    db,
    school.schoolId,
    post.communityId,
    "comment",
    page.filter((row) => !row.parentCommentId).map((row) => row.id),
    viewer,
  );
  const replyReactions = await communityReactionMap(
    db,
    school.schoolId,
    post.communityId,
    "reply",
    page.filter((row) => Boolean(row.parentCommentId)).map((row) => row.id),
    viewer,
  );
  const communityPublicId = await publicCommunityId(db, post.communityId);
  const parentIds = [
    ...new Set(page.flatMap((row) => (row.parentCommentId ? [row.parentCommentId] : []))),
  ];
  const parentPublicIdMap = new Map(
    parentIds.length > 0
      ? (
          await db
            .select({
              id: schema.communityComments.id,
              publicId: schema.communityComments.publicId,
            })
            .from(schema.communityComments)
            .where(inArray(schema.communityComments.id, parentIds))
        ).map((row) => [row.id, row.publicId])
      : [],
  );
  const parentPublicIds = page.map((row) =>
    row.parentCommentId ? (parentPublicIdMap.get(row.parentCommentId) ?? null) : null,
  );
  return {
    ok: true,
    value: {
      items: await attachMentions(
        db,
        school.schoolId,
        viewer,
        page.map((row, index) =>
          commentToDto(
            row,
            row.schoolAccountId ? ids.get(row.schoolAccountId) : null,
            communityPublicId ?? undefined,
            postPublicId,
            parentPublicIds[index],
            media.get(row.id) ?? [],
            (row.parentCommentId ? replyReactions : commentReactions).get(row.id) ?? [],
            row.schoolAccountId ? (actors.get(row.schoolAccountId) ?? null) : null,
          ),
        ),
      ),
      nextCursor: threadPage.next
        ? encodeCursor(threadPage.next.date, threadPage.next.id)
        : null,
      previousCursor: threadPage.previous
        ? encodeCursor(threadPage.previous.date, threadPage.previous.id)
        : null,
    },
  };
}

export async function createComment(
  db: AppDb,
  viewer: CommunityViewer,
  school: { schoolId: string; publicId: string },
  postPublicId: string,
  input: {
    content: string;
    parentCommentId?: string | null;
    mediaIds?: readonly string[];
  },
  clock: Clock,
): Promise<Result<CommunityCommentDto>> {
  if (viewer.kind === "admin") return forbidden();
  const post = await loadPost(db, school.schoolId, postPublicId);
  if (!post || post.deletedAt) return notFound();
  if (
    !(await canWriteCommunity(
      db,
      school.schoolId,
      post.communityId,
      viewer,
      post.spaceId,
    ))
  )
    return forbidden();
  if (await mutedIn(db, school.schoolId, viewer, post.spaceId, clock.now())) return muted();
  // Whoever may turn a post's comments off may still comment on it, e.g. to
  // leave a closing note; everyone else is turned away.
  if (
    post.commentsLocked &&
    !(await canModerateCommunity(
      db,
      school.schoolId,
      post.communityId,
      viewer,
      post.spaceId,
    ))
  )
    return commentsLocked();
  if (input.content.length > 20_000 || !communityContentHasText(input.content))
    return { ok: false, error: createPlatformError("validation_failed") };
  const content = await withStoredMediaLinks(
    db,
    {
      schoolId: school.schoolId,
      learnerAccountId: viewer.learnerId,
      resourceInternalId: null,
    },
    input.content,
  );
  input = { ...input, content };
  if (!(await communityContentAccepted(db, school.schoolId, input.content)))
    return invalidContent();
  let parentCommentId: string | null = null;
  let parentLearnerId: string | null = null;
  if (input.parentCommentId) {
    const parent = await loadComment(db, school.schoolId, input.parentCommentId);
    if (!parent || parent.postId !== post.id || parent.deletedAt) return notFound();
    parentCommentId = parent.id;
    parentLearnerId = parent.schoolAccountId;
  }
  const identity: Identity = {
    kind: "learner",
    id: viewer.learnerId,
    publicId: viewer.learnerPublicId,
  };
  const now = clock.now();
  const row = {
    id: uuidv7(clock),
    publicId: createPublicId("cmt", clock),
    schoolId: school.schoolId,
    communityId: post.communityId,
    postId: post.id,
    parentCommentId,
    ...identityColumns(identity),
    content: input.content,
    editedAt: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  const attach = await communityMediaToAttach(db, {
    schoolId: school.schoolId,
    learnerAccountId: viewer.learnerId,
    resourceInternalId: row.id,
    chosen: input.mediaIds ?? [],
    inText: await mediaIdsForRichTextContent(db, school.schoolId, input.content),
  });
  if (!attach.ok) return attach;
  const mediaIds = attach.value;
  await db.insert(schema.communityComments).values(row);
  if (mediaIds.length > 0) {
    const references = await reconcileCommunityMedia(
      db,
      school.schoolId,
      mediaIds,
      row.id,
      row.publicId,
      clock,
      parentCommentId,
      input.parentCommentId ?? null,
    );
    if (!references.ok) {
      await db
        .delete(schema.communityComments)
        .where(eq(schema.communityComments.id, row.id));
      return references;
    }
  }
  await bumpPostActivity(db, post.id, now);
  await pointsForNewComment(
    db,
    { schoolId: school.schoolId, schoolAccountId: viewer.learnerId, commentId: row.id },
    clock,
  );
  const communityPublicId = (await publicCommunityId(db, post.communityId)) ?? "";
  await recordActivity(
    db,
    {
      schoolId: school.schoolId,
      actorId: viewer.learnerId,
      type: parentCommentId
        ? ActivityType.COMMUNITY_REPLY_CREATED
        : ActivityType.COMMUNITY_COMMENT_CREATED,
      entityId: row.publicId,
      metadata: {
        communityId: communityPublicId,
        postId: post.publicId,
        ...(parentCommentId ? { commentId: input.parentCommentId } : {}),
      },
    },
    clock,
  );
  await db
    .insert(schema.communityPostSubscribers)
    .values({
      id: uuidv7(clock),
      schoolId: school.schoolId,
      communityId: post.communityId,
      postId: post.id,
      schoolAccountId: viewer.learnerId,
    })
    .onConflictDoNothing();
  // Staff, the post's subscribers and anyone @mentioned hear about it from
  // the worker (`fanOutCommentNotifications`), so a busy thread never holds
  // up the comment.
  await queueNotificationFanout(
    db,
    school.schoolId,
    { kind: "post_comment", commentId: row.id },
    clock,
  );
  const reactions = await communityReactionMap(
    db,
    school.schoolId,
    row.communityId,
    parentCommentId ? "reply" : "comment",
    [row.id],
    viewer,
  );
  const actors = await communityActorMap(db, [row.schoolAccountId], {
    includeEmail: communityActorEmailVisible(viewer),
  });
  const [comment] = await attachMentions(db, school.schoolId, viewer, [
    commentToDto(
      row,
      identity.publicId ?? null,
      (await publicCommunityId(db, row.communityId)) ?? undefined,
      postPublicId,
      parentCommentId ? input.parentCommentId : null,
      (await communityMediaMap(db, school.schoolId, [row.id])).get(row.id) ?? [],
      reactions.get(row.id) ?? [],
      actors.get(row.schoolAccountId) ?? null,
    ),
  ]);
  return { ok: true, value: comment! };
}

export async function updateComment(
  db: AppDb,
  viewer: CommunityViewer,
  schoolId: string,
  publicId: string,
  input: { content: string; mediaIds?: readonly string[] },
  clock: Clock,
): Promise<Result<CommunityCommentDto>> {
  const existing = await loadComment(db, schoolId, publicId);
  if (!existing || existing.deletedAt) return notFound();
  const spaceId = await postSpaceId(db, existing.postId);
  if (!(await canWriteCommunity(db, schoolId, existing.communityId, viewer, spaceId)))
    return forbidden();
  if (!(await authorCanChange(viewer, existing.schoolAccountId))) return forbidden();
  if (await mutedIn(db, schoolId, viewer, spaceId, clock.now())) return muted();
  if (input.content.length > 20_000 || !communityContentHasText(input.content))
    return { ok: false, error: createPlatformError("validation_failed") };
  const content = await withStoredMediaLinks(
    db,
    {
      schoolId,
      learnerAccountId: viewer.kind === "learner" ? viewer.learnerId : null,
      resourceInternalId: existing.id,
    },
    input.content,
  );
  input = { ...input, content };
  if (!(await communityContentAccepted(db, schoolId, input.content, existing.content)))
    return invalidContent();
  const mediaBefore =
    input.mediaIds === undefined
      ? []
      : ((await communityMediaMap(db, schoolId, [existing.id])).get(existing.id) ?? []).map(
          (media) => media.id,
        );
  const edited = commentWasEdited(existing, input, {
    before: mediaBefore,
    after: input.mediaIds,
  });
  const richTextMediaIds = await mediaIdsForRichTextContent(
    db,
    schoolId,
    input.content,
  );
  if (input.mediaIds !== undefined || richTextMediaIds.length > 0) {
    const parentPublicId = existing.parentCommentId
      ? await publicContentId(db, "comment", existing.parentCommentId)
      : null;
    const currentMediaIds =
      input.mediaIds === undefined
        ? (
            (await communityMediaMap(db, schoolId, [existing.id])).get(existing.id) ??
            []
          ).map((media) => media.id)
        : input.mediaIds;
    const attach = await communityMediaToAttach(db, {
      schoolId,
      learnerAccountId: viewer.kind === "learner" ? viewer.learnerId : null,
      resourceInternalId: existing.id,
      chosen: currentMediaIds,
      inText: richTextMediaIds,
    });
    if (!attach.ok) return attach;
    const references = await reconcileCommunityMedia(
      db,
      schoolId,
      attach.value,
      existing.id,
      existing.publicId,
      clock,
      existing.parentCommentId,
      parentPublicId,
    );
    if (!references.ok) return references;
  }
  const now = clock.now();
  const next = {
    content: input.content,
    updatedAt: now,
    editedAt: edited ? now : existing.editedAt,
  };
  await db
    .update(schema.communityComments)
    .set(next)
    .where(eq(schema.communityComments.id, existing.id));
  const ids = await learnerPublicIds(
    db,
    existing.schoolAccountId ? [existing.schoolAccountId] : [],
  );
  const actors = await communityActorMap(db, [existing.schoolAccountId], {
    includeEmail: communityActorEmailVisible(viewer),
  });
  const reactions = await communityReactionMap(
    db,
    schoolId,
    existing.communityId,
    existing.parentCommentId ? "reply" : "comment",
    [existing.id],
    viewer,
  );
  const post = await db
    .select()
    .from(schema.communityPosts)
    .where(eq(schema.communityPosts.id, existing.postId))
    .limit(1);
  if (post[0] && !post[0].deletedAt) {
    // Only people newly mentioned by the edit are told.
    await notifyCommunityMentions(
      db,
      {
        schoolId,
        authorAccountId: existing.schoolAccountId,
        post: {
          id: post[0].id,
          publicId: post[0].publicId,
          title: post[0].title,
          spaceId: post[0].spaceId,
        },
        comment: { id: existing.id, publicId: existing.publicId },
        content: next.content,
      },
      clock,
    );
  }
  const [comment] = await attachMentions(db, schoolId, viewer, [
    commentToDto(
      { ...existing, ...next },
      existing.schoolAccountId ? ids.get(existing.schoolAccountId) : null,
      (await publicCommunityId(db, existing.communityId)) ?? undefined,
      post[0]?.publicId ?? undefined,
      existing.parentCommentId
        ? await publicContentId(db, "comment", existing.parentCommentId)
        : null,
      (await communityMediaMap(db, schoolId, [existing.id])).get(existing.id) ?? [],
      reactions.get(existing.id) ?? [],
      existing.schoolAccountId ? (actors.get(existing.schoolAccountId) ?? null) : null,
    ),
  ]);
  return { ok: true, value: comment! };
}

export async function deleteComment(
  db: AppDb,
  viewer: CommunityViewer,
  schoolId: string,
  publicId: string,
  clock: Clock,
): Promise<Result<{ id: string }>> {
  const existing = await loadComment(db, schoolId, publicId);
  if (!existing || existing.deletedAt) return notFound();
  if (!(await canWriteCommunity(db, schoolId, existing.communityId, viewer)))
    return forbidden();
  const canDelete =
    (await authorCanChange(viewer, existing.schoolAccountId)) ||
    (await canModerateCommunity(
      db,
      schoolId,
      existing.communityId,
      viewer,
      await postSpaceId(db, existing.postId),
    ));
  if (!canDelete) return forbidden();
  await removeCommunityContent(db, schoolId, { commentIds: [existing.id] }, clock.now());
  return { ok: true, value: { id: publicId } };
}

async function entityForCommunity(
  db: AppDb,
  schoolId: string,
  communityId: string,
  entityType: "post" | "comment" | "reply",
  entityPublicId: string,
) {
  if (entityType === "post") {
    const row = await loadPost(db, schoolId, entityPublicId);
    return row && row.communityId === communityId
      ? {
          id: row.id,
          parentId: null,
          deletedAt: row.deletedAt,
          authorId: row.schoolAccountId,
          postId: row.id,
          postPublicId: row.publicId,
        }
      : null;
  }
  const row = await loadComment(db, schoolId, entityPublicId);
  const posts = row
    ? await db
        .select({ deletedAt: schema.communityPosts.deletedAt })
        .from(schema.communityPosts)
        .where(
          and(
            eq(schema.communityPosts.id, row.postId),
            eq(schema.communityPosts.schoolId, schoolId),
          ),
        )
        .limit(1)
    : [];
  if (
    !row ||
    !posts[0] ||
    posts[0].deletedAt ||
    row.communityId !== communityId ||
    (entityType === "reply" ? !row.parentCommentId : row.parentCommentId)
  )
    return null;
  return {
    id: row.id,
    parentId: row.parentCommentId,
    deletedAt: row.deletedAt,
    authorId: row.schoolAccountId,
    postId: row.postId,
    postPublicId: await publicContentId(db, "post", row.postId),
  };
}

export async function toggleReaction(
  db: AppDb,
  viewer: CommunityViewer,
  school: { schoolId: string; publicId: string },
  communityPublicId: string,
  input: { entityType: "post" | "comment" | "reply"; entityId: string; emoji: string },
  clock: Clock,
): Promise<Result<{ active: boolean; emoji: CommunityEmoji; entityId: string }>> {
  if (viewer.kind === "admin") return forbidden();
  if (!(EMOJIS as readonly string[]).includes(input.emoji))
    return { ok: false, error: createPlatformError("validation_failed") };
  const community = await loadCommunity(db, school.schoolId, communityPublicId);
  if (!community) return notFound();
  const entity = await entityForCommunity(
    db,
    school.schoolId,
    community.id,
    input.entityType,
    input.entityId,
  );
  if (!entity || entity.deletedAt) return notFound();
  const post = entity.postPublicId
    ? await loadPost(db, school.schoolId, entity.postPublicId)
    : null;
  if (
    !post ||
    !(await canWriteCommunity(db, school.schoolId, community.id, viewer, post.spaceId))
  )
    return forbidden();
  if (await mutedIn(db, school.schoolId, viewer, post.spaceId, clock.now())) return muted();
  const identity: Identity = {
    kind: "learner",
    id: viewer.learnerId,
    publicId: viewer.learnerPublicId,
  };
  const columns = identityColumns(identity);
  const existing = await db
    .select()
    .from(schema.communityReactions)
    .where(
      and(
        eq(schema.communityReactions.communityId, community.id),
        eq(schema.communityReactions.entityType, input.entityType),
        eq(schema.communityReactions.entityId, entity.id),
        eq(schema.communityReactions.emoji, input.emoji),
        eq(schema.communityReactions.schoolAccountId, identity.id),
      ),
    )
    .limit(1);
  if (existing[0]) {
    await db
      .delete(schema.communityReactions)
      .where(eq(schema.communityReactions.id, existing[0].id));
    await pointsForReaction(
      db,
      {
        schoolId: school.schoolId,
        reactionId: existing[0].id,
        reactorId: viewer.learnerId,
        authorId: entity.authorId,
        active: false,
      },
      clock,
    );
    return {
      ok: true,
      value: {
        active: false,
        emoji: input.emoji as CommunityEmoji,
        entityId: input.entityId,
      },
    };
  }
  const reactionId = uuidv7(clock);
  await db.insert(schema.communityReactions).values({
    id: reactionId,
    publicId: createPublicId("rct", clock),
    schoolId: school.schoolId,
    communityId: community.id,
    entityType: input.entityType,
    entityId: entity.id,
    emoji: input.emoji,
    ...columns,
    createdAt: clock.now(),
  });
  await pointsForReaction(
    db,
    {
      schoolId: school.schoolId,
      reactionId,
      reactorId: viewer.learnerId,
      authorId: entity.authorId,
      active: true,
    },
    clock,
  );
  await recordActivity(
    db,
    {
      schoolId: school.schoolId,
      actorId: viewer.learnerId,
      type:
        input.entityType === "post"
          ? ActivityType.COMMUNITY_POST_LIKED
          : input.entityType === "reply"
            ? ActivityType.COMMUNITY_REPLY_LIKED
            : ActivityType.COMMUNITY_COMMENT_LIKED,
      entityId: input.entityId,
      metadata: { communityId: community.publicId, emoji: input.emoji },
    },
    clock,
  );
  if (entity.authorId && entity.authorId !== viewer.learnerId) {
    const notificationType =
      input.entityType === "post"
        ? "community_post_liked"
        : input.entityType === "reply"
          ? "community_reply_liked"
          : "community_comment_liked";
    const { t } = await schoolLearnerTranslator(db, school.schoolId);
    const learnerPostUrl = entity.postPublicId
      ? await learnerPostHref(
          db,
          school.schoolId,
          entity.postPublicId,
          input.entityType === "post"
            ? undefined
            : `#${encodeURIComponent(input.entityId)}`,
        )
      : "/dashboard";
    await createLearnerNotification(
      db,
      { schoolId: school.schoolId, schoolAccountId: entity.authorId },
      {
        type: notificationType,
        title: t("emails.learnerNotifications.newReactionTitle"),
        body: t("emails.learnerNotifications.newReactionBody", { kind: input.entityType }),
        href: learnerPostUrl,
      },
      clock,
    );
  }
  return {
    ok: true,
    value: {
      active: true,
      emoji: input.emoji as CommunityEmoji,
      entityId: input.entityId,
    },
  };
}

export async function togglePostSubscription(
  db: AppDb,
  viewer: CommunityViewer,
  school: { schoolId: string; publicId: string },
  postPublicId: string,
  subscribed: boolean,
  clock: Clock,
): Promise<Result<{ subscribed: boolean }>> {
  if (viewer.kind === "admin") return forbidden();
  const post = await loadPost(db, school.schoolId, postPublicId);
  if (!post || post.deletedAt) return notFound();
  // Anyone may stop following; following needs access to the post's space.
  if (
    subscribed &&
    !(await canReadCommunity(db, school.schoolId, post.communityId, viewer, post.spaceId))
  )
    return forbidden();
  const identity: Identity = {
    kind: "learner",
    id: viewer.learnerId,
    publicId: viewer.learnerPublicId,
  };
  const columns = identityColumns(identity);
  const existing = await db
    .select()
    .from(schema.communityPostSubscribers)
    .where(
      and(
        eq(schema.communityPostSubscribers.postId, post.id),
        eq(schema.communityPostSubscribers.schoolAccountId, identity.id),
      ),
    )
    .limit(1);
  if (subscribed && !existing[0]) {
    await db.insert(schema.communityPostSubscribers).values({
      id: uuidv7(clock),
      schoolId: school.schoolId,
      communityId: post.communityId,
      postId: post.id,
      ...columns,
    });
  } else if (!subscribed && existing[0]) {
    await db
      .delete(schema.communityPostSubscribers)
      .where(eq(schema.communityPostSubscribers.id, existing[0].id));
  }
  return { ok: true, value: { subscribed } };
}

async function reportEntityExists(
  db: AppDb,
  schoolId: string,
  communityId: string,
  input: { contentType: "post" | "comment" | "reply"; contentId: string },
) {
  const entity = await entityForCommunity(
    db,
    schoolId,
    communityId,
    input.contentType,
    input.contentId,
  );
  return entity && !entity.deletedAt ? entity : null;
}

export async function createReport(
  db: AppDb,
  viewer: CommunityViewer,
  school: { schoolId: string; publicId: string },
  communityPublicId: string,
  input: {
    contentType: "post" | "comment" | "reply";
    contentId: string;
    reason: string;
  },
  clock: Clock,
): Promise<Result<CommunityReportDto>> {
  if (viewer.kind === "admin") return forbidden();
  const community = await loadCommunity(db, school.schoolId, communityPublicId);
  if (!community) return notFound();
  if (!(await canReadCommunity(db, school.schoolId, community.id, viewer)))
    return forbidden();
  if (!input.reason.trim())
    return { ok: false, error: createPlatformError("validation_failed") };
  const entity = await reportEntityExists(db, school.schoolId, community.id, input);
  if (!entity) return notFound();
  const spaceId = await postSpaceId(db, entity.postId);
  if (!(await canReadCommunity(db, school.schoolId, community.id, viewer, spaceId)))
    return notFound();
  if (entity.authorId === viewer.learnerId) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "own_content" },
      }),
    };
  }
  const identity: Identity = {
    kind: "learner",
    id: viewer.learnerId,
    publicId: viewer.learnerPublicId,
  };
  const now = clock.now();
  const row = {
    id: uuidv7(clock),
    publicId: createPublicId("rpt", clock),
    schoolId: school.schoolId,
    communityId: community.id,
    contentType: input.contentType,
    contentId: entity.id,
    contentParentId: entity.parentId,
    ...identityColumns(identity),
    reason: input.reason.trim(),
    status: "pending" as const,
    rejectionReason: null,
    createdAt: now,
    updatedAt: now,
  };
  try {
    await db.insert(schema.communityReports).values(row);
  } catch (error) {
    // Drizzle wraps the Postgres error, so its message names the query, not
    // the index; check the wrapped error's code and constraint (#1041).
    if (isUniqueViolation(error, "community_reports_account_uidx")) {
      return {
        ok: false,
        error: createPlatformError("conflict", {
          safeDetails: { reason: "report_exists" },
        }),
      };
    }
    throw error;
  }
  await notifyCommunityContentReported(
    db,
    {
      schoolId: school.schoolId,
      communityName: community.name,
      reporterAccountId: viewer.learnerId,
      contentType: input.contentType,
      postId: entity.postId,
      reason: row.reason,
    },
    clock,
  );
  const content =
    (
      await reportContentMap(
        db,
        school.schoolId,
        [{ contentType: input.contentType, contentId: entity.id }],
        { includeEmail: false },
      )
    ).get(`${input.contentType}:${entity.id}`) ?? null;
  return {
    ok: true,
    value: reportToDto(
      row,
      identity.kind === "learner" ? identity.publicId : null,
      community.publicId,
      input.contentId,
      input.contentType === "reply"
        ? await publicContentId(db, "comment", entity.parentId!)
        : null,
      content,
    ),
  };
}

export async function listReports(
  db: AppDb,
  context: AdminContext,
  school: { schoolId: string; publicId: string },
  communityPublicId: string,
  options: {
    status?: "pending" | "accepted" | "rejected";
    cursor?: string;
    limit: number;
  },
): Promise<Result<{ items: CommunityReportDto[]; nextCursor: string | null }>> {
  if (!adminCan(context, "communities:moderate")) return forbidden();
  const community = await loadCommunity(db, school.schoolId, communityPublicId);
  if (!community) return notFound();
  // Reports on course discussions are handled from the course.
  return reportsPage(db, school, community, options, sql`not exists (
    select 1 from ${schema.products}
    where ${schema.products.schoolId} = ${school.schoolId}
      and ${schema.products.discussionSpaceId} = ${reportSpaceId()}
  )`);
}

/** Reports on posts, comments and replies in a course's discussion. */
export async function listProductDiscussionReports(
  db: AppDb,
  context: AdminContext,
  school: { schoolId: string; publicId: string },
  productPublicId: string,
  options: {
    status?: "pending" | "accepted" | "rejected";
    cursor?: string;
    limit: number;
  },
): Promise<Result<{ items: CommunityReportDto[]; nextCursor: string | null }>> {
  if (!adminCan(context, "products:write")) return forbidden();
  const [product] = await db
    .select({ discussionSpaceId: schema.products.discussionSpaceId })
    .from(schema.products)
    .where(
      and(
        eq(schema.products.schoolId, school.schoolId),
        eq(schema.products.publicId, productPublicId),
      ),
    )
    .limit(1);
  if (!product) return notFound();
  const [community] = await db
    .select()
    .from(schema.communities)
    .where(
      and(
        eq(schema.communities.schoolId, school.schoolId),
        isNull(schema.communities.deletedAt),
      ),
    )
    .limit(1);
  if (!product.discussionSpaceId || !community) {
    return { ok: true, value: { items: [], nextCursor: null } };
  }
  return reportsPage(
    db,
    school,
    community,
    options,
    sql`${reportSpaceId()} = ${product.discussionSpaceId}`,
  );
}

/** The space of the post, comment or reply a report is about. */
function reportSpaceId() {
  return sql`coalesce(
    (select ${schema.communityPosts.spaceId} from ${schema.communityPosts}
      where ${schema.communityReports.contentType} = 'post'
        and ${schema.communityPosts.id} = ${schema.communityReports.contentId}),
    (select ${schema.communityPosts.spaceId} from ${schema.communityComments}
      join ${schema.communityPosts} on ${schema.communityPosts.id} = ${schema.communityComments.postId}
      where ${schema.communityReports.contentType} <> 'post'
        and ${schema.communityComments.id} = ${schema.communityReports.contentId})
  )`;
}

async function reportsPage(
  db: AppDb,
  school: { schoolId: string; publicId: string },
  community: typeof schema.communities.$inferSelect,
  options: {
    status?: "pending" | "accepted" | "rejected";
    cursor?: string;
    limit: number;
  },
  inScope: SQL,
): Promise<Result<{ items: CommunityReportDto[]; nextCursor: string | null }>> {
  const cursor = decodeCursor(options.cursor);
  if (options.cursor && !cursor)
    return { ok: false, error: createPlatformError("validation_failed") };
  const conditions = [
    eq(schema.communityReports.schoolId, school.schoolId),
    eq(schema.communityReports.communityId, community.id),
    inScope,
  ];
  if (options.status)
    conditions.push(eq(schema.communityReports.status, options.status));
  if (cursor)
    conditions.push(
      or(
        gt(schema.communityReports.createdAt, cursor.date),
        and(
          eq(schema.communityReports.createdAt, cursor.date),
          gt(schema.communityReports.id, cursor.id),
        ),
      )!,
    );
  const rows = await db
    .select()
    .from(schema.communityReports)
    .where(and(...conditions))
    .orderBy(asc(schema.communityReports.createdAt), asc(schema.communityReports.id))
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  const ids = await learnerPublicIds(
    db,
    page.map((row) => row.schoolAccountId),
  );
  // Two lookups for the whole page, not two per report.
  const postIds = page.flatMap((row) => (row.contentType === "post" ? [row.contentId] : []));
  const messageIds = page.flatMap((row) =>
    row.contentType === "message" ? [row.contentId] : [],
  );
  const commentIds = [
    ...new Set(
      page.flatMap((row) => [
        ...(row.contentType === "comment" || row.contentType === "reply"
          ? [row.contentId]
          : []),
        ...(row.contentParentId ? [row.contentParentId] : []),
      ]),
    ),
  ];
  const [postPublicIds, commentPublicIds, messagePublicIds] = await Promise.all([
    postIds.length > 0
      ? db
          .select({ id: schema.communityPosts.id, publicId: schema.communityPosts.publicId })
          .from(schema.communityPosts)
          .where(inArray(schema.communityPosts.id, postIds))
      : Promise.resolve([]),
    commentIds.length > 0
      ? db
          .select({
            id: schema.communityComments.id,
            publicId: schema.communityComments.publicId,
          })
          .from(schema.communityComments)
          .where(inArray(schema.communityComments.id, commentIds))
      : Promise.resolve([]),
    messageIds.length > 0
      ? db
          .select({
            id: schema.communityDirectMessages.id,
            publicId: schema.communityDirectMessages.publicId,
          })
          .from(schema.communityDirectMessages)
          .where(inArray(schema.communityDirectMessages.id, messageIds))
      : Promise.resolve([]),
  ]);
  const messagePublicIdMap = new Map(messagePublicIds.map((row) => [row.id, row.publicId]));
  const postPublicIdMap = new Map(postPublicIds.map((row) => [row.id, row.publicId]));
  const commentPublicIdMap = new Map(commentPublicIds.map((row) => [row.id, row.publicId]));
  const contentIds = page.map((row) =>
    row.contentType === "post"
      ? (postPublicIdMap.get(row.contentId) ?? null)
      : row.contentType === "message"
        ? (messagePublicIdMap.get(row.contentId) ?? null)
        : (commentPublicIdMap.get(row.contentId) ?? null),
  );
  const parentIds = page.map((row) =>
    row.contentParentId ? (commentPublicIdMap.get(row.contentParentId) ?? null) : null,
  );
  const contents = await reportContentMap(db, school.schoolId, page, {
    includeEmail: true,
  });
  return {
    ok: true,
    value: {
      items: page.map((row, index) =>
        reportToDto(
          row,
          row.schoolAccountId ? ids.get(row.schoolAccountId) : null,
          community.publicId,
          contentIds[index] ?? undefined,
          parentIds[index],
          contents.get(`${row.contentType}:${row.contentId}`) ?? null,
        ),
      ),
      nextCursor:
        rows.length > options.limit && page.at(-1)
          ? encodeCursor(page.at(-1)!.createdAt, page.at(-1)!.id)
          : null,
    },
  };
}

export async function updateReport(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  reportPublicId: string,
  input: {
    status: "pending" | "accepted" | "rejected";
    rejectionReason?: string | null;
  },
  clock: Clock,
): Promise<Result<CommunityReportDto>> {
  if (
    !adminCan(context, "communities:moderate") &&
    !adminCan(context, "products:write")
  ) {
    return forbidden();
  }
  const rows = await db
    .select({
      report: schema.communityReports,
      inCourse: sql<boolean>`exists (
        select 1 from ${schema.products}
        where ${schema.products.schoolId} = ${schoolId}
          and ${schema.products.discussionSpaceId} = ${reportSpaceId()}
      )`,
    })
    .from(schema.communityReports)
    .where(
      and(
        eq(schema.communityReports.schoolId, schoolId),
        eq(schema.communityReports.publicId, reportPublicId),
      ),
    )
    .limit(1);
  const existing = rows[0]?.report;
  if (!existing) return notFound();
  // A course discussion is moderated by those who manage products; the
  // community's spaces by those who moderate the community.
  if (!adminCan(context, rows[0]!.inCourse ? "products:write" : "communities:moderate")) {
    return forbidden();
  }
  const now = clock.now();
  const rejectionReason = input.rejectionReason?.trim() || null;
  if (input.status === "rejected" && !rejectionReason) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "report_rejection_reason_required" },
      }),
    };
  }
  const next = {
    status: input.status,
    rejectionReason: input.status === "rejected" ? rejectionReason : null,
    updatedAt: now,
  };
  let restored = false;
  await db.transaction(async (tx) => {
    await tx
      .update(schema.communityReports)
      .set(next)
      .where(eq(schema.communityReports.id, existing.id));
    if (input.status === "accepted") {
      if (existing.contentType === "message") {
        await tx
          .update(schema.communityDirectMessages)
          .set({ deletedAt: now })
          .where(eq(schema.communityDirectMessages.id, existing.contentId));
      } else if (existing.contentType === "post") {
        await tx
          .update(schema.communityPosts)
          .set({ deletedAt: now, updatedAt: now })
          .where(eq(schema.communityPosts.id, existing.contentId));
      } else {
        await tx
          .update(schema.communityComments)
          .set({ deletedAt: now, updatedAt: now })
          .where(eq(schema.communityComments.id, existing.contentId));
      }
    } else if (existing.status === "accepted") {
      const acceptedReports = await tx
        .select({ id: schema.communityReports.id })
        .from(schema.communityReports)
        .where(
          and(
            eq(schema.communityReports.schoolId, schoolId),
            eq(schema.communityReports.communityId, existing.communityId),
            eq(schema.communityReports.contentType, existing.contentType),
            eq(schema.communityReports.contentId, existing.contentId),
            eq(schema.communityReports.status, "accepted"),
            // The report being transitioned is still accepted until the update above commits.
            // Excluding it prevents a rejected report from keeping its content hidden.
            sql`${schema.communityReports.id} <> ${existing.id}`,
          ),
        );
      if (acceptedReports.length === 0) {
        restored = true;
        if (existing.contentType === "message") {
          await tx
            .update(schema.communityDirectMessages)
            .set({ deletedAt: null })
            .where(eq(schema.communityDirectMessages.id, existing.contentId));
        } else if (existing.contentType === "post") {
          await tx
            .update(schema.communityPosts)
            .set({ deletedAt: null, updatedAt: now })
            .where(eq(schema.communityPosts.id, existing.contentId));
        } else {
          await tx
            .update(schema.communityComments)
            .set({ deletedAt: null, updatedAt: now })
            .where(eq(schema.communityComments.id, existing.contentId));
        }
      }
    }
  });
  // Removed content takes its points with it; restored content earns its own
  // points again (not those of reactions to it).
  if (input.status === "accepted" && existing.status !== "accepted") {
    await pointsForRemovedContent(
      db,
      schoolId,
      existing.contentType === "post"
        ? { postIds: [existing.contentId], commentIds: [] }
        : { postIds: [], commentIds: [existing.contentId] },
      clock,
    );
  } else if (restored) {
    const table =
      existing.contentType === "post" ? schema.communityPosts : schema.communityComments;
    const [content] = await db
      .select({ authorId: table.schoolAccountId })
      .from(table)
      .where(eq(table.id, existing.contentId))
      .limit(1);
    if (content?.authorId) {
      if (existing.contentType === "post")
        await pointsForNewPost(
          db,
          { schoolId, schoolAccountId: content.authorId, postId: existing.contentId },
          clock,
        );
      else
        await pointsForNewComment(
          db,
          { schoolId, schoolAccountId: content.authorId, commentId: existing.contentId },
          clock,
        );
    }
  }
  const ids = await learnerPublicIds(
    db,
    existing.schoolAccountId ? [existing.schoolAccountId] : [],
  );
  const content =
    (
      await reportContentMap(db, schoolId, [existing], { includeEmail: true })
    ).get(
      `${existing.contentType}:${existing.contentId}`,
    ) ?? null;
  return {
    ok: true,
    value: reportToDto(
      { ...existing, ...next },
      existing.schoolAccountId ? ids.get(existing.schoolAccountId) : null,
      (await publicCommunityId(db, existing.communityId)) ?? undefined,
      (await publicContentId(db, existing.contentType, existing.contentId)) ??
        undefined,
      existing.contentParentId
        ? await publicContentId(db, "comment", existing.contentParentId)
        : null,
      content,
    ),
  };
}

export { EMOJIS };
