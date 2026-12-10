import { describe, expect, it } from "bun:test";
import {
  communityProfileComplete,
  communityWelcomeParagraphs,
} from "./community-welcome.js";

describe("communityWelcomeParagraphs", () => {
  it("splits on blank lines and keeps line breaks inside a paragraph", () => {
    expect(
      communityWelcomeParagraphs(
        "Hi!\r\n\r\nRead the rules\nthen say hi.\n \n\nSee you.",
      ),
    ).toEqual(["Hi!", "Read the rules\nthen say hi.", "See you."]);
  });

  it("has no paragraphs for an empty message", () => {
    expect(communityWelcomeParagraphs("")).toEqual([]);
    expect(communityWelcomeParagraphs("  \n\n  ")).toEqual([]);
  });
});

describe("communityProfileComplete", () => {
  it("needs both a photo and a bio", () => {
    expect(communityProfileComplete({ hasAvatar: true, bio: "Indie dev" })).toBe(true);
    expect(communityProfileComplete({ hasAvatar: true, bio: "  " })).toBe(false);
    expect(communityProfileComplete({ hasAvatar: false, bio: "Indie dev" })).toBe(
      false,
    );
  });
});
