import type { EventAudience } from "@courselit/api-contract";
import { and, eq, inArray, isNull } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { parsePermissions } from "./permissions.js";
import type { SignInMethod } from "./sign-in-policy.js";
import type { AppDb } from "./types.js";

/** Who an event is for, by public ids. */
export type EventAudienceRule = {
  audience: EventAudience;
  /** The product a product event is for. */
  productPublicId: string | null;
  /** The community plans a community event is limited to; empty is every member. */
  planPublicIds: readonly string[];
};

/** The parts of a learner membership that decide event access. */
export type EventAccessMembership = {
  entityType: "product" | "community";
  entityId: string;
  status: string;
  paymentPlanId: string | null;
};

/** What a school account reaches as a member of the school's team. */
export type EventStaffReach = { products: boolean; community: boolean };

export const NO_STAFF_REACH: EventStaffReach = { products: false, community: false };

export type EventAccessFacts = {
  /** Memberships of what is live now; see `liveMemberships`. */
  memberships: readonly EventAccessMembership[];
  staff: EventStaffReach;
  /** The school's community, whose members community events are for. */
  communityPublicId: string | null;
};

/**
 * Whether someone may attend an event: see it, RSVP, and get its join link.
 * A public event is for anyone. A product event is for learners with an
 * active membership of the product (bought, granted, or included in a plan).
 * A community event is for active members of the school's community, and
 * when plans are named, only members on one of them, as space unlocks work.
 * Neither is open to learners while the product or community is offline.
 * Team members reach the events of what they manage.
 */
export function canAttendEvent(
  rule: EventAudienceRule,
  facts: EventAccessFacts,
): boolean {
  if (rule.audience === "public") return true;
  if (rule.audience === "product") {
    if (facts.staff.products) return true;
    return facts.memberships.some(
      (membership) =>
        membership.status === "active" &&
        membership.entityType === "product" &&
        membership.entityId === rule.productPublicId,
    );
  }
  if (facts.staff.community) return true;
  if (!facts.communityPublicId) return false;
  return facts.memberships.some(
    (membership) =>
      membership.status === "active" &&
      membership.entityType === "community" &&
      membership.entityId === facts.communityPublicId &&
      (rule.planPublicIds.length === 0 ||
        (membership.paymentPlanId !== null &&
          rule.planPublicIds.includes(membership.paymentPlanId))),
  );
}

/**
 * Whether a team member may see (`read`) or manage (`write`) events for an
 * audience: product events follow products permissions, community events
 * community permissions, and public events either.
 */
export function canManageEventAudience(
  permissions: ReadonlySet<string>,
  audience: EventAudience,
  mode: "read" | "write",
): boolean {
  const products = permissions.has(`products:${mode}`);
  const community = permissions.has(`communities:${mode}`);
  if (audience === "product") return products;
  if (audience === "community") return community;
  return products || community;
}

/** The audiences a team member may see or manage events for. */
export function manageableEventAudiences(
  permissions: ReadonlySet<string>,
  mode: "read" | "write",
): EventAudience[] {
  return (["public", "community", "product"] as const).filter((audience) =>
    canManageEventAudience(permissions, audience, mode),
  );
}

/** The school's community (one per school), if it has one. */
export async function schoolCommunityPublicId(
  db: AppDb,
  schoolId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ publicId: schema.communities.publicId })
    .from(schema.communities)
    .where(
      and(
        eq(schema.communities.schoolId, schoolId),
        isNull(schema.communities.deletedAt),
      ),
    )
    .limit(1);
  return row?.publicId ?? null;
}

/**
 * The memberships that open events now: those of published products, and of
 * the community while it is live. Taking either offline closes its events to
 * learners; the memberships and RSVPs stay, so they reopen when it is live.
 */
export function liveMemberships<
  T extends Pick<EventAccessMembership, "entityType" | "entityId">,
>(
  memberships: readonly T[],
  live: { productPublicIds: ReadonlySet<string>; communityPublicIds: ReadonlySet<string> },
): T[] {
  return memberships.filter((membership) =>
    membership.entityType === "product"
      ? live.productPublicIds.has(membership.entityId)
      : live.communityPublicIds.has(membership.entityId),
  );
}

/** Which of the products and communities named by these memberships are live. */
async function liveEntities(
  db: AppDb,
  schoolId: string,
  memberships: readonly Pick<EventAccessMembership, "entityType" | "entityId">[],
) {
  const idsOf = (type: EventAccessMembership["entityType"]) => [
    ...new Set(
      memberships.filter((row) => row.entityType === type).map((row) => row.entityId),
    ),
  ];
  const productIds = idsOf("product");
  const communityIds = idsOf("community");
  const [products, communities] = await Promise.all([
    productIds.length === 0
      ? []
      : db
          .select({ publicId: schema.products.publicId })
          .from(schema.products)
          .where(
            and(
              eq(schema.products.schoolId, schoolId),
              eq(schema.products.status, "published"),
              inArray(schema.products.publicId, productIds),
            ),
          ),
    communityIds.length === 0
      ? []
      : db
          .select({ publicId: schema.communities.publicId })
          .from(schema.communities)
          .where(
            and(
              eq(schema.communities.schoolId, schoolId),
              eq(schema.communities.enabled, true),
              isNull(schema.communities.deletedAt),
              inArray(schema.communities.publicId, communityIds),
            ),
          ),
  ]);
  return {
    productPublicIds: new Set(products.map((row) => row.publicId)),
    communityPublicIds: new Set(communities.map((row) => row.publicId)),
  };
}

/**
 * What decides event access for some school accounts: their active learner
 * memberships of what is live and their team role. An SSO session never carries team powers,
 * so pass `ssoAccounts` for accounts signed in that way.
 */
export async function loadEventAccessFacts(
  db: AppDb,
  schoolId: string,
  schoolAccountIds: readonly string[],
  options: {
    ssoAccounts?: ReadonlySet<string>;
    communityPublicId?: string | null;
  } = {},
): Promise<Map<string, EventAccessFacts>> {
  const facts = new Map<string, EventAccessFacts>();
  if (schoolAccountIds.length === 0) return facts;
  const ids = [...new Set(schoolAccountIds)];
  const [memberships, staffRows, communityPublicId] = await Promise.all([
    db
      .select({
        schoolAccountId: schema.learnerMemberships.schoolAccountId,
        entityType: schema.learnerMemberships.entityType,
        entityId: schema.learnerMemberships.entityId,
        status: schema.learnerMemberships.status,
        paymentPlanId: schema.learnerMemberships.paymentPlanId,
      })
      .from(schema.learnerMemberships)
      .where(
        and(
          eq(schema.learnerMemberships.schoolId, schoolId),
          inArray(schema.learnerMemberships.schoolAccountId, ids),
          eq(schema.learnerMemberships.status, "active"),
        ),
      ),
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
          inArray(schema.memberships.schoolAccountId, ids),
        ),
      ),
    options.communityPublicId !== undefined
      ? Promise.resolve(options.communityPublicId)
      : schoolCommunityPublicId(db, schoolId),
  ]);
  for (const id of ids) {
    facts.set(id, { memberships: [], staff: NO_STAFF_REACH, communityPublicId });
  }
  const live = await liveEntities(db, schoolId, memberships);
  for (const row of liveMemberships(memberships, live)) {
    const entry = facts.get(row.schoolAccountId);
    if (entry) (entry.memberships as EventAccessMembership[]).push(row);
  }
  for (const row of staffRows) {
    const entry = facts.get(row.schoolAccountId);
    if (!entry || options.ssoAccounts?.has(row.schoolAccountId)) continue;
    const permissions = parsePermissions(row.permissions);
    entry.staff = {
      products: row.isOwner || permissions.has("products:read"),
      community: row.isOwner || permissions.has("communities:read"),
    };
  }
  return facts;
}

/** Event access facts for one signed-in viewer, or for nobody (a visitor). */
export async function viewerEventAccessFacts(
  db: AppDb,
  schoolId: string,
  viewer: { schoolAccountId: string; authenticationMethod: SignInMethod } | null,
): Promise<EventAccessFacts> {
  if (!viewer) {
    return {
      memberships: [],
      staff: NO_STAFF_REACH,
      communityPublicId: await schoolCommunityPublicId(db, schoolId),
    };
  }
  const facts = await loadEventAccessFacts(db, schoolId, [viewer.schoolAccountId], {
    ssoAccounts:
      viewer.authenticationMethod === "sso"
        ? new Set([viewer.schoolAccountId])
        : undefined,
  });
  return facts.get(viewer.schoolAccountId)!;
}
