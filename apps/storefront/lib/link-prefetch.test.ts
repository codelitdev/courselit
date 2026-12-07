import { describe, expect, it } from "bun:test";
import { prefetchableHref } from "./link-prefetch";

describe("prefetchableHref", () => {
  it("prefetches pages of this site", () => {
    expect(prefetchableHref("/products")).toBe("/products");
    expect(prefetchableHref("/p/30-day-reset?ref=home#plans")).toBe(
      "/p/30-day-reset?ref=home#plans",
    );
    expect(prefetchableHref("/")).toBe("/");
  });

  it("skips other sites, API routes and files", () => {
    expect(prefetchableHref("https://courselit.app")).toBeNull();
    expect(prefetchableHref("//cdn.example.com/a")).toBeNull();
    expect(prefetchableHref("mailto:hi@example.com")).toBeNull();
    expect(prefetchableHref("/api/v1/learner/me")).toBeNull();
    expect(prefetchableHref("/sitemap.xml")).toBeNull();
    expect(prefetchableHref("")).toBeNull();
    expect(prefetchableHref(undefined)).toBeNull();
  });
});
