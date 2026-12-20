/**
 * A v0 school's certificate templates (`certificatetemplates`), one per
 * course, into 1.0's product certificate templates. The fields are the same
 * in both: title, subtitle, description, the signer's name and designation,
 * and a signature image and a logo, cataloged like the school's other v0
 * files. Runs after products and before enrolments, so the certificates the
 * enrolments step issues find their course's template.
 */
import { type Clock, createPublicId, uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import type { AppDb } from "../types.js";
import { catalogV0Media, parseV0Image } from "./v0-media.js";

const SOURCE_SYSTEM = "courselit-mongo";
const COLLECTION = "certificatetemplates";

type JsonRecord = Record<string, unknown>;

export type CertificateTemplateRejection = {
  sourceCollection: string;
  sourceId: string | null;
  code:
    | "invalid_record"
    | "product_mapping_missing"
    | "product_not_course"
    | "duplicate_product";
  details: Record<string, string | null>;
};

export type CertificateTemplateWarning = {
  sourceId: string;
  code: "certificate_image_invalid";
};

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function idOf(value: unknown): string | null {
  const record = asRecord(value);
  if (record && typeof record.$oid === "string") return record.$oid;
  return text(value) || null;
}

function dateOf(value: unknown): Date | null {
  const record = asRecord(value);
  const raw = record?.$date ?? value;
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const date = new Date(raw);
  return Number.isFinite(date.getTime()) ? date : null;
}

export async function importLegacyCertificateTemplates(
  db: AppDb,
  input: {
    schoolId: string;
    /** The v0 school's name, the MediaLit group of its files. */
    group: string;
    templates: readonly unknown[];
    clock: Clock;
    mode: "dry_run" | "apply";
    sourceSystem?: string;
  },
) {
  const now = input.clock.now();
  const sourceSystem = input.sourceSystem ?? SOURCE_SYSTEM;
  const runId = uuidv7(input.clock);
  const counts = {
    seen: input.templates.length,
    ready: 0,
    imported: 0,
    alreadyMapped: 0,
    rejected: 0,
    templates: 0,
  };
  const rejectionByCode: Record<string, number> = {};
  const rejections: CertificateTemplateRejection[] = [];
  const warnings: CertificateTemplateWarning[] = [];
  const reject = (
    sourceId: string | null,
    code: CertificateTemplateRejection["code"],
    details: CertificateTemplateRejection["details"] = {},
  ) => {
    rejections.push({ sourceCollection: COLLECTION, sourceId, code, details });
    counts.rejected += 1;
    rejectionByCode[code] = (rejectionByCode[code] ?? 0) + 1;
  };

  await db.insert(schema.migrationRuns).values({
    id: runId,
    sourceSystem,
    scope: "certificate_templates",
    mode: input.mode,
    status: "running",
    counts: {},
    startedAt: now,
  });

  const productsDone = new Set<string>();
  for (const raw of input.templates) {
    const record = asRecord(raw);
    const sourceId = idOf(record?.templateId) ?? idOf(record?._id);
    const courseId = text(record?.courseId);
    if (!record || !sourceId || !courseId) {
      reject(sourceId, "invalid_record");
      continue;
    }
    const [mapped] = await db
      .select({ id: schema.migrationMappings.id })
      .from(schema.migrationMappings)
      .where(
        and(
          eq(schema.migrationMappings.sourceSystem, sourceSystem),
          eq(schema.migrationMappings.sourceCollection, COLLECTION),
          eq(schema.migrationMappings.sourceId, sourceId),
        ),
      )
      .limit(1);
    if (mapped) {
      counts.alreadyMapped += 1;
      continue;
    }
    // Imported products keep v0's course ID as their public ID.
    const [product] = await db
      .select({
        id: schema.products.id,
        kind: schema.products.kind,
        createdBy: schema.products.createdBy,
      })
      .from(schema.products)
      .where(and(eq(schema.products.schoolId, input.schoolId), eq(schema.products.publicId, courseId)))
      .limit(1);
    if (!product) {
      reject(sourceId, "product_mapping_missing", { courseId });
      continue;
    }
    if (product.kind !== "course") {
      reject(sourceId, "product_not_course", { courseId });
      continue;
    }
    if (productsDone.has(product.id)) {
      reject(sourceId, "duplicate_product", { courseId });
      continue;
    }
    productsDone.add(product.id);
    counts.ready += 1;
    if (input.mode !== "apply") continue;

    const images: Array<{ role: "signature_image" | "logo"; mediaId: string; publicId: string }> = [];
    for (const [role, value] of [
      ["signature_image", record.signatureImage],
      ["logo", record.logo],
    ] as const) {
      if (!value) continue;
      const media = parseV0Image(value);
      if (!media) {
        warnings.push({ sourceId, code: "certificate_image_invalid" });
        continue;
      }
      const row = await catalogV0Media(db, {
        schoolId: input.schoolId,
        group: input.group,
        media,
        createdBy: product.createdBy,
        clock: input.clock,
      });
      images.push({ role, mediaId: row.id, publicId: row.publicId });
    }
    const imageId = (role: string) => images.find((image) => image.role === role)?.publicId ?? null;
    const id = uuidv7(input.clock);
    const publicId = createPublicId("ctm", input.clock);
    const createdAt = dateOf(record.createdAt) ?? now;
    const inserted = await db
      .insert(schema.certificateTemplates)
      .values({
        id,
        publicId,
        schoolId: input.schoolId,
        productId: product.id,
        name: `product:${courseId}`,
        // The shape a save of the product's template stores (certificates.ts).
        template: JSON.stringify({
          title: text(record.title),
          subtitle: text(record.subtitle),
          description: text(record.description),
          signatureName: text(record.signatureName),
          signatureDesignation: text(record.signatureDesignation),
          signatureImageId: imageId("signature_image"),
          logoId: imageId("logo"),
        }),
        createdBy: product.createdBy,
        createdAt,
        updatedAt: dateOf(record.updatedAt) ?? createdAt,
      })
      .onConflictDoNothing()
      .returning({ id: schema.certificateTemplates.id });
    if (!inserted[0]) {
      counts.alreadyMapped += 1;
      continue;
    }
    const seenMedia = new Set<string>();
    for (const image of images) {
      if (seenMedia.has(image.mediaId)) continue;
      seenMedia.add(image.mediaId);
      await db.insert(schema.mediaReferences).values({
        id: uuidv7(input.clock),
        schoolId: input.schoolId,
        mediaId: image.mediaId,
        resourceType: "certificate_template",
        resourceInternalId: id,
        resourcePublicId: publicId,
        parentResourceInternalId: image.role,
        parentResourcePublicId: image.role,
        createdAt: now,
        updatedAt: now,
      });
    }
    await db.insert(schema.migrationMappings).values({
      id: uuidv7(input.clock),
      sourceSystem,
      sourceCollection: COLLECTION,
      sourceId,
      targetTable: "certificate_templates",
      targetId: id,
      schoolId: input.schoolId,
      runId,
      createdAt: now,
    });
    counts.templates += 1;
    counts.imported += 1;
  }

  if (rejections.length > 0) {
    await db.insert(schema.migrationRejections).values(
      rejections.map((item) => ({
        id: uuidv7(input.clock),
        runId,
        sourceSystem,
        sourceCollection: item.sourceCollection,
        sourceId: item.sourceId,
        code: item.code,
        details: item.details,
        createdAt: now,
      })),
    );
  }
  await db
    .update(schema.migrationRuns)
    .set({ status: "succeeded", counts: { ...counts }, completedAt: input.clock.now() })
    .where(eq(schema.migrationRuns.id, runId));
  return { runId, counts, rejectionByCode, rejections, warnings };
}
