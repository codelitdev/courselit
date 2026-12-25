/**
 * The community member directory and members' community profiles.
 *
 * Privacy rules (GDPR scope):
 * - The directory is off until the owner turns it on, per community.
 * - A member shows in it only after choosing to ("Show me in the member
 *   directory", off by default). The school's team shows whenever it is on.
 * - Only active members (rejected, pending, paused, expired or removed ones
 *   never) show, and only active members and the school's team can look.
 * - Entries carry only what the person put on their profile: never an email
 *   address, and a plan only as a filter, which members get only when the
 *   owner allows it.
 */
import { randomBytes } from "node:crypto";
import {
  type Clock,
  createPlatformError,
  type PlatformError,
  type PlatformRequestContext,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import type {
  CommunityProfileField,
  ProfileLink,
} from "@courselit/api-contract";
import {
  COMMUNITY_PROFILE_FIELD_VALUE_MAX,
  isProfileLinkUrl,
} from "@courselit/api-contract";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { parsePermissions, type CourseLitPermission } from "./permissions.js";
import type { SignInMethod } from "./sign-in-policy.js";
import { accessibleSpaceIds, spaceOwnership } from "./space-access.js";
import type { AppDb } from "./types.js";

type AdminContext = PlatformRequestContext<string, string, CourseLitPermission>;
type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

export type DirectoryViewer = {
  schoolId: string;
  /** The viewer's school account (internal id). */
  learnerId: string;
  authenticationMethod: SignInMethod;
};

export type CommunityProfileFieldInput = {
  id?: string;
  label: string;
  type: "text" | "select";
  options: string[];
};

export type CommunityDirectorySettingsDto = {
  communityId: string;
  enabled: boolean;
  membersCanFilterByPlan: boolean;
  profileFields: CommunityProfileField[];
};

export type CommunityDirectoryMemberDto = {
  id: string;
  name: string;
  imageUrl: string | null;
  headline: string;
  location: string;
  role: "member" | "moderator" | "owner";
  team: boolean;
  memberSince: string;
};

export type CommunityProfileFieldValueDto = { id: string; label: string; value: string };

export type CommunityMemberProfileDto = CommunityDirectoryMemberDto & {
  bio: string;
  links: ProfileLink[];
  customFields: CommunityProfileFieldValueDto[];
  recentPosts: Array<{
    id: string;
    title: string;
    spaceId: string | null;
    createdAt: string;
  }>;
};

export type LearnerCommunityProfileDto = {
  communityId: string;
  directoryEnabled: boolean;
  /** Whether points, the leaderboard, streaks and challenges are on (#993). */
  gamificationEnabled: boolean;
  showInDirectory: boolean;
  alwaysShown: boolean;
  fields: CommunityProfileField[];
  customFields: Record<string, string>;
};

export type AdminCommunityMemberProfileDto = {
  headline: string;
  location: string;
  bio: string;
  links: ProfileLink[];
  showInDirectory: boolean;
  customFields: CommunityProfileFieldValueDto[];
};

const RECENT_POSTS = 5;

function forbidden(): Result<never> {
  return { ok: false, error: createPlatformError("forbidden") };
}

function notFound(): Result<never> {
  return { ok: false, error: createPlatformError("not_found") };
}

function invalid(): Result<never> {
  return { ok: false, error: createPlatformError("validation_failed") };
}

// ---------------------------------------------------------------------------
// Profile fields and answers (pure, unit-tested)
// ---------------------------------------------------------------------------

function newFieldId(): string {
  return `fld_${randomBytes(6).toString("hex")}`;
}

/**
 * The community's profile fields from the owner's edit. A field keeps its id
 * (and so its members' answers) when the edit names it; a new field gets a
 * fresh id. Text fields carry no options.
 */
export function normalizeProfileFields(
  input: readonly CommunityProfileFieldInput[],
  existing: readonly CommunityProfileField[],
  makeId: () => string = newFieldId,
): CommunityProfileField[] {
  const known = new Set(existing.map((field) => field.id));
  return input.map((field) => ({
    id: field.id && known.has(field.id) ? field.id : makeId(),
    label: field.label.trim(),
    type: field.type,
    options: field.type === "select" ? field.options.map((option) => option.trim()) : [],
  }));
}

/**
 * Checks a member's answers against the community's fields. Answers to a
 * field that doesn't exist, a choice that isn't one of the field's options, or
 * an over-long answer are refused; blank answers are dropped.
 */
export function validateProfileFieldAnswers(
  fields: readonly CommunityProfileField[],
  answers: Readonly<Record<string, string>>,
): { ok: true; value: Record<string, string> } | { ok: false } {
  const byId = new Map(fields.map((field) => [field.id, field]));
  const value: Record<string, string> = {};
  for (const [id, raw] of Object.entries(answers)) {
    const field = byId.get(id);
    if (!field) return { ok: false };
    if (typeof raw !== "string") return { ok: false };
    const answer = raw.trim();
    if (!answer) continue;
    if (answer.length > COMMUNITY_PROFILE_FIELD_VALUE_MAX) return { ok: false };
    if (field.type === "select" && !field.options.includes(answer)) return { ok: false };
    value[id] = answer;
  }
  return { ok: true, value };
}

/**
 * A member's answers as a profile shows them: in the community's field
 * order, skipping removed fields, blank answers, and choices the owner has
 * since removed.
 */
export function profileFieldValues(
  fields: readonly CommunityProfileField[],
  answers: Readonly<Record<string, unknown>> | null | undefined,
): CommunityProfileFieldValueDto[] {
  if (!answers) return [];
  const values: CommunityProfileFieldValueDto[] = [];
  for (const field of fields) {
    const answer = answers[field.id];
    if (typeof answer !== "string" || !answer.trim()) continue;
    if (field.type === "select" && !field.options.includes(answer)) continue;
    values.push({ id: field.id, label: field.label, value: answer });
  }
  return values;
}

/** The stored links that are still safe to show: http(s) only. */
export function safeProfileLinks(value: unknown): ProfileLink[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const { label, url } = item as { label?: unknown; url?: unknown };
    if (typeof label !== "string" || typeof url !== "string") return [];
    if (!label.trim() || !isProfileLinkUrl(url)) return [];
    return [{ label, url }];
  });
}

function profileFieldsOf(row: { profileFields: unknown }): CommunityProfileField[] {
  return Array.isArray(row.profileFields)
    ? (row.profileFields as CommunityProfileField[])
    : [];
}

function escapeLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

function encodeCursor(name: string, id: string): string {
  return Buffer.from(JSON.stringify({ name, id }), "utf8").toString("base64url");
}

function decodeCursor(value: string | undefined): { name: string; id: string } | null {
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

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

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

type CommunityRow = typeof schema.communities.$inferSelect;

/**
 * Whether the school account is on the school's team with a say over the
 * community. An SSO session never carries team powers.
 */
export async function isCommunityTeam(
  db: AppDb,
  viewer: DirectoryViewer,
): Promise<boolean> {
  if (viewer.authenticationMethod === "sso") return false;
  const [staff] = await db
    .select({
      isOwner: schema.memberships.isOwner,
      permissions: schema.memberships.permissions,
    })
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.schoolId, viewer.schoolId),
        eq(schema.memberships.schoolAccountId, viewer.learnerId),
      ),
    )
    .limit(1);
  if (!staff) return false;
  return staff.isOwner || parsePermissions(staff.permissions).has("communities:read");
}

export async function activeCommunityMembership(
  db: AppDb,
  schoolId: string,
  community: CommunityRow,
  schoolAccountId: string,
) {
  const [row] = await db
    .select({ id: schema.learnerMemberships.id })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, schoolId),
        eq(schema.learnerMemberships.schoolAccountId, schoolAccountId),
        eq(schema.learnerMemberships.entityType, "community"),
        eq(schema.learnerMemberships.entityId, community.publicId),
        eq(schema.learnerMemberships.status, "active"),
        eq(schema.learnerMemberships.isIncludedInPlan, false),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * The community the learner may use the profile/directory features of: a
 * launched community where the viewer is an active member or on the team.
 */
async function communityForMember(
  db: AppDb,
  viewer: DirectoryViewer,
  communityId: string,
): Promise<Result<{ community: CommunityRow; team: boolean; member: boolean }>> {
  const community = await loadCommunity(db, viewer.schoolId, communityId);
  if (!community || !community.enabled) return notFound();
  const [team, membership] = await Promise.all([
    isCommunityTeam(db, viewer),
    activeCommunityMembership(db, viewer.schoolId, community, viewer.learnerId),
  ]);
  if (!team && !membership) return forbidden();
  return { ok: true, value: { community, team, member: Boolean(membership) } };
}

/**
 * The same, for reading other members. Someone who isn't a member gets the
 * answer they would get with the directory off, so it doesn't tell them more.
 */
async function communityForDirectory(
  db: AppDb,
  viewer: DirectoryViewer,
  communityId: string,
): ReturnType<typeof communityForMember> {
  const access = await communityForMember(db, viewer, communityId);
  return !access.ok && access.error.code === "forbidden" ? notFound() : access;
}

// ---------------------------------------------------------------------------
// Directory population
// ---------------------------------------------------------------------------

/**
 * Who shows in the directory: active, direct members of the community whose
 * account is active, and who opted in or are on the school's team. `includeSelf`
 * also lets the viewer see their own entry before opting in.
 */
function directoryConditions(
  schoolId: string,
  community: CommunityRow,
  includeSelf?: string,
): SQL[] {
  const shown = [
    eq(schema.communityMemberProfiles.showInDirectory, true),
    isNotNull(schema.memberships.id),
  ];
  if (includeSelf) shown.push(eq(schema.learnerMemberships.schoolAccountId, includeSelf));
  return [
    eq(schema.learnerMemberships.schoolId, schoolId),
    eq(schema.learnerMemberships.entityType, "community"),
    eq(schema.learnerMemberships.entityId, community.publicId),
    eq(schema.learnerMemberships.status, "active"),
    eq(schema.learnerMemberships.isIncludedInPlan, false),
    eq(schema.schoolAccounts.status, "active"),
    or(...shown)!,
  ];
}

function directoryQuery(db: AppDb, schoolId: string, community: CommunityRow) {
  return db
    .select({
      accountId: schema.schoolAccounts.id,
      publicId: schema.schoolAccounts.publicId,
      name: schema.schoolAccounts.displayName,
      avatar: schema.schoolAccounts.avatar,
      headline: schema.schoolAccounts.headline,
      location: schema.schoolAccounts.location,
      bio: schema.schoolAccounts.bio,
      links: schema.schoolAccounts.profileLinks,
      memberSince: schema.learnerMemberships.createdAt,
      role: schema.learnerMemberships.role,
      teamId: schema.memberships.id,
      isOwner: schema.memberships.isOwner,
      customFields: schema.communityMemberProfiles.customFields,
    })
    .from(schema.learnerMemberships)
    .innerJoin(
      schema.schoolAccounts,
      and(
        eq(schema.schoolAccounts.id, schema.learnerMemberships.schoolAccountId),
        eq(schema.schoolAccounts.schoolId, schoolId),
      ),
    )
    .leftJoin(
      schema.communityMemberProfiles,
      and(
        eq(schema.communityMemberProfiles.communityId, community.id),
        eq(
          schema.communityMemberProfiles.schoolAccountId,
          schema.learnerMemberships.schoolAccountId,
        ),
      ),
    )
    .leftJoin(
      schema.memberships,
      and(
        eq(schema.memberships.schoolId, schoolId),
        eq(schema.memberships.schoolAccountId, schema.learnerMemberships.schoolAccountId),
      ),
    );
}

type DirectoryRow = Awaited<ReturnType<ReturnType<typeof directoryQuery>["where"]>>[number];

/** The school's community (a school has at most one), unless deleted. */
export async function schoolCommunityRow(
  db: AppDb,
  schoolId: string,
): Promise<CommunityRow | null> {
  const [row] = await db
    .select()
    .from(schema.communities)
    .where(and(eq(schema.communities.schoolId, schoolId), isNull(schema.communities.deletedAt)))
    .limit(1);
  return row ?? null;
}

/**
 * Whether the viewer may browse the community's member directory: it is on,
 * the community is launched, and the viewer is an active member or on the team.
 */
export async function viewerSeesDirectory(
  db: AppDb,
  viewer: DirectoryViewer,
  community: CommunityRow,
): Promise<boolean> {
  if (!community.enabled || !community.directoryEnabled) return false;
  if (await isCommunityTeam(db, viewer)) return true;
  return Boolean(
    await activeCommunityMembership(db, viewer.schoolId, community, viewer.learnerId),
  );
}

/**
 * School account ids listed in the directory, as a subquery (for `inArray`).
 * Call only after `viewerSeesDirectory`.
 */
export function directoryListedAccountIds(
  db: AppDb,
  schoolId: string,
  community: CommunityRow,
) {
  return db
    .select({ id: schema.learnerMemberships.schoolAccountId })
    .from(schema.learnerMemberships)
    .innerJoin(
      schema.schoolAccounts,
      and(
        eq(schema.schoolAccounts.id, schema.learnerMemberships.schoolAccountId),
        eq(schema.schoolAccounts.schoolId, schoolId),
      ),
    )
    .leftJoin(
      schema.communityMemberProfiles,
      and(
        eq(schema.communityMemberProfiles.communityId, community.id),
        eq(
          schema.communityMemberProfiles.schoolAccountId,
          schema.learnerMemberships.schoolAccountId,
        ),
      ),
    )
    .leftJoin(
      schema.memberships,
      and(
        eq(schema.memberships.schoolId, schoolId),
        eq(schema.memberships.schoolAccountId, schema.learnerMemberships.schoolAccountId),
      ),
    )
    .where(and(...directoryConditions(schoolId, community)));
}

/**
 * Which of the given school accounts have a profile page the viewer may open
 * (see `getCommunityMemberProfile`): they show in a directory the viewer may
 * browse, or they are the viewer.
 */
export async function directoryProfilesVisibleTo(
  db: AppDb,
  viewer: DirectoryViewer,
  accountIds: readonly string[],
): Promise<Set<string>> {
  if (accountIds.length === 0) return new Set();
  const community = await schoolCommunityRow(db, viewer.schoolId);
  if (!community || !(await viewerSeesDirectory(db, viewer, community))) return new Set();
  const rows = await directoryQuery(db, viewer.schoolId, community)
    .where(
      and(
        ...directoryConditions(viewer.schoolId, community, viewer.learnerId),
        inArray(schema.schoolAccounts.id, [...accountIds]),
      ),
    );
  return new Set(rows.map((row) => row.accountId));
}

function directoryMemberDto(row: DirectoryRow): CommunityDirectoryMemberDto {
  const avatar = row.avatar as { url?: unknown } | null;
  return {
    id: row.publicId,
    name: row.name,
    imageUrl: typeof avatar?.url === "string" ? avatar.url : null,
    headline: row.headline,
    location: row.location,
    role: row.isOwner ? "owner" : row.role === "moderate" ? "moderator" : "member",
    team: Boolean(row.teamId),
    memberSince: serializeDate(row.memberSince),
  };
}

/** Community spaces (not course discussions) the viewer can open. */
async function viewerCommunitySpaces(db: AppDb, viewer: DirectoryViewer) {
  const [accessible, ownership] = await Promise.all([
    accessibleSpaceIds(db, viewer.schoolId, viewer.learnerId, viewer.authenticationMethod),
    spaceOwnership(db, viewer.schoolId),
  ]);
  const ids = [...accessible].filter((id) => !ownership.productSpaces.has(id));
  if (ids.length === 0) return [];
  return db
    .select({ id: schema.spaces.id, publicId: schema.spaces.publicId, name: schema.spaces.name })
    .from(schema.spaces)
    .where(and(eq(schema.spaces.schoolId, viewer.schoolId), inArray(schema.spaces.id, ids)))
    .orderBy(asc(schema.spaces.position), asc(schema.spaces.id));
}

/**
 * The spaces a member may filter the directory by: those unlocked for every
 * member of the community. A space unlocked only for some plans (or only
 * through a product) would reveal who is on those plans, so it is left out.
 */
async function spacesOpenToAllMembers<T extends { id: string }>(
  db: AppDb,
  schoolId: string,
  community: CommunityRow,
  spaces: T[],
): Promise<T[]> {
  if (spaces.length === 0) return spaces;
  const unlocks = await db
    .select({ id: schema.spaceUnlocks.id, spaceId: schema.spaceUnlocks.spaceId })
    .from(schema.spaceUnlocks)
    .where(
      and(
        eq(schema.spaceUnlocks.schoolId, schoolId),
        eq(schema.spaceUnlocks.entityType, "community"),
        eq(schema.spaceUnlocks.entityId, community.publicId),
        inArray(
          schema.spaceUnlocks.spaceId,
          spaces.map((space) => space.id),
        ),
      ),
    );
  if (unlocks.length === 0) return [];
  const restricted = new Set(
    (
      await db
        .select({ unlockId: schema.spaceUnlockPlans.unlockId })
        .from(schema.spaceUnlockPlans)
        .where(
          inArray(
            schema.spaceUnlockPlans.unlockId,
            unlocks.map((unlock) => unlock.id),
          ),
        )
    ).map((row) => row.unlockId),
  );
  const open = new Set(
    unlocks.filter((unlock) => !restricted.has(unlock.id)).map((unlock) => unlock.spaceId),
  );
  return spaces.filter((space) => open.has(space.id));
}

/**
 * School accounts that can open a community space, by the same rule as
 * `accessibleSpaceIds`: an active membership the space is unlocked for (on
 * one of its plans, when it names plans), or a team role that reaches the
 * community.
 */
export async function accountsWithSpaceAccess(
  db: AppDb,
  schoolId: string,
  spaceId: string,
): Promise<Set<string>> {
  const ids = new Set<string>();
  const unlocks = await db
    .select()
    .from(schema.spaceUnlocks)
    .where(
      and(eq(schema.spaceUnlocks.schoolId, schoolId), eq(schema.spaceUnlocks.spaceId, spaceId)),
    );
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
          unlocks.map((unlock) => unlock.id),
        ),
      );
    const memberships = await db
      .select({
        schoolAccountId: schema.learnerMemberships.schoolAccountId,
        entityType: schema.learnerMemberships.entityType,
        entityId: schema.learnerMemberships.entityId,
        paymentPlanId: schema.learnerMemberships.paymentPlanId,
        isIncludedInPlan: schema.learnerMemberships.isIncludedInPlan,
      })
      .from(schema.learnerMemberships)
      .where(
        and(
          eq(schema.learnerMemberships.schoolId, schoolId),
          eq(schema.learnerMemberships.status, "active"),
          inArray(
            schema.learnerMemberships.entityId,
            unlocks.map((unlock) => unlock.entityId),
          ),
        ),
      );
    for (const unlock of unlocks) {
      const planIds = planRows
        .filter((row) => row.unlockId === unlock.id)
        .map((row) => row.publicId);
      for (const membership of memberships) {
        if (membership.entityType !== unlock.entityType) continue;
        if (membership.entityId !== unlock.entityId) continue;
        if (planIds.length > 0) {
          if (unlock.entityType === "product" && membership.isIncludedInPlan) continue;
          if (!membership.paymentPlanId || !planIds.includes(membership.paymentPlanId)) {
            continue;
          }
        }
        ids.add(membership.schoolAccountId);
      }
    }
  }
  // The team reaches every community space through its role.
  const staff = await db
    .select({
      schoolAccountId: schema.memberships.schoolAccountId,
      isOwner: schema.memberships.isOwner,
      permissions: schema.memberships.permissions,
    })
    .from(schema.memberships)
    .where(eq(schema.memberships.schoolId, schoolId));
  for (const row of staff) {
    if (row.isOwner || parsePermissions(row.permissions).has("communities:moderate")) {
      ids.add(row.schoolAccountId);
    }
  }
  return ids;
}

async function communityPlans(db: AppDb, schoolId: string, community: CommunityRow) {
  return db
    .select({ id: schema.storefrontPlans.publicId, name: schema.storefrontPlans.name })
    .from(schema.storefrontPlans)
    .where(
      and(
        eq(schema.storefrontPlans.schoolId, schoolId),
        eq(schema.storefrontPlans.entityType, "community"),
        eq(schema.storefrontPlans.entityId, community.publicId),
        eq(schema.storefrontPlans.status, "active"),
      ),
    )
    .orderBy(asc(schema.storefrontPlans.name), asc(schema.storefrontPlans.id));
}

// ---------------------------------------------------------------------------
// Learner: directory and profiles
// ---------------------------------------------------------------------------

export async function listCommunityDirectory(
  db: AppDb,
  viewer: DirectoryViewer,
  communityId: string,
  options: {
    cursor?: string;
    limit: number;
    search?: string;
    spaceId?: string;
    planId?: string;
  },
): Promise<
  Result<{
    items: CommunityDirectoryMemberDto[];
    nextCursor: string | null;
    filters: {
      spaces: Array<{ id: string; name: string }>;
      plans: Array<{ id: string; name: string }>;
    };
  }>
> {
  const access = await communityForDirectory(db, viewer, communityId);
  if (!access.ok) return access;
  const { community, team } = access.value;
  if (!community.directoryEnabled) return notFound();

  const cursor = decodeCursor(options.cursor);
  if (options.cursor && !cursor) return invalid();

  const canFilterByPlan = team || community.directoryPlanFilter;
  const [spaces, plans] = await Promise.all([
    viewerCommunitySpaces(db, viewer).then((rows) =>
      team ? rows : spacesOpenToAllMembers(db, viewer.schoolId, community, rows),
    ),
    canFilterByPlan ? communityPlans(db, viewer.schoolId, community) : Promise.resolve([]),
  ]);

  const conditions = directoryConditions(viewer.schoolId, community);
  const search = options.search?.trim();
  if (search) {
    const term = `%${escapeLike(search)}%`;
    conditions.push(
      or(
        ilike(schema.schoolAccounts.displayName, term),
        ilike(schema.schoolAccounts.headline, term),
      )!,
    );
  }
  if (options.planId) {
    // Members can't filter by plan unless the owner allows it: a plan can
    // reveal what someone pays.
    if (!canFilterByPlan) return forbidden();
    if (!plans.some((plan) => plan.id === options.planId)) return invalid();
    conditions.push(eq(schema.learnerMemberships.paymentPlanId, options.planId));
  }
  if (options.spaceId) {
    const space = spaces.find((row) => row.publicId === options.spaceId);
    if (!space) return notFound();
    const allowed = await accountsWithSpaceAccess(db, viewer.schoolId, space.id);
    if (allowed.size === 0) {
      return {
        ok: true,
        value: {
          items: [],
          nextCursor: null,
          filters: {
            spaces: spaces.map((row) => ({ id: row.publicId, name: row.name })),
            plans,
          },
        },
      };
    }
    conditions.push(inArray(schema.learnerMemberships.schoolAccountId, [...allowed]));
  }
  if (cursor) {
    conditions.push(
      or(
        gt(schema.schoolAccounts.displayName, cursor.name),
        and(
          eq(schema.schoolAccounts.displayName, cursor.name),
          gt(schema.schoolAccounts.id, cursor.id),
        ),
      )!,
    );
  }
  const rows = await directoryQuery(db, viewer.schoolId, community)
    .where(and(...conditions))
    .orderBy(asc(schema.schoolAccounts.displayName), asc(schema.schoolAccounts.id))
    .limit(options.limit + 1);
  const page = rows.slice(0, options.limit);
  const last = page.at(-1);
  return {
    ok: true,
    value: {
      items: page.map(directoryMemberDto),
      nextCursor:
        rows.length > options.limit && last ? encodeCursor(last.name, last.accountId) : null,
      filters: {
        spaces: spaces.map((row) => ({ id: row.publicId, name: row.name })),
        plans,
      },
    },
  };
}

export async function getCommunityMemberProfile(
  db: AppDb,
  viewer: DirectoryViewer,
  communityId: string,
  memberId: string,
): Promise<Result<CommunityMemberProfileDto>> {
  const access = await communityForDirectory(db, viewer, communityId);
  if (!access.ok) return access;
  const { community } = access.value;
  if (!community.directoryEnabled) return notFound();

  const [row] = await directoryQuery(db, viewer.schoolId, community)
    .where(
      and(
        ...directoryConditions(viewer.schoolId, community, viewer.learnerId),
        eq(schema.schoolAccounts.publicId, memberId),
      ),
    )
    .limit(1);
  // Someone who isn't in the directory has no profile here, whether or not
  // they are a member: the response doesn't tell the two apart.
  if (!row) return notFound();

  const spaces = await viewerCommunitySpaces(db, viewer);
  const spacePublicIds = new Map(spaces.map((space) => [space.id, space.publicId]));
  const posts =
    spaces.length === 0
      ? []
      : await db
          .select({
            publicId: schema.communityPosts.publicId,
            title: schema.communityPosts.title,
            spaceId: schema.communityPosts.spaceId,
            createdAt: schema.communityPosts.createdAt,
          })
          .from(schema.communityPosts)
          .where(
            and(
              eq(schema.communityPosts.schoolId, viewer.schoolId),
              eq(schema.communityPosts.communityId, community.id),
              eq(schema.communityPosts.schoolAccountId, row.accountId),
              isNull(schema.communityPosts.deletedAt),
              inArray(
                schema.communityPosts.spaceId,
                spaces.map((space) => space.id),
              ),
            ),
          )
          .orderBy(desc(schema.communityPosts.createdAt), desc(schema.communityPosts.id))
          .limit(RECENT_POSTS);

  return {
    ok: true,
    value: {
      ...directoryMemberDto(row),
      bio: row.bio,
      links: safeProfileLinks(row.links),
      customFields: profileFieldValues(profileFieldsOf(community), row.customFields),
      recentPosts: posts.map((post) => ({
        id: post.publicId,
        title: post.title,
        spaceId: post.spaceId ? (spacePublicIds.get(post.spaceId) ?? null) : null,
        createdAt: serializeDate(post.createdAt),
      })),
    },
  };
}

async function ownProfileRow(
  db: AppDb,
  community: CommunityRow,
  schoolAccountId: string,
) {
  const [row] = await db
    .select()
    .from(schema.communityMemberProfiles)
    .where(
      and(
        eq(schema.communityMemberProfiles.communityId, community.id),
        eq(schema.communityMemberProfiles.schoolAccountId, schoolAccountId),
      ),
    )
    .limit(1);
  return row ?? null;
}

function learnerCommunityProfileDto(
  community: CommunityRow,
  team: boolean,
  row: typeof schema.communityMemberProfiles.$inferSelect | null,
): LearnerCommunityProfileDto {
  const fields = profileFieldsOf(community);
  const answers: Record<string, string> = {};
  for (const value of profileFieldValues(fields, row?.customFields)) {
    answers[value.id] = value.value;
  }
  return {
    communityId: community.publicId,
    directoryEnabled: community.directoryEnabled,
    gamificationEnabled: community.gamificationEnabled,
    showInDirectory: row?.showInDirectory ?? false,
    alwaysShown: team,
    fields,
    customFields: answers,
  };
}

export async function getLearnerCommunityProfile(
  db: AppDb,
  viewer: DirectoryViewer,
  communityId: string,
): Promise<Result<LearnerCommunityProfileDto>> {
  const access = await communityForMember(db, viewer, communityId);
  if (!access.ok) return access;
  const { community, team, member } = access.value;
  const row = await ownProfileRow(db, community, viewer.learnerId);
  // "Always shown" only applies to team members who belong to the community.
  return { ok: true, value: learnerCommunityProfileDto(community, team && member, row) };
}

export async function updateLearnerCommunityProfile(
  db: AppDb,
  viewer: DirectoryViewer & { learnerPublicId: string },
  communityId: string,
  input: { showInDirectory?: boolean; customFields?: Record<string, string> },
  clock: Clock,
  requestId: string,
): Promise<Result<LearnerCommunityProfileDto>> {
  const access = await communityForMember(db, viewer, communityId);
  if (!access.ok) return access;
  const { community, team, member } = access.value;
  let customFields: Record<string, string> | undefined;
  if (input.customFields !== undefined) {
    const checked = validateProfileFieldAnswers(
      profileFieldsOf(community),
      input.customFields,
    );
    if (!checked.ok) return invalid();
    customFields = checked.value;
  }
  const now = clock.now();
  const row = await db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(schema.communityMemberProfiles)
      .values({
        id: uuidv7(clock),
        schoolId: viewer.schoolId,
        communityId: community.id,
        schoolAccountId: viewer.learnerId,
        showInDirectory: input.showInDirectory ?? false,
        customFields: customFields ?? {},
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          schema.communityMemberProfiles.communityId,
          schema.communityMemberProfiles.schoolAccountId,
        ],
        set: {
          ...(input.showInDirectory !== undefined
            ? { showInDirectory: input.showInDirectory }
            : {}),
          ...(customFields !== undefined ? { customFields } : {}),
          updatedAt: now,
        },
      })
      .returning();
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: viewer.schoolId,
      actorId: viewer.learnerPublicId,
      action: "learner.community_profile_updated",
      resourceType: "community",
      resourceId: community.publicId,
      requestId,
      createdAt: now,
    });
    return saved!;
  });
  return { ok: true, value: learnerCommunityProfileDto(community, team && member, row) };
}

// ---------------------------------------------------------------------------
// Admin: settings and member profiles
// ---------------------------------------------------------------------------

function settingsDto(community: CommunityRow): CommunityDirectorySettingsDto {
  return {
    communityId: community.publicId,
    enabled: community.directoryEnabled,
    membersCanFilterByPlan: community.directoryPlanFilter,
    profileFields: profileFieldsOf(community),
  };
}

export async function getCommunityDirectorySettings(
  db: AppDb,
  context: AdminContext,
  communityId: string,
): Promise<Result<CommunityDirectorySettingsDto>> {
  if (!context.tenantId || !context.permissions.has("communities:read")) return forbidden();
  const community = await loadCommunity(db, context.tenantId, communityId);
  if (!community) return notFound();
  return { ok: true, value: settingsDto(community) };
}

export async function updateCommunityDirectorySettings(
  db: AppDb,
  context: AdminContext,
  communityId: string,
  input: {
    enabled?: boolean;
    membersCanFilterByPlan?: boolean;
    profileFields?: CommunityProfileFieldInput[];
  },
  clock: Clock,
): Promise<Result<CommunityDirectorySettingsDto>> {
  if (!context.tenantId || !context.permissions.has("communities:write")) return forbidden();
  const schoolId = context.tenantId;
  const community = await loadCommunity(db, schoolId, communityId);
  if (!community) return notFound();
  const now = clock.now();
  const updates: Partial<typeof schema.communities.$inferInsert> = { updatedAt: now };
  if (input.enabled !== undefined) updates.directoryEnabled = input.enabled;
  if (input.membersCanFilterByPlan !== undefined) {
    updates.directoryPlanFilter = input.membersCanFilterByPlan;
  }
  let removedFieldIds: string[] = [];
  if (input.profileFields !== undefined) {
    const next = normalizeProfileFields(input.profileFields, profileFieldsOf(community));
    const kept = new Set(next.map((field) => field.id));
    removedFieldIds = profileFieldsOf(community)
      .map((field) => field.id)
      .filter((id) => !kept.has(id));
    updates.profileFields = next;
  }
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(schema.communities)
      .set(updates)
      .where(
        and(eq(schema.communities.id, community.id), eq(schema.communities.schoolId, schoolId)),
      )
      .returning();
    if (removedFieldIds.length > 0) {
      // A removed field takes everyone's answers to it along.
      await tx
        .update(schema.communityMemberProfiles)
        .set({
          customFields: sql`${schema.communityMemberProfiles.customFields} - ${sql.join(
            removedFieldIds.map((id) => sql`${id}::text`),
            sql` - `,
          )}`,
          updatedAt: now,
        })
        .where(
          and(
            eq(schema.communityMemberProfiles.schoolId, schoolId),
            eq(schema.communityMemberProfiles.communityId, community.id),
          ),
        );
    }
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId,
      actorId: context.principalId,
      action: "community.directory_updated",
      resourceType: "community",
      resourceId: community.publicId,
      requestId: context.requestId,
      createdAt: now,
    });
    return row!;
  });
  return { ok: true, value: settingsDto(updated) };
}

/** Admin member list: each member's community profile, by school account id. */
export async function adminCommunityMemberProfiles(
  db: AppDb,
  schoolId: string,
  communityId: string,
  accountIds: readonly string[],
): Promise<Map<string, AdminCommunityMemberProfileDto>> {
  if (accountIds.length === 0) return new Map();
  const [community] = await db
    .select({ profileFields: schema.communities.profileFields })
    .from(schema.communities)
    .where(and(eq(schema.communities.id, communityId), eq(schema.communities.schoolId, schoolId)))
    .limit(1);
  const fields = community ? profileFieldsOf(community) : [];
  const rows = await db
    .select({
      accountId: schema.schoolAccounts.id,
      headline: schema.schoolAccounts.headline,
      location: schema.schoolAccounts.location,
      bio: schema.schoolAccounts.bio,
      links: schema.schoolAccounts.profileLinks,
      showInDirectory: schema.communityMemberProfiles.showInDirectory,
      customFields: schema.communityMemberProfiles.customFields,
    })
    .from(schema.schoolAccounts)
    .leftJoin(
      schema.communityMemberProfiles,
      and(
        eq(schema.communityMemberProfiles.communityId, communityId),
        eq(schema.communityMemberProfiles.schoolAccountId, schema.schoolAccounts.id),
      ),
    )
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, schoolId),
        inArray(schema.schoolAccounts.id, [...accountIds]),
      ),
    );
  return new Map(
    rows.map((row) => [
      row.accountId,
      {
        headline: row.headline,
        location: row.location,
        bio: row.bio,
        links: safeProfileLinks(row.links),
        showInDirectory: row.showInDirectory ?? false,
        customFields: profileFieldValues(fields, row.customFields),
      },
    ]),
  );
}
