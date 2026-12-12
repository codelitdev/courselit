import { describe, expect, it } from "bun:test";
import { lessonForwardHref } from "@/lib/course-viewer-nav";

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
