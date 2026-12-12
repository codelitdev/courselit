import {
  type Clock,
  createPlatformError,
  type PlatformError,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import {
  answersForQuiz,
  type QuizAnswers,
  type QuizCorrectOptionIds,
  revealedCorrectOptionIds,
  scoreQuiz,
} from "@courselit/api-contract/quiz";
import { hasLessonQuiz, readLessonQuiz } from "@courselit/lesson-content";
import { and, asc, desc, eq } from "drizzle-orm";
import { ActivityType, recordActivity } from "./activities.js";
import { lessonUnlockAt, sectionUnlockAt } from "./catalog.js";
import * as schema from "./db/schema/index.js";
import { assertRateLimit } from "./rate-limit.js";
import type { AppDb } from "./types.js";

export type QuizEvaluationDto = {
  quizId: string;
  pass: boolean;
  score: number;
  passingGrade: number | null;
  /** Only when the quiz shows correct answers after submitting. */
  correctOptionIds: QuizCorrectOptionIds | null;
};

/** The learner's latest attempt at the lesson's current quiz. */
export type QuizAttemptDto = QuizEvaluationDto & {
  answers: QuizAnswers | null;
  createdAt: string;
};

export type QuizEvaluationInput = {
  schoolId: string;
  schoolAccountId?: string;
  learnerId?: string;
  productPublicId: string;
  lessonPublicId: string;
};

/**
 * Attempts are unlimited, but every score says something about the answers,
 * so a membership gets a bounded number of attempts per window (L10).
 */
export const QUIZ_EVALUATION_RATE_LIMIT = {
  windowMs: 10 * 60 * 1000,
  limit: 30,
} as const;

function invalid(reason: string): { ok: false; error: PlatformError } {
  return {
    ok: false,
    error: createPlatformError("validation_failed", { safeDetails: { reason } }),
  };
}

async function loadQuizLessonAccess(
  db: AppDb,
  input: QuizEvaluationInput,
  now: Date,
): Promise<
  | {
      ok: true;
      value: {
        lesson: typeof schema.lessons.$inferSelect;
        product: typeof schema.products.$inferSelect;
        membership: typeof schema.learnerMemberships.$inferSelect;
      };
    }
  | { ok: false; error: PlatformError }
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
    !row ||
    row.product.status !== "published" ||
    row.lesson.status !== "published" ||
    row.lesson.type !== "page" ||
    !hasLessonQuiz(row.lesson.content)
  ) {
    return { ok: false, error: createPlatformError("not_found") };
  }

  const accountId = input.schoolAccountId ?? input.learnerId!;
  const memberships = await db
    .select({ membership: schema.learnerMemberships })
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolId, input.schoolId),
        eq(schema.learnerMemberships.schoolAccountId, accountId),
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
  const availableAt = [
    lessonUnlockAt(row.lesson, membershipStartedAt),
    sectionAvailableAt,
  ].reduce<Date | null>(
    (latest, candidate) =>
      !candidate || (latest && latest >= candidate) ? latest : candidate,
    null,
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
  return { ok: true, value: { lesson: row.lesson, product: row.product, membership } };
}

export async function evaluateQuizLesson(
  db: AppDb,
  input: QuizEvaluationInput,
  attempt: { quizId: string; answers: QuizAnswers },
  clock: Clock,
): Promise<
  { ok: true; value: QuizEvaluationDto } | { ok: false; error: PlatformError }
> {
  const access = await loadQuizLessonAccess(db, input, clock.now());
  if (!access.ok) return access;
  const accountId = input.schoolAccountId ?? input.learnerId!;
  const limited = await assertRateLimit(
    db,
    {
      schoolId: input.schoolId,
      userId: accountId,
      scope: "learner_quiz",
      action: "evaluate",
      subjectId: access.value.membership.id,
      ...QUIZ_EVALUATION_RATE_LIMIT,
    },
    clock,
  );
  if (!limited.ok) return limited;

  // The page's current quiz (section 5.3); a published page's is complete.
  const quiz = readLessonQuiz(access.value.lesson.content);
  if (!quiz) return invalid("quiz_content_invalid");
  // Answers belong to one version of the quiz. A learner still showing a
  // replaced quiz must reload it instead of being graded against another.
  if (quiz.id !== attempt.quizId) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "quiz_changed" },
      }),
    };
  }
  const scored = scoreQuiz(quiz, attempt.answers);
  if (!scored.ok) return invalid(scored.reason);
  const { score, pass } = scored.value;

  const now = clock.now();
  const evaluationId = uuidv7(clock);
  await db.insert(schema.lessonEvaluations).values({
    id: evaluationId,
    schoolId: input.schoolId,
    membershipId: access.value.membership.id,
    schoolAccountId: accountId,
    lessonId: access.value.lesson.id,
    quizId: quiz.id,
    pass,
    score,
    passingGrade: quiz.passingGrade,
    // Kept so the quiz shows the learner's picks again after a reload.
    answers: answersForQuiz(quiz, attempt.answers),
    createdAt: now,
  });
  const activityMetadata = {
    productId: access.value.product.publicId,
    score,
    pass,
    attemptId: evaluationId,
  };
  await recordActivity(
    db,
    {
      schoolId: input.schoolId,
      actorId: accountId,
      type: ActivityType.QUIZ_ATTEMPTED,
      entityId: input.lessonPublicId,
      metadata: activityMetadata,
    },
    clock,
  );
  if (pass) {
    await recordActivity(
      db,
      {
        schoolId: input.schoolId,
        actorId: accountId,
        type: ActivityType.QUIZ_PASSED,
        entityId: input.lessonPublicId,
        metadata: activityMetadata,
      },
      clock,
    );
  }
  return {
    ok: true,
    value: {
      quizId: quiz.id,
      pass,
      score,
      passingGrade: quiz.passingGrade,
      correctOptionIds: revealedCorrectOptionIds(quiz),
    },
  };
}

/**
 * The learner's latest attempt at the page's current quiz, so the quiz shows
 * the last result and picks after a reload; `null` when there is none (a
 * replaced quiz starts with no attempts). Same access rules as grading, no
 * rate limit: reading an attempt says nothing new about the answers.
 */
export async function readLatestQuizAttempt(
  db: AppDb,
  input: QuizEvaluationInput,
  clock: Clock,
): Promise<
  { ok: true; value: QuizAttemptDto | null } | { ok: false; error: PlatformError }
> {
  const access = await loadQuizLessonAccess(db, input, clock.now());
  if (!access.ok) return access;
  const quiz = readLessonQuiz(access.value.lesson.content);
  if (!quiz) return invalid("quiz_content_invalid");
  const rows = await db
    .select()
    .from(schema.lessonEvaluations)
    .where(
      and(
        eq(schema.lessonEvaluations.schoolId, input.schoolId),
        eq(schema.lessonEvaluations.membershipId, access.value.membership.id),
        eq(schema.lessonEvaluations.lessonId, access.value.lesson.id),
        eq(schema.lessonEvaluations.quizId, quiz.id),
      ),
    )
    .orderBy(
      desc(schema.lessonEvaluations.createdAt),
      desc(schema.lessonEvaluations.id),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return { ok: true, value: null };
  return {
    ok: true,
    value: {
      quizId: row.quizId,
      pass: row.pass,
      score: row.score ?? 0,
      passingGrade: row.passingGrade,
      correctOptionIds: revealedCorrectOptionIds(quiz),
      // The quiz may have been edited under the same ID since.
      answers: row.answers === null ? null : answersForQuiz(quiz, row.answers),
      createdAt: serializeDate(row.createdAt),
    },
  };
}
