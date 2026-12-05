import { describe, expect, it } from "bun:test";
import {
  base64ToBytes,
  canRemindAboutDeletion,
  DELETION_REMINDER_AFTER_MS,
} from "./learner-data";

describe("canRemindAboutDeletion", () => {
  const now = new Date("2026-05-10T00:00:00.000Z");

  it("allows a first request", () => {
    expect(canRemindAboutDeletion(null, now)).toBe(true);
  });

  it("waits a week before a reminder", () => {
    const recent = new Date(now.getTime() - DELETION_REMINDER_AFTER_MS + 1);
    const old = new Date(now.getTime() - DELETION_REMINDER_AFTER_MS);
    expect(canRemindAboutDeletion(recent.toISOString(), now)).toBe(false);
    expect(canRemindAboutDeletion(old.toISOString(), now)).toBe(true);
  });
});

describe("base64ToBytes", () => {
  it("decodes the archive bytes", () => {
    expect([...base64ToBytes("UEsDBA==")]).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });
});
