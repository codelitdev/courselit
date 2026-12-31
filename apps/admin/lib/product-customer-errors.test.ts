import { describe, expect, it } from "bun:test";
import { customerActionError } from "./product-customer-errors";

describe("customerActionError", () => {
  it("says that a community plan gives the access", () => {
    expect(
      customerActionError("remove", {
        message: "The request conflicts with the current state.",
        details: { reason: "access_from_community_plan" },
      }),
    ).toContain("comes from a community plan");
  });

  it("shows the API's message for anything else", () => {
    expect(
      customerActionError("remove", {
        message: "Not found.",
        details: { reason: "other" },
      }),
    ).toBe("Not found.");
  });

  it("falls back to naming the action", () => {
    expect(customerActionError("remove", null)).toBe("Unable to remove access.");
    expect(customerActionError("cancel", null)).toBe(
      "Unable to cancel the subscription.",
    );
  });
});
