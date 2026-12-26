import { afterEach, describe, expect, it } from "bun:test";
import { checkoutReturnUrl } from "./checkout-return.js";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch, signInLearner } from "./test-learner-auth.js";

const FALLBACK = "https://app.test/checkout";
const env = {
  NODE_ENV: process.env.NODE_ENV,
  PLATFORM_SITE_DOMAIN: process.env.PLATFORM_SITE_DOMAIN,
};

afterEach(() => {
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

async function setup() {
  process.env.PLATFORM_SITE_DOMAIN = "schools.test";
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  const host = (
    schoolId: string,
    hostname: string,
    verificationStatus: (typeof schema.schoolHosts.$inferInsert)["verificationStatus"],
  ) =>
    runtime.db.insert(schema.schoolHosts).values({
      id: crypto.randomUUID(),
      schoolId,
      hostname,
      kind: "custom",
      verificationStatus,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    } as typeof schema.schoolHosts.$inferInsert);
  await host(world.schoolA.id, "learn.a-school.test", "verified");
  await host(world.schoolA.id, "unproven.test", "unverified");
  await host(world.schoolB.id, "learn.b-school.test", "verified");
  const schools = await runtime.db.select().from(schema.schools);
  const subdomain = (id: string) =>
    schools.find((school) => school.id === id)!.subdomain;
  return { runtime, world, clock, subdomain };
}

describe.serial("where a checkout returns to", () => {
  it("accepts only the school's own sites", async () => {
    const t = await setup();
    try {
      const check = async (url?: string) => {
        const result = await checkoutReturnUrl(
          t.runtime.db,
          t.world.schoolA.id,
          url,
          FALLBACK,
        );
        return result.ok ? result.value : null;
      };
      const platform = `https://${t.subdomain(t.world.schoolA.id)}.schools.test/checkout?session=chk_1`;
      const custom = "https://learn.a-school.test/checkout?session=chk_1";
      process.env.NODE_ENV = "production";
      expect(await check()).toBe(FALLBACK);
      expect(await check(platform)).toBe(platform);
      expect(await check(custom)).toBe(custom);
      for (const url of [
        "https://elsewhere.example/checkout",
        "https://learn.b-school.test/checkout",
        `https://${t.subdomain(t.world.schoolB.id)}.schools.test/checkout`,
        "https://unproven.test/checkout",
        "https://learn.a-school.test.elsewhere.example/",
        "https://learn.a-school.test@elsewhere.example/",
        "https://user:pw@learn.a-school.test/checkout",
        "https://elsewhere.example\\@learn.a-school.test/",
        "http://learn.a-school.test/checkout",
        "javascript:alert(1)",
        "http://localhost:3000/checkout",
        "not a url",
      ]) {
        expect([url, await check(url)]).toEqual([url, null]);
      }
      process.env.NODE_ENV = "test";
      expect(await check("http://localhost:3002/checkout?school=x")).toBe(
        "http://localhost:3002/checkout?school=x",
      );
      expect(await check("https://elsewhere.example/checkout")).toBeNull();
    } finally {
      await t.runtime.close();
    }
  });

  it("is checked by every learner checkout", async () => {
    const t = await setup();
    try {
      const signedIn = await signInLearner(
        t.runtime.db,
        { email: "buyer@example.com", schoolPublicId: t.world.schoolA.publicId },
        t.clock,
        "req_test",
      );
      if (!signedIn.ok) throw new Error("sign-in failed");
      for (const path of [
        "/v1/learner/checkout",
        "/v1/learner/checkout-sessions/chk_any/checkout",
        "/v1/learner/communities/com_any/checkout",
      ]) {
        const response = await dispatch(t.runtime, {
          method: "POST",
          path,
          headers: {
            cookie: `courselit.learner.session=${signedIn.token}`,
            "x-school-id": t.world.schoolA.publicId,
            "idempotency-key": "key-1",
          },
          body: { planId: "pln_any", returnUrl: "https://elsewhere.example/" },
        });
        expect([
          path,
          response.status,
          (response.body as { details?: { reason?: string } }).details?.reason,
        ]).toEqual([path, 400, "invalid_return_url"]);
      }
    } finally {
      await t.runtime.close();
    }
  });
});
