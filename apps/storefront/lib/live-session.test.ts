import { describe, expect, test } from "bun:test";
import {
  googleCalendarUrl,
  icsFile,
  icsFileName,
  readLiveSession,
  relativeStart,
  sessionTimeRange,
} from "./live-session";

const event = {
  title: "Day 2: Trauma-informed care, part 1",
  start: new Date("2027-01-12T15:00:00.000Z"),
  end: new Date("2027-01-12T16:30:00.000Z"),
  details: "Join: https://zoom.us/j/1\n\nLesson: https://school.example/l/1",
  location: "https://zoom.us/j/1",
};

describe("readLiveSession", () => {
  test("reads a complete block and works out the end and provider", () => {
    expect(
      readLiveSession({
        startsAt: "2027-01-12T15:00:00.000Z",
        duration: 90,
        url: "https://meet.google.com/abc-defg-hij",
      }),
    ).toEqual({
      start: event.start,
      end: event.end,
      durationMinutes: 90,
      url: "https://meet.google.com/abc-defg-hij",
      provider: "meet",
    });
  });

  test("keeps a session without a link (free preview) and drops an unsafe one", () => {
    expect(
      readLiveSession({ startsAt: "2027-01-12T15:00:00.000Z", duration: 60, url: null })
        ?.url,
    ).toBeNull();
    expect(
      readLiveSession({
        startsAt: "2027-01-12T15:00:00.000Z",
        duration: 60,
        url: "javascript:alert(1)",
      })?.url,
    ).toBeNull();
  });

  test("ignores an incomplete block", () => {
    expect(readLiveSession({ startsAt: null, duration: 60, url: null })).toBeNull();
    expect(readLiveSession({ startsAt: "soon", duration: 60 })).toBeNull();
  });
});

describe("calendar links", () => {
  test("Google Calendar takes UTC times and the details", () => {
    const url = new URL(googleCalendarUrl(event));
    expect(url.origin).toBe("https://calendar.google.com");
    expect(url.searchParams.get("dates")).toBe("20270112T150000Z/20270112T163000Z");
    expect(url.searchParams.get("text")).toBe(event.title);
    expect(url.searchParams.get("details")).toBe(event.details);
  });

  test("the .ics file escapes text and folds long lines", () => {
    const ics = icsFile({
      ...event,
      uid: "l1-1@courselit",
      now: new Date("2027-01-01T00:00:00.000Z"),
    });
    expect(ics).toContain("DTSTART:20270112T150000Z\r\n");
    expect(ics).toContain("DTEND:20270112T163000Z\r\n");
    expect(ics).toContain("SUMMARY:Day 2: Trauma-informed care\\, part 1\r\n");
    expect(ics).toContain(
      "DESCRIPTION:Join: https://zoom.us/j/1\\n\\nLesson: https://s",
    );
    for (const line of ics.split("\r\n")) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });

  test("file names are plain", () => {
    expect(icsFileName("Día 2: Q&A")).toBe("dia-2-q-a.ics");
    expect(icsFileName("!!!")).toBe("live-session.ics");
  });
});

describe("time text", () => {
  const now = new Date("2027-01-10T15:00:00.000Z");
  test("relative start picks the largest whole unit", () => {
    expect(relativeStart(new Date("2027-01-10T15:20:00.000Z"), now, "en")).toBe(
      "in 20 minutes",
    );
    expect(relativeStart(new Date("2027-01-10T18:00:00.000Z"), now, "en")).toBe(
      "in 3 hours",
    );
    expect(relativeStart(new Date("2027-01-12T15:00:00.000Z"), now, "en")).toBe(
      "in 2 days",
    );
  });

  test("the range is in the given time zone", () => {
    const range = sessionTimeRange(event.start, event.end, "en-US", "America/Chicago");
    expect(range).toContain("January 12, 2027");
    expect(range).toContain("9:00");
    expect(range).toContain("10:30");
  });
});
