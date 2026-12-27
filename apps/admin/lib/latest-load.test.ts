import { describe, expect, test } from "bun:test";
import { createLatestLoad } from "./latest-load";

describe("createLatestLoad", () => {
  test("a new list makes the earlier one stale", () => {
    const loads = createLatestLoad();
    const upcoming = loads.start();
    expect(upcoming()).toBe(true);
    const drafts = loads.start();
    expect(upcoming()).toBe(false);
    expect(drafts()).toBe(true);
  });

  test("loading more keeps the current list, and goes stale with it", () => {
    const loads = createLatestLoad();
    const list = loads.start();
    const more = loads.join();
    expect(list()).toBe(true);
    expect(more()).toBe(true);
    loads.start();
    expect(more()).toBe(false);
  });
});
