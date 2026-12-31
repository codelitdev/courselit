import { afterEach, describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { createSchool } from "./schools.js";
import { seedWorld } from "./seed.js";
import { jsonResponse } from "./sendlit-test-support.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("the subscription and tags in a contact's answer", () => {
  it("are the contact's own after a profile change or adding them again", async () => {
    process.env.AUTH_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
    process.env.INTEGRATIONS_ENCRYPTION_KEY = process.env.AUTH_SECRET;
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    runtime.sendLit = { server: "http://sendlit.test", provisioningApiKey: "dummy" };
    try {
      const world = await seedWorld(runtime, clock);
      const created = await createSchool(
        runtime.db,
        {
          name: "Tag School",
          subdomain: "tag-school",
          locale: "en",
          currency: "USD",
          principalId: world.owner.id,
          requestId: "req_tags",
        },
        clock,
      );
      if (!created.ok) throw new Error("School creation failed");
      const [school] = await runtime.db
        .select()
        .from(schema.schools)
        .where(eq(schema.schools.publicId, created.value.id));
      const headers = {
        cookie: world.owner.sessionCookie,
        "x-school-id": created.value.id,
      };
      const call = (method: "GET" | "POST" | "PATCH", path: string, body?: unknown) =>
        dispatch(runtime, { method, path, headers, body });

      const email = "vip@example.com";
      const added = await call("POST", "/v1/contacts", { email });
      const path = `/v1/contacts/${(added.body as { id: string }).id}`;
      // Not in the mailing service yet.
      expect((await call("PATCH", path, { bio: "Potter" })).body).toMatchObject({
        marketing: { subscribed: false, tags: [] },
      });

      await runtime.db
        .update(schema.schoolIntegrations)
        .set({
          status: "ready",
          remoteTeamId: "team_tags",
          encryptedTeamKey: encryptIntegrationSecret("sl_team_key"),
          server: "http://sendlit.test",
        })
        .where(
          and(
            eq(schema.schoolIntegrations.schoolId, school!.id),
            eq(schema.schoolIntegrations.provider, "sendlit"),
          ),
        );
      await runtime.db
        .update(schema.schoolAccounts)
        .set({ sendlitContactId: "sl_contact" })
        .where(eq(schema.schoolAccounts.email, email));
      globalThis.fetch = (async () =>
        jsonResponse({
          contactId: "sl_contact",
          email,
          subscribed: true,
          tags: ["vip"],
        })) as unknown as typeof fetch;

      const marketing = { subscribed: true, tags: ["vip"] };
      expect((await call("GET", path)).body).toMatchObject({ marketing });
      expect((await call("PATCH", path, { bio: "Weaver" })).body).toMatchObject({
        bio: "Weaver",
        marketing,
      });
      const again = await call("POST", "/v1/contacts", { email });
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ marketing });
    } finally {
      await runtime.close();
    }
  });
});
