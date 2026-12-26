import { describe, expect, it } from "bun:test";
import { sequenceDeleteDescription } from "./sequence-delete";

describe("sequenceDeleteDescription", () => {
  it("says that an active sequence stops, and for how many contacts", () => {
    expect(
      sequenceDeleteDescription({ status: "active", entrantsCount: 3 }),
    ).toStartWith("This sequence is active, and 3 contacts are in it now.");
    expect(sequenceDeleteDescription({ status: "active", entrantsCount: 1 })).toContain(
      "1 contact is in it now",
    );
    expect(sequenceDeleteDescription({ status: "active" })).toContain("0 contacts are");
  });

  it("mentions contacts still in a paused sequence, and nothing for an empty draft", () => {
    expect(
      sequenceDeleteDescription({ status: "paused", entrantsCount: 2 }),
    ).toStartWith("This sequence isn't active, and 2 contacts are in it now.");
    expect(sequenceDeleteDescription({ status: "draft" })).toStartWith(
      "This will permanently delete",
    );
  });
});
