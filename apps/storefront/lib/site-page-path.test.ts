import { describe, expect, it } from "bun:test";
import { sitePagePath, sitePageSlugForOldPath } from "./site-page-path";

describe("old /p/<page> addresses", () => {
  it("looks a page up by its own slug, and the old home page as the home page", () => {
    expect(sitePageSlugForOldPath("about")).toBe("about");
    expect(sitePageSlugForOldPath("homepage")).toBe("");
  });

  it("points at the page's own address and keeps the query", () => {
    expect(sitePagePath("about")).toBe("/about");
    expect(sitePagePath("")).toBe("/");
    expect(
      sitePagePath("about", { utm_source: "a b", tag: ["x", "y"], none: undefined }),
    ).toBe("/about?utm_source=a+b&tag=x&tag=y");
  });

  it("never leaves the site", () => {
    expect(sitePagePath("\\evil.example")).toBe("/%5Cevil.example");
    expect(sitePagePath("https://evil.example")).toBe("/https%3A//evil.example");
  });
});
