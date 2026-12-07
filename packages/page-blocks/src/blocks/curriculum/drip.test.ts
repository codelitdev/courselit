import { describe, expect, test } from "bun:test";
import { sectionDripNotices } from "./drip";

const DAY = 24 * 60 * 60;
const now = new Date("2026-12-07T12:00:00.000Z");

const section = (
  id: string,
  drip: {
    dripEnabled?: boolean;
    dripType?: "relative-date" | "exact-date" | null;
    dripDelaySeconds?: number | null;
    dripAt?: string | null;
  } = {},
) => ({ id, title: id, ...drip });

const lesson = (id: string, sectionId: string | null, availableAt: string | null = null) => ({
  id,
  title: id,
  sectionId,
  requiresEnrollment: true,
  availableAt,
});

describe("sectionDripNotices for visitors", () => {
  test("a section without drip gets no notice", () => {
    const notices = sectionDripNotices(
      { sections: [section("a")], lessons: [lesson("l1", "a")] },
      now,
    );
    expect(notices.size).toBe(0);
  });

  test("a relative drip says how many days after enrolling", () => {
    const notices = sectionDripNotices(
      {
        sections: [
          section("a", { dripEnabled: true, dripType: "relative-date", dripDelaySeconds: 7 * DAY }),
        ],
        lessons: [lesson("l1", "a")],
      },
      now,
    );
    expect(notices.get("a")).toEqual({ kind: "days", days: 7 });
  });

  test("relative drips add up, skipping exact-date and undripped sections", () => {
    const notices = sectionDripNotices(
      {
        sections: [
          section("a", { dripEnabled: true, dripType: "relative-date", dripDelaySeconds: 2 * DAY }),
          section("b"),
          section("c", {
            dripEnabled: true,
            dripType: "exact-date",
            dripAt: "2027-01-01T00:00:00.000Z",
          }),
          section("d", { dripEnabled: true, dripType: "relative-date", dripDelaySeconds: 3 * DAY }),
        ],
        lessons: [],
      },
      now,
    );
    expect(notices.get("a")).toEqual({ kind: "days", days: 2 });
    expect(notices.has("b")).toBe(false);
    expect(notices.get("c")).toEqual({
      kind: "date",
      date: new Date("2027-01-01T00:00:00.000Z"),
    });
    expect(notices.get("d")).toEqual({ kind: "days", days: 5 });
  });

  test("part days round up and a zero delay gets no notice", () => {
    const notices = sectionDripNotices(
      {
        sections: [
          section("a", { dripEnabled: true, dripType: "relative-date", dripDelaySeconds: 0 }),
          section("b", { dripEnabled: true, dripType: "relative-date", dripDelaySeconds: 3600 }),
        ],
        lessons: [],
      },
      now,
    );
    expect(notices.has("a")).toBe(false);
    expect(notices.get("b")).toEqual({ kind: "days", days: 1 });
  });

  test("an exact date that has passed, or is missing, gets no notice", () => {
    const notices = sectionDripNotices(
      {
        sections: [
          section("past", {
            dripEnabled: true,
            dripType: "exact-date",
            dripAt: "2026-01-01T00:00:00.000Z",
          }),
          section("missing", { dripEnabled: true, dripType: "exact-date", dripAt: null }),
        ],
        lessons: [],
      },
      now,
    );
    expect(notices.size).toBe(0);
  });

  test("a drip that is switched off is ignored", () => {
    const notices = sectionDripNotices(
      {
        sections: [
          section("a", {
            dripEnabled: false,
            dripType: "relative-date",
            dripDelaySeconds: 7 * DAY,
          }),
        ],
        lessons: [],
      },
      now,
    );
    expect(notices.size).toBe(0);
  });
});

describe("sectionDripNotices for enrolled learners", () => {
  const dripped = section("a", {
    dripEnabled: true,
    dripType: "relative-date",
    dripDelaySeconds: 7 * DAY,
  });

  test("a section whose lessons all wait shows the earliest date", () => {
    const notices = sectionDripNotices(
      {
        enrolled: true,
        sections: [dripped],
        lessons: [
          lesson("l1", "a", "2026-12-14T12:00:00.000Z"),
          lesson("l2", "a", "2026-12-10T12:00:00.000Z"),
        ],
      },
      now,
    );
    expect(notices.get("a")).toEqual({
      kind: "date",
      date: new Date("2026-12-10T12:00:00.000Z"),
    });
  });

  test("a section with an open lesson gets no notice", () => {
    const notices = sectionDripNotices(
      {
        enrolled: true,
        sections: [dripped],
        lessons: [
          lesson("l1", "a", "2026-12-01T12:00:00.000Z"),
          lesson("l2", "a", "2026-12-14T12:00:00.000Z"),
        ],
      },
      now,
    );
    expect(notices.size).toBe(0);
  });

  test("a lesson without a date counts as open", () => {
    const notices = sectionDripNotices(
      {
        enrolled: true,
        sections: [dripped],
        lessons: [lesson("l1", "a", null), lesson("l2", "a", "2026-12-14T12:00:00.000Z")],
      },
      now,
    );
    expect(notices.size).toBe(0);
  });

  test("an empty section gets no notice", () => {
    const notices = sectionDripNotices(
      { enrolled: true, sections: [dripped], lessons: [] },
      now,
    );
    expect(notices.size).toBe(0);
  });
});
