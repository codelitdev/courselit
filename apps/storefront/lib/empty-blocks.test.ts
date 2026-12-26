import { describe, expect, it } from "bun:test";
import { getMediaUrl } from "@frontlit/page-builder/models";
import { hasCommunityBlock, hasVisitorContent } from "./empty-blocks";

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

  it("finds the same media as the page builder", () => {
    for (const media of [
      undefined,
      "",
      " https://cdn.test/a.png ",
      {},
      { url: "" },
      { file: "https://cdn.test/a.png" },
      { src: "https://cdn.test/a.png" },
      { url: 5 },
    ]) {
      expect(hasVisitorContent(block("media", { media }))).toBe(
        Boolean(getMediaUrl(media)),
      );
    }
  });

  it("uses nothing that only runs in the browser", async () => {
    const source = await Bun.file(new URL("./empty-blocks.ts", import.meta.url)).text();
    expect(source).not.toMatch(/^import (?!type )/m);
  });

  it("keeps every other block", () => {
    expect(hasVisitorContent(block("content"))).toBe(true);
  });
});

describe("hasCommunityBlock", () => {
  it("finds the Community block, so the homepage loads the community for it", () => {
    expect(hasCommunityBlock([block("header"), block("courselit-community")])).toBe(
      true,
    );
    expect(hasCommunityBlock([block("header"), block("media")])).toBe(false);
    expect(hasCommunityBlock(undefined)).toBe(false);
  });
});
