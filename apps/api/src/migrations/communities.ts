import { readFileSync } from "node:fs";
import { type Clock, createPublicId, uuidv7 } from "@codelitdev/platform";
import { and, eq, inArray } from "drizzle-orm";
import { communityGifUrls, communityVideoUrls } from "../communities.js";
import { bumpPostActivity } from "../community-feed.js";
import * as schema from "../db/schema/index.js";
import { type AutoFollowMember, autoFollowCommunitySpaces } from "../space-auto-follow.js";
import { ensureCommunitySpace, sameSpaceName } from "../spaces.js";
import { majorToMinor } from "@courselit/api-contract/money";
import { parsePermissions } from "../permissions.js";
import type { AppDb } from "../types.js";
import { amountMinorForPlan } from "../storefront.js";
import { v0PlanPrice } from "./payment-plans.js";
import { markLearnerRegistered } from "./learners.js";
import { catalogV0Media, parseV0Media } from "./v0-media.js";
import { mappedInSchool } from "./scope.js";

const SOURCE_SYSTEM = "courselit-mongo";

type JsonRecord = Record<string, unknown>;
type Mode = "dry_run" | "apply";

export type LegacyCommunityExport = {
  communities: readonly unknown[];
  plans: readonly unknown[];
  memberships: readonly unknown[];
  posts: readonly unknown[];
  comments: readonly unknown[];
  reactions: readonly unknown[];
  subscribers: readonly unknown[];
  reports: readonly unknown[];
};

export type CommunityImportCounts = {
  seen: number;
  ready: number;
  imported: number;
  alreadyMapped: number;
  rejected: number;
  communitiesImported: number;
  plansImported: number;
  /** v0's internal plans: the free one it put the school's staff on. */
  internalPlansSkipped: number;
  /** v0 communities that became a space of the school's one community. */
  communitiesMerged: number;
  /** Merged communities' spaces opened only by their own plans. */
  spacesLocked: number;
  /** Merged communities' spaces only the school's staff can open. */
  spacesClosed: number;
  /** Merged communities' plans people can still get. */
  mergedPlansOnSale: number;
  /** v0 memberships of someone already a member of the merged community. */
  membershipsMerged: number;
  membershipsImported: number;
  postsImported: number;
  commentsImported: number;
  reactionsImported: number;
  subscribersImported: number;
  reportsImported: number;
};

export type CommunityImportRejection = {
  sourceCollection: string;
  sourceId: string | null;
  code:
    | "invalid_record"
    | "invalid_id"
    | "duplicate_source_id"
    | "school_mapping_missing"
    | "community_mapping_missing"
    | "community_conflict"
    | "creator_not_found"
    | "actor_not_found"
    | "learner_mapping_missing"
    | "post_mapping_missing"
    | "comment_mapping_missing"
    | "plan_mapping_missing"
    | "product_mapping_missing"
    | "invalid_name"
    | "invalid_status"
    | "invalid_role"
    | "invalid_type"
    | "invalid_amount"
    | "invalid_timestamps"
    | "media_requires_medialit"
    | "mapping_target_missing"
    | "source_reference_missing"
    | "duplicate_active_plan";
  details: Record<string, string | number | boolean | null>;
};

export type CommunityImportResult = {
  runId: string;
  sourceSystem: string;
  mode: Mode;
  status: "succeeded";
  counts: CommunityImportCounts;
  rejectionByCode: Record<string, number>;
  rejections: CommunityImportRejection[];
  warnings: Array<{
    sourceId: string;
    code: "communities_merged" | "space_access_lost" | "space_closed" | "moderator_role_reduced";
  }>;
};

type Mapping = typeof schema.migrationMappings.$inferSelect;
/** The v0 system a lookup reads, and the one school it's limited to, if any. */
type Source = { system: string; schoolId?: string };
type Identity = { schoolAccountId: string | null };

const COLLECTIONS = {
  communities: "communities",
  plans: "storefrontPlans",
  memberships: "communityMemberships",
  posts: "communityPosts",
  comments: "communityComments",
  reactions: "communityReactions",
  subscribers: "communityPostSubscribers",
  reports: "communityReports",
} as const;

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function idValue(value: unknown): string | null {
  const object = asRecord(value);
  if (object && typeof object.$oid === "string") return object.$oid.trim() || null;
  return stringValue(value);
}

function dateValue(value: unknown): Date | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  const object = asRecord(value);
  if (object?.$date !== undefined) return dateValue(object.$date);
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function dateOrDefault(value: unknown, fallback: Date): Date | null {
  return value === undefined ? fallback : dateValue(value);
}

function contentValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim());
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function numberValue(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

/** A major amount from main as an integer in the currency's minor unit. */
function amountMinor(value: unknown, currency: string): number | null {
  const number = numberValue(value);
  if (number === null) return null;
  return majorToMinor(number, currency);
}

/**
 * 1.0 has one community per school, at this address: its sales page is
 * /join and the header's Join button looks it up by it.
 */
const SCHOOL_COMMUNITY_SLUG = "community";

/** A deleted community's address: its own, kept clear of the live one's. */
function deletedCommunitySlug(value: unknown, name: string, sourceId: string): string {
  const slug = (stringValue(value) ?? name)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 150);
  return `${slug || SCHOOL_COMMUNITY_SLUG}-deleted-${sourceId}`.slice(0, 200);
}

function rejection(
  sourceCollection: string,
  sourceId: string | null,
  code: CommunityImportRejection["code"],
  details: CommunityImportRejection["details"] = {},
): CommunityImportRejection {
  return { sourceCollection, sourceId, code, details };
}

function sourceIdFor(record: JsonRecord | null, ...keys: string[]): string | null {
  if (!record) return null;
  for (const key of keys) {
    const value = idValue(record[key]);
    if (value) return value;
  }
  return null;
}

function persistableCounts(
  counts: CommunityImportCounts,
  rejectionByCode: Record<string, number>,
): Record<string, number> {
  return {
    ...counts,
    ...Object.fromEntries(
      Object.entries(rejectionByCode).map(([code, count]) => [`rejected_${code}`, count]),
    ),
  };
}

async function findMapping(
  db: AppDb,
  source: Source,
  sourceCollection: string,
  sourceId: string,
  targetTable: string,
): Promise<Mapping | null> {
  const rows = await db
    .select()
    .from(schema.migrationMappings)
    .where(
      and(
        eq(schema.migrationMappings.sourceSystem, source.system),
        eq(schema.migrationMappings.sourceCollection, sourceCollection),
        eq(schema.migrationMappings.sourceId, sourceId),
        eq(schema.migrationMappings.targetTable, targetTable),
        mappedInSchool(source.schoolId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function schoolCurrency(db: AppDb, schoolId: string): Promise<string> {
  const [school] = await db
    .select({ currency: schema.schools.currency })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  return (school?.currency ?? "USD").toUpperCase();
}

async function schoolFor(
  db: AppDb,
  source: Source,
  domainId: string | null,
): Promise<string | null> {
  if (!domainId) return null;
  const mapping = await findMapping(db, source, "domains", domainId, "schools");
  return mapping?.schoolId ?? null;
}

async function targetExists(
  db: AppDb,
  table: "media" | "communities" | "storefrontPlans" | "learnerMemberships" | "communityPosts" | "communityComments" | "communityReactions" | "communityPostSubscribers" | "communityReports",
  id: string,
): Promise<boolean> {
  const tableRef = schema[table];
  const rows = await db.select({ id: tableRef.id }).from(tableRef).where(eq(tableRef.id, id)).limit(1);
  return Boolean(rows[0]);
}

async function mappedTarget(
  db: AppDb,
  source: Source,
  sourceCollection: string,
  sourceId: string,
  targetTable: string,
): Promise<string | null> {
  const mapping = await findMapping(db, source, sourceCollection, sourceId, targetTable);
  if (!mapping) return null;
  return (await targetExists(db, targetTable as Parameters<typeof targetExists>[1], mapping.targetId))
    ? mapping.targetId
    : null;
}

async function resolveAdminAccount(
  db: AppDb,
  source: Source,
  sourceUserId: string | null,
  schoolId: string,
  fallbackToOwner = false,
): Promise<string | null> {
  let userId: string | null = null;
  if (sourceUserId) {
    const direct = await db
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(eq(schema.user.id, sourceUserId))
      .limit(1);
    if (direct[0]) userId = direct[0].id;
    else {
      const mapped = await findMapping(db, source, "users", sourceUserId, "user");
      if (mapped) {
        const exists = await db
          .select({ id: schema.user.id })
          .from(schema.user)
          .where(eq(schema.user.id, mapped.targetId))
          .limit(1);
        if (exists[0]) userId = exists[0].id;
      }
    }
  }
  if (userId) {
    const membership = await db
      .select({ schoolAccountId: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .innerJoin(
        schema.memberships,
        eq(schema.memberships.schoolAccountId, schema.schoolAccounts.id),
      )
      .where(and(eq(schema.schoolAccounts.schoolId, schoolId), eq(schema.schoolAccounts.userId, userId)))
      .limit(1);
    if (membership[0]?.schoolAccountId) return membership[0].schoolAccountId;
  }
  if (!fallbackToOwner) return null;
  const owner = await db
    .select({ schoolAccountId: schema.memberships.schoolAccountId })
    .from(schema.memberships)
    .where(and(eq(schema.memberships.schoolId, schoolId), eq(schema.memberships.isOwner, true)))
    .limit(1);
  return owner[0]?.schoolAccountId ?? null;
}

async function resolveAdminUserId(
  db: AppDb,
  source: Source,
  sourceUserId: string | null,
  schoolId: string,
  fallbackToOwner = false,
): Promise<string | null> {
  let userId: string | null = null;
  if (sourceUserId) {
    const direct = await db
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(eq(schema.user.id, sourceUserId))
      .limit(1);
    if (direct[0]) userId = direct[0].id;
    else {
      const mapped = await findMapping(db, source, "users", sourceUserId, "user");
      if (mapped) {
        const exists = await db
          .select({ id: schema.user.id })
          .from(schema.user)
          .where(eq(schema.user.id, mapped.targetId))
          .limit(1);
        if (exists[0]) userId = exists[0].id;
      }
    }
  }
  if (userId) {
    const membership = await db
      .select({ userId: schema.schoolAccounts.userId })
      .from(schema.schoolAccounts)
      .innerJoin(
        schema.memberships,
        eq(schema.memberships.schoolAccountId, schema.schoolAccounts.id),
      )
      .where(and(eq(schema.schoolAccounts.schoolId, schoolId), eq(schema.schoolAccounts.userId, userId)))
      .limit(1);
    if (membership[0]?.userId) return membership[0].userId;
  }
  if (!fallbackToOwner) return null;
  const owner = await db
    .select({ userId: schema.schoolAccounts.userId })
    .from(schema.schoolAccounts)
    .innerJoin(
      schema.memberships,
      eq(schema.memberships.schoolAccountId, schema.schoolAccounts.id),
    )
    .where(and(eq(schema.schoolAccounts.schoolId, schoolId), eq(schema.memberships.isOwner, true)))
    .limit(1);
  return owner[0]?.userId ?? null;
}

async function resolveLearner(
  db: AppDb,
  source: Source,
  sourceUserId: string | null,
  schoolId: string,
): Promise<string | null> {
  if (!sourceUserId) return null;
  if (isUuid(sourceUserId)) {
    const direct = await db
      .select({ id: schema.schoolAccounts.id })
      .from(schema.schoolAccounts)
      .where(and(eq(schema.schoolAccounts.id, sourceUserId), eq(schema.schoolAccounts.schoolId, schoolId)))
      .limit(1);
    if (direct[0]) return direct[0].id;
  }
  const mapping = (await findMapping(db, source, "users", sourceUserId, "school_accounts"))
    ?? (await findMapping(db, source, "users", sourceUserId, "learners"));
  if (!mapping) return null;
  const mapped = await db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(and(eq(schema.schoolAccounts.id, mapping.targetId), eq(schema.schoolAccounts.schoolId, schoolId)))
    .limit(1);
  return mapped[0]?.id ?? null;
}

async function resolveIdentity(
  db: AppDb,
  source: Source,
  record: JsonRecord,
  schoolId: string,
): Promise<Identity> {
  const sourceUserId = sourceIdFor(record, "userId", "authorId", "reporterId", "actorId");
  const kind = stringValue(record.userKind ?? record.authorKind ?? record.reporterKind);
  if (kind === "admin" || record.isAdmin === true) {
    return { schoolAccountId: await resolveAdminAccount(db, source, sourceUserId, schoolId, false) };
  }
  if (kind === "learner") {
    return { schoolAccountId: await resolveLearner(db, source, sourceUserId, schoolId) };
  }
  const adminAccountId = await resolveAdminAccount(db, source, sourceUserId, schoolId, false);
  if (adminAccountId) return { schoolAccountId: adminAccountId };
  return { schoolAccountId: await resolveLearner(db, source, sourceUserId, schoolId) };
}

function hasIdentity(identity: Identity): boolean {
  return Boolean(identity.schoolAccountId);
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function addMapping(
  db: AppDb,
  input: {
    clock: Clock;
    runId: string;
    sourceSystem: string;
    sourceCollection: string;
    sourceId: string;
    targetTable: string;
    targetId: string;
    schoolId: string;
  },
) {
  await db.insert(schema.migrationMappings).values({
    id: uuidv7(input.clock),
    sourceSystem: input.sourceSystem,
    sourceCollection: input.sourceCollection,
    sourceId: input.sourceId,
    targetTable: input.targetTable,
    targetId: input.targetId,
    schoolId: input.schoolId,
    runId: input.runId,
    createdAt: input.clock.now(),
  });
}

function normalizeStatus(value: unknown): "active" | "payment_failed" | "expired" | "pending" | "rejected" | "paused" | null {
  const status = stringValue(value)?.toLowerCase();
  if (!status) return "active";
  if (status === "approved") return "active";
  if (status === "cancelled" || status === "canceled" || status === "inactive") return "expired";
  return ["active", "payment_failed", "expired", "pending", "rejected", "paused"].includes(status)
    ? (status as "active" | "payment_failed" | "expired" | "pending" | "rejected" | "paused")
    : null;
}

/** v0's community roles, which 1.0 keeps: `comment`, `post` and `moderate`. */
function normalizeRole(value: unknown): "comment" | "post" | "moderate" | "member" | null {
  const role = stringValue(value)?.toLowerCase();
  if (role === "comment" || role === "post" || role === "moderate") return role;
  if (!role || role === "user" || role === "member") return "member";
  if (role === "admin" || role === "owner" || role === "moderator") return "moderate";
  return null;
}

const ROLE_RANK: Record<"comment" | "post" | "moderate", number> = { comment: 0, post: 1, moderate: 2 };

/** A space name no other in `taken` has: "Cohort", then "Cohort (2)". */
function uniqueSpaceName(rawName: string, taken: readonly string[]): string {
  const name = rawName.trim().replace(/\s+/g, " ").slice(0, 100) || "General";
  let candidate = name;
  for (let number = 2; taken.some((other) => sameSpaceName(other, candidate)); number += 1) {
    const suffix = ` (${number})`;
    candidate = `${name.slice(0, 100 - suffix.length).trimEnd()}${suffix}`;
  }
  return candidate;
}

/**
 * 1.0 has one live community per school; v0 could have several. A school's
 * live communities merge into its oldest enabled one: each becomes a space of
 * it, named after the v0 community. In v0, joining one community didn't open
 * another, which matters when one charges or approves its members: such a
 * community (`locked`) has its space opened only by its own plans. One
 * learners couldn't use at all (`closed`) keeps its space for the staff.
 *
 * With paid plans in the school, every merged community's plans stay on sale
 * (`onSale`) so its space can still be bought. A community that approved its
 * members (`byApproval`) doesn't offer its free plans, which would let people
 * in without that.
 */
function planCommunityMerge(data: LegacyCommunityExport): {
  into: Map<string, string>;
  spaceName: Map<string, string>;
  locked: Set<string>;
  closed: Set<string>;
  onSale: Set<string>;
  byApproval: Set<string>;
} {
  const into = new Map<string, string>();
  const spaceName = new Map<string, string>();
  const locked = new Set<string>();
  const closed = new Set<string>();
  const onSale = new Set<string>();
  const byApproval = new Set<string>();
  const bySchool = new Map<
    string,
    Array<{ id: string; name: string; enabled: boolean; approval: boolean; createdAt: number }>
  >();
  for (const raw of data.communities) {
    const record = asRecord(raw);
    const id = sourceIdFor(record, "communityId", "_id", "id");
    const domain = sourceIdFor(record, "domain", "domainId");
    if (!record || !id || !domain || record.deleted === true) continue;
    const created = normalizeTimestamps(record, new Date(8.64e15))?.createdAt.getTime() ?? 8.64e15;
    const list = bySchool.get(domain) ?? [];
    list.push({ id, name: stringValue(record.name) ?? "General", enabled: record.enabled !== false, approval: record.autoAcceptMembers === false, createdAt: created });
    bySchool.set(domain, list);
  }
  // The plans on sale in each community, free or not.
  const offered = new Map<string, Array<"free" | "paid">>();
  for (const raw of data.plans) {
    const plan = asRecord(raw);
    const entity = sourceIdFor(plan, "communityId", "entityId", "community");
    if (!plan || !entity || plan.archived === true || plan.internal === true) continue;
    const list = offered.get(entity) ?? [];
    list.push(normalizePlanKind(plan.kind ?? plan.type) === "free" ? "free" : "paid");
    offered.set(entity, list);
  }
  for (const list of bySchool.values()) {
    if (list.length < 2) continue;
    // The base is the oldest one learners could use.
    list.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    const [base, ...rest] = list;
    for (const community of rest) into.set(community.id, base!.id);
    const names: string[] = [];
    for (const { id, name } of list) {
      const unique = uniqueSpaceName(name, names);
      names.push(unique);
      spaceName.set(id, unique);
    }
    const charges = list.some(({ id }) => offered.get(id)?.includes("paid"));
    for (const { id, enabled, approval } of list) {
      if (!enabled && id !== base!.id) {
        closed.add(id);
        continue;
      }
      if (charges) onSale.add(id);
      if (approval) byApproval.add(id);
      const plans = offered.get(id) ?? [];
      if (approval || (plans.length > 0 && !plans.includes("free"))) locked.add(id);
    }
  }
  return { into, spaceName, locked, closed, onSale, byApproval };
}

function normalizePlanKind(value: unknown): "free" | "one_time" | "subscription" | "installment" | null {
  const kind = stringValue(value)?.toLowerCase();
  if (!kind || kind === "free") return "free";
  if (kind === "onetime" || kind === "one-time" || kind === "one_time") return "one_time";
  if (kind === "emi" || kind === "installment") return "installment";
  if (kind === "subscription" || kind === "recurring") return "subscription";
  return null;
}

function normalizeEntityType(value: unknown): "post" | "comment" | "reply" | null {
  const type = stringValue(value)?.toLowerCase();
  if (type === "post" || type === "comment" || type === "reply") return type;
  return null;
}

function normalizeTimestamps(record: JsonRecord, now: Date): { createdAt: Date; updatedAt: Date } | null {
  const createdAt = dateOrDefault(record.createdAt, now);
  const updatedAt = dateOrDefault(record.updatedAt, createdAt ?? now);
  return createdAt && updatedAt ? { createdAt, updatedAt } : null;
}

export function readLegacyCommunityExport(path: string): LegacyCommunityExport {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (Array.isArray(parsed)) {
    return {
      communities: parsed,
      plans: [],
      memberships: [],
      posts: [],
      comments: [],
      reactions: [],
      subscribers: [],
      reports: [],
    };
  }
  const object = asRecord(parsed);
  if (!object || !Array.isArray(object.communities)) {
    throw new Error("community_export_must_be_array_or_object_with_communities_array");
  }
  const arrays = ["plans", "memberships", "posts", "comments", "reactions", "subscribers", "reports"] as const;
  for (const name of arrays) {
    if (object[name] !== undefined && !Array.isArray(object[name])) {
      throw new Error(`community_export_${name}_must_be_array`);
    }
  }
  return {
    communities: object.communities as readonly unknown[],
    plans: (object.plans ?? []) as readonly unknown[],
    memberships: (object.memberships ?? []) as readonly unknown[],
    posts: (object.posts ?? []) as readonly unknown[],
    comments: (object.comments ?? []) as readonly unknown[],
    reactions: (object.reactions ?? []) as readonly unknown[],
    subscribers: (object.subscribers ?? []) as readonly unknown[],
    reports: (object.reports ?? []) as readonly unknown[],
  };
}

export async function importLegacyCommunities(
  db: AppDb,
  input: {
    exportData: LegacyCommunityExport;
    clock: Clock;
    mode?: Mode;
    sourceSystem?: string;
    /** Refer only to records imported into this school (see scope.ts). */
    schoolId?: string;
  },
): Promise<CommunityImportResult> {
  const now = input.clock.now();
  const mode = input.mode ?? "dry_run";
  const sourceSystem = input.sourceSystem ?? SOURCE_SYSTEM;
  const source: Source = { system: sourceSystem, schoolId: input.schoolId };
  const data = input.exportData;
  const allRecords = Object.values(data).reduce((sum, records) => sum + records.length, 0);
  const counts: CommunityImportCounts = {
    seen: allRecords,
    ready: 0,
    imported: 0,
    alreadyMapped: 0,
    rejected: 0,
    communitiesImported: 0,
    plansImported: 0,
    internalPlansSkipped: 0,
    communitiesMerged: 0,
    spacesLocked: 0,
    spacesClosed: 0,
    mergedPlansOnSale: 0,
    membershipsMerged: 0,
    membershipsImported: 0,
    postsImported: 0,
    commentsImported: 0,
    reactionsImported: 0,
    subscribersImported: 0,
    reportsImported: 0,
  };
  const rejectionByCode: Record<string, number> = {};
  const rejections: CommunityImportRejection[] = [];
  const runId = uuidv7(input.clock);
  const seen = new Set<string>();

  await db.insert(schema.migrationRuns).values({
    id: runId,
    sourceSystem,
    scope: "communities",
    mode,
    status: "running",
    counts: persistableCounts(counts, rejectionByCode),
    startedAt: now,
  });

  const addRejection = (item: CommunityImportRejection) => {
    rejections.push(item);
    counts.rejected += 1;
    rejectionByCode[item.code] = (rejectionByCode[item.code] ?? 0) + 1;
  };

  const mappedOrReject = async (
    collection: string,
    sourceId: string,
    targetTable: Parameters<typeof targetExists>[1],
  ): Promise<string | null> => {
    const targetId = await mappedTarget(db, source, collection, sourceId, targetTable);
    if (!targetId) {
      addRejection(rejection(collection, sourceId, "source_reference_missing", { targetTable }));
      return null;
    }
    return targetId;
  };

  const mappingStatus = async (
    collection: string,
    sourceId: string,
    targetTable: Parameters<typeof targetExists>[1],
  ): Promise<boolean> => {
    const mapping = await findMapping(db, { system: sourceSystem }, collection, sourceId, targetTable);
    if (!mapping) return false;
    if (!(await targetExists(db, targetTable, mapping.targetId))) {
      addRejection(rejection(collection, sourceId, "mapping_target_missing", { targetId: mapping.targetId }));
      return true;
    }
    counts.alreadyMapped += 1;
    return true;
  };

  const warnings: CommunityImportResult["warnings"] = [];
  const merge = planCommunityMerge(data);
  /** The space each merged v0 community became. */
  const mergedSpaces = new Map<string, string>();
  const addReady = () => {
    counts.ready += 1;
    return mode === "apply";
  };

  const schoolGroups = new Map<string, string>();
  /** A v0 school's files are in the MediaLit group named after its subdomain. */
  const mediaLitGroupOf = async (schoolId: string) => {
    if (!schoolGroups.has(schoolId)) {
      const [school] = await db.select({ subdomain: schema.schools.subdomain }).from(schema.schools).where(eq(schema.schools.id, schoolId)).limit(1);
      schoolGroups.set(schoolId, school?.subdomain ?? "");
    }
    return schoolGroups.get(schoolId)!;
  };
  const communityMedia = async (
    record: JsonRecord,
    resourcePublicId: string,
    schoolId: string,
  ): Promise<Array<{ mediaId: string; sourceId: string }> | null> => {
    if (record.media === undefined) return [];
    if (!Array.isArray(record.media)) {
      addRejection(rejection("media", resourcePublicId, "media_requires_medialit", { reason: "media_not_an_array" }));
      return null;
    }
    const refs: Array<{ mediaId: string; sourceId: string }> = [];
    for (const item of record.media) {
      // GIFs and YouTube videos are external links kept on the post (see
      // `legacyGifUrls` and `legacyVideoUrls`), not media.
      const linkType = asRecord(item)?.type;
      if (linkType === "gif" || linkType === "youtube") continue;
      // v0 keeps a post's file as `{ type, title, media: <the file> }`. The
      // file joins the school's catalog like a course's files do.
      const file = parseV0Media(asRecord(item)?.media);
      if (file) {
        if (mode !== "apply") {
          refs.push({ mediaId: "", sourceId: file.mediaLitId });
          continue;
        }
        const row = await catalogV0Media(db, { schoolId, group: await mediaLitGroupOf(schoolId), media: file, createdBy: null, clock: input.clock });
        refs.push({ mediaId: row.id, sourceId: file.mediaLitId });
        continue;
      }
      const sourceId = idValue(item) ?? sourceIdFor(asRecord(item), "mediaId", "_id", "id");
      if (!sourceId) {
        addRejection(rejection("media", resourcePublicId, "media_requires_medialit", { reason: "media_id_missing" }));
        return null;
      }
      const mediaId = await mappedTarget(db, source, "media", sourceId, "media");
      if (!mediaId) {
        addRejection(rejection("media", sourceId, "media_requires_medialit", { resourcePublicId }));
        return null;
      }
      const media = await db
        .select({ id: schema.media.id })
        .from(schema.media)
        .where(and(eq(schema.media.id, mediaId), eq(schema.media.schoolId, schoolId)))
        .limit(1);
      if (!media[0]) {
        addRejection(rejection("media", sourceId, "media_requires_medialit", { resourcePublicId, reason: "catalog_school_mismatch" }));
        return null;
      }
      refs.push({ mediaId, sourceId });
    }
    return refs;
  };

  /** Legacy posts store picked GIFs as `{ type: "gif", url }` media items. */
  const legacyGifUrls = (record: JsonRecord) =>
    communityGifUrls(
      Array.isArray(record.media)
        ? record.media.flatMap((item) => {
            const media = asRecord(item);
            return media?.type === "gif" ? [media.url] : [];
          })
        : [],
    );

  /** Legacy posts store YouTube videos as `{ type: "youtube", url }` media items. */
  const legacyVideoUrls = (record: JsonRecord) =>
    communityVideoUrls(
      Array.isArray(record.media)
        ? record.media.flatMap((item) => {
            const media = asRecord(item);
            return media?.type === "youtube" ? [media.url] : [];
          })
        : [],
    );

  const persistCommunityMedia = async (
    refs: Array<{ mediaId: string; sourceId: string }>,
    resourceInternalId: string,
    resourcePublicId: string,
    schoolId: string,
  ) => {
    if (mode !== "apply") return;
    for (const ref of refs) {
      await db.insert(schema.mediaReferences).values({
        id: uuidv7(input.clock),
        schoolId,
        mediaId: ref.mediaId,
        resourceType: "community_content",
        resourceInternalId,
        resourcePublicId,
        parentResourceInternalId: null,
        parentResourcePublicId: null,
        createdAt: now,
        updatedAt: now,
      });
    }
  };

  try {
    // A merged community needs its base imported first.
    const orderedCommunities = [...data.communities].sort(
      (a, b) =>
        Number(merge.into.has(sourceIdFor(asRecord(a), "communityId", "_id", "id") ?? "")) -
        Number(merge.into.has(sourceIdFor(asRecord(b), "communityId", "_id", "id") ?? "")),
    );
    for (const raw of orderedCommunities) {
      const record = asRecord(raw);
      const sourceId = sourceIdFor(record, "communityId", "_id", "id");
      if (!record || !sourceId) {
        addRejection(rejection(COLLECTIONS.communities, sourceId, record ? "invalid_id" : "invalid_record"));
        continue;
      }
      const duplicateKey = `${COLLECTIONS.communities}:${sourceId}`;
      if (seen.has(duplicateKey)) {
        addRejection(rejection(COLLECTIONS.communities, sourceId, "duplicate_source_id"));
        continue;
      }
      seen.add(duplicateKey);
      if (await mappingStatus(COLLECTIONS.communities, sourceId, "communities")) continue;
      const name = stringValue(record.name);
      const schoolId = await schoolFor(db, source, sourceIdFor(record, "domain", "domainId"));
      if (!schoolId) {
        addRejection(rejection(COLLECTIONS.communities, sourceId, "school_mapping_missing"));
        continue;
      }
      const baseSourceId = merge.into.get(sourceId);
      if (baseSourceId) {
        // 1.0 has one community per school: this one becomes a space of it.
        if (!addReady()) continue;
        const base = await findMapping(db, source, COLLECTIONS.communities, baseSourceId, "communities");
        if (!base) {
          addRejection(rejection(COLLECTIONS.communities, sourceId, "community_mapping_missing"));
          continue;
        }
        await addMapping(db, { clock: input.clock, runId, sourceSystem, sourceCollection: COLLECTIONS.communities, sourceId, targetTable: "communities", targetId: base.targetId, schoolId });
        mergedSpaces.set(sourceId, await ensureCommunitySpace(db, schoolId, baseSourceId, merge.spaceName.get(sourceId)!, input.clock, { open: !merge.closed.has(sourceId) }));
        warnings.push({ sourceId, code: "communities_merged" });
        if (merge.closed.has(sourceId)) {
          warnings.push({ sourceId, code: "space_closed" });
          counts.spacesClosed += 1;
        }
        counts.imported += 1;
        counts.communitiesMerged += 1;
        continue;
      }
      if (!name) {
        addRejection(rejection(COLLECTIONS.communities, sourceId, "invalid_name"));
        continue;
      }
      const timestamps = normalizeTimestamps(record, now);
      // v0 never recorded who made a community, so the owner is named.
      const creatorId = await resolveAdminUserId(db, source, sourceIdFor(record, "creatorId", "createdBy"), schoolId, true);
      if (!timestamps) {
        addRejection(rejection(COLLECTIONS.communities, sourceId, "invalid_timestamps"));
        continue;
      }
      if (!creatorId) {
        addRejection(rejection(COLLECTIONS.communities, sourceId, "creator_not_found"));
        continue;
      }
      const deleted = record.deleted === true;
      const slug = deleted ? deletedCommunitySlug(record.slug, name, sourceId) : SCHOOL_COMMUNITY_SLUG;
      const existing = await db.select({ id: schema.communities.id }).from(schema.communities).where(and(eq(schema.communities.schoolId, schoolId), eq(schema.communities.slug, slug))).limit(1);
      if (existing[0]) {
        addRejection(rejection(COLLECTIONS.communities, sourceId, "community_conflict", { slug }));
        continue;
      }
      if (!addReady()) continue;
      const targetId = uuidv7(input.clock);
      await db.insert(schema.communities).values({
        id: targetId,
        publicId: sourceId,
        schoolId,
        name,
        slug,
        description: contentValue(record.description),
        banner: contentValue(record.banner),
        autoAcceptMembers: booleanValue(record.autoAcceptMembers, true),
        joiningReasonText: stringValue(record.joiningReasonText) ?? "",
        // Whether learners could use it on v0.
        enabled: booleanValue(record.enabled, false),
        deletedAt: deleted ? timestamps.updatedAt : null,
        createdBy: creatorId,
        createdAt: timestamps.createdAt,
        updatedAt: timestamps.updatedAt,
      });
      await addMapping(db, { clock: input.clock, runId, sourceSystem, sourceCollection: COLLECTIONS.communities, sourceId, targetTable: "communities", targetId, schoolId });
      // Main's discussion categories become spaces open to the community's
      // members. When communities merge, each becomes one space instead.
      const categories = stringArray(record.categories);
      const mergedName = merge.spaceName.get(sourceId);
      for (const category of deleted ? [] : mergedName ? [mergedName] : categories.length > 0 ? categories : ["General"]) {
        const spaceId = await ensureCommunitySpace(db, schoolId, sourceId, category, input.clock);
        if (mergedName) mergedSpaces.set(sourceId, spaceId);
      }
      counts.imported += 1;
      counts.communitiesImported += 1;
    }

    const communityDefaultPlans = new Map(
      data.communities.flatMap((raw) => {
        const record = asRecord(raw);
        const id = sourceIdFor(record, "communityId", "_id", "id");
        return record && id ? [[id, record.defaultPaymentPlan] as const] : [];
      }),
    );
    const internalPlans = new Set<string>();
    /** The v0 community each imported plan belongs to. */
    const planCommunities = new Map<string, { communitySourceId: string; targetId: string; free: boolean }>();
    for (const raw of data.plans) {
      const record = asRecord(raw);
      const sourceId = sourceIdFor(record, "planId", "_id", "id");
      if (!record || !sourceId) {
        addRejection(rejection(COLLECTIONS.plans, sourceId, record ? "invalid_id" : "invalid_record"));
        continue;
      }
      const duplicateKey = `${COLLECTIONS.plans}:${sourceId}`;
      if (seen.has(duplicateKey)) {
        addRejection(rejection(COLLECTIONS.plans, sourceId, "duplicate_source_id"));
        continue;
      }
      seen.add(duplicateKey);
      // v0 put the school's staff on an internal free plan, which belongs to
      // no community. 1.0 has none: such a membership has no plan.
      if (record.internal === true) {
        internalPlans.add(sourceId);
        counts.internalPlansSkipped += 1;
        continue;
      }
      if (await mappingStatus(COLLECTIONS.plans, sourceId, "storefrontPlans")) continue;
      const communitySourceId = sourceIdFor(record, "communityId", "entityId", "community");
      if (!communitySourceId) {
        addRejection(rejection(COLLECTIONS.plans, sourceId, "community_mapping_missing"));
        continue;
      }
      const communityId = await mappedOrReject(COLLECTIONS.communities, communitySourceId, "communities");
      if (!communityId) continue;
      const community = await db.select({ schoolId: schema.communities.schoolId, publicId: schema.communities.publicId }).from(schema.communities).where(eq(schema.communities.id, communityId)).limit(1);
      const communityRow = community[0];
      if (!communityRow) {
        addRejection(rejection(COLLECTIONS.plans, sourceId, "community_mapping_missing"));
        continue;
      }
      const name = stringValue(record.name);
      const kind = normalizePlanKind(record.kind ?? record.type);
      const timestamps = normalizeTimestamps(record, now);
      if (!name || name.length > 200) {
        addRejection(rejection(COLLECTIONS.plans, sourceId, "invalid_name"));
        continue;
      }
      if (!kind) {
        addRejection(rejection(COLLECTIONS.plans, sourceId, "invalid_type"));
        continue;
      }
      if (!timestamps) {
        addRejection(rejection(COLLECTIONS.plans, sourceId, "invalid_timestamps"));
        continue;
      }
      const creatorId = await resolveAdminUserId(db, source, sourceIdFor(record, "creatorId", "createdBy"), communityRow.schoolId, true);
      if (!creatorId) {
        addRejection(rejection(COLLECTIONS.plans, sourceId, "creator_not_found"));
        continue;
      }
      const oneTimeAmount = numberValue(record.oneTimeAmount);
      const emiAmount = numberValue(record.emiAmount);
      const subscriptionMonthlyAmount = numberValue(record.subscriptionMonthlyAmount);
      const subscriptionYearlyAmount = numberValue(record.subscriptionYearlyAmount);
      // v0 keeps a plan's price in the amount field its type uses.
      const v0Type = stringValue(record.type)?.toLowerCase();
      const v0Price =
        record.amountMinor === undefined && record.amount === undefined && record.price === undefined &&
        (v0Type === "free" || v0Type === "onetime" || v0Type === "emi" || v0Type === "subscription")
          ? v0PlanPrice(v0Type, record)
          : null;
      if (v0Price && !v0Price.ok) {
        addRejection(rejection(COLLECTIONS.plans, sourceId, v0Price.code === "invalid_installments" ? "invalid_amount" : v0Price.code));
        continue;
      }
      // The minor unit depends on the school's currency (JPY has none).
      const amount = v0Price?.ok && kind
        ? amountMinorForPlan(
            { kind, amountMinor: v0Price.amountMinor, ...v0Price.amounts, billingInterval: v0Price.billingInterval, installmentCount: v0Price.installmentCount },
            await schoolCurrency(db, communityRow.schoolId),
          )
        : record.amountMinor !== undefined ? numberValue(record.amountMinor) : amountMinor(record.amount ?? record.price, await schoolCurrency(db, communityRow.schoolId));
      if (amount === null && kind !== "free") {
        addRejection(rejection(COLLECTIONS.plans, sourceId, "invalid_amount"));
        continue;
      }
      const includedSourceIds = stringArray(record.includedProducts ?? record.includedCourses);
      const includedProducts: string[] = [];
      let includeFailure = false;
      for (const includedSourceId of includedSourceIds) {
        // v0 lists included courses by courseId, which is the product's
        // public ID here.
        const [product] = await db
          .select({ publicId: schema.products.publicId })
          .from(schema.products)
          .where(and(eq(schema.products.publicId, includedSourceId), eq(schema.products.schoolId, communityRow.schoolId)))
          .limit(1);
        if (!product) {
          addRejection(rejection(COLLECTIONS.plans, sourceId, "product_mapping_missing", { productId: includedSourceId }));
          includeFailure = true;
          break;
        }
        includedProducts.push(product.publicId);
      }
      if (includeFailure) continue;
      // A merged community's plans move with its members. Only the base
      // community's are still offered, unless the merge has paid plans: then
      // each community's plans still sell its space.
      const merged = merge.into.has(communitySourceId);
      const archived =
        record.archived === true ||
        stringValue(record.status)?.toLowerCase() === "archived" ||
        (merged &&
          (!merge.onSale.has(communitySourceId) ||
            (kind === "free" && merge.byApproval.has(communitySourceId))));
      // v0 names a community's default plan on the community. The merged
      // community's default is the base community's.
      const activeDefault =
        !archived &&
        !merge.into.has(communitySourceId) &&
        (booleanValue(record.isDefault ?? record.default, false) ||
          stringValue(communityDefaultPlans.get(communitySourceId)) === sourceId);
      if (activeDefault) {
        const existingDefault = await db.select({ id: schema.storefrontPlans.id }).from(schema.storefrontPlans).where(and(eq(schema.storefrontPlans.entityType, "community"), eq(schema.storefrontPlans.entityId, communityRow.publicId), eq(schema.storefrontPlans.status, "active"), eq(schema.storefrontPlans.isDefault, true))).limit(1);
        if (existingDefault[0]) {
          addRejection(rejection(COLLECTIONS.plans, sourceId, "duplicate_active_plan"));
          continue;
        }
      }
      if (!addReady()) continue;
      const targetId = uuidv7(input.clock);
      await db.insert(schema.storefrontPlans).values({
        id: targetId,
        publicId: sourceId,
        schoolId: communityRow.schoolId,
        entityType: "community",
        entityId: communityRow.publicId,
        name,
        description: stringValue(record.description) ?? "",
        includedProducts,
        // Main has no "all products" plans; its list is imported as is.
        includesAllProducts: false,
        providerProductId: stringValue(record.providerProductId),
        kind,
        ...(v0Price?.ok
          ? v0Price.amounts
          : {
              oneTimeAmount,
              emiAmount,
              emiTotalInstallments: numberValue(record.emiTotalInstallments),
              subscriptionMonthlyAmount,
              subscriptionYearlyAmount,
            }),
        amountMinor: amount ?? 0,
        billingInterval: v0Price?.ok ? v0Price.billingInterval : stringValue(record.billingInterval) === "year" ? "year" : stringValue(record.billingInterval) === "month" ? "month" : null,
        installmentCount: v0Price?.ok ? v0Price.installmentCount : numberValue(record.installmentCount),
        status: archived ? "archived" : "active",
        isDefault: activeDefault,
        createdBy: creatorId,
        createdAt: timestamps.createdAt,
        updatedAt: timestamps.updatedAt,
      });
      await addMapping(db, { clock: input.clock, runId, sourceSystem, sourceCollection: COLLECTIONS.plans, sourceId, targetTable: "storefrontPlans", targetId, schoolId: communityRow.schoolId });
      planCommunities.set(sourceId, { communitySourceId, targetId, free: kind === "free" });
      if (merged && !archived) counts.mergedPlansOnSale += 1;
      counts.imported += 1;
      counts.plansImported += 1;
    }

    // A merged community that charged or approved its members keeps its space
    // behind its own plans, archived ones included, so its members keep it.
    /** Locked v0 communities, by the unlock their plans open. */
    const lockedSpaces = new Map<string, { id: string; schoolId: string }>();
    for (const communitySourceId of merge.locked) {
      const spaceId = mergedSpaces.get(communitySourceId);
      const baseSourceId = merge.into.get(communitySourceId) ?? communitySourceId;
      if (!spaceId) continue;
      const planIds = [...planCommunities.values()]
        .filter((plan) => plan.communitySourceId === communitySourceId)
        .map((plan) => plan.targetId);
      const [unlock] = await db
        .select({ id: schema.spaceUnlocks.id, schoolId: schema.spaceUnlocks.schoolId })
        .from(schema.spaceUnlocks)
        .where(
          and(
            eq(schema.spaceUnlocks.spaceId, spaceId),
            eq(schema.spaceUnlocks.entityType, "community"),
            eq(schema.spaceUnlocks.entityId, baseSourceId),
          ),
        )
        .limit(1);
      if (!unlock) continue;
      if (planIds.length === 0) {
        // No plan came with it to open the space, so only the staff can.
        await db.delete(schema.spaceUnlocks).where(eq(schema.spaceUnlocks.id, unlock.id));
        warnings.push({ sourceId: communitySourceId, code: "space_closed" });
        counts.spacesClosed += 1;
        continue;
      }
      for (const paymentPlanId of planIds) {
        await db
          .insert(schema.spaceUnlockPlans)
          .values({ id: uuidv7(input.clock), schoolId: unlock.schoolId, unlockId: unlock.id, paymentPlanId })
          .onConflictDoNothing();
      }
      lockedSpaces.set(communitySourceId, unlock);
      counts.spacesLocked += 1;
    }
    /** The locked v0 communities whose spaces each merged membership's plan opens. */
    type Lock = { communitySourceId: string; planId: string; free: boolean };
    const membershipLocks = new Map<string, Lock[]>();
    const lockOf = (communitySourceId: string | null, planSourceId: string | null): Lock | null => {
      const plan = planSourceId ? planCommunities.get(planSourceId) : undefined;
      return plan && plan.communitySourceId === communitySourceId && lockedSpaces.has(communitySourceId)
        ? { communitySourceId, planId: plan.targetId, free: plan.free }
        : null;
    };
    /**
     * One 1.0 membership holds one plan. Someone v0 let into several locked
     * communities for free gets one plan that opens all their spaces, not on
     * offer, with what each of their own plans included.
     */
    const jointPlans = new Map<string, string>();
    const jointPlan = async (locks: readonly Lock[]): Promise<string> => {
      // The base community's plan comes first, whichever way they were joined.
      const order = [...lockedSpaces.keys()];
      const planIds = [...locks]
        .sort((a, b) => order.indexOf(a.communitySourceId) - order.indexOf(b.communitySourceId))
        .map(({ planId }) => planId);
      const key = planIds.join(":");
      const known = jointPlans.get(key);
      if (known) return known;
      const rows = await db.select().from(schema.storefrontPlans).where(inArray(schema.storefrontPlans.id, planIds));
      const plans = planIds.map((id) => rows.find((row) => row.id === id)!);
      const id = uuidv7(input.clock);
      const publicId = createPublicId("pln", input.clock);
      await db.insert(schema.storefrontPlans).values({
        ...plans[0]!,
        id,
        publicId,
        name: plans.map((plan) => plan.name).join(" + ").slice(0, 200),
        description: "",
        includedProducts: [...new Set(plans.flatMap((plan) => plan.includedProducts))],
        status: "archived",
        isDefault: false,
        createdAt: now,
        updatedAt: now,
      });
      for (const { communitySourceId } of locks) {
        const unlock = lockedSpaces.get(communitySourceId)!;
        await db
          .insert(schema.spaceUnlockPlans)
          .values({ id: uuidv7(input.clock), schoolId: unlock.schoolId, unlockId: unlock.id, paymentPlanId: id });
      }
      jointPlans.set(key, publicId);
      return publicId;
    };
    /** Moderators of one merged community, who post in the joined one. */
    const reducedModerators = new Map<string, string>();

    const communityTarget = async (record: JsonRecord, collection: string, sourceId: string) => {
      const communitySourceId = sourceIdFor(record, "communityId", "community", "entityId");
      if (!communitySourceId) {
        addRejection(rejection(collection, sourceId, "community_mapping_missing"));
        return null;
      }
      return mappedOrReject(COLLECTIONS.communities, communitySourceId, "communities");
    };

    // Imported active members follow the community's auto-follow spaces,
    // like members who join; one statement per community.
    const importedActive = new Map<
      string,
      { schoolId: string; communityPublicId: string; members: AutoFollowMember[] }
    >();
    for (const raw of data.memberships) {
      const record = asRecord(raw);
      const sourceId = sourceIdFor(record, "membershipId", "_id", "id");
      if (!record || !sourceId) {
        addRejection(rejection(COLLECTIONS.memberships, sourceId, record ? "invalid_id" : "invalid_record"));
        continue;
      }
      if (seen.has(`${COLLECTIONS.memberships}:${sourceId}`)) {
        addRejection(rejection(COLLECTIONS.memberships, sourceId, "duplicate_source_id"));
        continue;
      }
      seen.add(`${COLLECTIONS.memberships}:${sourceId}`);
      if (await mappingStatus(COLLECTIONS.memberships, sourceId, "learnerMemberships")) continue;
      const communityId = await communityTarget(record, COLLECTIONS.memberships, sourceId);
      if (!communityId) continue;
      const community = await db
        .select({ schoolId: schema.communities.schoolId, publicId: schema.communities.publicId, deletedAt: schema.communities.deletedAt })
        .from(schema.communities)
        .where(eq(schema.communities.id, communityId))
        .limit(1);
      const communityRow = community[0];
      const status = normalizeStatus(record.status);
      const role = normalizeRole(record.role);
      const timestamps = normalizeTimestamps(record, now);
      if (!communityRow || !status || !role || !timestamps) {
        addRejection(rejection(COLLECTIONS.memberships, sourceId, !status ? "invalid_status" : !role ? "invalid_role" : "invalid_timestamps"));
        continue;
      }
      const identity = await resolveIdentity(db, source, record, communityRow.schoolId);
      if (!hasIdentity(identity)) {
        addRejection(rejection(COLLECTIONS.memberships, sourceId, "actor_not_found"));
        continue;
      }
      const recordedPlanId = sourceIdFor(record, "paymentPlanId", "planId");
      const planSourceId = recordedPlanId && !internalPlans.has(recordedPlanId) ? recordedPlanId : null;
      const paymentPlanInternalId = planSourceId
        ? await mappedTarget(db, source, COLLECTIONS.plans, planSourceId, "storefrontPlans")
        : null;
      if (planSourceId && !paymentPlanInternalId) {
        addRejection(rejection(COLLECTIONS.memberships, sourceId, "plan_mapping_missing", { planId: planSourceId }));
        continue;
      }
      const paymentPlan = paymentPlanInternalId
        ? await db
            .select({ publicId: schema.storefrontPlans.publicId })
            .from(schema.storefrontPlans)
            .where(eq(schema.storefrontPlans.id, paymentPlanInternalId))
            .limit(1)
        : [];
      if (!addReady()) continue;
      const memberCommunity = sourceIdFor(record, "communityId", "community", "entityId");
      // A role v0 recorded is kept. Without one, an active member posts. A
      // moderator moderates the whole community here, so one of a community
      // that merged into another, or was deleted, comes in posting.
      const reduced =
        role === "moderate" &&
        (communityRow.deletedAt !== null || (!!memberCommunity && merge.into.has(memberCommunity)));
      const memberRole = reduced ? "post" : role !== "member" ? role : status === "active" ? "post" : "comment";
      const lock = status === "active" ? lockOf(memberCommunity, planSourceId) : null;
      // An active member of a locked community needs its plan to open the
      // space. v0's staff, on its internal plan, reach it as the team.
      const internalMember = !!recordedPlanId && internalPlans.has(recordedPlanId);
      if (status === "active" && memberCommunity && lockedSpaces.has(memberCommunity) && !lock && !internalMember) {
        warnings.push({ sourceId, code: "space_access_lost" });
      }
      // In merged communities, one person can have several v0 memberships:
      // they become one, active if any was, with the highest role of those
      // that were.
      const [existingMembership] = await db
        .select({ id: schema.learnerMemberships.id, status: schema.learnerMemberships.status, role: schema.learnerMemberships.role })
        .from(schema.learnerMemberships)
        .where(
          and(
            eq(schema.learnerMemberships.schoolId, communityRow.schoolId),
            eq(schema.learnerMemberships.schoolAccountId, identity.schoolAccountId!),
            eq(schema.learnerMemberships.entityType, "community"),
            eq(schema.learnerMemberships.entityId, communityRow.publicId),
            eq(schema.learnerMemberships.isIncludedInPlan, false),
          ),
        )
        .limit(1);
      if (existingMembership) {
        const becomesActive = status === "active" && existingMembership.status !== "active";
        const sameStanding = (status === "active") === (existingMembership.status === "active");
        const takesRole =
          becomesActive ||
          (sameStanding && ROLE_RANK[memberRole] > ROLE_RANK[existingMembership.role ?? "comment"]);
        // One membership holds one plan: keep the one that opens a locked
        // space. Free ones are joined; otherwise a paid one stays, and the
        // other community's space is lost.
        const kept = becomesActive ? [] : (membershipLocks.get(existingMembership.id) ?? []);
        const opensAnother = !!lock && !kept.some((item) => item.communitySourceId === lock.communitySourceId);
        let takesPlan = becomesActive;
        let planPublicId = paymentPlan[0]?.publicId ?? null;
        let locks = lock ? [lock] : [];
        if (!becomesActive && opensAnother) {
          if (kept.length === 0) takesPlan = true;
          else if (kept.every((item) => item.free)) {
            takesPlan = true;
            if (lock.free) {
              locks = [...kept, lock];
              planPublicId = await jointPlan(locks);
            } else warnings.push({ sourceId, code: "space_access_lost" });
          } else warnings.push({ sourceId, code: "space_access_lost" });
        }
        if (takesPlan) membershipLocks.set(existingMembership.id, locks);
        if (reduced && status === "active") reducedModerators.set(existingMembership.id, sourceId);
        if (takesPlan || takesRole) {
          await db
            .update(schema.learnerMemberships)
            .set({
              ...(takesPlan ? { status, paymentPlanId: planPublicId } : {}),
              ...(takesRole ? { role: memberRole } : {}),
              updatedAt: timestamps.updatedAt,
            })
            .where(eq(schema.learnerMemberships.id, existingMembership.id));
        }
        await addMapping(db, { clock: input.clock, runId, sourceSystem, sourceCollection: COLLECTIONS.memberships, sourceId, targetTable: "learnerMemberships", targetId: existingMembership.id, schoolId: communityRow.schoolId });
        counts.imported += 1;
        counts.membershipsMerged += 1;
        if (takesPlan) {
          const key = `${communityRow.schoolId}:${communityRow.publicId}`;
          const group = importedActive.get(key) ?? { schoolId: communityRow.schoolId, communityPublicId: communityRow.publicId, members: [] };
          group.members.push({ schoolAccountId: identity.schoolAccountId!, paymentPlanId: planPublicId });
          importedActive.set(key, group);
        }
        continue;
      }
      const targetId = uuidv7(input.clock);
      await db.insert(schema.learnerMemberships).values({
        id: targetId,
        publicId: sourceId,
        schoolId: communityRow.schoolId,
        schoolAccountId: identity.schoolAccountId!,
        entityType: "community",
        entityId: communityRow.publicId,
        paymentPlanId: paymentPlan[0]?.publicId ?? null,
        isIncludedInPlan: false,
        parentMembershipId: null,
        status,
        role: memberRole,
        joiningReason: stringValue(record.joiningReason) ?? "",
        rejectionReason: stringValue(record.rejectionReason),
        createdAt: timestamps.createdAt,
        updatedAt: timestamps.updatedAt,
      });
      await addMapping(db, { clock: input.clock, runId, sourceSystem, sourceCollection: COLLECTIONS.memberships, sourceId, targetTable: "learnerMemberships", targetId, schoolId: communityRow.schoolId });
      membershipLocks.set(targetId, lock ? [lock] : []);
      if (reduced && status === "active") reducedModerators.set(targetId, sourceId);
      await markLearnerRegistered(db, identity.schoolAccountId!, timestamps.createdAt);
      counts.imported += 1;
      counts.membershipsImported += 1;
      if (status === "active") {
        const key = `${communityRow.schoolId}:${communityRow.publicId}`;
        const group = importedActive.get(key) ?? {
          schoolId: communityRow.schoolId,
          communityPublicId: communityRow.publicId,
          members: [],
        };
        group.members.push({
          schoolAccountId: identity.schoolAccountId!,
          paymentPlanId: paymentPlan[0]?.publicId ?? null,
        });
        importedActive.set(key, group);
      }
    }
    // Moderators who can't moderate any more: not moderators of the base
    // community, nor on the team with that permission.
    for (const [membershipId, sourceId] of reducedModerators) {
      const [member] = await db
        .select({ role: schema.learnerMemberships.role, isOwner: schema.memberships.isOwner, permissions: schema.memberships.permissions })
        .from(schema.learnerMemberships)
        .leftJoin(schema.memberships, eq(schema.memberships.schoolAccountId, schema.learnerMemberships.schoolAccountId))
        .where(eq(schema.learnerMemberships.id, membershipId))
        .limit(1);
      if (member?.role === "moderate" || member?.isOwner) continue;
      if (parsePermissions(member?.permissions ?? []).has("communities:moderate")) continue;
      warnings.push({ sourceId, code: "moderator_role_reduced" });
    }
    for (const group of importedActive.values()) {
      await autoFollowCommunitySpaces(db, group, input.clock);
    }

    for (const raw of data.posts) {
      const record = asRecord(raw);
      const sourceId = sourceIdFor(record, "postId", "_id", "id");
      if (!record || !sourceId) {
        addRejection(rejection(COLLECTIONS.posts, sourceId, record ? "invalid_id" : "invalid_record"));
        continue;
      }
      if (seen.has(`${COLLECTIONS.posts}:${sourceId}`)) {
        addRejection(rejection(COLLECTIONS.posts, sourceId, "duplicate_source_id"));
        continue;
      }
      seen.add(`${COLLECTIONS.posts}:${sourceId}`);
      if (await mappingStatus(COLLECTIONS.posts, sourceId, "communityPosts")) continue;
      const communityId = await communityTarget(record, COLLECTIONS.posts, sourceId);
      if (!communityId) continue;
      const community = await db.select({ schoolId: schema.communities.schoolId, publicId: schema.communities.publicId, deletedAt: schema.communities.deletedAt }).from(schema.communities).where(eq(schema.communities.id, communityId)).limit(1);
      const communityRow = community[0];
      const timestamps = normalizeTimestamps(record, now);
      const identity = communityRow ? await resolveIdentity(db, source, record, communityRow.schoolId) : { schoolAccountId: null };
      if (!communityRow || !timestamps) {
        addRejection(rejection(COLLECTIONS.posts, sourceId, "invalid_timestamps"));
        continue;
      }
      if (!hasIdentity(identity)) {
        addRejection(rejection(COLLECTIONS.posts, sourceId, "actor_not_found"));
        continue;
      }
      const targetId = uuidv7(input.clock);
      const mediaRefs = await communityMedia(record, sourceId, communityRow.schoolId);
      if (mediaRefs === null) continue;
      if (!addReady()) continue;
      // A post goes in the space named after its category on main, or after
      // its community when communities merged. A deleted community's posts
      // stay deleted with it, in no space.
      const postCommunity = sourceIdFor(record, "communityId", "community", "entityId");
      const mergedName = postCommunity ? merge.spaceName.get(postCommunity) : undefined;
      const spaceId = communityRow.deletedAt
        ? null
        : ((postCommunity && mergedSpaces.get(postCommunity)) ??
          (await ensureCommunitySpace(
            db,
            communityRow.schoolId,
            communityRow.publicId,
            mergedName ?? stringValue(record.category) ?? "General",
            input.clock,
            // A merged community's space already has the access it should.
            { open: !mergedName },
          )));
      await db.insert(schema.communityPosts).values({
        id: targetId,
        publicId: sourceId,
        schoolId: communityRow.schoolId,
        communityId,
        schoolAccountId: identity.schoolAccountId!,
        title: stringValue(record.title) ?? "",
        content: contentValue(record.content),
        spaceId,
        gifUrls: legacyGifUrls(record),
        videoUrls: legacyVideoUrls(record),
        pinned: booleanValue(record.pinned, false),
        lastActivityAt: timestamps.createdAt,
        deletedAt: record.deleted === true ? timestamps.updatedAt : communityRow.deletedAt,
        createdAt: timestamps.createdAt,
        updatedAt: timestamps.updatedAt,
      });
      await persistCommunityMedia(mediaRefs, targetId, sourceId, communityRow.schoolId);
      await addMapping(db, { clock: input.clock, runId, sourceSystem, sourceCollection: COLLECTIONS.posts, sourceId, targetTable: "communityPosts", targetId, schoolId: communityRow.schoolId });
      counts.imported += 1;
      counts.postsImported += 1;
    }

    const commentRows = new Map<string, { id: string; postId: string; communityId: string; schoolId: string }>();
    for (const raw of data.comments) {
      const record = asRecord(raw);
      if (!record) {
        addRejection(rejection(COLLECTIONS.comments, null, "invalid_record"));
        continue;
      }
      const rootSourceId = sourceIdFor(record, "commentId", "_id", "id");
      const replies = Array.isArray(record.replies) ? record.replies : [];
      const flattened = [{ record, sourceId: rootSourceId, parentSourceId: null as string | null }, ...replies.map((reply) => ({ record: asRecord(reply), sourceId: sourceIdFor(asRecord(reply), "replyId", "_id", "id"), parentSourceId: rootSourceId }))];
      for (const item of flattened) {
        const itemRecord = item.record;
        const sourceId = item.sourceId;
        if (!itemRecord || !sourceId) {
          addRejection(rejection(COLLECTIONS.comments, sourceId, itemRecord ? "invalid_id" : "invalid_record"));
          continue;
        }
        if (seen.has(`${COLLECTIONS.comments}:${sourceId}`)) {
          addRejection(rejection(COLLECTIONS.comments, sourceId, "duplicate_source_id"));
          continue;
        }
        seen.add(`${COLLECTIONS.comments}:${sourceId}`);
        if (await mappingStatus(COLLECTIONS.comments, sourceId, "communityComments")) continue;
        const postSourceId = sourceIdFor(itemRecord, "postId") ?? sourceIdFor(record, "postId");
        if (!postSourceId) {
          addRejection(rejection(COLLECTIONS.comments, sourceId, "post_mapping_missing"));
          continue;
        }
        const postId = await mappedOrReject(COLLECTIONS.posts, postSourceId, "communityPosts");
        if (!postId) continue;
        const post = await db.select({ communityId: schema.communityPosts.communityId, schoolId: schema.communityPosts.schoolId, communityDeletedAt: schema.communities.deletedAt }).from(schema.communityPosts).innerJoin(schema.communities, eq(schema.communities.id, schema.communityPosts.communityId)).where(eq(schema.communityPosts.id, postId)).limit(1);
        const postRow = post[0];
        const timestamps = normalizeTimestamps(itemRecord, now);
        const identity = postRow ? await resolveIdentity(db, source, itemRecord, postRow.schoolId) : { schoolAccountId: null };
        if (!postRow || !timestamps) {
          addRejection(rejection(COLLECTIONS.comments, sourceId, "invalid_timestamps"));
          continue;
        }
        if (!hasIdentity(identity)) {
          addRejection(rejection(COLLECTIONS.comments, sourceId, "actor_not_found"));
          continue;
        }
        const parentId = item.parentSourceId ? await mappedTarget(db, source, COLLECTIONS.comments, item.parentSourceId, "communityComments") : null;
        if (item.parentSourceId && !parentId) {
          addRejection(rejection(COLLECTIONS.comments, sourceId, "comment_mapping_missing", { parentId: item.parentSourceId }));
          continue;
        }
        const targetId = uuidv7(input.clock);
        const mediaRefs = await communityMedia(itemRecord, sourceId, postRow.schoolId);
        if (mediaRefs === null) continue;
        if (!addReady()) continue;
        await db.insert(schema.communityComments).values({
          id: targetId,
          publicId: sourceId,
          schoolId: postRow.schoolId,
          communityId: postRow.communityId,
          postId,
          parentCommentId: parentId,
          schoolAccountId: identity.schoolAccountId!,
          content: contentValue(itemRecord.content),
          deletedAt: itemRecord.deleted === true ? timestamps.updatedAt : postRow.communityDeletedAt,
          createdAt: timestamps.createdAt,
          updatedAt: timestamps.updatedAt,
        });
        if (itemRecord.deleted !== true && !postRow.communityDeletedAt) await bumpPostActivity(db, postId, timestamps.createdAt);
        await persistCommunityMedia(mediaRefs, targetId, sourceId, postRow.schoolId);
        await addMapping(db, { clock: input.clock, runId, sourceSystem, sourceCollection: COLLECTIONS.comments, sourceId, targetTable: "communityComments", targetId, schoolId: postRow.schoolId });
        commentRows.set(sourceId, { id: targetId, postId, communityId: postRow.communityId, schoolId: postRow.schoolId });
        counts.imported += 1;
        counts.commentsImported += 1;
      }
    }

    for (const raw of data.reactions) {
      const record = asRecord(raw);
      const sourceId = sourceIdFor(record, "reactionId", "_id", "id");
      if (!record || !sourceId) {
        addRejection(rejection(COLLECTIONS.reactions, sourceId, record ? "invalid_id" : "invalid_record"));
        continue;
      }
      if (seen.has(`${COLLECTIONS.reactions}:${sourceId}`)) {
        addRejection(rejection(COLLECTIONS.reactions, sourceId, "duplicate_source_id"));
        continue;
      }
      seen.add(`${COLLECTIONS.reactions}:${sourceId}`);
      if (await mappingStatus(COLLECTIONS.reactions, sourceId, "communityReactions")) continue;
      const entityType = normalizeEntityType(record.entityType);
      const entitySourceId = sourceIdFor(record, "entityId", "postId", "commentId");
      if (!entityType || !entitySourceId) {
        addRejection(rejection(COLLECTIONS.reactions, sourceId, "source_reference_missing"));
        continue;
      }
      const entityCollection = entityType === "post" ? COLLECTIONS.posts : COLLECTIONS.comments;
      const entityTable = entityType === "post" ? "communityPosts" : "communityComments";
      const entityId = await mappedOrReject(entityCollection, entitySourceId, entityTable);
      if (!entityId) continue;
      const entity = entityType === "post"
        ? await db.select({ communityId: schema.communityPosts.communityId, schoolId: schema.communityPosts.schoolId }).from(schema.communityPosts).where(eq(schema.communityPosts.id, entityId)).limit(1)
        : await db.select({ communityId: schema.communityComments.communityId, schoolId: schema.communityComments.schoolId }).from(schema.communityComments).where(eq(schema.communityComments.id, entityId)).limit(1);
      const entityRow = entity[0];
      const identity = entityRow ? await resolveIdentity(db, source, record, entityRow.schoolId) : { schoolAccountId: null };
      const emoji = stringValue(record.emoji);
      if (!entityRow || !emoji || !hasIdentity(identity)) {
        addRejection(rejection(COLLECTIONS.reactions, sourceId, !hasIdentity(identity) ? "actor_not_found" : "source_reference_missing"));
        continue;
      }
      if (!addReady()) continue;
      const targetId = uuidv7(input.clock);
      await db.insert(schema.communityReactions).values({ id: targetId, publicId: sourceId, schoolId: entityRow.schoolId, communityId: entityRow.communityId, entityType, entityId, emoji, schoolAccountId: identity.schoolAccountId! });
      await addMapping(db, { clock: input.clock, runId, sourceSystem, sourceCollection: COLLECTIONS.reactions, sourceId, targetTable: "communityReactions", targetId, schoolId: entityRow.schoolId });
      counts.imported += 1;
      counts.reactionsImported += 1;
    }

    for (const raw of data.subscribers) {
      const record = asRecord(raw);
      const sourceId = sourceIdFor(record, "subscriptionId", "_id", "id", "postId");
      if (!record || !sourceId) {
        addRejection(rejection(COLLECTIONS.subscribers, sourceId, record ? "invalid_id" : "invalid_record"));
        continue;
      }
      if (seen.has(`${COLLECTIONS.subscribers}:${sourceId}`)) {
        addRejection(rejection(COLLECTIONS.subscribers, sourceId, "duplicate_source_id"));
        continue;
      }
      seen.add(`${COLLECTIONS.subscribers}:${sourceId}`);
      if (await mappingStatus(COLLECTIONS.subscribers, sourceId, "communityPostSubscribers")) continue;
      const postSourceId = sourceIdFor(record, "postId");
      const postId = postSourceId ? await mappedOrReject(COLLECTIONS.posts, postSourceId, "communityPosts") : null;
      if (!postId) continue;
      const post = await db.select({ communityId: schema.communityPosts.communityId, schoolId: schema.communityPosts.schoolId }).from(schema.communityPosts).where(eq(schema.communityPosts.id, postId)).limit(1);
      const postRow = post[0];
      const identity = postRow ? await resolveIdentity(db, source, record, postRow.schoolId) : { schoolAccountId: null };
      if (!postRow || !hasIdentity(identity)) {
        addRejection(rejection(COLLECTIONS.subscribers, sourceId, !postRow ? "post_mapping_missing" : "actor_not_found"));
        continue;
      }
      if (!addReady()) continue;
      const targetId = uuidv7(input.clock);
      await db.insert(schema.communityPostSubscribers).values({ id: targetId, schoolId: postRow.schoolId, communityId: postRow.communityId, postId, schoolAccountId: identity.schoolAccountId! });
      await addMapping(db, { clock: input.clock, runId, sourceSystem, sourceCollection: COLLECTIONS.subscribers, sourceId, targetTable: "communityPostSubscribers", targetId, schoolId: postRow.schoolId });
      counts.imported += 1;
      counts.subscribersImported += 1;
    }

    for (const raw of data.reports) {
      const record = asRecord(raw);
      const sourceId = sourceIdFor(record, "reportId", "_id", "id");
      if (!record || !sourceId) {
        addRejection(rejection(COLLECTIONS.reports, sourceId, record ? "invalid_id" : "invalid_record"));
        continue;
      }
      if (seen.has(`${COLLECTIONS.reports}:${sourceId}`)) {
        addRejection(rejection(COLLECTIONS.reports, sourceId, "duplicate_source_id"));
        continue;
      }
      seen.add(`${COLLECTIONS.reports}:${sourceId}`);
      if (await mappingStatus(COLLECTIONS.reports, sourceId, "communityReports")) continue;
      const communityId = await communityTarget(record, COLLECTIONS.reports, sourceId);
      if (!communityId) continue;
      const community = await db.select({ schoolId: schema.communities.schoolId }).from(schema.communities).where(eq(schema.communities.id, communityId)).limit(1);
      const communityRow = community[0];
      const contentType = normalizeEntityType(record.type ?? record.contentType);
      const contentSourceId = sourceIdFor(record, "contentId");
      const contentCollection = contentType === "post" ? COLLECTIONS.posts : COLLECTIONS.comments;
      const contentTable = contentType === "post" ? "communityPosts" : "communityComments";
      const contentId = contentSourceId && contentType ? await mappedTarget(db, source, contentCollection, contentSourceId, contentTable) : null;
      const identity = communityRow ? await resolveIdentity(db, source, record, communityRow.schoolId) : { schoolAccountId: null };
      const timestamps = normalizeTimestamps(record, now);
      if (!communityRow || !contentType || !contentId || !timestamps || !hasIdentity(identity)) {
        addRejection(rejection(COLLECTIONS.reports, sourceId, !hasIdentity(identity) ? "actor_not_found" : "source_reference_missing"));
        continue;
      }
      const parentSourceId = sourceIdFor(record, "contentParentId");
      const contentParentId = parentSourceId ? await mappedTarget(db, source, COLLECTIONS.comments, parentSourceId, "communityComments") : null;
      if (parentSourceId && !contentParentId) {
        addRejection(rejection(COLLECTIONS.reports, sourceId, "comment_mapping_missing", { parentId: parentSourceId }));
        continue;
      }
      if (!addReady()) continue;
      const targetId = uuidv7(input.clock);
      const status = stringValue(record.status)?.toLowerCase();
      const normalizedStatus = status === "accepted" || status === "rejected" ? status : "pending";
      await db.insert(schema.communityReports).values({ id: targetId, publicId: sourceId, schoolId: communityRow.schoolId, communityId, contentType, contentId, contentParentId, schoolAccountId: identity.schoolAccountId!, reason: stringValue(record.reason) ?? "", status: normalizedStatus, rejectionReason: stringValue(record.rejectionReason), createdAt: timestamps.createdAt, updatedAt: timestamps.updatedAt });
      await addMapping(db, { clock: input.clock, runId, sourceSystem, sourceCollection: COLLECTIONS.reports, sourceId, targetTable: "communityReports", targetId, schoolId: communityRow.schoolId });
      counts.imported += 1;
      counts.reportsImported += 1;
    }

    if (rejections.length > 0) {
      await db.insert(schema.migrationRejections).values(rejections.map((item) => ({ id: uuidv7(input.clock), runId, sourceSystem, sourceCollection: item.sourceCollection, sourceId: item.sourceId, code: item.code, details: item.details, createdAt: now })));
    }
    await db.update(schema.migrationRuns).set({ status: "succeeded", counts: persistableCounts(counts, rejectionByCode), completedAt: input.clock.now() }).where(eq(schema.migrationRuns.id, runId));
  } catch (error) {
    await db.update(schema.migrationRuns).set({ status: "failed", counts: persistableCounts(counts, rejectionByCode), errorCode: error instanceof Error ? error.name : "unknown_error", completedAt: input.clock.now() }).where(eq(schema.migrationRuns.id, runId));
    throw error;
  }

  return { runId, sourceSystem, mode, status: "succeeded", counts, rejectionByCode, rejections, warnings };
}
