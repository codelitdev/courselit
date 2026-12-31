import { describe, expect, it } from "bun:test";
import {
  type AdminEvent,
  emptyEventForm,
  eventErrorMessage,
  type EventForm,
  eventFormToBody,
  eventListQuery,
  eventPublishWarnings,
  eventTimeSummary,
  eventToForm,
  scheduleTimeZone,
  timeZoneOptions,
} from "./events";

describe("scheduleTimeZone", () => {
  it("starts new items in the school's zone, else the browser's", () => {
    expect(scheduleTimeZone("Asia/Kolkata", "Europe/Berlin")).toBe("Asia/Kolkata");
    expect(scheduleTimeZone(null, "Europe/Berlin")).toBe("Europe/Berlin");
    expect(scheduleTimeZone(undefined, "Europe/Berlin")).toBe("Europe/Berlin");
    expect(scheduleTimeZone("Mars/Olympus", "Europe/Berlin")).toBe("Europe/Berlin");
  });

  it("gives an empty event form the school's zone", () => {
    expect(emptyEventForm(scheduleTimeZone("America/New_York", "UTC")).timeZone).toBe(
      "America/New_York",
    );
  });
});

const form = (overrides: Partial<EventForm> = {}): EventForm => ({
  title: "Office hours",
  description: "",
  startsAt: "2026-03-10T15:00",
  endsAt: "2026-03-10T16:00",
  timeZone: "Europe/Berlin",
  joinUrl: "https://zoom.us/j/1",
  recordingUrl: "",
  audience: "public",
  productId: "",
  communityPlanIds: [],
  ...overrides,
});

const event: AdminEvent = {
  id: "evt_1",
  title: "Office hours",
  description: "",
  startsAt: "2026-03-10T14:00:00.000Z",
  endsAt: "2026-03-10T15:00:00.000Z",
  timeZone: "Europe/Berlin",
  joinUrl: null,
  recordingUrl: null,
  status: "draft",
  audience: "community",
  productId: null,
  communityPlanIds: ["pln_a"],
  rsvpCounts: { going: 0, notGoing: 0 },
  publishedAt: null,
  cancelledAt: null,
  createdAt: "2026-03-01T00:00:00.000Z",
  updatedAt: "2026-03-01T00:00:00.000Z",
};

describe("eventFormToBody", () => {
  it("turns wall-clock times in the event's zone into UTC", () => {
    const result = eventFormToBody(form());
    expect(result).toEqual({
      ok: true,
      body: {
        title: "Office hours",
        description: "",
        startsAt: "2026-03-10T14:00:00.000Z",
        endsAt: "2026-03-10T15:00:00.000Z",
        timeZone: "Europe/Berlin",
        joinUrl: "https://zoom.us/j/1",
        recordingUrl: null,
        audience: "public",
        productId: null,
        communityPlanIds: [],
      },
    });
  });

  it("follows daylight saving time in the chosen zone", () => {
    const result = eventFormToBody(
      form({ startsAt: "2026-07-10T15:00", endsAt: "2026-07-10T16:00" }),
    );
    expect(result.ok && result.body.startsAt).toBe("2026-07-10T13:00:00.000Z");
  });

  it("keeps only the fields of the chosen audience", () => {
    const product = eventFormToBody(
      form({ audience: "product", productId: "prd_1", communityPlanIds: ["pln_a"] }),
    );
    expect(product.ok && product.body.productId).toBe("prd_1");
    expect(product.ok && product.body.communityPlanIds).toEqual([]);
    const community = eventFormToBody(
      form({ audience: "community", productId: "prd_1", communityPlanIds: ["pln_a"] }),
    );
    expect(community.ok && community.body.productId).toBeNull();
    expect(community.ok && community.body.communityPlanIds).toEqual(["pln_a"]);
  });

  it("rejects a missing title, end before start, bad links and a missing product", () => {
    expect(eventFormToBody(form({ title: "  " })).ok).toBe(false);
    expect(eventFormToBody(form({ endsAt: "2026-03-10T14:00" }))).toEqual({
      ok: false,
      error: "The event must end after it starts.",
    });
    expect(eventFormToBody(form({ joinUrl: "zoom.us/j/1" })).ok).toBe(false);
    expect(eventFormToBody(form({ recordingUrl: "ftp://x" })).ok).toBe(false);
    expect(eventFormToBody(form({ audience: "product" })).ok).toBe(false);
    expect(eventFormToBody(form({ timeZone: "Mars/Olympus" })).ok).toBe(false);
  });
});

describe("eventToForm", () => {
  it("shows the stored times in the event's own zone and round-trips", () => {
    const loaded = eventToForm(event);
    expect(loaded.startsAt).toBe("2026-03-10T15:00");
    expect(loaded.endsAt).toBe("2026-03-10T16:00");
    expect(loaded.communityPlanIds).toEqual(["pln_a"]);
    const body = eventFormToBody({ ...loaded, title: event.title });
    expect(body.ok && body.body.startsAt).toBe(event.startsAt);
  });
});

describe("emptyEventForm", () => {
  it("starts tomorrow at 17:00 for an hour", () => {
    const blank = emptyEventForm("UTC", new Date("2026-03-01T10:00:00Z"));
    expect(blank.startsAt).toBe("2026-03-02T17:00");
    expect(blank.endsAt).toBe("2026-03-02T18:00");
    expect(blank.audience).toBe("public");
  });
});

describe("eventErrorMessage", () => {
  it("explains the API's reasons", () => {
    expect(
      eventErrorMessage({ status: 400, body: { details: { reason: "too_long" } } }),
    ).toBe("An event can last at most 14 days.");
    expect(
      eventErrorMessage({ status: 400, body: { details: { reason: "event_not_published" } } }),
    ).toBe("Only a published event can be cancelled.");
    expect(eventErrorMessage({ status: 403, body: null })).toContain("permission");
    expect(eventErrorMessage({ status: 400, body: { message: "Nope" } })).toBe("Nope");
    expect(eventErrorMessage({ status: 500, body: null }, "Unable to save.")).toBe(
      "Unable to save.",
    );
  });
});

describe("eventTimeSummary", () => {
  it("adds the event's own time only when the zone differs", () => {
    expect(eventTimeSummary(event, "Europe/Berlin").eventZone).toBeNull();
    const other = eventTimeSummary(event, "America/New_York");
    expect(other.local).toContain("10:00 AM EDT");
    expect(other.eventZone).toContain("(Europe/Berlin)");
  });
});

describe("eventListQuery and timeZoneOptions", () => {
  it("maps the filters to the list query", () => {
    expect(eventListQuery("upcoming").get("when")).toBe("upcoming");
    expect(eventListQuery("past").get("when")).toBe("past");
    expect(eventListQuery("drafts").get("status")).toBe("draft");
  });

  it("always offers the current zone and UTC", () => {
    const zones = timeZoneOptions("Europe/Berlin");
    expect(zones).toContain("Europe/Berlin");
    expect(zones).toContain("UTC");
  });
});

describe("eventPublishWarnings", () => {
  const before = new Date("2026-03-01T00:00:00.000Z");
  const after = new Date("2026-03-11T00:00:00.000Z");

  it("says when the event has already ended", () => {
    expect(eventPublishWarnings(event, after)).toEqual(["This event has already ended."]);
  });

  it("says when an upcoming event has no join link", () => {
    expect(eventPublishWarnings({ ...event, joinUrl: null }, before)).toEqual([
      "It has no join link yet, so people won't see how to join online.",
    ]);
  });

  it("is quiet for an upcoming event with a link", () => {
    expect(eventPublishWarnings({ ...event, joinUrl: "https://zoom.us/j/1" }, before)).toEqual(
      [],
    );
  });
});
