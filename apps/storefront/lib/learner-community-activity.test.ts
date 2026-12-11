import { describe, expect, test } from "bun:test";
import {
  announceCommunityActivity,
  coalesceRequests,
  onCommunityActivity,
} from "./learner-community-activity";

describe("community activity announcements", () => {
  test("listeners hear each announcement until they unsubscribe", () => {
    const target = new EventTarget();
    let heard = 0;
    const stop = onCommunityActivity(() => {
      heard += 1;
    }, target);
    announceCommunityActivity(target);
    announceCommunityActivity(target);
    stop();
    announceCommunityActivity(target);
    expect(heard).toBe(2);
  });

  test("does nothing without a window", () => {
    expect(() => announceCommunityActivity(undefined)).not.toThrow();
    expect(onCommunityActivity(() => undefined, undefined)).toBeFunction();
  });
});

describe("coalesceRequests", () => {
  test("a burst of calls makes one request that every caller shares", async () => {
    let requests = 0;
    const load = coalesceRequests(async () => {
      requests += 1;
      return requests;
    }, 20);
    const results = await Promise.all([load(), load(), load()]);
    expect(requests).toBe(1);
    expect(results).toEqual([1, 1, 1]);
    // A later call, after the burst, makes a new request.
    expect(await load()).toBe(2);
  });

  test("each call restarts the wait, and a failure reaches every caller", async () => {
    const pending: Array<() => void> = [];
    let cleared = 0;
    const timers = {
      set: (callback: () => void) => {
        pending.push(callback);
        return pending.length - 1;
      },
      clear: () => {
        cleared += 1;
      },
    };
    const load = coalesceRequests(async () => {
      throw new Error("offline");
    }, 1000, timers);
    const settled = Promise.allSettled([load(), load()]);
    expect(cleared).toBe(1);
    pending.at(-1)!();
    const results = await settled;
    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
  });
});
