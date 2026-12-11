import { describe, expect, test } from "bun:test";
import {
  eventAudienceFilter,
  eventHref,
  eventJoinState,
  eventSignInHref,
  eventTimeRange,
  groupEventsByDay,
  icsDownloadName,
  nextSummaryEvent,
  relativeEventDay,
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
    signInToJoin: false,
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

  test("asks a visitor to sign in for the link, before and inside the window", () => {
    const visitor = { ...event, signInToJoin: true };
    expect(eventJoinState(visitor, new Date("2026-03-10T14:00:00.000Z"))).toBe("signIn");
    expect(eventJoinState(visitor, new Date("2026-03-10T15:10:00.000Z"))).toBe("signIn");
    expect(eventJoinState(visitor, new Date(END))).toBe("ended");
    expect(
      eventJoinState(
        { ...visitor, status: "cancelled" },
        new Date("2026-03-10T15:10:00.000Z"),
      ),
    ).toBe("cancelled");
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

describe("eventSignInHref", () => {
  test("signs in and comes back to the event's public page", () => {
    expect(eventSignInHref({ id: "evt_1" })).toBe("/login?next=%2Fevents%2Fevt_1");
    expect(eventSignInHref({ id: "a/b" })).toBe("/login?next=%2Fevents%2Fa%252Fb");
  });
});

describe("eventAudienceFilter", () => {
  test("names one audience or several, comma-separated", () => {
    expect(eventAudienceFilter(undefined)).toBeUndefined();
    expect(eventAudienceFilter("community")).toBe("community");
    expect(eventAudienceFilter(["community", "public"])).toBe("community,public");
    expect(eventAudienceFilter(["public", "public"])).toBe("public");
    expect(eventAudienceFilter([])).toBeUndefined();
  });
});

describe("nextSummaryEvent", () => {
  test("skips cancelled events", () => {
    const events = [
      { id: "a", status: "cancelled" as const },
      { id: "b", status: "published" as const },
    ];
    expect(nextSummaryEvent(events)?.id).toBe("b");
  });

  test("is null for no events or only cancelled ones", () => {
    expect(nextSummaryEvent([])).toBeNull();
    expect(nextSummaryEvent([{ status: "cancelled" as const }])).toBeNull();
  });
});

describe("relativeEventDay", () => {
  const now = new Date("2026-03-10T22:00:00.000Z");

  test("today and tomorrow in the viewer's time zone", () => {
    expect(relativeEventDay("2026-03-10T23:30:00.000Z", now, "UTC")).toBe("today");
    expect(relativeEventDay("2026-03-11T08:00:00.000Z", now, "UTC")).toBe("tomorrow");
    expect(relativeEventDay("2026-03-12T08:00:00.000Z", now, "UTC")).toBe("later");
  });

  test("uses the time zone's calendar day, not UTC's", () => {
    // 22:00 UTC is already 11 March in Kolkata (03:30), so 11 March is today.
    expect(relativeEventDay("2026-03-11T08:00:00.000Z", now, "Asia/Kolkata")).toBe(
      "today",
    );
    expect(relativeEventDay("2026-03-12T08:00:00.000Z", now, "Asia/Kolkata")).toBe(
      "tomorrow",
    );
  });

  test("tomorrow across the end of a month", () => {
    const lastDay = new Date("2026-03-31T10:00:00.000Z");
    expect(relativeEventDay("2026-04-01T10:00:00.000Z", lastDay, "UTC")).toBe("tomorrow");
  });
});
