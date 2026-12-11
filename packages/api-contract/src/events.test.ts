import { describe, expect, it } from "bun:test";
import {
  buildEventIcs,
  calendarUtcStamp,
  dueEventReminder,
  eventDescriptionText,
  eventIcsFileName,
  formatEventTime,
  googleCalendarUrl,
  isEventJoinWindowOpen,
  isValidTimeZone,
  parseEventAudiences,
  utcToZonedWallTime,
  zonedWallTimeToUtc,
} from "./events.js";
import { learnerEventListQuerySchema } from "./index.js";

const at = (iso: string) => new Date(iso);

describe("event time zones", () => {
  it("accepts IANA zones and rejects anything else", () => {
    expect(isValidTimeZone("Europe/Berlin")).toBe(true);
    expect(isValidTimeZone("America/New_York")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });

  it("turns a wall-clock time in a zone into UTC, across daylight saving", () => {
    // Winter: Berlin is UTC+1; summer: UTC+2.
    expect(zonedWallTimeToUtc("2026-01-15T15:00", "Europe/Berlin")?.toISOString()).toBe(
      "2026-01-15T14:00:00.000Z",
    );
    expect(zonedWallTimeToUtc("2026-07-15T15:00", "Europe/Berlin")?.toISOString()).toBe(
      "2026-07-15T13:00:00.000Z",
    );
    expect(
      zonedWallTimeToUtc("2026-03-10T09:30", "America/New_York")?.toISOString(),
    ).toBe("2026-03-10T13:30:00.000Z");
    expect(zonedWallTimeToUtc("2026-03-10T09:30", "Asia/Kolkata")?.toISOString()).toBe(
      "2026-03-10T04:00:00.000Z",
    );
    // 02:30 does not exist on the night clocks go forward: it moves on by the gap.
    expect(zonedWallTimeToUtc("2026-03-29T02:30", "Europe/Berlin")?.toISOString()).toBe(
      "2026-03-29T01:30:00.000Z",
    );
  });

  it("rejects malformed times and unknown zones", () => {
    expect(zonedWallTimeToUtc("2026-02-30T10:00", "UTC")).toBeNull();
    expect(zonedWallTimeToUtc("2026-03-10 10:00", "UTC")).toBeNull();
    expect(zonedWallTimeToUtc("2026-03-10T10:00", "Nowhere/City")).toBeNull();
  });

  it("round-trips UTC to the zone's wall-clock time", () => {
    const utc = at("2026-07-15T13:00:00.000Z");
    expect(utcToZonedWallTime(utc, "Europe/Berlin")).toBe("2026-07-15T15:00");
    expect(
      zonedWallTimeToUtc(utcToZonedWallTime(utc, "Asia/Tokyo"), "Asia/Tokyo"),
    ).toEqual(utc);
  });

  it("formats a time in the reader's zone and names the zone", () => {
    const text = formatEventTime(at("2026-03-10T15:00:00.000Z"), {
      timeZone: "Europe/Berlin",
      locale: "en",
    });
    expect(text).toContain("March 10, 2026");
    expect(text).toContain("4:00");
    expect(text).toMatch(/GMT\+1|CET/);
  });
});

describe("the join link window", () => {
  const startsAt = at("2026-03-10T15:00:00.000Z");
  const endsAt = at("2026-03-10T16:00:00.000Z");

  it("opens 15 minutes before the start and closes at the end", () => {
    expect(
      isEventJoinWindowOpen(at("2026-03-10T14:44:59.000Z"), startsAt, endsAt),
    ).toBe(false);
    expect(
      isEventJoinWindowOpen(at("2026-03-10T14:45:00.000Z"), startsAt, endsAt),
    ).toBe(true);
    expect(
      isEventJoinWindowOpen(at("2026-03-10T15:30:00.000Z"), startsAt, endsAt),
    ).toBe(true);
    expect(isEventJoinWindowOpen(endsAt, startsAt, endsAt)).toBe(false);
  });
});

describe("which reminder is due", () => {
  const startsAt = at("2026-03-10T15:00:00.000Z");
  const none = { "24h": null, "1h": null };
  const due = (
    now: string,
    goingSince: string | null,
    sent: typeof none | Record<string, Date | null> = none,
  ) =>
    dueEventReminder({
      now: at(now),
      startsAt,
      goingSince: goingSince ? at(goingSince) : null,
      sent: sent as never,
    });

  it("sends nothing before a day ahead, the day-before one, then the hour-before one", () => {
    const since = "2026-03-01T00:00:00.000Z";
    expect(due("2026-03-09T14:59:00.000Z", since)).toBeNull();
    expect(due("2026-03-09T15:00:00.000Z", since)).toBe("24h");
    expect(due("2026-03-10T13:59:00.000Z", since)).toBe("24h");
    expect(
      due("2026-03-10T14:00:00.000Z", since, { "24h": at(since), "1h": null }),
    ).toBe("1h");
  });

  it("never repeats a sent reminder and stops at the start", () => {
    const since = "2026-03-01T00:00:00.000Z";
    expect(
      due("2026-03-09T16:00:00.000Z", since, { "24h": at(since), "1h": null }),
    ).toBeNull();
    expect(
      due("2026-03-10T14:30:00.000Z", since, { "24h": at(since), "1h": at(since) }),
    ).toBeNull();
    expect(due("2026-03-10T15:00:00.000Z", since)).toBeNull();
  });

  it("skips the day-before reminder once the hour-before one is due", () => {
    expect(due("2026-03-10T14:10:00.000Z", "2026-03-01T00:00:00.000Z")).toBe("1h");
  });

  it("only reminds people who were going before the reminder time", () => {
    // Said yes 3 hours ahead: no day-before email, but the hour-before one.
    expect(due("2026-03-10T12:01:00.000Z", "2026-03-10T12:00:00.000Z")).toBeNull();
    expect(due("2026-03-10T14:00:00.000Z", "2026-03-10T12:00:00.000Z")).toBe("1h");
    // Said yes 30 minutes ahead: nothing.
    expect(due("2026-03-10T14:31:00.000Z", "2026-03-10T14:30:00.000Z")).toBeNull();
    // Not going.
    expect(due("2026-03-10T14:00:00.000Z", null)).toBeNull();
  });
});

describe("calendar files and links", () => {
  const event = {
    id: "evt_123",
    title: "Office hours, Q&A; part 1",
    description: "Bring one question.\nOr two.",
    startsAt: at("2026-03-10T15:00:00.000Z"),
    endsAt: at("2026-03-10T16:30:00.000Z"),
    status: "published" as const,
    url: "https://school.example.com/events/evt_123",
    host: "school.example.com",
    now: at("2026-03-01T00:00:00.000Z"),
  };

  it("writes a valid single-event .ics in UTC with escaped text and CRLF lines", () => {
    const ics = buildEventIcs(event);
    expect(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")).toBe(true);
    expect(ics.endsWith("END:VEVENT\r\nEND:VCALENDAR\r\n")).toBe(true);
    expect(ics).toContain("UID:evt_123@school.example.com\r\n");
    expect(ics).toContain("DTSTART:20260310T150000Z\r\n");
    expect(ics).toContain("DTEND:20260310T163000Z\r\n");
    expect(ics).toContain("DTSTAMP:20260301T000000Z\r\n");
    expect(ics).toContain("SUMMARY:Office hours\\, Q&A\\; part 1\r\n");
    expect(ics).toContain("STATUS:CONFIRMED");
    expect(ics.replace(/\r\n /g, "")).toContain(
      "DESCRIPTION:Bring one question.\\nOr two.\\n\\nhttps://school.example.com/events/evt_123",
    );
    expect(ics.split("\r\n").every((line) => !line.includes("\n"))).toBe(true);
    expect(buildEventIcs({ ...event, status: "cancelled" })).toContain(
      "STATUS:CANCELLED",
    );
  });

  it("folds long lines at 75 octets without splitting characters", () => {
    const ics = buildEventIcs({ ...event, title: "Ünïcödé ".repeat(30) });
    for (const line of ics.split("\r\n")) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    const unfolded = ics.replace(/\r\n /g, "");
    expect(unfolded).toContain(`SUMMARY:${"Ünïcödé ".repeat(30)}`);
  });

  it("never puts the join link in the file; it points at the event page", () => {
    const ics = buildEventIcs(event);
    expect(ics).toContain("URL:https://school.example.com/events/evt_123");
    expect(ics).not.toContain("zoom");
  });

  it("builds a Google Calendar link with UTC dates", () => {
    const url = new URL(googleCalendarUrl(event));
    expect(url.origin).toBe("https://calendar.google.com");
    expect(url.searchParams.get("action")).toBe("TEMPLATE");
    expect(url.searchParams.get("text")).toBe(event.title);
    expect(url.searchParams.get("dates")).toBe("20260310T150000Z/20260310T163000Z");
    expect(url.searchParams.get("details")).toContain(event.url);
  });

  it("names the file after the title", () => {
    expect(eventIcsFileName("Office hours: Q&A #1")).toBe("office-hours-qa-1.ics");
    expect(eventIcsFileName("???")).toBe("event.ics");
  });

  it("stamps instants in calendar UTC form", () => {
    expect(calendarUtcStamp(at("2026-12-31T23:59:59.999Z"))).toBe("20261231T235959Z");
  });
});

describe("event description text", () => {
  it("reads the text out of a rich-text document", () => {
    const doc = JSON.stringify({
      type: "doc",
      content: [
        { type: "heading", content: [{ type: "text", text: "Agenda" }] },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Intro" },
            { type: "hardBreak" },
            { type: "text", text: "Q&A" },
          ],
        },
      ],
    });
    expect(eventDescriptionText(doc)).toBe("Agenda\n\nIntro\nQ&A");
  });

  it("keeps plain text and shortens long text", () => {
    expect(eventDescriptionText("  Just text ")).toBe("Just text");
    expect(eventDescriptionText("x".repeat(50), 10)).toBe(`${"x".repeat(9)}…`);
  });
});

describe("event audience filters", () => {
  it("reads one audience or several, comma-separated, without repeats", () => {
    expect(parseEventAudiences("community")).toEqual(["community"]);
    expect(parseEventAudiences("community,public")).toEqual(["community", "public"]);
    expect(parseEventAudiences(" public , community,public ")).toEqual([
      "public",
      "community",
    ]);
  });

  it("refuses unknown audiences and empty lists", () => {
    expect(parseEventAudiences("community,everyone")).toBeNull();
    expect(parseEventAudiences("")).toBeNull();
    expect(parseEventAudiences(" , ")).toBeNull();
  });

  it("gives the learner event list the audiences as a list", () => {
    expect(
      learnerEventListQuerySchema.parse({ audience: "community,public" }).audience,
    ).toEqual(["community", "public"]);
    expect(learnerEventListQuerySchema.parse({}).audience).toBeUndefined();
    expect(learnerEventListQuerySchema.safeParse({ audience: "nobody" }).success).toBe(
      false,
    );
  });
});
