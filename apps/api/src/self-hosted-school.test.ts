import { afterEach, describe, expect, it } from "bun:test";
import { dispatch } from "./dispatch.js";
import { assertSelfHostedConfig, createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { createSchool } from "./schools.js";
import { signUp } from "./seed.js";

const ADMIN = "Admin@Example.com";

async function setup(billingMode: "cloud" | "oss" = "oss") {
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock, billingMode });
  const admin = await signUp(runtime, "Admin", "admin@example.com");
  const other = await signUp(runtime, "Other", "other@example.com");
  const create = (cookie: string, subdomain: string) =>
    dispatch(runtime, {
      method: "POST",
      path: "/v1/schools",
      headers: { cookie },
      body: { name: "School", subdomain },
    });
  const canCreate = async (cookie: string) =>
    (
      (
        await dispatch(runtime, {
          method: "GET",
          path: "/v1/schools",
          headers: { cookie },
        })
      ).body as { canCreateSchool: boolean }
    ).canCreateSchool;
  return { runtime, clock, admin, other, create, canCreate };
}

describe("one school per self-hosted installation", () => {
  const original = process.env.SUPER_ADMIN_EMAIL;
  afterEach(() => {
    if (original === undefined) delete process.env.SUPER_ADMIN_EMAIL;
    else process.env.SUPER_ADMIN_EMAIL = original;
  });

  it("lets only the super admin create the installation's one school", async () => {
    process.env.SUPER_ADMIN_EMAIL = ADMIN;
    const { runtime, admin, other, create, canCreate } = await setup();
    try {
      expect(await canCreate(other.sessionCookie)).toBe(false);
      const refused = await create(other.sessionCookie, "other-school");
      expect(refused.status).toBe(403);
      expect(JSON.stringify(refused.body)).toContain("school_limit_reached");

      expect(await canCreate(admin.sessionCookie)).toBe(true);
      const first = await create(admin.sessionCookie, "first-school");
      expect(first.status).toBe(201);
      expect(first.body).toMatchObject({ status: "active" });

      expect(await canCreate(admin.sessionCookie)).toBe(false);
      const second = await create(admin.sessionCookie, "second-school");
      expect(second.status).toBe(403);
      expect(JSON.stringify(second.body)).toContain("school_limit_reached");
    } finally {
      await runtime.close();
    }
  }, 30_000);

  it("refuses everyone when SUPER_ADMIN_EMAIL is not set", async () => {
    delete process.env.SUPER_ADMIN_EMAIL;
    const { runtime, admin, create } = await setup();
    try {
      expect((await create(admin.sessionCookie, "first-school")).status).toBe(403);
    } finally {
      await runtime.close();
    }
  }, 30_000);

  it("leaves internal imports alone", async () => {
    process.env.SUPER_ADMIN_EMAIL = ADMIN;
    const { runtime, clock, admin, create } = await setup();
    try {
      expect((await create(admin.sessionCookie, "first-school")).status).toBe(201);
      const imported = await createSchool(
        runtime.db,
        {
          name: "Imported",
          subdomain: "imported",
          locale: "en",
          currency: "USD",
          principalId: admin.id,
          requestId: "req-import",
        },
        clock,
      );
      expect(imported.ok).toBe(true);
    } finally {
      await runtime.close();
    }
  }, 30_000);

  it("doesn't limit Cloud", async () => {
    delete process.env.SUPER_ADMIN_EMAIL;
    const { runtime, other, create, canCreate } = await setup("cloud");
    try {
      expect(await canCreate(other.sessionCookie)).toBe(true);
      expect((await create(other.sessionCookie, "one")).status).toBe(201);
      expect((await create(other.sessionCookie, "two")).status).toBe(201);
    } finally {
      await runtime.close();
    }
  }, 30_000);

  it("won't start a self-hosted API without SUPER_ADMIN_EMAIL", () => {
    expect(() => assertSelfHostedConfig({ BILLING_MODE: "oss" })).toThrow(
      /SUPER_ADMIN_EMAIL is required/,
    );
    expect(() =>
      assertSelfHostedConfig({ BILLING_MODE: "oss", SUPER_ADMIN_EMAIL: " " }),
    ).toThrow(/SUPER_ADMIN_EMAIL is required/);
    expect(() =>
      assertSelfHostedConfig({ BILLING_MODE: "oss", SUPER_ADMIN_EMAIL: ADMIN }),
    ).not.toThrow();
    expect(() => assertSelfHostedConfig({ BILLING_MODE: "cloud" })).not.toThrow();
  });
});
