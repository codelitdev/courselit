import { describe, expect, it } from "bun:test";
import { createLearnerTranslator } from "@courselit/learner-i18n";
import {
  fetchLatestQuizAttempt,
  hasQuizAnswer,
  quizEvaluationError,
  quizOptionMark,
  quizResultView,
  readLearnerQuiz,
  restoredQuizState,
  submitQuizAttempt,
  toggleQuizAnswer,
} from "./quiz-attempt";

const learnerQuiz = {
  id: "qz_1",
  passingGrade: 70,
  showCorrectAnswers: false,
  questions: [
    {
      id: "q1",
      text: "Pick",
      multiple: false,
      options: [
        { id: "o1", text: "Yes" },
        { id: "o2", text: "No" },
      ],
    },
  ],
};

describe("readLearnerQuiz", () => {
  it("reads the stripped quiz and nothing else", () => {
    expect(readLearnerQuiz(learnerQuiz)).toEqual(learnerQuiz);
    expect(readLearnerQuiz({ type: "doc", content: [] })).toBeNull();
    expect(readLearnerQuiz({ ...learnerQuiz, questions: [] })).toBeNull();
    // The old index-based shape is not a quiz any more.
    expect(
      readLearnerQuiz({ questions: [{ text: "Pick", options: [{ text: "Yes" }] }] }),
    ).toBeNull();
  });
});

describe("toggleQuizAnswer", () => {
  it("replaces the choice for single-answer questions", () => {
    const first = toggleQuizAnswer({}, "q1", "o1", false);
    expect(toggleQuizAnswer(first, "q1", "o2", false)).toEqual({ q1: ["o2"] });
  });

  it("adds and removes choices for multiple-answer questions", () => {
    const one = toggleQuizAnswer({ q2: ["a"] }, "q1", "o1", true);
    const two = toggleQuizAnswer(one, "q1", "o2", true);
    expect(two).toEqual({ q2: ["a"], q1: ["o1", "o2"] });
    expect(toggleQuizAnswer(two, "q1", "o1", true)).toEqual({ q2: ["a"], q1: ["o2"] });
  });
});

describe("quiz evaluation copy", () => {
  it("shows the pass mark only when there is one", () => {
    const { t } = createLearnerTranslator("en");
    expect(t("course.quiz.scoreWithPassingGrade", { score: 50, grade: 70 })).toBe(
      "Score: 50% · Passing grade: 70%",
    );
    expect(t("course.quiz.submittedScore", { score: 0 })).toBe(
      "Answers submitted · Score: 0%",
    );
    expect(
      createLearnerTranslator("fr").t("course.quiz.submittedScore", { score: 87.5 }),
    ).toBe("Réponses envoyées · Score : 87,5 %");
  });

  it("shows pass or fail only for a graded quiz (#1111)", () => {
    const base = { quizId: "q", score: 0, correctOptionIds: null };
    expect(quizResultView({ ...base, pass: true, passingGrade: null })).toEqual({
      kind: "submitted",
    });
    expect(quizResultView({ ...base, pass: false, passingGrade: 70 })).toEqual({
      kind: "graded",
      pass: false,
    });
    expect(
      quizResultView({ ...base, score: 80, pass: true, passingGrade: 70 }),
    ).toEqual({
      kind: "graded",
      pass: true,
    });
  });

  it("explains a changed quiz and the attempt limit", () => {
    expect(quizEvaluationError(409, "quiz_changed")).toBe("quizChanged");
    expect(quizEvaluationError(429, null)).toBe("tooManyAttempts");
    expect(quizEvaluationError(403, null)).toBe("notAvailable");
    expect(quizEvaluationError(500, null)).toBe("failed");
    const { t } = createLearnerTranslator("en");
    expect(t("course.quiz.errors.quizChanged")).toContain("Loading the new quiz");
    expect(t("course.quiz.errors.tooManyAttempts")).toContain("wait a few minutes");
  });
});

describe("submitQuizAttempt", () => {
  const input = {
    productId: "p1",
    lessonId: "l1",
    quizId: "qz_1",
    answers: { q1: ["o1"] },
    headers: (extra?: Record<string, string>) => new Headers(extra),
  };

  it("sends the quiz ID and answers by ID and returns the evaluation", async () => {
    let request: { url: string; body: unknown } | null = null;
    const fetcher = (async (url: string, init: RequestInit) => {
      request = { url, body: JSON.parse(String(init.body)) };
      return Response.json({
        quizId: "qz_1",
        pass: true,
        score: 100,
        passingGrade: 70,
        correctOptionIds: { q1: ["o1"] },
      });
    }) as unknown as typeof fetch;
    expect(await submitQuizAttempt(input, fetcher)).toEqual({
      kind: "evaluated",
      evaluation: {
        quizId: "qz_1",
        pass: true,
        score: 100,
        passingGrade: 70,
        correctOptionIds: { q1: ["o1"] },
      },
    });
    expect(request).toEqual({
      url: "/api/v1/learner/products/p1/lessons/l1/evaluation",
      body: { quizId: "qz_1", answers: { q1: ["o1"] } },
    });
  });

  it("reads an evaluation without correct options as showing none", async () => {
    const fetcher = (async () =>
      Response.json({
        quizId: "qz_1",
        pass: false,
        score: 0,
        passingGrade: 70,
      })) as unknown as typeof fetch;
    expect(await submitQuizAttempt(input, fetcher)).toMatchObject({
      kind: "evaluated",
      evaluation: { correctOptionIds: null },
    });
  });

  it("asks for a reload when the quiz changed", async () => {
    const fetcher = (async () =>
      Response.json(
        { details: { reason: "quiz_changed" } },
        { status: 409 },
      )) as unknown as typeof fetch;
    expect(await submitQuizAttempt(input, fetcher)).toEqual({ kind: "quiz_changed" });
  });

  it("explains other failures", async () => {
    const limited = (async () =>
      new Response("{}", { status: 429 })) as unknown as typeof fetch;
    expect(await submitQuizAttempt(input, limited)).toEqual({
      kind: "failed",
      error: "tooManyAttempts",
    });
    const malformed = (async () =>
      Response.json({ ok: true })) as unknown as typeof fetch;
    expect(await submitQuizAttempt(input, malformed)).toEqual({
      kind: "failed",
      error: "failed",
    });
  });
});

describe("fetchLatestQuizAttempt", () => {
  const input = {
    productId: "p 1",
    lessonId: "l1",
    headers: (extra?: Record<string, string>) => new Headers(extra),
  };
  const attempt = {
    quizId: "qz_1",
    pass: false,
    score: 0,
    passingGrade: 70,
    correctOptionIds: null,
    answers: { q1: ["o2"] },
    createdAt: "2026-03-01T00:00:00.000Z",
  };

  it("reads the latest attempt with a GET to the evaluation path", async () => {
    let request: { url: string; method?: string } | null = null;
    const fetcher = (async (url: string, init: RequestInit) => {
      request = { url, method: init.method };
      return Response.json(attempt);
    }) as unknown as typeof fetch;
    expect(await fetchLatestQuizAttempt(input, fetcher)).toEqual(attempt);
    expect(request).toEqual({
      url: "/api/v1/learner/products/p%201/lessons/l1/evaluation",
      method: "GET",
    });
  });

  it("returns null with no attempt, on errors and for malformed bodies", async () => {
    const none = (async () => Response.json(null)) as unknown as typeof fetch;
    expect(await fetchLatestQuizAttempt(input, none)).toBeNull();
    const forbidden = (async () =>
      new Response("{}", { status: 403 })) as unknown as typeof fetch;
    expect(await fetchLatestQuizAttempt(input, forbidden)).toBeNull();
    const malformed = (async () =>
      Response.json({ pass: 1 })) as unknown as typeof fetch;
    expect(await fetchLatestQuizAttempt(input, malformed)).toBeNull();
    const offline = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await fetchLatestQuizAttempt(input, offline)).toBeNull();
  });
});

describe("restoredQuizState", () => {
  const attempt = {
    quizId: "qz_1",
    pass: true,
    score: 100,
    passingGrade: 70,
    correctOptionIds: { q1: ["o1"] },
    answers: { q1: ["o1", "gone"], removed: ["x"] },
  };

  it("restores the picks the quiz still has and the result", () => {
    expect(restoredQuizState(learnerQuiz, attempt)).toEqual({
      answers: { q1: ["o1"] },
      evaluation: {
        quizId: "qz_1",
        pass: true,
        score: 100,
        passingGrade: 70,
        correctOptionIds: { q1: ["o1"] },
      },
    });
  });

  it("restores the result without picks for an attempt saved without answers", () => {
    expect(restoredQuizState(learnerQuiz, { ...attempt, answers: null })).toMatchObject(
      {
        answers: {},
        evaluation: { pass: true },
      },
    );
  });

  it("restores nothing without an attempt or for another quiz", () => {
    expect(restoredQuizState(learnerQuiz, null)).toBeNull();
    expect(restoredQuizState(learnerQuiz, { ...attempt, quizId: "qz_old" })).toBeNull();
  });
});

describe("quizOptionMark", () => {
  const evaluation = { correctOptionIds: { q1: ["o1"], q2: ["a", "b"] } };

  it("marks correct options and wrong picks", () => {
    const answers = { q1: ["o2"], q2: ["a", "c"] };
    expect(quizOptionMark(evaluation, answers, "q1", "o1")).toBe("correct");
    expect(quizOptionMark(evaluation, answers, "q1", "o2")).toBe("wrongPick");
    expect(quizOptionMark(evaluation, answers, "q2", "a")).toBe("correct");
    // A missed correct option is still marked correct.
    expect(quizOptionMark(evaluation, answers, "q2", "b")).toBe("correct");
    expect(quizOptionMark(evaluation, answers, "q2", "c")).toBe("wrongPick");
    expect(quizOptionMark(evaluation, answers, "q2", "d")).toBeNull();
  });

  it("marks nothing when the quiz doesn't show correct answers", () => {
    expect(
      quizOptionMark({ correctOptionIds: null }, { q1: ["o2"] }, "q1", "o2"),
    ).toBeNull();
    expect(quizOptionMark(null, { q1: ["o2"] }, "q1", "o2")).toBeNull();
  });

  it("names both marks in every learner language", () => {
    for (const locale of ["de", "en", "es", "fr", "it", "pt-BR"] as const) {
      const { t } = createLearnerTranslator(locale);
      for (const key of ["correctAnswer", "yourAnswer"]) {
        expect(t(`course.quiz.marks.${key}`)).not.toBe(`course.quiz.marks.${key}`);
      }
    }
  });
});

describe("hasQuizAnswer", () => {
  it("is false until something is picked, and again once it is unpicked", () => {
    expect(hasQuizAnswer({})).toBe(false);
    expect(hasQuizAnswer({ q1: [], q2: [] })).toBe(false);
  });

  it("is true once any question has an answer", () => {
    expect(hasQuizAnswer({ q1: [], q2: ["o1"] })).toBe(true);
  });
});
