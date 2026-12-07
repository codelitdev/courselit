import { describe, expect, it } from "bun:test";
import { planNamePlaceholder } from "./plan-name-placeholder";

describe("planNamePlaceholder", () => {
  it("matches the example to what the plan sells", () => {
    expect(planNamePlaceholder("course")).toBe("e.g. Full course access");
    expect(planNamePlaceholder("download")).toBe("e.g. Full download");
    expect(planNamePlaceholder("community")).toBe("e.g. Monthly membership");
  });

  it("never mentions a course for downloads or communities", () => {
    expect(planNamePlaceholder("download")).not.toContain("course");
    expect(planNamePlaceholder("community")).not.toContain("course");
  });

  it("falls back to a neutral example", () => {
    expect(planNamePlaceholder(undefined)).toBe("e.g. Standard");
  });
});
