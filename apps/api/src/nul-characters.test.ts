import { describe, expect, it } from "bun:test";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";

async function setUp() {
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  const headers = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  return { runtime, world, headers };
}

describe.serial("NUL characters", () => {
  it("are refused anywhere in the body or the address", async () => {
    const { runtime, headers } = await setUp();
    try {
      const send = (method: string, path: string, body?: unknown) =>
        dispatch(runtime, { method, path, headers, body });
      const refused = [
        await send("POST", "/v1/products", { kind: "course", title: "A\0B" }),
        await send("POST", "/v1/products", {
          kind: "course",
          title: "AB",
          extra: [{ deep: "\0" }],
        }),
        await send("GET", "/v1/contacts?q=a%00b"),
      ];
      for (const response of refused) {
        expect(response.status).toBe(400);
        expect(response.body).toMatchObject({
          code: "validation_failed",
          details: { reason: "invalid_characters" },
        });
      }
      const kept = await send("POST", "/v1/products", {
        kind: "course",
        title: "A\u202EB 🎉\tC",
      });
      expect(kept.status).toBe(201);
    } finally {
      await runtime.close();
    }
  });
});
