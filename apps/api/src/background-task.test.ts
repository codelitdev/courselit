import { describe, expect, it } from "bun:test";
import { startBackgroundTask, stopWithin } from "./background-task.js";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("startBackgroundTask", () => {
  it("waits for the run in hand when stopped, then never runs again", async () => {
    let runs = 0;
    let finished = 0;
    const stop = startBackgroundTask({
      intervalMs: 5,
      run: async () => {
        runs += 1;
        await wait(40);
        finished += 1;
      },
      onError: () => {},
    });
    await wait(25);
    // The timer has fired several times, but only one run is going.
    expect(runs).toBe(1);
    expect(finished).toBe(0);
    await stop();
    expect(finished).toBe(1);
    await wait(30);
    expect(runs).toBe(1);
  });

  it("reports a failed run and keeps going, even when it throws at once", async () => {
    const errors: unknown[] = [];
    const stop = startBackgroundTask({
      intervalMs: 60_000,
      firstRunMs: 1,
      run: () => {
        throw new Error("boom");
      },
      onError: (error) => errors.push(error),
    });
    await wait(20);
    await stop();
    expect(errors).toHaveLength(1);

    let runs = 0;
    const stopAgain = startBackgroundTask({
      intervalMs: 5,
      run: () => {
        runs += 1;
        throw new Error("boom");
      },
      onError: () => {},
    });
    await wait(60);
    await stopAgain();
    expect(runs).toBeGreaterThan(1);
  });
});

describe("stopWithin", () => {
  it("waits for everything, but not past the limit", async () => {
    let done = false;
    const quick = wait(10).then(() => {
      done = true;
    });
    expect(
      await stopWithin([quick, Promise.reject(new Error("failed to stop"))], 5_000),
    ).toBe(true);
    expect(done).toBe(true);

    const started = Date.now();
    expect(await stopWithin([new Promise(() => {})], 20)).toBe(false);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
