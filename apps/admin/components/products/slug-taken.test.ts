import { describe, expect, it } from "bun:test";
import { isSlugTaken } from "./product-workspace";

describe("isSlugTaken", () => {
  it("recognises only the taken-link message, which needs no support", () => {
    expect(
      isSlugTaken(new Error("Another product or page already uses this link.")),
    ).toBe(true);
    expect(isSlugTaken(new Error("Unable to save the details."))).toBe(false);
    expect(isSlugTaken("Another product or page already uses this link.")).toBe(false);
  });
});
