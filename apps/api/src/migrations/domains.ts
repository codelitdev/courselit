import { resolveLearnerLocale } from "@courselit/learner-i18n/locales";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  type Clock,
  createPublicId,
  uuidv7,
} from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import { OWNER_PERMISSIONS, serializePermissions } from "../permissions.js";
import { CONTACT_PUBLIC_ID_PREFIX, SCHOOL_PUBLIC_ID_PREFIX } from "../public-id-prefixes.js";
import { normalizeCustomHostname } from "../school-host.js";
import { queueSendLitProvisioning } from "../schools.js";
import { customDomainConfig } from "../school-hosts.js";
import type { AppDb } from "../types.js";
import { provisionWebsite } from "../website.js";
import { mediaRefFromCatalog } from "../media.js";
import { catalogV0Media, parseV0Image, type V0Media } from "./v0-media.js";

const SOURCE_COLLECTION = "domains";
const TARGET_TABLE = "schools";
const DEFAULT_SOURCE_SYSTEM = "courselit-mongo";

type JsonRecord = Record<string, unknown>;

export type DomainImportCounts = {
  seen: number;
  ready: number;
  imported: number;
  alreadyMapped: number;
  skippedDeleted: number;
  rejected: number;
};

export type DomainImportRejection = {
  sourceId: string | null;
  code:
    | "invalid_record"
    | "invalid_legacy_id"
    | "invalid_name"
    | "invalid_subdomain"
    | "invalid_email"
    | "invalid_currency"
    | "duplicate_source_id"
    | "duplicate_host"
    | "host_taken"
    | "owner_not_found"
    | "owner_ambiguous"
    | "mapping_target_missing"
    | "skipped_deleted";
  details: Record<string, string | number | boolean | null>;
};

export type DomainImportResult = {
  runId: string;
  sourceSystem: string;
  mode: "dry_run" | "apply";
  status: "succeeded";
  counts: DomainImportCounts;
  rejectionByCode: Record<string, number>;
  rejections: DomainImportRejection[];
  /** What was imported with something left out. */
  warnings: Array<{ sourceId: string; code: "custom_domain_dropped" }>;
  verificationChallenges: Array<{
    sourceId: string;
    hostname: string;
    name: string;
    value: string;
  }>;
};

type NormalizedDomain = {
  sourceId: string;
  name: string;
  /** v0 keeps the school's display name and tagline in `settings`. */
  title: string | null;
  subtitle: string | null;
  /** The v0 logo, when it is a usable image. */
  logo: V0Media | null;
  email: string;
  customDomain: string | null;
  /** v0 had a custom domain that isn't a usable hostname, so it's left out. */
  customDomainDropped: boolean;
  customDomainVerified: boolean;
  customDomainVerifiedAt: Date | null;
  deleted: boolean;
  locale: string;
  currency: string;
  createdAt: Date;
  updatedAt: Date;
};

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" ? value.trim() : null;
}

function idValue(value: unknown): string | null {
  const object = asRecord(value);
  if (object && typeof object.$oid === "string") return object.$oid.trim();
  if (typeof value === "string") return value.trim();
  return null;
}

function dateValue(value: unknown): Date | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  const object = asRecord(value);
  if (object?.$date !== undefined) return dateValue(object.$date);
  if (typeof value !== "string" && typeof value !== "number") return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function normalizeSubdomain(value: string): string | null {
  const normalized = value.trim().toLowerCase();
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(normalized) &&
    normalized.length >= 3 &&
    normalized.length <= 63
    ? normalized
    : null;
}

function stringOrDefault(value: unknown, fallback: string): string {
  const string = stringValue(value);
  return string && string.length > 0 ? string : fallback;
}

function rejection(
  sourceId: string | null,
  code: DomainImportRejection["code"],
  details: DomainImportRejection["details"] = {},
): DomainImportRejection {
  return { sourceId, code, details };
}

function normalizeDomain(
  raw: unknown,
  now: Date,
): { ok: true; value: NormalizedDomain } | { ok: false; error: DomainImportRejection } {
  const object = asRecord(raw);
  if (!object) return { ok: false, error: rejection(null, "invalid_record") };
  const sourceId = idValue(object._id ?? object.id);
  if (!sourceId) {
    return { ok: false, error: rejection(null, "invalid_legacy_id") };
  }
  const name = stringValue(object.name);
  if (!name || !normalizeSubdomain(name)) {
    return {
      ok: false,
      error: rejection(sourceId, "invalid_name", { value: name }),
    };
  }
  const email = stringValue(object.email);
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return {
      ok: false,
      error: rejection(sourceId, "invalid_email", { value: email }),
    };
  }
  const settings = asRecord(object.settings);
  const currency = stringOrDefault(
    object.currency ?? settings?.currencyISOCode,
    "USD",
  ).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    return {
      ok: false,
      error: rejection(sourceId, "invalid_currency", { value: currency }),
    };
  }
  const customDomainValue = stringValue(object.customDomain);
  const customDomain = customDomainValue
    ? normalizeCustomHostname(customDomainValue)
    : null;
  // A custom domain that isn't a hostname (no dot, a URL with a path)
  // never served the school, so the school moves without it.
  const customDomainDropped = Boolean(customDomainValue && !customDomain);
  const createdAt = object.createdAt === undefined ? now : dateValue(object.createdAt);
  const updatedAt = object.updatedAt === undefined ? now : dateValue(object.updatedAt);
  if (!createdAt || !updatedAt) {
    return {
      ok: false,
      error: rejection(sourceId, "invalid_record", {
        reason: "invalid_timestamp",
      }),
    };
  }
  const verifiedAt = object.customDomainVerifiedAt
    ? dateValue(object.customDomainVerifiedAt)
    : null;
  return {
    ok: true,
    value: {
      sourceId,
      name: normalizeSubdomain(name)!,
      title: stringValue(settings?.title) || null,
      subtitle: stringValue(settings?.subtitle) || null,
      logo: parseV0Image(settings?.logo),
      email: normalizeEmail(email),
      customDomain,
      customDomainDropped,
      customDomainVerified: customDomain !== null && object.customDomainVerified === true,
      customDomainVerifiedAt: verifiedAt,
      deleted: object.deleted === true,
      locale: stringOrDefault(object.locale, "en"),
      currency,
      createdAt,
      updatedAt,
    },
  };
}

function countRejection(
  counts: DomainImportCounts,
  rejectionByCode: Record<string, number>,
  item: DomainImportRejection,
) {
  counts.rejected += 1;
  rejectionByCode[item.code] = (rejectionByCode[item.code] ?? 0) + 1;
}

function persistableCounts(
  counts: DomainImportCounts,
  rejectionByCode: Record<string, number>,
): Record<string, number> {
  return {
    ...counts,
    ...Object.fromEntries(
      Object.entries(rejectionByCode).map(([code, count]) => [`rejected_${code}`, count]),
    ),
  };
}

function digestForLog(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex").slice(0, 12);
}

export async function importLegacyDomains(
  db: AppDb,
  input: {
    records: readonly unknown[];
    clock: Clock;
    mode?: "dry_run" | "apply";
    sourceSystem?: string;
    /**
     * The 1.0 subdomain, when v0's name shouldn't be the school's address.
     * v0's name stays the MediaLit group its files were uploaded under.
     */
    subdomain?: string | null;
  },
): Promise<DomainImportResult> {
  const now = input.clock.now();
  const mode = input.mode ?? "dry_run";
  const sourceSystem = input.sourceSystem ?? DEFAULT_SOURCE_SYSTEM;
  const runId = uuidv7(input.clock);
  const counts: DomainImportCounts = {
    seen: input.records.length,
    ready: 0,
    imported: 0,
    alreadyMapped: 0,
    skippedDeleted: 0,
    rejected: 0,
  };
  const rejectionByCode: Record<string, number> = {};
  const rejections: DomainImportRejection[] = [];
  const verificationChallenges: DomainImportResult["verificationChallenges"] = [];
  const warnings: DomainImportResult["warnings"] = [];

  await db.insert(schema.migrationRuns).values({
    id: runId,
    sourceSystem,
    scope: SOURCE_COLLECTION,
    mode,
    status: "running",
    counts: persistableCounts(counts, rejectionByCode),
    startedAt: now,
  });

  const users = await db
    .select({ id: schema.user.id, email: schema.user.email })
    .from(schema.user);
  const usersByEmail = new Map<string, string[]>();
  for (const user of users) {
    const key = normalizeEmail(user.email);
    usersByEmail.set(key, [...(usersByEmail.get(key) ?? []), user.id]);
  }
  const existingSchools = await db
    .select({ subdomain: schema.schools.subdomain })
    .from(schema.schools);
  const existingHosts = await db
    .select({ hostname: schema.schoolHosts.hostname })
    .from(schema.schoolHosts)
    .where(eq(schema.schoolHosts.verificationStatus, "verified"));
  const persistedHostnames = new Set([
    ...existingSchools.map((row) => row.subdomain.toLowerCase()),
    ...existingHosts.map((row) => row.hostname.toLowerCase()),
  ]);
  const claimedHosts = new Set([
    ...persistedHostnames,
  ]);
  const seenSourceIds = new Set<string>();

  const addRejection = (item: DomainImportRejection) => {
    rejections.push(item);
    if (item.code !== "skipped_deleted") {
      countRejection(counts, rejectionByCode, item);
    } else {
      rejectionByCode[item.code] = (rejectionByCode[item.code] ?? 0) + 1;
    }
  };

  try {
    for (const raw of input.records) {
      const sourceId = idValue(asRecord(raw)?._id ?? asRecord(raw)?.id);
      if (sourceId && seenSourceIds.has(sourceId)) {
        addRejection(rejection(sourceId, "duplicate_source_id"));
        continue;
      }
      if (sourceId) seenSourceIds.add(sourceId);

      if (sourceId) {
        const mappings = await db
          .select()
          .from(schema.migrationMappings)
          .where(
            and(
              eq(schema.migrationMappings.sourceSystem, sourceSystem),
              eq(schema.migrationMappings.sourceCollection, SOURCE_COLLECTION),
              eq(schema.migrationMappings.sourceId, sourceId),
              eq(schema.migrationMappings.targetTable, TARGET_TABLE),
            ),
          )
          .limit(1);
        if (mappings[0]) {
          const target = await db
            .select({ id: schema.schools.id })
            .from(schema.schools)
            .where(eq(schema.schools.id, mappings[0].targetId))
            .limit(1);
          if (!target[0]) {
            addRejection(
              rejection(sourceId, "mapping_target_missing", {
                targetId: mappings[0].targetId,
              }),
            );
          } else {
            counts.alreadyMapped += 1;
          }
          continue;
        }
      }

      const normalized = normalizeDomain(raw, now);
      if (!normalized.ok) {
        addRejection(normalized.error);
        continue;
      }
      const domain = normalized.value;
      let subdomain = domain.name;
      if (input.subdomain) {
        const chosen = normalizeSubdomain(input.subdomain);
        if (!chosen) {
          addRejection(rejection(domain.sourceId, "invalid_subdomain", { value: input.subdomain }));
          continue;
        }
        subdomain = chosen;
      }
      if (domain.deleted) {
        counts.skippedDeleted += 1;
        addRejection(
          rejection(domain.sourceId, "skipped_deleted", { disposition: "archive" }),
        );
        continue;
      }

      const ownerIds = usersByEmail.get(domain.email) ?? [];
      if (ownerIds.length === 0) {
        addRejection(
          rejection(domain.sourceId, "owner_not_found", {
            emailHash: digestForLog(domain.email),
          }),
        );
        continue;
      }
      if (ownerIds.length > 1) {
        addRejection(
          rejection(domain.sourceId, "owner_ambiguous", {
            emailHash: digestForLog(domain.email),
            matches: ownerIds.length,
          }),
        );
        continue;
      }

      const hosts = [subdomain, ...(domain.customDomain ? [domain.customDomain] : [])];
      const duplicateHost = hosts.find((host) => claimedHosts.has(host));
      if (duplicateHost) {
        addRejection(
          rejection(domain.sourceId, persistedHostnames.has(duplicateHost) ? "host_taken" : "duplicate_host", {
            hostname: duplicateHost,
          }),
        );
        continue;
      }
      for (const host of hosts) claimedHosts.add(host);
      counts.ready += 1;
      if (domain.customDomainDropped) {
        warnings.push({ sourceId: domain.sourceId, code: "custom_domain_dropped" });
      }
      if (mode === "dry_run") continue;

      const ownerId = ownerIds[0]!;
      const customVerification =
        domain.customDomain && !domain.customDomainVerified
          ? {
              value: randomBytes(16).toString("hex"),
              name: `${customDomainConfig().txtRecordName}.${domain.customDomain}`,
            }
          : null;
      await db.transaction(async (tx) => {
        const schoolId = uuidv7(input.clock);
        const publicId = createPublicId(SCHOOL_PUBLIC_ID_PREFIX, input.clock);
        await tx.insert(schema.schools).values({
          id: schoolId,
          publicId,
          name: domain.title ?? domain.name,
          subdomain,
          status: "active",
          locale: resolveLearnerLocale(domain.locale),
          currency: domain.currency,
          createdAt: domain.createdAt,
          updatedAt: domain.updatedAt,
        });
        await tx.insert(schema.schoolHosts).values([
          {
            id: uuidv7(input.clock),
            schoolId,
            hostname: subdomain,
            kind: "subdomain",
            verificationStatus: "verified",
            verifiedAt: domain.createdAt,
            isPrimary: true,
            createdAt: domain.createdAt,
            updatedAt: domain.updatedAt,
          },
          ...(domain.customDomain
            ? [
                {
                  id: uuidv7(input.clock),
                  schoolId,
                  hostname: domain.customDomain,
                  kind: "custom" as const,
                  verificationStatus: domain.customDomainVerified
                    ? ("verified" as const)
                    : ("unverified" as const),
                  verificationToken: customVerification?.value ?? null,
                  verifiedAt: domain.customDomainVerified
                    ? domain.customDomainVerifiedAt ?? domain.updatedAt
                    : null,
                  isPrimary: false,
                  createdAt: domain.createdAt,
                  updatedAt: domain.updatedAt,
                },
              ]
            : []),
        ]);
        // The site title starts as the school's name, which is v0's title.
        await provisionWebsite(tx as AppDb, { schoolId }, input.clock);
        // The logo stays in MediaLit under the v0 school's subdomain.
        const logo = domain.logo
          ? await catalogV0Media(tx as AppDb, {
              schoolId,
              group: domain.name,
              media: domain.logo,
              createdBy: ownerId,
              clock: input.clock,
            })
          : null;
        if (domain.subtitle || logo) {
          await tx
            .update(schema.websiteSettings)
            .set({
              subtitle: domain.subtitle,
              logo: logo ? mediaRefFromCatalog(logo) : null,
            })
            .where(eq(schema.websiteSettings.schoolId, schoolId));
        }
        if (logo) {
          await tx.insert(schema.mediaReferences).values({
            id: uuidv7(input.clock),
            schoolId,
            mediaId: logo.id,
            resourceType: "school_branding",
            resourceInternalId: schoolId,
            resourcePublicId: schoolId,
            parentResourceInternalId: null,
            parentResourcePublicId: null,
            createdAt: now,
            updatedAt: now,
          });
        }
        // A moved school is already set up: no setup wizard or checklist.
        await tx.insert(schema.schoolOnboarding).values({
          schoolId,
          status: "complete",
          step: "live",
          draft: {},
          checklistHidden: true,
          resumePromptHidden: true,
          manualDone: [],
          createdAt: now,
          updatedAt: now,
        });
        // Its contacts' subscriptions go to its own SendLit team.
        await queueSendLitProvisioning(
          tx as AppDb,
          { schoolId, publicId, name: domain.title ?? domain.name },
          input.clock,
        );
        const [ownerUser] = await tx
          .select({ email: schema.user.email, name: schema.user.name, image: schema.user.image })
          .from(schema.user)
          .where(eq(schema.user.id, ownerId))
          .limit(1);
        const ownerEmail = ownerUser?.email ?? domain.email;
        const ownerName = ownerUser?.name ?? "Owner";
        const schoolAccountId = uuidv7(input.clock);
        await tx.insert(schema.schoolAccounts).values({
          id: schoolAccountId,
          publicId: createPublicId(CONTACT_PUBLIC_ID_PREFIX, input.clock),
          schoolId,
          userId: ownerId,
          email: ownerEmail,
          displayName: ownerName,
          avatar: ownerUser?.image ? { url: ownerUser.image } : null,
          status: "active",
          createdAt: domain.createdAt,
          updatedAt: domain.updatedAt,
        });
        await tx.insert(schema.memberships).values({
          id: uuidv7(input.clock),
          publicId: createPublicId("mbr", input.clock),
          schoolId,
          schoolAccountId,
          isOwner: true,
          permissions: [],
          presetId: "full_access",
          version: 1,
          createdAt: domain.createdAt,
          updatedAt: domain.updatedAt,
        });
        // The admin works on the owner's selected school. Keep an existing
        // choice; an owner without one lands on the moved school.
        await tx
          .insert(schema.selectedSchools)
          .values({ userId: ownerId, schoolId })
          .onConflictDoNothing();
        await tx.insert(schema.migrationMappings).values({
          id: uuidv7(input.clock),
          sourceSystem,
          sourceCollection: SOURCE_COLLECTION,
          sourceId: domain.sourceId,
          targetTable: TARGET_TABLE,
          targetId: schoolId,
          schoolId,
          runId,
          createdAt: now,
        });
        await tx.insert(schema.auditEvents).values({
          id: uuidv7(input.clock),
          schoolId,
          actorId: ownerId,
          action: "migration.school_imported",
          resourceType: "school",
          resourceId: publicId,
          requestId: `migration:${runId}`,
          createdAt: now,
        });
      });
      counts.imported += 1;
      if (customVerification && domain.customDomain) {
        verificationChallenges.push({
          sourceId: domain.sourceId,
          hostname: domain.customDomain,
          name: customVerification.name,
          value: customVerification.value,
        });
      }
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

  return {
    runId,
    sourceSystem,
    mode,
    status: "succeeded",
    counts,
    rejectionByCode,
    rejections,
    warnings,
    verificationChallenges,
  };
}

export function readLegacyDomainExport(path: string): readonly unknown[] {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (Array.isArray(parsed)) return parsed;
  const object = asRecord(parsed);
  if (object && Array.isArray(object.domains)) return object.domains;
  throw new Error("domain_export_must_be_array_or_object_with_domains_array");
}
