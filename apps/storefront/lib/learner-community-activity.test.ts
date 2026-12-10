import { describe, expect, test } from "bun:test";
import { announceCommunityActivity, onCommunityActivity } from "./learner-community-activity";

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
