import { describe, expect, it } from "bun:test";
import {
  BROADCAST_SEND_NOW_AT,
  getBroadcastDelivery,
  isBroadcastScheduled,
  isBroadcastSending,
} from "./broadcast-status";

const now = Date.parse("2026-11-12T10:00:00Z");
const later = Date.parse("2026-11-13T09:00:00Z");

describe("getBroadcastDelivery", () => {
  it("shows when a broadcast went out", () => {
    const sentAt = "2026-11-12T06:21:16Z";
    expect(
      getBroadcastDelivery(
        { status: "completed", report: { broadcast: { sentAt, lockedAt: sentAt } } },
        now,
      ),
    ).toEqual({ kind: "sent", at: new Date(sentAt) });
  });

  it("shows the time of a scheduled broadcast", () => {
    expect(
      getBroadcastDelivery(
        { status: "active", emails: [{ delayInMillis: later }] },
        now,
      ),
    ).toEqual({ kind: "scheduled", at: new Date(later) });
  });

  it("tells a saved but unscheduled time apart from a scheduled one", () => {
    expect(
      getBroadcastDelivery(
        { status: "draft", emails: [{ delayInMillis: later }] },
        now,
      ),
    ).toEqual({ kind: "saved", at: new Date(later) });
  });

  it("shows nothing for a draft without a time, or a time already past", () => {
    expect(getBroadcastDelivery({ status: "draft", emails: [{}] }, now)).toEqual({
      kind: "none",
    });
    expect(
      getBroadcastDelivery(
        { status: "draft", emails: [{ delayInMillis: now - 1000 }] },
        now,
      ),
    ).toEqual({ kind: "none" });
    expect(getBroadcastDelivery(null, now)).toEqual({ kind: "none" });
  });
});

describe("isBroadcastSending (#1080)", () => {
  it("is true for a started broadcast with no future time", () => {
    expect(
      isBroadcastSending({ status: "active", emails: [{ delayInMillis: 0 }] }, now),
    ).toBe(true);
    expect(
      isBroadcastSending(
        { status: "active", report: { broadcast: { lockedAt: now } } },
        now,
      ),
    ).toBe(true);
  });

  it("is false while scheduled, once sent, and for drafts or paused ones", () => {
    expect(
      isBroadcastSending({ status: "active", emails: [{ delayInMillis: later }] }, now),
    ).toBe(false);
    expect(isBroadcastSending({ status: "completed" }, now)).toBe(false);
    expect(isBroadcastSending({ status: "draft" }, now)).toBe(false);
    expect(isBroadcastSending({ status: "paused" }, now)).toBe(false);
    expect(isBroadcastSending(null, now)).toBe(false);
  });
});

describe("BROADCAST_SEND_NOW_AT (#1162)", () => {
  it("never reads as a future time, whatever the clock says", () => {
    const sentNow = {
      status: "active",
      emails: [{ delayInMillis: BROADCAST_SEND_NOW_AT }],
    };
    for (const clock of [0, 1, now, later]) {
      expect(isBroadcastScheduled(sentNow, clock)).toBe(false);
      expect(isBroadcastSending(sentNow, clock)).toBe(true);
      expect(getBroadcastDelivery(sentNow, clock)).toEqual({ kind: "none" });
    }
  });
});
