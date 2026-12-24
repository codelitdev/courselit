import { afterEach, describe, expect, it } from "bun:test";
import { createHostCache, resolveHost, schoolHostCache } from "./school-resolution";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  schoolHostCache.clear();
});
const school = { schoolId: "sch_a", subdomain: "a", name: "A" };

describe("host cache", () => {
  it("keeps a set number of hosts, dropping the least recently used", () => {
    const cache = createHostCache(60_000, 2);
    cache.set("a.example", school);
    cache.set("b.example", null);
    expect(cache.get("a.example")).toEqual(school);
    cache.set("c.example", null);
    expect(cache.get("a.example")).toEqual(school);
    expect(cache.get("b.example")).toBeUndefined();
    expect(cache.get("c.example")).toBeNull();
  });

  it("forgets expired hosts", () => {
    const cache = createHostCache(-1);
    cache.set("a.example", school);
    expect(cache.get("a.example")).toBeUndefined();
  });

  it("doesn't look up a host longer than a DNS name can be", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return Response.json(school);
    }) as unknown as typeof fetch;
    expect(await resolveHost(`${"a".repeat(250)}.example`)).toBeNull();
    expect(calls).toBe(0);
    expect((await resolveHost("a.example"))?.schoolId).toBe("sch_a");
    expect((await resolveHost("a.example"))?.schoolId).toBe("sch_a");
    expect(calls).toBe(1);
  });
});
