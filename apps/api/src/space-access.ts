import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { communityRestrictionForAccount } from "./community-moderation.js";
import * as schema from "./db/schema/index.js";
import { parsePermissions } from "./permissions.js";
import type { SignInMethod } from "./sign-in-policy.js";
import type { AppDb } from "./types.js";

/**
 * Who reaches a course's discussion: the team while discussions are on, and
 * learners only while the course is also published, like its lessons.
 */
export function courseDiscussionReach(product: {
  discussions: boolean;
  status: "draft" | "published";
}): { learners: boolean; team: boolean } {
  return {
    learners: product.discussions && product.status === "published",
    team: product.discussions,
  };
}

/**
 * Who owns each space: a product's discussions, or the school's community
 * (every other space). A space is live, and visible to learners, only while
 * its owner is switched on: the product is published with discussions
 * enabled, or the community is launched. The school's team also reaches the
 * discussion of a course that is offline.
 */
export async function spaceOwnership(db: AppDb, schoolId: string) {
  const [productRows, communityRows] = await Promise.all([
    db
      .select({
        spaceId: schema.products.discussionSpaceId,
        discussions: schema.products.discussions,
        status: schema.products.status,
      })
      .from(schema.products)
      .where(
        and(eq(schema.products.schoolId, schoolId), isNotNull(schema.products.discussionSpaceId)),
      ),
    db
      .select({ enabled: schema.communities.enabled })
      .from(schema.communities)
      .where(and(eq(schema.communities.schoolId, schoolId), isNull(schema.communities.deletedAt)))
      .limit(1),
  ]);
  /** Course discussion space id → whether learners and the team reach it. */
  const productSpaces = new Map<string, { learners: boolean; team: boolean }>();
  for (const row of productRows) {
    if (row.spaceId) productSpaces.set(row.spaceId, courseDiscussionReach(row));
  }
  const communityLaunched = communityRows[0]?.enabled === true;
  return {
    productSpaces,
    /** Whether learners with access may open the space now. */
    isLive(spaceId: string) {
      return productSpaces.get(spaceId)?.learners ?? communityLaunched;
    },
    /** Whether the team members who manage the space may open it now. */
    isOpenToTeam(spaceId: string) {
      return productSpaces.get(spaceId)?.team ?? communityLaunched;
    },
  };
}

/**
 * The open spaces a school account reaches as a member of the school's team,
 * without buying or joining anything. A product's discussion belongs to the
 * course, so it follows `products:write`; the community's spaces follow
 * `communities:moderate`. The owner has both. Team members may also post in
 * these spaces where only admins can.
 */
export async function staffSpaceIds(
  db: AppDb,
  schoolId: string,
  schoolAccountId: string,
  authenticationMethod: SignInMethod,
): Promise<Set<string>> {
  // An SSO session never carries team powers, whatever the account holds.
  if (authenticationMethod === "sso") return new Set();
  const [staff] = await db
    .select({
      isOwner: schema.memberships.isOwner,
      permissions: schema.memberships.permissions,
    })
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.schoolId, schoolId),
        eq(schema.memberships.schoolAccountId, schoolAccountId),
      ),
    )
    .limit(1);
  if (!staff) return new Set();
  const reach = staffReach(staff);
  if (!reach) return new Set();
  const [rows, ownership] = await Promise.all([
    db
      .select({ id: schema.spaces.id })
      .from(schema.spaces)
      .where(eq(schema.spaces.schoolId, schoolId)),
    spaceOwnership(db, schoolId),
  ]);
  return staffSpacesFrom(
    reach,
    rows.map((row) => row.id),
    ownership,
  );
}

type SpaceOwnership = Awaited<ReturnType<typeof spaceOwnership>>;

/** Which kinds of space a team member's role reaches, or null for none. */
function staffReach(staff: {
  isOwner: boolean;
  permissions: readonly string[];
}): { products: boolean; community: boolean } | null {
  const permissions = parsePermissions(staff.permissions);
  const products = staff.isOwner || permissions.has("products:write");
  const community = staff.isOwner || permissions.has("communities:moderate");
  return products || community ? { products, community } : null;
}

function staffSpacesFrom(
  reach: { products: boolean; community: boolean },
  spaceIds: string[],
  ownership: SpaceOwnership,
): Set<string> {
  return new Set(
    spaceIds.filter((id) => {
      if (!ownership.isOpenToTeam(id)) return false;
      return ownership.productSpaces.has(id) ? reach.products : reach.community;
    }),
  );
}

/**
 * Whether a school account may remove other people's posts and comments in a
 * space. A course discussion is moderated by the team members who manage
 * products; a community space by those who moderate the community, and by
 * community members given the moderator role.
 */
export async function moderatesSpace(
  db: AppDb,
  schoolId: string,
  schoolAccountId: string,
  spaceId: string,
  authenticationMethod: SignInMethod,
): Promise<boolean> {
  if (
    (await staffSpaceIds(db, schoolId, schoolAccountId, authenticationMethod)).has(
      spaceId,
    )
  ) {
    return true;
  }
  const ownership = await spaceOwnership(db, schoolId);
  if (ownership.productSpaces.has(spaceId)) return false;
  const [moderator] = await db
    .select({ id: schema.learnerMemberships.id })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, schoolId),
        eq(schema.learnerMemberships.schoolAccountId, schoolAccountId),
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.status, "active"),
        eq(schema.learnerMemberships.role, "moderate"),
      ),
    )
    .limit(1);
  return Boolean(moderator);
}

/**
 * Return the spaces a school account can access: those its active learner
 * memberships unlock, plus those it reaches as a team member (see
 * `staffSpaceIds`). Spaces whose owner is switched off (see `spaceOwnership`)
 * are left out.
 *
 * This is deliberately independent from the community membership tables:
 * product memberships can unlock a space without making the learner a member
 * of the school-wide community.
 */
export async function accessibleSpaceIds(
  db: AppDb,
  schoolId: string,
  schoolAccountId: string,
  authenticationMethod: SignInMethod,
): Promise<Set<string>> {
  const access = await accessibleSpaceIdsForAccounts(
    db,
    schoolId,
    [schoolAccountId],
    authenticationMethod,
  );
  return access.get(schoolAccountId) ?? new Set();
}

/** Accounts looked up per query by `accessibleSpaceIdsForAccounts`. */
const ACCESS_BATCH_SIZE = 500;

/**
 * `accessibleSpaceIds` for many school accounts at once, in a handful of
 * queries whatever their number: the same rule (memberships that unlock a
 * space, team roles, bans), loaded for all of them together. Every account
 * asked about is in the result, with an empty set when it reaches nothing.
 * Used to fan notifications out to a space's followers.
 */
export async function accessibleSpaceIdsForAccounts(
  db: AppDb,
  schoolId: string,
  schoolAccountIds: readonly string[],
  authenticationMethod: SignInMethod,
): Promise<Map<string, Set<string>>> {
  const ids = [...new Set(schoolAccountIds)];
  const result = new Map<string, Set<string>>(ids.map((id) => [id, new Set<string>()]));
  if (ids.length === 0) return result;
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += ACCESS_BATCH_SIZE) {
    batches.push(ids.slice(i, i + ACCESS_BATCH_SIZE));
  }
  const [membershipRows, staffRows] = await Promise.all([
    Promise.all(
      batches.map((batch) =>
        db
          .select({
            schoolAccountId: schema.learnerMemberships.schoolAccountId,
            entityType: schema.learnerMemberships.entityType,
            entityId: schema.learnerMemberships.entityId,
            status: schema.learnerMemberships.status,
            paymentPlanId: schema.learnerMemberships.paymentPlanId,
            isIncludedInPlan: schema.learnerMemberships.isIncludedInPlan,
          })
          .from(schema.learnerMemberships)
          .where(
            and(
              eq(schema.learnerMemberships.schoolId, schoolId),
              inArray(schema.learnerMemberships.schoolAccountId, batch),
            ),
          ),
      ),
    ).then((pages) => pages.flat()),
    // An SSO session never carries team powers, whatever the account holds.
    authenticationMethod === "sso"
      ? Promise.resolve([])
      : Promise.all(
          batches.map((batch) =>
            db
              .select({
                schoolAccountId: schema.memberships.schoolAccountId,
                isOwner: schema.memberships.isOwner,
                permissions: schema.memberships.permissions,
              })
              .from(schema.memberships)
              .where(
                and(
                  eq(schema.memberships.schoolId, schoolId),
                  inArray(schema.memberships.schoolAccountId, batch),
                ),
              ),
          ),
        ).then((pages) => pages.flat()),
  ]);

  let ownershipLoad: Promise<SpaceOwnership> | null = null;
  const ownership = () => (ownershipLoad ??= spaceOwnership(db, schoolId));

  // Memberships that count: active ones unlock spaces; a banned community
  // membership (see `communityRestrictionForAccount`) shuts the community's.
  const active = new Map<string, typeof membershipRows>();
  const banned = new Set<string>();
  for (const row of membershipRows) {
    if (!row.schoolAccountId) continue;
    if (row.status === "active") {
      const list = active.get(row.schoolAccountId) ?? [];
      list.push(row);
      active.set(row.schoolAccountId, list);
    }
    if (row.entityType === "community" && !row.isIncludedInPlan && row.status === "banned") {
      banned.add(row.schoolAccountId);
    }
  }

  if (active.size > 0) {
    const unlocks = await db
      .select()
      .from(schema.spaceUnlocks)
      .where(eq(schema.spaceUnlocks.schoolId, schoolId));
    if (unlocks.length > 0) {
      const planRows = await db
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
      for (const row of planRows) {
        const list = plansByUnlock.get(row.unlockId) ?? [];
        list.push(row.publicId);
        plansByUnlock.set(row.unlockId, list);
      }
      for (const [accountId, memberships] of active) {
        const unlocked = unlockedSpaceIds(memberships, unlocks, plansByUnlock);
        if (unlocked.size === 0) continue;
        const owners = await ownership();
        const learner = result.get(accountId)!;
        for (const id of unlocked) {
          if (!owners.isLive(id)) continue;
          // A ban or suspension shuts the community's spaces, including those
          // a product purchase opens; course discussions stay open.
          if (banned.has(accountId) && !owners.productSpaces.has(id)) continue;
          learner.add(id);
        }
      }
    }
  }

  const reaching = staffRows.flatMap((row) => {
    const reach = row.schoolAccountId ? staffReach(row) : null;
    return reach ? [{ schoolAccountId: row.schoolAccountId!, reach }] : [];
  });
  if (reaching.length > 0) {
    const [spaceRows, owners] = await Promise.all([
      db
        .select({ id: schema.spaces.id })
        .from(schema.spaces)
        .where(eq(schema.spaces.schoolId, schoolId)),
      ownership(),
    ]);
    const spaceIds = spaceRows.map((row) => row.id);
    for (const { schoolAccountId, reach } of reaching) {
      const target = result.get(schoolAccountId);
      if (!target) continue;
      for (const id of staffSpacesFrom(reach, spaceIds, owners)) target.add(id);
    }
  }
  return result;
}

/** The spaces one account's active memberships unlock, live or not. */
function unlockedSpaceIds(
  memberships: Array<{
    entityType: string;
    entityId: string;
    paymentPlanId: string | null;
    isIncludedInPlan: boolean;
  }>,
  unlocks: Array<typeof schema.spaceUnlocks.$inferSelect>,
  plansByUnlock: Map<string, string[]>,
): Set<string> {
  const ids = new Set<string>();
  for (const unlock of unlocks) {
    const planIds = plansByUnlock.get(unlock.id) ?? [];
    const match = memberships.some((membership) => {
      if (membership.entityType !== unlock.entityType) return false;
      if (membership.entityId !== unlock.entityId) return false;
      if (planIds.length === 0) return true;
      if (unlock.entityType === "product" && membership.isIncludedInPlan) {
        return false;
      }
      return Boolean(
        membership.paymentPlanId && planIds.includes(membership.paymentPlanId),
      );
    });
    if (match) ids.add(unlock.spaceId);
  }
  return ids;
}

/**
 * The rule for where a school account may start a post, given the spaces it
 * can access. Team members may post wherever their role reaches them. Anyone
 * else needs a moderator community membership in an admin-only space, and
 * may not post at all when their only access is a comment-only community
 * membership (plus memberships that membership's plan includes).
 */
export async function learnerPostingRule(
  db: AppDb,
  schoolId: string,
  schoolAccountId: string,
  authenticationMethod: SignInMethod,
): Promise<(space: { id: string; whoCanPost: "members" | "admin" }) => boolean> {
  const [memberships, staff] = await Promise.all([
    db
      .select()
      .from(schema.learnerMemberships)
      .where(
        and(
          eq(schema.learnerMemberships.schoolId, schoolId),
          eq(schema.learnerMemberships.schoolAccountId, schoolAccountId),
          eq(schema.learnerMemberships.status, "active"),
        ),
      ),
    staffSpaceIds(db, schoolId, schoolAccountId, authenticationMethod),
  ]);
  const communityMembership = memberships.find((row) => row.entityType === "community");
  const onlyComment =
    communityMembership?.role === "comment" &&
    memberships.every((row) => row.entityType === "community" || row.isIncludedInPlan);
  // A muted member posts in none of the community's spaces; course
  // discussions are not the community's.
  const productSpaces = (await communityRestrictionForAccount(db, schoolId, schoolAccountId))
    .muted
    ? (await spaceOwnership(db, schoolId)).productSpaces
    : null;
  return (space) =>
    (!productSpaces || productSpaces.has(space.id)) &&
    (staff.has(space.id) ||
      (space.whoCanPost === "admin" ? communityMembership?.role === "moderate" : !onlyComment));
}

/** The accessible spaces a school account may start a post in. */
export async function postableSpaceIds(
  db: AppDb,
  schoolId: string,
  schoolAccountId: string,
  authenticationMethod: SignInMethod,
): Promise<Set<string>> {
  const accessible = await accessibleSpaceIds(db, schoolId, schoolAccountId, authenticationMethod);
  if (accessible.size === 0) return accessible;
  const [rows, mayPost] = await Promise.all([
    db
      .select({ id: schema.spaces.id, whoCanPost: schema.spaces.whoCanPost })
      .from(schema.spaces)
      .where(
        and(eq(schema.spaces.schoolId, schoolId), inArray(schema.spaces.id, [...accessible])),
      ),
    learnerPostingRule(db, schoolId, schoolAccountId, authenticationMethod),
  ]);
  return new Set(rows.filter(mayPost).map((row) => row.id));
}

/**
 * The plans that would open each locked space, for a member on a plan that
 * doesn't (issue #985). A space is listed only when it is the community's (a
 * course discussion is the course's to sell), the school lets it show while
 * locked, the member can't open it already, and some plan on sale opens it.
 * Unlocks through a product purchase have no plan to upgrade to, so they
 * don't list a space.
 */
export function lockedSpaceUpgrades(input: {
  communityPublicId: string;
  spaces: Array<{ id: string; showWhenLocked: boolean }>;
  accessible: Set<string>;
  productSpaces: { has(id: string): boolean };
  unlocks: Array<{
    spaceId: string;
    entityType: "community" | "product";
    entityId: string | null;
    planIds: string[];
  }>;
  /** Public ids of the community's plans on sale now. */
  onSalePlanIds: Set<string>;
}): Map<string, string[]> {
  const upgrades = new Map<string, string[]>();
  for (const space of input.spaces) {
    if (!space.showWhenLocked) continue;
    if (input.accessible.has(space.id)) continue;
    if (input.productSpaces.has(space.id)) continue;
    const planIds = new Set<string>();
    for (const unlock of input.unlocks) {
      if (unlock.spaceId !== space.id) continue;
      if (unlock.entityType !== "community") continue;
      if (unlock.entityId !== input.communityPublicId) continue;
      for (const planId of unlock.planIds) {
        if (input.onSalePlanIds.has(planId)) planIds.add(planId);
      }
    }
    if (planIds.size > 0) upgrades.set(space.id, [...planIds]);
  }
  return upgrades;
}

/**
 * The community spaces an active member can see but not open, with the plans
 * that would open them (see `lockedSpaceUpgrades`). Null for anyone who isn't
 * an active member of the school's launched community; a banned or suspended
 * member's membership isn't active.
 */
export async function lockedSpacesFor(
  db: AppDb,
  schoolId: string,
  schoolAccountId: string,
  accessible: Set<string>,
): Promise<{
  communityPublicId: string;
  spaces: Array<typeof schema.spaces.$inferSelect & { upgradePlanIds: string[] }>;
} | null> {
  const [community] = await db
    .select({ publicId: schema.communities.publicId })
    .from(schema.communities)
    .where(
      and(
        eq(schema.communities.schoolId, schoolId),
        isNull(schema.communities.deletedAt),
        eq(schema.communities.enabled, true),
      ),
    )
    .limit(1);
  if (!community) return null;
  const [membership] = await db
    .select({ id: schema.learnerMemberships.id })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, schoolId),
        eq(schema.learnerMemberships.schoolAccountId, schoolAccountId),
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.entityId, community.publicId),
        eq(schema.learnerMemberships.status, "active"),
      ),
    )
    .limit(1);
  if (!membership) return null;
  const [spaces, unlockRows, planRows, plans, ownership] = await Promise.all([
    db.select().from(schema.spaces).where(eq(schema.spaces.schoolId, schoolId)),
    db.select().from(schema.spaceUnlocks).where(eq(schema.spaceUnlocks.schoolId, schoolId)),
    db
      .select({
        unlockId: schema.spaceUnlockPlans.unlockId,
        publicId: schema.storefrontPlans.publicId,
      })
      .from(schema.spaceUnlockPlans)
      .innerJoin(
        schema.storefrontPlans,
        eq(schema.storefrontPlans.id, schema.spaceUnlockPlans.paymentPlanId),
      )
      .where(eq(schema.storefrontPlans.schoolId, schoolId)),
    db
      .select({ publicId: schema.storefrontPlans.publicId })
      .from(schema.storefrontPlans)
      .where(
        and(
          eq(schema.storefrontPlans.schoolId, schoolId),
          eq(schema.storefrontPlans.entityType, "community"),
          eq(schema.storefrontPlans.entityId, community.publicId),
          eq(schema.storefrontPlans.status, "active"),
        ),
      ),
    spaceOwnership(db, schoolId),
  ]);
  const plansByUnlock = new Map<string, string[]>();
  for (const row of planRows) {
    const list = plansByUnlock.get(row.unlockId) ?? [];
    list.push(row.publicId);
    plansByUnlock.set(row.unlockId, list);
  }
  const upgrades = lockedSpaceUpgrades({
    communityPublicId: community.publicId,
    spaces,
    accessible,
    productSpaces: ownership.productSpaces,
    unlocks: unlockRows.map((row) => ({
      spaceId: row.spaceId,
      entityType: row.entityType,
      entityId: row.entityId,
      planIds: plansByUnlock.get(row.id) ?? [],
    })),
    onSalePlanIds: new Set(plans.map((row) => row.publicId)),
  });
  return {
    communityPublicId: community.publicId,
    spaces: spaces
      .filter((space) => upgrades.has(space.id))
      .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
      .map((space) => ({ ...space, upgradePlanIds: upgrades.get(space.id)! })),
  };
}
