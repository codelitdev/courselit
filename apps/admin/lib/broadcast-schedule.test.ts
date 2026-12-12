import { describe, expect, it } from "bun:test";
import {
  BROADCAST_SCHEDULE_PAST_ERROR,
  broadcastScheduleTimeZoneNote,
  parseBroadcastScheduleTime,
} from "./broadcast-schedule";

describe("parseBroadcastScheduleTime (#1175)", () => {
  const now = new Date("2026-12-12T18:00").getTime();

  it("reads a future time in the browser's zone", () => {
    expect(parseBroadcastScheduleTime("2026-12-12T19:30", now)).toEqual({
      ok: true,
      sendAt: new Date("2026-12-12T19:30").getTime(),
    });
  });

  it("refuses a past, current, empty or broken time", () => {
    for (const value of ["2025-01-01T10:00", "2026-12-12T18:00", "", "not a date"]) {
      expect(parseBroadcastScheduleTime(value, now)).toEqual({
        ok: false,
        error: BROADCAST_SCHEDULE_PAST_ERROR,
      });
    }
  });
});

describe("broadcastScheduleTimeZoneNote (#1175)", () => {
  it("names the zone the picker uses", () => {
    expect(broadcastScheduleTimeZoneNote("Asia/Kolkata")).toBe(
      "Time zone: Asia/Kolkata (this browser's).",
    );
  });
});
