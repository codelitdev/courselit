import { describe, expect, it } from "bun:test";
import { hasCommunityText, isCommunitySetUp } from "./community-setup";

const untouched = { enabled: false, description: "", banner: "" };

describe("hasCommunityText", () => {
  it("is false for empty or whitespace text", () => {
    expect(hasCommunityText("")).toBe(false);
    expect(hasCommunityText("   ")).toBe(false);
    expect(hasCommunityText(null)).toBe(false);
  });

  it("is true for plain text", () => {
    expect(hasCommunityText("A place to share work")).toBe(true);
  });

  it("looks inside rich-text documents", () => {
    expect(
      hasCommunityText(JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] })),
    ).toBe(false);
    expect(
      hasCommunityText(
        JSON.stringify({
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }],
        }),
      ),
    ).toBe(true);
  });
});

describe("isCommunitySetUp", () => {
  it("is false for a school's untouched community", () => {
    expect(isCommunitySetUp(untouched, [])).toBe(false);
    expect(isCommunitySetUp(untouched, [{ status: "archived" }])).toBe(false);
  });

  it("is true once the community is live", () => {
    expect(isCommunitySetUp({ ...untouched, enabled: true }, [])).toBe(true);
  });

  it("is true with an active plan", () => {
    expect(isCommunitySetUp(untouched, [{ status: "active" }])).toBe(true);
  });

  it("is true when onboarding saved a description or welcome message", () => {
    expect(isCommunitySetUp({ ...untouched, description: "Makers chat" }, [])).toBe(true);
    expect(isCommunitySetUp({ ...untouched, banner: "Welcome in!" }, [])).toBe(true);
  });
});
