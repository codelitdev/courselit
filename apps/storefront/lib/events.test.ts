import { describe, expect, test } from "bun:test";
import {
  eventHref,
  eventJoinState,
  eventTimeRange,
  groupEventsByDay,
  icsDownloadName,
  showsEventTimeZone,
} from "./events";

const START = "2026-03-10T15:00:00.000Z";
const END = "2026-03-10T16:30:00.000Z";

describe("eventTimeRange", () => {
  test("shows the range in the given time zone", () => {
    expect(eventTimeRange(START, END, "en-GB", "UTC")).toContain("15:00");
    expect(eventTimeRange(START, END, "en-GB", "UTC")).toContain("16:30");
    // Berlin is UTC+1 in March before daylight saving.
    const berlin = eventTimeRange(START, END, "en-GB", "Europe/Berlin");
    expect(berlin).toContain("16:00");
    expect(berlin).toContain("17:30");
  });

  test("follows the language", () => {
    expect(eventTimeRange(START, END, "de", "UTC")).toContain("März");
  });
});

describe("showsEventTimeZone", () => {
  test("names the event's zone only when its clock differs from the viewer's", () => {
    expect(showsEventTimeZone(START, "Europe/Berlin", "Europe/Berlin")).toBe(false);
    expect(showsEventTimeZone(START, "Europe/Berlin", "Europe/Paris")).toBe(false);
    expect(showsEventTimeZone(START, "Europe/Berlin", "America/New_York")).toBe(true);
    expect(showsEventTimeZone(START, "UTC", "Asia/Kolkata")).toBe(true);
  });

  test("says nothing before the viewer's zone is known", () => {
    expect(showsEventTimeZone(START, "Europe/Berlin", null)).toBe(false);
  });

  test("names an unknown zone rather than hiding it", () => {
    expect(showsEventTimeZone(START, "Mars/Olympus", "UTC")).toBe(true);
  });
});

describe("eventJoinState", () => {
  const event = {
    status: "published" as const,
    joinUrl: null,
    joinOpensAt: "2026-03-10T14:45:00.000Z",
    endsAt: END,
  };

  test("waits for the window before the start", () => {
    expect(eventJoinState(event, new Date("2026-03-10T14:00:00.000Z"))).toBe("opensLater");
  });

  test("shows the link once the API gives it", () => {
    expect(
      eventJoinState(
        { ...event, joinUrl: "https://zoom.us/j/1" },
        new Date("2026-03-10T14:50:00.000Z"),
      ),
    ).toBe("join");
  });

  test("has no link to show inside the window without one", () => {
    expect(eventJoinState(event, new Date("2026-03-10T15:10:00.000Z"))).toBe("noLink");
  });

  test("is over at the end, and cancelled whenever it is cancelled", () => {
    expect(eventJoinState(event, new Date(END))).toBe("ended");
    expect(
      eventJoinState(
        { ...event, status: "cancelled", joinUrl: "https://zoom.us/j/1" },
        new Date("2026-03-10T15:10:00.000Z"),
      ),
    ).toBe("cancelled");
  });
});

describe("groupEventsByDay", () => {
  test("groups by the viewer's calendar day, keeping order", () => {
    const events = [
      { id: "a", startsAt: "2026-03-10T08:00:00.000Z" },
      { id: "b", startsAt: "2026-03-10T23:30:00.000Z" },
      { id: "c", startsAt: "2026-03-11T09:00:00.000Z" },
    ];
    expect(
      groupEventsByDay(events, "en-GB", "UTC").map((group) =>
        group.events.map((event) => event.id),
      ),
    ).toEqual([["a", "b"], ["c"]]);
    // In Berlin the late event is already the next day.
    const berlin = groupEventsByDay(events, "en-GB", "Europe/Berlin");
    expect(berlin.map((group) => group.events.map((event) => event.id))).toEqual([
      ["a"],
      ["b", "c"],
    ]);
    expect(berlin[0]!.label).toBe("Tuesday, 10 March 2026");
  });
});

describe("icsDownloadName", () => {
  test("keeps the API's name and always ends in .ics", () => {
    expect(icsDownloadName("weekly-call.ics")).toBe("weekly-call.ics");
    expect(icsDownloadName("weekly-call")).toBe("weekly-call.ics");
    expect(icsDownloadName("a/b")).toBe("a-b.ics");
    expect(icsDownloadName("")).toBe("event.ics");
  });
});

describe("eventHref", () => {
  test("links public events to the open site only from public pages", () => {
    expect(eventHref({ id: "evt_1", audience: "public" }, "public")).toBe("/events/evt_1");
    expect(eventHref({ id: "evt_1", audience: "public" }, "dashboard")).toBe(
      "/dashboard/events/evt_1",
    );
    expect(eventHref({ id: "evt_2", audience: "product" }, "public")).toBe(
      "/dashboard/events/evt_2",
    );
  });
});
