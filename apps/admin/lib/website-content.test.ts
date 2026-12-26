import { describe, expect, it } from "bun:test";
import { websiteErrorMessage } from "./website-content";

describe("websiteErrorMessage", () => {
  it("says that an empty post can't be published (#1346)", () => {
    expect(
      websiteErrorMessage({
        message: "The request conflicts with current state.",
        details: { reason: "blog_content_required" },
      }),
    ).toBe("This post is empty. Write something before you publish it.");
  });

  it("falls back to the server's message, then to its own", () => {
    expect(websiteErrorMessage({ message: "Not found" })).toBe("Not found");
    expect(websiteErrorMessage(null)).toBe("Unable to save website content.");
  });
});
