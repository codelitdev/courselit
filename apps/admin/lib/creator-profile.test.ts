import { describe, expect, it } from "bun:test";
import {
  emptyCreatorProfile,
  hasProfileAnswers,
  parseCreatorProfile,
  TEACH_MAX,
  toggleSell,
} from "./creator-profile";

describe("creator profile", () => {
  it("starts empty and reads nothing from junk", () => {
    expect(parseCreatorProfile(undefined)).toEqual(emptyCreatorProfile());
    expect(parseCreatorProfile([1, 2])).toEqual(emptyCreatorProfile());
    expect(hasProfileAnswers(emptyCreatorProfile())).toBe(false);
  });

  it("keeps known answers in option order and caps the free text", () => {
    const parsed = parseCreatorProfile({
      teach: "x".repeat(200),
      sell: ["coaching", "course", "course", "other"],
      audience: "large",
    });
    expect(parsed.teach).toHaveLength(TEACH_MAX);
    expect(parsed.sell).toEqual(["course", "coaching"]);
    expect(parsed.audience).toBe("large");
    expect(hasProfileAnswers(parsed)).toBe(true);
  });

  it("toggles what they sell", () => {
    let profile = toggleSell(emptyCreatorProfile(), "coaching");
    profile = toggleSell(profile, "course");
    expect(profile.sell).toEqual(["course", "coaching"]);
    expect(toggleSell(profile, "coaching").sell).toEqual(["course"]);
  });
});
