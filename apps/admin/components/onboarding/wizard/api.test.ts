import { describe, expect, it } from "bun:test";
import { courseLessonPage, freePlanBody } from "./api";

describe("courseLessonPage", () => {
  it("writes the creator's text as a page", () => {
    expect(courseLessonPage("text", "Hello", null)).toMatchObject({
      type: "doc",
      content: [{ type: "paragraph" }],
    });
  });

  it("keeps single line breaks inside a paragraph", () => {
    expect(courseLessonPage("text", "One\nTwo\n\nThree", null)).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "One" },
            { type: "hardBreak" },
            { type: "text", text: "Two" },
          ],
        },
        { type: "paragraph", content: [{ type: "text", text: "Three" }] },
      ],
    });
  });

  it("puts the uploaded video in a Video block", () => {
    expect(courseLessonPage("video", "", "med_1")).toEqual({
      type: "doc",
      content: [{ type: "video", attrs: { media: "med_1" } }],
    });
    expect(courseLessonPage("video", "", null)).toEqual({ type: "doc", content: [] });
  });
});

describe("freePlanBody", () => {
  it("names the free plan in the school's language", () => {
    expect(freePlanBody("en")).toMatchObject({ name: "Free", type: "free", kind: "free" });
    expect(freePlanBody("de").name).toBe("Kostenlos");
    expect(freePlanBody("es").name).toBe("Gratis");
  });
});
