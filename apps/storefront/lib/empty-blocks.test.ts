import { describe, expect, it } from "bun:test";
import { hasVisitorContent } from "./empty-blocks";

const block = (name: string, settings?: Record<string, unknown>) => ({
  widgetId: "w",
  name,
  deletable: true,
  moveable: true,
  shared: false,
  settings,
});

describe("hasVisitorContent", () => {
  it("leaves out a media block with no image or video", () => {
    expect(hasVisitorContent(block("media"))).toBe(false);
    expect(hasVisitorContent(block("media", { media: null, youtubeLink: " " }))).toBe(
      false,
    );
  });

  it("keeps a media block with an upload or a video link", () => {
    expect(
      hasVisitorContent(block("media", { media: { url: "https://cdn.test/a.png" } })),
    ).toBe(true);
    expect(
      hasVisitorContent(block("media", { youtubeLink: "https://youtu.be/abc" })),
    ).toBe(true);
  });

  it("keeps every other block", () => {
    expect(hasVisitorContent(block("content"))).toBe(true);
  });
});
