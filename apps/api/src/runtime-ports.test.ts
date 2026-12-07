import { describe, expect, test } from "bun:test";
import { bindUnusedPort } from "./runtime.js";

function fakeBinder(ports: number[]) {
  const closed: number[] = [];
  let next = 0;
  const bind = async () => {
    const port = ports[next++];
    if (port === undefined) throw new Error("out of ports");
    return { port, close: async () => void closed.push(port) };
  };
  return { bind, closed };
}

describe("bindUnusedPort", () => {
  test("keeps the first port it gets when that port is new", async () => {
    const used = new Set<number>();
    const { bind, closed } = fakeBinder([5001]);
    const bound = await bindUnusedPort(bind, used);
    expect(bound.port).toBe(5001);
    expect([...used]).toEqual([5001]);
    expect(closed).toEqual([]);
  });

  test("skips ports an earlier runtime used and releases them afterwards", async () => {
    const used = new Set([5001, 5002]);
    const { bind, closed } = fakeBinder([5001, 5002, 5003]);
    const bound = await bindUnusedPort(bind, used);
    expect(bound.port).toBe(5003);
    expect(used.has(5003)).toBe(true);
    expect(closed.sort()).toEqual([5001, 5002]);
  });

  test("gives up after the attempt limit and releases every held port", async () => {
    const used = new Set([5001]);
    const { bind, closed } = fakeBinder([5001, 5001, 5001]);
    await expect(bindUnusedPort(bind, used, 3)).rejects.toThrow("auth_listen_failed");
    expect(closed).toEqual([5001, 5001, 5001]);
  });

  test("never hands two real runtimes the same port", async () => {
    const { createPgliteRuntime } = await import("./runtime.js");
    const first = await createPgliteRuntime({});
    const firstUrl = first.auth.publicApiUrl;
    await first.close();
    const second = await createPgliteRuntime({});
    expect(second.auth.publicApiUrl).not.toBe(firstUrl);
    await second.close();
  });
});
