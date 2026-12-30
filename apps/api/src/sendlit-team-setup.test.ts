import { afterEach, describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import { pino } from "pino";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { processNextIntegrationJob } from "./integration-provisioning.js";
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

/** A mailing service that, like the real one, gives a key only with a new team
 * and revokes a team's older keys whenever another is made. */
function revokingMailingService() {
  let live: string | null = null;
  let keys = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.method === "PATCH") return Response.json({ id: "team_1" });
      const isKey = path.endsWith("/keys") || path.endsWith("/api-keys");
      const created = isKey || live === null;
      if (created) live = `sl_key_${++keys}`;
      const key = live;
      // The first answer arrives last.
      await Bun.sleep(keys === 1 && created ? 80 : 10);
      return Response.json(
        isKey
          ? { id: "key", key }
          : { teamId: "team_1", id: "team_1", apiKey: created ? key : null },
      );
    },
  });
  closing.push(() => server.stop(true));
  return {
    server: `http://127.0.0.1:${server.port}`,
    live: () => live,
    keys: () => keys,
  };
}

describe("setting up a school's mailing team twice at once", () => {
  async function setUp() {
    process.env.AUTH_SECRET ??= "integration-test-auth-secret";
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    closing.push(() => runtime.close());
    const world = await seedWorld(runtime, clock);
    const service = revokingMailingService();
    const config = { server: service.server, provisioningApiKey: "provisioning-key" };
    const auth = () =>
      getSendLitAuthForSchool(runtime.db, world.schoolA.id, clock, config);
    return { runtime, clock, world, service, config, auth };
  }

  it("gives two requests of one page the same working key", async () => {
    const { service, auth } = await setUp();
    const results = await Promise.all([auth(), auth(), auth()]);
    for (const result of [...results, await auth()]) {
      expect(result).toMatchObject({ ok: true, value: { teamApiKey: service.live() } });
    }
    expect(service.keys()).toBe(1);
  });

  it("keeps a working key when the worker and a page set it up together", async () => {
    const { runtime, clock, world, service, config, auth } = await setUp();
    const now = clock.now();
    const common = { schoolId: world.schoolA.id, provider: "sendlit" as const };
    const times = { createdAt: now, updatedAt: now };
    await runtime.db.insert(schema.schoolIntegrations).values({
      ...common,
      ...times,
      id: crypto.randomUUID(),
      server: config.server,
      externalId: world.schoolA.publicId,
    });
    await runtime.db.insert(schema.integrationOutboxJobs).values({
      ...common,
      ...times,
      id: crypto.randomUUID(),
      type: "provision_sendlit",
      payload: { externalId: world.schoolA.publicId, name: "School A" },
      // Before any other job, so it is the one the worker takes.
      nextAttemptAt: new Date(now.getTime() - 60_000),
    });

    await Promise.all([
      processNextIntegrationJob(
        runtime.db,
        clock,
        pino({ enabled: false }),
        undefined,
        config,
      ),
      auth(),
    ]);

    expect(await auth()).toMatchObject({
      ok: true,
      value: { teamApiKey: service.live() },
    });
    expect(service.keys()).toBe(1);
  });
});
