import { describe, expect, it } from "bun:test";
import { contactErrorMessage } from "./contact-errors";

describe("contactErrorMessage", () => {
  it("explains why a team member's contact can't be changed", () => {
    expect(
      contactErrorMessage(
        { message: "Forbidden", details: { reason: "contact_is_team_member" } },
        "Unable to save.",
      ),
    ).toContain("on your team");
  });

  it("explains that a segment's name is taken (#1339)", () => {
    expect(
      contactErrorMessage(
        {
          message: "The request conflicts with current state.",
          details: { reason: "segment_name_taken" },
        },
        "Unable to save segment.",
      ),
    ).toContain("already have a segment with this name");
  });

  it("falls back to the server's message, then to the given one", () => {
    expect(contactErrorMessage({ message: "Not found" }, "Unable to save.")).toBe("Not found");
    expect(contactErrorMessage(null, "Unable to save.")).toBe("Unable to save.");
  });
});
