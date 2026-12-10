import { describe, expect, it } from "bun:test";
import { messagingSavedNotice, WHO_CAN_MESSAGE_OPTIONS } from "./community-messaging";

describe("community direct message settings", () => {
  it("says what changed", () => {
    expect(messagingSavedNotice({ enabled: true })).toContain("on");
    expect(messagingSavedNotice({ enabled: false })).toContain("off");
    expect(messagingSavedNotice({ whoCanMessage: "team" })).toBe(
      "Members can now message only your team.",
    );
    expect(messagingSavedNotice({ whoCanMessage: "everyone" })).toBe(
      "Members can now message anyone in the community.",
    );
  });

  it("offers both policies", () => {
    expect(WHO_CAN_MESSAGE_OPTIONS.map((option) => option.value)).toEqual([
      "everyone",
      "team",
    ]);
  });
});
