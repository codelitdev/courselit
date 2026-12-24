import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { addLiveDownloadFile } from "./test-download-files.js";

async function setUp() {
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  const school = world.schoolA;
  const headers = { cookie: world.owner.sessionCookie, "x-school-id": school.publicId };
  const admin = (method: string, path: string, body?: unknown) =>
    dispatch(runtime, { method, path, headers, body });
  const created = await admin("POST", "/v1/products", {
    kind: "download",
    title: "Palette guide",
    leadMagnet: true,
  });
  expect(created.status).toBe(201);
  const productId = (created.body as { id: string }).id;
  await addLiveDownloadFile(runtime.db, clock, productId);
  expect(
    (await admin("PATCH", `/v1/products/${productId}`, { status: "published" })).status,
  ).toBe(200);
  const signUp = (email: string) =>
    dispatch(runtime, {
      method: "POST",
      path: `/v1/public/${school.publicId}/lead-magnets`,
      headers: {},
      body: { productId, email },
    });
  return { runtime, school, signUp };
}

describe.serial("a sign-up form submitted several times at once", () => {
  it("subscribes the person once", async () => {
    const { runtime, school } = await setUp();
    try {
      const responses = await Promise.all(
        [1, 2, 3, 4, 5].map(() =>
          dispatch(runtime, {
            method: "POST",
            path: `/v1/public/${school.publicId}/newsletter/subscribe`,
            headers: {},
            body: { email: "eager@example.com" },
          }),
        ),
      );
      expect(responses.map((response) => response.status)).toEqual([
        200, 200, 200, 200, 200,
      ]);
      const accounts = await runtime.db
        .select()
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.email, "eager@example.com"));
      expect(accounts).toHaveLength(1);
    } finally {
      await runtime.close();
    }
  });

  it("gives a lead magnet once", async () => {
    const { runtime, signUp } = await setUp();
    try {
      const responses = await Promise.all(
        [1, 2, 3].map(() => signUp("twice@example.com")),
      );
      expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
      const accounts = await runtime.db
        .select()
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.email, "twice@example.com"));
      expect(accounts).toHaveLength(1);
      const memberships = await runtime.db
        .select()
        .from(schema.learnerMemberships)
        .where(eq(schema.learnerMemberships.schoolAccountId, accounts[0]!.id));
      expect(memberships).toHaveLength(1);
    } finally {
      await runtime.close();
    }
  });
});
