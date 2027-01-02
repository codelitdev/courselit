import type { PlatformRequestContext } from "@codelitdev/platform";
import { SCORM_MAX_UPDATES } from "@courselit/api-contract/scorm";
import {
  type Clock,
  createPlatformError,
  type PlatformError,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import { and, asc, eq } from "drizzle-orm";
import { unzipSync } from "fflate";
import { lessonUnlockAt, replaceLessonMedia, sectionUnlockAt } from "./catalog.js";
import * as schema from "./db/schema/index.js";
import type { CourseLitPermission } from "./permissions.js";
import {
  isScorm2004,
  itemObjectives,
  nextTag,
  organizationTitle,
  tagAttributes,
} from "./scorm-manifest.js";
import type { AppDb } from "./types.js";

const DEFAULT_SCORM_STATE: Record<string, unknown> = { cmi: {} };
const UNSAFE_PATH_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);
const MAX_PATH_LENGTH = 255;
const MAX_STATE_BYTES = 256 * 1024;
const MAX_PACKAGE_BYTES = 300 * 1024 * 1024;
/** Real manifests are kilobytes; even very large courses stay well under this. */
const MAX_MANIFEST_BYTES = 10 * 1024 * 1024;

export type ScormRuntimeStateDto = Record<string, unknown>;

export type ScormPackageInfoDto = {
  version: "1.2" | "2004";
  title: string;
  entryPoint: string;
  scoCount: number;
  fileCount: number;
  /** IDs of the objectives a SCORM 2004 manifest declares for the activity. */
  objectives: string[];
};

export type ScormRuntimeInput = {
  schoolId: string;
  schoolAccountId?: string;
  learnerId?: string;
  productPublicId: string;
  lessonPublicId: string;
};

type ScormLessonAccess = {
  lesson: typeof schema.lessons.$inferSelect;
  product: typeof schema.products.$inferSelect;
  membership: typeof schema.learnerMemberships.$inferSelect;
};

type AdminContext = PlatformRequestContext<string, string, CourseLitPermission>;

function latestUnlockAt(...dates: (Date | null)[]): Date | null {
  return dates.reduce<Date | null>((latest, date) => {
    if (!date) return latest;
    return !latest || date > latest ? date : latest;
  }, null);
}

function invalid(reason: string): { ok: false; error: PlatformError } {
  return {
    ok: false,
    error: createPlatformError("validation_failed", { safeDetails: { reason } }),
  };
}

type ScormPackageValidationDetails = {
  entryPoint?: string;
};

class ScormPackageValidationError extends Error {
  constructor(
    readonly reason: string,
    readonly details: ScormPackageValidationDetails = {},
  ) {
    super(reason);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

/**
 * Whether the package itself said the learner finished it. Saved progress alone
 * doesn't count: packages save as soon as they open.
 *
 * SCORM 1.2 has one status, so a failed test replaces "completed" there. SCORM
 * 2004 reports the two apart; "completed" with "failed" is refused as well, so
 * the same course behaves alike in both versions and a failed test never earns
 * a certificate.
 */
export function scormReportsCompletion(state: unknown): boolean {
  const cmi = isRecord(state) && isRecord(state.cmi) ? state.cmi : {};
  const status12 = isRecord(cmi.core) ? cmi.core.lesson_status : undefined;
  if (status12 === "completed" || status12 === "passed") return true;
  if (cmi.success_status === "passed") return true;
  return cmi.completion_status === "completed" && cmi.success_status !== "failed";
}

function cloneState(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return { ...DEFAULT_SCORM_STATE, cmi: {} };
  try {
    const cloned = structuredClone(value);
    return isRecord(cloned) ? cloned : { ...DEFAULT_SCORM_STATE, cmi: {} };
  } catch {
    return { ...DEFAULT_SCORM_STATE, cmi: {} };
  }
}

function pathSegments(path: string): string[] | null {
  if (path.length === 0 || path.length > MAX_PATH_LENGTH) return null;
  const segments = path.split(".");
  if (
    segments.length === 0 ||
    segments.length > 32 ||
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment.length > 128 ||
        UNSAFE_PATH_SEGMENTS.has(segment),
    )
  ) {
    return null;
  }
  return segments;
}

function setNestedValue(
  state: Record<string, unknown>,
  path: string,
  value: string,
): boolean {
  const segments = pathSegments(path);
  if (!segments) return false;
  let current: Record<string, unknown> = state;
  for (const segment of segments.slice(0, -1)) {
    const existing = current[segment];
    if (!isRecord(existing)) {
      current[segment] = {};
    }
    current = current[segment] as Record<string, unknown>;
  }
  current[segments[segments.length - 1]!] = value;
  return true;
}

async function loadScormLessonAccess(
  db: AppDb,
  input: ScormRuntimeInput,
  now: Date,
): Promise<
  { ok: true; value: ScormLessonAccess } | { ok: false; error: PlatformError }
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
  if (
    row?.product.status !== "published" ||
    row.lesson.status !== "published" ||
    row.lesson.type !== "scorm"
  ) {
    return { ok: false, error: createPlatformError("not_found") };
  }

  const memberships = await db
    .select({ membership: schema.learnerMemberships })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, input.schoolId),
        eq(schema.learnerMemberships.schoolAccountId, input.schoolAccountId ?? input.learnerId!),
        eq(schema.learnerMemberships.entityType, "product"),
        eq(schema.learnerMemberships.entityId, row.product.publicId),
        eq(schema.learnerMemberships.status, "active"),
      ),
    )
    .limit(1);
  const membership = memberships[0]?.membership;
  if (!membership) {
    return { ok: false, error: createPlatformError("forbidden") };
  }

  const membershipStartedAt = membership.createdAt;
  const sections = row.lesson.sectionId
    ? await db
        .select()
        .from(schema.productSections)
        .where(eq(schema.productSections.productId, row.product.id))
        .orderBy(asc(schema.productSections.position))
    : [];
  const section = sections.find((candidate) => candidate.id === row.lesson.sectionId);
  const sectionAvailableAt = section?.dripEnabled
    ? sectionUnlockAt(sections, section.id, membershipStartedAt)
    : null;
  const availableAt = latestUnlockAt(
    lessonUnlockAt(row.lesson, membershipStartedAt),
    sectionAvailableAt,
  );
  if (availableAt && availableAt > now) {
    return {
      ok: false,
      error: createPlatformError("forbidden", {
        safeDetails: {
          reason: "lesson_locked",
          availableAt: serializeDate(availableAt),
        },
      }),
    };
  }
  return {
    ok: true,
    value: {
      lesson: row.lesson,
      product: row.product,
      membership,
    },
  };
}

export async function getScormRuntimeState(
  db: AppDb,
  input: ScormRuntimeInput,
  now: Date,
): Promise<
  { ok: true; value: ScormRuntimeStateDto } | { ok: false; error: PlatformError }
> {
  const access = await loadScormLessonAccess(db, input, now);
  if (!access.ok) return access;
  const rows = await db
    .select({ state: schema.scormRuntimeStates.state })
    .from(schema.scormRuntimeStates)
    .where(
      and(
        eq(schema.scormRuntimeStates.schoolId, input.schoolId),
        eq(schema.scormRuntimeStates.membershipId, access.value.membership.id),
        eq(schema.scormRuntimeStates.lessonId, access.value.lesson.id),
      ),
    )
    .limit(1);
  return { ok: true, value: cloneState(rows[0]?.state ?? DEFAULT_SCORM_STATE) };
}

export async function updateScormRuntimeState(
  db: AppDb,
  input: ScormRuntimeInput,
  updates: Record<string, string>,
  clock: Clock,
): Promise<
  { ok: true; value: ScormRuntimeStateDto } | { ok: false; error: PlatformError }
> {
  const updateEntries = Object.entries(updates);
  if (updateEntries.length === 0 || updateEntries.length > SCORM_MAX_UPDATES) {
    return invalid("invalid_update_count");
  }
  if (
    updateEntries.some(
      ([path, value]) => typeof value !== "string" || !pathSegments(path),
    )
  ) {
    return invalid("invalid_update_path");
  }

  const access = await loadScormLessonAccess(db, input, clock.now());
  if (!access.ok) return access;
  return db.transaction(async (tx) => {
    // Packages save several values at once. Each save rewrites the whole state,
    // so they take turns, or the later one would drop what the other saved.
    await tx
      .select({ id: schema.learnerMemberships.id })
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.id, access.value.membership.id))
      .for("no key update");
    const rows = await tx
      .select({ state: schema.scormRuntimeStates.state })
      .from(schema.scormRuntimeStates)
      .where(
        and(
          eq(schema.scormRuntimeStates.schoolId, input.schoolId),
          eq(schema.scormRuntimeStates.membershipId, access.value.membership.id),
          eq(schema.scormRuntimeStates.lessonId, access.value.lesson.id),
        ),
      )
      .limit(1);
    const state = cloneState(rows[0]?.state ?? DEFAULT_SCORM_STATE);
    for (const [path, value] of updateEntries) {
      if (!setNestedValue(state, path, value)) return invalid("invalid_update_path");
    }
    if (JSON.stringify(state).length > MAX_STATE_BYTES) {
      return invalid("scorm_state_too_large");
    }
    const now = clock.now();
    if (rows[0]) {
      await tx
        .update(schema.scormRuntimeStates)
        .set({ state, updatedAt: now })
        .where(
          and(
            eq(schema.scormRuntimeStates.schoolId, input.schoolId),
            eq(schema.scormRuntimeStates.membershipId, access.value.membership.id),
            eq(schema.scormRuntimeStates.lessonId, access.value.lesson.id),
          ),
        );
    } else {
      await tx.insert(schema.scormRuntimeStates).values({
        id: uuidv7(clock),
        schoolId: input.schoolId,
        membershipId: access.value.membership.id,
        lessonId: access.value.lesson.id,
        state,
        createdAt: now,
        updatedAt: now,
      });
    }
    return { ok: true as const, value: state };
  });
}

function attributeValue(attributes: string, name: string): string | null {
  const match = new RegExp(
    `(?:^|\\s)${name.replace(":", "\\:")}\\s*=\\s*[\\"']([^\\"']+)[\\"']`,
    "i",
  ).exec(attributes);
  return match?.[1] ?? null;
}

function safeManifestPath(value: string): string | null {
  if (
    !value ||
    value.includes("\\") ||
    value.startsWith("/") ||
    /^[a-zA-Z]:/.test(value)
  ) {
    return null;
  }
  const segments = value.split("/").filter(Boolean);
  if (
    segments.length === 0 ||
    segments.some((segment) => segment === "." || segment === "..")
  ) {
    return null;
  }
  return segments.join("/");
}

/** Splits a launch address such as `page.html?content=intro` into the file and
 * the query string or fragment the package reads when it starts. */
function launchAddress(href: string): { file: string | null; suffix: string } {
  const address = href.replaceAll("&amp;", "&");
  const end = address.search(/[?#]/);
  return end === -1
    ? { file: safeManifestPath(address), suffix: "" }
    : { file: safeManifestPath(address.slice(0, end)), suffix: address.slice(end) };
}

export function parseScormManifest(bytes: Uint8Array): ScormPackageInfoDto {
  if (bytes.byteLength > MAX_PACKAGE_BYTES) throw new Error("scorm_package_too_large");
  // Only the manifest is unpacked; the other entries are just listed.
  const names = new Set<string>();
  let manifestName: string | undefined;
  const files = unzipSync(bytes, {
    filter: (file) => {
      if (file.name.length === 0 || file.name.endsWith("/")) return false;
      names.add(file.name);
      if (manifestName || file.name.toLowerCase() !== "imsmanifest.xml") return false;
      if (Math.max(file.size, file.originalSize) > MAX_MANIFEST_BYTES) {
        throw new Error("scorm_manifest_too_large");
      }
      manifestName = file.name;
      return true;
    },
  });
  if (!manifestName) throw new Error("scorm_manifest_missing");
  const fileNames = [...names];
  const manifest = new TextDecoder().decode(files[manifestName]);
  const version: "1.2" | "2004" = isScorm2004(manifest) ? "2004" : "1.2";
  const resourceById = new Map<string, { href: string; isSco: boolean }>();
  for (const attributes of tagAttributes(manifest, "resource")) {
    const identifier = attributeValue(attributes, "identifier");
    const href = attributeValue(attributes, "href");
    if (!identifier || !href) continue;
    const scormType =
      attributeValue(attributes, "adlcp:scormtype") ??
      attributeValue(attributes, "adlcp:scormType") ??
      attributeValue(attributes, "scormtype") ??
      attributeValue(attributes, "scormType");
    resourceById.set(identifier, {
      href,
      isSco: scormType ? scormType.toLowerCase() !== "asset" : true,
    });
  }
  const scoResourceIds = new Set(
    [...resourceById.entries()]
      .filter(([, resource]) => resource.isSco)
      .map(([identifier]) => identifier),
  );
  const orderedLaunches: string[] = [];
  let objectives: string[] = [];
  for (
    let item = nextTag(manifest, "item");
    item;
    item = nextTag(manifest, "item", item.end)
  ) {
    const identifierRef = attributeValue(item.attributes, "identifierref");
    if (!identifierRef || !scoResourceIds.has(identifierRef)) continue;
    const resource = resourceById.get(identifierRef);
    if (!resource) continue;
    if (orderedLaunches.length === 0 && version === "2004") {
      objectives = itemObjectives(manifest, item.end).flatMap(
        (attributes) => attributeValue(attributes, "objectiveID") ?? [],
      );
    }
    orderedLaunches.push(resource.href);
  }
  if (orderedLaunches.length === 0) {
    const firstResource = [...resourceById.values()].find((resource) => resource.isSco);
    if (firstResource) orderedLaunches.push(firstResource.href);
  }
  const { file, suffix } = launchAddress(orderedLaunches[0] ?? "");
  if (!file) throw new Error("scorm_entry_point_missing");
  if (!fileNames.some((name) => name.toLowerCase() === file.toLowerCase())) {
    throw new ScormPackageValidationError("scorm_entry_point_not_found", {
      entryPoint: file,
    });
  }
  return {
    version,
    title: organizationTitle(manifest) ?? "Untitled SCORM Course",
    entryPoint: file + suffix,
    scoCount: orderedLaunches.length,
    fileCount: fileNames.length,
    objectives: [...new Set(objectives)],
  };
}

export async function processScormPackage(
  db: AppDb,
  ctx: AdminContext,
  lessonPublicId: string,
  mediaPublicId: string,
  client: {
    getAsset(input: { schoolId: string; mediaLitId: string }): Promise<{
      canonicalUrl: string;
      byteSize: number;
    }>;
  },
  clock: Clock,
): Promise<
  { ok: true; value: ScormPackageInfoDto } | { ok: false; error: PlatformError }
> {
  if (!ctx.tenantId || !ctx.permissions.has("products:write")) {
    return { ok: false, error: createPlatformError("forbidden") };
  }
  const rows = await db
    .select({ lesson: schema.lessons, media: schema.media })
    .from(schema.lessons)
    .innerJoin(
      schema.media,
      and(
        eq(schema.media.publicId, mediaPublicId),
        eq(schema.media.schoolId, ctx.tenantId),
        eq(schema.media.status, "active"),
      ),
    )
    .where(
      and(
        eq(schema.lessons.publicId, lessonPublicId),
        eq(schema.lessons.schoolId, ctx.tenantId),
        eq(schema.lessons.type, "scorm"),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return { ok: false, error: createPlatformError("not_found") };
  if (row.media.kind === "image") {
    return {
      ok: false,
      error: createPlatformError("validation_failed", {
        safeDetails: { reason: "scorm_media_must_be_a_package" },
      }),
    };
  }
  try {
    const asset = await client.getAsset({
      schoolId: ctx.tenantId,
      mediaLitId: row.media.mediaLitId,
    });
    if (asset.byteSize > MAX_PACKAGE_BYTES) {
      return {
        ok: false,
        error: createPlatformError("validation_failed", {
          safeDetails: { reason: "scorm_package_too_large" },
        }),
      };
    }
    const response = await fetch(asset.canonicalUrl, { redirect: "follow" });
    if (!response.ok) throw new Error("scorm_package_fetch_failed");
    const contentLength = Number(response.headers.get("content-length") ?? 0);
    if (contentLength > MAX_PACKAGE_BYTES) throw new Error("scorm_package_too_large");
    const bytes = new Uint8Array(await response.arrayBuffer());
    const packageInfo = parseScormManifest(bytes);
    const now = clock.now();
    const content = {
      ...(row.lesson.content ?? {}),
      mediaId: row.media.publicId,
      launchUrl: packageInfo.entryPoint,
      title: packageInfo.title,
      version: packageInfo.version,
      scoCount: packageInfo.scoCount,
      fileCount: packageInfo.fileCount,
      objectives: packageInfo.objectives,
    };
    await db.transaction(async (tx) => {
      await tx
        .update(schema.lessons)
        .set({ content, updatedAt: now })
        .where(eq(schema.lessons.id, row.lesson.id));
      // The player opens the lesson's own file, so the package becomes it.
      await replaceLessonMedia(tx as unknown as AppDb, row.lesson, row.media.id, clock);
    });
    return { ok: true, value: packageInfo };
  } catch (error) {
    const reason =
      error instanceof ScormPackageValidationError
        ? error.reason
        : error instanceof Error
          ? error.message
          : "scorm_package_invalid";
    const details =
      error instanceof ScormPackageValidationError ? error.details : undefined;
    if (reason === "scorm_package_too_large") {
      return {
        ok: false,
        error: createPlatformError("validation_failed", {
          safeDetails: { reason, ...details },
        }),
      };
    }
    if (
      reason === "scorm_manifest_missing" ||
      reason === "scorm_entry_point_missing" ||
      reason === "scorm_entry_point_not_found"
    ) {
      return {
        ok: false,
        error: createPlatformError("validation_failed", {
          safeDetails: { reason, ...details },
        }),
      };
    }
    return { ok: false, error: createPlatformError("internal_error") };
  }
}
