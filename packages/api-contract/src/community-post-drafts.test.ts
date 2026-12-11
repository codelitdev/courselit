import { describe, expect, it } from "bun:test";
import { nextWeeklyOccurrence } from "./community-post-drafts.js";

describe("nextWeeklyOccurrence", () => {
  it("goes out a week later at the same local time", () => {
    const at = new Date("2026-01-05T08:00:00.000Z"); // Monday 9:00 in Berlin
    expect(nextWeeklyOccurrence(at, "Europe/Berlin", at).toISOString()).toBe(
      "2026-01-12T08:00:00.000Z",
    );
  });

  it("keeps the local time across daylight-saving changes", () => {
    // Clocks go forward in Berlin on 29 March 2026 and back on 25 October.
    const spring = new Date("2026-03-23T08:00:00.000Z");
    expect(nextWeeklyOccurrence(spring, "Europe/Berlin", spring).toISOString()).toBe(
      "2026-03-30T07:00:00.000Z",
    );
    const autumn = new Date("2026-10-19T07:00:00.000Z");
    expect(nextWeeklyOccurrence(autumn, "Europe/Berlin", autumn).toISOString()).toBe(
      "2026-10-26T08:00:00.000Z",
    );
    const newYork = new Date("2026-03-02T14:00:00.000Z"); // Monday 9:00 EST
    expect(
      nextWeeklyOccurrence(newYork, "America/New_York", newYork).toISOString(),
    ).toBe("2026-03-09T13:00:00.000Z");
  });

  it("skips weeks already past, as after a worker outage", () => {
    const at = new Date("2026-01-05T08:00:00.000Z");
    const now = new Date("2026-02-03T00:00:00.000Z");
    expect(nextWeeklyOccurrence(at, "Europe/Berlin", now).toISOString()).toBe(
      "2026-02-09T08:00:00.000Z",
    );
    const exactlyDue = new Date("2026-01-12T08:00:00.000Z");
    expect(nextWeeklyOccurrence(at, "Europe/Berlin", exactlyDue).toISOString()).toBe(
      "2026-01-19T08:00:00.000Z",
    );
  });

  it("works in UTC and in zones without daylight saving", () => {
    const at = new Date("2026-06-01T23:30:00.000Z");
    expect(nextWeeklyOccurrence(at, "UTC", at).toISOString()).toBe(
      "2026-06-08T23:30:00.000Z",
    );
    expect(nextWeeklyOccurrence(at, "Asia/Kolkata", at).toISOString()).toBe(
      "2026-06-08T23:30:00.000Z",
    );
  });
});
