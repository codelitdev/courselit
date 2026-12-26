import { recordAuditEvent } from "./audit-log.js";
import { schoolLearnerTranslator } from "./learner-translator.js";
import { pointsForNewPost } from "./community-gamification.js";
import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  type PlatformRequestContext,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import {
  type CommunityFeedSort,
  type CommunityFeedTopPeriod,
  type CommunityPollInput,
  communityFeedTopSince,
  DEFAULT_COMMUNITY_FEED_SORT,
  DEFAULT_COMMUNITY_FEED_TOP_PERIOD,
  DEFAULT_SPACE_ICON,
  isSpaceIconName,
  type MediaRef,
} from "@courselit/api-contract";
import { isWellFormedCommunityContent } from "@courselit/api-contract/community-content";
import { slugify } from "@courselit/api-contract/slugs";
import { and, asc, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import {
  decodeFeedCursor,
  encodeFeedCursor,
  feedAfterCursor,
  feedLastSeenAt,
  feedTimeColumn,
  feedTopScore,
  isNewFeedPost,
  newCommentCounts,
  recordFeedVisit,
} from "./community-feed.js";
import {
  communityGifUrls,
  type CommunitySearchMatchDto,
  communitySearchAuthor,
  communitySearchMatches,
  type CommunityLearnerViewer,
  type CommunityPostDto,
  communityVideoUrls,
  createReport,
  getWrittenPost,
  type LearnerSpaceFeedPostDto,
  listReports,
  mapLearnerSpaceFeedPosts,
} from "./communities.js";
import { notifyCommunityMentions } from "./community-mentions.js";
import { newCommunityPoll } from "./community-polls.js";
import { communityRestrictionForAccount } from "./community-moderation.js";
import * as schema from "./db/schema/index.js";
import { upsertLearnerMembership } from "./learner-memberships.js";
import { withFreshRefs } from "./media-links.js";
import { privateArtworkRefusal } from "./public-artwork.js";
import {
  communityContentAccepted,
  communityMediaToAttach,
  mediaIdsForRichTextContent,
  reconcileMediaReferencesInTransaction,
} from "./media.js";
import { withStoredMediaLinks } from "./media-links.js";
import {
  createLearnerNotifications,
  createSchoolAdminNotifications,
} from "./notifications.js";
import { queueNotificationFanout } from "./notification-fanout.js";
import {
  notificationExcerpt,
  spacePostNotificationContent,
} from "./notification-content.js";
import { schoolSiteUrl } from "./membership-events.js";
import type { CourseLitPermission } from "./permissions.js";
import {
  accessibleSpaceIds,
  accessibleSpaceIdsForAccounts,
  learnerPostingRule,
  lockedSpacesFor,
  moderatesSpace,
  spaceOwnership,
} from "./space-access.js";
import type { SignInMethod } from "./sign-in-policy.js";
import type { AppDb } from "./types.js";
import { ensureSalesPage } from "./website.js";
import {
  type CommunitySearchSort,
  decodeSearchCursor,
  encodeSearchCursor,
  searchCommunityPosts,
} from "./community-search.js";

type AdminContext = PlatformRequestContext<string, string, CourseLitPermission>;
type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

export type SpaceUnlockInput = {
  entityType: "community" | "product";
  entityId?: string;
  planIds?: string[];
};

export type SpaceDto = {
  id: string;
  name: string;
  slug: string;
  description: string;
  logo: string;
  featuredImage: MediaRef | null;
  follow: boolean;
  whoCanPost: "members" | "admin";
  showWhenLocked: boolean;
  position: number;
  unlocks: Array<{
    entityType: "community" | "product";
    entityId: string;
    planIds: string[];
  }>;
  canPost?: boolean;
  followed?: boolean;
  createdAt: string;
  updatedAt: string;
};

function notFound(): Result<never> {
  return { ok: false, error: createPlatformError("not_found") };
}

function forbidden(): Result<never> {
  return { ok: false, error: createPlatformError("forbidden") };
}

function validation(reason: string): Result<never> {
  return {
    ok: false,
    error: createPlatformError("validation_failed", { safeDetails: { reason } }),
  };
}

export function canManageSpaces(context: AdminContext): boolean {
  return context.permissions.has("communities:write");
}

export function canModerateSpaces(context: AdminContext): boolean {
  return context.permissions.has("communities:moderate");
}

async function uniqueSlug(
  db: AppDb,
  schoolId: string,
  name: string,
  publicId: string,
): Promise<string> {
  const base = slugify(name, 120) || `space-${publicId.slice(-8).toLowerCase()}`;
  let slug = base;
  let n = 2;
  for (;;) {
    const existing = await db
      .select({ id: schema.spaces.id })
      .from(schema.spaces)
      .where(and(eq(schema.spaces.schoolId, schoolId), eq(schema.spaces.slug, slug)))
      .limit(1);
    if (!existing[0]) return slug;
    slug = `${base}-${n}`;
    n += 1;
  }
}

async function schoolCommunity(db: AppDb, schoolId: string) {
  const rows = await db
    .select()
    .from(schema.communities)
    .where(
      and(
        eq(schema.communities.schoolId, schoolId),
        isNull(schema.communities.deletedAt),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function provisionSchoolCommunity(
  tx: AppDb,
  input: {
    schoolId: string;
    schoolName: string;
    principalId: string;
    schoolAccountId: string;
    schoolAccountPublicId: string;
  },
  clock: Clock,
): Promise<void> {
  const now = clock.now();
  const communityPublicId = createPublicId("com", clock);
  const communityId = uuidv7(clock);
  const spacePublicId = createPublicId("spc", clock);
  const spaceId = uuidv7(clock);
  await tx.insert(schema.communities).values({
    id: communityId,
    publicId: communityPublicId,
    schoolId: input.schoolId,
    name: `${input.schoolName} Community`,
    slug: "community",
    description: "",
    banner: "",
    featuredImage: null,
    autoAcceptMembers: true,
    joiningReasonText: "",
    deletedAt: null,
    createdBy: input.principalId,
    createdAt: now,
    updatedAt: now,
  });
  await ensureSalesPage(
    tx,
    {
      schoolId: input.schoolId,
      resourceType: "community",
      resourceId: communityId,
      resourcePublicId: communityPublicId,
      name: `${input.schoolName} Community`,
      description: "",
      slug: "community",
    },
    clock,
  );
  await tx.insert(schema.spaces).values({
    id: spaceId,
    publicId: spacePublicId,
    schoolId: input.schoolId,
    name: "General",
    slug: "general",
    description: "",
    logo: DEFAULT_SPACE_ICON,
    featuredImage: null,
    follow: true,
    whoCanPost: "members",
    position: 1,
    createdAt: now,
    updatedAt: now,
  });
  await tx.insert(schema.spaceUnlocks).values({
    id: uuidv7(clock),
    schoolId: input.schoolId,
    spaceId,
    entityType: "community",
    entityId: communityPublicId,
    createdAt: now,
  });
  await upsertLearnerMembership(
    tx,
    {
      schoolId: input.schoolId,
      schoolAccountId: input.schoolAccountId,
      entityType: "community",
      entityId: communityPublicId,
      status: "active",
      role: "moderate",
    },
    clock,
  );
}

async function loadUnlocks(db: AppDb, spaceIds: string[]) {
  if (spaceIds.length === 0) return new Map<string, SpaceDto["unlocks"]>();
  const unlocks = await db
    .select()
    .from(schema.spaceUnlocks)
    .where(inArray(schema.spaceUnlocks.spaceId, spaceIds));
  const plans =
    unlocks.length === 0
      ? []
      : await db
          .select({
            unlockId: schema.spaceUnlockPlans.unlockId,
            publicId: schema.storefrontPlans.publicId,
          })
          .from(schema.spaceUnlockPlans)
          .innerJoin(
            schema.storefrontPlans,
            eq(schema.storefrontPlans.id, schema.spaceUnlockPlans.paymentPlanId),
          )
          .where(
            inArray(
              schema.spaceUnlockPlans.unlockId,
              unlocks.map((row) => row.id),
            ),
          );
  const plansByUnlock = new Map<string, string[]>();
  for (const row of plans) {
    const list = plansByUnlock.get(row.unlockId) ?? [];
    list.push(row.publicId);
    plansByUnlock.set(row.unlockId, list);
  }
  const bySpace = new Map<string, SpaceDto["unlocks"]>();
  for (const unlock of unlocks) {
    const list = bySpace.get(unlock.spaceId) ?? [];
    list.push({
      entityType: unlock.entityType,
      entityId: unlock.entityId,
      planIds: plansByUnlock.get(unlock.id) ?? [],
    });
    bySpace.set(unlock.spaceId, list);
  }
  return bySpace;
}

function toDto(
  row: typeof schema.spaces.$inferSelect,
  unlocks: SpaceDto["unlocks"],
  followed?: boolean,
  canPost?: boolean,
): SpaceDto {
  return {
    id: row.publicId,
    name: row.name,
    slug: row.slug,
    description: row.description,
    logo: row.logo,
    featuredImage: row.featuredImage ?? null,
    follow: row.follow,
    whoCanPost: row.whoCanPost,
    showWhenLocked: row.showWhenLocked,
    position: row.position,
    unlocks,
    ...(canPost === undefined ? {} : { canPost }),
    ...(followed === undefined ? {} : { followed }),
    createdAt: serializeDate(row.createdAt),
    updatedAt: serializeDate(row.updatedAt),
  };
}

async function replaceUnlocks(
  db: AppDb,
  schoolId: string,
  spaceId: string,
  unlocks: SpaceUnlockInput[],
  clock: Clock,
): Promise<Result<void>> {
  const community = await schoolCommunity(db, schoolId);
  if (!community) return notFound();
  const existing = await db
    .select({ id: schema.spaceUnlocks.id })
    .from(schema.spaceUnlocks)
    .where(eq(schema.spaceUnlocks.spaceId, spaceId));
  if (existing.length > 0) {
    await db
      .delete(schema.spaceUnlocks)
      .where(eq(schema.spaceUnlocks.spaceId, spaceId));
  }
  for (const unlock of unlocks) {
    if (unlock.entityType === "community") {
      const unlockId = uuidv7(clock);
      await db.insert(schema.spaceUnlocks).values({
        id: unlockId,
        schoolId,
        spaceId,
        entityType: "community",
        entityId: community.publicId,
        createdAt: clock.now(),
      });
      const planIds = unlock.planIds ?? [];
      if (planIds.length > 0) {
        const plans = await db
          .select()
          .from(schema.storefrontPlans)
          .where(
            and(
              eq(schema.storefrontPlans.schoolId, schoolId),
              eq(schema.storefrontPlans.entityType, "community"),
              eq(schema.storefrontPlans.entityId, community.publicId),
              inArray(schema.storefrontPlans.publicId, planIds),
            ),
          );
        if (plans.length !== planIds.length) return validation("invalid_unlock");
        for (const plan of plans) {
          await db.insert(schema.spaceUnlockPlans).values({
            id: uuidv7(clock),
            schoolId,
            unlockId,
            paymentPlanId: plan.id,
          });
        }
      }
      continue;
    }
    const productId = unlock.entityId?.trim();
    if (!productId) return validation("invalid_unlock");
    const products = await db
      .select()
      .from(schema.products)
      .where(
        and(
          eq(schema.products.schoolId, schoolId),
          eq(schema.products.publicId, productId),
        ),
      )
      .limit(1);
    const product = products[0];
    if (!product) return validation("invalid_unlock");
    const unlockId = uuidv7(clock);
    await db.insert(schema.spaceUnlocks).values({
      id: unlockId,
      schoolId,
      spaceId,
      entityType: "product",
      entityId: product.publicId,
      createdAt: clock.now(),
    });
    const planIds = unlock.planIds ?? [];
    if (planIds.length > 0) {
      const plans = await db
        .select()
        .from(schema.storefrontPlans)
        .where(
          and(
            eq(schema.storefrontPlans.schoolId, schoolId),
            eq(schema.storefrontPlans.entityType, "product"),
            eq(schema.storefrontPlans.entityId, product.publicId),
            inArray(schema.storefrontPlans.publicId, planIds),
          ),
        );
      if (plans.length !== planIds.length) return validation("invalid_unlock");
      for (const plan of plans) {
        await db.insert(schema.spaceUnlockPlans).values({
          id: uuidv7(clock),
          schoolId,
          unlockId,
          paymentPlanId: plan.id,
        });
      }
    }
  }
  return { ok: true, value: undefined };
}

export async function listAdminSpaces(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
): Promise<Result<{ items: SpaceDto[] }>> {
  if (
    !canManageSpaces(context) &&
    !canModerateSpaces(context) &&
    !context.permissions.has("communities:read")
  ) {
    return forbidden();
  }
  const rows = await communitySpaceRows(db, schoolId);
  const unlocks = await loadUnlocks(
    db,
    rows.map((row) => row.id),
  );
  return {
    ok: true,
    value: {
      items: await withFreshPictures(
        db,
        schoolId,
        rows.map((row) => toDto(row, unlocks.get(row.id) ?? [])),
      ),
    },
  };
}

/**
 * The community's spaces, in order. A course's discussion space belongs to
 * the course: its buyers can always post and follow it, its name follows the
 * course title, and it comes and goes with the course's discussions switch.
 * The admin spaces endpoints never list, edit or delete it.
 */
async function communitySpaceRows(db: AppDb, schoolId: string) {
  const [rows, ownership] = await Promise.all([
    db
      .select()
      .from(schema.spaces)
      .where(eq(schema.spaces.schoolId, schoolId))
      .orderBy(asc(schema.spaces.position), asc(schema.spaces.id)),
    spaceOwnership(db, schoolId),
  ]);
  return rows.filter((row) => !ownership.productSpaces.has(row.id));
}

/** A community space by public id; a course's discussion space is not found. */
async function loadCommunitySpace(db: AppDb, schoolId: string, publicId: string) {
  const row = await loadSpace(db, schoolId, publicId);
  if (!row) return null;
  const [product] = await db
    .select({ id: schema.products.id })
    .from(schema.products)
    .where(eq(schema.products.discussionSpaceId, row.id))
    .limit(1);
  return product ? null : row;
}

function spaceNameTaken(): Result<never> {
  return {
    ok: false,
    error: createPlatformError("conflict", {
      safeDetails: { reason: "space_name_taken" },
    }),
  };
}

/** Space names compare case- and whitespace-insensitively: "General" = " general ". */
export function sameSpaceName(left: string, right: string): boolean {
  return left.trim().replace(/\s+/g, " ").toLowerCase() ===
    right.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Whether another community space in the school already uses this name.
 * Course discussion spaces don't count: learners never see them side by side.
 */
/** Serializes space creation and renames in a school, so name checks can't race. */
async function lockSchoolSpaces(tx: AppDb, schoolId: string) {
  await tx.execute(sql`SELECT id FROM schools WHERE id = ${schoolId} FOR UPDATE`);
}

async function communitySpaceNameTaken(
  db: AppDb,
  schoolId: string,
  name: string,
  exceptSpaceId?: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: schema.spaces.id, name: schema.spaces.name })
    .from(schema.spaces)
    .leftJoin(schema.products, eq(schema.products.discussionSpaceId, schema.spaces.id))
    .where(and(eq(schema.spaces.schoolId, schoolId), isNull(schema.products.id)));
  return rows.some((row) => row.id !== exceptSpaceId && sameSpaceName(row.name, name));
}

/**
 * The community space with this name, created if the school has none, open to
 * the community's members. Imports use it to put a legacy discussion
 * category's posts in a space of the same name. With `open: false` nobody is
 * given access: a new space is the staff's only, and an existing one keeps
 * the access it has.
 */
export async function ensureCommunitySpace(
  db: AppDb,
  schoolId: string,
  communityPublicId: string,
  rawName: string,
  clock: Clock,
  options: { open?: boolean } = {},
): Promise<string> {
  const name = rawName.trim().replace(/\s+/g, " ").slice(0, 100) || "General";
  const rows = await db
    .select({ id: schema.spaces.id, name: schema.spaces.name })
    .from(schema.spaces)
    .leftJoin(schema.products, eq(schema.products.discussionSpaceId, schema.spaces.id))
    .where(and(eq(schema.spaces.schoolId, schoolId), isNull(schema.products.id)))
    .orderBy(asc(schema.spaces.position), asc(schema.spaces.id));
  let spaceId = rows.find((row) => sameSpaceName(row.name, name))?.id;
  const now = clock.now();
  if (!spaceId) {
    const publicId = createPublicId("spc", clock);
    const [max] = await db
      .select({ position: sql<number>`coalesce(max(${schema.spaces.position}), 0)` })
      .from(schema.spaces)
      .where(eq(schema.spaces.schoolId, schoolId));
    spaceId = uuidv7(clock);
    await db.insert(schema.spaces).values({
      id: spaceId,
      publicId,
      schoolId,
      name,
      slug: await uniqueSlug(db, schoolId, name, publicId),
      description: "",
      logo: DEFAULT_SPACE_ICON,
      featuredImage: null,
      follow: true,
      whoCanPost: "members",
      position: (max?.position ?? 0) + 1,
      createdAt: now,
      updatedAt: now,
    });
  }
  if (options.open === false) return spaceId;
  const [unlock] = await db
    .select({ id: schema.spaceUnlocks.id })
    .from(schema.spaceUnlocks)
    .where(
      and(
        eq(schema.spaceUnlocks.spaceId, spaceId),
        eq(schema.spaceUnlocks.entityType, "community"),
        eq(schema.spaceUnlocks.entityId, communityPublicId),
      ),
    )
    .limit(1);
  if (!unlock) {
    await db.insert(schema.spaceUnlocks).values({
      id: uuidv7(clock),
      schoolId,
      spaceId,
      entityType: "community",
      entityId: communityPublicId,
      createdAt: now,
    });
  }
  return spaceId;
}

/** Spaces with pictures that load, even a private one from before those were refused. */
async function withFreshPictures<T extends { featuredImage: MediaRef | null }>(
  db: AppDb,
  schoolId: string,
  spaces: readonly T[],
): Promise<T[]> {
  const pictures = await withFreshRefs(
    db,
    schoolId,
    spaces.map((space) => space.featuredImage),
  );
  return spaces.map((space, index) => ({ ...space, featuredImage: pictures[index]! }));
}

/** Adds a change to a space to the school's audit log. */
function auditSpace(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  change: { action: "space.created" | "space.updated" | "space.deleted"; spaceId: string },
  clock: Clock,
) {
  return recordAuditEvent(
    db,
    {
      actorId: context.principalId,
      requestId: context.requestId,
      schoolId,
      action: change.action,
      resourceType: "space",
      resourceId: change.spaceId,
    },
    clock,
  );
}

export async function createSpace(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  input: {
    name: string;
    description?: string;
    logo?: string;
    featuredImage?: MediaRef | null;
    unlocks?: SpaceUnlockInput[];
    follow?: boolean;
    whoCanPost?: "members" | "admin";
    showWhenLocked?: boolean;
  },
  clock: Clock,
): Promise<Result<SpaceDto>> {
  if (!canManageSpaces(context)) return forbidden();
  const name = input.name.trim();
  if (!name || name.length > 100) return validation("invalid_name");
  const whoCanPost = input.whoCanPost ?? "members";
  if (whoCanPost !== "members" && whoCanPost !== "admin") {
    return validation("invalid_who_can_post");
  }
  const logo = input.logo?.trim() || DEFAULT_SPACE_ICON;
  if (!isSpaceIconName(logo)) return validation("invalid_logo");
  const refusal = await privateArtworkRefusal(db, schoolId, [input.featuredImage], []);
  if (refusal) return { ok: false, error: refusal };
  return db.transaction(async (tx) => {
    // Every community starts with a "General" space; a second one with the same
    // name shows members two identical spaces. The lock makes a double submit
    // wait for the first insert, so it sees the name as taken (#1040).
    await lockSchoolSpaces(tx, schoolId);
    if (await communitySpaceNameTaken(tx, schoolId, name)) return spaceNameTaken();
    const now = clock.now();
    const publicId = createPublicId("spc", clock);
    const slug = await uniqueSlug(tx, schoolId, name, publicId);
    const [max] = await tx
      .select({ position: sql<number>`coalesce(max(${schema.spaces.position}), 0)` })
      .from(schema.spaces)
      .where(eq(schema.spaces.schoolId, schoolId));
    const row = {
      id: uuidv7(clock),
      publicId,
      schoolId,
      name,
      slug,
      description: input.description ?? "",
      logo,
      featuredImage: input.featuredImage ?? null,
      follow: input.follow ?? false,
      whoCanPost,
      showWhenLocked: input.showWhenLocked ?? true,
      position: (max?.position ?? 0) + 1,
      createdAt: now,
      updatedAt: now,
    };
    await tx.insert(schema.spaces).values(row);
    const unlocks = await replaceUnlocks(
      tx,
      schoolId,
      row.id,
      input.unlocks ?? [],
      clock,
    );
    if (!unlocks.ok) {
      await tx.delete(schema.spaces).where(eq(schema.spaces.id, row.id));
      return unlocks;
    }
    await auditSpace(
      tx,
      context,
      schoolId,
      { action: "space.created", spaceId: publicId },
      clock,
    );
    const loaded = await loadUnlocks(tx, [row.id]);
    return { ok: true, value: toDto(row, loaded.get(row.id) ?? []) };
  });
}

export async function loadSpace(db: AppDb, schoolId: string, publicId: string) {
  const rows = await db
    .select()
    .from(schema.spaces)
    .where(
      and(eq(schema.spaces.schoolId, schoolId), eq(schema.spaces.publicId, publicId)),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function getAdminSpace(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  spacePublicId: string,
): Promise<Result<SpaceDto>> {
  if (
    !canManageSpaces(context) &&
    !canModerateSpaces(context) &&
    !context.permissions.has("communities:read")
  ) {
    return forbidden();
  }
  const row = await loadCommunitySpace(db, schoolId, spacePublicId);
  if (!row) return notFound();
  const unlocks = await loadUnlocks(db, [row.id]);
  const [space] = await withFreshPictures(db, schoolId, [
    toDto(row, unlocks.get(row.id) ?? []),
  ]);
  return { ok: true, value: space! };
}

export async function updateSpace(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  spacePublicId: string,
  input: {
    name?: string;
    description?: string;
    logo?: string;
    featuredImage?: MediaRef | null;
    unlocks?: SpaceUnlockInput[];
    follow?: boolean;
    whoCanPost?: "members" | "admin";
    showWhenLocked?: boolean;
  },
  clock: Clock,
): Promise<Result<SpaceDto>> {
  if (!canManageSpaces(context)) return forbidden();
  const row = await loadCommunitySpace(db, schoolId, spacePublicId);
  if (!row) return notFound();
  if (
    input.whoCanPost &&
    input.whoCanPost !== "members" &&
    input.whoCanPost !== "admin"
  ) {
    return validation("invalid_who_can_post");
  }
  if (input.logo !== undefined && input.logo && !isSpaceIconName(input.logo)) {
    return validation("invalid_logo");
  }
  if (input.name !== undefined && !input.name.trim()) return validation("invalid_name");
  const refusal = await privateArtworkRefusal(
    db,
    schoolId,
    [input.featuredImage],
    [row.featuredImage],
  );
  if (refusal) return { ok: false, error: refusal };
  const patch = {
    name: input.name?.trim() ?? row.name,
    description: input.description ?? row.description,
    logo: input.logo ?? row.logo,
    featuredImage:
      input.featuredImage === undefined ? row.featuredImage : input.featuredImage,
    follow: input.follow ?? row.follow,
    whoCanPost: input.whoCanPost ?? row.whoCanPost,
    showWhenLocked: input.showWhenLocked ?? row.showWhenLocked,
    updatedAt: clock.now(),
  };
  const renamed = await db.transaction(async (tx) => {
    await lockSchoolSpaces(tx, schoolId);
    if (
      input.name !== undefined &&
      (await communitySpaceNameTaken(tx, schoolId, input.name, row.id))
    ) {
      return false;
    }
    await tx.update(schema.spaces).set(patch).where(eq(schema.spaces.id, row.id));
    await auditSpace(
      tx,
      context,
      schoolId,
      { action: "space.updated", spaceId: row.publicId },
      clock,
    );
    return true;
  });
  if (!renamed) return spaceNameTaken();
  if (input.unlocks) {
    const unlocks = await replaceUnlocks(db, schoolId, row.id, input.unlocks, clock);
    if (!unlocks.ok) return unlocks;
  }
  const updated = { ...row, ...patch };
  const loaded = await loadUnlocks(db, [row.id]);
  const [space] = await withFreshPictures(db, schoolId, [
    toDto(updated, loaded.get(row.id) ?? []),
  ]);
  return { ok: true, value: space! };
}

export async function orderSpaces(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  spaceIds: string[],
  clock: Clock,
): Promise<Result<{ items: SpaceDto[] }>> {
  if (!canManageSpaces(context)) return forbidden();
  const rows = await communitySpaceRows(db, schoolId);
  const wanted = new Set(spaceIds);
  if (
    wanted.size !== spaceIds.length ||
    wanted.size !== rows.length ||
    rows.some((row) => !wanted.has(row.publicId))
  ) {
    return validation("incomplete_order");
  }
  const now = clock.now();
  for (const [index, publicId] of spaceIds.entries()) {
    await db
      .update(schema.spaces)
      .set({ position: index + 1, updatedAt: now })
      .where(
        and(eq(schema.spaces.schoolId, schoolId), eq(schema.spaces.publicId, publicId)),
      );
  }
  return listAdminSpaces(db, context, schoolId);
}

export async function deleteSpace(
  db: AppDb,
  context: AdminContext,
  schoolId: string,
  spacePublicId: string,
  destinationSpaceId: string | undefined,
  clock: Clock,
): Promise<Result<{ id: string }>> {
  if (!canManageSpaces(context)) return forbidden();
  return db.transaction(async (tx) => {
    const transaction = tx as AppDb;
    const row = await loadCommunitySpace(transaction, schoolId, spacePublicId);
    if (!row) return notFound();
    const communitySpaces = await communitySpaceRows(transaction, schoolId);
    if (communitySpaces.length <= 1) return validation("last_space");
    const posts = await transaction
      .select({ id: schema.communityPosts.id })
      .from(schema.communityPosts)
      .where(eq(schema.communityPosts.spaceId, row.id))
      .limit(1);
    if (posts[0]) {
      if (!destinationSpaceId) return validation("destination_required");
      if (destinationSpaceId === row.publicId) return validation("destination_same");
      // Posts only move between community spaces, never into a course's
      // buyers-only discussion.
      const destination = await loadCommunitySpace(transaction, schoolId, destinationSpaceId);
      if (!destination) return notFound();
      await transaction
        .update(schema.communityPosts)
        .set({ spaceId: destination.id, updatedAt: clock.now() })
        .where(eq(schema.communityPosts.spaceId, row.id));
    }
    if (destinationSpaceId && destinationSpaceId !== row.publicId) {
      // Drafts and scheduled posts follow the posts; without a destination they
      // lose their space and a due one goes back to being a draft.
      const destination = await loadCommunitySpace(transaction, schoolId, destinationSpaceId);
      if (destination) {
        await transaction
          .update(schema.communityPostDrafts)
          .set({ spaceId: destination.id, updatedAt: clock.now() })
          .where(eq(schema.communityPostDrafts.spaceId, row.id));
      }
    }
    await transaction.delete(schema.spaces).where(eq(schema.spaces.id, row.id));
    await auditSpace(
      transaction,
      context,
      schoolId,
      { action: "space.deleted", spaceId: row.publicId },
      clock,
    );
    return { ok: true, value: { id: row.publicId } };
  });
}

export type LearnerSpaceDto = SpaceDto & { productId: string | null };

/** A space the member's plan doesn't open: never its posts or unlock rules. */
export type LockedLearnerSpaceDto = {
  id: string;
  name: string;
  slug: string;
  description: string;
  logo: string;
  featuredImage: MediaRef | null;
  position: number;
  communityId: string;
  upgradePlanIds: string[];
};

async function listLockedLearnerSpaces(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  accessible: Set<string>,
): Promise<LockedLearnerSpaceDto[]> {
  const locked = await lockedSpacesFor(db, viewer.schoolId, viewer.learnerId, accessible);
  if (!locked) return [];
  return locked.spaces.map((row) => ({
    id: row.publicId,
    name: row.name,
    slug: row.slug,
    description: row.description,
    logo: row.logo,
    featuredImage: row.featuredImage ?? null,
    position: row.position,
    communityId: locked.communityPublicId,
    upgradePlanIds: row.upgradePlanIds,
  }));
}

export async function listLearnerSpaces(
  db: AppDb,
  viewer: CommunityLearnerViewer,
): Promise<Result<{ items: LearnerSpaceDto[]; locked: LockedLearnerSpaceDto[] }>> {
  const accessible = await accessibleSpaceIds(db, viewer.schoolId, viewer.learnerId, viewer.authenticationMethod);
  const locked = await listLockedLearnerSpaces(db, viewer, accessible);
  if (accessible.size === 0) return { ok: true, value: { items: [], locked } };
  const rows = await db
    .select()
    .from(schema.spaces)
    .where(
      and(
        eq(schema.spaces.schoolId, viewer.schoolId),
        inArray(schema.spaces.id, [...accessible]),
      ),
    )
    .orderBy(asc(schema.spaces.position), asc(schema.spaces.id));
  const unlocks = await loadUnlocks(
    db,
    rows.map((row) => row.id),
  );
  const follows = await db
    .select({ spaceId: schema.spaceFollowers.spaceId })
    .from(schema.spaceFollowers)
    .where(
      and(
        eq(schema.spaceFollowers.schoolAccountId, viewer.learnerId),
        inArray(
          schema.spaceFollowers.spaceId,
          rows.map((row) => row.id),
        ),
      ),
    );
  const followed = new Set(follows.map((row) => row.spaceId));
  // Course discussions are listed apart from the community's spaces.
  const courseRows = await db
    .select({
      spaceId: schema.products.discussionSpaceId,
      productId: schema.products.publicId,
    })
    .from(schema.products)
    .where(
      and(
        eq(schema.products.schoolId, viewer.schoolId),
        inArray(
          schema.products.discussionSpaceId,
          rows.map((row) => row.id),
        ),
      ),
    );
  const courseBySpace = new Map(
    courseRows.flatMap((row) => (row.spaceId ? [[row.spaceId, row.productId]] : [])),
  );
  const mayPost = await learnerPostingRule(
    db,
    viewer.schoolId,
    viewer.learnerId,
    viewer.authenticationMethod,
  );
  return {
    ok: true,
    value: {
      items: await withFreshPictures(
        db,
        viewer.schoolId,
        rows.map((row) => ({
          ...toDto(
            row,
            unlocks.get(row.id) ?? [],
            followed.has(row.id),
            mayPost(row),
          ),
          productId: courseBySpace.get(row.id) ?? null,
        })),
      ),
      locked,
    },
  };
}

export async function followSpace(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  spacePublicId: string,
  clock: Clock,
): Promise<Result<{ followed: true }>> {
  const row = await loadSpace(db, viewer.schoolId, spacePublicId);
  if (!row) return notFound();
  const accessible = await accessibleSpaceIds(db, viewer.schoolId, viewer.learnerId, viewer.authenticationMethod);
  if (!accessible.has(row.id)) return notFound();
  const existing = await db
    .select({ id: schema.spaceFollowers.id })
    .from(schema.spaceFollowers)
    .where(
      and(
        eq(schema.spaceFollowers.spaceId, row.id),
        eq(schema.spaceFollowers.schoolAccountId, viewer.learnerId),
      ),
    )
    .limit(1);
  if (!existing[0]) {
    await db.insert(schema.spaceFollowers).values({
      id: uuidv7(clock),
      schoolId: viewer.schoolId,
      spaceId: row.id,
      schoolAccountId: viewer.learnerId,
      createdAt: clock.now(),
    });
  }
  // Following again takes back an earlier "stop following".
  await db
    .delete(schema.spaceUnfollows)
    .where(
      and(
        eq(schema.spaceUnfollows.spaceId, row.id),
        eq(schema.spaceUnfollows.schoolAccountId, viewer.learnerId),
      ),
    );
  return { ok: true, value: { followed: true } };
}

export async function unfollowSpace(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  spacePublicId: string,
  clock: Clock,
): Promise<Result<{ followed: false }>> {
  const row = await loadSpace(db, viewer.schoolId, spacePublicId);
  if (!row) return notFound();
  const accessible = await accessibleSpaceIds(db, viewer.schoolId, viewer.learnerId, viewer.authenticationMethod);
  if (!accessible.has(row.id)) return notFound();
  await db
    .delete(schema.spaceFollowers)
    .where(
      and(
        eq(schema.spaceFollowers.spaceId, row.id),
        eq(schema.spaceFollowers.schoolAccountId, viewer.learnerId),
      ),
    );
  // Remembered, so auto-follow (rejoining, a plan that opens more spaces)
  // never follows it back.
  await db
    .insert(schema.spaceUnfollows)
    .values({
      id: uuidv7(clock),
      schoolId: viewer.schoolId,
      spaceId: row.id,
      schoolAccountId: viewer.learnerId,
      createdAt: clock.now(),
    })
    .onConflictDoNothing({
      target: [schema.spaceUnfollows.spaceId, schema.spaceUnfollows.schoolAccountId],
    });
  return { ok: true, value: { followed: false } };
}

export type SpacePostInput = {
  title: string;
  content: string;
  mediaIds?: readonly string[];
  gifUrls?: readonly string[];
  videoUrls?: readonly string[];
  poll?: CommunityPollInput;
};

export type SpacePostAuthor = {
  schoolId: string;
  schoolAccountId: string;
  kind: "learner" | "admin";
  authenticationMethod: SignInMethod;
};

export type PersistedSpacePost = {
  id: string;
  publicId: string;
  spaceId: string;
  title: string;
  content: string;
};

/**
 * Saves a post in a space, with its media, without telling anyone: call
 * `announceSpacePost` once it is committed. Scheduled posts persist inside the
 * worker's transaction and announce after it (community-post-drafts.ts).
 */
export async function persistSpacePost(
  db: AppDb,
  author: SpacePostAuthor,
  space: typeof schema.spaces.$inferSelect,
  input: SpacePostInput,
  clock: Clock,
): Promise<Result<PersistedSpacePost>> {
  const title = input.title.trim();
  if (!title) return validation("invalid_title");
  const content = await withStoredMediaLinks(
    db,
    {
      schoolId: author.schoolId,
      learnerAccountId: author.kind === "learner" ? author.schoolAccountId : null,
      resourceInternalId: null,
    },
    input.content,
  );
  input = { ...input, content };
  // A team member's post may show images from elsewhere; a learner's may not.
  if (
    author.kind === "learner"
      ? !(await communityContentAccepted(db, author.schoolId, input.content))
      : !isWellFormedCommunityContent(input.content)
  )
    return validation("invalid_content");
  const poll = input.poll ? newCommunityPoll(input.poll, clock) : null;
  if (poll && !poll.ok) return poll;
  const community = await schoolCommunity(db, author.schoolId);
  if (!community) return notFound();
  const now = clock.now();
  const row = {
    id: uuidv7(clock),
    publicId: createPublicId("pst", clock),
    schoolId: author.schoolId,
    communityId: community.id,
    spaceId: space.id,
    schoolAccountId: author.schoolAccountId,
    title,
    content: input.content,
    gifUrls: communityGifUrls(input.gifUrls ?? []),
    videoUrls: communityVideoUrls(input.videoUrls ?? []),
    poll: poll?.ok ? poll.value : null,
    pinned: false,
    commentsLocked: false,
    lastActivityAt: now,
    editedAt: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  const attach = await communityMediaToAttach(db, {
    schoolId: author.schoolId,
    learnerAccountId: author.kind === "learner" ? author.schoolAccountId : null,
    resourceInternalId: row.id,
    chosen: input.mediaIds ?? [],
    inText: await mediaIdsForRichTextContent(db, author.schoolId, input.content),
  });
  if (!attach.ok) return attach;
  const mediaIds = attach.value;
  await db.insert(schema.communityPosts).values(row);
  if (mediaIds.length > 0) {
    const references = await reconcileMediaReferencesInTransaction(
      db,
      author.schoolId,
      mediaIds,
      "community_content",
      row.id,
      row.publicId,
      clock,
      {
        allowedKinds: ["image", "video", "document"],
        allowedMimeTypes: ["application/pdf"],
        allowedMimePrefixes: ["image/", "video/"],
      },
    );
    if (!references.ok) {
      await db
        .delete(schema.communityPosts)
        .where(eq(schema.communityPosts.id, row.id));
      return references;
    }
  }
  await pointsForNewPost(
    db,
    { schoolId: author.schoolId, schoolAccountId: author.schoolAccountId, postId: row.id },
    clock,
  );
  return {
    ok: true,
    value: {
      id: row.id,
      publicId: row.publicId,
      spaceId: space.publicId,
      title,
      content: input.content,
    },
  };
}

/**
 * Queues the notifications for a new post: staff, the space's followers and
 * anyone @mentioned hear about it from the worker (`fanOutSpacePost`), so
 * the request never waits on a big space's followers.
 */
export async function announceSpacePost(
  db: AppDb,
  author: SpacePostAuthor,
  _space: { id: string; publicId: string; name: string },
  post: PersistedSpacePost,
  clock: Clock,
) {
  await queueNotificationFanout(
    db,
    author.schoolId,
    {
      kind: "space_post",
      postId: post.id,
      author: {
        schoolAccountId: author.schoolAccountId,
        kind: author.kind,
        authenticationMethod: author.authenticationMethod,
      },
    },
    clock,
  );
}

/**
 * The `space_post` fan-out: tells staff, the space's followers and anyone
 * @mentioned about a new post. Nothing is sent for a post deleted since.
 * Learner notifications reach streams and devices through `deliverLater`,
 * once the caller has committed.
 */
export async function fanOutSpacePost(
  db: AppDb,
  schoolId: string,
  postId: string,
  author: Omit<SpacePostAuthor, "schoolId">,
  clock: Clock,
  deliverLater: (deliver: () => void) => void,
) {
  const [row] = await db
    .select({
      id: schema.communityPosts.id,
      publicId: schema.communityPosts.publicId,
      title: schema.communityPosts.title,
      content: schema.communityPosts.content,
      deletedAt: schema.communityPosts.deletedAt,
      space: {
        id: schema.spaces.id,
        publicId: schema.spaces.publicId,
        name: schema.spaces.name,
      },
    })
    .from(schema.communityPosts)
    .innerJoin(schema.spaces, eq(schema.spaces.id, schema.communityPosts.spaceId))
    .where(
      and(eq(schema.communityPosts.schoolId, schoolId), eq(schema.communityPosts.id, postId)),
    )
    .limit(1);
  if (!row || row.deletedAt) return;
  const fullAuthor = { ...author, schoolId };
  await notifySpacePost(
    db,
    fullAuthor,
    row.space,
    { publicId: row.publicId, title: row.title, content: row.content },
    clock,
    deliverLater,
  );
  await notifyCommunityMentions(
    db,
    {
      schoolId,
      authorAccountId: author.schoolAccountId,
      post: { id: row.id, publicId: row.publicId, title: row.title, spaceId: row.space.id },
      content: row.content,
    },
    clock,
    { deliverLater },
  );
}

/** Saves a post in a space, with its media, and tells staff and followers. */
async function insertSpacePost(
  db: AppDb,
  author: SpacePostAuthor,
  space: typeof schema.spaces.$inferSelect,
  input: SpacePostInput,
  clock: Clock,
): Promise<Result<{ id: string; spaceId: string; title: string; content: string }>> {
  const persisted = await persistSpacePost(db, author, space, input, clock);
  if (!persisted.ok) return persisted;
  await announceSpacePost(db, author, space, persisted.value, clock);
  const { publicId, spaceId, title, content } = persisted.value;
  return { ok: true, value: { id: publicId, spaceId, title, content } };
}

export async function createLearnerSpacePost(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  spacePublicId: string,
  input: SpacePostInput,
  clock: Clock,
): Promise<Result<{ id: string; spaceId: string; title: string; content: string }>> {
  const space = await loadSpace(db, viewer.schoolId, spacePublicId);
  if (!space) return notFound();
  const accessible = await accessibleSpaceIds(db, viewer.schoolId, viewer.learnerId, viewer.authenticationMethod);
  if (!accessible.has(space.id)) return notFound();
  const mayPost = await learnerPostingRule(
    db,
    viewer.schoolId,
    viewer.learnerId,
    viewer.authenticationMethod,
  );
  if (!mayPost(space)) {
    const restriction = await communityRestrictionForAccount(
      db,
      viewer.schoolId,
      viewer.learnerId,
      clock.now(),
    );
    return restriction.muted
      ? {
          ok: false,
          error: createPlatformError("forbidden", {
            safeDetails: { reason: "community_member_muted" },
          }),
        }
      : forbidden();
  }
  return insertSpacePost(
    db,
    {
      schoolId: viewer.schoolId,
      schoolAccountId: viewer.learnerId,
      kind: "learner",
      authenticationMethod: viewer.authenticationMethod,
    },
    space,
    input,
    clock,
  );
}

/**
 * A team member posts in a space as themselves (an API key posts as the team
 * member who created it), whoever the space lets post: this is how a school
 * announces something in an admin-only space. A community space takes
 * `communities:moderate`; a course's discussion space takes `products:write`,
 * as with moderating it.
 */
export async function createSpacePost(
  db: AppDb,
  context: AdminContext,
  author: { schoolId: string; schoolPublicId: string; schoolAccountId: string },
  spacePublicId: string,
  input: SpacePostInput,
  clock: Clock,
): Promise<Result<CommunityPostDto>> {
  const space = await loadSpace(db, author.schoolId, spacePublicId);
  if (!space) return notFound();
  const ownership = await spaceOwnership(db, author.schoolId);
  const permission: CourseLitPermission = ownership.productSpaces.has(space.id)
    ? "products:write"
    : "communities:moderate";
  if (!context.permissions.has(permission)) return forbidden();
  const created = await insertSpacePost(
    db,
    {
      schoolId: author.schoolId,
      schoolAccountId: author.schoolAccountId,
      kind: "admin",
      // Team credentials are never SSO sessions, which carry no team powers.
      authenticationMethod: "email",
    },
    space,
    input,
    clock,
  );
  if (!created.ok) return created;
  return getWrittenPost(
    db,
    { kind: "admin", context },
    { schoolId: author.schoolId, publicId: author.schoolPublicId },
    created.value.id,
    clock.now(),
  );
}

/**
 * Tells staff and the space's followers about a new post. The email names the
 * author and the post and quotes its opening words; the in-app notification
 * and digest line name the author and the post.
 */
async function notifySpacePost(
  db: AppDb,
  author: SpacePostAuthor,
  space: { id: string; publicId: string; name: string },
  post: { publicId: string; title: string; content: string },
  clock: Clock,
  deliverLater: (deliver: () => void) => void,
) {
  const href = `/dashboard/s/${encodeURIComponent(space.publicId)}/${encodeURIComponent(post.publicId)}`;
  // The admin app has no post view, so staff go to the post on the school site.
  const siteUrl = await schoolSiteUrl(db, author.schoolId);
  const [authorAccount] = await db
    .select({ name: schema.schoolAccounts.displayName })
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.id, author.schoolAccountId))
    .limit(1);
  const authorName = authorAccount?.name.trim() || null;
  const excerpt = notificationExcerpt(post.content);
  await createSchoolAdminNotifications(
    db,
    author.schoolId,
    {
      excludeSchoolAccountId: author.schoolAccountId,
      type: "community_post_created",
      title: "New space post",
      body: `${authorName ?? (author.kind === "admin" ? "A team member" : "A learner")} posted “${post.title}” in “${space.name}”.`,
      href: siteUrl ? `${siteUrl}${href}` : null,
    },
    clock,
  );
  const followers = (
    await db
      .select({ schoolAccountId: schema.spaceFollowers.schoolAccountId })
      .from(schema.spaceFollowers)
      .where(eq(schema.spaceFollowers.spaceId, space.id))
  )
    .map((row) => row.schoolAccountId)
    .filter((id) => id !== author.schoolAccountId);
  if (followers.length === 0) return;
  // Following outlives access; only notify people who can still read it.
  // Access is judged with the author's sign-in method, as it always was.
  const access = await accessibleSpaceIdsForAccounts(
    db,
    author.schoolId,
    followers,
    author.authenticationMethod,
  );
  const recipients = followers.filter((id) => access.get(id)?.has(space.id));
  if (recipients.length === 0) return;
  const content = spacePostNotificationContent(
    await schoolLearnerTranslator(db, author.schoolId),
    {
      author: authorName,
      post: post.title,
      space: space.name,
      excerpt,
    },
  );
  const created = await createLearnerNotifications(
    db,
    author.schoolId,
    recipients.map((schoolAccountId) => ({
      schoolAccountId,
      type: "community_post_created",
      ...content,
      href,
    })),
    clock,
  );
  deliverLater(created.deliver);
}

export type LearnerFeedItemDto = LearnerSpaceFeedPostDto & {
  lastActivityAt: string;
  isNew: boolean;
  newCommentsCount: number;
};

/**
 * The learner's feed: every space they can open, or one. Pinned posts first,
 * then by latest activity, newest, or top (reactions plus comments) among
 * posts from a period. Marks what is new since `since`, or else since the
 * learner's last recorded visit to this feed.
 */
export async function listLearnerSpaceFeed(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  options: {
    cursor?: string;
    limit: number;
    spaceId?: string;
    sort?: CommunityFeedSort;
    period?: CommunityFeedTopPeriod;
    since?: string;
  },
  clock: Clock,
): Promise<
  Result<{
    items: LearnerFeedItemDto[];
    nextCursor: string | null;
    banner: string;
    lastSeenAt: string | null;
  }>
> {
  const sort = options.sort ?? DEFAULT_COMMUNITY_FEED_SORT;
  const cursor = options.cursor ? decodeFeedCursor(options.cursor, sort) : null;
  if (options.cursor && !cursor) return validation("invalid_cursor");
  const community = await schoolCommunity(db, viewer.schoolId);
  const banner = community?.banner ?? "";
  const accessible = await accessibleSpaceIds(db, viewer.schoolId, viewer.learnerId, viewer.authenticationMethod);
  let spaceIds = [...accessible];
  let feedSpaceId: string | null = null;
  if (options.spaceId) {
    const space = await loadSpace(db, viewer.schoolId, options.spaceId);
    if (!space || !accessible.has(space.id)) return notFound();
    spaceIds = [space.id];
    feedSpaceId = space.id;
  }
  const account = { schoolId: viewer.schoolId, schoolAccountId: viewer.learnerId };
  const since = options.since
    ? new Date(options.since)
    : await feedLastSeenAt(db, account, feedSpaceId);
  const lastSeenAt = since ? serializeDate(since) : null;
  if (spaceIds.length === 0)
    return { ok: true, value: { items: [], nextCursor: null, banner, lastSeenAt } };

  const time = feedTimeColumn(sort);
  const conditions = [
    eq(schema.communityPosts.schoolId, viewer.schoolId),
    inArray(schema.communityPosts.spaceId, spaceIds),
    isNull(schema.communityPosts.deletedAt),
  ];
  if (sort === "top") {
    const from = communityFeedTopSince(
      options.period ?? DEFAULT_COMMUNITY_FEED_TOP_PERIOD,
      clock.now(),
    );
    // Pinned posts stay on top whatever their age.
    if (from)
      conditions.push(
        or(eq(schema.communityPosts.pinned, true), gte(schema.communityPosts.createdAt, from))!,
      );
  }
  if (cursor) conditions.push(feedAfterCursor(cursor));
  const rows = await db
    .select({ post: schema.communityPosts, space: schema.spaces, score: feedTopScore })
    .from(schema.communityPosts)
    .innerJoin(schema.spaces, eq(schema.spaces.id, schema.communityPosts.spaceId))
    .where(and(...conditions))
    .orderBy(
      desc(schema.communityPosts.pinned),
      ...(sort === "top" ? [desc(feedTopScore)] : []),
      desc(time),
      desc(schema.communityPosts.id),
    )
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  const mapped = await mapLearnerSpaceFeedPosts(db, viewer, page, clock.now());
  const newComments = await newCommentCounts(
    db,
    viewer.schoolId,
    viewer.learnerId,
    page.map((row) => row.post.id),
    since,
  );
  const items = mapped.map((item, index) => {
    const post = page[index]!.post;
    return {
      ...item,
      lastActivityAt: serializeDate(post.lastActivityAt),
      isNew: isNewFeedPost(post, viewer.learnerId, since),
      newCommentsCount: newComments.get(post.id) ?? 0,
    };
  });
  const last = page.at(-1);
  return {
    ok: true,
    value: {
      items,
      nextCursor:
        rows.length > options.limit && last
          ? encodeFeedCursor({
              sort,
              pinned: last.post.pinned,
              at: sort === "activity" ? last.post.lastActivityAt : last.post.createdAt,
              score: sort === "top" ? Number(last.score) : null,
              id: last.post.id,
            })
          : null,
      banner,
      lastSeenAt,
    },
  };
}

/** Records that the learner looked at their home feed or a space's feed. */
export async function markLearnerFeedSeen(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  input: { spaceId?: string },
  clock: Clock,
): Promise<Result<{ seenAt: string }>> {
  let spaceId: string | null = null;
  if (input.spaceId) {
    const space = await loadSpace(db, viewer.schoolId, input.spaceId);
    if (!space) return notFound();
    const accessible = await accessibleSpaceIds(db, viewer.schoolId, viewer.learnerId, viewer.authenticationMethod);
    if (!accessible.has(space.id)) return notFound();
    spaceId = space.id;
  }
  const seenAt = await recordFeedVisit(
    db,
    { schoolId: viewer.schoolId, schoolAccountId: viewer.learnerId },
    spaceId,
    clock,
  );
  return { ok: true, value: { seenAt: serializeDate(seenAt) } };
}

/**
 * Searches post titles, bodies and comments in the spaces the learner can
 * open (all of them, or one), never anything else. A post appears once, with
 * the match that put it there.
 */
export async function searchLearnerFeed(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  options: {
    q: string;
    spaceId?: string;
    authorId?: string;
    sort: CommunitySearchSort;
    cursor?: string;
    limit: number;
  },
  now: Date = new Date(),
): Promise<
  Result<{
    items: Array<LearnerSpaceFeedPostDto & { match: CommunitySearchMatchDto }>;
    nextCursor: string | null;
  }>
> {
  const offset = decodeSearchCursor(options.cursor);
  if (offset === null) return { ok: false, error: createPlatformError("validation_failed") };
  const empty = { ok: true as const, value: { items: [], nextCursor: null } };
  const accessible = await accessibleSpaceIds(
    db,
    viewer.schoolId,
    viewer.learnerId,
    viewer.authenticationMethod,
  );
  let spaceIds = [...accessible];
  if (options.spaceId) {
    const space = await loadSpace(db, viewer.schoolId, options.spaceId);
    if (!space || !accessible.has(space.id)) return notFound();
    spaceIds = [space.id];
  }
  let authorAccountId: string | undefined;
  if (options.authorId) {
    const id = await communitySearchAuthor(db, viewer.schoolId, options.authorId);
    if (!id) return empty;
    authorAccountId = id;
  }
  const hits = await searchCommunityPosts(db, {
    schoolId: viewer.schoolId,
    text: options.q,
    spaceIds,
    authorAccountId,
    sort: options.sort,
    offset,
    limit: options.limit,
  });
  const pageHits = hits.slice(0, options.limit);
  if (pageHits.length === 0) return empty;
  const rows = await db
    .select({ post: schema.communityPosts, space: schema.spaces })
    .from(schema.communityPosts)
    .innerJoin(schema.spaces, eq(schema.spaces.id, schema.communityPosts.spaceId))
    .where(
      and(
        eq(schema.communityPosts.schoolId, viewer.schoolId),
        inArray(
          schema.communityPosts.id,
          pageHits.map((hit) => hit.postId),
        ),
      ),
    );
  const rowById = new Map(rows.map((row) => [row.post.id, row]));
  const ordered = pageHits.flatMap((hit) => {
    const row = rowById.get(hit.postId);
    return row ? [row] : [];
  });
  const matches = await communitySearchMatches(
    db,
    viewer,
    pageHits,
    new Map(rows.map((row) => [row.post.id, row.post])),
    options.q,
  );
  const items = await mapLearnerSpaceFeedPosts(db, viewer, ordered, now);
  const internalId = new Map(ordered.map((row) => [row.post.publicId, row.post.id]));
  return {
    ok: true,
    value: {
      items: items.flatMap((item) => {
        const match = matches.get(internalId.get(item.id) ?? "");
        return match ? [{ ...item, match }] : [];
      }),
      nextCursor:
        hits.length > options.limit ? encodeSearchCursor(offset + options.limit) : null,
    },
  };
}

export async function getLearnerSpacePost(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  spacePublicId: string,
  postPublicId: string,
  now: Date = new Date(),
): Promise<Result<LearnerSpaceFeedPostDto>> {
  const space = await loadSpace(db, viewer.schoolId, spacePublicId);
  if (!space) return notFound();
  const accessible = await accessibleSpaceIds(db, viewer.schoolId, viewer.learnerId, viewer.authenticationMethod);
  if (!accessible.has(space.id)) return notFound();
  const rows = await db
    .select({ post: schema.communityPosts })
    .from(schema.communityPosts)
    .where(
      and(
        eq(schema.communityPosts.schoolId, viewer.schoolId),
        eq(schema.communityPosts.spaceId, space.id),
        eq(schema.communityPosts.publicId, postPublicId),
        isNull(schema.communityPosts.deletedAt),
      ),
    )
    .limit(1);
  const post = rows[0]?.post;
  if (!post) return notFound();
  const [item] = await mapLearnerSpaceFeedPosts(db, viewer, [{ post, space }], now);
  if (!item) return notFound();
  const canModerate = await moderatesSpace(db, viewer.schoolId, viewer.learnerId, space.id, viewer.authenticationMethod);
  return { ok: true, value: { ...item, canModerate } };
}

export async function listSpaceReports(
  db: AppDb,
  context: AdminContext,
  school: { schoolId: string; publicId: string },
  options: {
    status?: "pending" | "accepted" | "rejected";
    cursor?: string;
    limit: number;
    spaceId?: string;
  },
) {
  if (!canModerateSpaces(context)) return forbidden();
  const community = await schoolCommunity(db, school.schoolId);
  if (!community) return { ok: true as const, value: { items: [], nextCursor: null } };
  return listReports(db, context, school, community.publicId, options);
}

export async function createLearnerSpaceReport(
  db: AppDb,
  viewer: CommunityLearnerViewer,
  school: { schoolId: string; publicId: string },
  spacePublicId: string,
  input: {
    contentType: "post" | "comment" | "reply";
    contentId: string;
    reason: string;
  },
  clock: Clock,
) {
  const space = await loadSpace(db, viewer.schoolId, spacePublicId);
  if (!space) return notFound();
  const accessible = await accessibleSpaceIds(db, viewer.schoolId, viewer.learnerId, viewer.authenticationMethod);
  if (!accessible.has(space.id)) return notFound();
  const community = await schoolCommunity(db, viewer.schoolId);
  if (!community) return notFound();
  return createReport(db, viewer, school, community.publicId, input, clock);
}

export async function enableProductDiscussionSpace(
  db: AppDb,
  schoolId: string,
  product: typeof schema.products.$inferSelect,
  clock: Clock,
): Promise<string> {
  if (product.discussionSpaceId) return product.discussionSpaceId;
  const now = clock.now();
  const publicId = createPublicId("spc", clock);
  const slug = await uniqueSlug(db, schoolId, product.title, publicId);
  const [max] = await db
    .select({ position: sql<number>`coalesce(max(${schema.spaces.position}), 0)` })
    .from(schema.spaces)
    .where(eq(schema.spaces.schoolId, schoolId));
  const spaceId = uuidv7(clock);
  await db.insert(schema.spaces).values({
    id: spaceId,
    publicId,
    schoolId,
    name: product.title,
    slug,
    description: "",
    logo: DEFAULT_SPACE_ICON,
    featuredImage: null,
    follow: true,
    whoCanPost: "members",
    position: (max?.position ?? 0) + 1,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.spaceUnlocks).values({
    id: uuidv7(clock),
    schoolId,
    spaceId,
    entityType: "product",
    entityId: product.publicId,
    createdAt: now,
  });
  return spaceId;
}
