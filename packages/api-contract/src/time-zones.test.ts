import { describe, expect, it } from "bun:test";
import {
  canonicalTimeZone,
  defaultScheduleTimeZone,
  isIanaTimeZone,
} from "./time-zones.js";
import { updateSchoolBodySchema } from "./index.js";

describe("canonicalTimeZone", () => {
  it("accepts IANA zones and returns their canonical spelling", () => {
    expect(canonicalTimeZone("Europe/Berlin")).toBe("Europe/Berlin");
    expect(canonicalTimeZone(" europe/berlin ")).toBe("Europe/Berlin");
    expect(canonicalTimeZone("UTC")).toBe("UTC");
    expect(canonicalTimeZone("America/New_York")).toBe("America/New_York");
  });

  it("refuses unknown zones, offsets and empty or long values", () => {
    for (const value of ["", "  ", "Mars/Olympus", "+05:30", "-08:00", "x".repeat(65)]) {
      expect(canonicalTimeZone(value)).toBeNull();
      expect(isIanaTimeZone(value)).toBe(false);
    }
  });
});

describe("defaultScheduleTimeZone", () => {
  it("prefers the school's zone and falls back to the viewer's", () => {
    expect(defaultScheduleTimeZone("Asia/Kolkata", "Europe/Berlin")).toBe("Asia/Kolkata");
    expect(defaultScheduleTimeZone(null, "Europe/Berlin")).toBe("Europe/Berlin");
    expect(defaultScheduleTimeZone(undefined, "UTC")).toBe("UTC");
    expect(defaultScheduleTimeZone("Mars/Olympus", "UTC")).toBe("UTC");
  });
});

describe("updateSchoolBodySchema timeZone", () => {
  it("takes an IANA zone in its canonical spelling", () => {
    const parsed = updateSchoolBodySchema.safeParse({ timeZone: "asia/kolkata" });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.timeZone).toBe("Asia/Kolkata");
  });

  it("refuses zones that aren't IANA ones", () => {
    for (const timeZone of ["Mars/Olympus", "+05:30", "", 42]) {
      expect(updateSchoolBodySchema.safeParse({ timeZone }).success).toBe(false);
    }
  });
});
