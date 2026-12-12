import { describe, expect, it } from "bun:test";
import { savedDetailsDrafts } from "./product-details";

describe("savedDetailsDrafts", () => {
  it("shows the saved link, not the typed text", () => {
    expect(
      savedDetailsDrafts({ title: "One Pound Dinners", slug: "one-pound-dinners" }),
    ).toEqual({ title: "One Pound Dinners", slug: "one-pound-dinners" });
  });
});
