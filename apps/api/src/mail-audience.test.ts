import { afterEach, describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { jsonResponse, sendLitSequence } from "./sendlit-test-support.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

const NOW = new Date("2026-03-01T00:00:00.000Z");
const DAY = "2026-02-01T00:00:00.000Z";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("broadcast and sequence audiences", () => {
  it("take and return the contact filter format, and store the mailing service's", async () => {
    process.env.AUTH_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
    process.env.INTEGRATIONS_ENCRYPTION_KEY =
      "test-secret-that-is-at-least-thirty-two-characters";
    process.env.SENDLIT_SERVER = "http://127.0.0.1:4101";
    process.env.SENDLIT_ORGANIZATION_API_KEY = "sl_mock_admin_key";
    const clock = freezeRuntimeClock(NOW);
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    try {
      const world = await seedWorld(runtime, clock);
      await runtime.db.insert(schema.schoolIntegrations).values({
        id: uuidv7(clock),
        schoolId: world.schoolA.id,
        provider: "sendlit",
        server: "http://127.0.0.1:4101",
        externalId: world.schoolA.publicId,
        remoteTeamId: "team_school_a",
        encryptedTeamKey: encryptIntegrationSecret("sl_mock_team_key"),
        status: "ready",
        createdAt: clock.now(),
        updatedAt: clock.now(),
      });
      let stored: Record<string, unknown> = {};
      const patches: Array<Record<string, unknown>> = [];
      const counted: Array<Record<string, unknown>> = [];
      let failPreview = false;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname.endsWith("/contacts")) {
          counted.push(
            Object.fromEntries(
              ["filter", "excludeFilter"].flatMap((name) => {
                const value = url.searchParams.get(name);
                return value ? [[name, JSON.parse(value)]] : [];
              }),
            ),
          );
          if (failPreview) return jsonResponse({ error: "unavailable" }, 503);
          return jsonResponse({ items: [], total: 2 });
        }
        if (init?.method === "PATCH") {
          const body = JSON.parse(init.body as string);
          patches.push(body);
          stored = { ...stored, ...body };
        }
        return jsonResponse(sendLitSequence(stored));
      }) as typeof fetch;
      const call = (method: string, body?: unknown) =>
        dispatch(runtime, {
          method,
          path: "/v1/school/mails/sequences/seq_1",
          headers: {
            cookie: world.owner.sessionCookie,
            "x-school-id": world.schoolA.publicId,
          },
          body,
        });

      const filter = {
        version: 1,
        aggregator: "and",
        filters: [
          { name: "email", condition: "Is exactly", value: "a@b.co" },
          { name: "product", condition: "Has", value: "prd_1" },
          { name: "signedUp", condition: "After", value: DAY },
        ],
      };
      const excludeFilter = {
        version: 1,
        aggregator: "or",
        filters: [{ name: "tag", condition: "Has", value: "churned" }],
      };
      const wire = {
        aggregator: "and",
        filters: [
          { name: "email", condition: "is", value: "a@b.co" },
          {
            name: "customField",
            key: "courselit.productIds",
            condition: "has",
            value: "prd_1",
          },
          {
            name: "customField",
            key: "courselit.signedUp",
            condition: "after",
            // "After" a day starts once that day is over.
            value: "2026-02-01T23:59:59.999Z",
          },
        ],
      };

      const updated = await call("PATCH", { filter, excludeFilter });
      expect(updated.status).toBe(200);
      expect(updated.body).toMatchObject({ filter, excludeFilter });
      expect(patches.at(-1)).toEqual({
        filter: wire,
        excludeFilter: {
          aggregator: "or",
          filters: [{ name: "tag", condition: "is", value: "churned" }],
        },
      });
      expect((await call("GET")).body).toMatchObject({ filter, excludeFilter });

      // The audience can be counted the way it is sent: without the excluded.
      const count = (body: unknown) =>
        dispatch(runtime, {
          method: "POST",
          path: "/v1/contacts/filter-preview",
          headers: {
            cookie: world.owner.sessionCookie,
            "x-school-id": world.schoolA.publicId,
          },
          body,
        });
      const preview = await count({ filter, excludeFilter });
      expect(preview.status).toBe(200);
      expect(preview.body).toMatchObject({ totalCount: 2 });
      expect(counted.at(-1)).toEqual({
        filter: wire,
        excludeFilter: patches.at(-1)!.excludeFilter,
      });
      for (const nobody of [null, undefined, { aggregator: "or", filters: [] }]) {
        expect((await count({ filter, excludeFilter: nobody })).status).toBe(200);
        expect(counted.at(-1)).toEqual({ filter: wire });
      }

      const previews = counted.length;
      const badDate = (name: string, value: string) => ({
        ...filter,
        filters: [{ name, condition: "On", value }],
      });
      for (const body of [
        { filter: badDate("signedUp", "yesterday") },
        { filter, excludeFilter: badDate("lastActive", "") },
      ]) {
        const refused = await count(body);
        expect(refused.status).toBe(400);
        expect(refused.body).toMatchObject({ code: "validation_failed" });
      }
      expect(counted).toHaveLength(previews);

      failPreview = true;
      const failed = await count({ filter });
      expect(failed.status).toBe(500);
      expect(failed.body).toMatchObject({ code: "internal_error" });

      // The format this endpoint used to need still works.
      const legacy = await call("PATCH", { filter: wire, excludeFilter: null });
      expect(legacy.status).toBe(200);
      expect(patches.at(-1)).toEqual({ filter: wire, excludeFilter: null });

      // An update that leaves the audience out doesn't touch it.
      await call("PATCH", { title: "Renamed" });
      expect(patches.at(-1)).toEqual({ title: "Renamed" });

      // A bad filter is refused here, with a reason, and nothing is saved.
      const saved = patches.length;
      for (const [body, reason] of [
        [
          {
            filter: {
              aggregator: "and",
              filters: [{ name: "tag", condition: "Is", value: "x" }],
            },
          },
          "filter must be",
        ],
        [{ filter: null }, "filter must be"],
        [{ excludeFilter: "everyone" }, "excludeFilter must be"],
        [
          {
            filter: {
              aggregator: "and",
              filters: [{ name: "signedUp", condition: "On", value: "soon" }],
            },
          },
          "ISO 8601",
        ],
      ] as const) {
        const refused = await call("PATCH", body);
        expect(refused.status).toBe(400);
        expect(JSON.stringify(refused.body)).toContain(reason);
      }
      expect(patches).toHaveLength(saved);

      // A stored condition CourseLit can't represent is shown, not hidden.
      const foreign = {
        aggregator: "and",
        filters: [
          { name: "customField", key: "plan.tier", condition: "is", value: "pro" },
        ],
      };
      stored = { filter: foreign };
      expect((await call("GET")).body).toMatchObject({ filter: foreign });
    } finally {
      await runtime.close();
    }
  });
});
