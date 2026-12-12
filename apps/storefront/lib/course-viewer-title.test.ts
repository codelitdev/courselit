import { describe, expect, it } from "bun:test";
import { courseViewerTitle } from "./course-viewer-title";

const product = {
  title: "Desk Yoga Reset",
  lessons: [{ id: "lsn_1", title: "Posture check", sectionId: null, requiresEnrollment: true }],
};

describe("courseViewerTitle", () => {
  it("names the lesson and the course", () => {
    expect(courseViewerTitle(product, "lsn_1")).toBe("Posture check · Desk Yoga Reset");
  });

  it("names the course alone on the course page or for an unknown lesson", () => {
    expect(courseViewerTitle(product)).toBe("Desk Yoga Reset");
    expect(courseViewerTitle(product, "lsn_gone")).toBe("Desk Yoga Reset");
  });

  it("leaves the default title when the course isn't public", () => {
    expect(courseViewerTitle(null, "lsn_1")).toBeNull();
    expect(courseViewerTitle({ title: " ", lessons: [] })).toBeNull();
  });
});
