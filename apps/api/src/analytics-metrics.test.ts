import { describe, expect, it } from "bun:test";
import {
  courseCompletionEvents,
  distinctPeopleMetric,
  growthPercent,
  periodMetric,
} from "./analytics-metrics.js";

const previousStart = new Date("2026-02-26T00:00:00.000Z");
const currentStart = new Date("2026-03-05T00:00:00.000Z");
const before = new Date("2026-02-20T00:00:00.000Z");
const previous = new Date("2026-03-01T00:00:00.000Z");
const current = new Date("2026-03-06T00:00:00.000Z");

describe("growthPercent", () => {
  it("has no percentage when the previous period was empty and this one isn't", () => {
    expect(growthPercent(1, 0)).toBeNull();
    expect(growthPercent(25, 0)).toBeNull();
  });

  it("is 0 when both periods are empty", () => {
    expect(growthPercent(0, 0)).toBe(0);
  });

  it("compares against a non-empty previous period", () => {
    expect(growthPercent(2, 1)).toBe(100);
    expect(growthPercent(3, 2)).toBe(50);
    expect(growthPercent(1, 2)).toBe(-50);
    expect(growthPercent(0, 4)).toBe(-100);
    expect(growthPercent(4, 4)).toBe(0);
    expect(growthPercent(1, 3)).toBe(-66.67);
  });
});

describe("periodMetric", () => {
  it("sums each period and ignores events before the previous one", () => {
    const events = [
      { date: before, value: 50 },
      { date: previous, value: 2 },
      { date: current, value: 3 },
      { date: current, value: 1 },
    ];
    expect(periodMetric(events, currentStart, previousStart)).toEqual({
      count: 4,
      growth: 100,
    });
  });

  it("reports a first event as new rather than +100%", () => {
    expect(periodMetric([{ date: current, value: 1 }], currentStart, previousStart)).toEqual({
      count: 1,
      growth: null,
    });
  });
});

describe("distinctPeopleMetric", () => {
  it("counts a person once per period however many memberships they have", () => {
    const rows = [
      { personId: "free-learner", date: current },
      { personId: "buyer", date: current },
      // The same buyer's plan-included copy, or a second product.
      { personId: "buyer", date: current },
      { personId: "returning", date: previous },
      { personId: "old", date: before },
    ];
    expect(distinctPeopleMetric(rows, currentStart, previousStart)).toEqual({
      count: 2,
      growth: 100,
    });
  });

  it("has no growth figure with no customers before", () => {
    expect(
      distinctPeopleMetric([{ personId: "a", date: current }], currentStart, previousStart),
    ).toEqual({ count: 1, growth: null });
  });
});

describe("courseCompletionEvents", () => {
  const memberships = [
    { id: "m-done", personId: "done" },
    { id: "m-partial", personId: "partial" },
  ];
  const progress = [
    { membershipId: "m-done", lessonId: "l1", completedAt: previous },
    { membershipId: "m-done", lessonId: "l2", completedAt: current },
    { membershipId: "m-partial", lessonId: "l1", completedAt: current },
    { membershipId: "m-partial", lessonId: "l2", completedAt: null },
  ];

  it("counts people who finished every published lesson, dated by the last one", () => {
    expect(
      courseCompletionEvents({ publishedLessonIds: ["l1", "l2"], memberships, progress }),
    ).toEqual([{ date: current, value: 1 }]);
  });

  it("ignores progress on lessons that are no longer published", () => {
    expect(
      courseCompletionEvents({
        publishedLessonIds: ["l2"],
        memberships,
        progress,
      }),
    ).toEqual([{ date: current, value: 1 }]);
  });

  it("has no completions for a course without published lessons", () => {
    expect(courseCompletionEvents({ publishedLessonIds: [], memberships, progress })).toEqual(
      [],
    );
  });

  it("keeps counting recorded finishers once after the course gains a lesson", () => {
    // Finishing the added lesson too doesn't move the date they first finished.
    const recorded = [
      { personId: "done", finishedAt: new Date(current.getTime() + 1_000) },
      { personId: "done", finishedAt: current },
    ];
    for (const publishedLessonIds of [["l1", "l2"], ["l1", "l2", "l3"], []]) {
      expect(
        courseCompletionEvents({ publishedLessonIds, memberships, progress, recorded }),
      ).toEqual([{ date: current, value: 1 }]);
    }
  });

  it("counts a person once across their direct and plan-included memberships", () => {
    const events = courseCompletionEvents({
      publishedLessonIds: ["l1"],
      memberships: [
        { id: "direct", personId: "p" },
        { id: "included", personId: "p" },
      ],
      progress: [
        { membershipId: "direct", lessonId: "l1", completedAt: current },
        { membershipId: "included", lessonId: "l1", completedAt: previous },
      ],
    });
    expect(events).toEqual([{ date: previous, value: 1 }]);
  });
});
