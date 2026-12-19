import { describe, expect, it } from "bun:test";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import {
  changesPublicSite,
  createStorefrontCache,
  createStorefrontCacheFromEnv,
  disabledStorefrontCache,
  type StorefrontCache,
} from "./storefront-cache.js";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Sent = { url: string; init: RequestInit };

function recordingFetch(status = 204) {
  const sent: Sent[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), init: init ?? {} });
    return new Response(null, { status });
  }) as typeof globalThis.fetch;
  return { sent, fetch };
}

describe("storefront cache client", () => {
  it("asks the storefront to clear the school, with the shared secret", async () => {
    const { sent, fetch } = recordingFetch();
    const cache = createStorefrontCache({
      url: "http://storefront:3001/",
      secret: "s3cret",
      fetch,
      debounceMs: 5,
    });
    cache.invalidateSchool("sch_a");
    expect(sent).toHaveLength(0);
    await wait(20);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("http://storefront:3001/api/internal/revalidate");
    expect(sent[0]!.init.method).toBe("POST");
    expect(new Headers(sent[0]!.init.headers).get("authorization")).toBe(
      "Bearer s3cret",
    );
    expect(JSON.parse(String(sent[0]!.init.body))).toEqual({ schoolId: "sch_a" });
  });

  it("sends a burst of changes to one school as one call", async () => {
    const { sent, fetch } = recordingFetch();
    const cache = createStorefrontCache({
      url: "http://storefront:3001",
      secret: "s3cret",
      fetch,
      debounceMs: 10,
    });
    for (let i = 0; i < 5; i += 1) cache.invalidateSchool("sch_a");
    cache.invalidateSchool("sch_b");
    await wait(40);
    const schools = sent
      .map((call) => JSON.parse(String(call.init.body)).schoolId)
      .sort();
    expect(schools).toEqual(["sch_a", "sch_b"]);
  });

  it("reports a failed call without throwing", async () => {
    const errors: string[] = [];
    const cache = createStorefrontCache({
      url: "http://storefront:3001",
      secret: "s3cret",
      fetch: (async () => {
        throw new Error("connection refused");
      }) as unknown as typeof globalThis.fetch,
      debounceMs: 1,
      onError: (_error, schoolId) => errors.push(schoolId),
    });
    cache.invalidateSchool("sch_a");
    await wait(20);
    expect(errors).toEqual(["sch_a"]);

    const { fetch } = recordingFetch(500);
    const failing: string[] = [];
    createStorefrontCache({
      url: "http://storefront:3001",
      secret: "s3cret",
      fetch,
      debounceMs: 1,
      onError: (_error, schoolId) => failing.push(schoolId),
    }).invalidateSchool("sch_b");
    await wait(20);
    expect(failing).toEqual(["sch_b"]);
  });

  it("is off unless both the URL and the secret are set", () => {
    expect(createStorefrontCacheFromEnv({})).toBe(disabledStorefrontCache);
    expect(
      createStorefrontCacheFromEnv({
        STOREFRONT_INTERNAL_URL: "http://storefront:3001",
      }),
    ).toBe(disabledStorefrontCache);
    expect(createStorefrontCacheFromEnv({ STOREFRONT_REVALIDATE_SECRET: "s" })).toBe(
      disabledStorefrontCache,
    );
    expect(
      createStorefrontCacheFromEnv({
        STOREFRONT_INTERNAL_URL: "http://storefront:3001",
        STOREFRONT_REVALIDATE_SECRET: "s",
      }),
    ).not.toBe(disabledStorefrontCache);
  });

  it("counts only successful writes as changes", () => {
    expect(changesPublicSite("PATCH", 200)).toBe(true);
    expect(changesPublicSite("POST", 201)).toBe(true);
    expect(changesPublicSite("DELETE", 204)).toBe(true);
    expect(changesPublicSite("GET", 200)).toBe(false);
    expect(changesPublicSite("PATCH", 400)).toBe(false);
    expect(changesPublicSite("POST", 403)).toBe(false);
  });
});

describe.serial("storefront cache invalidation from the API", () => {
  async function setup() {
    const cleared: string[] = [];
    const storefrontCache: StorefrontCache = {
      invalidateSchool: (schoolId) => cleared.push(schoolId),
    };
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, storefrontCache });
    const world = await seedWorld(runtime, clock);
    const staff = (
      method: string,
      path: string,
      body?: unknown,
      school = world.schoolA.publicId,
    ) =>
      dispatch(runtime, {
        method,
        path,
        headers: { cookie: world.owner.sessionCookie, "x-school-id": school },
        ...(body === undefined ? {} : { body }),
      });
    return { runtime, world, staff, cleared };
  }

  it("clears the school after a successful staff write, and only then", async () => {
    const { runtime, world, staff, cleared } = await setup();
    try {
      const read = await staff("GET", "/v1/school/overview");
      expect(read.status).toBe(200);
      expect(cleared).toEqual([]);

      const write = await staff("POST", "/v1/notifications/read-all");
      expect(write.status).toBeLessThan(400);
      expect(cleared).toEqual([world.schoolA.publicId]);

      const failed = await staff("PATCH", "/v1/school/website/pages/no-such-page", {
        title: "x",
      });
      expect(failed.status).toBeGreaterThanOrEqual(400);
      expect(cleared).toHaveLength(1);

      const publicRead = await dispatch(runtime, {
        method: "GET",
        path: `/v1/public/${world.schoolA.publicId}/site/settings`,
        headers: {},
      });
      expect(publicRead.status).toBe(200);
      expect(cleared).toHaveLength(1);
    } finally {
      await runtime.close();
    }
  });
});
