import { describe, expect, test } from "bun:test";
import { createLearnerTranslator } from "@courselit/learner-i18n";
import {
  lessonCompletionError,
  requestLessonCompletion,
  tracksLessonCompletion,
} from "./lesson-completion";

describe("lessonCompletionError", () => {
  test("explains each refusal", () => {
    expect(lessonCompletionError(409, "need_to_pass")).toBe("needToPass");
    expect(lessonCompletionError(400, "live_session_not_started")).toBe(
      "liveSessionNotStarted",
    );
    expect(lessonCompletionError(409, "scorm_content_incomplete")).toBe("scormIncomplete");
    expect(lessonCompletionError(401, null)).toBe("signIn");
    expect(lessonCompletionError(403, null)).toBe("notYet");
    expect(lessonCompletionError(500, null)).toBe("failed");
  });

  test("every refusal has a message in each language", () => {
    for (const locale of ["en", "de"] as const) {
      const { t } = createLearnerTranslator(locale);
      for (const error of ["needToPass", "scormIncomplete", "signIn", "notYet", "failed"] as const) {
        expect(t(`course.completionErrors.${error}`)).not.toContain("completionErrors");
      }
    }
    expect(createLearnerTranslator("de").t("course.completionErrors.needToPass")).toBe(
      "Bestehe das Quiz, um diese Lektion abzuschließen.",
    );
  });
});

describe("requestLessonCompletion", () => {
  const headers = (extra?: Record<string, string>) => new Headers(extra);

  test("posts to the lesson's complete route and returns the certificate", async () => {
    let seen: { url: string; method?: string } | null = null;
    const fetcher = (async (url: string, init: RequestInit) => {
      seen = { url, method: init.method };
      return Response.json({ courseCompleted: true, certificateId: "cert_1" });
    }) as unknown as typeof fetch;
    expect(
      await requestLessonCompletion({ lessonId: "l 1", headers }, fetcher),
    ).toEqual({
      ok: true,
      courseCompleted: true,
      certificateId: "cert_1",
    });
    expect(seen).toEqual({
      url: "/api/v1/learner/lessons/l%201/complete",
      method: "POST",
    });
  });

  test("maps a refusal to its reason", async () => {
    const fetcher = (async () =>
      Response.json(
        { code: "conflict", details: { reason: "need_to_pass" } },
        { status: 409 },
      )) as unknown as typeof fetch;
    expect(await requestLessonCompletion({ lessonId: "l1", headers }, fetcher)).toEqual(
      {
        ok: false,
        status: 409,
        error: "needToPass",
      },
    );
  });

  test("reports a network failure", async () => {
    const fetcher = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await requestLessonCompletion({ lessonId: "l1", headers }, fetcher)).toEqual(
      {
        ok: false,
        status: 0,
        error: "failed",
      },
    );
  });
});

describe("tracksLessonCompletion", () => {
  test("course lessons are marked complete, download files are not", () => {
    expect(tracksLessonCompletion("course")).toBe(true);
    expect(tracksLessonCompletion("download")).toBe(false);
  });
});
