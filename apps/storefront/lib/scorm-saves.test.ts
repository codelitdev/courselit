import { describe, expect, it } from "bun:test";
import { createScormSaves, SCORM_REQUEST_MAX_BYTES } from "./scorm-saves";

type Updates = Record<string, string>;

/** Saves to a server that answers each request with the next of `answers`,
 * then 200, and keeps the values it accepted. */
function setup(...answers: (number | "offline")[]) {
  const requests: Updates[] = [];
  const server: Updates = {};
  const timers: (() => void)[] = [];
  let hold: Promise<void> | null = null;
  const saves = createScormSaves({
    send: async (updates) => {
      requests.push(updates);
      const answer = answers.shift() ?? 200;
      if (hold) await hold;
      if (answer === "offline") throw new TypeError("offline");
      if (answer < 400) Object.assign(server, updates);
      return answer;
    },
    setTimer: (run) => {
      timers.push(run);
    },
  });
  return {
    saves,
    requests,
    server,
    timers,
    holdRequests() {
      let release!: () => void;
      hold = new Promise((resolve) => {
        release = () => {
          hold = null;
          resolve();
        };
      });
      return release;
    },
  };
}

const settle = () => Bun.sleep(1);
const values = (count: number, prefix = "cmi.interactions") =>
  Array.from({ length: count }, (_, index) => [`${prefix}.${index}.id`, `${index}`] as const);

describe("saving SCORM values", () => {
  it("sends more than the server's limit in ordered batches, one at a time", async () => {
    const { saves, requests, server, holdRequests } = setup();
    for (const [key, value] of values(250)) saves.pending.set(key, value);
    const release = holdRequests();
    saves.flush();
    saves.flush();
    await settle();
    expect(requests).toHaveLength(1);
    release();
    await settle();

    expect(requests.map((updates) => Object.keys(updates).length)).toEqual([100, 100, 50]);
    expect(requests.flatMap((updates) => Object.keys(updates))).toEqual(
      values(250).map(([key]) => key),
    );
    expect(Object.keys(server)).toHaveLength(250);
    expect(saves.pending.size).toBe(0);
  });

  it("retries a failed batch before the ones after it", async () => {
    for (const failure of [503, 429, "offline"] as const) {
      const { saves, requests, server, timers } = setup(200, failure);
      for (const [key, value] of values(250)) saves.pending.set(key, value);
      saves.flush();
      await settle();
      expect(requests).toHaveLength(2);
      expect(saves.pending.size).toBe(150);
      expect(timers).toHaveLength(1);

      timers[0]!();
      await settle();
      expect(requests[2]).toEqual(requests[1]!);
      expect(Object.keys(server)).toHaveLength(250);
      expect(saves.pending.size).toBe(0);
    }
  });

  it("keeps a value set while an older one was being sent", async () => {
    for (const answer of [503, 200]) {
      const { saves, server, timers, holdRequests } = setup(answer);
      saves.pending.set("cmi.core.lesson_status", "incomplete");
      const release = holdRequests();
      saves.flush();
      saves.pending.set("cmi.core.lesson_status", "completed");
      release();
      await settle();
      timers[0]?.();
      await settle();
      expect(server).toEqual({ "cmi.core.lesson_status": "completed" });
      expect(saves.pending.size).toBe(0);
    }
  });

  it("drops only the value the server refuses", async () => {
    const requests: Updates[] = [];
    const server: Updates = {};
    const saves = createScormSaves({
      send: async (updates) => {
        requests.push(updates);
        if ("bad..key" in updates) return 400;
        Object.assign(server, updates);
        return 200;
      },
    });
    for (const [key, value] of values(40)) saves.pending.set(key, value);
    saves.pending.set("bad..key", "x");
    for (const [key, value] of values(40, "cmi.objectives")) saves.pending.set(key, value);
    saves.flush();
    await settle();
    expect(Object.keys(server)).toHaveLength(80);
    expect(saves.pending.size).toBe(0);
    expect(requests.length).toBeLessThan(30);
  });

  it("stops retrying after a while, and starts again with the next save", async () => {
    const { saves, requests, server, timers } = setup(...Array<number>(8).fill(500));
    saves.pending.set("cmi.location", "1");
    saves.flush();
    await settle();
    for (let ran = 0; ran < timers.length; ran += 1) {
      timers[ran]!();
      await settle();
    }
    expect(requests).toHaveLength(8);
    expect(saves.pending.size).toBe(1);
    saves.flush();
    await settle();
    expect(server).toEqual({ "cmi.location": "1" });
  });

  it("splits what is left by size too, including values still being sent", () => {
    const { saves, holdRequests } = setup();
    holdRequests();
    saves.pending.set("cmi.suspend_data", "a".repeat(64_000));
    saves.pending.set("cmi.comments", "é".repeat(40_000));
    saves.pending.set("cmi.location", "7");
    saves.flush();
    const batches = saves.unsaved();
    expect(batches.map((updates) => Object.keys(updates))).toEqual([
      ["cmi.suspend_data"],
      ["cmi.comments", "cmi.location"],
    ]);
    for (const updates of batches) {
      expect(new Blob([JSON.stringify({ updates })]).size).toBeLessThan(
        SCORM_REQUEST_MAX_BYTES,
      );
    }
  });
});
