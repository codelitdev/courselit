import {
  answersForQuiz,
  type LearnerQuiz,
  learnerQuizSchema,
  type QuizAnswers,
  type QuizCorrectOptionIds,
  quizAttemptSchema,
  quizEvaluationSchema,
} from "@courselit/api-contract/quiz";

export type QuizEvaluation = {
  quizId: string;
  pass: boolean;
  score: number;
  passingGrade: number | null;
  /** Set only when the author shows correct answers after submitting. */
  correctOptionIds: QuizCorrectOptionIds | null;
};

/**
 * How one option is marked under a result that carries the correct options:
 * a correct option (picked or missed) and a wrong pick are marked, anything
 * else isn't. Without correct options nothing is marked (L1).
 */
export type QuizOptionMark = "correct" | "wrongPick" | null;

export function quizOptionMark(
  evaluation: Pick<QuizEvaluation, "correctOptionIds"> | null,
  answers: QuizAnswers,
  questionId: string,
  optionId: string,
): QuizOptionMark {
  const correct = evaluation?.correctOptionIds?.[questionId];
  if (!correct) return null;
  if (correct.includes(optionId)) return "correct";
  return (answers[questionId] ?? []).includes(optionId) ? "wrongPick" : null;
}

/**
 * What the quiz shows on load from the learner's latest attempt: their
 * picks (only those the quiz still has) and the result. `null` when there
 * is no attempt or it belongs to another quiz.
 */
export function restoredQuizState(
  quiz: Pick<LearnerQuiz, "id" | "questions">,
  attempt: (QuizEvaluation & { answers: QuizAnswers | null }) | null,
): { answers: QuizAnswers; evaluation: QuizEvaluation } | null {
  if (!attempt || attempt.quizId !== quiz.id) return null;
  return {
    answers: answersForQuiz(quiz, attempt.answers ?? {}),
    evaluation: {
      quizId: attempt.quizId,
      pass: attempt.pass,
      score: attempt.score,
      passingGrade: attempt.passingGrade,
      correctOptionIds: attempt.correctOptionIds,
    },
  };
}

/**
 * How a quiz result reads. A graded quiz shows pass or fail with the score.
 * An ungraded one (no passing grade) passes every attempt, so a "Passed"
 * badge next to a low score read as both at once (#1111): it says the
 * answers were submitted, with the score.
 */
export function quizResultView(
  evaluation: QuizEvaluation,
): { kind: "graded"; pass: boolean } | { kind: "submitted" } {
  return evaluation.passingGrade === null
    ? { kind: "submitted" }
    : { kind: "graded", pass: evaluation.pass };
}

/** Learner lesson content as a quiz, or `null` when it isn't one. */
export function readLearnerQuiz(content: unknown): LearnerQuiz | null {
  const parsed = learnerQuizSchema.safeParse(content);
  return parsed.success && parsed.data.questions.length > 0 ? parsed.data : null;
}

/** Answers after the learner picks (or unpicks) an option. */
export function toggleQuizAnswer(
  answers: QuizAnswers,
  questionId: string,
  optionId: string,
  multiple: boolean,
): QuizAnswers {
  const selected = answers[questionId] ?? [];
  if (!multiple) return { ...answers, [questionId]: [optionId] };
  return {
    ...answers,
    [questionId]: selected.includes(optionId)
      ? selected.filter((value) => value !== optionId)
      : [...selected, optionId],
  };
}

/** Whether the learner picked anything, so an empty quiz isn't sent and scored 0%. */
export function hasQuizAnswer(answers: QuizAnswers): boolean {
  return Object.values(answers).some((selected) => selected.length > 0);
}

/**
 * Why an attempt failed, as a key under the `course` namespace's
 * `quiz.errors`: `t(`quiz.errors.${error}`)`.
 */
export type QuizAttemptError =
  | "quizChanged"
  | "tooManyAttempts"
  | "notAvailable"
  | "failed";

export function quizEvaluationError(
  status: number,
  reason: string | null,
): QuizAttemptError {
  if (status === 409 && reason === "quiz_changed") return "quizChanged";
  if (status === 429) return "tooManyAttempts";
  if (status === 403) return "notAvailable";
  return "failed";
}

/**
 * The evaluation as the storefront reads it. An API from before correct
 * answers could be shown (a rolling deploy) sends no `correctOptionIds`;
 * that reads as none rather than as a failed attempt.
 */
const evaluationResponseSchema = quizEvaluationSchema.extend({
  correctOptionIds: quizEvaluationSchema.shape.correctOptionIds.default(null),
});

function evaluationUrl(productId: string, lessonId: string): string {
  return `/api/v1/learner/products/${encodeURIComponent(productId)}/lessons/${encodeURIComponent(lessonId)}/evaluation`;
}

export type LatestQuizAttempt = QuizEvaluation & { answers: QuizAnswers | null };

/**
 * The learner's latest attempt at the lesson's current quiz, or `null` when
 * there is none or it can't be read (the quiz then just starts empty).
 */
export async function fetchLatestQuizAttempt(
  input: {
    productId: string;
    lessonId: string;
    headers: (extra?: Record<string, string>) => HeadersInit;
  },
  fetcher: typeof fetch = fetch,
): Promise<LatestQuizAttempt | null> {
  try {
    const response = await fetcher(evaluationUrl(input.productId, input.lessonId), {
      method: "GET",
      credentials: "include",
      headers: input.headers(),
    });
    if (!response.ok) return null;
    const parsed = quizAttemptSchema.nullable().safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export type QuizAttemptResult =
  | { kind: "evaluated"; evaluation: QuizEvaluation }
  | { kind: "quiz_changed" }
  | { kind: "failed"; error: QuizAttemptError };

/**
 * Sends one attempt: `{ quizId, answers }` by ID (section 5.3). A 409
 * `quiz_changed` means the author replaced the quiz since the page loaded,
 * so the caller reloads the lesson instead of showing an error.
 */
export async function submitQuizAttempt(
  input: {
    productId: string;
    lessonId: string;
    quizId: string;
    answers: QuizAnswers;
    headers: (extra?: Record<string, string>) => HeadersInit;
  },
  fetcher: typeof fetch = fetch,
): Promise<QuizAttemptResult> {
  try {
    const response = await fetcher(evaluationUrl(input.productId, input.lessonId), {
      method: "POST",
      credentials: "include",
      headers: input.headers({ "content-type": "application/json" }),
      body: JSON.stringify({ quizId: input.quizId, answers: input.answers }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        details?: { reason?: string };
      } | null;
      const reason = body?.details?.reason ?? null;
      if (response.status === 409 && reason === "quiz_changed") {
        return { kind: "quiz_changed" };
      }
      return { kind: "failed", error: quizEvaluationError(response.status, reason) };
    }
    const parsed = evaluationResponseSchema.safeParse(await response.json());
    return parsed.success
      ? { kind: "evaluated", evaluation: parsed.data }
      : { kind: "failed", error: "failed" };
  } catch {
    return { kind: "failed", error: "failed" };
  }
}
