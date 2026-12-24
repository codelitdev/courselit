import { afterEach, describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { getSendLitAuthForSchool } from "./sendlit-service.js";

const closing: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

/** A mailing service that records what it's asked; its quota can be made to fail. */
function mailingService() {
  const requests: Array<{ call: string; body: Record<string, unknown> }> = [];
  const state = { failQuota: false };
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      requests.push({ call: `${request.method} ${path.split("/").pop()}`, body });
      if (request.method === "PATCH" && state.failQuota) {
        return Response.json({ error: "invalid" }, { status: 400 });
      }
      return Response.json({
        teamId: "team_1",
        id: "team_1",
        apiKey: "sl_team_key",
        key: "sl_rotated_key",
      });
    },
  });
  closing.push(() => server.stop(true));
  return { requests, state, server: `http://127.0.0.1:${server.port}` };
}

describe("setting up a school's mailing team on first use", () => {
  it("starts it with no marketing email until the plan sync has run", async () => {
    process.env.AUTH_SECRET ??= "integration-test-auth-secret";
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    closing.push(() => runtime.close());
    const world = await seedWorld(runtime, clock);
    const { requests, state, server } = mailingService();
    const auth = () =>
      getSendLitAuthForSchool(runtime.db, world.schoolA.id, clock, {
        server,
        provisioningApiKey: "provisioning-key",
      });
    const status = async () => {
      const [row] = await runtime.db
        .select()
        .from(schema.schoolIntegrations)
        .where(
          and(
            eq(schema.schoolIntegrations.schoolId, world.schoolA.id),
            eq(schema.schoolIntegrations.provider, "sendlit"),
          ),
        );
      return row?.status;
    };
    const syncs = async () =>
      (
        await runtime.db
          .select()
          .from(schema.integrationOutboxJobs)
          .where(eq(schema.integrationOutboxJobs.type, "sync_plan_features"))
      ).filter((job) => job.schoolId === world.schoolA.id).length;
    const syncsBefore = await syncs();

    // The allowance couldn't be set, so the team isn't used yet.
    state.failQuota = true;
    expect((await auth()).ok).toBe(false);
    expect(await status()).toBe("provisioning");

    // The next attempt goes on with the same team and key.
    state.failQuota = false;
    expect(await auth()).toMatchObject({
      ok: true,
      value: { teamId: "team_1", teamApiKey: "sl_team_key" },
    });
    expect(await status()).toBe("ready");
    expect(await syncs()).toBe(syncsBefore + 1);
    expect(requests.map(({ call }) => call.split(" ")[0])).toEqual([
      "POST",
      "PATCH",
      "PATCH",
    ]);
    expect(requests[0]!.body.quota).toEqual({ monthlyLimit: 1 });
    expect(requests.at(-1)!.body.quota).toEqual({ monthlyLimit: 0 });

    // Once in use, nothing is set up again.
    expect((await auth()).ok).toBe(true);
    expect(requests).toHaveLength(3);
  });
});
