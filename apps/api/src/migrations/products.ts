import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  type Clock,
  uuidv7,
} from "@codelitdev/platform";
import { normalizeQuiz } from "@courselit/api-contract/quiz";
import { and, eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import type { AppDb } from "../types.js";
import { importMainLesson, type LessonImportWarning, type MainLessonType } from "./lesson-pages.js";
import { LESSON_MEDIA_ACCEPT, mediaMatchesAcceptedTypes } from "@courselit/lesson-content";
import { mediaRefFromCatalog } from "../media.js";
import {
  catalogV0Media,
  parseV0Image,
  parseV0Media,
  type V0Media,
  v0ScormPackage,
} from "./v0-media.js";
import { mappedInSchool } from "./scope.js";

const SOURCE_SYSTEM = "courselit-mongo";
const COURSE_COLLECTION = "courses";
const LESSON_COLLECTION = "lessons";

type JsonRecord = Record<string, unknown>;

export type ProductImportCounts = {
  seen: number;
  ready: number;
  imported: number;
  alreadyMapped: number;
  rejected: number;
  sectionsImported: number;
  lessonsImported: number;
};

export type ProductImportRejection = {
  sourceId: string | null;
  code:
    | "invalid_record"
    | "invalid_legacy_id"
    | "invalid_course_id"
    | "invalid_product_type"
    | "invalid_title"
    | "invalid_slug"
    | "invalid_description"
    | "invalid_privacy"
    | "invalid_timestamp"
    | "invalid_groups"
    | "invalid_group"
    | "duplicate_group_id"
    | "invalid_group_lesson_order"
    | "invalid_drip"
    | "creator_not_found"
    | "school_mapping_missing"
    | "product_conflict"
    | "duplicate_source_id"
    | "mapping_target_missing"
    | "invalid_lessons"
    | "lesson_course_mismatch"
    | "duplicate_lesson_id"
    | "invalid_lesson"
    | "invalid_lesson_type"
    | "invalid_lesson_content"
    | "lesson_group_missing";
  details: Record<string, string | number | boolean | null>;
};

/**
 * Main stores a quiz as `{ questions: [{ text, options: [{ text,
 * correctAnswer }] }], requiresPassingGrade, passingGrade }`. The rewrite's
 * quiz has IDs and a nullable pass mark, so main's ungraded quizzes (whose
 * attempts always passed) import with no pass mark. IDs are generated.
 */
export function quizFromMainContent(content: JsonRecord) {
  const questions = Array.isArray(content.questions)
    ? content.questions.map((question) => {
        const record = asRecord(question);
        if (!record) return question;
        return {
          text: record.text,
          options: Array.isArray(record.options)
            ? record.options.map((option) => {
                const optionRecord = asRecord(option);
                return optionRecord
                  ? { text: optionRecord.text, correct: optionRecord.correctAnswer === true }
                  : option;
              })
            : record.options,
        };
      })
    : content.questions;
  return normalizeQuiz({
    questions,
    passingGrade:
      content.requiresPassingGrade === true && typeof content.passingGrade === "number"
        ? content.passingGrade
        : null,
  });
}

/** What the import left out of a product or lesson it still imported. */
export type ProductMediaWarning =
  | "missing_lesson"
  | "featured_image_invalid"
  | "lesson_media_invalid"
  | "lesson_media_type_mismatch"
  | "lesson_media_unused"
  | "scorm_launch_missing"
  /** A section's drip delay wasn't whole seconds: it unlocks up to a second later. */
  | "drip_rounded"
  /** The lesson's content couldn't be read: it moves empty, as a draft. */
  | "lesson_content_dropped";

/** Something the import changed in a product or lesson it still imported
 * (section 8). `lessonId` is absent for the product itself. */
export type ProductImportWarning = {
  sourceId: string;
  lessonId?: string;
  code: LessonImportWarning | ProductMediaWarning;
};

export type ProductImportResult = {
  runId: string;
  sourceSystem: string;
  mode: "dry_run" | "apply";
  status: "succeeded";
  counts: ProductImportCounts;
  rejectionByCode: Record<string, number>;
  rejections: ProductImportRejection[];
  warnings: ProductImportWarning[];
};

export type LegacyProductExport = {
  courses: readonly unknown[];
  lessons: readonly unknown[];
};

type NormalizedDrip = {
  enabled: boolean;
  /** Whether learners are told when the section unlocks. */
  email: boolean;
  type: "relative-date" | "exact-date" | null;
  delaySeconds: number | null;
  at: Date | null;
};

type NormalizedGroup = {
  sourceId: string;
  title: string;
  position: number;
  drip: NormalizedDrip;
  lessonOrder: string[];
};

type NormalizedLesson = {
  sourceId: string;
  title: string;
  type: "page" | "scorm" | "file";
  content: Record<string, unknown>;
  warnings: LessonImportWarning[];
  requiresEnrollment: boolean;
  status: "draft" | "published";
  groupId: string;
  position: number;
  /** The lesson's v0 file, for its `lesson_media` (file and SCORM lessons)
   * or the empty media slots of its page blocks. */
  media: V0Media | null;
  /** Images uploaded to v0's MediaLit, used by the page's image blocks. */
  images: V0Media[];
};

/** Page blocks the lesson converter leaves for the v0 lesson's file. */
const MEDIA_SLOT_BLOCKS = ["video", "audio", "pdf", "file"] as const;

function mediaSlots(content: Record<string, unknown>): Array<{ type: string; attrs: JsonRecord }> {
  const blocks = Array.isArray(content.content) ? content.content : [];
  return blocks.filter(
    (block): block is { type: string; attrs: JsonRecord } =>
      !!block &&
      typeof block === "object" &&
      (MEDIA_SLOT_BLOCKS as readonly string[]).includes((block as JsonRecord).type as string) &&
      !!asRecord((block as JsonRecord).attrs) &&
      ((block as { attrs: JsonRecord }).attrs.media ?? null) === null,
  );
}

const SCORM_ACCEPT = [".zip", "application/zip", "application/x-zip-compressed", "application/octet-stream"];

/** Where a lesson's v0 file goes, or why it can't. */
function placeLessonMedia(
  type: NormalizedLesson["type"],
  content: Record<string, unknown>,
  media: V0Media,
): ProductMediaWarning | null {
  const file = { fileName: media.fileName, mimeType: media.mimeType };
  if (type === "file") return null;
  if (type === "scorm") {
    return mediaMatchesAcceptedTypes(file, SCORM_ACCEPT) ? null : "lesson_media_type_mismatch";
  }
  const slots = mediaSlots(content);
  if (slots.length === 0) return "lesson_media_unused";
  return slots.every((slot) => mediaMatchesAcceptedTypes(file, LESSON_MEDIA_ACCEPT[slot.type] ?? []))
    ? null
    : "lesson_media_type_mismatch";
}

type NormalizedProduct = {
  sourceId: string;
  courseId: string;
  kind: "course" | "download";
  title: string;
  slug: string;
  description: string;
  privacy: "public" | "unlisted";
  leadMagnet: boolean;
  certificate: boolean;
  discussions: boolean;
  published: boolean;
  creatorId: string;
  domainId: string;
  createdAt: Date;
  updatedAt: Date;
  groups: NormalizedGroup[];
  lessons: NormalizedLesson[];
  featuredImage: V0Media | null;
  mediaWarnings: Array<{ lessonId?: string; code: ProductMediaWarning }>;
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

function booleanOrDefault(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function rejection(
  sourceId: string | null,
  code: ProductImportRejection["code"],
  details: ProductImportRejection["details"] = {},
): ProductImportRejection {
  return { sourceId, code, details };
}

function countRejection(
  counts: ProductImportCounts,
  rejectionByCode: Record<string, number>,
  item: ProductImportRejection,
) {
  counts.rejected += 1;
  rejectionByCode[item.code] = (rejectionByCode[item.code] ?? 0) + 1;
}

function persistableCounts(
  counts: ProductImportCounts,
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

/**
 * A lesson's content as an object. v0 stored some as a JSON string, and some
 * older lessons as plain text, which becomes paragraphs. Null when it is
 * neither.
 */
function lessonContentRecord(value: unknown): JsonRecord | null {
  const record = asRecord(value);
  if (record) return record;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return {};
  try {
    return asRecord(JSON.parse(text));
  } catch {
    const paragraphs = text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => ({ type: "paragraph", content: [{ type: "text", text: line }] }));
    return { type: "doc", content: paragraphs };
  }
}

function normalizeDrip(
  raw: unknown,
  sourceId: string,
  warn: (code: ProductMediaWarning) => void,
):
  | { ok: true; value: NormalizedDrip }
  | { ok: false; error: ProductImportRejection } {
  if (raw === undefined || raw === null) {
    return {
      ok: true,
      value: { enabled: false, email: false, type: null, delaySeconds: null, at: null },
    };
  }
  const drip = asRecord(raw);
  if (!drip) {
    return { ok: false, error: rejection(sourceId, "invalid_drip") };
  }
  if (drip.status !== true) {
    return {
      ok: true,
      value: { enabled: false, email: false, type: null, delaySeconds: null, at: null },
    };
  }
  const type = stringValue(drip.type);
  // The legacy queue emailed learners whenever a section's email had a
  // subject and content. Its wording isn't kept: the target sends CourseLit's
  // standard, translated unlock email instead (docs/wip/plan-limits.md).
  const legacyEmail = asRecord(drip.email);
  const email = Boolean(legacyEmail?.subject && legacyEmail?.content);
  if (type === "relative-date") {
    if (typeof drip.delayInMillis !== "number" || !Number.isFinite(drip.delayInMillis)) {
      return { ok: false, error: rejection(sourceId, "invalid_drip") };
    }
    // 1.0 counts drip delays in whole seconds: round up, so a section
    // never unlocks earlier than it did in v0. A negative delay unlocked
    // right away.
    const delayInMillis = Math.max(0, drip.delayInMillis);
    const delaySeconds = Math.ceil(delayInMillis / 1000);
    if (delaySeconds * 1000 !== drip.delayInMillis) warn("drip_rounded");
    return {
      ok: true,
      value: { enabled: true, email, type, delaySeconds, at: null },
    };
  }
  if (type === "exact-date") {
    const at = dateValue(drip.dateInUTC);
    if (!at) return { ok: false, error: rejection(sourceId, "invalid_drip") };
    return {
      ok: true,
      value: { enabled: true, email, type, delaySeconds: null, at },
    };
  }
  return { ok: false, error: rejection(sourceId, "invalid_drip") };
}

function normalizeGroups(
  raw: unknown,
  sourceId: string,
  warn: (code: ProductMediaWarning) => void,
): { ok: true; value: NormalizedGroup[] } | { ok: false; error: ProductImportRejection } {
  if (raw === undefined || raw === null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) {
    return { ok: false, error: rejection(sourceId, "invalid_groups") };
  }
  const seen = new Set<string>();
  const groups: Array<NormalizedGroup & { sourceIndex: number }> = [];
  for (const [sourceIndex, value] of raw.entries()) {
    const group = asRecord(value);
    if (!group) {
      return { ok: false, error: rejection(sourceId, "invalid_group") };
    }
    const groupId = idValue(group._id ?? group.id);
    const title = stringValue(group.name);
    const rank = group.rank;
    if (!groupId || !title || typeof rank !== "number" || !Number.isFinite(rank)) {
      return { ok: false, error: rejection(sourceId, "invalid_group") };
    }
    if (seen.has(groupId)) {
      return {
        ok: false,
        error: rejection(sourceId, "duplicate_group_id", { groupId }),
      };
    }
    seen.add(groupId);
    const lessonOrder = group.lessonsOrder;
    if (
      lessonOrder !== undefined &&
      (!Array.isArray(lessonOrder) ||
        lessonOrder.some((lessonId) => typeof lessonId !== "string" || !lessonId.trim()))
    ) {
      return { ok: false, error: rejection(sourceId, "invalid_group_lesson_order") };
    }
    const drip = normalizeDrip(group.drip, sourceId, warn);
    if (!drip.ok) return drip;
    groups.push({
      sourceId: groupId,
      title,
      position: rank,
      drip: drip.value,
      lessonOrder: (lessonOrder as string[] | undefined)?.map((item) => item.trim()) ?? [],
      sourceIndex,
    });
  }
  groups.sort((left, right) => left.position - right.position || left.sourceIndex - right.sourceIndex);
  return {
    ok: true,
    value: groups.map(({ sourceIndex: _sourceIndex, position: _rank, ...group }, index) => ({
      ...group,
      position: index + 1,
    })),
  };
}

function normalizeProduct(
  raw: unknown,
  lessonsByCourse: Map<string, unknown[]>,
  now: Date,
):
  | { ok: true; value: NormalizedProduct }
  | { ok: false; error: ProductImportRejection } {
  const object = asRecord(raw);
  if (!object) return { ok: false, error: rejection(null, "invalid_record") };
  const sourceId = idValue(object._id ?? object.id ?? object.courseId);
  if (!sourceId) return { ok: false, error: rejection(null, "invalid_legacy_id") };
  const courseId = stringValue(object.courseId);
  if (!courseId) return { ok: false, error: rejection(sourceId, "invalid_course_id") };
  const sourceType = stringValue(object.type)?.toLowerCase();
  if (sourceType !== "course" && sourceType !== "download") {
    return {
      ok: false,
      error: rejection(sourceId, "invalid_product_type", { value: sourceType ?? null }),
    };
  }
  const title = stringValue(object.title);
  if (!title) return { ok: false, error: rejection(sourceId, "invalid_title") };
  const slug = stringValue(object.slug);
  if (!slug) return { ok: false, error: rejection(sourceId, "invalid_slug") };
  if (object.description !== undefined && typeof object.description !== "string") {
    return { ok: false, error: rejection(sourceId, "invalid_description") };
  }
  const privacy = stringValue(object.privacy)?.toLowerCase() || "unlisted";
  if (privacy !== "public" && privacy !== "unlisted") {
    return { ok: false, error: rejection(sourceId, "invalid_privacy") };
  }
  const creatorId = stringValue(object.creatorId);
  const domainId = idValue(object.domain);
  if (!creatorId || !domainId) {
    return { ok: false, error: rejection(sourceId, "invalid_record") };
  }
  const createdAt = object.createdAt === undefined ? now : dateValue(object.createdAt);
  const updatedAt = object.updatedAt === undefined ? now : dateValue(object.updatedAt);
  if (!createdAt || !updatedAt) {
    return { ok: false, error: rejection(sourceId, "invalid_timestamp") };
  }
  const mediaWarnings: NormalizedProduct["mediaWarnings"] = [];
  let featuredImage: V0Media | null = null;
  if (object.featuredImage) {
    featuredImage = parseV0Image(object.featuredImage);
    if (!featuredImage) mediaWarnings.push({ code: "featured_image_invalid" });
  }
  const groupsResult = normalizeGroups(object.groups, sourceId, (code) => {
    if (!mediaWarnings.some((item) => !item.lessonId && item.code === code)) {
      mediaWarnings.push({ code });
    }
  });
  if (!groupsResult.ok) return groupsResult;
  const groups = groupsResult.value;
  const sourceLessonRefs = object.lessons;
  if (
    sourceLessonRefs !== undefined &&
    (!Array.isArray(sourceLessonRefs) ||
      sourceLessonRefs.some(
        (lessonId) => typeof lessonId !== "string" || !lessonId.trim(),
      ))
  ) {
    return { ok: false, error: rejection(sourceId, "invalid_lessons") };
  }
  const courseLessons = lessonsByCourse.get(courseId) ?? [];
  const lessonRecords = new Map<string, JsonRecord>();
  for (const value of courseLessons) {
    const lesson = asRecord(value);
    if (!lesson) return { ok: false, error: rejection(sourceId, "invalid_lesson") };
    const lessonId = stringValue(lesson.lessonId);
    if (!lessonId) return { ok: false, error: rejection(sourceId, "invalid_lesson") };
    if (lessonRecords.has(lessonId)) {
      return {
        ok: false,
        error: rejection(sourceId, "duplicate_lesson_id", { lessonId }),
      };
    }
    lessonRecords.set(lessonId, lesson);
  }
  const groupIds = new Set(groups.map((group) => group.sourceId));
  const normalizedLessons: Array<NormalizedLesson & { sourceIndex: number }> = [];
  for (const [sourceIndex, [lessonId, lesson]] of [...lessonRecords.entries()].entries()) {
    const lessonCourseId = stringValue(lesson.courseId);
    if (lessonCourseId !== courseId) {
      return {
        ok: false,
        error: rejection(sourceId, "lesson_course_mismatch", { lessonId }),
      };
    }
    const type = stringValue(lesson.type)?.toLowerCase();
    if (
      !["text", "video", "audio", "pdf", "file", "embed", "quiz", "scorm"].includes(
        type ?? "",
      )
    ) {
      return {
        ok: false,
        error: rejection(sourceId, "invalid_lesson_type", { lessonId, value: type ?? null }),
      };
    }
    // A lesson whose content can't be read moves empty, as a draft, so the
    // rest of the course still moves and the owner can fill it in again.
    let contentDropped = false;
    let sourceContent =
      lesson.content === undefined || lesson.content === null ? {} : lessonContentRecord(lesson.content);
    if (!sourceContent) {
      contentDropped = true;
      sourceContent = {};
    }
    let quiz: Extract<ReturnType<typeof quizFromMainContent>, { ok: true }>["value"] | undefined;
    if (type === "quiz") {
      const result = quizFromMainContent(sourceContent);
      if (result.ok) quiz = result.value;
      else contentDropped = true;
    }
    const lessonInput: Omit<Parameters<typeof importMainLesson>[0], "content" | "quiz"> = {
      type: type as MainLessonType,
      downloadable: booleanOrDefault(lesson.downloadable, false),
      productKind: sourceType,
    };
    let imported = importMainLesson({ ...lessonInput, content: sourceContent, quiz });
    if (!imported) {
      contentDropped = true;
      imported = importMainLesson({ ...lessonInput, content: {} });
    }
    if (!imported) {
      return {
        ok: false,
        error: rejection(sourceId, "invalid_lesson_content", { lessonId }),
      };
    }
    if (contentDropped) mediaWarnings.push({ lessonId, code: "lesson_content_dropped" });
    const groupId = stringValue(lesson.groupId);
    if (!groupId || (groups.length > 0 && !groupIds.has(groupId))) {
      return { ok: false, error: rejection(sourceId, "lesson_group_missing", { lessonId }) };
    }
    let media: V0Media | null = null;
    const content = imported.content as Record<string, unknown>;
    if (imported.type === "scorm" && !lesson.media && stringValue(content.mediaId)) {
      // v0 keeps a SCORM package's ID only in the lesson's content.
      media = v0ScormPackage(stringValue(content.mediaId)!, stringValue(lesson.title) ?? "");
      if (!stringValue(content.launchUrl)) {
        mediaWarnings.push({ lessonId, code: "scorm_launch_missing" });
      }
    } else if (lesson.media) {
      media = parseV0Media(lesson.media);
      const problem = media
        ? placeLessonMedia(imported.type, imported.content as Record<string, unknown>, media)
        : "lesson_media_invalid";
      if (problem) {
        media = null;
        mediaWarnings.push({ lessonId, code: problem });
      }
    }
    normalizedLessons.push({
      sourceId: lessonId,
      title: stringValue(lesson.title) ?? "",
      type: imported.type,
      content: imported.content,
      warnings: imported.warnings,
      requiresEnrollment: booleanOrDefault(lesson.requiresEnrollment, true),
      status:
        !contentDropped && booleanOrDefault(lesson.published, false) ? "published" : "draft",
      groupId,
      position: sourceIndex + 1,
      media,
      images: imported.images,
      sourceIndex,
    });
  }
  if (normalizedLessons.some((lesson) => !lesson.title)) {
    return { ok: false, error: rejection(sourceId, "invalid_lesson") };
  }
  if (groups.length === 0) {
    if (normalizedLessons.length > 0) {
      return { ok: false, error: rejection(sourceId, "lesson_group_missing") };
    }
    groups.push({
      sourceId: `${courseId}:first-section`,
      title: "First section",
      position: 1,
      drip: { enabled: false, email: false, type: null, delaySeconds: null, at: null },
      lessonOrder: [],
    });
  }
  // v0 can list a lesson it has since deleted: skip it, keep the course.
  const listed = (lessonId: string) => {
    if (lessonRecords.has(lessonId)) return true;
    if (!mediaWarnings.some((item) => item.lessonId === lessonId)) {
      mediaWarnings.push({ lessonId, code: "missing_lesson" });
    }
    return false;
  };
  const refs = ((sourceLessonRefs as string[] | undefined)?.map((item) => item.trim()) ?? []).filter(listed);
  for (const group of groups) {
    group.lessonOrder = group.lessonOrder.filter(listed);
  }
  const orderedLessons: NormalizedLesson[] = [];
  const added = new Set<string>();
  const addLesson = (lessonId: string) => {
    const lesson = normalizedLessons.find((item) => item.sourceId === lessonId);
    if (!lesson || added.has(lessonId)) return;
    added.add(lessonId);
    orderedLessons.push(lesson);
  };
  for (const group of groups) {
    for (const lessonId of group.lessonOrder) addLesson(lessonId);
    for (const lessonId of refs) {
      const lesson = normalizedLessons.find((item) => item.sourceId === lessonId);
      if (lesson?.groupId === group.sourceId) addLesson(lessonId);
    }
    for (const lesson of normalizedLessons) {
      if (lesson.groupId === group.sourceId) addLesson(lesson.sourceId);
    }
  }
  for (const lesson of normalizedLessons) addLesson(lesson.sourceId);
  return {
    ok: true,
    value: {
      sourceId,
      courseId,
      kind: sourceType,
      title,
      slug,
      description: typeof object.description === "string" ? object.description : "",
      privacy,
      leadMagnet: booleanOrDefault(object.leadMagnet, false),
      certificate: booleanOrDefault(object.certificate, false),
      discussions: booleanOrDefault(object.discussions, false),
      published: booleanOrDefault(object.published, false),
      creatorId,
      domainId,
      createdAt,
      updatedAt,
      groups,
      lessons: orderedLessons.map((lesson, position) => ({
        ...lesson,
        position: position + 1,
      })),
      featuredImage,
      mediaWarnings,
    },
  };
}

function lessonRecordsForCourse(
  records: readonly unknown[],
): Map<string, unknown[]> {
  const result = new Map<string, unknown[]>();
  for (const record of records) {
    const object = asRecord(record);
    const courseId = object ? stringValue(object.courseId) : null;
    if (!courseId) continue;
    result.set(courseId, [...(result.get(courseId) ?? []), record]);
  }
  return result;
}

export function readLegacyProductExport(path: string): LegacyProductExport {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (Array.isArray(parsed)) return { courses: parsed, lessons: [] };
  const object = asRecord(parsed);
  if (!object || !Array.isArray(object.courses)) {
    throw new Error("product_export_must_be_array_or_object_with_courses_array");
  }
  if (object.lessons !== undefined && !Array.isArray(object.lessons)) {
    throw new Error("product_export_lessons_must_be_array");
  }
  return {
    courses: object.courses,
    lessons: object.lessons ?? [],
  };
}

/**
 * A v0 author's account: a user ID that already exists here, or the v0 user
 * ID the import mapped (the school's owner, for example). With `schoolId`,
 * only a user mapped into that school.
 */
export async function resolveCreator(
  db: AppDb,
  sourceSystem: string,
  creatorId: string,
  schoolId?: string,
): Promise<Array<{ id: string }>> {
  if (!schoolId) {
    const direct = await db
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(eq(schema.user.id, creatorId))
      .limit(1);
    if (direct[0]) return direct;
  }
  const [mapped] = await db
    .select({ targetId: schema.migrationMappings.targetId })
    .from(schema.migrationMappings)
    .where(
      and(
        eq(schema.migrationMappings.sourceSystem, sourceSystem),
        eq(schema.migrationMappings.sourceCollection, "users"),
        eq(schema.migrationMappings.sourceId, creatorId),
        eq(schema.migrationMappings.targetTable, "user"),
        mappedInSchool(schoolId),
      ),
    )
    .limit(1);
  if (!mapped) return [];
  return db
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(eq(schema.user.id, mapped.targetId))
    .limit(1);
}

export async function importLegacyProducts(
  db: AppDb,
  input: {
    courses: readonly unknown[];
    lessons?: readonly unknown[];
    clock: Clock;
    mode?: "dry_run" | "apply";
    sourceSystem?: string;
    /** Refer only to records imported into this school (see scope.ts). */
    schoolId?: string;
  },
): Promise<ProductImportResult> {
  const now = input.clock.now();
  const mode = input.mode ?? "dry_run";
  const sourceSystem = input.sourceSystem ?? SOURCE_SYSTEM;
  const runId = uuidv7(input.clock);
  const counts: ProductImportCounts = {
    seen: input.courses.length,
    ready: 0,
    imported: 0,
    alreadyMapped: 0,
    rejected: 0,
    sectionsImported: 0,
    lessonsImported: 0,
  };
  const rejectionByCode: Record<string, number> = {};
  const rejections: ProductImportRejection[] = [];
  const warnings: ProductImportWarning[] = [];
  const lessonsByCourse = lessonRecordsForCourse(input.lessons ?? []);
  const sourceIds = new Set<string>();

  await db.insert(schema.migrationRuns).values({
    id: runId,
    sourceSystem,
    scope: COURSE_COLLECTION,
    mode,
    status: "running",
    counts: persistableCounts(counts, rejectionByCode),
    startedAt: now,
  });

  const addRejection = (item: ProductImportRejection) => {
    rejections.push(item);
    countRejection(counts, rejectionByCode, item);
  };

  try {
    for (const raw of input.courses) {
      const rawObject = asRecord(raw);
      const sourceId = idValue(rawObject?._id ?? rawObject?.id ?? rawObject?.courseId);
      if (sourceId && sourceIds.has(sourceId)) {
        addRejection(rejection(sourceId, "duplicate_source_id"));
        continue;
      }
      if (sourceId) sourceIds.add(sourceId);

      if (sourceId) {
        const mappings = await db
          .select()
          .from(schema.migrationMappings)
          .where(
            and(
              eq(schema.migrationMappings.sourceSystem, sourceSystem),
              eq(schema.migrationMappings.sourceCollection, COURSE_COLLECTION),
              eq(schema.migrationMappings.sourceId, sourceId),
              eq(schema.migrationMappings.targetTable, "products"),
            ),
          )
          .limit(1);
        if (mappings[0]) {
          const target = await db
            .select({ id: schema.products.id })
            .from(schema.products)
            .where(eq(schema.products.id, mappings[0].targetId))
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

      const normalized = normalizeProduct(raw, lessonsByCourse, now);
      if (!normalized.ok) {
        addRejection(normalized.error);
        continue;
      }
      const product = normalized.value;
      const schoolMapping = await db
        .select({
          schoolId: schema.migrationMappings.schoolId,
          targetId: schema.migrationMappings.targetId,
        })
        .from(schema.migrationMappings)
        .where(
          and(
            eq(schema.migrationMappings.sourceSystem, sourceSystem),
            eq(schema.migrationMappings.sourceCollection, "domains"),
            eq(schema.migrationMappings.sourceId, product.domainId),
            eq(schema.migrationMappings.targetTable, "schools"),
            mappedInSchool(input.schoolId),
          ),
        )
        .limit(1);
      const schoolId = schoolMapping[0]?.schoolId;
      if (!schoolId) {
        addRejection(
          rejection(product.sourceId, "school_mapping_missing", {
            domainIdHash: digestForLog(product.domainId),
          }),
        );
        continue;
      }
      const creator = await resolveCreator(db, sourceSystem, product.creatorId, input.schoolId);
      const creatorUserId = creator[0]?.id;
      if (!creatorUserId) {
        addRejection(
          rejection(product.sourceId, "creator_not_found", {
            creatorIdHash: digestForLog(product.creatorId),
          }),
        );
        continue;
      }
      const existing = await db
        .select({ id: schema.products.id })
        .from(schema.products)
        .where(
          and(
            eq(schema.products.schoolId, schoolId),
            eq(schema.products.slug, product.slug),
          ),
        )
        .limit(1);
      const existingPublicId = await db
        .select({ id: schema.products.id })
        .from(schema.products)
        .where(
          and(
            eq(schema.products.schoolId, schoolId),
            eq(schema.products.publicId, product.courseId),
          ),
        )
        .limit(1);
      if (existing[0] || existingPublicId[0]) {
        addRejection(rejection(product.sourceId, "product_conflict", { slug: product.slug }));
        continue;
      }
      counts.ready += 1;
      for (const lesson of product.lessons) {
        for (const code of lesson.warnings) {
          warnings.push({ sourceId: product.sourceId, lessonId: lesson.sourceId, code });
        }
      }
      for (const warning of product.mediaWarnings) {
        warnings.push({ sourceId: product.sourceId, ...warning });
      }
      if (mode === "dry_run") continue;

      await db.transaction(async (tx) => {
        const productId = uuidv7(input.clock);
        // v0 uploaded under the school's subdomain, its MediaLit group.
        const [school] = await tx
          .select({ subdomain: schema.schools.subdomain })
          .from(schema.schools)
          .where(eq(schema.schools.id, schoolId))
          .limit(1);
        const catalog = (media: V0Media) =>
          catalogV0Media(tx, {
            schoolId,
            group: school?.subdomain ?? "",
            media,
            createdBy: creatorUserId,
            clock: input.clock,
          });
        const reference = (
          mediaId: string,
          resourceType: "product_artwork" | "lesson_media" | "lesson_content",
          resource: { id: string; publicId: string },
          parent?: { id: string; publicId: string },
        ) =>
          tx
            .insert(schema.mediaReferences)
            .values({
              id: uuidv7(input.clock),
              schoolId,
              mediaId,
              resourceType,
              resourceInternalId: resource.id,
              resourcePublicId: resource.publicId,
              parentResourceInternalId: parent?.id ?? null,
              parentResourcePublicId: parent?.publicId ?? null,
              createdAt: now,
              updatedAt: now,
            })
            // A lesson may use one file in several blocks.
            .onConflictDoNothing();
        const artwork = product.featuredImage ? await catalog(product.featuredImage) : null;
        const productRow = {
          id: productId,
          publicId: product.courseId,
          schoolId,
          kind: product.kind,
          status: product.published ? ("published" as const) : ("draft" as const),
          slug: product.slug,
          title: product.title,
          description: product.description,
          privacy: product.privacy,
          leadMagnet: product.leadMagnet,
          certificate: product.certificate,
          discussions: product.kind === "course" ? product.discussions : false,
          createdBy: creatorUserId,
          featuredImage: artwork ? mediaRefFromCatalog(artwork) : null,
          publishedAt: product.published ? product.updatedAt : null,
          createdAt: product.createdAt,
          updatedAt: product.updatedAt,
        };
        await tx.insert(schema.products).values(productRow);
        if (artwork) {
          await reference(artwork.id, "product_artwork", { id: productId, publicId: product.courseId });
        }
        for (const group of product.groups) {
          const sectionId = uuidv7(input.clock);
          await tx.insert(schema.productSections).values({
            id: sectionId,
            publicId: group.sourceId,
            schoolId,
            productId,
            title: group.title,
            position: group.position,
            dripEnabled: group.drip.enabled,
            dripType: group.drip.type,
            dripDelaySeconds: group.drip.delaySeconds,
            dripAt: group.drip.at,
            dripEmailEnabled: group.drip.email,
            // Unlocks before the import were emailed by the legacy queue.
            dripEmailEnabledAt: group.drip.email ? input.clock.now() : null,
            createdBy: creatorUserId,
            createdAt: product.createdAt,
            updatedAt: product.updatedAt,
          });
          await tx.insert(schema.migrationMappings).values({
            id: uuidv7(input.clock),
            sourceSystem,
            sourceCollection: COURSE_COLLECTION,
            sourceId: `${product.sourceId}:group:${group.sourceId}`,
            targetTable: "product_sections",
            targetId: sectionId,
            schoolId,
            runId,
            createdAt: now,
          });
        }
        const sectionRows = await tx
          .select({ id: schema.productSections.id, publicId: schema.productSections.publicId })
          .from(schema.productSections)
          .where(eq(schema.productSections.productId, productId));
        const sectionIds = new Map(sectionRows.map((section) => [section.publicId, section.id]));
        for (const lesson of product.lessons) {
          const sectionId = sectionIds.get(lesson.groupId);
          if (!sectionId) {
            throw new Error("lesson_group_missing");
          }
          const lessonInternalId = uuidv7(input.clock);
          const lessonMedia = lesson.media ? await catalog(lesson.media) : null;
          let content = lesson.content;
          if (lessonMedia && lesson.type === "page") {
            content = structuredClone(lesson.content);
            for (const slot of mediaSlots(content)) slot.attrs.media = lessonMedia.publicId;
          }
          // Image blocks name v0's uploads by MediaLit ID until cataloged.
          const images = new Map<string, typeof schema.media.$inferSelect>();
          for (const image of lesson.images) {
            if (!images.has(image.mediaLitId)) images.set(image.mediaLitId, await catalog(image));
          }
          if (images.size > 0) {
            if (content === lesson.content) content = structuredClone(lesson.content);
            const place = (node: unknown) => {
              const record = asRecord(node);
              if (!record) return;
              const attrs = asRecord(record.attrs);
              if (record.type === "image" && attrs && typeof attrs.media === "string") {
                const row = images.get(attrs.media);
                if (row) attrs.media = row.publicId;
              }
              if (Array.isArray(record.content)) record.content.forEach(place);
            };
            place(content);
          } else if (lessonMedia && lesson.type === "scorm") {
            // 1.0 names the package by its catalog ID, not its MediaLit ID.
            content = { ...(lesson.content as Record<string, unknown>), mediaId: lessonMedia.publicId };
          }
          await tx.insert(schema.lessons).values({
            id: lessonInternalId,
            publicId: lesson.sourceId,
            schoolId,
            productId,
            sectionId,
            title: lesson.title,
            type: lesson.type,
            // Imported content is what learners read on main: published, no draft.
            content,
            contentPublishedAt: product.updatedAt,
            requiresEnrollment: lesson.requiresEnrollment,
            status: lesson.status,
            position: lesson.position,
            dripDelaySeconds: null,
            dripAt: null,
            publishedAt: lesson.status === "published" ? product.updatedAt : null,
            createdAt: product.createdAt,
            updatedAt: product.updatedAt,
          });
          if (lessonMedia) {
            await reference(
              lessonMedia.id,
              lesson.type === "page" ? "lesson_content" : "lesson_media",
              { id: lessonInternalId, publicId: lesson.sourceId },
            );
          }
          for (const row of images.values()) {
            await reference(row.id, "lesson_content", { id: lessonInternalId, publicId: lesson.sourceId });
          }
          await tx.insert(schema.migrationMappings).values({
            id: uuidv7(input.clock),
            sourceSystem,
            sourceCollection: LESSON_COLLECTION,
            sourceId: lesson.sourceId,
            targetTable: "lessons",
            targetId: lessonInternalId,
            schoolId,
            runId,
            createdAt: now,
          });
          counts.lessonsImported += 1;
        }
        await tx.insert(schema.migrationMappings).values({
          id: uuidv7(input.clock),
          sourceSystem,
          sourceCollection: COURSE_COLLECTION,
          sourceId: product.sourceId,
          targetTable: "products",
          targetId: productId,
          schoolId,
          runId,
          createdAt: now,
        });
        await tx.insert(schema.auditEvents).values({
          id: uuidv7(input.clock),
          schoolId,
          actorId: creatorUserId,
          action: "migration.product_imported",
          resourceType: "product",
          resourceId: product.courseId,
          requestId: `migration:${runId}`,
          createdAt: now,
        });
        counts.sectionsImported += product.groups.length;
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
  };
}
