import { describe, expect, it } from "bun:test";
import type { Clock } from "@codelitdev/platform";
import { contract } from "@courselit/api-contract";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { QUIZ_EVALUATION_RATE_LIMIT } from "./quiz.js";
import { createPgliteRuntime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

function quizAttrs() {
  return {
    id: "qz_check",
    passingGrade: 70,
    showCorrectAnswers: false,
    questions: [
      {
        id: "q1",
        text: "One correct answer",
        options: [
          { id: "q1a", text: "Correct", correct: true },
          { id: "q1b", text: "Wrong", correct: false },
        ],
      },
      {
        id: "q2",
        text: "Two correct answers",
        options: [
          { id: "q2a", text: "Correct one", correct: true },
          { id: "q2b", text: "Correct two", correct: true },
          { id: "q2c", text: "Wrong", correct: false },
        ],
      },
    ],
  };
}

/** A lesson page holding a paragraph and the quiz. */
function quizPage(attrs: Record<string, unknown> = quizAttrs()) {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "Check what you learned." }],
      },
      { type: "quiz", attrs },
    ],
  };
}

/** A clock that stands still unless a test moves it, so attempts get distinct times. */
function movableClock(start: string): Clock & { advance(ms: number): void } {
  let at = new Date(start).getTime();
  return {
    now: () => new Date(at),
    advance(ms: number) {
      at += ms;
    },
  };
}

async function setup(options: { enroll?: boolean } = {}) {
  const clock = movableClock("2026-03-01T00:00:00.000Z");
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  const adminHeaders = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  const product = await dispatch(runtime, {
    method: "POST",
    path: "/v1/products",
    headers: adminHeaders,
    body: { kind: "course", title: "Quiz course" },
  });
  expect(product.status).toBe(201);
  const productId = (product.body as { id: string }).id;
  await dispatch(runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers: adminHeaders,
    body: { name: "Free access", kind: "free", amountMinor: 0 },
  });
  const removePlaceholder = await ensureLiveLesson(runtime, productId);
  await dispatch(runtime, {
    method: "PATCH",
    path: `/v1/products/${productId}`,
    headers: adminHeaders,
    body: { status: "published" },
  });
  await removePlaceholder();
  const lesson = await dispatch(runtime, {
    method: "POST",
    path: `/v1/products/${productId}/lessons`,
    headers: adminHeaders,
    body: {
      title: "Knowledge check",
      content: quizPage(),
      status: "published",
    },
  });
  expect(lesson.status).toBe(201);
  const lessonId = (lesson.body as { id: string }).id;

  const signedUp = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: { "x-school-id": world.schoolA.publicId },
    body: {
      schoolId: world.schoolA.publicId,
      email: "quiz-learner@example.com",
      password: "learner-password-1",
      name: "Quiz Learner",
    },
  });
  expect(signedUp.status).toBe(201);
  const learnerHeaders = {
    cookie: signedUp.headers?.["Set-Cookie"] as string,
    "x-school-id": world.schoolA.publicId,
  };
  if (options.enroll !== false) {
    const enrollment = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/memberships",
      headers: learnerHeaders,
      body: { productId },
    });
    expect(enrollment.status).toBe(201);
  }

  const evaluate = (body: unknown) =>
    dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/products/${productId}/lessons/${lessonId}/evaluation`,
      headers: learnerHeaders,
      body,
    });
  const readAttempt = () =>
    dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/products/${productId}/lessons/${lessonId}/evaluation`,
      headers: learnerHeaders,
    });
  const complete = () =>
    dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/lessons/${lessonId}/complete`,
      headers: learnerHeaders,
      body: {},
    });
  const replaceQuiz = async (attrs: Record<string, unknown>) => {
    const current = await dispatch(runtime, {
      method: "GET",
      path: `/v1/lessons/${lessonId}`,
      headers: adminHeaders,
    });
    const version = (current.body as { contentVersion: number }).contentVersion;
    const updated = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/lessons/${lessonId}`,
      headers: adminHeaders,
      body: { content: quizPage(attrs), expectedContentVersion: version },
    });
    expect(updated.status).toBe(200);
    // The write is a draft; learners are graded on it once it is published.
    const published = await dispatch(runtime, {
      method: "POST",
      path: `/v1/lessons/${lessonId}/publish-content`,
      headers: adminHeaders,
      body: {},
    });
    expect(published.status).toBe(200);
    return published.body as { content: Record<string, unknown> };
  };
  return {
    runtime,
    world,
    clock,
    adminHeaders,
    learnerHeaders,
    productId,
    lessonId,
    evaluate,
    readAttempt,
    complete,
    replaceQuiz,
  };
}

describe.serial("quiz evaluation", () => {
  it("grades by question and option ID and keeps production scoring per attempt", async () => {
    const { runtime, world, lessonId, evaluate, complete } = await setup();

    const partial = await evaluate({
      quizId: "qz_check",
      answers: { q1: ["q1a"], q2: [] },
    });
    expect(partial).toMatchObject({
      status: 200,
      body: { quizId: "qz_check", pass: false, score: (1 / 3) * 100, passingGrade: 70 },
    });
    expect(partial.body).not.toHaveProperty("requiresPassingGrade");

    const completionBeforePass = await complete();
    expect(completionBeforePass).toMatchObject({
      status: 400,
      body: { details: { reason: "need_to_pass" } },
    });

    // Choosing every option can't pass: a single-answer question takes one.
    const everyOption = await evaluate({
      quizId: "qz_check",
      answers: { q1: ["q1a", "q1b"], q2: ["q2a", "q2b", "q2c"] },
    });
    expect(everyOption).toMatchObject({
      status: 400,
      body: { details: { reason: "answers_missing_or_invalid" } },
    });

    const full = await evaluate({
      quizId: "qz_check",
      answers: { q1: ["q1a"], q2: ["q2a", "q2b"] },
    });
    expect(full).toMatchObject({ status: 200, body: { pass: true, score: 100 } });
    expect((await complete()).status).toBe(200);

    const lessonRow = await runtime.db
      .select({ id: schema.lessons.id })
      .from(schema.lessons)
      .where(
        and(
          eq(schema.lessons.schoolId, world.schoolA.id),
          eq(schema.lessons.publicId, lessonId),
        ),
      )
      .limit(1);
    const evaluations = await runtime.db
      .select()
      .from(schema.lessonEvaluations)
      .where(eq(schema.lessonEvaluations.lessonId, lessonRow[0]!.id));
    expect(evaluations).toHaveLength(2);
    expect(evaluations.map((row) => row.quizId)).toEqual(["qz_check", "qz_check"]);
    expect(evaluations[0]?.score).toBeCloseTo((1 / 3) * 100, 4);
    expect(evaluations[0]?.passingGrade).toBe(70);
    expect(evaluations[1]?.score).toBe(100);
    await runtime.close();
  });

  it("refuses an attempt before enrollment and answers in the old shape", async () => {
    const { runtime, evaluate } = await setup({ enroll: false });
    const beforeEnrollment = await evaluate({
      quizId: "qz_check",
      answers: { q1: ["q1a"] },
    });
    expect(beforeEnrollment.status).toBe(403);
    const byIndex = await evaluate({ answers: [[0], [0, 1]] });
    expect(byIndex.status).toBe(400);
    await runtime.close();
  });

  it("refuses unknown questions or options and a quiz that is no longer there", async () => {
    const { runtime, evaluate, replaceQuiz } = await setup();
    expect(
      (await evaluate({ quizId: "qz_check", answers: { nope: ["q1a"] } })).body,
    ).toMatchObject({ details: { reason: "answers_missing_or_invalid" } });
    expect(
      (await evaluate({ quizId: "qz_check", answers: { q1: ["q2a"] } })).body,
    ).toMatchObject({ details: { reason: "answers_missing_or_invalid" } });

    await replaceQuiz({ ...quizAttrs(), id: "qz_new" });
    const stale = await evaluate({ quizId: "qz_check", answers: { q1: ["q1a"] } });
    expect(stale).toMatchObject({
      status: 409,
      body: { code: "conflict", details: { reason: "quiz_changed" } },
    });
    await runtime.close();
  });

  it("grades against the published quiz while a draft is pending", async () => {
    const { runtime, adminHeaders, lessonId, evaluate } = await setup();
    const current = await dispatch(runtime, {
      method: "GET",
      path: `/v1/lessons/${lessonId}`,
      headers: adminHeaders,
    });
    const drafted = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/lessons/${lessonId}`,
      headers: adminHeaders,
      body: {
        content: quizPage({ ...quizAttrs(), id: "qz_draft" }),
        expectedContentVersion: (current.body as { contentVersion: number })
          .contentVersion,
      },
    });
    expect(drafted).toMatchObject({
      status: 200,
      body: { hasUnpublishedChanges: true },
    });
    expect(
      (await evaluate({ quizId: "qz_check", answers: { q1: ["q1a"] } })).status,
    ).toBe(200);
    expect(
      await evaluate({ quizId: "qz_draft", answers: { q1: ["q1a"] } }),
    ).toMatchObject({ status: 409, body: { details: { reason: "quiz_changed" } } });
    await runtime.close();
  });

  it("passes every attempt when the quiz has no pass mark", async () => {
    const { runtime, evaluate, replaceQuiz, complete } = await setup();
    await replaceQuiz({ ...quizAttrs(), passingGrade: null });
    const attempt = await evaluate({ quizId: "qz_check", answers: {} });
    expect(attempt).toMatchObject({
      status: 200,
      body: { pass: true, score: 0, passingGrade: null },
    });
    expect((await complete()).status).toBe(200);
    await runtime.close();
  });

  it("needs a pass at the current quiz to complete, and keeps a recorded completion", async () => {
    const { runtime, evaluate, complete, replaceQuiz } = await setup();
    const passAll = { q1: ["q1a"], q2: ["q2a", "q2b"] };
    expect(
      (await evaluate({ quizId: "qz_check", answers: passAll })).body,
    ).toMatchObject({
      pass: true,
    });

    // Editing the quiz but keeping its ID keeps the pass.
    await replaceQuiz({ ...quizAttrs(), passingGrade: 90 });
    expect((await complete()).status).toBe(200);

    // A new quiz starts with no attempts, but the recorded completion stays.
    await replaceQuiz({ ...quizAttrs(), id: "qz_replacement" });
    expect((await complete()).status).toBe(200);
    await runtime.close();
  });

  it("does not count a pass at a replaced quiz towards the new one", async () => {
    const { runtime, evaluate, complete, replaceQuiz } = await setup();
    await evaluate({
      quizId: "qz_check",
      answers: { q1: ["q1a"], q2: ["q2a", "q2b"] },
    });
    await replaceQuiz({ ...quizAttrs(), id: "qz_replacement" });
    expect(await complete()).toMatchObject({
      status: 400,
      body: { details: { reason: "need_to_pass" } },
    });
    await evaluate({
      quizId: "qz_replacement",
      answers: { q1: ["q1a"], q2: ["q2a", "q2b"] },
    });
    expect((await complete()).status).toBe(200);
    await runtime.close();
  });

  it("rate limits attempts per learner membership", async () => {
    const { runtime, evaluate } = await setup();
    for (let attempt = 0; attempt < QUIZ_EVALUATION_RATE_LIMIT.limit; attempt += 1) {
      expect((await evaluate({ quizId: "qz_check", answers: {} })).status).toBe(200);
    }
    const limited = await evaluate({ quizId: "qz_check", answers: {} });
    expect(limited).toMatchObject({ status: 429, body: { code: "rate_limited" } });
    await runtime.close();
  });
});

describe.serial("reading the latest quiz attempt", () => {
  it("returns null before any attempt, then the latest attempt with its answers", async () => {
    const { runtime, world, clock, lessonId, evaluate, readAttempt } = await setup();
    const none = await readAttempt();
    expect(none).toMatchObject({ status: 200, body: null });
    contract.getLearnerQuizAttempt.responses[200].parse(none.body);

    await evaluate({ quizId: "qz_check", answers: { q1: ["q1b"], q2: ["q2a"] } });
    clock.advance(60_000);
    const latest = await evaluate({
      quizId: "qz_check",
      answers: { q1: ["q1a"], q2: ["q2a", "q2b"] },
    });
    expect(latest.body).toMatchObject({ pass: true, correctOptionIds: null });

    const read = await readAttempt();
    expect(read).toMatchObject({
      status: 200,
      body: {
        quizId: "qz_check",
        pass: true,
        score: 100,
        passingGrade: 70,
        answers: { q1: ["q1a"], q2: ["q2a", "q2b"] },
        // The quiz doesn't show correct answers, so none are sent.
        correctOptionIds: null,
        createdAt: "2026-03-01T00:01:00.000Z",
      },
    });
    contract.getLearnerQuizAttempt.responses[200].parse(read.body);

    // Every attempt keeps the learner's answers.
    const lessonRow = await runtime.db
      .select({ id: schema.lessons.id })
      .from(schema.lessons)
      .where(
        and(
          eq(schema.lessons.schoolId, world.schoolA.id),
          eq(schema.lessons.publicId, lessonId),
        ),
      );
    const rows = await runtime.db
      .select({ answers: schema.lessonEvaluations.answers })
      .from(schema.lessonEvaluations)
      .where(eq(schema.lessonEvaluations.lessonId, lessonRow[0]!.id))
      .orderBy(schema.lessonEvaluations.createdAt);
    expect(rows.map((row) => row.answers)).toEqual([
      { q1: ["q1b"], q2: ["q2a"] },
      { q1: ["q1a"], q2: ["q2a", "q2b"] },
    ]);
    await runtime.close();
  });

  it("forgets attempts at a replaced quiz and drops options an edit removed", async () => {
    const { runtime, evaluate, readAttempt, replaceQuiz } = await setup();
    await evaluate({ quizId: "qz_check", answers: { q1: ["q1b"], q2: ["q2c"] } });

    // Same quiz ID, but option q2c is gone: the stored pick isn't restored.
    const edited = quizAttrs();
    edited.questions[1]!.options = edited.questions[1]!.options.slice(0, 2);
    await replaceQuiz(edited);
    expect((await readAttempt()).body).toMatchObject({ answers: { q1: ["q1b"] } });

    await replaceQuiz({ ...quizAttrs(), id: "qz_new" });
    expect(await readAttempt()).toMatchObject({ status: 200, body: null });
    await runtime.close();
  });

  it("returns null answers for an attempt saved before answers were kept", async () => {
    const { runtime, evaluate, readAttempt } = await setup();
    await evaluate({ quizId: "qz_check", answers: { q1: ["q1a"] } });
    await runtime.db.update(schema.lessonEvaluations).set({ answers: null });
    expect((await readAttempt()).body).toMatchObject({ answers: null, pass: false });
    await runtime.close();
  });

  it("checks access like grading: enrollment, published quiz lesson, drip", async () => {
    const notEnrolled = await setup({ enroll: false });
    expect((await notEnrolled.readAttempt()).status).toBe(403);
    await notEnrolled.runtime.close();

    const {
      runtime,
      world,
      adminHeaders,
      learnerHeaders,
      productId,
      lessonId,
      readAttempt,
    } = await setup();
    const plain = await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${productId}/lessons`,
      headers: adminHeaders,
      body: {
        title: "No quiz",
        content: { type: "doc", content: [{ type: "paragraph" }] },
        status: "published",
      },
    });
    const noQuiz = await dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/products/${productId}/lessons/${(plain.body as { id: string }).id}/evaluation`,
      headers: learnerHeaders,
    });
    expect(noQuiz.status).toBe(404);

    await runtime.db
      .update(schema.lessons)
      .set({ dripDelaySeconds: 86_400 })
      .where(
        and(
          eq(schema.lessons.schoolId, world.schoolA.id),
          eq(schema.lessons.publicId, lessonId),
        ),
      );
    expect(await readAttempt()).toMatchObject({
      status: 403,
      body: { details: { reason: "lesson_locked" } },
    });
    await runtime.close();
  });

  it("is not rate limited", async () => {
    const { runtime, readAttempt } = await setup();
    for (let read = 0; read <= QUIZ_EVALUATION_RATE_LIMIT.limit; read += 1) {
      expect((await readAttempt()).status).toBe(200);
    }
    await runtime.close();
  });
});

describe.serial("showing correct answers after submitting", () => {
  it("sends the correct options only when the author turned it on", async () => {
    const {
      runtime,
      world,
      productId,
      lessonId,
      learnerHeaders,
      evaluate,
      readAttempt,
      replaceQuiz,
    } = await setup();
    await replaceQuiz({ ...quizAttrs(), showCorrectAnswers: true });
    const correctOptionIds = { q1: ["q1a"], q2: ["q2a", "q2b"] };

    const graded = await evaluate({ quizId: "qz_check", answers: { q1: ["q1b"] } });
    expect(graded).toMatchObject({
      status: 200,
      body: { pass: false, correctOptionIds },
    });
    contract.evaluateLearnerQuiz.responses[200].parse(graded.body);
    expect((await readAttempt()).body).toMatchObject({
      answers: { q1: ["q1b"] },
      correctOptionIds,
    });

    // The lesson content itself still never carries them (L1).
    const product = await dispatch(runtime, {
      method: "GET",
      path: `/v1/public/${world.schoolA.publicId}/products/${productId}`,
      headers: learnerHeaders,
    });
    const lesson = (
      product.body as { lessons: Array<{ id: string; content: unknown }> }
    ).lessons.find((item) => item.id === lessonId)!;
    expect(JSON.stringify(lesson.content)).not.toContain('"correct"');
    expect(JSON.stringify(lesson.content)).toContain('"showCorrectAnswers":true');

    // Turning it off hides them again, for old attempts too.
    await replaceQuiz({ ...quizAttrs(), showCorrectAnswers: false });
    expect((await readAttempt()).body).toMatchObject({ correctOptionIds: null });
    expect((await evaluate({ quizId: "qz_check", answers: {} })).body).toMatchObject({
      correctOptionIds: null,
    });
    await runtime.close();
  });
});

describe.serial("quiz answers never reach learners (L1)", () => {
  it("strips answers from learner, public and preview reads; authors keep them", async () => {
    const { runtime, world, adminHeaders, learnerHeaders, productId, lessonId } =
      await setup();

    // Authors read the answers from the single-lesson read, as JSON and Markdown.
    const admin = await dispatch(runtime, {
      method: "GET",
      path: `/v1/lessons/${lessonId}`,
      headers: adminHeaders,
    });
    expect(admin.status).toBe(200);
    expect((admin.body as { content: unknown }).content).toEqual(quizPage());
    expect((admin.body as { markdown: string }).markdown).toContain(
      '<Option id="q1a" text="Correct" correct />',
    );
    contract.getLesson.responses[200].parse(admin.body);
    // Lists carry neither content form.
    const adminProduct = await dispatch(runtime, {
      method: "GET",
      path: `/v1/products/${productId}`,
      headers: adminHeaders,
    });
    expect(adminProduct.body).not.toHaveProperty("lessons.0.content");
    expect(adminProduct.body).not.toHaveProperty("lessons.0.markdown");
    contract.getProduct.responses[200].parse(adminProduct.body);

    const learner = await dispatch(runtime, {
      method: "GET",
      path: `/v1/public/${world.schoolA.publicId}/products/${productId}`,
      headers: learnerHeaders,
    });
    expect(learner.status).toBe(200);
    const learnerLesson = (
      learner.body as { lessons: Array<{ id: string; content: unknown }> }
    ).lessons.find((item) => item.id === lessonId)!;
    const learnerQuiz = {
      id: "qz_check",
      passingGrade: 70,
      showCorrectAnswers: false,
      questions: [
        {
          id: "q1",
          text: "One correct answer",
          multiple: false,
          options: [
            { id: "q1a", text: "Correct" },
            { id: "q1b", text: "Wrong" },
          ],
        },
        {
          id: "q2",
          text: "Two correct answers",
          multiple: true,
          options: [
            { id: "q2a", text: "Correct one" },
            { id: "q2b", text: "Correct two" },
            { id: "q2c", text: "Wrong" },
          ],
        },
      ],
    };
    expect(learnerLesson.content).toEqual({
      type: "doc",
      content: [quizPage().content[0], { type: "quiz", attrs: learnerQuiz }],
    });
    expect(learnerLesson).not.toHaveProperty("markdown");
    expect(JSON.stringify(learner.body)).not.toContain('"correct"');
    expect(learner.body).not.toHaveProperty("lessons.0.contentVersion");
    contract.getPublicProduct.responses[200].parse(learner.body);

    const anonymous = await dispatch(runtime, {
      method: "GET",
      path: `/v1/public/${world.schoolA.publicId}/products/${productId}`,
      headers: {},
    });
    expect(anonymous.status).toBe(200);
    expect(JSON.stringify(anonymous.body)).not.toContain('"correct"');
    contract.getPublicProduct.responses[200].parse(anonymous.body);

    const grant = await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${productId}/preview`,
      headers: adminHeaders,
      body: { ttlSeconds: 300 },
    });
    expect(grant.status).toBe(201);
    const preview = await dispatch(runtime, {
      method: "GET",
      path: `/v1/preview/products/${productId}`,
      headers: { "x-preview-token": (grant.body as { token: string }).token },
    });
    expect(preview.status).toBe(200);
    const previewLesson = (
      preview.body as { lessons: Array<{ id: string; content: unknown }> }
    ).lessons.find((item) => item.id === lessonId)!;
    expect(previewLesson.content).toEqual(learnerLesson.content);
    expect(JSON.stringify(preview.body)).not.toContain('"correct"');
    contract.readPreviewProduct.responses[200].parse(preview.body);
    await runtime.close();
  });

  it("makes the learner contract refuse content that carries answers", () => {
    const lesson = {
      id: "lsn_1",
      title: "Quiz",
      type: "page",
      mediaId: null,
      sectionId: null,
      position: 1,
      status: "published",
      requiresEnrollment: true,
      dripDelaySeconds: null,
      dripAt: null,
      availableAt: null,
      publishedAt: null,
    } as const;
    const product = contract.getPublicProduct.responses[200];
    const base = {
      id: "prd_1",
      schoolId: "sch_1",
      kind: "course",
      status: "published",
      slug: "quiz",
      title: "Quiz",
      description: "",
      featuredImage: null,
      privacy: "public",
      leadMagnet: false,
      certificate: false,
      discussions: false,
      discussionSpaceId: null,
      publishedAt: null,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
      enrolled: true,
      sections: [],
    };
    expect(
      product.safeParse({ ...base, lessons: [{ ...lesson, content: quizPage() }] })
        .success,
    ).toBe(false);
    expect(
      product.safeParse({
        ...base,
        lessons: [{ ...lesson, content: { nested: [{ correct: true }] } }],
      }).success,
    ).toBe(false);
    expect(
      product.safeParse({
        ...base,
        lessons: [{ ...lesson, content: { type: "doc", content: [] } }],
      }).success,
    ).toBe(true);
  });
});
