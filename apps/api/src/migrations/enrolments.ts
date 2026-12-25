/**
 * v0 course enrolments and progress → learner memberships and the progress
 * kept on them. v0 records an enrolment as a `memberships` document of
 * entity type `course`, and keeps the learner's progress on their user, in
 * `purchases` (one per course): completed lessons, SCORM state and the
 * certificate. Quiz attempts are `lessonevaluations`; certificates are
 * `certificates`.
 *
 * - An enrolment keeps its v0 status, plan and dates. Access v0 gave through
 *   a community plan (`isIncludedInPlan`) hangs off the learner's community
 *   membership, as in 1.0; without one it comes in expired, progress kept.
 * - v0 kept no date per completed lesson, so each is dated when the
 *   learner's progress on the course last changed.
 * - A quiz attempt is filed under the imported lesson's quiz, dated by its
 *   v0 ID. v0 kept no answers, so the quiz shows none chosen.
 * - A certificate keeps v0's ID as its verification ID, so its link keeps
 *   working, and uses the product's (or school's) template.
 * - Gateway subscriptions aren't moved: 1.0 doesn't take over billing that
 *   runs elsewhere. An enrolment that had one is warned about.
 * - Drip emails don't go out for sections that opened before the move: the
 *   products step turns drip email on at import time, and 1.0 only emails
 *   later unlocks.
 */
import { readLessonQuiz } from "@courselit/lesson-content";
import { type Clock, createPublicId, uuidv7 } from "@codelitdev/platform";
import { and, asc, eq, isNull } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import type { AppDb } from "../types.js";
import { ActivityType, recordActivity } from "../activities.js";
import { hasFinishedCourse } from "../certificates.js";
import { markLearnerRegistered } from "./learners.js";
import { mappedInSchool } from "./scope.js";

const SOURCE_SYSTEM = "courselit-mongo";
const MEMBERSHIPS = "memberships";
const EVALUATIONS = "lessonevaluations";
const CERTIFICATES = "certificates";
/** 1.0's limit on a learner's SCORM state for one lesson (scorm.ts). */
const MAX_SCORM_STATE_BYTES = 256 * 1024;

const STATUSES = ["active", "payment_failed", "expired", "pending", "rejected", "paused"] as const;
type Status = (typeof STATUSES)[number];

type JsonRecord = Record<string, unknown>;

export type EnrolmentImportCounts = {
  seen: number;
  ready: number;
  imported: number;
  alreadyMapped: number;
  rejected: number;
  enrolments: number;
  /** Enrolments that came with a community plan, under its membership. */
  includedEnrolments: number;
  lessonsCompleted: number;
  scormStates: number;
  quizAttempts: number;
  certificates: number;
};

export type EnrolmentImportRejection = {
  sourceCollection: string;
  sourceId: string | null;
  code:
    | "invalid_record"
    | "invalid_id"
    | "duplicate_source_id"
    | "invalid_status"
    | "learner_mapping_missing"
    | "product_mapping_missing"
    | "lesson_mapping_missing"
    | "enrolment_missing"
    | "quiz_missing";
  details?: Record<string, string | number | boolean | null>;
};

export type EnrolmentImportWarning = {
  sourceId: string;
  code:
    | "subscription_not_moved"
    | "included_without_community"
    | "duplicate_enrolment"
    | "scorm_state_too_large"
    | "lesson_not_found";
};

export type EnrolmentImportResult = {
  runId: string;
  sourceSystem: string;
  mode: "dry_run" | "apply";
  status: "succeeded";
  counts: EnrolmentImportCounts;
  rejectionByCode: Record<string, number>;
  rejections: EnrolmentImportRejection[];
  warnings: EnrolmentImportWarning[];
};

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

/** When a Mongo ObjectId was made: its first four bytes are the time. */
function objectIdDate(value: unknown): Date | null {
  const id = idValue(value);
  if (!id || !/^[0-9a-f]{24}$/i.test(id)) return null;
  return new Date(Number.parseInt(id.slice(0, 8), 16) * 1000);
}

function persistableCounts(
  counts: EnrolmentImportCounts,
  rejectionByCode: Record<string, number>,
): Record<string, number> {
  return {
    ...counts,
    ...Object.fromEntries(
      Object.entries(rejectionByCode).map(([code, count]) => [`rejected_${code}`, count]),
    ),
  };
}

export async function importLegacyEnrolments(
  db: AppDb,
  input: {
    /** v0 `memberships` of entity type `course`. */
    memberships: readonly unknown[];
    /** v0 `users`, for their `purchases`. */
    users: readonly unknown[];
    evaluations: readonly unknown[];
    certificates: readonly unknown[];
    clock: Clock;
    mode?: "dry_run" | "apply";
    sourceSystem?: string;
    /** Refer only to records imported into this school (see scope.ts). */
    schoolId?: string;
  },
): Promise<EnrolmentImportResult> {
  const now = input.clock.now();
  const mode = input.mode ?? "dry_run";
  const sourceSystem = input.sourceSystem ?? SOURCE_SYSTEM;
  const runId = uuidv7(input.clock);
  const counts: EnrolmentImportCounts = {
    seen: input.memberships.length + input.evaluations.length + input.certificates.length,
    ready: 0,
    imported: 0,
    alreadyMapped: 0,
    rejected: 0,
    enrolments: 0,
    includedEnrolments: 0,
    lessonsCompleted: 0,
    scormStates: 0,
    quizAttempts: 0,
    certificates: 0,
  };
  const rejectionByCode: Record<string, number> = {};
  const rejections: EnrolmentImportRejection[] = [];
  const warnings: EnrolmentImportWarning[] = [];

  await db.insert(schema.migrationRuns).values({
    id: runId,
    sourceSystem,
    scope: "enrolments",
    mode,
    status: "running",
    counts: persistableCounts(counts, rejectionByCode),
    startedAt: now,
  });

  const reject = (
    sourceCollection: string,
    sourceId: string | null,
    code: EnrolmentImportRejection["code"],
    details?: EnrolmentImportRejection["details"],
  ) => {
    rejections.push({ sourceCollection, sourceId, code, ...(details ? { details } : {}) });
    counts.rejected += 1;
    rejectionByCode[code] = (rejectionByCode[code] ?? 0) + 1;
  };
  const mapping = async (collection: string, sourceId: string, targetTable: string, schoolId?: string) => {
    const [row] = await db
      .select({ targetId: schema.migrationMappings.targetId })
      .from(schema.migrationMappings)
      .where(
        and(
          eq(schema.migrationMappings.sourceSystem, sourceSystem),
          eq(schema.migrationMappings.sourceCollection, collection),
          eq(schema.migrationMappings.sourceId, sourceId),
          eq(schema.migrationMappings.targetTable, targetTable),
          mappedInSchool(schoolId),
        ),
      )
      .limit(1);
    return row?.targetId ?? null;
  };
  const addMapping = (collection: string, sourceId: string, targetTable: string, targetId: string, schoolId: string) =>
    db.insert(schema.migrationMappings).values({
      id: uuidv7(input.clock),
      sourceSystem,
      sourceCollection: collection,
      sourceId,
      targetTable,
      targetId,
      schoolId,
      runId,
      createdAt: now,
    });
  const accountOf = async (userId: string | null) => {
    if (!userId) return null;
    const accountId = await mapping("users", userId, "school_accounts", input.schoolId);
    if (!accountId) return null;
    const [account] = await db
      .select({ id: schema.schoolAccounts.id, schoolId: schema.schoolAccounts.schoolId })
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.id, accountId))
      .limit(1);
    return account ?? null;
  };
  const productOf = async (schoolId: string, publicId: string) => {
    const [product] = await db
      .select({
        id: schema.products.id,
        publicId: schema.products.publicId,
        kind: schema.products.kind,
      })
      .from(schema.products)
      .where(and(eq(schema.products.schoolId, schoolId), eq(schema.products.publicId, publicId)))
      .limit(1);
    return product ?? null;
  };
  const lessonOf = async (schoolId: string, publicId: string) => {
    const [lesson] = await db
      .select({ id: schema.lessons.id, productId: schema.lessons.productId, content: schema.lessons.content })
      .from(schema.lessons)
      .where(and(eq(schema.lessons.schoolId, schoolId), eq(schema.lessons.publicId, publicId)))
      .limit(1);
    return lesson ?? null;
  };
  /** The learner's enrolment in a product: their own, else one a plan gave. */
  const enrolmentOf = async (accountId: string, productPublicId: string) => {
    const [row] = await db
      .select({ id: schema.learnerMemberships.id })
      .from(schema.learnerMemberships)
      .where(
        and(
          eq(schema.learnerMemberships.schoolAccountId, accountId),
          eq(schema.learnerMemberships.entityType, "product"),
          eq(schema.learnerMemberships.entityId, productPublicId),
        ),
      )
      .orderBy(asc(schema.learnerMemberships.isIncludedInPlan))
      .limit(1);
    return row?.id ?? null;
  };

  // Each learner's v0 progress, by v0 user and course.
  const purchases = new Map<string, JsonRecord>();
  for (const raw of input.users) {
    const user = asRecord(raw);
    const userId = stringValue(user?.userId);
    if (!user || !userId || !Array.isArray(user.purchases)) continue;
    for (const item of user.purchases) {
      const purchase = asRecord(item);
      const courseId = stringValue(purchase?.courseId);
      if (purchase && courseId) purchases.set(`${userId}:${courseId}`, purchase);
    }
  }

  try {
    // Direct enrolments first: access a plan gave may need the learner's own.
    const ordered = [...input.memberships].sort(
      (a, b) => Number(asRecord(a)?.isIncludedInPlan === true) - Number(asRecord(b)?.isIncludedInPlan === true),
    );
    const seenIds = new Set<string>();
    for (const raw of ordered) {
      const record = asRecord(raw);
      const sourceId = stringValue(record?.membershipId) ?? idValue(record?._id);
      if (!record || !sourceId) {
        reject(MEMBERSHIPS, sourceId, record ? "invalid_id" : "invalid_record");
        continue;
      }
      if (seenIds.has(sourceId)) {
        reject(MEMBERSHIPS, sourceId, "duplicate_source_id");
        continue;
      }
      seenIds.add(sourceId);
      if (await mapping(MEMBERSHIPS, sourceId, "learnerMemberships")) {
        counts.alreadyMapped += 1;
        continue;
      }
      const status = stringValue(record.status)?.toLowerCase() ?? "pending";
      if (!(STATUSES as readonly string[]).includes(status)) {
        reject(MEMBERSHIPS, sourceId, "invalid_status", { status });
        continue;
      }
      const userId = stringValue(record.userId);
      const account = await accountOf(userId);
      if (!account) {
        reject(MEMBERSHIPS, sourceId, "learner_mapping_missing");
        continue;
      }
      const courseId = stringValue(record.entityId);
      const product = courseId ? await productOf(account.schoolId, courseId) : null;
      if (!courseId || !product) {
        reject(MEMBERSHIPS, sourceId, "product_mapping_missing", { courseId });
        continue;
      }
      const createdAt = dateValue(record.createdAt) ?? now;
      const updatedAt = dateValue(record.updatedAt) ?? createdAt;
      const planSourceId = stringValue(record.paymentPlanId);
      const [plan] = planSourceId
        ? await db
            .select({
              publicId: schema.storefrontPlans.publicId,
              entityType: schema.storefrontPlans.entityType,
              entityId: schema.storefrontPlans.entityId,
            })
            .from(schema.storefrontPlans)
            .where(and(eq(schema.storefrontPlans.schoolId, account.schoolId), eq(schema.storefrontPlans.publicId, planSourceId)))
            .limit(1)
        : [];
      if (stringValue(record.subscriptionId)) warnings.push({ sourceId, code: "subscription_not_moved" });

      // Access a community plan gave belongs to the learner's community membership.
      let parent: { id: string; sessionId: string | null } | null = null;
      if (record.isIncludedInPlan === true && plan?.entityType === "community") {
        const [community] = await db
          .select({ id: schema.learnerMemberships.id, sessionId: schema.learnerMemberships.sessionId })
          .from(schema.learnerMemberships)
          .where(
            and(
              eq(schema.learnerMemberships.schoolAccountId, account.id),
              eq(schema.learnerMemberships.entityType, "community"),
              eq(schema.learnerMemberships.entityId, plan.entityId),
              eq(schema.learnerMemberships.isIncludedInPlan, false),
            ),
          )
          .limit(1);
        parent = community ?? null;
      }
      const included = record.isIncludedInPlan === true;
      if (included && !parent) warnings.push({ sourceId, code: "included_without_community" });

      const [existing] = await db
        .select({ id: schema.learnerMemberships.id })
        .from(schema.learnerMemberships)
        .where(
          and(
            eq(schema.learnerMemberships.schoolAccountId, account.id),
            eq(schema.learnerMemberships.entityType, "product"),
            eq(schema.learnerMemberships.entityId, product.publicId),
            parent
              ? eq(schema.learnerMemberships.parentMembershipId, parent.id)
              : eq(schema.learnerMemberships.isIncludedInPlan, false),
          ),
        )
        .limit(1);
      counts.ready += 1;
      if (mode !== "apply") continue;
      let membershipId = existing?.id;
      if (existing) {
        warnings.push({ sourceId, code: "duplicate_enrolment" });
      } else {
        membershipId = uuidv7(input.clock);
        await db.insert(schema.learnerMemberships).values({
          id: membershipId,
          publicId: sourceId,
          schoolId: account.schoolId,
          schoolAccountId: account.id,
          entityType: "product",
          entityId: product.publicId,
          paymentPlanId: plan?.publicId ?? null,
          // Without the community it came with, the access has ended.
          status: (included && !parent ? "expired" : status) as Status,
          role: null,
          joiningReason: stringValue(record.joiningReason) ?? "",
          rejectionReason: stringValue(record.rejectionReason),
          sessionId: parent?.sessionId ?? null,
          isIncludedInPlan: Boolean(parent),
          parentMembershipId: parent?.id ?? null,
          createdAt,
          updatedAt,
        });
        await markLearnerRegistered(db, account.id, createdAt);
        counts.enrolments += 1;
        if (parent) counts.includedEnrolments += 1;
      }
      await addMapping(MEMBERSHIPS, sourceId, "learnerMemberships", membershipId!, account.schoolId);
      counts.imported += 1;

      // The progress v0 kept on the learner, filed under their own enrolment.
      const purchase = userId ? purchases.get(`${userId}:${courseId}`) : undefined;
      if (!purchase || (included && parent && (await enrolmentOf(account.id, product.publicId)) !== membershipId)) continue;
      purchases.delete(`${userId}:${courseId}`);
      const progressAt = dateValue(purchase.updatedAt) ?? updatedAt;
      const completed = Array.isArray(purchase.completedLessons) ? purchase.completedLessons : [];
      for (const lessonSourceId of new Set(completed.map(stringValue).filter((id): id is string => !!id))) {
        const lesson = await lessonOf(account.schoolId, lessonSourceId);
        if (!lesson || lesson.productId !== product.id) {
          warnings.push({ sourceId, code: "lesson_not_found" });
          continue;
        }
        const inserted = await db
          .insert(schema.lessonProgress)
          .values({
            id: uuidv7(input.clock),
            schoolId: account.schoolId,
            membershipId: membershipId!,
            lessonId: lesson.id,
            startedAt: progressAt,
            completedAt: progressAt,
            createdAt: progressAt,
          })
          .onConflictDoNothing()
          .returning({ id: schema.lessonProgress.id });
        counts.lessonsCompleted += inserted.length;
      }
      const finished =
        product.kind === "course" &&
        (await hasFinishedCourse(db, {
          schoolId: account.schoolId,
          productId: product.id,
          membershipId: membershipId!,
        }));
      if (finished) {
        // Keeps them counted as finished when the course gains lessons later.
        await recordActivity(
          db,
          {
            schoolId: account.schoolId,
            actorId: account.id,
            type: ActivityType.COURSE_COMPLETED,
            entityId: product.publicId,
          },
          { now: () => progressAt },
          { imported: true },
        );
      }
      const scormLessons = asRecord(asRecord(purchase.scormData)?.lessons) ?? {};
      for (const [lessonSourceId, rawState] of Object.entries(scormLessons)) {
        const state = asRecord(rawState);
        const lesson = state ? await lessonOf(account.schoolId, lessonSourceId) : null;
        if (!state || !lesson || lesson.productId !== product.id) {
          warnings.push({ sourceId, code: "lesson_not_found" });
          continue;
        }
        if (JSON.stringify(state).length > MAX_SCORM_STATE_BYTES) {
          warnings.push({ sourceId, code: "scorm_state_too_large" });
          continue;
        }
        const inserted = await db
          .insert(schema.scormRuntimeStates)
          .values({
            id: uuidv7(input.clock),
            schoolId: account.schoolId,
            membershipId: membershipId!,
            lessonId: lesson.id,
            state,
            createdAt: progressAt,
            updatedAt: progressAt,
          })
          .onConflictDoNothing()
          .returning({ id: schema.scormRuntimeStates.id });
        counts.scormStates += inserted.length;
      }
    }

    const seenEvaluations = new Set<string>();
    for (const raw of input.evaluations) {
      const record = asRecord(raw);
      const sourceId = idValue(record?._id);
      if (!record || !sourceId) {
        reject(EVALUATIONS, sourceId, record ? "invalid_id" : "invalid_record");
        continue;
      }
      if (seenEvaluations.has(sourceId)) {
        reject(EVALUATIONS, sourceId, "duplicate_source_id");
        continue;
      }
      seenEvaluations.add(sourceId);
      if (await mapping(EVALUATIONS, sourceId, "lessonEvaluations")) {
        counts.alreadyMapped += 1;
        continue;
      }
      const account = await accountOf(stringValue(record.userId));
      if (!account) {
        reject(EVALUATIONS, sourceId, "learner_mapping_missing");
        continue;
      }
      const lessonSourceId = stringValue(record.lessonId);
      const lesson = lessonSourceId ? await lessonOf(account.schoolId, lessonSourceId) : null;
      if (!lesson) {
        reject(EVALUATIONS, sourceId, "lesson_mapping_missing");
        continue;
      }
      // Attempts count toward the lesson's quiz as imported.
      const quiz = readLessonQuiz(lesson.content);
      if (!quiz) {
        reject(EVALUATIONS, sourceId, "quiz_missing");
        continue;
      }
      const [product] = await db
        .select({ publicId: schema.products.publicId })
        .from(schema.products)
        .where(eq(schema.products.id, lesson.productId))
        .limit(1);
      const membershipId = product ? await enrolmentOf(account.id, product.publicId) : null;
      if (!membershipId) {
        reject(EVALUATIONS, sourceId, "enrolment_missing");
        continue;
      }
      counts.ready += 1;
      if (mode !== "apply") continue;
      const targetId = uuidv7(input.clock);
      await db.insert(schema.lessonEvaluations).values({
        id: targetId,
        schoolId: account.schoolId,
        membershipId,
        schoolAccountId: account.id,
        lessonId: lesson.id,
        quizId: quiz.id,
        pass: record.pass === true,
        score: typeof record.score === "number" ? record.score : null,
        passingGrade:
          record.requiresPassingGrade === true && typeof record.passingGrade === "number"
            ? record.passingGrade
            : null,
        answers: null,
        createdAt: objectIdDate(record._id) ?? now,
      });
      await addMapping(EVALUATIONS, sourceId, "lessonEvaluations", targetId, account.schoolId);
      counts.imported += 1;
      counts.quizAttempts += 1;
    }

    const seenCertificates = new Set<string>();
    for (const raw of input.certificates) {
      const record = asRecord(raw);
      const sourceId = stringValue(record?.certificateId);
      if (!record || !sourceId) {
        reject(CERTIFICATES, sourceId, record ? "invalid_id" : "invalid_record");
        continue;
      }
      if (seenCertificates.has(sourceId)) {
        reject(CERTIFICATES, sourceId, "duplicate_source_id");
        continue;
      }
      seenCertificates.add(sourceId);
      if (await mapping(CERTIFICATES, sourceId, "certificates")) {
        counts.alreadyMapped += 1;
        continue;
      }
      const account = await accountOf(stringValue(record.userId));
      if (!account) {
        reject(CERTIFICATES, sourceId, "learner_mapping_missing");
        continue;
      }
      const courseId = stringValue(record.courseId);
      const product = courseId ? await productOf(account.schoolId, courseId) : null;
      if (!product) {
        reject(CERTIFICATES, sourceId, "product_mapping_missing", { courseId });
        continue;
      }
      counts.ready += 1;
      if (mode !== "apply") continue;
      // The product's template, else the school's, as 1.0 issues them.
      const [template] = await db
        .select({ id: schema.certificateTemplates.id })
        .from(schema.certificateTemplates)
        .where(and(eq(schema.certificateTemplates.schoolId, account.schoolId), eq(schema.certificateTemplates.productId, product.id)))
        .limit(1);
      const [fallback] = template
        ? [template]
        : await db
            .select({ id: schema.certificateTemplates.id })
            .from(schema.certificateTemplates)
            .where(and(eq(schema.certificateTemplates.schoolId, account.schoolId), isNull(schema.certificateTemplates.productId)))
            .orderBy(asc(schema.certificateTemplates.createdAt))
            .limit(1);
      const targetId = uuidv7(input.clock);
      const inserted = await db
        .insert(schema.certificates)
        .values({
          id: targetId,
          publicId: createPublicId("cert", input.clock),
          // v0's certificate links use this ID; keeping it keeps them valid.
          verificationId: sourceId,
          schoolId: account.schoolId,
          productId: product.id,
          schoolAccountId: account.id,
          templateId: fallback?.id ?? null,
          issuedAt: dateValue(record.createdAt) ?? objectIdDate(record._id) ?? now,
          revokedAt: null,
        })
        .onConflictDoNothing()
        .returning({ id: schema.certificates.id });
      if (inserted[0]) {
        await addMapping(CERTIFICATES, sourceId, "certificates", targetId, account.schoolId);
        counts.certificates += 1;
      } else {
        counts.alreadyMapped += 1;
      }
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
          details: item.details ?? {},
          createdAt: now,
        })),
      );
    }
    await db
      .update(schema.migrationRuns)
      .set({ status: "succeeded", counts: persistableCounts(counts, rejectionByCode), completedAt: input.clock.now() })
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

  return { runId, sourceSystem, mode, status: "succeeded", counts, rejectionByCode, rejections, warnings };
}
