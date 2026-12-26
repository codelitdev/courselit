import { describe, expect, it } from "bun:test";
import { lessonForwardHref, overviewLesson } from "@/lib/course-viewer-nav";

const base = {
  productSlug: "yoga",
  productId: "prd_1",
  previewToken: null,
  entryPoint: "product" as const,
};

describe("lessonForwardHref (#1097)", () => {
  it("goes to the next lesson", () => {
    expect(lessonForwardHref({ ...base, nextLessonId: "lsn_2" })).toBe(
      "/course/yoga/prd_1/lsn_2",
    );
  });

  it("leaves the course from the last lesson, back to where the learner came from", () => {
    expect(lessonForwardHref({ ...base, nextLessonId: null })).toBe("/p/yoga");
    expect(
      lessonForwardHref({ ...base, nextLessonId: null, entryPoint: "dashboard" }),
    ).toBe("/dashboard/products");
  });
});

describe("overviewLesson (#1353)", () => {
  const canOpen = (lesson: { id: string; open: boolean }) => lesson.open;

  it("goes to the first lesson the learner can open", () => {
    const second = { id: "lsn_2", open: true };
    expect(overviewLesson([{ id: "lsn_1", open: false }, second], canOpen)).toEqual({
      lesson: second,
      open: true,
    });
  });

  it("goes to the first lesson when all are locked", () => {
    const first = { id: "lsn_1", open: false };
    expect(overviewLesson([first, { id: "lsn_2", open: false }], canOpen)).toEqual({
      lesson: first,
      open: false,
    });
  });

  it("goes nowhere in a course without lessons", () => {
    expect(overviewLesson([], canOpen)).toBeNull();
  });
});
