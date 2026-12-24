/**
 * v0 admins → team members. v0 kept a school's team as users with
 * permissions beyond a learner's; 1.0 keeps them as memberships on their
 * school account. The learners step imports every v0 user as a contact
 * first, so this step only adds the membership.
 *
 * - A v0 permission maps to the 1.0 permissions that cover the same screens
 *   (`V0_PERMISSION_GRANTS`). v0's `course:manage` was limited to a person's
 *   own courses; 1.0 has no per-product ownership, so it covers all products.
 * - The member gets the `custom` preset, which the owner can change later.
 * - The owner already has their membership from the school step, and is
 *   counted, not changed.
 * - A member is also mapped to their user, so the courses, posts and
 *   communities they made name them as author.
 */
import {
  type CourseLitPermission,
  normalizeCourseLitPermissions,
} from "@courselit/api-contract/team-permissions";
import { type Clock, createPublicId, uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import { queueSendLitContactSync } from "../contacts.js";
import * as schema from "../db/schema/index.js";
import type { AppDb } from "../types.js";
import { hasAdminIdentity, v0UserSourceId } from "./learners.js";
import { mappedInSchool } from "./scope.js";

const SOURCE_SYSTEM = "courselit-mongo";
const SOURCE_COLLECTION = "users";
const ACCOUNT_TABLE = "school_accounts";
const MEMBERSHIP_TABLE = "memberships";
const USER_TABLE = "user";

type JsonRecord = Record<string, unknown>;

/** What each v0 permission let an admin do, in 1.0's permissions. */
export const V0_PERMISSION_GRANTS: Readonly<Record<string, readonly CourseLitPermission[]>> = {
  "course:manage": [
    "products:read",
    "products:write",
    "media:read",
    "media:write",
    "certificates:read",
    "certificates:write",
  ],
  "course:manage_any": [
    "products:read",
    "products:write",
    "products:delete",
    "media:read",
    "media:write",
    "certificates:read",
    "certificates:write",
    "analytics:read",
  ],
  "course:publish": ["products:read", "products:write", "products:publish"],
  "site:manage": [
    "storefront:read",
    "storefront:write",
    "storefront:publish",
    "media:read",
    "media:write",
  ],
  "setting:manage": [
    "school:read",
    "school:write",
    "commerce:read",
    "commerce:manage",
    "integrations:read",
    "integrations:manage",
  ],
  "user:manage": [
    "members:read",
    "members:invite",
    "members:manage",
    "contacts:read",
    "contacts:write",
    "mails:read",
    "mails:write",
    "mails:send",
  ],
  "community:manage": [
    "communities:read",
    "communities:write",
    "communities:moderate",
    "media:read",
    "media:write",
  ],
};

export function mapV0Permissions(permissions: unknown): CourseLitPermission[] {
  if (!Array.isArray(permissions)) return [];
  return normalizeCourseLitPermissions(
    permissions.flatMap((permission) =>
      typeof permission === "string" ? (V0_PERMISSION_GRANTS[permission] ?? []) : [],
    ),
  );
}

export type TeamImportCounts = {
  seen: number;
  ready: number;
  imported: number;
  alreadyMapped: number;
  owner: number;
  rejected: number;
};

export type TeamImportRejection = {
  sourceId: string | null;
  code:
    | "invalid_record"
    | "invalid_learner_id"
    | "duplicate_source_id"
    | "account_mapping_missing"
    | "member_deactivated"
    | "no_team_permissions";
  details: Record<string, string | number | boolean | null>;
};

export type TeamImportResult = {
  runId: string;
  sourceSystem: string;
  mode: "dry_run" | "apply";
  status: "succeeded";
  counts: TeamImportCounts;
  rejectionByCode: Record<string, number>;
  rejections: TeamImportRejection[];
};

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function dateValue(value: unknown): Date | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  const object = asRecord(value);
  if (object?.$date !== undefined) return dateValue(object.$date);
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function persistableCounts(
  counts: TeamImportCounts,
  rejectionByCode: Record<string, number>,
): Record<string, number> {
  return {
    ...counts,
    ...Object.fromEntries(
      Object.entries(rejectionByCode).map(([code, count]) => [`rejected_${code}`, count]),
    ),
  };
}

export async function importLegacyTeam(
  db: AppDb,
  input: {
    records: readonly unknown[];
    clock: Clock;
    mode?: "dry_run" | "apply";
    sourceSystem?: string;
    /** Refer only to records imported into this school (see scope.ts). */
    schoolId?: string;
  },
): Promise<TeamImportResult> {
  const now = input.clock.now();
  const mode = input.mode ?? "dry_run";
  const sourceSystem = input.sourceSystem ?? SOURCE_SYSTEM;
  const runId = uuidv7(input.clock);
  const admins = input.records.filter((raw) => {
    const record = asRecord(raw);
    return !record || hasAdminIdentity(record);
  });
  const counts: TeamImportCounts = {
    seen: admins.length,
    ready: 0,
    imported: 0,
    alreadyMapped: 0,
    owner: 0,
    rejected: 0,
  };
  const rejectionByCode: Record<string, number> = {};
  const rejections: TeamImportRejection[] = [];
  const seenSourceIds = new Set<string>();

  await db.insert(schema.migrationRuns).values({
    id: runId,
    sourceSystem,
    scope: MEMBERSHIP_TABLE,
    mode,
    status: "running",
    counts: persistableCounts(counts, rejectionByCode),
    startedAt: now,
  });

  const addRejection = (
    sourceId: string | null,
    code: TeamImportRejection["code"],
    details: TeamImportRejection["details"] = {},
  ) => {
    rejections.push({ sourceId, code, details });
    counts.rejected += 1;
    rejectionByCode[code] = (rejectionByCode[code] ?? 0) + 1;
  };
  const mappingOf = async (sourceId: string, targetTable: string, schoolId?: string) => {
    const [row] = await db
      .select({
        targetId: schema.migrationMappings.targetId,
        schoolId: schema.migrationMappings.schoolId,
      })
      .from(schema.migrationMappings)
      .where(
        and(
          eq(schema.migrationMappings.sourceSystem, sourceSystem),
          eq(schema.migrationMappings.sourceCollection, SOURCE_COLLECTION),
          eq(schema.migrationMappings.sourceId, sourceId),
          eq(schema.migrationMappings.targetTable, targetTable),
          mappedInSchool(schoolId),
        ),
      )
      .limit(1);
    return row ?? null;
  };

  try {
    for (const raw of admins) {
      const record = asRecord(raw);
      if (!record) {
        addRejection(null, "invalid_record");
        continue;
      }
      const sourceId = v0UserSourceId(record);
      if (!sourceId) {
        addRejection(null, "invalid_learner_id");
        continue;
      }
      if (seenSourceIds.has(sourceId)) {
        addRejection(sourceId, "duplicate_source_id");
        continue;
      }
      seenSourceIds.add(sourceId);

      const accountMapping = await mappingOf(sourceId, ACCOUNT_TABLE, input.schoolId);
      const [account] = accountMapping
        ? await db
            .select({
              id: schema.schoolAccounts.id,
              schoolId: schema.schoolAccounts.schoolId,
              userId: schema.schoolAccounts.userId,
              status: schema.schoolAccounts.status,
            })
            .from(schema.schoolAccounts)
            .where(eq(schema.schoolAccounts.id, accountMapping.targetId))
            .limit(1)
        : [];
      // The learners step rejected this user (a bad email, say), so there's
      // no account to make a member of. Its rejection says why.
      if (!account) {
        addRejection(sourceId, "account_mapping_missing");
        continue;
      }
      const [membership] = await db
        .select({ isOwner: schema.memberships.isOwner })
        .from(schema.memberships)
        .where(
          and(
            eq(schema.memberships.schoolId, account.schoolId),
            eq(schema.memberships.schoolAccountId, account.id),
          ),
        )
        .limit(1);
      if (membership) {
        if (membership.isOwner) counts.owner += 1;
        else counts.alreadyMapped += 1;
        continue;
      }
      if (account.status !== "active" || record.active === false) {
        addRejection(sourceId, "member_deactivated");
        continue;
      }
      const permissions = mapV0Permissions(record.permissions);
      if (permissions.length === 0) {
        addRejection(sourceId, "no_team_permissions");
        continue;
      }
      counts.ready += 1;
      if (mode === "dry_run") continue;

      const createdAt = dateValue(record.createdAt) ?? now;
      const updatedAt = dateValue(record.updatedAt) ?? createdAt;
      const membershipId = uuidv7(input.clock);
      await db.insert(schema.memberships).values({
        id: membershipId,
        publicId: createPublicId("mbr", input.clock),
        schoolId: account.schoolId,
        schoolAccountId: account.id,
        isOwner: false,
        permissions,
        presetId: "custom",
        version: 1,
        createdAt,
        updatedAt,
      });
      await queueSendLitContactSync(db, {
        schoolId: account.schoolId,
        schoolAccountId: account.id,
        reason: "team.v0_migration",
        clock: input.clock,
      });
      await db.insert(schema.migrationMappings).values({
        id: uuidv7(input.clock),
        sourceSystem,
        sourceCollection: SOURCE_COLLECTION,
        sourceId,
        targetTable: MEMBERSHIP_TABLE,
        targetId: membershipId,
        schoolId: account.schoolId,
        runId,
        createdAt: now,
      });
      if (!(await mappingOf(sourceId, USER_TABLE))) {
        await db.insert(schema.migrationMappings).values({
          id: uuidv7(input.clock),
          sourceSystem,
          sourceCollection: SOURCE_COLLECTION,
          sourceId,
          targetTable: USER_TABLE,
          targetId: account.userId,
          schoolId: account.schoolId,
          runId,
          createdAt: now,
        });
      }
      counts.imported += 1;
    }

    if (rejections.length > 0) {
      await db.insert(schema.migrationRejections).values(
        rejections.map((item) => ({
          id: uuidv7(input.clock),
          runId,
          sourceSystem,
          sourceCollection: SOURCE_COLLECTION,
          sourceId: item.sourceId,
          code: item.code,
          details: item.details,
          createdAt: now,
        })),
      );
    }
    await db
      .update(schema.migrationRuns)
      .set({
        status: "succeeded",
        counts: persistableCounts(counts, rejectionByCode),
        completedAt: input.clock.now(),
      })
      .where(eq(schema.migrationRuns.id, runId));
  } catch (error) {
    await db
      .update(schema.migrationRuns)
      .set({
        status: "failed",
        counts: persistableCounts(counts, rejectionByCode),
        errorCode: error instanceof Error ? error.name : "unknown_error",
        completedAt: input.clock.now(),
      })
      .where(eq(schema.migrationRuns.id, runId));
    throw error;
  }

  return { runId, sourceSystem, mode, status: "succeeded", counts, rejectionByCode, rejections };
}
