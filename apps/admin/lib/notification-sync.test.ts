import { describe, expect, it } from "bun:test";
import {
  backoffDelay,
  createSingleFlight,
  shouldRefreshOnFocus,
} from "./notification-sync";

describe("backoffDelay", () => {
  const options = { baseMs: 1_000, maxMs: 30_000 };

  it("doubles each attempt and caps at the maximum", () => {
    const top = { ...options, random: () => 0.999999 };
    expect([1, 2, 3, 4, 5, 6, 7].map((n) => backoffDelay(n, top))).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000,
    ]);
  });

  it("jitters between half and all of the step", () => {
    expect(backoffDelay(3, { ...options, random: () => 0 })).toBe(2_000);
    expect(backoffDelay(3, { ...options, random: () => 0.5 })).toBe(3_000);
    for (let i = 0; i < 100; i++) {
      const delay = backoffDelay(4, options);
      expect(delay).toBeGreaterThanOrEqual(4_000);
      expect(delay).toBeLessThanOrEqual(8_000);
    }
  });

  it("never waits less than half the base delay", () => {
    expect(backoffDelay(0, { ...options, random: () => 0 })).toBe(500);
  });
});

describe("createSingleFlight", () => {
  it("shares one run between overlapping calls", async () => {
    let calls = 0;
    let release!: () => void;
    const run = createSingleFlight(async () => {
      calls++;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return calls;
    });
    const first = run();
    const second = run();
    expect(second).toBe(first);
    release();
    expect(await Promise.all([first, second])).toEqual([1, 1]);
    expect(calls).toBe(1);
  });

  it("starts a new run once the previous one settles, even after a failure", async () => {
    let calls = 0;
    const run = createSingleFlight(async () => {
      calls++;
      if (calls === 1) throw new Error("offline");
      return calls;
    });
    await expect(run()).rejects.toThrow("offline");
    expect(await run()).toBe(2);
  });
});

describe("shouldRefreshOnFocus", () => {
  it("skips hidden tabs and recent loads", () => {
    expect(
      shouldRefreshOnFocus({ visible: false, lastLoadedAt: 0, now: 100_000 }),
    ).toBe(false);
    expect(
      shouldRefreshOnFocus({ visible: true, lastLoadedAt: 90_000, now: 100_000 }),
    ).toBe(false);
    expect(
      shouldRefreshOnFocus({ visible: true, lastLoadedAt: 80_000, now: 100_000 }),
    ).toBe(true);
  });
});
