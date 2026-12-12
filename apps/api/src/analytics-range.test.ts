import { describe, expect, it } from "bun:test";
import { analyticsWindow, localDay, startOfLocalDay } from "./analytics-range.js";

const now = new Date("2026-03-05T15:30:00.000Z");
const created = new Date("2026-01-10T08:00:00.000Z");

describe("analyticsWindow", () => {
  it("covers today only for 1d, compared with yesterday", () => {
    expect(analyticsWindow("1d", now, created)).toMatchObject({
      currentStart: new Date("2026-03-05T00:00:00.000Z"),
      previousStart: new Date("2026-03-04T00:00:00.000Z"),
      pointCount: 1,
    });
  });

  it("covers the last N days, compared with the N days before", () => {
    expect(analyticsWindow("7d", now, created)).toMatchObject({
      currentStart: new Date("2026-02-27T00:00:00.000Z"),
      previousStart: new Date("2026-02-20T00:00:00.000Z"),
      pointCount: 7,
    });
  });

  it("covers a year, compared with the year before", () => {
    const window = analyticsWindow("1y", now, created);
    expect(window.currentStart).toEqual(new Date("2025-03-05T00:00:00.000Z"));
    expect(window.previousStart).toEqual(new Date("2024-03-05T00:00:00.000Z"));
    expect(window.pointCount).toBe(366);
  });

  it("covers everything since the school's creation for lifetime, with nothing before", () => {
    expect(analyticsWindow("lifetime", now, created)).toMatchObject({
      currentStart: new Date("2026-01-10T00:00:00.000Z"),
      previousStart: new Date("2026-01-10T00:00:00.000Z"),
      pointCount: 55,
    });
  });

  it("counts days in the school's time zone (#1082)", () => {
    // 12:34 AM on Dec 12 in Kolkata is still Dec 11 in UTC.
    const sale = new Date("2026-12-11T19:04:00.000Z");
    const window = analyticsWindow("1d", sale, created, "Asia/Calcutta");
    expect(window.currentStart).toEqual(new Date("2026-12-11T18:30:00.000Z"));
    expect(window.previousStart).toEqual(new Date("2026-12-10T18:30:00.000Z"));
    expect(window.end).toEqual(new Date("2026-12-12T18:30:00.000Z"));
    expect(window.pointDates).toEqual(["2026-12-12"]);
    expect(window.dayOf(sale)).toBe("2026-12-12");
  });

  it("keeps UTC days without a usable time zone", () => {
    for (const zone of [null, undefined, "", "Not/AZone"]) {
      const window = analyticsWindow("7d", now, created, zone);
      expect(window.currentStart).toEqual(new Date("2026-02-27T00:00:00.000Z"));
      expect(window.pointDates[6]).toBe("2026-03-05");
      expect(window.end).toEqual(new Date("2026-03-06T00:00:00.000Z"));
    }
  });

  it("lists one point per day, starting at the period's first day", () => {
    const window = analyticsWindow("7d", now, created);
    expect(window.pointDates).toEqual([
      "2026-02-27",
      "2026-02-28",
      "2026-03-01",
      "2026-03-02",
      "2026-03-03",
      "2026-03-04",
      "2026-03-05",
    ]);
  });
});

describe("startOfLocalDay", () => {
  it("finds local midnight, across daylight-saving changes", () => {
    expect(startOfLocalDay("2026-12-12", "Asia/Calcutta")).toEqual(
      new Date("2026-12-11T18:30:00.000Z"),
    );
    // New York: EST (-5) before March 8th 2026, EDT (-4) after.
    expect(startOfLocalDay("2026-03-08", "America/New_York")).toEqual(
      new Date("2026-03-08T05:00:00.000Z"),
    );
    expect(startOfLocalDay("2026-03-09", "America/New_York")).toEqual(
      new Date("2026-03-09T04:00:00.000Z"),
    );
    expect(startOfLocalDay("2026-03-05", "UTC")).toEqual(new Date("2026-03-05T00:00:00.000Z"));
    expect(localDay(new Date("2026-03-09T03:59:59.000Z"), "America/New_York")).toBe(
      "2026-03-08",
    );
  });
});
