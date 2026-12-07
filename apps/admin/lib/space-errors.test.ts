import { describe, expect, it } from "bun:test";
import { spaceErrorMessage } from "./space-errors";

describe("spaceErrorMessage", () => {
  it("explains a duplicate space name", () => {
    expect(
      spaceErrorMessage({ message: "Conflict", details: { reason: "space_name_taken" } }),
    ).toBe("A space with this name already exists. Pick another name.");
  });

  it("falls back to the API message, then to a generic one", () => {
    expect(spaceErrorMessage({ message: "Nope", details: { reason: "other" } })).toBe("Nope");
    expect(spaceErrorMessage(null)).toBe("The request could not be completed.");
  });
});
