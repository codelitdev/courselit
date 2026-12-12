import {
  type LearnerQuiz,
  learnerQuizSchema,
  type QuizAnswers,
  quizEvaluationSchema,
} from "@courselit/api-contract/quiz";

export type QuizEvaluation = {
  quizId: string;
  pass: boolean;
  score: number;
  passingGrade: number | null;
};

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
    const response = await fetcher(
      `/api/v1/learner/products/${encodeURIComponent(input.productId)}/lessons/${encodeURIComponent(input.lessonId)}/evaluation`,
      {
        method: "POST",
        credentials: "include",
        headers: input.headers({ "content-type": "application/json" }),
        body: JSON.stringify({ quizId: input.quizId, answers: input.answers }),
      },
    );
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
    const parsed = quizEvaluationSchema.safeParse(await response.json());
    return parsed.success
      ? { kind: "evaluated", evaluation: parsed.data }
      : { kind: "failed", error: "failed" };
  } catch {
    return { kind: "failed", error: "failed" };
  }
}
