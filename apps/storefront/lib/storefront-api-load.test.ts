import { afterEach, describe, expect, it, mock } from "bun:test";
import { forwardedForHeaders } from "./forwarded-for";
import { loadPublicJson, shareInFlight } from "./public-api-json";
import {
  fetchResolvedHost,
  resolveHost,
  resolveSchoolForRequest,
  schoolHostCache,
} from "./school-resolution";
import { storefrontHeaders } from "./storefront-identity";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  schoolHostCache.clear();
});

function jsonResponse(status: number, body: unknown = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("loadPublicJson", () => {
  it("returns the body of a 200", async () => {
    const fetchImpl = mock(async () => jsonResponse(200, { slug: "terms" }));
    expect(await loadPublicJson("http://api/x", {}, fetchImpl as never)).toEqual({
      slug: "terms",
    });
  });

  it("answers null for a 404, so the cache can keep 'not there'", async () => {
    const fetchImpl = mock(async () => jsonResponse(404, { code: "not_found" }));
    expect(await loadPublicJson("http://api/x", {}, fetchImpl as never)).toBeNull();
  });

  it("throws on any other failure, so an outage is never cached", async () => {
    for (const status of [429, 500, 503]) {
      const fetchImpl = mock(async () => jsonResponse(status));
      await expect(
        loadPublicJson("http://api/x", {}, fetchImpl as never),
      ).rejects.toThrow(String(status));
    }
  });

  it("reads uncached, leaving caching to the caller", async () => {
    const fetchImpl = mock(async (_url: string, _init?: RequestInit) =>
      jsonResponse(200),
    );
    await loadPublicJson("http://api/x", {}, fetchImpl as never);
    expect(fetchImpl.mock.calls[0]?.[1]?.cache).toBe("no-store");
  });
});

describe("loadPublicJson headers", () => {
  it("sends the visitor's forwarded chain on the uncached read", async () => {
    const fetchImpl = mock(async (_url: string, _init?: RequestInit) =>
      jsonResponse(200),
    );
    await loadPublicJson(
      "http://api/x",
      { "x-forwarded-for": "203.0.113.7" },
      fetchImpl as never,
    );
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toEqual({
      accept: "application/json",
      "x-forwarded-for": "203.0.113.7",
    });
  });
});

describe("shareInFlight", () => {
  it("asks once for concurrent callers of the same key", async () => {
    const inFlight = new Map<string, Promise<unknown>>();
    let calls = 0;
    let release: (value: string) => void = () => {};
    const load = () => {
      calls++;
      return new Promise<string>((resolve) => {
        release = resolve;
      });
    };
    const results = Promise.all([
      shareInFlight("a", load, inFlight),
      shareInFlight("a", load, inFlight),
      shareInFlight("a", load, inFlight),
    ]);
    release("value");
    expect(await results).toEqual(["value", "value", "value"]);
    expect(calls).toBe(1);
  });

  it("starts afresh once the shared read settles, even after a failure", async () => {
    const inFlight = new Map<string, Promise<unknown>>();
    await expect(
      shareInFlight("a", () => Promise.reject(new Error("down")), inFlight),
    ).rejects.toThrow("down");
    expect(inFlight.size).toBe(0);
    expect(await shareInFlight("a", async () => "up", inFlight)).toBe("up");
    expect(inFlight.size).toBe(0);
  });

  it("keeps different keys apart", async () => {
    const inFlight = new Map<string, Promise<unknown>>();
    const [a, b] = await Promise.all([
      shareInFlight("a", async () => "A", inFlight),
      shareInFlight("b", async () => "B", inFlight),
    ]);
    expect([a, b]).toEqual(["A", "B"]);
  });
});

describe("forwardedForHeaders", () => {
  it("passes the visitor's forwarded chain along", () => {
    const headers = new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.2" });
    expect(forwardedForHeaders(headers)).toEqual({
      "x-forwarded-for": "203.0.113.7, 10.0.0.2",
    });
  });

  it("adds nothing when there is no chain", () => {
    expect(forwardedForHeaders(new Headers())).toEqual({});
    expect(forwardedForHeaders(new Headers({ "x-forwarded-for": "  " }))).toEqual({});
  });
});

describe("host lookup", () => {
  it("names the visitor to the API, so its limits apply per visitor", async () => {
    const fetchMock = mock(async (_url: string, _init?: RequestInit) =>
      jsonResponse(200, { schoolId: "sch_1", subdomain: "a", name: "A" }),
    );
    globalThis.fetch = fetchMock as never;
    const request = {
      headers: new Headers({ host: "a.example.com", "x-forwarded-for": "203.0.113.7" }),
      nextUrl: new URL("https://a.example.com/"),
      cookies: { get: () => undefined },
    };
    const resolution = await resolveSchoolForRequest(request as never);
    expect(resolution).toEqual({ status: "resolved", schoolId: "sch_1" });
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers["x-forwarded-for"]).toBe("203.0.113.7");
  });

  it("sends no forwarded chain when called without a visitor", async () => {
    const fetchMock = mock(async (_url: string, _init?: RequestInit) =>
      jsonResponse(404),
    );
    globalThis.fetch = fetchMock as never;
    expect(await fetchResolvedHost("a.example.com")).toBeNull();
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers["x-forwarded-for"]).toBeUndefined();
  });

  it("keeps a host's last answer while the API is down", async () => {
    const realNow = Date.now;
    try {
      let down = false;
      globalThis.fetch = mock(async () => {
        if (down) throw new Error("down");
        return jsonResponse(200, { schoolId: "sch_1", subdomain: "a", name: "A" });
      }) as never;
      await resolveHost("a.example.com");
      down = true;
      Date.now = () => realNow() + 10 * 60_000;
      expect((await resolveHost("a.example.com"))?.schoolId).toBe("sch_1");
      // A host never seen before has no answer to fall back on.
      await expect(resolveHost("new.example.com")).rejects.toThrow("down");
    } finally {
      Date.now = realNow;
    }
  });
});

describe("storefrontHeaders", () => {
  it("names the storefront only when a secret is configured", () => {
    expect(storefrontHeaders("s3cret")).toEqual({ "x-courselit-storefront": "s3cret" });
    expect(storefrontHeaders("  ")).toEqual({});
  });
});
