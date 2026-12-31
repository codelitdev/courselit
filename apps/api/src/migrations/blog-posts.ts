/**
 * v0 blog posts → blog posts. v0 keeps a post as a course of type `blog`:
 * its `description` is the body (a Tiptap document as a JSON string), with a
 * title, slug, tags, cover image and author.
 *
 * - A post keeps its courseId as its public ID, and its slug unless another
 *   post already has it.
 * - A published, public post is published, dated when it was created. v0
 *   could also publish a post as unlisted (reachable by link, left off the
 *   blog list); 1.0 has no such state, so it comes in as a draft, with a
 *   warning, for the owner to decide.
 * - v0 gave every product a payment plan, posts included. Posts have no
 *   price in 1.0, so those plans are counted and not imported.
 */
import { type Clock, uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import { mediaRefFromCatalog } from "../media.js";
import type { AppDb } from "../types.js";
import { slugify } from "@courselit/api-contract/slugs";
import { blogSlugTaken, uniqueSlug } from "../website.js";
import {
  firstText,
  importMainBlogDocument,
  type LessonImportWarning,
} from "./lesson-pages.js";
import { resolveCreator } from "./products.js";
import { catalogV0Media, parseV0Image } from "./v0-media.js";
import { mappedInSchool } from "./scope.js";

const SOURCE_SYSTEM = "courselit-mongo";
const COURSE_COLLECTION = "courses";
const EXCERPT_MAX_LENGTH = 200;

type JsonRecord = Record<string, unknown>;

export type BlogImportCounts = {
  seen: number;
  ready: number;
  imported: number;
  alreadyMapped: number;
  rejected: number;
  published: number;
  drafts: number;
  /** v0's payment plans for posts, which 1.0 has no use for. */
  plansNotImported: number;
};

export type BlogImportRejection = {
  sourceId: string | null;
  code:
    | "invalid_record"
    | "invalid_legacy_id"
    | "invalid_course_id"
    | "invalid_title"
    | "invalid_description"
    | "invalid_timestamp"
    | "duplicate_source_id"
    | "school_mapping_missing"
    | "mapping_target_missing"
    | "blog_conflict";
  details?: Record<string, string | number | boolean | null>;
};

export type BlogImportWarning = {
  sourceId: string;
  code:
    | LessonImportWarning
    | "featured_image_invalid"
    | "blog_unlisted_as_draft"
    | "slug_changed"
    | "author_not_found";
};

export type BlogImportResult = {
  runId: string;
  sourceSystem: string;
  mode: "dry_run" | "apply";
  status: "succeeded";
  counts: BlogImportCounts;
  rejectionByCode: Record<string, number>;
  rejections: BlogImportRejection[];
  warnings: BlogImportWarning[];
};

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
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

/** v0 courses that are blog posts. */
export function isV0BlogPost(course: unknown): boolean {
  return stringValue(asRecord(course)?.type)?.toLowerCase() === "blog";
}

function excerptOf(content: JsonRecord): string | null {
  const text = firstText(content);
  if (!text) return null;
  return text.length <= EXCERPT_MAX_LENGTH
    ? text
    : `${text.slice(0, EXCERPT_MAX_LENGTH - 1).trimEnd()}…`;
}

type NormalizedPost = {
  sourceId: string;
  courseId: string;
  domainId: string;
  creatorId: string | null;
  title: string;
  slug: string;
  content: JsonRecord;
  excerpt: string | null;
  tags: string[];
  featuredImage: ReturnType<typeof parseV0Image>;
  publish: boolean;
  createdAt: Date;
  updatedAt: Date;
  warnings: BlogImportWarning["code"][];
};

function normalizePost(
  raw: unknown,
  now: Date,
): { ok: true; value: NormalizedPost } | { ok: false; error: BlogImportRejection } {
  const object = asRecord(raw);
  if (!object) return { ok: false, error: { sourceId: null, code: "invalid_record" } };
  const sourceId = idValue(object._id ?? object.id ?? object.courseId);
  if (!sourceId) return { ok: false, error: { sourceId: null, code: "invalid_legacy_id" } };
  const courseId = stringValue(object.courseId);
  if (!courseId) return { ok: false, error: { sourceId, code: "invalid_course_id" } };
  const domainId = idValue(object.domain);
  if (!domainId) return { ok: false, error: { sourceId, code: "invalid_record" } };
  const title = stringValue(object.title);
  if (!title) return { ok: false, error: { sourceId, code: "invalid_title" } };
  if (object.description !== undefined && object.description !== null) {
    if (typeof object.description !== "string") {
      return { ok: false, error: { sourceId, code: "invalid_description" } };
    }
  }
  const createdAt = object.createdAt === undefined ? now : dateValue(object.createdAt);
  const updatedAt = object.updatedAt === undefined ? now : dateValue(object.updatedAt);
  if (!createdAt || !updatedAt) {
    return { ok: false, error: { sourceId, code: "invalid_timestamp" } };
  }
  const warnings: BlogImportWarning["code"][] = [];
  const body = importMainBlogDocument(
    typeof object.description === "string" ? object.description : "",
  );
  warnings.push(...body.warnings);
  const featuredImage = object.featuredImage ? parseV0Image(object.featuredImage) : null;
  if (object.featuredImage && !featuredImage) warnings.push("featured_image_invalid");
  const published = object.published === true;
  const listed = stringValue(object.privacy)?.toLowerCase() === "public";
  if (published && !listed) warnings.push("blog_unlisted_as_draft");
  const tags = Array.isArray(object.tags)
    ? [...new Set(object.tags.map(stringValue).filter((tag): tag is string => Boolean(tag)))]
    : [];
  return {
    ok: true,
    value: {
      sourceId,
      courseId,
      domainId,
      creatorId: stringValue(object.creatorId),
      title,
      slug: slugify(stringValue(object.slug) ?? title) || slugify(title) || "post",
      content: body.content,
      excerpt: excerptOf(body.content),
      tags,
      featuredImage,
      publish: published && listed,
      createdAt,
      updatedAt,
      warnings,
    },
  };
}

export async function importLegacyBlogPosts(
  db: AppDb,
  input: {
    /** v0 courses; only blog posts are read. */
    courses: readonly unknown[];
    /** v0 payment plans; those of blog posts are counted. */
    plans?: readonly unknown[];
    clock: Clock;
    mode?: "dry_run" | "apply";
    sourceSystem?: string;
    /** Refer only to records imported into this school (see scope.ts). */
    schoolId?: string;
  },
): Promise<BlogImportResult> {
  const now = input.clock.now();
  const mode = input.mode ?? "dry_run";
  const sourceSystem = input.sourceSystem ?? SOURCE_SYSTEM;
  const runId = uuidv7(input.clock);
  const posts = input.courses.filter(isV0BlogPost);
  const postCourseIds = new Set(
    posts.map((post) => stringValue(asRecord(post)?.courseId)).filter(Boolean),
  );
  const counts: BlogImportCounts = {
    seen: posts.length,
    ready: 0,
    imported: 0,
    alreadyMapped: 0,
    rejected: 0,
    published: 0,
    drafts: 0,
    plansNotImported: (input.plans ?? []).filter((plan) =>
      postCourseIds.has(stringValue(asRecord(plan)?.entityId)),
    ).length,
  };
  const rejectionByCode: Record<string, number> = {};
  const rejections: BlogImportRejection[] = [];
  const warnings: BlogImportWarning[] = [];
  const sourceIds = new Set<string>();
  const persistable = () => ({
    ...counts,
    ...Object.fromEntries(
      Object.entries(rejectionByCode).map(([code, count]) => [`rejected_${code}`, count]),
    ),
  });
  const reject = (item: BlogImportRejection) => {
    rejections.push(item);
    counts.rejected += 1;
    rejectionByCode[item.code] = (rejectionByCode[item.code] ?? 0) + 1;
  };

  await db.insert(schema.migrationRuns).values({
    id: runId,
    sourceSystem,
    scope: "blog_posts",
    mode,
    status: "running",
    counts: persistable(),
    startedAt: now,
  });

  try {
    for (const raw of posts) {
      const normalized = normalizePost(raw, now);
      if (!normalized.ok) {
        reject(normalized.error);
        continue;
      }
      const post = normalized.value;
      if (sourceIds.has(post.sourceId)) {
        reject({ sourceId: post.sourceId, code: "duplicate_source_id" });
        continue;
      }
      sourceIds.add(post.sourceId);

      const [mapping] = await db
        .select({ targetId: schema.migrationMappings.targetId })
        .from(schema.migrationMappings)
        .where(
          and(
            eq(schema.migrationMappings.sourceSystem, sourceSystem),
            eq(schema.migrationMappings.sourceCollection, COURSE_COLLECTION),
            eq(schema.migrationMappings.sourceId, post.sourceId),
            eq(schema.migrationMappings.targetTable, "blog_posts"),
          ),
        )
        .limit(1);
      if (mapping) {
        const [target] = await db
          .select({ id: schema.blogPosts.id })
          .from(schema.blogPosts)
          .where(eq(schema.blogPosts.id, mapping.targetId))
          .limit(1);
        if (target) counts.alreadyMapped += 1;
        else reject({ sourceId: post.sourceId, code: "mapping_target_missing" });
        continue;
      }

      const [school] = await db
        .select({ id: schema.schools.id, subdomain: schema.schools.subdomain })
        .from(schema.migrationMappings)
        .innerJoin(schema.schools, eq(schema.schools.id, schema.migrationMappings.schoolId))
        .where(
          and(
            eq(schema.migrationMappings.sourceSystem, sourceSystem),
            eq(schema.migrationMappings.sourceCollection, "domains"),
            eq(schema.migrationMappings.sourceId, post.domainId),
            eq(schema.migrationMappings.targetTable, "schools"),
            mappedInSchool(input.schoolId),
          ),
        )
        .limit(1);
      if (!school) {
        reject({ sourceId: post.sourceId, code: "school_mapping_missing" });
        continue;
      }
      const [taken] = await db
        .select({ id: schema.blogPosts.id })
        .from(schema.blogPosts)
        .where(eq(schema.blogPosts.publicId, post.courseId))
        .limit(1);
      if (taken) {
        reject({ sourceId: post.sourceId, code: "blog_conflict" });
        continue;
      }

      // A post keeps its author when v0's user moved; otherwise it has none.
      const [creator] = post.creatorId
        ? await resolveCreator(db, sourceSystem, post.creatorId, input.schoolId)
        : [];
      const [author] = creator
        ? await db
            .select({ id: schema.schoolAccounts.id })
            .from(schema.schoolAccounts)
            .where(
              and(
                eq(schema.schoolAccounts.schoolId, school.id),
                eq(schema.schoolAccounts.userId, creator.id),
              ),
            )
            .limit(1)
        : [];
      if (!author) post.warnings.push("author_not_found");
      const slug = await uniqueSlug(post.slug, (candidate) =>
        blogSlugTaken(db, school.id, candidate),
      );
      if (slug !== post.slug) post.warnings.push("slug_changed");

      counts.ready += 1;
      for (const code of new Set(post.warnings)) warnings.push({ sourceId: post.sourceId, code });
      if (post.publish) counts.published += 1;
      else counts.drafts += 1;
      if (mode === "dry_run") continue;

      const id = uuidv7(input.clock);
      const artwork = post.featuredImage
        ? await catalogV0Media(db, {
            schoolId: school.id,
            // v0 uploaded under the school's subdomain, its MediaLit group.
            group: school.subdomain,
            media: post.featuredImage,
            createdBy: creator?.id ?? null,
            clock: input.clock,
          })
        : null;
      const featuredImage = artwork ? mediaRefFromCatalog(artwork) : null;
      const meta = { tags: post.tags };
      await db.insert(schema.blogPosts).values({
        id,
        publicId: post.courseId,
        schoolId: school.id,
        authorSchoolAccountId: author?.id ?? null,
        slug,
        draftTitle: post.title,
        draftContent: post.content,
        draftExcerpt: post.excerpt,
        draftFeaturedImage: featuredImage,
        draftMeta: meta,
        ...(post.publish
          ? {
              title: post.title,
              content: post.content,
              excerpt: post.excerpt,
              featuredImage,
              meta,
              // v0 has no publish date, and its data migrations touched
              // `updatedAt`; a post's creation is the closest to it.
              publishedAt: post.createdAt,
            }
          : {}),
        createdAt: post.createdAt,
        updatedAt: post.updatedAt,
      });
      if (artwork) {
        await db.insert(schema.mediaReferences).values({
          id: uuidv7(input.clock),
          schoolId: school.id,
          mediaId: artwork.id,
          resourceType: "blog_artwork",
          resourceInternalId: id,
          resourcePublicId: post.courseId,
          createdAt: now,
          updatedAt: now,
        });
      }
      await db.insert(schema.migrationMappings).values({
        id: uuidv7(input.clock),
        sourceSystem,
        sourceCollection: COURSE_COLLECTION,
        sourceId: post.sourceId,
        targetTable: "blog_posts",
        targetId: id,
        schoolId: school.id,
        runId,
        createdAt: now,
      });
      counts.imported += 1;
    }
    if (rejections.length > 0) {
      await db.insert(schema.migrationRejections).values(
        rejections.map((item) => ({
          id: uuidv7(input.clock),
          runId,
          sourceSystem,
          sourceCollection: COURSE_COLLECTION,
          sourceId: item.sourceId,
          code: item.code,
          details: item.details ?? {},
          createdAt: now,
        })),
      );
    }
    await db
      .update(schema.migrationRuns)
      .set({ status: "succeeded", counts: persistable(), completedAt: input.clock.now() })
      .where(eq(schema.migrationRuns.id, runId));
  } catch (error) {
    await db
      .update(schema.migrationRuns)
      .set({
        status: "failed",
        counts: persistable(),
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
  };
}
